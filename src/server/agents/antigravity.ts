import type { ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { versionBefore } from '../../shared/cliVersions';
import { GATEWAY_SERVER_NAME, PROVIDER_LABEL, type Permission } from '../../shared/types';
import { cachedCliVersion, cliVersion } from '../cliVersion';
import { isPublishCommand } from '../commands';
import { findOnPath } from '../executable';
import { t } from '../i18n';
import { converse, runProcess, runSync, tail } from '../process';
import { agentProtectedReads, isOutsideRel, patternPath, realPath } from '../protect';
import { allowReadOnlyCommand, extractCommandCwd } from '../readOnlyCommand';
import { googleOwnModel } from '../roleGuides';
import { ANTIGRAVITY_HOME_ENV, ANTIGRAVITY_KEY_ONLY_ENV } from '../settings';
import { antigravityTelemetryFlagAllowed, applyAgentTelemetryEnv, telemetryDisabled } from '../telemetry';
import {
  JsonRpcConnection,
  RpcError,
  acpContentText,
  acpMcpServers,
  acpPrompt,
  acpTokens,
  answerPermission,
  type AcpDecision,
  AcpEndedCalls,
  askUnlessEnded,
  endedAnswer,
} from './acp';
import { extractContentMedia, extractToolMedia } from './media';
import {
  AgentRunError,
  TURN_TIMEOUT_MS,
  turnTimeoutMs,
  clip,
  clipPath,
  summarizeInput,
  tailText,
  type AgentEvent,
  type AgentRunner,
  type ApprovalRequest,
  type RunOptions,
  type RunResult,
  type SteerTurn,
} from './types';
import { guardedNow, isGuarded, type WriteGuard } from '../writeGuard';
import { fitPromptToBytes } from '../promptFit';

/*
 * Antigravity runs as an ACP agent (`agy acp`: JSON-RPC over stdin/stdout), like Grok and Cursor. What
 * its ACP server does, as read from agy 1.5.6 and checked again with agy 1.6.2 (on a Gemini API key,
 * against a stand-in for the Gemini API):
 *
 * - In its `default` mode it asks (`session/request_permission`, allow-once or deny-once) before every
 *   command, every write and edit (unless covered by `permissions.allow`), and every read outside the
 *   workspace; it reads in the workspace and searches the web without asking. Its `toolPermission`
 *   setting applies over ACP (`proceed-in-sandbox` or `always-proceed` would run commands without
 *   asking), so each run gets settings of its own (`--cli_dir_name`: a folder in the account's
 *   `antigravity-cli` folder, removed after the run) with `toolPermission: "request-review"`, so every
 *   shell command still comes to Harness Relay.
 * - Its terminal sandbox (`--sandbox` + `enableTerminalSandbox: true`: Seatbelt on macOS, kernel
 *   namespaces on Linux, AppContainer on Windows 11 24H2+): over ACP agy still creates its backend with
 *   `workspaceDirs=[]`, so `--sandbox` alone blocks reading and writing the working directory. From agy
 *   1.6.2, however, `permissions.allow` and `permissions.deny` in the run's `settings.json` DO govern
 *   the sandbox mounts and file tools over ACP: `read_file(<dir>)` mounts a working directory read-only
 *   (read-only mode), `write_file(<dir>)` mounts it read-write (edit mode), and `permissions.deny`
 *   blocks protected paths, shared user caches (`~/.cache`, `~/Library/Caches`), top-level agent config
 *   folders/git hooks, and `WriteGuard` paths in both Seatbelt and `write_file`. Network (including
 *   loopback) is blocked by default. Because `--sandbox` fails open when a host lacks OS sandbox
 *   support (Ubuntu with `apparmor_restrict_unprivileged_userns=1`, containers blocking userns, older
 *   Windows), Harness Relay enables `--sandbox` below full access only when `agy` is at least
 *   `ANTIGRAVITY_SANDBOX_MIN_VERSION` and `antigravitySandboxAvailable()` verifies the host OS primitive
 *   works (macOS Seatbelt, Linux unprivileged userns; native Windows stays unsandboxed). Whenever the
 *   sandbox is active, a command requesting `BypassSandbox: true` is never auto-allowed and its card
 *   marks `outsideSandbox: true`. Where the sandbox is unavailable or `agy` is older, Harness Relay runs
 *   without `--sandbox` and asks about every non-read-only command with `outsideSandbox: true`.
 * - Full access: `--dangerously-skip-permissions` (nothing asks, no sandbox).
 * - A refused call ends its turn: Antigravity tells the model nothing and stops (`stopReason:
 *   "end_turn"`), whatever the answer's `_meta` says.
 * - The briefing goes into its system prompt (`_meta.antigravity.systemPrompt.append` on `session/new`
 *   and `session/resume`, which it advertises). Each one sent is added to the session's system prompt,
 *   so a resumed session is given it again only when it changed.
 * - Its `session/prompt` user message has a hard 192,000-byte (UTF-8) cap after agy wraps it in
 *   `<USER_REQUEST>…</USER_REQUEST>` plus `<ADDITIONAL_METADATA>` / `<USER_SETTINGS_CHANGE>`
 *   (~400–800 bytes), silently slicing from the tail and appending `<truncated N bytes>` (seen on
 *   agy 1.6.1). Because Harness Relay puts the newest messages and turn cue at the end, prompts are
 *   kept within `ANTIGRAVITY_MAX_PROMPT_BYTES`: main turns first compact older history into
 *   `<carry_over_snapshot>`, and `fitAntigravityPrompt()` guards every prompt and steer as a tail-
 *   preserving last resort.
 * - Its home has no variable: `--gemini-dir` moves the whole `.gemini` folder for `agy acp`.
 * - Model and thinking level are the session's config options `model` and `thought_level`; a resumed
 *   session starts again on the account's default model, so both are set on every turn they are given.
 * - Once a quota is used up, it runs on the account's AI credits only when they are turned on: its own
 *   CLI turns them on when its settings say so (`useG1Credits`) or the Antigravity app's do
 *   (`antigravityAiCredits`), but its ACP server reads the run's settings alone (agy 1.5.14, seen in
 *   its `applySettings`), so a run's settings carry that choice (`antigravityRunSettings`).
 * - It signs in two ways: with a Gemini API key (`GEMINI_API_KEY`, and `modelProvider: "gemini"` in the
 *   run's settings, without which agy does not use the key), or with the Google sign-in agy keeps (its
 *   own `oauth-personal` flow, `agy acp --login`), a Google AI plan's. Google's FAQ for Antigravity says
 *   third-party software may not reach it on a consumer sign-in; a Google staff reply on its developer
 *   forum (2026-11-02, as https://altsol.tw/antigravity-acp-third-party-policy reports it) allows the
 *   unmodified agy binary in an ACP client, signed in with its own Google sign-in, one person driving it,
 *   on the plan's Gemini models only; a Google collaborator (google-antigravity/antigravity-cli#1493)
 *   adds that another agent or a background queue driving agy, or overriding its system identity, is
 *   not permitted on a consumer sign-in. So Harness Relay starts the user's own agy as it is, over ACP,
 *   never reads or moves its sign-in, and runs it on Google's own models only, whichever way it signs in
 *   (`antigravityGoogleModel`): another maker's default model is left out of the run and a member's is
 *   refused, and a session on another model is moved to one of Google's (`setAntigravityOptions`). The
 *   rest (who drives it, what its briefing adds to its system prompt) is the user's: see the user guide.
 */

/** The `.gemini` folder of an account (`ANTIGRAVITY_HOME_ENV`), else the user's own. */
export function antigravityGeminiDir(env: NodeJS.ProcessEnv, home = homedir()): string {
  const root = env[ANTIGRAVITY_HOME_ENV];
  return join(root ? root : home, '.gemini');
}

/** The account's CLI folder, where its settings, conversations and logs are. */
export function antigravityAppDir(env: NodeJS.ProcessEnv, home = homedir()): string {
  return join(antigravityGeminiDir(env, home), 'antigravity-cli');
}

/** The settings in `file` (a JSON object), or none when it is missing or not one. */
function readSettings(file: string): Record<string, any> | undefined {
  try {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether an Antigravity model is one of Google's own (Gemini): its id names Gemini, and the name agy
 * gives it, when known, names no other family (Claude, GPT, GPT-OSS and the other open weights:
 * `googleOwnModel`). Antigravity also offers other makers' models on a Google AI plan (Claude Sonnet
 * and Opus, GPT-OSS), which Harness Relay never runs. The id decides, as it is what a run sets: a model
 * whose id says no maker (an Orchestrator not named after Gemini) is not taken for Google's.
 */
export function antigravityGoogleModel(id: string, name?: string): boolean {
  return googleOwnModel(id, name);
}

/**
 * Whether the Antigravity app's settings, which agy shares (`config/config.json` beside the CLI
 * folder, its `userSettings`), turn AI credits on. agy's own CLI then turns them on too, whatever its
 * own settings say ("inherited useG1Credits=true" in its log).
 */
export function antigravitySharedAiCredits(appDir: string): boolean {
  const c = readSettings(join(dirname(appDir), 'config', 'config.json'));
  const s = (c?.userSettings ?? c?.user_settings) as Record<string, unknown> | undefined;
  return s?.useAiCredits === true || s?.use_ai_credits === true;
}

/**
 * Whether the account runs on its AI credits once a quota is used up, as agy's own CLI decides: its
 * Use AI Credits setting (`useG1Credits`), or the Antigravity app's (`antigravitySharedAiCredits`).
 */
export function antigravityAiCredits(appDir: string): boolean {
  return readSettings(join(appDir, 'settings.json'))?.useG1Credits === true || antigravitySharedAiCredits(appDir);
}

/**
 * agy opens a browser on this computer to sign in, unless it finds itself in an SSH session: then it
 * prints the link (and waits for the code on its standard input). It has no other switch for it.
 */
export const ANTIGRAVITY_NO_BROWSER = { SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0' } as const;

/**
 * The environment of a command that asks Antigravity something (`agy models`, `agy -p /skills`, its
 * sign-in and sign-out): an account's home as `HOME` (`USERPROFILE` on Windows), since only `agy acp`
 * takes `--gemini-dir`, and no browser opened (`ANTIGRAVITY_NO_BROWSER`) when it finds itself signed
 * out; Harness Relay's own variable is not passed on.
 */
export function antigravityProbeEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const root = env[ANTIGRAVITY_HOME_ENV];
  const out: NodeJS.ProcessEnv = { ...env, ...ANTIGRAVITY_NO_BROWSER };
  delete out[ANTIGRAVITY_HOME_ENV];
  delete out[ANTIGRAVITY_KEY_ONLY_ENV];
  if (root) out[platform === 'win32' ? 'USERPROFILE' : 'HOME'] = root;
  return applyAgentTelemetryEnv('antigravity', out, undefined, platform);
}

/**
 * The settings a question to Antigravity needs for this one command (`agy --settings`, never saved):
 * with a Gemini API key, `modelProvider: "gemini"`, without which agy does not use the key and answers
 * as if signed out. Placed before the subcommand (`agy --settings … models`); `-p` takes it after.
 */
export function antigravityProbeSettings(env: NodeJS.ProcessEnv): string[] {
  return antigravityOnKey(env) ? ['--settings', JSON.stringify({ modelProvider: 'gemini' })] : [];
}

/** Whether there is a Gemini API key (`GEMINI_API_KEY`, its own or, for the default account, the server's): blanks are none. */
export function antigravityHasKey(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.GEMINI_API_KEY?.trim());
}

/** Whether this is an account that runs on its own Gemini API key only (`ANTIGRAVITY_KEY_ONLY_ENV`). */
export function antigravityKeyOnly(env: NodeJS.ProcessEnv): boolean {
  return env[ANTIGRAVITY_KEY_ONLY_ENV] === '1';
}

/**
 * Whether a run is on a Gemini API key (its own, or an account's that runs on one only), not on the
 * Google sign-in agy keeps: the Gemini API serves Google's models alone.
 */
export function antigravityOnKey(env: NodeJS.ProcessEnv): boolean {
  return antigravityHasKey(env) || antigravityKeyOnly(env);
}

/**
 * Signs Antigravity out (its ACP `logout`, which drops the Google sign-in it keeps), in the account's
 * home. Resolves once agy answered; fails with what went wrong otherwise.
 */
export async function antigravityLogout(bin: string, env: NodeJS.ProcessEnv, timeoutMs = 30_000): Promise<void> {
  let error: string | undefined;
  let done = false;
  const failed = (msg: Record<string, any>) => String(msg.error?.data?.message ?? msg.error?.message ?? 'error');
  const own: NodeJS.ProcessEnv = { ...env, ...ANTIGRAVITY_NO_BROWSER };
  delete own[ANTIGRAVITY_HOME_ENV];
  delete own[ANTIGRAVITY_KEY_ONLY_ENV];
  const telemetryFlag = antigravityTelemetryFlagAllowed(await cachedCliVersion(bin, env)) ? ['--disable-telemetry'] : [];
  const res = await converse({
    bin,
    args: ['acp', ...telemetryFlag, ...(env[ANTIGRAVITY_HOME_ENV] ? ['--gemini-dir', antigravityGeminiDir(env)] : [])],
    cwd: homedir(),
    env: applyAgentTelemetryEnv('antigravity', own),
    timeoutMs,
    open: (write) => write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } }),
    onMessage: (msg, write, finish) => {
      if (msg.method !== undefined) return;
      if (msg.error) {
        error = failed(msg);
        finish();
      } else if (msg.id === 1) write({ jsonrpc: '2.0', id: 2, method: 'logout', params: {} });
      else if (msg.id === 2) {
        done = true;
        finish();
      }
    },
  });
  if (!done) throw new Error(error ?? (res.timedOut ? t().timedOut : tail(res.stderr, 300) || t().logoutFailed(null)));
}

