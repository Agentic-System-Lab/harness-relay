import { closeSync, constants as fsConstants, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  endpointEffort,
  ENDPOINT_CLI,
  PROVIDER_LABEL,
  type NativeItemsOff,
  type NativePart,
  type Permission,
  type PlanEntry,
  GATEWAY_SERVER_NAME,
} from '../../shared/types';
import { isPolicyRefusalErrorText, isPolicyRerouteReason } from '../../shared/policyHandoff';
import { endpointKeyEnv, endpointRunModel, ENDPOINT_KEY_ENV, type EndpointModel } from '../backends';
import { outputReserve, runLimits } from '../contextWindow';
import { unwrapShell } from '../commands';
import { t } from '../i18n';
import { runProcess, tail } from '../process';
import { patternPath, agentProtectedReads } from '../protect';
import { telemetryDisabled } from '../telemetry';
import { codexErrorKind } from '../turnRecovery';
import { JsonRpcConnection, RpcError } from './acp';
import { codexBindTeamHooks, codexListTeamHooks, codexTeamHooks, codexVerifyTeamHooks } from './codexHooks';
import { extractToolMedia } from './media';
import {
  AgentRunError,
  TURN_TIMEOUT_MS,
  turnTimeoutMs,
  clip,
  clipPath,
  summarizeInput,
  tailText,
  webSearchDetail,
  type AgentEvent,
  type AgentRunner,
  type ApprovalRequest,
  type McpServerSpec,
  type RunOptions,
  type RunResult,
} from './types';
import { guardedNow, isGuarded, type WriteGuard } from '../writeGuard';

/*
 * Codex runs as `codex app-server` (JSON-RPC over stdio, the protocol of Codex's IDE extensions)
 * rather than `codex exec`, so that it can ask the user for approvals and stream its reasoning,
 * plan and command output.
 *
 * Commands always run in Codex's OS sandbox for the permission (read-only / workspace-write).
 * When the conversation asks the user, the approval policy is "on-request": Codex asks before
 * anything the sandbox does not allow (writing outside the working directory, network…), and
 * the request goes to the user. Otherwise the policy is "never" and such actions just fail.
 */

const SANDBOX: Record<Permission, string> = {
  'read-only': 'read-only',
  edit: 'workspace-write',
  full: 'danger-full-access',
};

/** The start of the permission profile's name Harness Relay defines in a thread's config, below full access. */
export const CODEX_PROFILE = 'harness-relay';

/**
 * The profile's name for one run: `harness-relay-` and a random part. Codex merges a profile of the
 * same name from its other config layers (the user's config.toml, a trusted project's
 * .codex/config.toml) into this one, and a more specific `read` entry there would open a denied
 * path again (checked with Codex 0.167); a name nobody knows in advance cannot be added to.
 */
export function codexProfileId(): string {
  return `${CODEX_PROFILE}-${randomBytes(8).toString('hex')}`;
}

/**
 * The thread's permission profile below full access, which lets Codex's sandbox deny reading the
 * protected paths (`protectedReads()`: the browsers' folders, Harness Relay's database): the sandbox
 * of the permission (`:read-only` / `:workspace`, both without network) plus a `deny` entry for each.
 * In edit mode, the conversation's other working directories (`addDirs`) get a `write` entry each,
 * as the working directory has (a protected path is denied all the same). A thread names it
 * (`permissions`, an experimental field), which wins over a `sandbox_mode` in the user's config.
 * Undefined, for the legacy `sandbox` mode instead: full access, native Windows (whose legacy sandbox
 * cannot deny reading everywhere) and nothing to protect.
 */
export function codexProfile(
  permission: Permission,
  protectedPaths: readonly string[] = [],
  platform: NodeJS.Platform = process.platform,
  addDirs: readonly string[] = [],
  guard?: WriteGuard,
  now?: readonly string[],
): Record<string, unknown> | undefined {
  if (permission === 'full' || platform === 'win32') return undefined;
  const reads = permission === 'edit' ? codexGuardReads(guard, now, platform) : [];
  if (!protectedPaths.length && !reads.length) return undefined;
  const writes = permission === 'edit' ? addDirs : [];
  return {
    extends: permission === 'read-only' ? ':read-only' : ':workspace',
    filesystem: Object.fromEntries([
      ...writes.map((path) => [path, 'write']),
      ...reads.map((path) => [path, 'read']),
      ...protectedPaths.map((path) => [path, 'deny']),
    ]),
  };
}

/**
 * The team's protected paths as `read` entries of the profile, which keep a path inside the writable
 * working directories from being written by Codex's commands and its own patches alike, there or not
 * (a more specific entry wins): each pattern with no wildcard at its place in each working directory
 * (one without a `/` at the top), and what matches when the run starts, by name. Codex takes no glob
 * with `read`, so a path made later that only a wildcard or a deeper folder matches is not among them;
 * nor is a name holding `*`, `?` or `[`, which it would read as one. On Linux only a path that is there:
 * its sandbox (bubblewrap) would put a stand-in in the working directory for one that is not.
 */