/** How the folders of runs' own settings begin, in the account's CLI folder. */
export const ANTIGRAVITY_RUN_PREFIX = 'harness-relay-';

/**
 * The oldest `agy` version checked to honour `permissions.allow` / `permissions.deny` over ACP so
 * `--sandbox` mounts the chat's working directories (read-only or read-write) and enforces denies.
 */
export const ANTIGRAVITY_SANDBOX_MIN_VERSION = '1.6.2';

/**
 * Whether a run turns on Antigravity's own terminal sandbox: only below full access, on an `agy`
 * version that honours `permissions` mounts over ACP, when this computer's OS sandbox primitive
 * works (`antigravitySandboxAvailable`), and when every protected path and working directory can be
 * encoded in `agy`'s rule syntax (`antigravitySandboxPathsSafe`). Mirrored in `bend/permissions.bend`
 * (`antigravity_sandbox_active`).
 */
export function antigravitySandboxEnabled(
  permission: Permission,
  version: string | undefined,
  hostAvailable: boolean,
  pathsSafe = true,
): boolean {
  if (permission === 'full') return false;
  if (!hostAvailable || !version || !pathsSafe) return false;
  return versionBefore(version, ANTIGRAVITY_SANDBOX_MIN_VERSION) === false;
}

/**
 * Whether every protected path and working directory (both as given and resolved via `realPath`)
 * can be safely encoded in `agy`'s `read_file(...)` / `write_file(...)` rule syntax without being
 * silently dropped. If any path fails this check, callers fail closed by falling back to unsandboxed
 * approvals where Harness Relay checks exact paths itself.
 */
export function antigravitySandboxPathsSafe(protectedPaths: readonly string[], workDirs: readonly string[]): boolean {
  for (const p of [...protectedPaths, ...workDirs]) {
    if (!safeRulePath(p) || !safeRulePath(realPath(p))) return false;
  }
  return true;
}

const SANDBOX_PROBE_OK_TTL_MS = 10 * 60_000;
const SANDBOX_PROBE_FAIL_TTL_MS = 30_000;
let sandboxProbeCache: { key: string; at: number; ok: boolean } | undefined;

/** Clears the cached host sandbox probe result (for tests). */
export function resetAntigravitySandboxProbe(): void {
  sandboxProbeCache = undefined;
}

/**
 * Whether this computer can run Antigravity's terminal sandbox without failing open (`agy --sandbox`
 * silently drops sandboxing on hosts without OS sandbox support):
 * - macOS: Seatbelt (`/usr/bin/sandbox-exec`) runs a trivial profile cleanly.
 * - Linux: `agy` creates kernel namespaces directly (not through `/usr/bin/bwrap`), so Ubuntu's
 *   `apparmor_restrict_unprivileged_userns=1` blocks it even when Harness Relay's bwrap profile is
 *   installed; verified by checking that sysctl and probing `unshare --user --map-root-user --mount
 *   --net /bin/true`.
 * - Windows / other: returns false (AppContainer availability over ACP is not probed).
 */
export function antigravitySandboxAvailable(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  if (platform !== 'darwin' && platform !== 'linux') return false;
  const key = `${platform}\0${env.PATH ?? ''}`;
  const now = Date.now();
  if (
    sandboxProbeCache &&
    sandboxProbeCache.key === key &&
    now - sandboxProbeCache.at < (sandboxProbeCache.ok ? SANDBOX_PROBE_OK_TTL_MS : SANDBOX_PROBE_FAIL_TTL_MS)
  ) {
    return sandboxProbeCache.ok;
  }
  let ok = false;
  if (platform === 'darwin') {
    const r = runSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true'], { timeoutMs: 3000 });
    ok = !r.error && r.status === 0;
  } else {
    let restricted = false;
    try {
      restricted = readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1';
    } catch {
      // absent on kernels without AppArmor userns restriction
    }
    if (!restricted) {
      const unshare = findOnPath('unshare', env, 'linux');
      if (unshare) {
        const r = runSync(unshare, ['--user', '--map-root-user', '--mount', '--net', '/bin/true'], { timeoutMs: 3000 });
        ok = !r.error && r.status === 0;
      }
    }
  }
  sandboxProbeCache = { key, at: now, ok };
  return ok;
}

/**
 * The arguments of a run: its home (`--gemini-dir`, when the account has one of Harness Relay's own),
 * its own settings folder (`--cli_dir_name`, relative to the CLI folder: agy takes no absolute one),
 * `--sandbox` below full access when its terminal sandbox is active, and in full access nothing asks.
 */
export function antigravityArgs(
  env: NodeJS.ProcessEnv,
  permission: Permission,
  runDir: string,
  sandboxed = false,
  disableTelemetry = false,
): string[] {
  return [
    'acp',
    ...(env[ANTIGRAVITY_HOME_ENV] ? ['--gemini-dir', antigravityGeminiDir(env)] : []),
    '--cli_dir_name',
    runDir,
    ...(disableTelemetry ? ['--disable-telemetry'] : []),
    ...(permission === 'full' ? ['--dangerously-skip-permissions'] : sandboxed ? ['--sandbox'] : []),
  ];
}

/** What a sandboxed Antigravity run needs to build its `settings.json` `permissions` rules. */
export interface AntigravitySandboxPolicy {
  permission: 'read-only' | 'edit';
  cwd: string;
  addDirs?: readonly string[];
  readDirs?: readonly string[];
  attachmentsDir?: string;
  protectedPaths?: readonly string[];
  guard?: WriteGuard;
}

/** Formats a path for agy's `read_file(<path>)` / `write_file(<path>)` rule syntax, skipping unsafe characters. */
function safeRulePath(path: string): string | undefined {
  const cleaned = path.replace(/[\\/]+$/, '') || path;
  if (!cleaned || /[)\r\n\0]/.test(cleaned)) return undefined;
  return cleaned;
}

/** Both the path as given and its resolved real path (deduped), filtered for safe rule syntax. */
function ruleSpellings(path: string): string[] {
  const out = new Set<string>();
  for (const p of [path, realPath(path)]) {
    const s = safeRulePath(p);
    if (s) out.add(s);
  }
  return [...out];
}

/** Whether `outer` equals or encloses `inner` (real paths resolved). */
function encloses(outer: string, inner: string): boolean {
  const rel = relative(realPath(resolve(outer)), realPath(resolve(inner)));
  return rel === '' || !isOutsideRel(rel);
}

/** Submodule `.git/modules/<name>/hooks` and `…/config` paths inside `dir`, scanned safely to a shallow depth. */
function submoduleGitConfigs(dir: string): string[] {
  const modulesDir = join(dir, '.git', 'modules');
  const out: string[] = [];
  const walk = (at: string, depth: number) => {
    if (depth > 3) return;
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const sub = join(at, e.name);
      if (existsSync(join(sub, 'HEAD')) || existsSync(join(sub, 'config')) || existsSync(join(sub, 'hooks'))) {
        out.push(join(sub, 'hooks'), join(sub, 'config'));
      }
      walk(sub, depth + 1);
    }
  };
  walk(modulesDir, 0);
  return out;
}