export function codexGuardReads(
  g: WriteGuard | undefined,
  now?: readonly string[],
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string[] {
  if (!g) return [];
  const plain = (p: string) => !/[*?[\]]/.test(p);
  const literal = g.dirs.flatMap((dir) => g.patterns.filter(plain).map((p) => join(dir, ...p.replace(/^\/+|\/+$/g, '').split('/'))));
  return [...new Set([...literal, ...(now ?? guardedNow(g))])].filter((p) => plain(p) && (platform !== 'linux' || exists(p)));
}

/**
 * Whether Codex asks to change one of the team's protected paths (a file change, a move's either end),
 * which is refused without asking.
 */
export function codexGuardRefuses(
  method: string,
  params: Record<string, any>,
  changes: readonly Record<string, any>[],
  guard: WriteGuard | undefined,
  cwd: string,
): boolean {
  if (!guard) return false;
  const paths =
    method === 'item/fileChange/requestApproval'
      ? changes.flatMap((c) => [c.path, c.movePath, c.move_path, c.kind?.move_path, c.kind?.movePath])
      : method === 'applyPatchApproval'
        ? Object.entries(params.fileChanges ?? {}).flatMap(([path, c]: [string, any]) => [path, c?.move_path, c?.movePath])
        : [];
  return paths.some((p) => typeof p === 'string' && p.length > 0 && isGuarded(guard, resolve(cwd, p)));
}

/**
 * Config every thread gets, whatever the account's own config says (Codex 0.167.0's keys, from its
 * config schema and the `[features]`/`[tools]` tables in its binary):
 * - `features.goals`: its goals (on by default) continue a thread by themselves, where Harness Relay
 *   tracks a goal of its own and ends the app-server at `turn/completed`.
 * - `tools.experimental_request_user_input.enabled`: its question form, which Harness Relay answers with
 *   no answers (`item/tool/requestUserInput`); only plan mode, which Harness Relay never uses, offers it
 *   by default, so this is a guard. The briefing has the agent ask in its reply (`[ASK_USER]`).
 * - `analytics.enabled`: disables Codex's built-in analytics/telemetry exporter by default (see
 *   `src/server/telemetry.ts`; omitted when `RELAY_TELEMETRY=on`).
 */
export const CODEX_FIXED_CONFIG: Readonly<Record<string, unknown>> = {
  'features.goals': false,
  'tools.experimental_request_user_input.enabled': false,
};

/** Fixed thread config overrides, adding `analytics.enabled = false` when telemetry is disabled by default. */
export function codexFixedConfig(disableTelemetry: boolean = telemetryDisabled()): Record<string, unknown> {
  return {
    ...CODEX_FIXED_CONFIG,
    ...(disableTelemetry ? { 'analytics.enabled': false } : {}),
  };
}

/** Global Codex CLI arguments that disable analytics by default (works before `app-server` and `debug models`). */
export function codexTelemetryArgs(disableTelemetry: boolean = telemetryDisabled()): string[] {
  return disableTelemetry ? ['-c', 'analytics.enabled=false'] : [];
}

/**
 * Config overrides for a thread. Edit mode keeps the sandbox off the network even when the user's
 * ~/.codex/config.toml turns `sandbox_workspace_write.network_access` on: pushing and publishing
 * (anything that leaves the machine) must go through an approval. Its legacy sandbox may also write
 * the conversation's other working directories (`addDirs`).
 */
export function codexConfig(
  permission: Permission,
  effort?: string,
  mcpServers: McpServerSpec[] = [],
  native: { off: readonly NativePart[]; items?: NativeItemsOff; user?: CodexUserMcp } = { off: [] },
  addDirs: readonly string[] = [],
  timeoutMs: number = TURN_TIMEOUT_MS,
  disableTelemetry: boolean = telemetryDisabled(),
): Record<string, unknown> {
  const mcpOff = codexMcpOff(native.off, native.items ?? {}, native.user ?? NO_USER_MCP);
  const write = { network_access: false, ...(addDirs.length ? { writable_roots: [...addDirs] } : {}) };
  return {
    ...(effort ? { model_reasoning_effort: effort } : {}),
    ...(permission === 'edit' ? { sandbox_workspace_write: write } : {}),
    ...codexFixedConfig(disableTelemetry),
    ...codexNativeConfig(native.off, native.items),
    ...codexMcpConfig(mcpServers, permission === 'full', mcpOff.turnOff, mcpOff.toolsOff, timeoutMs),
  };
}

/**
 * Config overrides that leave out what Codex loads by itself, for one thread: the skills list in its
 * instructions; ChatGPT apps (its own MCP servers are turned off in `codexMcpConfig`); the project's
 * AGENTS.md files (no setting reaches its own ~/.codex/AGENTS.md); its memories; its hooks (plugins'
 * hooks too); its plugins (their skills, MCP servers and hooks). Dotted keys, so the user's other
 * settings in those tables stay.
 *
 * Single items: skills by path (`skills.config`: Codex still applies the entries of the user's own
 * config files, checked with Codex 0.167), hooks by key (`hooks.state`) and plugins by id
 * (`plugins`), as tables Codex merges into the user's. Single hooks or plugins of a part left out
 * whole are left to its switch.
 */
export function codexNativeConfig(off: readonly NativePart[], items: NativeItemsOff = {}): Record<string, unknown> {
  const skills = items.skills ?? [];
  const hooks = off.includes('hooks') ? [] : (items.hooks ?? []);
  const plugins = off.includes('plugins') ? [] : (items.plugins ?? []);
  return {
    ...(off.includes('skills') ? { 'skills.include_instructions': false } : {}),
    ...(skills.length ? { 'skills.config': skills.map((path) => ({ path, enabled: false })) } : {}),
    // All its subagents, the built-in ones too: `agents.enabled` would not do alone, since
    // `features.multi_agent_v2` wins when it is on, and otherwise the bundled catalog's
    // `multi_agent_version` of the model decides before the `multi_agent` flag (Codex 0.167.0's source).
    ...(off.includes('subagents') ? { 'agents.enabled': false, 'features.multi_agent': false, 'features.multi_agent_v2': false } : {}),
    ...(off.includes('mcp') ? { 'features.apps': false } : {}),
    ...(off.includes('instructions') ? { project_doc_max_bytes: 0 } : {}),
    ...(off.includes('memory') ? { 'features.memories': false } : {}),
    ...(off.includes('hooks') ? { 'features.hooks': false } : {}),
    ...(hooks.length ? { 'hooks.state': Object.fromEntries(hooks.map((key) => [key, { enabled: false }])) } : {}),
    ...(off.includes('plugins') ? { 'features.plugins': false } : {}),
    ...(plugins.length ? { plugins: Object.fromEntries(plugins.map((id) => [id, { enabled: false }])) } : {}),
  };
}

/** The id one of an MCP server's tools is left out by: the server and the tool, as JSON (either may hold any character). */
export const codexMcpToolId = (server: string, tool: string) => JSON.stringify([server, tool]);

/** The server and tool of a `codexMcpToolId`, or undefined. */
function codexMcpTool(id: string): [string, string] | undefined {
  try {
    const v: unknown = JSON.parse(id);
    return Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string' ? [v[0], v[1]] : undefined;
  } catch {
    return undefined;
  }
}

/** The user's own MCP servers in Codex's config, with the tools each already has turned off (`disabled_tools`). */
export interface CodexUserMcp {
  names: string[];
  disabledTools: Record<string, string[]>;
}

const NO_USER_MCP: CodexUserMcp = { names: [], disabledTools: {} };

/** The user's MCP servers in a `config/read` answer. */
export function codexUserMcpConfig(read: unknown): CodexUserMcp {
  const servers = (read as { config?: { mcp_servers?: unknown } } | undefined)?.config?.mcp_servers;
  if (!servers || typeof servers !== 'object') return NO_USER_MCP;
  const disabledTools: Record<string, string[]> = {};
  for (const [name, c] of Object.entries(servers as Record<string, { disabled_tools?: unknown }>)) {
    const tools = Array.isArray(c?.disabled_tools) ? c.disabled_tools.filter((x): x is string => typeof x === 'string') : [];
    if (tools.length) disabledTools[name] = tools;
  }
  return { names: Object.keys(servers), disabledTools };
}

/**
 * Which of the user's MCP servers a run turns off, and which tools of the others (each with the
 * tools the user already turned off: a list in an override replaces the user's). Only servers in
 * the user's config: an entry for any other would be a server without a command.
 */
export function codexMcpOff(
  off: readonly NativePart[],
  items: NativeItemsOff,
  user: CodexUserMcp,
): { turnOff: string[]; toolsOff: Record<string, string[]> } {
  if (off.includes('mcp')) return { turnOff: user.names, toolsOff: {} };
  const turnOff = (items.mcp ?? []).filter((name) => user.names.includes(name));
  const toolsOff: Record<string, string[]> = {};
  for (const id of items.mcpTools ?? []) {
    const pair = codexMcpTool(id);
    if (!pair || !user.names.includes(pair[0]) || turnOff.includes(pair[0])) continue;
    toolsOff[pair[0]] = [...new Set([...(toolsOff[pair[0]] ?? user.disabledTools[pair[0]] ?? []), pair[1]])];
  }
  return { turnOff, toolsOff };
}

/** A value written as TOML, for `-c`: tables inline, their keys quoted (so `a.b` stays one key). */
function tomlValue(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(', ')}]`;
  if (v && typeof v === 'object') {
    return `{ ${Object.entries(v as Record<string, unknown>)
      .map(([k, x]) => `${JSON.stringify(k)} = ${tomlValue(x)}`)
      .join(', ')} }`;
  }
  return '""';
}

/**
 * Thread config overrides as `codex -c key=value` arguments, for asking `codex app-server` what a
 * thread with them would load. Codex merges an inline table into the user's (checked with Codex
 * 0.167 for `mcp_servers`), as it does a thread's config.
 */
export function codexOverrideArgs(config: Record<string, unknown>): string[] {
  return Object.entries(config).flatMap(([key, value]) => ['-c', `${key}=${tomlValue(value)}`]);
}

/**
 * The MCP servers as one config override, `mcp_servers`: the tool library's servers, the user's own
 * servers named in `turnOff` with `enabled = false`, and those in `toolsOff` with the tools to turn
 * off (`disabled_tools`; a library server of the same name replaces the user's instead). Codex merges this table into the user's config.toml, so their other servers
 * and settings stay (checked with Codex 0.167). One table rather than a dotted key per server:
 * Codex splits a dotted key at every `.`, quotes or not, so a server named `a.b` could not be reached.
 *
 * Codex asks before every MCP tool call, and with the approval policy "never" (full access, or a
 * conversation that refuses automatically) it refuses the call instead. In full access the
 * library's servers therefore approve their own tools (`default_tools_approval_mode`), as full
 * access promises: everything, without asking.
 */
export function codexMcpConfig(
  servers: McpServerSpec[],
  approveTools = false,
  turnOff: string[] = [],
  toolsOff: Record<string, string[]> = {},
  timeoutMs: number = TURN_TIMEOUT_MS,
): Record<string, unknown> {
  const has = (vars: Record<string, string>) => Object.keys(vars).length > 0;
  const table = {
    ...Object.fromEntries(Object.entries(toolsOff).map(([name, tools]) => [name, { disabled_tools: tools }])),
    ...Object.fromEntries(turnOff.map((name) => [name, { enabled: false }])),
    ...Object.fromEntries(
      servers.map((s) => [
        s.name,
        {
          ...(s.transport === 'http'
            ? { url: s.url, ...(has(s.headers) ? { http_headers: s.headers } : {}) }
            : { command: s.command, args: s.args, ...(has(s.env) ? { env: s.env } : {}) }),
          ...(approveTools ? { default_tools_approval_mode: 'approve' } : {}),
          // Harness Relay's own tools may wait for the user's answer about an act (or a page's host): as long
          // as a turn may last, not Codex's 5 minutes, after which it would tell the model the call failed.
          ...(s.name === GATEWAY_SERVER_NAME ? { tool_timeout_sec: Math.ceil(timeoutMs / 1000) } : {}),
        },
      ]),
    ),
  };
  return Object.keys(table).length ? { mcp_servers: table } : {};
}

/**
 * The MCP servers in the user's Codex config, so that each (or some of its tools) can be turned off;
 * asked (`config/read`) only when MCP servers or their tools are left out. When Codex cannot say,
 * the run fails with a message that says so: going on would quietly run the servers the user turned
 * off.
 */
export async function codexUserMcp(
  conn: { request(method: string, params?: unknown): Promise<unknown> },
  o: Pick<RunOptions, 'cwd' | 'nativeOff' | 'nativeItems'>,
): Promise<CodexUserMcp> {
  if (!o.nativeOff?.includes('mcp') && !o.nativeItems?.mcp?.length && !o.nativeItems?.mcpTools?.length) return NO_USER_MCP;
  try {
    return codexUserMcpConfig(await conn.request('config/read', { cwd: o.cwd }));
  } catch (err) {
    throw new AgentRunError(t().codexMcpListFailed(err instanceof Error ? err.message : String(err)));
  }
}

/** Whether an answer lists any entry that is on (`enabled` not false), among `items` of each of `groups`. */
function anyOn(groups: unknown, items: string, keep: (x: Record<string, unknown>) => boolean = () => true): boolean {
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : []);
  return list(groups).some((g) => list(g[items]).some((x) => keep(x) && x.enabled !== false));
}

/**
 * Whether a request failed because Codex does not have that method: -32601 (method not found), or
 * -32600 with "unknown variant", as Codex 0.167 answers an unknown method.
 */
export const isUnknownMethod = (err: unknown) =>
  err instanceof RpcError && (err.code === -32601 || (err.code === -32600 && /unknown variant/i.test(err.message)));

/**
 * Checks, once the thread has started, that Codex took the switches for hooks and plugins, and the
 * single skills, hooks and plugins left out: Codex ignores a config key it does not know (an older
 * version, a renamed key), so they could be left on without a word. When it still lists one of them
 * on, the run fails with a message that says so. A Codex without `hooks/list`, `plugin/installed`
 * or `skills/list` is older than these features, and goes on; any other failure to answer fails the
 * run, which could not be checked.
 */
export async function codexConfirmLeftOut(
  conn: { request(method: string, params?: unknown): Promise<unknown> },
  o: Pick<RunOptions, 'cwd' | 'nativeOff' | 'nativeItems'>,
  threadId: string,
  team?: { list: Awaited<ReturnType<typeof codexListTeamHooks>>; keys: ReadonlySet<string> },
): Promise<void> {
  const off = o.nativeOff ?? [];
  const items = o.nativeItems ?? {};
  const still: ('skills' | 'hooks' | 'plugins')[] = [];
  const ask = (method: string, params: unknown) =>
    conn.request(method, params).then(
      (r) => r as Record<string, unknown> | undefined,
      (err: unknown) => {
        if (isUnknownMethod(err)) return undefined;
        throw new AgentRunError(t().codexLeftOutUnchecked(err instanceof Error ? err.message : String(err)));
      },
    );
  const hookKeys = off.includes('hooks') ? undefined : new Set(items.hooks ?? []);
  const pluginIds = off.includes('plugins') ? undefined : new Set(items.plugins ?? []);
  const skillPaths = new Set(items.skills ?? []);
  if (skillPaths.size && anyOn((await ask('skills/list', { cwds: [o.cwd] }))?.data, 'skills', (s) => skillPaths.has(String(s.path)))) {
    still.push('skills');
  }
  if (
    (!hookKeys || hookKeys.size) &&
    anyOn(
      (team?.list ?? (await ask('hooks/list', { threadId })))?.data,
      'hooks',
      (h) => (!hookKeys || hookKeys.has(String(h.key))) && !team?.keys.has(String(h.key)),
    )
  ) {
    still.push('hooks');
  }
  if (
    (!pluginIds || pluginIds.size) &&
    anyOn(
      (await ask('plugin/installed', { cwds: [o.cwd] }))?.marketplaces,
      'plugins',
      (p) => p.installed === true && (!pluginIds || pluginIds.has(String(p.id ?? p.name))),
    )
  ) {
    still.push('plugins');
  }
  if (still.length) throw new AgentRunError(t().codexStillLoaded(still));
}

const CODEX_CONFIG_MAX = 262_144;

/** Bounded, non-blocking regular-file read (never blocks on a FIFO or OOMs on a huge file). */
function readCodexRegularFile(
  path: string,
  maxBytes = CODEX_CONFIG_MAX,
): { status: 'missing' } | { status: 'invalid' } | { status: 'ok'; text: string } {
  let fd: number;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'missing' } : { status: 'invalid' };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return { status: 'invalid' };
    const out = Buffer.allocUnsafe(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, out, off, st.size - off, null);
      if (n === 0) break;
      off += n;
    }
    return { status: 'ok', text: (off === st.size ? out : out.subarray(0, off)).toString('utf8') };
  } catch {
    return { status: 'invalid' };
  } finally {
    closeSync(fd);
  }
}

/** Normalizes a TOML table header or dotted key path (strips quotes and spaces around `.`). */
function normalizeTomlPath(raw: string): string {
  return raw
    .split('.')
    .map((s) => s.trim().replace(/^(['"])(.*)\1$/, '$2'))
    .filter(Boolean)
    .join('.');
}

/** Extracts a single- or double-quoted TOML string value (ignoring trailing `#` comments). */
function parseTomlStringValue(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(trimmed);
    return m ? m[1]!.replace(/\\(["\\])/g, '$1') : undefined;
  }
  if (trimmed.startsWith("'")) {
    const m = /^'([^']*)'\s*(?:#.*)?$/.exec(trimmed);
    return m ? m[1]! : undefined;
  }
  return undefined;
}