/**
 * The `permissions` rules written into a sandboxed run's `settings.json`:
 * - `allow`: workspace directories (`write_file` in edit mode, `read_file` in read-only mode), extra
 *   read directories (`readDirs`, `attachmentsDir`), user git config files (never `~/.config/git` as a
 *   whole, which may hold `credentials`), and on macOS `/var/db/xcode_select_link` + CommandLineTools so
 *   `/usr/bin/git` runs inside Seatbelt.
 * - `deny`: `protectedPaths` (`read_file` and `write_file`), shared user caches (`~/.cache`,
 *   `XDG_CACHE_HOME`, `~/Library/Caches` on macOS: agy's default sandbox mounts caches writable) unless
 *   they enclose a workspace directory, and in edit mode top-level agent config paths (`AGENT_CONFIG`,
 *   `.github/<GITHUB_AGENT_CONFIG>`, `.git/hooks`, `.git/config`, submodule git hooks/config) plus
 *   `WriteGuard` paths (existing matches from `guardedNow` and literal/single-star patterns).
 */
export function antigravitySandboxPermissions(
  policy: AntigravitySandboxPolicy,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  platform: NodeJS.Platform = process.platform,
): { allow: string[]; deny: string[] } {
  const allow = new Set<string>();
  const deny = new Set<string>();
  const workDirs = [policy.cwd, ...(policy.addDirs ?? [])];
  const protectedPaths = policy.protectedPaths ?? [];
  const isProtectedPath = (p: string) => protectedPaths.some((prot) => encloses(prot, p));

  const wsOp = policy.permission === 'edit' ? 'write_file' : 'read_file';
  for (const d of workDirs) {
    for (const s of ruleSpellings(d)) allow.add(`${wsOp}(${s})`);
  }
  for (const d of [...(policy.readDirs ?? []), ...(policy.attachmentsDir ? [policy.attachmentsDir] : [])]) {
    if (!d || isProtectedPath(d)) continue;
    for (const s of ruleSpellings(d)) allow.add(`read_file(${s})`);
  }

  // User git config files (read-only, never the whole `~/.config/git` folder which may hold credentials).
  const xdgGit = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'git');
  for (const f of [join(home, '.gitconfig'), ...['config', 'ignore', 'attributes'].map((n) => join(xdgGit, n))]) {
    if (existsSync(f) && !isProtectedPath(f)) {
      for (const s of ruleSpellings(f)) allow.add(`read_file(${s})`);
    }
  }

  // On macOS, `/usr/bin/git` is an xcrun shim that reads `/var/db/xcode_select_link` and CommandLineTools.
  if (platform === 'darwin') {
    const xcodeLink = '/var/db/xcode_select_link';
    try {
      lstatSync(xcodeLink);
      allow.add(`read_file(${xcodeLink})`);
      try {
        const target = safeRulePath(realpathSync(xcodeLink));
        if (target) allow.add(`read_file(${target})`);
      } catch {
        // dangling symlink: xcrun falls back to CommandLineTools once it can inspect the link
      }
    } catch {
      // absent
    }
    const clt = '/Library/Developer/CommandLineTools';
    if (existsSync(clt)) allow.add(`read_file(${clt})`);
  }

  // Protected paths: blocked from both reading and writing (tools and sandboxed commands).
  for (const p of protectedPaths) {
    for (const s of ruleSpellings(p)) {
      deny.add(`read_file(${s})`);
      deny.add(`write_file(${s})`);
    }
  }

  // Shared user caches that agy's default sandbox mounts writable (blocked for writes unless inside/enclosing a workspace).
  const caches = [
    join(home, '.cache'),
    ...(env.XDG_CACHE_HOME && isAbsolute(env.XDG_CACHE_HOME) ? [env.XDG_CACHE_HOME] : []),
    ...(platform === 'darwin' ? [join(home, 'Library', 'Caches')] : []),
  ];
  for (const c of caches) {
    if (workDirs.some((w) => encloses(c, w) || encloses(w, c))) continue;
    for (const s of ruleSpellings(c)) deny.add(`write_file(${s})`);
  }

  if (policy.permission === 'edit') {
    for (const d of workDirs) {
      for (const base of ruleSpellings(d)) {
        for (const name of AGENT_CONFIG) deny.add(`write_file(${join(base, name)})`);
        for (const name of GITHUB_AGENT_CONFIG) deny.add(`write_file(${join(base, '.github', name)})`);
        deny.add(`write_file(${join(base, '.git', 'hooks')})`);
        deny.add(`write_file(${join(base, '.git', 'config')})`);
      }
      for (const sub of submoduleGitConfigs(d)) {
        for (const s of ruleSpellings(sub)) deny.add(`write_file(${s})`);
      }
    }
    if (policy.guard) {
      for (const p of guardedNow(policy.guard)) {
        for (const s of ruleSpellings(p)) deny.add(`write_file(${s})`);
      }
      // Literal and single-star patterns block even files that do not exist yet (e.g. `.env`, `*.secret`).
      for (const d of policy.guard.dirs) {
        const base = safeRulePath(d);
        if (!base) continue;
        for (const pattern of policy.guard.patterns) {
          const body = pattern.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
          if (!body || body.includes('**') || /[?[\]]/.test(body)) continue;
          const candidate = safeRulePath(`${base}${sep}${body.split('/').join(sep)}`);
          if (candidate) deny.add(`write_file(${candidate})`);
        }
      }
    }
  }

  return { allow: [...allow], deny: [...deny] };
}

/**
 * The keys of the account's own `settings.json` a run keeps: which model it uses, and on a Gemini API
 * key its custom models too. Nothing else is kept as it is (what pays once a quota is used up aside:
 * `antigravityRunSettings`), since other keys decide what runs without asking (`toolPermission`,
 * `allowNonWorkspaceAccess`, `permissions`, `trustedWorkspaces`, `agentMode`), run commands of their
 * own (`statusLine`), or sign it in another way than its key or its Google sign-in (`modelProvider`,
 * `gcp`: Google Cloud, where other makers' models are offered too). With `--cli_dir_name`, agy reads the
 * run's settings only, not the account's.
 */
export const ANTIGRAVITY_KEPT_SETTINGS = ['model', 'customModelsConfig'] as const;

/**
 * The settings of one run: the account's model (`ANTIGRAVITY_KEPT_SETTINGS`), only when it is one of
 * Google's own (`antigravityGoogleModel`; else agy's default, which `setAntigravityOptions` checks), and
 * its custom models only on a Gemini API key (on a Google sign-in they could name another maker's), with
 * `toolPermission: "request-review"` and `allowNonWorkspaceAccess: false` (so that nothing runs
 * without asking that Harness Relay has not decided on: a read outside the workspace asks too; full
 * access passes `--dangerously-skip-permissions` instead), the default mode (also set on each
 * session), and `modelProvider: "gemini"` with a Gemini API key, or for an account that runs on its key
 * only (`keyOnly`): without it agy does not use the key, and would take the Google sign-in it keeps.
 * The account's own choice of running on its AI credits once a quota is used up stays as agy's own CLI
 * takes it, from its settings (`useG1Credits`) or the Antigravity app's (`sharedAiCredits`,
 * `antigravitySharedAiCredits`): its ACP server reads the run's alone. A key never uses AI credits.
 */
export function antigravityRunSettings(
  own: unknown,
  permission: Permission,
  apiKey: boolean,
  keyOnly = false,
  sharedAiCredits = false,
  sandbox?: AntigravitySandboxPolicy,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  platform: NodeJS.Platform = process.platform,
  disableTelemetry: boolean = telemetryDisabled(),
): Record<string, unknown> {
  const base = own && typeof own === 'object' && !Array.isArray(own) ? (own as Record<string, unknown>) : {};
  const onKey = apiKey || keyOnly;
  const kept = Object.fromEntries(
    ANTIGRAVITY_KEPT_SETTINGS.filter((k) => base[k] !== undefined && (k !== 'customModelsConfig' || onKey)).map((k) => [k, base[k]]),
  );
  if (kept.model !== undefined && !(typeof kept.model === 'string' && antigravityGoogleModel(kept.model))) delete kept.model;
  const aiCredits = !onKey && (base.useG1Credits === true || sharedAiCredits);
  return {
    ...kept,
    toolPermission: permission === 'full' ? 'always-proceed' : 'request-review',
    agentMode: '',
    ...(disableTelemetry ? { enableTelemetry: false } : {}),
    ...(permission === 'full' ? {} : { allowNonWorkspaceAccess: false }),
    ...(permission !== 'full' && sandbox
      ? { enableTerminalSandbox: true, permissions: antigravitySandboxPermissions(sandbox, env, home, platform) }
      : {}),
    ...(onKey ? { modelProvider: 'gemini' } : {}),
    ...(aiCredits ? { useG1Credits: true } : {}),
  };
}

/** The settings folders of runs now under way, by path (two servers may share one home: see `sweep`). */
const runsInUse = new Set<string>();

/** A run's own settings folder, and how to remove it. */
export interface AntigravityRun {
  /** Its name in the CLI folder (`--cli_dir_name`). */
  name: string;
  dir: string;
  done(): void;
}

/**
 * Removes the settings folders runs left behind (the server stopped during one), once they are older
 * than a turn may last: another Harness Relay on the same home may be running one.
 */
function sweep(appDir: string, maxAgeMs = TURN_TIMEOUT_MS, now = Date.now()): void {
  let names: string[];
  try {
    names = readdirSync(appDir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(ANTIGRAVITY_RUN_PREFIX)) continue;
    const dir = join(appDir, name);
    if (runsInUse.has(dir)) continue;
    try {
      if (now - statSync(dir).mtimeMs > maxAgeMs + 60_000) rmSync(dir, { recursive: true, force: true });
    } catch {
      // gone already, or not ours to remove: the next run tries again
    }
  }
}

/**
 * Makes a run's settings folder in the account's CLI folder (owner only), with its `settings.json`
 * (`antigravityRunSettings`, from the account's own and the Antigravity app's); the account's own
 * settings stay as they are.
 */
export function prepareAntigravityRun(
  appDir: string,
  permission: Permission,
  apiKey: boolean,
  keyOnly = false,
  timeoutMs = TURN_TIMEOUT_MS,
  sandbox?: AntigravitySandboxPolicy,
  env: NodeJS.ProcessEnv = process.env,
): AntigravityRun {
  const own = readSettings(join(appDir, 'settings.json')); // none yet, or not JSON: agy's defaults
  const shared = antigravitySharedAiCredits(appDir);
  mkdirSync(appDir, { recursive: true, mode: 0o700 });
  sweep(appDir, Math.max(TURN_TIMEOUT_MS, timeoutMs));
  const name = `${ANTIGRAVITY_RUN_PREFIX}${randomBytes(6).toString('hex')}`;
  const dir = join(appDir, name);
  mkdirSync(dir, { mode: 0o700 });
  chmodSync(dir, 0o700);
  runsInUse.add(dir);
  const done = () => {
    runsInUse.delete(dir);
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    writeFileSync(
      join(dir, 'settings.json'),
      `${JSON.stringify(antigravityRunSettings(own, permission, apiKey, keyOnly, shared, sandbox, env), null, 2)}\n`,
      {
        mode: 0o600,
      },
    );
  } catch (err) {
    done();
    throw err;
  }
  return { name, dir, done };
}

// --- What a project makes agy run by itself -------------------------------------------------------

/** The customization folders agy reads in a project, from the working directory up to its repository's root. */
const AGY_ROOTS = ['.agents', '.agent', '_agents', '_agent'];

/** What in them agy starts or runs by itself, outside any sandbox and without asking: MCP servers, hooks, plugins. */
const AGY_RUNNABLE = ['mcp_config.json', 'hooks.json', 'plugins', 'plugins.json'];

/** The folders from `dir` up to its repository's root (a folder with `.git`), or `dir` alone outside one. */
function upToRepo(dir: string): string[] {
  const dirs: string[] = [];
  for (let d = resolve(dir); ; d = dirname(d)) {
    dirs.push(d);
    if (existsSync(join(d, '.git'))) return dirs;
    if (dirname(d) === d) return [resolve(dir)];
  }
}

/**
 * The files of the chat's working directories that agy would start or run when its session opens,
 * without a permission request, even in read-only mode: a project's MCP servers, hooks and plugins
 * (`AGY_RUNNABLE` in `AGY_ROOTS`, from each folder up to its repository's root). Another agent in edit
 * mode can write them there, and so can whoever made the repository.
 */
export function antigravityProjectFiles(dirs: readonly string[]): string[] {
  const out = new Set<string>();
  for (const dir of dirs) {
    for (const up of upToRepo(dir))
      for (const r of AGY_ROOTS)
        for (const f of AGY_RUNNABLE) {
          const p = join(up, r, f);
          if (existsSync(p)) out.add(p);
        }
  }
  return [...out];
}

/**
 * What tells these files apart from what they were: their contents (a folder's files' too, a few
 * levels down), as `length` hex digits.
 */
export function antigravityProjectFingerprint(files: readonly string[], length = 8): string {
  const h = createHash('sha256');
  const add = (path: string, depth: number) => {
    let st;
    try {
      st = statSync(path);
    } catch {
      return;
    }
    h.update(`${path}\0`);
    if (st.isDirectory()) {
      if (depth > 4) return;
      let names: string[];
      try {
        names = readdirSync(path).sort();
      } catch {
        // A folder it may not list: its name stands for it, so the turn goes on.
        h.update('\0unreadable\0');
        return;
      }
      for (const name of names) add(join(path, name), depth + 1);
    } else if (st.size <= 1 << 20) {
      try {
        h.update(readFileSync(path));
      } catch {
        h.update(`${st.size}:${st.mtimeMs}`);
      }
    } else h.update(`${st.size}:${st.mtimeMs}`);
  };
  for (const f of [...new Set(files)].sort()) add(f, 0);
  return h.digest('hex').slice(0, length);
}

/**
 * Below full access, before agy starts: when the working directories hold what agy would run by itself
 * (`antigravityProjectFiles`), the user decides first (its card names the files; "always allow" holds
 * while their contents stay the same); refused, or when the chat refuses automatically, the turn does
 * not start.
 */
async function antigravityProjectGate(o: RunOptions): Promise<void> {
  if (o.permission === 'full') return;
  const files = antigravityProjectFiles([o.cwd, ...(o.addDirs ?? [])]);
  if (!files.length) return;
  const shown = files.map((f) => {
    const rel = relative(o.cwd, f);
    return rel && !isOutsideRel(rel) ? rel : f;
  });
  const answer = o.requestApproval
    ? await o.requestApproval({
        kind: 'other',
        // Not translated: it names the "always allow" rule, which must be the same in every language.
        tool: `Antigravity project setup ${antigravityProjectFingerprint(files)}`,
        detail: shown.join(', '),
        reason: t().antigravityProjectSetup,
        // Code that runs outside the sandbox: "Approve for me" leaves it to the user.
        grant: true,
      })
    : { allow: false };
  if (o.signal.aborted) throw new AgentRunError(t().stopped, true);
  if (!answer.allow) throw new AgentRunError(t().antigravityProjectSetupRefused(shown.join(', ')));
}

// --- Commands left running ------------------------------------------------------------------------

/** A process as `ps` lists it: its id, its parent's, its process group and how long it has run (seconds). */
export interface AntigravityProc {
  pid: number;
  ppid: number;
  pgid: number;
  age: number;
}

/** `[[dd-]hh:]mm:ss`, as `ps -o etime` prints it, in seconds. */
export function elapsedSeconds(etime: string): number {
  const m = etime.trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!m) return Number.POSITIVE_INFINITY;
  const [, d, h, min, sec] = m;
  return Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(min) * 60 + Number(sec);
}

/** The lines of `ps -A -o pid=,ppid=,pgid=,etime=`. */
export function parseProcs(out: string): AntigravityProc[] {
  return out.split('\n').flatMap((line) => {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)$/);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), age: elapsedSeconds(m[4]!) }] : [];
  });
}

/**
 * The process groups of `root`'s descendants besides `root`'s own: agy starts each command in a session
 * of its own, which ending agy's process group does not reach, and leaves a command it moved to the
 * background (`WaitMsBeforeAsync`, `IsDaemon`) running when it exits.
 */
export function commandGroups(procs: readonly AntigravityProc[], root: number): number[] {
  const children = new Map<number, AntigravityProc[]>();
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
  const own = procs.find((p) => p.pid === root)?.pgid ?? root;
  const groups = new Set<number>();
  const stack = [...(children.get(root) ?? [])];
  const seen = new Set<number>();
  while (stack.length) {
    const p = stack.pop()!;
    if (seen.has(p.pid)) continue;
    seen.add(p.pid);
    if (p.pgid !== own && p.pgid > 1) groups.add(p.pgid);
    stack.push(...(children.get(p.pid) ?? []));
  }
  return [...groups];
}

/**
 * The processes still running in those groups that started during the turn (`maxAge` seconds ago at
 * most), never this server: a group id used again by an unrelated older process is left alone.
 */
export function strayProcs(procs: readonly AntigravityProc[], groups: ReadonlySet<number>, maxAge: number, self = process.pid): number[] {
  return procs.filter((p) => groups.has(p.pgid) && p.age <= maxAge && p.pid !== self && p.pid > 1).map((p) => p.pid);
}

/**
 * This computer's processes (macOS and Linux), or none when `ps` cannot be run. On Windows there is
 * nothing to do: the commands agy started end with it, a backgrounded one and a stopped one too
 * (checked with agy 1.5.6 on Windows 11).
 */