/** Recursively extracts string values from a TOML inline table body (bounded depth). */
function parseTomlInlineTable(prefix: string, body: string, entries: Map<string, string>, depth = 0): void {
  if (depth > 4) return;
  let i = 0;
  const n = body.length;
  while (i < n) {
    while (i < n && (body[i] === ' ' || body[i] === '\t' || body[i] === ',')) i++;
    if (i >= n) break;
    const eq = body.indexOf('=', i);
    if (eq < 0) break;
    const subKey = normalizeTomlPath(body.slice(i, eq));
    i = eq + 1;
    while (i < n && (body[i] === ' ' || body[i] === '\t')) i++;
    if (i >= n) break;
    let valEnd = i;
    if (body[i] === '{') {
      let braces = 0;
      let quote: '"' | "'" | undefined;
      while (valEnd < n) {
        const ch = body[valEnd]!;
        if (quote) {
          if (ch === '\\' && quote === '"') valEnd++;
          else if (ch === quote) quote = undefined;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '{') {
          braces++;
        } else if (ch === '}') {
          braces--;
          if (braces === 0) {
            valEnd++;
            break;
          }
        }
        valEnd++;
      }
      const nested = body.slice(i + 1, valEnd - 1);
      if (subKey) parseTomlInlineTable(`${prefix}.${subKey}`, nested, entries, depth + 1);
    } else {
      let quote: '"' | "'" | undefined;
      while (valEnd < n) {
        const ch = body[valEnd]!;
        if (quote) {
          if (ch === '\\' && quote === '"') valEnd++;
          else if (ch === quote) quote = undefined;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === ',') {
          break;
        }
        valEnd++;
      }
      const subVal = parseTomlStringValue(body.slice(i, valEnd));
      if (subKey && subVal !== undefined) entries.set(`${prefix}.${subKey}`, subVal);
    }
    i = valEnd;
  }
}

/**
 * Lightweight fail-closed TOML string reader covering section headers, key = "value" / 'value'
 * with double/single quotes, dotted keys, quoted/spaced section headers, and nested inline tables.
 */