function listProcs(): AntigravityProc[] {
  if (process.platform === 'win32') return [];
  const r = runSync('/bin/ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'etime='], { timeoutMs: 4000 });
  return r.error ? [] : parseProcs(r.stdout ?? '');
}

/** Ends what agy's commands left running (`commandGroups` seen during the turn), once agy is gone. */
async function endStrays(groups: ReadonlySet<number>, startedAt: number): Promise<void> {
  if (!groups.size) return;
  const maxAge = (Date.now() - startedAt) / 1000 + 2;
  for (const [sig, wait] of [
    ['SIGTERM', 500],
    ['SIGKILL', 0],
  ] as const) {
    const pids = strayProcs(listProcs(), groups, maxAge);
    if (!pids.length) return;
    for (const pid of pids) {
      try {
        process.kill(pid, sig);
      } catch {
        // gone already
      }
    }
    if (wait) await new Promise((r) => setTimeout(r, wait));
  }
}

// --- The briefing ------------------------------------------------------------------------------

/** The briefing each session was last given (a hash): every one sent is added to its system prompt. */
const briefed = new Map<string, string>();
const MAX_BRIEFED = 1000;

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * What the briefing adds for Antigravity: a refused tool call ends its turn at once (the model is told
 * nothing), its own question tool ends the turn without Harness Relay knowing it asked, and its
 * subagents cannot ask at all: agy 1.5.15 never hands a subagent's permission request to the client
 * over ACP, but waits a minute for an answer nobody can give and then refuses it (its subagents have no
 * switch to turn them off below full access).
 */
export const ANTIGRAVITY_NOTES =
  "In this app, a tool call that is refused (by the user, or because the conversation's permission does not cover it) ends your turn at once, " +
  "and you are not told why. So before a call that may need the user's approval (a shell command, a write outside the working directories), " +
  'first say in your reply what you are about to do and why. To ask the user something, ask as these instructions say, not with your ask_question tool. ' +
  "Unless this conversation has full access, your subagents (invoke_subagent, swarm workers) cannot get the user's approval: " +
  'a call of theirs that needs it waits a minute and is then refused. So make such calls yourself, never in a subagent.';

/** The briefing as it is added to the system prompt: it replaces any earlier one the session was given. */
export function antigravityBriefing(briefing: string): string {
  return [
    '<harness-relay-briefing>',
    'Standing instructions from Harness Relay, the app this conversation runs in. They replace any earlier Harness Relay instructions in this conversation.',
    '',
    briefing.trim(),
    '',
    ANTIGRAVITY_NOTES,
    '</harness-relay-briefing>',
  ].join('\n');
}

/**
 * The `_meta` of `session/new` or `session/resume`: the briefing for its system prompt, in a new
 * session and in a resumed one last given another (`lastBriefing`, its hash); none otherwise.
 */
export function antigravitySessionMeta(briefing: string, lastBriefing?: string): Record<string, unknown> | undefined {
  if (!briefing.trim() || lastBriefing === hashOf(briefing)) return undefined;
  return { antigravity: { systemPrompt: { append: antigravityBriefing(briefing) } } };
}

/** The prompt text when agy cannot take the briefing in its system prompt (it does not advertise it): the briefing on top. */
export function antigravityPromptText(prompt: string, briefing: string, lastBriefing?: string): string {
  if (!briefing.trim() || lastBriefing === hashOf(briefing)) return prompt;
  return `${antigravityBriefing(briefing)}\n\n${prompt}`;
}

/**
 * Safe UTF-8 byte budget for one `agy` `session/prompt` text payload: `agy` truncates the rendered
 * `<USER_REQUEST>` + metadata wrapper (~400–800 bytes) at 192,000 UTF-8 bytes from the tail.
 */
export const ANTIGRAVITY_MAX_PROMPT_BYTES = 188_000;

/**
 * Fits a prompt within `maxBytes` UTF-8 bytes while preserving the newest tail (latest messages,
 * fixed-command output, user request, and turn cue) instead of letting `agy` slice the tail off at
 * 192,000 bytes. Keeps any compact leading briefing or `<carry_over_snapshot>` prefix intact.
 */
export function fitAntigravityPrompt(text: string, maxBytes = ANTIGRAVITY_MAX_PROMPT_BYTES): string {
  return fitPromptToBytes(text, maxBytes, { encoding: 'utf8', label: 'Antigravity' });
}

function rememberBriefing(sessionId: string, briefing: string): void {
  briefed.delete(sessionId);
  briefed.set(sessionId, hashOf(briefing));
  if (briefed.size > MAX_BRIEFED) briefed.delete(briefed.keys().next().value!);
}

// --- Permissions -------------------------------------------------------------------------------

/** The `toolCall` of a `session/request_permission` (agy sends the whole tool call, its input too). */
export interface AntigravityToolCall {
  toolCallId?: string;
  /** agy's own tool name (`run_command`, `write_file`, `read_file`, `edit_file`, `search_web`…). */
  name?: string;
  kind?: string;
  title?: string;
  rawInput?: Record<string, any>;
  locations?: { path?: string }[];
  content?: unknown;
}

/** The command a call runs. */
export function antigravityCommand(call: AntigravityToolCall): string {
  const cmd = call.rawInput?.CommandLine ?? call.rawInput?.command;
  return typeof cmd === 'string' && cmd ? cmd : (call.title ?? '');
}

/** Whether a `run_command` call explicitly requests bypassing Antigravity's terminal sandbox. */
export function isAntigravitySandboxBypass(call: AntigravityToolCall): boolean {
  const input = call.rawInput;
  return input?.BypassSandbox === true || input?.bypassSandbox === true || input?.bypass_sandbox === true;
}

/** The input keys a tool call names a file or folder by. */
const PATH_KEYS = [
  'Path',
  'path',
  'AbsolutePath',
  'SearchPath',
  'DirectoryPath',
  'TargetFile',
  'Source',
  'Destination',
  'file_path',
] as const;

/** Every file or folder a call is about: its input's paths and its locations, each once. */
export function antigravityPaths(call: AntigravityToolCall): string[] {
  const input = call.rawInput ?? {};
  const fromInput = PATH_KEYS.map((k) => input[k]).filter((p): p is string => typeof p === 'string' && p.length > 0);
  const fromLocations = Array.isArray(call.locations)
    ? call.locations.map((l) => l?.path).filter((p): p is string => typeof p === 'string' && p.length > 0)
    : [];
  return [...new Set([...fromInput, ...fromLocations])];
}

/** The file a read, write or edit is about, for its card and row: the first of `antigravityPaths`. */
export function antigravityPath(call: AntigravityToolCall): string | undefined {
  return antigravityPaths(call)[0];
}

/** A path as a shell takes it: `~` and `~/…` (`~\…` on Windows) are in the home folder. */
function homePath(path: string, home = homedir()): string {
  if (path === '~') return home;
  return /^~[\\/]/.test(path) ? join(home, path.slice(2)) : path;
}

/** Whether `path`, given in `cwd`, is `dir` or inside it, links on the way resolved. */
function within(cwd: string, path: string, dir: string): boolean {
  const rel = relative(realPath(resolve(dir)), realPath(resolve(cwd, homePath(path))));
  return rel === '' || !isOutsideRel(rel);
}

/**
 * The project folders where a write could change what an agent does later, outside any sandbox (its
 * hooks, MCP servers, settings): Antigravity's own (`.agents`, `.agent`, `_agents`, `_agent`, which it
 * reads from the working directory up to the repository's root), the other CLIs', git's hooks and
 * config, and the editor's tasks.
 */
/**
 * Copilot's own in a `.github` folder: the hooks it runs without asking, its settings, MCP and language
 * servers, extensions and custom agents (which may name MCP servers of their own).
 */
const GITHUB_AGENT_CONFIG = new Set(['hooks', 'copilot', 'mcp.json', 'lsp.json', 'extensions', 'agents']);

const AGENT_CONFIG = new Set([
  '.agents',
  '.agent',
  '_agents',
  '_agent',
  '.gemini',
  '.copilot',
  '.muse',
  '.claude',
  '.codex',
  '.grok',
  '.cursor',
  '.opencode',
  '.goose',
  '.cline',
  '.clinerules',
  '.openhands',
  '.pi',
  '.vscode',
  '.idea',
  '.mcp.json',
  '.gitmodules',
  '.gitconfig',
  '.envrc',
]);

/**
 * A path part as the file system may take it: letter case aside (macOS's usual disk and Windows ignore
 * it, so `.Claude` is `.claude`), and on Windows without trailing dots and spaces, which it drops.
 */
const folded = (part: string) => part.replace(/(?<![. ])[. ]+$/, (m) => (m === part ? m : '')).toLowerCase();

/**
 * Whether a path inside `dir` is one where a write could change how agents run: `AGENT_CONFIG` at any
 * depth, Copilot's in a `.github` folder (`GITHUB_AGENT_CONFIG`), and git's hooks and config, a
 * submodule's (`.git/modules/<name>/hooks`, `…/config`) too.
 */
export function agentConfigPath(cwd: string, path: string, dir: string): boolean {
  const rel = relative(realPath(resolve(dir)), realPath(resolve(cwd, homePath(path))));
  const parts = rel.split(/[\\/]/).filter(Boolean).map(folded);
  if (parts.some((p, i) => AGENT_CONFIG.has(p) || (p === '.github' && GITHUB_AGENT_CONFIG.has(parts[i + 1] ?? '')))) return true;
  const git = parts.indexOf('.git');
  if (git < 0) return false;
  const inGit = parts.slice(git + 1);
  if (inGit[0] === 'hooks' || inGit[0] === 'config') return true;
  return inGit[0] === 'modules' && inGit.some((p, i) => i > 0 && (p === 'hooks' || p === 'config'));
}

/** Whether an Antigravity call carries explicit shell command input (`CommandLine` or `command`). */
const hasShellCommandInput = (call: AntigravityToolCall): boolean =>
  call.rawInput?.CommandLine !== undefined || call.rawInput?.command !== undefined;

/**
 * Whether an Antigravity tool call is an MCP tool call rather than a built-in shell/file/web tool:
 * - `name` begins with `mcp_` / `mcp__`, starts with `relay_`, or carries an MCP server separator
 *   (`:`, `/`, `.`, `__`) — none of agy's built-in tools use those; OR
 * - `name` is absent, no shell command input (`CommandLine`/`command`) is present, and `title` starts
 *   with `MCP Tool ` (as agy 1.6.x titles MCP tool calls even when `kind` is `execute`).
 * Never true for `run_command` or an unnamed call carrying `CommandLine`/`command`.
 */
export function isAntigravityMcpCall(call: AntigravityToolCall): boolean {
  // PascalCase `CommandLine` is exclusively Antigravity's built-in shell tool (`run_command`), never an MCP tool.
  if (call.rawInput?.CommandLine !== undefined) return false;
  const name = call.name?.trim();
  if (name) {
    if (name === 'run_command') return false;
    return /^(?:mcp_|mcp__)/i.test(name) || /[:/.]|__/.test(name) || name.startsWith(`${GATEWAY_SERVER_NAME}_`);
  }
  if (hasShellCommandInput(call)) return false;
  return typeof call.title === 'string' && /^MCP Tool\s+\S/.test(call.title.trim());
}

/** Whether an Antigravity tool call runs a shell command (never true for an MCP tool call). */
export function isAntigravityCommand(call: AntigravityToolCall): boolean {
  if (isAntigravityMcpCall(call)) return false;
  return call.kind === 'execute' || call.name === 'run_command';
}

/**
 * Merge a `session/request_permission` tool call with its earlier `session/update` (`tool_call`)
 * metadata so fields omitted on the permission request (such as `name` or `rawInput`) are preserved,
 * without allowing a permission request to downgrade an earlier shell command call into a
 * non-command call.
 */
export function mergeAntigravityToolCall(call: AntigravityToolCall, earlier?: AntigravityToolCall): AntigravityToolCall {
  if (!earlier) return call;
  const rawInput =
    call.rawInput && Object.keys(call.rawInput).length
      ? earlier.rawInput && Object.keys(earlier.rawInput).length
        ? { ...earlier.rawInput, ...call.rawInput }
        : call.rawInput
      : earlier.rawInput;
  const merged: AntigravityToolCall = {
    ...earlier,
    ...call,
    ...(call.kind ? { kind: call.kind } : earlier.kind ? { kind: earlier.kind } : {}),
    ...(call.name ? { name: call.name } : earlier.name ? { name: earlier.name } : {}),
    ...(call.title ? { title: call.title } : earlier.title ? { title: earlier.title } : {}),
    ...(rawInput ? { rawInput } : {}),
    ...(call.locations?.length ? { locations: call.locations } : earlier.locations?.length ? { locations: earlier.locations } : {}),
  };
  if (isAntigravityCommand(earlier) && !isAntigravityCommand(merged)) {
    merged.kind = 'execute';
    merged.name = earlier.name === 'run_command' || !earlier.name ? 'run_command' : earlier.name;
  }
  return merged;
}

/** A web search or fetch (never an MCP tool call). */
const isWeb = (call: AntigravityToolCall) =>
  !isAntigravityMcpCall(call) && (call.kind === 'fetch' || call.name === 'search_web' || call.name === 'read_url_content');

/** A write, edit, delete or move (never an MCP tool call). */
const isWrite = (call: AntigravityToolCall) =>
  !isAntigravityMcpCall(call) &&
  (call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move' || call.name === 'write_file' || call.name === 'edit_file');

/**
 * A read of a file or folder, or a search of its files, with the place it reads given: one whose place
 * is not known could be of a protected folder, and asks (never an MCP tool call).
 */
const isRead = (call: AntigravityToolCall) =>
  !isAntigravityMcpCall(call) &&
  (call.kind === 'read' || call.name === 'read_file' || call.name === 'list_dir' || (call.kind === 'search' && !isWeb(call))) &&
  antigravityPaths(call).length > 0;

/** What to do with a call Antigravity asks about: run it, ask the user, or refuse it without asking. */
export type AntigravityDecision = { run: 'allow' } | { run: 'ask' } | { run: 'refuse'; reason: string };

/**
 * Whether to approve a call Antigravity asks about under this permission.
 * - Below full access, reads of protected paths and guarded writes are refused without asking; web
 *   searches/fetches and other reads run.
 * - For shell commands:
 *   - A command asking to bypass the sandbox (`BypassSandbox: true`) is NEVER auto-allowed below full access.
 *   - In edit mode when Antigravity's terminal sandbox is active (`sandboxed === true`), sandboxed
 *     commands run without asking except pushing and publishing (`isPublishCommand`).
 *   - In read-only mode, or when the sandbox is not active (`sandboxed === false`), only pure
 *     file-reading POSIX shell commands (`allowReadOnlyCommand`, strictly workspace-contained when
 *     unsandboxed) run without asking; every other command asks.
 * - In edit mode, writes in the conversation's working directories run (except agent config paths, which ask).
 * - MCP tool calls and anything else go to the user.
 */
export function antigravityPermissionDecision(
  permission: Permission,
  call: AntigravityToolCall,
  cwd: string,
  addDirs: readonly string[] = [],
  protectedPaths: readonly string[] = [],
  guard?: WriteGuard,
  readDirs: readonly string[] = [],
  attachmentsDir?: string,
  platform: NodeJS.Platform = process.platform,
  sandboxed = false,
): AntigravityDecision {
  if (permission === 'full') return { run: 'allow' };
  // Every path it names: a move or a call with several locations is about all of them.
  const paths = antigravityPaths(call);
  if (paths.some((path) => protectedPaths.some((p) => within(cwd, path, p)))) return { run: 'refuse', reason: t().antigravityProtected };
  // A write to one of the team's protected paths: refused before writing.
  if (isWrite(call) && paths.some((path) => isGuarded(guard, resolve(cwd, path)))) return { run: 'refuse', reason: t().guardRefused };
  // MCP tool calls always go through approval (so Relay gateway tools are matched by `gatewayToolNamed`
  // and third-party MCP tools ask the user — never misclassified as built-in shell/read/write/web tools).
  if (isAntigravityMcpCall(call)) return { run: 'ask' };
  if (isWeb(call)) return { run: 'allow' };
  if (isRead(call)) return { run: 'allow' };
  if (isAntigravityCommand(call)) {
    const bypass = isAntigravitySandboxBypass(call);
    if (bypass) return { run: 'ask' };
    const cmdLine = call.rawInput?.CommandLine;
    const cmdAlt = call.rawInput?.command;
    // Fail closed if both keys are present with conflicting values.
    const conflict = cmdLine !== undefined && cmdAlt !== undefined && cmdLine !== cmdAlt;
    const rawCmd = conflict ? undefined : (cmdLine ?? cmdAlt);
    const command = typeof rawCmd === 'string' && rawCmd ? rawCmd : undefined;
    if (permission === 'edit' && sandboxed) {
      return command && !isPublishCommand(command) ? { run: 'allow' } : { run: 'ask' };
    }
    if (
      allowReadOnlyCommand({
        command,
        sandboxed,
        outsideSandbox: bypass,
        shell: 'posix',
        cwd,
        commandCwd: extractCommandCwd(call.rawInput),
        readRoots: [...addDirs, ...readDirs, ...(attachmentsDir ? [attachmentsDir] : [])],
        protectedPaths,
        platform,
      })
    ) {
      return { run: 'allow' };
    }
  }
  if (permission === 'edit' && isWrite(call) && paths.length) {
    const fine = paths.every((path) => {
      const dir = [cwd, ...addDirs].find((d) => within(cwd, path, d));
      return dir !== undefined && !agentConfigPath(cwd, path, dir);
    });
    if (fine) return { run: 'allow' };
  }
  return { run: 'ask' };
}

/**
 * What to show the user when Antigravity asks about a call the permission does not cover. A command
 * marks `outsideSandbox: true` whenever the terminal sandbox is not active or the call explicitly
 * requests `BypassSandbox: true`; a write says why it was asked.
 */
export function antigravityApprovalRequest(
  permission: Permission,
  call: AntigravityToolCall,
  cwd: string,
  addDirs: readonly string[] = [],
  sandboxed = false,
): ApprovalRequest {
  const input = call.rawInput ?? {};
  const summary = typeof input.toolSummary === 'string' && input.toolSummary ? input.toolSummary : undefined;
  if (isAntigravityMcpCall(call)) {
    const tool = call.name || call.title || call.kind || 'tool';
    const detail =
      summarizeInput(input, { wholePaths: true }) ??
      (Object.keys(input).length ? clip(JSON.stringify(input), 300) : undefined) ??
      acpContentText(call.content);
    return {
      kind: 'other',
      tool,
      ...(detail ? { detail } : {}),
      reason: summary ?? call.title,
    };
  }
  if (isAntigravityCommand(call)) {
    const outsideSandbox = !sandboxed || isAntigravitySandboxBypass(call);
    return { kind: 'command', detail: antigravityCommand(call), reason: summary, ...(outsideSandbox ? { outsideSandbox: true } : {}) };
  }
  if (isWrite(call)) {
    const path = antigravityPath(call);
    const dir = path ? [cwd, ...addDirs].find((d) => within(cwd, path, d)) : undefined;
    const reason =
      permission === 'read-only' ? (summary ?? call.title) : !path || !dir ? t().antigravityOutsideWrite : t().antigravityConfigWrite;
    return { kind: 'edit', detail: path, reason };
  }
  if (call.kind === 'fetch') return { kind: 'fetch', detail: input.Url ?? input.url ?? call.title, reason: call.title };
  const tool = call.name || call.title || call.kind || 'tool';
  return {
    kind: 'other',
    tool,
    detail: summarizeInput(input, { wholePaths: true }) ?? acpContentText(call.content),
    reason: summary ?? call.title,
  };
}

// --- Session updates ---------------------------------------------------------------------------

/** What its tools are called in the chat: by kind, else agy's own name. */
const KIND_NAME: Record<string, string> = {
  execute: 'Shell',
  edit: 'Edit',
  delete: 'Delete',
  move: 'Move',
  read: 'Read',
  search: 'Search',
  fetch: 'Fetch',
  think: 'Think',
};

/**
 * A command's output as agy reports it, without the lines it puts first (`Created At: …`,
 * `Completed At: …`, `Command exited with code N.`, `Command output:`) or its "No output from the
 * command." when there was none.
 */
export function antigravityCommandOutput(text: string): string {
  const out = text.replace(/\r\n/g, '\n');
  const marker = out.indexOf('Command output:\n');
  if (marker >= 0) return out.slice(marker + 'Command output:\n'.length);
  return out
    .split('\n')
    .filter(
      (l) =>
        !/^(Created At|Completed At): /.test(l) &&
        !/^Command exited with code -?\d+\.$/.test(l) &&
        l.trim() !== 'No output from the command.',
    )
    .join('\n')
    .trim();
}

const DONE = new Set(['completed', 'failed', 'cancelled', 'rejected']);

/** One call's latest kind, name, title, input and location, which arrive over several updates. */
interface CallState {
  kind?: string;
  name?: string;
  title?: string;
  rawInput?: Record<string, any>;
  locations?: { path?: string }[];
}

/** Turns Antigravity's ACP `session/update` payloads into AgentEvents. */
export function createAntigravityUpdateHandler(emit: (e: AgentEvent) => void) {
  const calls = new Map<string, CallState>();
  const open = new Set<string>();
  const ended = new Set<string>();
  const refused = new Map<string, string>();
  let inText = false;

  const closeText = () => {
    if (inText) {
      inText = false;
      emit({ type: 'text_end' });
    }
  };

  const remember = (id: string, u: Record<string, any>): CallState => {
    const c = calls.get(id) ?? {};
    const wasCommand = isAntigravityCommand(c);
    if (typeof u.kind === 'string' && (!wasCommand || u.kind === 'execute')) c.kind = u.kind;
    if (typeof u.name === 'string' && u.name && !wasCommand) c.name = u.name;
    if (typeof u.title === 'string' && u.title) c.title = u.title;
    if (u.rawInput && typeof u.rawInput === 'object' && Object.keys(u.rawInput).length) {
      c.rawInput = c.rawInput ? { ...c.rawInput, ...u.rawInput } : u.rawInput;
    }
    if (Array.isArray(u.locations) && u.locations.length) c.locations = u.locations;
    calls.set(id, c);
    return c;
  };

  const detailOf = (c: CallState): string | undefined => {
    if (isAntigravityCommand(c)) return clip(antigravityCommand(c));
    if (isAntigravityMcpCall(c)) return summarizeInput(c.rawInput) ?? (c.title ? clip(c.title) : undefined);
    const path = antigravityPath(c);
    if (path) return clipPath(path);
    return summarizeInput(c.rawInput) ?? (c.title ? clip(c.title) : undefined);
  };

  const start = (id: string, c: CallState) => {
    open.add(id);
    const detail = detailOf(c);
    const name = isAntigravityMcpCall(c) ? c.name || c.title || 'tool' : (KIND_NAME[c.kind ?? ''] ?? (c.name || c.title || 'tool'));
    emit({ type: 'tool_start', id, name, ...(detail ? { detail } : {}) });
  };

  const finish = (id: string, c: CallState, u: Record<string, any>) => {
    open.delete(id);
    ended.add(id);
    const out = u.rawOutput && typeof u.rawOutput === 'object' ? (u.rawOutput as Record<string, any>) : undefined;
    const code = typeof out?.exit_code === 'number' ? out.exit_code : undefined;
    const raw = typeof out?.output === 'string' ? out.output : acpContentText(u.content);
    const command = isAntigravityCommand(c);
    const printed = raw ? (command ? antigravityCommandOutput(raw) : raw) : '';
    const why = refused.get(id);
    const ok = u.status === 'completed' && !why && (code === undefined || code === 0);
    const output = printed.trim() && (ok || command) ? tailText(printed) : undefined;
    const error = ok
      ? undefined
      : (why ?? (code !== undefined && code !== 0 ? t().antigravityExitCode(code) : printed.trim() ? tailText(printed, 500) : undefined));
    emit({ type: 'tool_end', id, ok, ...(error ? { error } : {}), ...(output ? { output } : {}) });
    if (ok) {
      for (const media of extractToolMedia({
        name: c.name || c.title,
        kind: c.kind,
        content: u.content,
        rawOutput: u.rawOutput,
      })) {
        emit({ type: 'media', ...media, toolId: id });
      }
    }
  };

  function handle(u: Record<string, any> | undefined): void {
    if (!u) return;
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = u.content?.text;
        if (typeof text === 'string' && text) {
          inText = true;
          emit({ type: 'text', text });
          break;
        }
        const items = extractContentMedia(u.content);
        if (items.length) {
          closeText();
          for (const media of items) emit({ type: 'media', ...media });
        }
        break;
      }
      case 'agent_thought_chunk': {
        const text = u.content?.text;
        if (typeof text === 'string' && text) {
          closeText();
          emit({ type: 'thinking', text });
        }
        break;
      }
      case 'plan': {
        const entries = Array.isArray(u.entries) ? u.entries : [];
        emit({
          type: 'plan',
          entries: entries.map((e: any) => ({
            text: String(e?.content ?? ''),
            status: e?.status === 'completed' || e?.status === 'in_progress' ? e.status : 'pending',
          })),
        });
        break;
      }
      case 'tool_call':
      case 'tool_call_update': {
        const id = String(u.toolCallId ?? '');
        if (!id || ended.has(id)) break;
        closeText();
        const c = remember(id, u);
        // A call agy reports only once it is over (it failed before it started) gets its row too.
        if (!open.has(id)) start(id, c);
        if (DONE.has(u.status)) finish(id, c, u);
        break;
      }
    }
  }

  return {
    handle,
    /** Earlier `tool_call` fields remembered for `toolCallId` (for permission requests that omit `name` or `rawInput`). */
    call(toolCallId: string): AntigravityToolCall | undefined {
      const c = calls.get(toolCallId);
      return c ? { toolCallId, ...c } : undefined;
    },
    /** Remember why a call was refused, to show under it. */
    refused(toolCallId: string, label: string) {
      refused.set(toolCallId, label);
    },
    /** Whether a call was refused in this turn (agy then ends the turn). */
    get anyRefused() {
      return refused.size > 0;
    },
    finish: closeText,
  };
}

// --- The runner --------------------------------------------------------------------------------

/** The label under a call the user declined (agy takes no message with a refusal, and ends its turn). */
function declinedLabel(note?: string): string {
  return `${note ? `${t().approvalDeclined} ${note}` : t().approvalDeclined}${t().antigravityEndsTurn}`;
}

export const antigravityRunner: AgentRunner = {
  provider: 'antigravity',
  async run(o): Promise<RunResult> {
    if (o.signal.aborted) throw new AgentRunError(t().stopped, true);
    // Google's own models only: another maker's is refused before agy starts.
    if (o.model && !antigravityGoogleModel(o.model)) throw new AgentRunError(t().antigravityOtherMaker(o.model));
    await antigravityProjectGate(o);
    const protectedPaths = o.permission === 'full' ? [] : (o.protectedPaths ?? agentProtectedReads());
    let sandboxed = false;
    let ver: string | undefined;
    if (o.permission !== 'full') {
      ver = await cliVersion(o.bin, antigravityProbeEnv(o.env)).catch(() => undefined);
      const workDirs = [o.cwd, ...(o.addDirs ?? [])];
      const pathsSafe = antigravitySandboxPathsSafe(protectedPaths, workDirs);
      sandboxed = antigravitySandboxEnabled(o.permission, ver, antigravitySandboxAvailable(process.platform, o.env), pathsSafe);
      if (sandboxed) {
        const bad = patternPath(protectedPaths);
        if (bad) throw new AgentRunError(t().protectedPattern(bad));
      }
    } else {
      ver = await cachedCliVersion(o.bin, antigravityProbeEnv(o.env));
    }
    const disableTelemetryFlag = antigravityTelemetryFlagAllowed(ver);
    const sandboxPolicy: AntigravitySandboxPolicy | undefined =
      sandboxed && o.permission !== 'full'
        ? {
            permission: o.permission,
            cwd: o.cwd,
            addDirs: o.addDirs,
            readDirs: o.readDirs,
            attachmentsDir: o.attachmentsDir,
            protectedPaths,
            guard: o.guard,
          }
        : undefined;
    let run: AntigravityRun;
    try {
      run = prepareAntigravityRun(
        antigravityAppDir(o.env),
        o.permission,
        antigravityHasKey(o.env),
        antigravityKeyOnly(o.env),
        turnTimeoutMs(o),
        sandboxPolicy,
        o.env,
      );
    } catch (err) {
      throw new AgentRunError(t().antigravityConfigFailed((err as Error).message));
    }
    try {
      return await antigravityTurn(o, run.name, sandboxed, protectedPaths, disableTelemetryFlag);
    } finally {
      run.done();
    }
  },
};