function parseTomlStringEntries(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  let section = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const sec = /^\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (sec) {
      section = normalizeTomlPath(sec[1]!);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const rawKey = normalizeTomlPath(line.slice(0, eq));
    if (!rawKey) continue;
    const fullKey = section ? `${section}.${rawKey}` : rawKey;
    const rhs = line.slice(eq + 1).trim();
    const str = parseTomlStringValue(rhs);
    if (str !== undefined) {
      entries.set(fullKey, str);
      continue;
    }
    const inline = /^\{([\s\S]*)\}\s*(?:#.*)?$/.exec(rhs);
    if (inline) parseTomlInlineTable(fullKey, inline[1]!, entries);
  }
  return entries;
}

/**
 * Whether a first-party Codex turn (not on a custom endpoint) is eligible to route through the
 * loopback cost proxy via `openai_base_url`:
 * - Neither `OPENAI_BASE_URL` nor `<CODEX_HOME>/config.toml` (including active `profile` /
 *   `[profiles.<name>]`, `oss_provider`, `forced_login_method`, and `[model_providers.openai]`)
 *   already configures a custom provider, custom OpenAI base URL, or forced ChatGPT OAuth.
 * - Fails closed if `config.toml` exists but cannot be safely read.
 * - Authenticated via OpenAI API key: explicit `CODEX_API_KEY` wins; otherwise inspects
 *   `<CODEX_HOME>/auth.json` BEFORE falling back to ambient `OPENAI_API_KEY`, so ChatGPT OAuth
 *   sessions are never hijacked when a shell happens to export `OPENAI_API_KEY`.
 */
export function codexFirstPartyOpenAiEligible(env: NodeJS.ProcessEnv, homeDir: string = homedir()): boolean {
  const DEFAULT_OPENAI_BASE = 'https://api.openai.com/v1';
  const envBase = env.OPENAI_BASE_URL?.trim();
  if (envBase && envBase.replace(/\/+$/, '') !== DEFAULT_OPENAI_BASE) return false;

  const codexHome = env.CODEX_HOME?.trim() || join(homeDir, '.codex');

  const cfg = readCodexRegularFile(join(codexHome, 'config.toml'));
  if (cfg.status === 'invalid') return false;
  if (cfg.status === 'ok') {
    const entries = parseTomlStringEntries(cfg.text);
    const activeProfile = entries.get('profile')?.trim();
    const prefixes = activeProfile ? ['', `profiles.${activeProfile}.`] : [''];
    for (const p of prefixes) {
      const mp = entries.get(`${p}model_provider`)?.trim();
      if (mp && mp !== 'openai') return false;
      const base = entries.get(`${p}openai_base_url`)?.trim();
      if (base && base.replace(/\/+$/, '') !== DEFAULT_OPENAI_BASE) return false;
      const loginMethod = entries.get(`${p}forced_login_method`)?.trim();
      if (loginMethod === 'chatgpt') return false;
      if (entries.get(`${p}oss_provider`)?.trim()) return false;
    }
    const providerBase = entries.get('model_providers.openai.base_url')?.trim();
    if (providerBase && providerBase.replace(/\/+$/, '') !== DEFAULT_OPENAI_BASE) return false;
  }

  // Explicit CODEX_API_KEY overrides auth.json (when forced_login_method is not chatgpt).
  if (env.CODEX_API_KEY?.trim()) return true;

  // Check auth.json BEFORE ambient OPENAI_API_KEY so ChatGPT OAuth sessions are never hijacked.
  const auth = readCodexRegularFile(join(codexHome, 'auth.json'));
  if (auth.status === 'invalid') return false;
  if (auth.status === 'ok') {
    try {
      const parsed = JSON.parse(auth.text) as {
        auth_mode?: unknown;
        OPENAI_API_KEY?: unknown;
        tokens?: { access_token?: unknown } | null;
      };
      if (parsed.auth_mode === 'apikey') return true;
      if (parsed.auth_mode === 'chatgpt') return false;
      if (parsed.tokens?.access_token) return false;
      if (typeof parsed.OPENAI_API_KEY === 'string' && parsed.OPENAI_API_KEY.trim()) return true;
    } catch {
      return false;
    }
  }

  return Boolean(env.OPENAI_API_KEY?.trim());
}

/** The model provider Harness Relay names one of the user's own endpoints in a thread's config. */
export const codexEndpointProvider = (endpointId: string): string => `harness-relay-${endpointId}`;

/**
 * The model provider of one of the user's own endpoints, which the thread's config adds to the user's
 * own (`model_providers`): its base URL, the Responses API (`/v1/responses`: vLLM, Ollama, LM Studio and
 * llama.cpp serve it), and its key in `ENDPOINT_KEY_ENV` when it has one (none sent otherwise, nor the
 * user's ChatGPT sign-in or OpenAI key).
 */
export function codexEndpointConfig(run: EndpointModel): Record<string, unknown> {
  return {
    name: `Harness Relay: ${run.endpoint.name || run.endpoint.id}`,
    base_url: run.endpoint.baseUrl,
    wire_api: 'responses',
    ...(run.endpoint.apiKey ? { env_key: ENDPOINT_KEY_ENV } : {}),
  };
}

/**
 * The config that makes one of the user's own endpoints the model provider: for the app-server and
 * the thread. Turns off Codex's native Responses `web_search` tool (`web_search: 'disabled'`),
 * which OpenAI-compatible servers such as vLLM do not recognise (they accept `function` /
 * `namespace` tools only and reject `web_search` with 400).
 */
export function codexEndpointProviderConfig(run: EndpointModel): Record<string, unknown> {
  const provider = codexEndpointProvider(run.endpoint.id);
  return { model_provider: provider, model_providers: { [provider]: codexEndpointConfig(run) }, web_search: 'disabled' };
}

/**
 * A model of the user's own endpoint whose context window Settings knows: Codex's `model_context_window`
 * (it knows none for a model not of its own catalog), and `model_auto_compact_token_limit`, the tokens
 * past which it compacts, at the window less what an answer may need (`outputReserve()`), as OpenCode
 * does. Both keys of Codex's config (its config reference; ConfigToml in codex 0.167.0). Empty otherwise.
 */
export function codexEndpointContextConfig(run: EndpointModel): Record<string, unknown> {
  const l = runLimits(run.endpoint, run.model);
  if (!l?.context) return {};
  return {
    model_context_window: l.context,
    model_auto_compact_token_limit: l.context - outputReserve({ ...l, context: l.context }, 32_000),
  };
}

/**
 * The effort a Codex run on the user's own endpoint sends: one its endpoint models offer
 * (`endpointEffort`). With none given, the one the user's Codex config sets is asked (`config/read`):
 * Codex cannot be told to send none, and one such as `xhigh`, meant for OpenAI's models, would make
 * the endpoint refuse the turn, so it becomes `medium`; with none set, none is sent. Also `medium` when
 * Codex cannot say.
 */
export async function codexEndpointEffort(
  effort: string | undefined,
  conn: { request(method: string, params?: unknown): Promise<unknown> },
  cwd: string,
): Promise<string | undefined> {
  const given = endpointEffort('codex', effort);
  if (given) return given;
  let configured: unknown;
  try {
    configured = ((await conn.request('config/read', { cwd })) as { config?: { model_reasoning_effort?: unknown } } | undefined)?.config
      ?.model_reasoning_effort;
  } catch {
    return ENDPOINT_CLI.codex.fallbackEffort;
  }
  return typeof configured === 'string' ? endpointEffort('codex', configured) : undefined;
}

/** The request that starts the run's thread, or resumes the agent's session. */
export function codexThreadRequest(
  o: Pick<
    RunOptions,
    | 'cwd'
    | 'addDirs'
    | 'permission'
    | 'systemPrompt'
    | 'model'
    | 'effort'
    | 'sessionId'
    | 'requestApproval'
    | 'mcpServers'
    | 'nativeOff'
    | 'nativeItems'
    | 'protectedPaths'
    | 'guard'
    | 'timeoutMs'
    | 'codexOpenAiBaseUrl'
  >,
  user: CodexUserMcp = NO_USER_MCP,
  platform: NodeJS.Platform = process.platform,
  /** The profile's name (`codexProfileId()`, a new one for each run). */
  profileId: string = CODEX_PROFILE,
  /** The user's own endpoint the model is on: the thread runs its model there (`codexEndpointConfig`). */
  endpoint?: EndpointModel,
): { method: 'thread/start' | 'thread/resume'; params: Record<string, unknown> } {
  const ask = Boolean(o.requestApproval) && o.permission !== 'full';
  const profile = codexProfile(o.permission, o.protectedPaths, platform, o.addDirs, o.guard);
  const config = codexConfig(
    o.permission,
    o.effort,
    o.mcpServers,
    { off: o.nativeOff ?? [], items: o.nativeItems, user },
    o.addDirs,
    turnTimeoutMs(o),
  );
  // A profile keeps the network off by itself; the legacy setting is for the legacy sandbox only.
  if (profile) delete config.sandbox_workspace_write;
  const provider = endpoint ? codexEndpointProvider(endpoint.endpoint.id) : undefined;
  // The app-server is started with it too (`codexEndpointProviderConfig`): Codex refuses a thread whose
  // `modelProvider` is not the app-server's own (codex 0.167).
  if (endpoint) Object.assign(config, codexEndpointProviderConfig(endpoint), codexEndpointContextConfig(endpoint));
  else if (o.codexOpenAiBaseUrl) config.openai_base_url = o.codexOpenAiBaseUrl;
  const model = endpoint ? endpoint.model : o.model;
  const params = {
    cwd: o.cwd,
    approvalPolicy: ask ? 'on-request' : 'never',
    // The user answers what is asked, never Codex's `auto_review` subagent, whatever the account's
    // `approvals_reviewer` says.
    approvalsReviewer: 'user',
    ...(profile ? { permissions: profileId } : { sandbox: SANDBOX[o.permission] }),
    developerInstructions: o.systemPrompt,
    ...(model ? { model } : {}),
    ...(provider ? { modelProvider: provider } : {}),
    config: profile ? { ...config, permissions: { [profileId]: profile } } : config,
  };
  return o.sessionId ? { method: 'thread/resume', params: { threadId: o.sessionId, ...params } } : { method: 'thread/start', params };
}

/**
 * Throws unless Codex runs the thread in the permission profile the request named: one that does
 * not know the field ignores it, and would run in the user's own `sandbox_mode` without a word.
 * Codex answers the profile it applied (`activePermissionProfile`, Codex 0.167).
 */
export function codexCheckProfile(params: Record<string, unknown>, response: unknown): void {
  if (typeof params.permissions !== 'string') return;
  const active = (response as { activePermissionProfile?: { id?: unknown } } | undefined)?.activePermissionProfile?.id;
  if (active !== params.permissions) throw new AgentRunError(t().codexNoProfile(typeof active === 'string' ? active : undefined));
}

const PLAN_STATUS: Record<string, PlanEntry['status']> = {
  pending: 'pending',
  inProgress: 'in_progress',
  completed: 'completed',
};

/** The folder all these paths are in, ending in its separator; '' when they share none but the root. */
export function sharedFolder(paths: string[]): string {
  if (paths.length < 2) return '';
  let prefix = paths[0]!;
  for (const p of paths.slice(1)) while (prefix && !p.startsWith(prefix)) prefix = prefix.slice(0, -1);
  const end = Math.max(prefix.lastIndexOf('/'), prefix.lastIndexOf('\\'));
  return end > 0 ? prefix.slice(0, end + 1) : '';
}

/** A folder's last two names, with its separator: "/Users/me/repo/crates/core/" → "crates/core/". */
export function folderTail(folder: string): string {
  const sep = folder.endsWith('\\') ? '\\' : '/';
  return folder.split(/[\\/]/).filter(Boolean).slice(-2).join(sep) + sep;
}

/** A tool row for a Codex thread item, or null for items that are not tool calls. */
export function describeCodexItem(item: Record<string, any>): { name: string; detail?: string } | null {
  switch (item.type) {
    case 'commandExecution':
      return { name: 'Shell', detail: clip(unwrapShell(String(item.command ?? ''))) };
    case 'fileChange': {
      const changes: any[] = Array.isArray(item.changes) ? item.changes : [];
      if (changes.length === 1) {
        // One file: its path alone, which keeps its file name when it is long, and the kind as the name
        // (one the log of actions forwarded to teammates recognises, see forwardText()).
        const kind = changes[0]?.kind?.type;
        const path = changes[0]?.path ? clipPath(String(changes[0].path)) : undefined;
        return { name: kind === 'add' ? 'Create' : kind === 'delete' ? 'Delete' : 'Edit', detail: path };
      }
      // Several files: each relative to the folder they share, so their names fit, after that folder's
      // last two names, so you can tell which part of the project they are in.
      const root = sharedFolder(changes.map((c) => String(c.path ?? '')));
      const list = changes.map((c) => `${c.kind?.type ?? 'update'} ${String(c.path ?? '').slice(root.length)}`).join(', ');
      return { name: 'Edit', detail: clip((root ? `${folderTail(root)}: ` : '') + list) || undefined };
    }
    case 'mcpToolCall':
      return { name: `${item.server ?? 'mcp'}:${item.tool ?? 'tool'}`, detail: summarizeInput(item.arguments) };
    case 'dynamicToolCall':
      return { name: String(item.tool ?? 'tool'), detail: summarizeInput(item.arguments) };
    case 'webSearch':
      // The query and action only come with item/completed; item/started has an empty query.
      return { name: 'WebSearch', detail: clip(String(item.query ?? '')) || webSearchDetail(item.action) };
    case 'imageGeneration':
      return { name: 'ImageGeneration', detail: clip(String(item.revisedPrompt ?? item.prompt ?? '')) || undefined };
    default:
      return null;
  }
}

/** How a finished tool item went: ok, plus output or a failure reason. */
function itemOutcome(item: Record<string, any>): { ok: boolean; output?: string; error?: string } {
  switch (item.type) {
    case 'commandExecution': {
      const output = item.aggregatedOutput ? tailText(String(item.aggregatedOutput)) : undefined;
      if (item.status === 'declined') return { ok: false, error: t().approvalDeclined };
      const ok = item.status === 'completed' && (item.exitCode === null || item.exitCode === undefined || item.exitCode === 0);
      return ok ? { ok, output } : { ok, output, error: item.exitCode != null ? `exit ${item.exitCode}` : undefined };
    }
    case 'fileChange':
      return item.status === 'declined'
        ? { ok: false, error: t().approvalDeclined }
        : { ok: item.status === 'completed' || item.status === undefined };
    case 'mcpToolCall': {
      if (item.error) return { ok: false, error: clip(String(item.error.message ?? item.error), 240) };
      const content = Array.isArray(item.result?.content) ? item.result.content : [];
      const text = content
        .map((c: any) => (typeof c?.text === 'string' ? c.text : ''))
        .join('\n')
        .trim();
      return { ok: item.status !== 'failed', output: text ? tailText(text) : undefined };
    }
    case 'imageGeneration': {
      if (item.status === 'declined') return { ok: false, error: t().approvalDeclined };
      const ok = item.status === 'completed' || item.status === undefined;
      const error = !ok && item.error ? clip(String(item.error.message ?? item.error), 240) : undefined;
      // Never put raw base64 `item.result` in tool output; show only the saved path when present.
      const output = ok && typeof item.savedPath === 'string' && item.savedPath ? clipPath(item.savedPath) : undefined;
      return { ok, ...(output ? { output } : {}), ...(error ? { error } : {}) };
    }
    default:
      return { ok: item.status !== 'failed' };
  }
}

/**
 * The name of a collab tool's row (the tool as the model calls it), for the calls that do not start a
 * subagent: waiting for one, sending it input, closing it (the `CollabAgentTool` values of Codex
 * 0.167.0's app-server schema).
 */
const COLLAB_TOOL_NAMES: Record<string, string> = {
  spawnAgent: 'spawn_agent',
  sendInput: 'send_input',
  resumeAgent: 'resume_agent',
  wait: 'wait',
  closeAgent: 'close_agent',
  sendMessage: 'send_message',
  followupTask: 'followup_task',
  interruptAgent: 'interrupt_agent',
  listAgents: 'list_agents',
};

/** A subagent's name from its thread's source (`thread/started`): its role, else the nickname Codex gave it. */
function codexAgentName(thread: Record<string, any>): string | undefined {
  const spawn = thread.source?.subAgent?.thread_spawn;
  const name = spawn?.agent_role || spawn?.agent_nickname || thread.name;
  return typeof name === 'string' && name ? name : undefined;
}

/**
 * Turns app-server notifications into AgentEvents: the turn's own thread's, and its subagents' threads'
 * (each thread whose `parentThreadId` is the turn's thread or another of them), whose tool items go
 * under the `spawnAgent` call that started them (`parentId`) and whose own words stay out of the chat.
 * Shapes as Codex 0.167.0's app-server schema has them (`codex app-server generate-json-schema`):
 * `thread/started` with the thread's `parentThreadId` and `source.subAgent.thread_spawn`, the
 * `collabAgentToolCall` item (`tool`, `senderThreadId`, `receiverThreadIds`, `prompt`, `model`,
 * `agentsStates`) and the `subAgentActivity` item (`agentThreadId`, `agentPath`, `kind`, `model`). Call
 * `main()` with the turn's thread once it is known; until then every notification counts as its.
 */
export function createCodexUpdateHandler(emit: (e: AgentEvent) => void) {
  /** Tool items already shown, with the detail they were shown with. */
  const started = new Map<string, string | undefined>();
  const streamedText = new Set<string>();
  const streamedThinking = new Set<string>();
  /** File paths of file-change items, to show what an approval request is about. */
  const filePaths = new Map<string, string>();
  const changed = new Map<string, Record<string, any>[]>();
  let usage = { input: 0, output: 0, seen: false };
  /** Each thread's total tokens at its last update (the turn's own, and its subagents'). */
  const threadTotals = new Map<string, number>();
  let mainThread: string | undefined;
  /** The subagents' threads: for each, the call its work goes under, once known. */
  const threads = new Map<string, string | undefined>();
  /** The `spawnAgent` calls still open (their subagent at work), with the thread each one started. */
  const spawns = new Map<string, { sender: string; thread?: string }>();
  /** What each subagent last said (its own words stay out of the chat): what it reported, once it ends. */
  const lastWords = new Map<string, string>();
  /** The subagents' names, by thread, for the rows of the calls that wait for them or write to them. */
  const names = new Map<string, string>();
  /** The text of the turn's last agent message, which a turn given an `outputSchema` answers in. */
  let lastMessage: string | undefined;
  /** Policy refusal or safety/cyber classifier model reroute detected on this turn. */
  let policyRefusal = false;
  let policyRefusalReason: string | undefined;

  const isMain = (thread: unknown) => !thread || !mainThread || thread === mainThread;

  const startTool = (item: Record<string, any>, parentId?: string) => {
    const d = describeCodexItem(item);
    if (!d || !item.id || started.has(item.id)) return;
    started.set(item.id, d.detail);
    if (item.type === 'fileChange') {
      const changes: Record<string, any>[] = Array.isArray(item.changes) ? item.changes : [];
      filePaths.set(item.id, changes.map((c) => c.path).join(', '));
      changed.set(item.id, changes);
    }
    emit({ type: 'tool_start', id: item.id, ...d, ...(parentId ? { parentId } : {}) });
  };

  /** Links a subagent's thread to the call that started it, naming the call's subagent when it can. */
  const link = (thread: string, callId: string) => {
    threads.set(thread, callId);
    const spawn = spawns.get(callId);
    if (spawn) spawn.thread = thread;
    const agent = names.get(thread);
    if (agent) emit({ type: 'tool_start', id: callId, name: COLLAB_TOOL_NAMES.spawnAgent, agent });
  };

  /** The end of a `spawnAgent` call: once its subagent ended (or never started). */
  const endSpawn = (callId: string, ok: boolean, error?: string) => {
    const spawn = spawns.get(callId);
    if (!spawn) return;
    spawns.delete(callId);
    const said = spawn.thread ? lastWords.get(spawn.thread) : undefined;
    emit({ type: 'tool_end', id: callId, ok, ...(said ? { output: tailText(said) } : {}), ...(error ? { error } : {}) });
  };

  /** A collab call (`collabAgentToolCall`): a `spawnAgent` is the subagent's row, the others rows of their own. */
  const collab = (method: string, item: Record<string, any>, parentId?: string) => {
    const receivers: string[] = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.map(String) : [];
    if (item.tool === 'spawnAgent') {
      if (!started.has(item.id)) {
        started.set(item.id, undefined);
        spawns.set(item.id, { sender: String(item.senderThreadId ?? mainThread ?? '') });
        const prompt = typeof item.prompt === 'string' ? clip(item.prompt.trim()) : '';
        emit({
          type: 'tool_start',
          id: item.id,
          name: COLLAB_TOOL_NAMES.spawnAgent,
          ...(prompt ? { detail: prompt } : {}),
          ...(item.model ? { model: String(item.model) } : {}),
          ...(parentId ? { parentId } : {}),
        });
      }
      for (const r of receivers) if (threads.get(r) !== item.id) link(r, item.id);
      if (method !== 'item/completed') return;
      // Spawned, its subagent works on: the row ends with it (its thread's turn), or now when it failed.
      if (item.status === 'failed' || item.status === 'interrupted' || !receivers.length) {
        const state = receivers.length ? item.agentsStates?.[receivers[0]] : undefined;
        endSpawn(item.id, item.status === 'completed', state?.message ? clip(String(state.message), 240) : undefined);
      }
      return;
    }
    const name = COLLAB_TOOL_NAMES[item.tool] ?? String(item.tool ?? 'agent');
    if (!started.has(item.id)) {
      started.set(item.id, undefined);
      const detail = receivers.map((r) => names.get(r) ?? r).join(', ');
      emit({ type: 'tool_start', id: item.id, name, ...(detail ? { detail: clip(detail) } : {}), ...(parentId ? { parentId } : {}) });
    }
    if (method !== 'item/completed') return;
    const states = item.agentsStates && typeof item.agentsStates === 'object' ? Object.entries(item.agentsStates) : [];
    const said = states
      .map(([r, s]: [string, any]) => (s?.message ? `${names.get(r) ?? r}: ${String(s.message)}` : ''))
      .filter(Boolean)
      .join('\n\n');
    emit({ type: 'tool_end', id: item.id, ok: item.status === 'completed', ...(said ? { output: tailText(said) } : {}) });
  };

  /** A subagent thread's notification: its tool items under its call, its last words kept for its result. */
  const subagent = (method: string, p: Record<string, any>) => {
    const thread = String(p.threadId);
    const parentId = threads.get(thread);
    switch (method) {
      case 'item/started':
      case 'item/completed': {
        const item = p.item ?? {};
        if (item.type === 'collabAgentToolCall') return collab(method, item, parentId);
        if (item.type === 'agentMessage' && method === 'item/completed' && item.text) lastWords.set(thread, String(item.text));
        if (!parentId) return;
        if (method === 'item/started') return startTool(item, parentId);
        const d = describeCodexItem(item);
        if (!d) return;
        startTool(item, parentId);
        const detail = d.detail && d.detail !== started.get(item.id) ? d.detail : undefined;
        const { ok, output, error } = itemOutcome(item);
        emit({
          type: 'tool_end',
          id: item.id,
          ok,
          ...(output ? { output } : {}),
          ...(error ? { error } : {}),
          ...(detail ? { detail } : {}),
        });
        return;
      }
      case 'turn/completed': {
        const turn = p.turn ?? {};
        if (!parentId) return;
        const failed = turn.status === 'failed' || turn.status === 'interrupted';
        endSpawn(parentId, !failed, failed && turn.error?.message ? clip(String(turn.error.message), 240) : undefined);
        return;
      }
      case 'thread/tokenUsage/updated':
        return count(thread, p);
    }
  };

  /** One model call's tokens, once per change of its thread's total (Codex sends the same count again at times). */
  const count = (thread: string, p: Record<string, any>) => {
    // One update per model call; `last` is that call's usage. Its input counts the cached tokens
    // (`cachedInputTokens` is part of it) and its output the reasoning (`reasoningOutputTokens` is
    // part of it: `totalTokens` is input plus output). Codex sends the same count again at times
    // (with its rate limits): an update whose thread total did not change is no new call.
    const last = p.tokenUsage?.last;
    const total = p.tokenUsage?.total?.totalTokens;
    if (typeof total === 'number' && total === threadTotals.get(thread)) return;
    if (typeof total === 'number') threadTotals.set(thread, total);
    if (last) {
      usage = {
        input: usage.input + (last.inputTokens ?? 0),
        output: usage.output + (last.outputTokens ?? 0),
        seen: true,
      };
    }
  };

  /** A thread that started: a subagent's, when the thread it came from is the turn's or another subagent's. */
  const threadStarted = (thread: Record<string, any>) => {
    const id = typeof thread.id === 'string' ? thread.id : '';
    const parent = typeof thread.parentThreadId === 'string' ? thread.parentThreadId : '';
    if (!id || !parent || id === mainThread || threads.has(id)) return;
    if (parent !== mainThread && !threads.has(parent)) return;
    const name = codexAgentName(thread);
    if (name) names.set(id, name);
    // The call that started it: the oldest open `spawnAgent` of the thread it came from not yet given one
    // (the call's own item names it too once it completes, which corrects this).
    const call = [...spawns].find(([, s]) => s.sender === parent && !s.thread)?.[0];
    threads.set(id, call);
    if (call) link(id, call);
  };

  function handle(method: string, p: Record<string, any>): void {
    if (method === 'thread/started') return threadStarted(p.thread ?? {});
    if (!isMain(p.threadId)) {
      if (threads.has(String(p.threadId))) subagent(method, p);
      return;
    }
    switch (method) {
      case 'item/agentMessage/delta':
        if (p.delta) {
          streamedText.add(p.itemId);
          emit({ type: 'text', text: String(p.delta) });
        }
        break;
      case 'item/reasoning/summaryTextDelta':
        if (p.delta) {
          streamedThinking.add(p.itemId);
          emit({ type: 'thinking', text: String(p.delta) });
        }
        break;
      case 'item/reasoning/summaryPartAdded':
        if (streamedThinking.has(p.itemId)) emit({ type: 'thinking', text: '\n\n' });
        break;
      case 'item/started':
        if (p.item?.type === 'collabAgentToolCall') collab(method, p.item);
        else if (p.item?.type === 'subAgentActivity') activity(p.item);
        else startTool(p.item ?? {});
        break;
      case 'item/completed': {
        const item = p.item ?? {};
        if (item.type === 'collabAgentToolCall') return collab(method, item);
        if (item.type === 'subAgentActivity') return activity(item);
        if (item.type === 'contextCompaction') return emit({ type: 'notice', text: t().cliCompacted(PROVIDER_LABEL.codex) });
        if (item.type === 'agentMessage') {
          if (typeof item.text === 'string') lastMessage = item.text;
          if (Array.isArray(item.content)) {
            const ref = item.content.find((c: any) => c?.type === 'refusal');
            if (ref) {
              policyRefusal = true;
              if (typeof ref.refusal === 'string' && ref.refusal.trim()) policyRefusalReason = clip(ref.refusal.trim(), 200);
            }
          }
          if (!streamedText.has(item.id) && item.text) emit({ type: 'text', text: String(item.text) });
          emit({ type: 'text_end' });
          break;
        }
        if (item.type === 'reasoning') {
          const summary = (Array.isArray(item.summary) ? item.summary : []).join('\n\n').trim();
          if (!streamedThinking.has(item.id) && summary) emit({ type: 'thinking', text: summary });
          break;
        }
        const d = describeCodexItem(item);
        if (!d) break;
        startTool(item);
        // A web search only says what it searched for now.
        const detail = d.detail && d.detail !== started.get(item.id) ? d.detail : undefined;
        const { ok, output, error } = itemOutcome(item);
        emit({
          type: 'tool_end',
          id: item.id,
          ok,
          ...(output ? { output } : {}),
          ...(error ? { error } : {}),
          ...(detail ? { detail } : {}),
        });
        if (ok && item.type === 'imageGeneration') {
          const data = typeof item.result === 'string' && item.result.trim() ? item.result.trim() : undefined;
          const path = typeof item.savedPath === 'string' && item.savedPath.trim() ? item.savedPath.trim() : undefined;
          const mimeType =
            typeof item.mimeType === 'string' ? item.mimeType : typeof item.mime_type === 'string' ? item.mime_type : undefined;
          const alt =
            typeof item.revisedPrompt === 'string' && item.revisedPrompt.trim()
              ? clip(item.revisedPrompt.trim(), 120)
              : typeof item.prompt === 'string' && item.prompt.trim()
                ? clip(item.prompt.trim(), 120)
                : undefined;
          if (data || path) {
            emit({
              type: 'media',
              kind: 'image',
              ...(data ? { data } : {}),
              ...(path ? { path } : {}),
              ...(mimeType ? { mimeType } : {}),
              ...(alt ? { alt } : {}),
              ...(item.id ? { toolId: String(item.id) } : {}),
            });
          }
        } else if (ok && item.type === 'mcpToolCall') {
          for (const media of extractToolMedia({ name: d.name, content: item.result?.content, rawOutput: item.result })) {
            emit({ type: 'media', ...media, ...(item.id ? { toolId: String(item.id) } : {}) });
          }
        } else if (ok && item.type === 'dynamicToolCall') {
          for (const media of extractToolMedia({
            name: d.name,
            content: item.contentItems ?? item.result?.content,
            rawOutput: item.result ?? item.output,
          })) {
            emit({ type: 'media', ...media, ...(item.id ? { toolId: String(item.id) } : {}) });
          }
        }
        break;
      }
      case 'turn/plan/updated': {
        const plan: any[] = Array.isArray(p.plan) ? p.plan : [];
        emit({ type: 'plan', entries: plan.map((s) => ({ text: String(s.step ?? ''), status: PLAN_STATUS[s.status] ?? 'pending' })) });
        break;
      }
      case 'thread/tokenUsage/updated':
        count(String(p.threadId ?? mainThread ?? ''), p);
        break;
      case 'model/rerouted':
        // `fromModel`, `toModel` and `reason` (`highRiskCyberActivity`), as Codex 0.167.0's schema has them.
        if (p.toModel) {
          const noticeText = t().cliModelSwitched(PROVIDER_LABEL.codex, String(p.fromModel ?? ''), String(p.toModel));
          emit({ type: 'notice', text: noticeText });
          if (isPolicyRerouteReason(p.reason)) {
            policyRefusal = true;
            policyRefusalReason = `${noticeText} (${String(p.reason).trim()})`;
          }
        }
        break;
    }
  }

  /**
   * A `subAgentActivity` item: a subagent started, was written to, interrupted or completed. It names
   * the subagent's model, and its name as the last part of its path. A subagent no `spawnAgent` call
   * started gets this item's row as its own.
   */
  function activity(item: Record<string, any>) {
    const thread = typeof item.agentThreadId === 'string' ? item.agentThreadId : '';
    if (!thread || !item.id) return;
    const agent = typeof item.agentPath === 'string' ? item.agentPath.split('/').filter(Boolean).pop() : undefined;
    if (agent && !names.has(thread)) names.set(thread, agent);
    const call = threads.get(thread);
    if (call && call !== item.id) {
      if (item.model) emit({ type: 'tool_start', id: call, name: COLLAB_TOOL_NAMES.spawnAgent, model: String(item.model) });
      return;
    }
    if (!call && item.kind === 'started') {
      started.set(item.id, undefined);
      spawns.set(item.id, { sender: mainThread ?? '', thread });
      threads.set(thread, item.id);
      emit({
        type: 'tool_start',
        id: item.id,
        name: 'subagent',
        ...(agent ? { agent } : {}),
        ...(item.model ? { model: String(item.model) } : {}),
      });
      return;
    }
    if (call === item.id && (item.kind === 'completed' || item.kind === 'interrupted')) endSpawn(item.id, item.kind === 'completed');
  }

  return {
    handle,
    /** The turn's own thread: other threads' notifications are its subagents', or not this turn's. */
    main(threadId: string) {
      mainThread = threadId;
    },
    /** The turn is over: a subagent still at work is cut off with it. */
    finish() {
      for (const id of [...spawns.keys()]) endSpawn(id, false, t().backgroundCutOff);
    },
    filePaths(itemId: string): string | undefined {
      return filePaths.get(itemId);
    },
    changes(itemId: string): Record<string, any>[] {
      return changed.get(itemId) ?? [];
    },
    get usage() {
      return usage.seen ? { inputTokens: usage.input, outputTokens: usage.output } : {};
    },
    /** The last agent message's text, as JSON (a turn given an `outputSchema` answers in it); undefined when it is not JSON. */
    get structured(): unknown {
      if (lastMessage === undefined) return undefined;
      try {
        return JSON.parse(lastMessage) as unknown;
      } catch {
        return undefined;
      }
    },
    get policyRefusal() {
      return policyRefusal;
    },
    get policyRefusalReason() {
      return policyRefusalReason;
    },
  };
}

/** What to show the user for an app-server approval request. */
export function codexApprovalRequest(
  method: string,
  p: Record<string, any>,
  filePaths: (itemId: string) => string | undefined,
): ApprovalRequest | null {
  const reason = p.reason ? String(p.reason) : undefined;
  switch (method) {
    case 'item/commandExecution/requestApproval':
      return { kind: 'command', detail: unwrapShell(String(p.command ?? '')), command: String(p.command ?? ''), reason };
    case 'item/fileChange/requestApproval':
      return { kind: 'edit', detail: p.grantRoot ? String(p.grantRoot) : filePaths(String(p.itemId)), reason };
    case 'item/permissions/requestApproval':
      return { kind: 'other', tool: 'permissions', detail: clip(JSON.stringify(p.permissions ?? {})), reason, grant: true };
    case 'execCommandApproval':
      const command = Array.isArray(p.command) ? p.command.join(' ') : String(p.command ?? '');
      return { kind: 'command', detail: unwrapShell(command), command, reason };
    case 'applyPatchApproval':
      return { kind: 'edit', detail: Object.keys(p.fileChanges ?? {}).join(', ') || undefined, reason };
    default:
      return null;
  }
}

/**
 * Codex asks before an MCP tool runs with an MCP elicitation marked as a tool-call approval
 * (`_meta.codex_approval_kind: "mcp_tool_call"`, Codex 0.167): what to show the user for it. Null
 * for any other elicitation (a form an MCP server wants filled in), which is declined.
 */
export function codexMcpToolApproval(p: Record<string, any>): ApprovalRequest | null {
  const meta = p?._meta;
  if (meta?.codex_approval_kind !== 'mcp_tool_call' || typeof meta.tool_name !== 'string') return null;
  const params =
    meta.tool_params && typeof meta.tool_params === 'object' && Object.keys(meta.tool_params).length ? meta.tool_params : undefined;
  return {
    kind: 'other',
    tool: p.serverName ? `${p.serverName}:${meta.tool_name}` : meta.tool_name,
    ...(params ? { detail: clip(JSON.stringify(params)) } : {}),
  };
}

/** The reply to an MCP elicitation: an accepted tool-call approval has no form, so no content. */
export function codexElicitationResponse(accept: boolean): unknown {
  return accept ? { action: 'accept', content: {}, _meta: null } : { action: 'decline', content: null, _meta: null };
}

/** The reply Codex expects for an approval request, allowed or not. */
export function codexApprovalResponse(method: string, p: Record<string, any>, allow: boolean, note?: string): unknown {
  switch (method) {
    case 'item/permissions/requestApproval':
      return allow
        ? {
            permissions: { network: p.permissions?.network ?? undefined, fileSystem: p.permissions?.fileSystem ?? undefined },
            scope: 'turn',
          }
        : { permissions: {}, scope: 'turn' };
    case 'execCommandApproval':
    case 'applyPatchApproval':
      return { decision: allow ? 'approved' : { denied: { rejection: note || 'The user declined this.' } } };
    default:
      return { decision: allow ? 'accept' : 'decline' };
  }
}

const codexTurnRunner: AgentRunner = {
  provider: 'codex',
  async run(given): Promise<RunResult> {
    if (given.signal.aborted) throw new AgentRunError(t().stopped, true);
    // On the user's own endpoint: its key in the variable its model provider names, and no other.
    const endpoint = endpointRunModel(given.backends, given.model, PROVIDER_LABEL.codex);
    const o = {
      ...given,
      protectedPaths: given.protectedPaths ?? agentProtectedReads(),
      ...(endpoint ? { env: endpointKeyEnv(given.env, endpoint) } : {}),
    };
    // A permission profile is an experimental thread field, which the client opts into.
    // As the thread's request makes it (`codexThreadRequest`): whether there is one decides the opt-in.
    const profile = codexProfile(o.permission, o.protectedPaths, process.platform, o.addDirs, o.guard);
    // A path its sandbox would read as a pattern would be left unprotected: the run does not start.
    const pattern = profile ? patternPath(o.protectedPaths) : undefined;
    if (pattern) throw new AgentRunError(t().protectedPattern(pattern));
    // Also for the whole app-server, as asking Codex what a run loads does (the thread gets them too):
    // none of these carries a secret, unlike the MCP servers, which only go in the thread's config.
    // The endpoint's model provider neither (its key is in a variable): Codex takes a thread's
    // `modelProvider` only when it is the app-server's own (codex 0.167).
    const deniedPaths = o.permission === 'edit' ? (profile ? o.protectedPaths : []) : undefined;
    const team = o.hooks && codexTeamHooks(o.hooks, o.cwd, deniedPaths, o.env.SHELL);
    // Leaving out native hooks is per-hook while Relay's hooks are installed. Keep Codex's own
    // feature setting as it is, and fail before starting the turn if Codex cannot load these hooks.
    const nativeOff = team ? o.nativeOff?.filter((part) => part !== 'hooks') : o.nativeOff;
    const args = [
      'app-server',
      '-c',
      'model_reasoning_summary="auto"',
      ...codexTelemetryArgs(),
      ...codexOverrideArgs(codexNativeConfig(nativeOff ?? [], o.nativeItems)),
      ...(team ? codexOverrideArgs(team.config) : []),
      ...(endpoint
        ? codexOverrideArgs(codexEndpointProviderConfig(endpoint))
        : o.codexOpenAiBaseUrl
          ? codexOverrideArgs({ openai_base_url: o.codexOpenAiBaseUrl })
          : []),
    ];

    let child: ChildProcess | undefined;
    let threadId: string | undefined;
    let turnId: string | undefined;
    let userAborted = false;
    let failure: string | undefined;
    const stop = new AbortController();
    const stopSoon = (ms: number) => setTimeout(() => stop.abort(), ms).unref();

    const conn = new JsonRpcConnection((line) => child?.stdin?.write(line + '\n'), { versionField: false });
    const updates = createCodexUpdateHandler(o.onEvent);
    let resolveTurn: (turn: Record<string, any>) => void = () => {};
    const turnDone = new Promise<Record<string, any>>((r) => (resolveTurn = r));

    conn.onNotification = (method, params) => {
      // A request of Codex's it no longer waits for (codex 0.167 resolves a network approval itself when
      // the connection that asked for it ends): its card says so, and no answer goes.
      if (method === 'serverRequest/resolved') return void conn.withdraw(params?.requestId);
      // The turn's own error, not a subagent thread's (one names its thread: only this turn's, or none).
      if (method === 'error' && params?.error?.message && (!params.threadId || !threadId || params.threadId === threadId))
        failure = String(params.error.message);
      if (!threadId) return; // startup noise
      // Other threads: the handler keeps those of this turn's subagents (their items go under their call).
      if (method === 'thread/started' || params?.threadId !== threadId) return updates.handle(method, params ?? {});
      if (method === 'turn/completed') {
        o.onSteer?.(undefined);
        resolveTurn(params.turn ?? {});
      } else updates.handle(method, params);
    };
    conn.onRequest = async (method, params, withdrawn) => {
      if (method === 'item/tool/requestUserInput') return { answers: {} };
      // Asked only of clients that take the experimental API, as a profile needs.
      if (method === 'currentTime/read') return { currentTimeAt: Math.floor(Date.now() / 1000) };
      if (method === 'mcpServer/elicitation/request') {
        const tool = codexMcpToolApproval(params ?? {});
        if (!tool || !o.requestApproval) return codexElicitationResponse(false);
        return codexElicitationResponse((await o.requestApproval(tool, withdrawn)).allow);
      }
      const req = codexApprovalRequest(method, params ?? {}, (id) => updates.filePaths(id));
      if (!req) throw new RpcError(-32601, `${method} is not supported`);
      // A change to one of the team's protected paths: refused without asking.
      if (codexGuardRefuses(method, params ?? {}, updates.changes(String(params?.itemId)), o.guard, o.cwd)) {
        return codexApprovalResponse(method, params ?? {}, false, t().guardRefused);
      }
      const answer = o.requestApproval ? await o.requestApproval(req, withdrawn) : { allow: false };
      return codexApprovalResponse(method, params ?? {}, answer.allow, answer.note);
    };

    const onAbort = () => {
      userAborted = true;
      if (threadId && turnId) void conn.request('turn/interrupt', { threadId, turnId }).catch(() => undefined);
      stopSoon(2000);
    };
    o.signal.addEventListener('abort', onAbort, { once: true });

    const exited = runProcess({
      bin: o.bin,
      args,
      cwd: o.cwd,
      env: o.env,
      signal: stop.signal,
      timeoutMs: turnTimeoutMs(o),
      keepStdinOpen: true,
      onSpawn: (c) => (child = c),
      onLine: conn.handleLine,
    }).then(
      (res) => {
        const why = res.timedOut ? t().timedOut : tail(res.stderr) || t().exitedWithoutTurn('codex', res.code);
        conn.close(new AgentRunError(why));
        resolveTurn({ status: 'failed', error: { message: why } });
        return res;
      },
      (err: Error) => {
        conn.close(err);
        resolveTurn({ status: 'failed', error: { message: err.message } });
        throw err;
      },
    );
    exited.catch(() => undefined); // surfaced through the requests and the turn instead

    try {
      await conn.request('initialize', {
        clientInfo: { name: 'harness_relay', title: 'Harness Relay', version: '0.1.0' },
        capabilities: profile ? { experimentalApi: true } : null,
      });
      conn.notify('initialized');
      const effort = endpoint ? await codexEndpointEffort(o.effort, conn, o.cwd) : o.effort;
      const bound =
        team &&
        codexBindTeamHooks(await codexListTeamHooks(conn, { cwds: [o.cwd] }), team.definitions, o.nativeOff?.includes('hooks') ?? false);
      const { method, params } = codexThreadRequest(
        { ...o, effort, nativeOff },
        await codexUserMcp(conn, o),
        process.platform,
        codexProfileId(),
        endpoint,
      );
      if (bound) {
        const config = params.config as Record<string, unknown>;
        config['hooks.state'] = { ...(config['hooks.state'] as Record<string, unknown> | undefined), ...bound.state };
      }
      const thread = await conn.request(method, params);
      codexCheckProfile(params, thread);
      threadId = String(thread?.thread?.id ?? o.sessionId ?? '');
      if (!threadId) throw new AgentRunError(t().exitedWithoutTurn('codex', null));
      updates.main(threadId);
      o.onEvent({ type: 'session', sessionId: threadId });
      if (userAborted) throw new AgentRunError(t().stopped, true);
      const list = bound && (await codexListTeamHooks(conn, { threadId }));
      const checked = bound && list ? { list, keys: codexVerifyTeamHooks(list, bound.bindings) } : undefined;
      await codexConfirmLeftOut(conn, o, threadId, checked);
      // Stopped during the check: there is no turn to interrupt yet, so do not start one.
      if (userAborted) throw new AgentRunError(t().stopped, true);

      // The lead agent's turns ask its maker's models for their answer's shape (this turn only); not on
      // the user's own endpoint, which may not take it.
      const outputSchema = endpoint ? undefined : o.outputSchema;
      const started = await conn.request('turn/start', {
        threadId,
        input: [
          { type: 'text', text: o.prompt, text_elements: [] },
          ...(o.images ?? []).map((img) => ({ type: 'localImage', path: img.path })),
        ],
        ...(outputSchema ? { outputSchema } : {}),
      });
      turnId = started?.turn?.id;
      // Steering: a message the user sends now goes into this turn (`codexSteer`), until it completes.
      if (turnId) o.onSteer?.((text) => codexSteer(conn, threadId!, turnId!, text));
      const turn = await turnDone;
      updates.finish();

      if (userAborted) throw new AgentRunError(t().stopped, true);
      if (turn.status === 'failed' || turn.status === 'interrupted') {
        const err = turn.error ?? {};
        const message = [err.message, err.additionalDetails].filter(Boolean).join('\n') || failure;
        const isPolicy = updates.policyRefusal || isPolicyRefusalErrorText(message || '');
        // Codex says what kind of failure it was: Harness Relay tries again, or moves the turn, by it.
        throw new AgentRunError(
          message || t().exitedWithoutTurn('codex', null),
          false,
          undefined,
          codexErrorKind(err.codexErrorInfo),
          isPolicy,
        );
      }
      const structured = outputSchema ? updates.structured : undefined;
      return {
        sessionId: threadId,
        ...updates.usage,
        ...(structured !== undefined ? { structured } : {}),
        ...(updates.policyRefusal
          ? { policyRefusal: true, ...(updates.policyRefusalReason ? { policyRefusalReason: updates.policyRefusalReason } : {}) }
          : {}),
      };
    } catch (err) {
      if (userAborted) throw new AgentRunError(t().stopped, true);
      if (err instanceof AgentRunError) throw err;
      throw new AgentRunError(err instanceof Error ? err.message : String(err));
    } finally {
      o.onSteer?.(undefined);
      o.signal.removeEventListener('abort', onAbort);
      child?.stdin?.end();
      stopSoon(3000);
      await exited.catch(() => undefined);
    }
  },
};

/**
 * Sends a message into the running turn: `turn/steer { threadId, input, expectedTurnId }`, which Codex
 * refuses when that turn is no longer the active one (it completed in between), and answers with the
 * turn's id once it took the input into it (`TurnSteerParams` / `TurnSteerResponse` in codex 0.167.0's
 * `codex app-server generate-json-schema`; not experimental). True only when it answered so.
 */
export async function codexSteer(
  conn: { request(method: string, params?: unknown): Promise<any> },
  threadId: string,
  turnId: string,
  text: string,
): Promise<boolean> {
  try {
    const r = await conn.request('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text, text_elements: [] }] });
    return typeof r?.turnId === 'string' && r.turnId !== '';
  } catch {
    return false;
  }
}

/**
 * Whether this Codex cannot load a permission profile of Harness Relay's: seen with Codex 0.167 on
 * Linux (DGX Spark, Ubuntu 24.04), where a turn in any profile but Codex's own fails sending its
 * request ("failed to load workspace requirements: invalid input parameter"). Then, for the rest of
 * the server's run, Codex gets its legacy sandbox mode for the permission instead: its writes and
 * network as before, without the deny list (`docs/sandboxing.md`).
 */
let profilesUnavailable = false;

/** The message of a turn whose permission profile Codex could not load. */
export const CODEX_PROFILE_LOAD_FAILED = /failed to load workspace requirements/i;

export const codexRunner: AgentRunner = {
  provider: 'codex',
  async run(o): Promise<RunResult> {
    // Codex's legacy sandbox mode: no profile, so neither the deny list nor the team's protected paths.
    const legacy = { ...o, protectedPaths: [], guard: undefined };
    if (profilesUnavailable) return codexTurnRunner.run(legacy);
    try {
      return await codexTurnRunner.run(o);
    } catch (err) {
      const profiled = codexProfile(o.permission, o.protectedPaths ?? agentProtectedReads(), process.platform, o.addDirs, o.guard);
      if (!profiled || !(err instanceof AgentRunError) || err.aborted || !CODEX_PROFILE_LOAD_FAILED.test(err.message)) throw err;
      profilesUnavailable = true;
      if (o.hooks && o.permission === 'edit') throw new AgentRunError(t().codexHooksUnprotected);
      console.warn(`[codex] it cannot load a permission profile here (${err.message}): using its legacy sandbox, without the deny list`);
      return codexTurnRunner.run(legacy);
    }
  },
};

/** For tests: forget that profiles were found not to load. */
export function resetCodexProfiles(): void {
  profilesUnavailable = false;
}