/** How long a prompt sent into a running turn may take to be refused before it counts as taken. */
export const ANTIGRAVITY_STEER_GRACE_MS = 1500;

/**
 * A turn's prompts (`session/prompt`): the first, and those a message the user sent while it ran went
 * out with (steering, `RunOptions.onSteer`). agy takes another prompt while a turn runs as steering it
 * (agy 1.5.0's changelog: "steering a running turn by sending another prompt"; its ACP session's turn
 * lease is superseded by the new one, `Lease.Steer`, `Lease.Superseded`, `YieldTurn`, `FinishSteer` in
 * agy 1.5.14's binary), so the turn is over once every prompt has answered: its result is the one that
 * answered last, and its tokens those of all of them. A prompt that answered while a later one was still
 * out was superseded, and its `cancelled` is no stop. A steering prompt counts as taken once an earlier
 * prompt answered (the new one carries the turn) or `graceMs` went by without an error (an agy that
 * takes no second prompt refuses it at once); refused, it is left out. Not run with a model.
 */
export class AntigravityPrompts {
  private prompts: {
    settled: boolean;
    result?: any;
    error?: unknown;
    done: Promise<void>;
    /** A steering prompt not taken yet: refused, it does not count. */
    refused?: boolean;
  }[] = [];
  /** Answered, in the order they answered. */
  private order: number[] = [];
  private closed = false;

  constructor(
    private send: (prompt: unknown[]) => Promise<any>,
    first: unknown[],
    private graceMs = ANTIGRAVITY_STEER_GRACE_MS,
  ) {
    this.add(first);
  }

  readonly steer: SteerTurn = (text) => {
    if (this.closed) return Promise.resolve(false);
    const before = this.prompts.filter((p) => !p.settled).map((p) => p.done);
    const entry = this.add([{ type: 'text', text: fitAntigravityPrompt(text) }]);
    return new Promise<boolean>((resolve) => {
      let answered = false;
      const answer = (taken: boolean) => {
        if (answered) return;
        answered = true;
        clearTimeout(timer);
        if (!taken) entry.refused = true;
        resolve(taken);
      };
      const timer = setTimeout(() => answer(!entry.error), this.graceMs);
      timer.unref?.();
      // An earlier prompt answered: this one carries the turn on.
      if (before.length) void Promise.race(before).then(() => answer(!entry.error));
      void entry.done.then(() => answer(entry.error === undefined));
    });
  };

  /**
   * Waits until every prompt of the turn has answered (one sent meanwhile too), then: the result of the
   * one that answered last, and the turn's tokens; throws the error of a prompt that failed (not a
   * refused steering one).
   */
  async done(): Promise<{ result: any; inputTokens?: number; outputTokens?: number }> {
    for (;;) {
      const open = this.prompts.filter((p) => !p.settled);
      if (!open.length) break;
      await Promise.race(open.map((p) => p.done));
    }
    this.closed = true;
    const counted = this.prompts.filter((p) => !p.refused);
    const failed = counted.find((p) => p.error !== undefined);
    if (failed) throw failed.error;
    const lastIndex = this.order.filter((i) => !this.prompts[i]!.refused).at(-1);
    const result = lastIndex === undefined ? undefined : this.prompts[lastIndex]!.result;
    const sum = (key: 'inputTokens' | 'outputTokens') => {
      const values = counted.map((p) => acpTokens(p.result?.usage)[key]).filter((v): v is number => v !== undefined);
      return values.length ? values.reduce((a, b) => a + b, 0) : undefined;
    };
    return { result, inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens') };
  }

  /** No more prompts (the turn is being stopped or is over). */
  close(): void {
    this.closed = true;
  }

  private add(prompt: unknown[]) {
    const index = this.prompts.length;
    const entry: AntigravityPrompts['prompts'][number] = { settled: false, done: Promise.resolve() };
    entry.done = this.send(prompt)
      .then(
        (result) => {
          entry.result = result;
        },
        (err: unknown) => {
          entry.error = err;
        },
      )
      .finally(() => {
        entry.settled = true;
        this.order.push(index);
      });
    this.prompts.push(entry);
    return entry;
  }
}

/** One Antigravity turn over ACP, with its own settings folder `runDir` (in the account's CLI folder). */
async function antigravityTurn(
  o: RunOptions,
  runDir: string,
  sandboxed: boolean,
  protectedPaths: readonly string[],
  disableTelemetryFlag = false,
): Promise<RunResult> {
  let child: ChildProcess | undefined;
  let sessionId: string | undefined;
  let userAborted = false;
  /** Until `session/new` or `session/resume` answers, its updates are not this turn's. */
  let opening = true;
  /** The turn's prompts, once the first is out (steering sends more). */
  let prompts: AntigravityPrompts | undefined;
  const stop = new AbortController();
  const stopSoon = (ms: number) => setTimeout(() => stop.abort(), ms).unref();

  const conn = new JsonRpcConnection((line) => child?.stdin?.write(line + '\n'));
  // The calls it reports ended: a request about one is withdrawn, or not asked at all.
  const endedCalls = new AcpEndedCalls();
  const updates = createAntigravityUpdateHandler(o.onEvent);
  // The process groups agy's commands run in, to end what they leave running (`endStrays`).
  const startedAt = Date.now();
  const groups = new Set<number>();
  const noteGroups = () => {
    if (child?.pid) for (const g of commandGroups(listProcs(), child.pid)) groups.add(g);
  };
  conn.onNotification = (method, params) => {
    if (method !== 'session/update') return;
    const u = params?.update;
    endedCalls.note(params?.sessionId, u);
    // A command running (or just backgrounded): its process group, while agy is still its parent.
    if ((u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update') && isAntigravityCommand(u as AntigravityToolCall))
      noteGroups();
    if (opening) return;
    if (!sessionId || params?.sessionId !== sessionId) return;
    updates.handle(u);
  };
  conn.onRequest = async (method, params, withdrawn) => {
    if (method !== 'session/request_permission') throw new RpcError(-32601, `${method} is not supported`);
    const options: { optionId: string; kind: string }[] = Array.isArray(params?.options) ? params.options : [];
    const rawCall = (params?.toolCall ?? {}) as AntigravityToolCall;
    const call = mergeAntigravityToolCall(rawCall, rawCall.toolCallId ? updates.call(String(rawCall.toolCallId)) : undefined);
    const verdict = antigravityPermissionDecision(
      o.permission,
      call,
      o.cwd,
      o.addDirs,
      protectedPaths,
      o.guard,
      o.readDirs,
      o.attachmentsDir,
      process.platform,
      sandboxed,
    );
    let decision: AcpDecision;
    let label = `${t().antigravityRefused}${t().antigravityEndsTurn}`;
    if (verdict.run === 'allow') decision = { allow: true };
    else if (verdict.run === 'refuse') {
      decision = { allow: false, reason: verdict.reason };
      label = `${verdict.reason}${t().antigravityEndsTurn}`;
    } else if (o.requestApproval) {
      // Not asked, or withdrawn, when the CLI withdrew it (no answer goes) or reported its call ended:
      // neither is the user's refusal.
      const asked = await askUnlessEnded(endedCalls, params, withdrawn, (signal) =>
        o.requestApproval!(antigravityApprovalRequest(o.permission, call, o.cwd, o.addDirs, sandboxed), signal),
      );
      if ('gone' in asked) return asked.gone === 'withdrawn' ? null : endedAnswer(options);
      const answer = asked.answer;
      decision = answer.allow ? { allow: true } : { allow: false, reason: answer.note ?? '' };
      label = declinedLabel(answer.note);
    } else decision = { allow: false, reason: 'Not covered by the permission' };
    if (!decision.allow && call.toolCallId) updates.refused(call.toolCallId, label);
    return answerPermission(
      decision,
      options.filter((x) => x.kind !== 'allow_always' && x.kind !== 'reject_always'),
    );
  };

  const onAbort = () => {
    userAborted = true;
    if (sessionId) conn.notify('session/cancel', { sessionId });
    stopSoon(2000);
  };
  o.signal.addEventListener('abort', onAbort, { once: true });

  const env: NodeJS.ProcessEnv = applyAgentTelemetryEnv('antigravity', { ...o.env });
  delete env[ANTIGRAVITY_HOME_ENV];
  delete env[ANTIGRAVITY_KEY_ONLY_ENV];
  const exited = runProcess({
    bin: o.bin,
    args: antigravityArgs(o.env, o.permission, runDir, sandboxed, disableTelemetryFlag),
    cwd: o.cwd, // agy reads its rules (GEMINI.md, AGENTS.md, .agents/) from the folder it starts in up to the repository's root
    env,
    signal: stop.signal,
    timeoutMs: turnTimeoutMs(o),
    keepStdinOpen: true,
    onSpawn: (c) => (child = c),
    onLine: conn.handleLine,
  }).then(
    (res) => {
      conn.close(new AgentRunError(res.timedOut ? t().timedOut : tail(res.stderr) || t().exitedWithoutTurn('agy', res.code)));
      return res;
    },
    (err: Error) => {
      conn.close(err);
      throw err;
    },
  );
  exited.catch(() => undefined); // surfaced through the pending requests instead

  try {
    const init = await conn.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const caps = init?.agentCapabilities ?? {};
    const httpMcp = Boolean(caps.mcpCapabilities?.http);
    const mcpServers = acpMcpServers(o.mcpServers ?? [], httpMcp, 'antigravity');
    if (!httpMcp) {
      const skipped = (o.mcpServers ?? []).filter((s) => s.transport === 'http' && !s.fallback).map((s) => s.name);
      if (skipped.length) o.onEvent({ type: 'notice', text: t().mcpHttpUnsupported(PROVIDER_LABEL.antigravity, skipped.join(', ')) });
    }
    // The briefing goes into its system prompt when it says it takes one there, else on top of the prompt.
    const systemPrompt = Boolean(caps._meta?.antigravity?.systemPrompt?.append);
    const last = o.sessionId ? briefed.get(o.sessionId) : undefined;
    const meta = systemPrompt ? antigravitySessionMeta(o.systemPrompt, last) : undefined;
    const dirs = caps.sessionCapabilities?.additionalDirectories && o.addDirs?.length ? { additionalDirectories: o.addDirs } : {};
    const signIn = (err: unknown): never => {
      const message = err instanceof Error ? err.message : String(err);
      if (/authenticat|sign in|log in|login/i.test(message))
        throw new AgentRunError(t().antigravitySignIn(message), false, undefined, 'auth');
      throw err instanceof AgentRunError ? err : new AgentRunError(message);
    };
    let opened: any;
    if (o.sessionId) {
      sessionId = o.sessionId;
      opened = await conn
        .request('session/resume', { sessionId, cwd: o.cwd, mcpServers, ...dirs, ...(meta ? { _meta: meta } : {}) })
        .catch(signIn);
    } else {
      opened = await conn.request('session/new', { cwd: o.cwd, mcpServers, ...dirs, ...(meta ? { _meta: meta } : {}) }).catch(signIn);
      sessionId = String(opened?.sessionId ?? '');
      if (!sessionId) throw new AgentRunError(t().antigravityNoSession);
    }
    opening = false;
    o.onEvent({ type: 'session', sessionId });
    if (userAborted) throw new AgentRunError(t().stopped, true);

    await setAntigravityOptions(conn, sessionId, opened, o);

    const text = fitAntigravityPrompt(systemPrompt ? o.prompt : antigravityPromptText(o.prompt, o.systemPrompt, last));
    const promptSession = sessionId;
    prompts = new AntigravityPrompts(
      (prompt) => conn.request('session/prompt', { sessionId: promptSession, prompt }),
      acpPrompt(text, o.images),
    );
    // From now on a message the user sends may go into the turn (steering), as another prompt.
    o.onSteer?.(prompts.steer);
    const { result, ...tokens } = await prompts.done();
    o.onSteer?.(undefined);
    rememberBriefing(sessionId, o.systemPrompt);
    updates.finish();
    if (userAborted) throw new AgentRunError(t().stopped, true);
    if (result?.stopReason === 'cancelled') throw new AgentRunError(t().antigravityCancelled);
    if (result?.stopReason === 'refusal')
      throw new AgentRunError(t().openRefusal(PROVIDER_LABEL.antigravity), false, undefined, undefined, true);
    // The turn's: one process per turn (a resumed session's answer counts only the turn's calls).
    return { sessionId, ...tokens };
  } catch (err) {
    if (userAborted) throw new AgentRunError(t().stopped, true);
    if (err instanceof AgentRunError) throw err;
    throw new AgentRunError(err instanceof Error ? err.message : String(err));
  } finally {
    opening = false;
    o.onSteer?.(undefined);
    prompts?.close();
    o.signal.removeEventListener('abort', onAbort);
    noteGroups();
    child?.stdin?.end(); // agy exits when its stdin closes
    stopSoon(3000);
    await exited.catch(() => undefined);
    await endStrays(groups, startedAt);
  }
}

/** A session's config option by id. */
const option = (opts: any[] | undefined, id: string) => (Array.isArray(opts) ? opts.find((c) => c?.id === id) : undefined);

/** A config option's values. */
export const antigravityOptionValues = (o: any): string[] =>
  Array.isArray(o?.options) ? o.options.map((x: any) => (typeof x?.value === 'string' ? x.value : '')).filter(Boolean) : [];

/** The session's thinking level: its option of category `thought_level` (not a mere on/off switch). */
export function antigravityEffortOption(options: unknown): any {
  const o = Array.isArray(options) ? options.find((c: any) => c?.category === 'thought_level') : undefined;
  const values = antigravityOptionValues(o);
  return values.length && !values.every((v) => v === 'true' || v === 'false') ? o : undefined;
}

/**
 * The model a session should be moved to for it to run on one of Google's own (`antigravityGoogleModel`),
 * from its `model` option: none when it is on one already; else the first of Google's it offers, or
 * `null` when it offers none. A session without a `model` option says nothing (undefined).
 */
export function antigravityGoogleFallback(modelOption: any): string | null | undefined {
  if (!modelOption) return undefined;
  const options: { value: string; name?: string }[] = Array.isArray(modelOption.options)
    ? modelOption.options.filter((x: any) => typeof x?.value === 'string' && x.value)
    : [];
  const nameOf = (v: string) => {
    const n = options.find((x) => x.value === v)?.name;
    return typeof n === 'string' ? n : undefined;
  };
  const current = typeof modelOption.currentValue === 'string' ? modelOption.currentValue : '';
  if (current && antigravityGoogleModel(current, nameOf(current))) return undefined;
  return options.find((x) => antigravityGoogleModel(x.value, nameOf(x.value)))?.value ?? null;
}

/**
 * Puts the session in agy's default mode (a resumed one may be in another: its mode decides what runs
 * without asking), and sets its model, then its thinking level (only one the model offers, of its option
 * of category `thought_level`), each only when it differs. It runs on Google's own models only: with no
 * model given, a session on another maker's (the account's default, or agy's) is moved to the first of
 * Google's it offers (`antigravityGoogleFallback`), and refused when it offers none, or, on a Google
 * sign-in, when it says nothing of its model.
 */
async function setAntigravityOptions(conn: JsonRpcConnection, sessionId: string, opened: any, o: RunOptions): Promise<void> {
  let opts: any[] | undefined = opened?.configOptions;
  const set = async (configId: string, value: string, rejected: (value: string, err: string) => string) => {
    const r = await conn.request('session/set_config_option', { sessionId, configId, value }).catch((err: Error) => {
      throw new AgentRunError(rejected(value, err.message));
    });
    // Its options as they now are; an answer without them changed only the one set.
    if (Array.isArray(r?.configOptions) && r.configOptions.length) opts = r.configOptions;
    else if (Array.isArray(opts)) opts = opts.map((c) => (c?.id === configId ? { ...c, currentValue: value } : c));
  };
  const mode = option(opts, 'mode')?.currentValue ?? opened?.modes?.currentModeId;
  if (mode !== undefined && mode !== 'default') await set('mode', 'default', (_v, err) => t().antigravityRejectedMode(err));
  if (o.model && option(opts, 'model')?.currentValue !== o.model) await set('model', o.model, t().antigravityRejectedModel);
  const fallback = antigravityGoogleFallback(option(opts, 'model'));
  if (fallback) await set('model', fallback, t().antigravityRejectedModel);
  const after = option(opts, 'model');
  if (after ? antigravityGoogleFallback(after) !== undefined : !antigravityOnKey(o.env)) {
    throw new AgentRunError(t().antigravityNoGoogleModel(typeof after?.currentValue === 'string' ? after.currentValue : ''));
  }
  const effort = o.effort ? antigravityEffortOption(opts) : undefined;
  if (o.effort && effort && antigravityOptionValues(effort).includes(o.effort) && effort.currentValue !== o.effort) {
    await set(String(effort.id), o.effort, t().antigravityRejectedEffort);
  }
}
