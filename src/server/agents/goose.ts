import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  agentLimitsFor,
  API_BACKENDS,
  isApiBackend,
  parseBackendModel,
  type ModelOption,
  type NativeHook,
  type NativeMcpServer,
  type NativeMemoryFile,
  type NativePart,
  type NativePlugin,
  type NativeSkill,
  type Permission,
  type PlanEntry,
  type ToolCallKind,
} from '../../shared/types';
import { API_BACKEND_HOST, backendLabel, urlHost, type BackendRun } from '../backends';
import { runLimits, SHORT_CONTEXT, toolOutputChars } from '../contextWindow';
import type { TokenLimits } from '../../shared/types';
import { commandLine, parseCommandLine, parseShellSyntax } from '../commands';
import { searchDirs } from '../executable';
import { t } from '../i18n';
import type { NativeProbe } from '../native';
import { openRunDatabase, openSqliteFile, plainDatabaseFiles, readRunDatabase, transaction } from '../db';
import { removeTree } from '../fsRemove';
import { converse } from '../process';
import type { JsonRpcConnection } from './acp';
import {
  acpBriefing,
  acpMcpServers,
  acpTurn,
  defaultAcpDeps,
  type AcpAgentSpec,
  type AcpCallInfo,
  type AcpSessionMethod,
  type AcpSessionState,
  type AcpToolCall,
  type AcpTurnDeps,
  type AcpUsageUpdate,
} from './acpTurn';
import {
  localMcpPorts,
  openAgentHome,
  sealedFolder,
  startStateOver,
  type OpenAgentDefinition,
  type OpenCatalog,
  type OpenHomeLayout,
  type OpenRunContext,
  type OpenSandboxNeeds,
} from './open';
import { AgentRunError, type AgentRunner, type McpServerSpec, type RunOptions, type RunResult } from './types';

/*
 * Goose: `goose` (Homebrew `block-goose-cli`) over ACP, `goose acp` (checked with 1.58.1). What this
 * file does, and why, is in docs/open-agents.md ("Goose"); the investigation behind it found:
 *
 * - Home. `GOOSE_PATH_ROOT` moves its config, data, state and `.agents` folder, but Goose still finds
 *   skills and recipes through `$HOME` (`~/.agents/skills`, `~/.claude/skills`, `~/.config/agents/skills`,
 *   `~/.goose/recipes`), so both point at the run's state folder (the conversation member's own: its
 *   sessions are no other member's or conversation's; its config there is written each run, read-only).
 *   Its shell commands get the user's own `HOME` back
 *   through a small wrapper (`GOOSE_SHELL`), so git, rustup, nvm and the like keep working.
 * - Everything a run decides goes in variables (Goose reads a variable before `config.yaml` for every
 *   key, and reads `config.yaml` again on each access, so a file shared by parallel runs would race):
 *   provider, model, mode, extensions (`EXTENSIONS`), plugins (`PLUGINS`), instruction files
 *   (`CONTEXT_FILE_NAMES`). Variables the server inherited that would change what it does are taken out.
 * - Keyring and telemetry off (`GOOSE_DISABLE_KEYRING`: any value), session naming off (an extra model
 *   call per new session).
 * - Its loaded session keeps the provider, model, effort and mode it had: they are set again after every
 *   `session/load`, provider first (setting it resets the model), then model, effort and mode.
 * - Read-only and edit run in `approve` mode, where Goose asks about every tool call; full access in
 *   `auto`. Only `allow_once` / `reject_once` are ever answered: the "always" options write
 *   `permission.yaml`, and with its folder read-only (the relay sandbox) Goose panics and the turn hangs.
 *   `smart_approve` writes that file on every model call, so it is never used.
 * - A refusal's reason does not ride on the answer (Goose ignores `_meta.followup_message`): it goes to
 *   the model with `_goose/unstable/session/steer` right after, as a user message of the running turn.
 * - The briefing goes through `_goose/unstable/session/system-prompt/set` (append, key `harness-relay`).
 * - Tool calls come without a `kind` and permission requests with `kind: "other"`; what a call is comes
 *   from the tool's name (`_meta.goose.toolCall.toolName`, or the title's first part).
 * - Goose has no tool that reads a file: it reads with `shell`. In read-only, plain reading commands
 *   (`cat`, `ls`, `rg`… without redirection or substitution) count as reading.
 * - A turn's tokens and cost are what the session's totals in Goose's sessions database (its subagents'
 *   sessions included) grew by: the prompt's answer gives the last model call's tokens only.
 * - It keeps a session's extensions in that database (`sessions.extension_data`), an HTTP server's
 *   headers as they were given: a signed-in server's access token too. A `session/load` that gives a
 *   server of the same name replaces the kept one (only the load's header is sent, and kept); one the
 *   load does not give is started as kept. So the signed-in servers are taken out of the list sealed for
 *   resuming, and out of the database once the turn is over (`stripGooseSignIns`).
 */

/** The goose provider id of a Harness Relay endpoint (kept apart from Goose's own providers, such as `ollama`). */
export function gooseEndpointProvider(endpointId: string): string {
  return `relay-${endpointId}`;
}

/** The goose provider of a run: `openai`, `anthropic`, `xai`, or the endpoint's own. */
export function gooseProvider(run: Pick<BackendRun, 'kind' | 'backend'>): string {
  return run.kind === 'endpoint' ? gooseEndpointProvider(run.backend) : run.backend;
}

/** The variable an endpoint's key is handed to Goose in (its provider file names it; the key never goes in a file). */
export function gooseEndpointKeyVar(endpointId: string): string {
  return `HARNESS_RELAY_ENDPOINT_${endpointId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
}

/**
 * Goose's files: `GOOSE_PATH_ROOT` and `HOME` both point at `state`, the run's state folder (the
 * conversation member's own), since `GOOSE_PATH_ROOT` moves its config, data and state together; its
 * config there is written by Harness Relay before each run and read-only. Only the shell wrapper, the
 * same for every run, is in the shared home `root`. Outside a run `state` is Harness Relay's own.
 */
export function gooseHome(root: string, state = root): OpenHomeLayout {
  return {
    env: {
      HOME: state,
      GOOSE_PATH_ROOT: state,
      // Any value turns the keyring off; secrets come from the environment anyway.
      GOOSE_DISABLE_KEYRING: '1',
      GOOSE_TELEMETRY_OFF: '1',
      GOOSE_DISABLE_SESSION_NAMING: 'true',
    },
    // Sessions (SQLite), the model catalog cache, its apps; logs and full request logs.
    statePaths: [join(state, 'data'), join(state, 'state')],
    configPaths: [
      // config.yaml, permission.yaml, secrets.yaml, custom_providers/, .goosehints, AGENTS.md, skills/, recipes/, adversary.md
      join(state, 'config'),
      // The shell wrapper (GOOSE_SHELL).
      join(root, 'bin'),
      // plugins/ (hooks, MCP servers, skills), agents/, skills/, AGENTS.md, recipes/
      join(state, '.agents'),
      // .config/goose/settings.json (which plugins), .config/agents/skills
      join(state, '.config'),
      join(state, '.claude'),
      join(state, '.goose'),
    ],
  };
}

// --- What the relay sandbox needs for Goose ---------------------------------------------------
//
// Besides `gooseHome()` (statePaths writable, configPaths read-only) and the run's backend host,
// `gooseSandbox()` asks the relay sandbox for these opt-ins only (docs/sandboxing.md, "Harness Relay's
// own sandbox"; docs/open-agents.md, "Goose"):
// - `allowTlsTrustd` (macOS) when the run talks HTTPS: Goose checks TLS certificates through the
//   system (rustls-platform-verifier → Security framework → `com.apple.trustd.agent`), which the
//   sandbox blocks by default; every HTTPS request then fails with "invalid peer certificate:
//   OSStatus -26276" ("Network error: Could not connect"). No variable avoids it (`GOOSE_CA_CERT_PATH`
//   and `SSL_CERT_FILE` still go through the platform verifier: checked with 1.58.1). A plain-HTTP
//   endpoint and plain-HTTP MCP servers need none.
// - `quietlyDeniedHosts`: what Goose fetches by itself, and does without when refused.
// - `connectPorts`: the ports of the tool library's HTTP MCP servers on this computer, which Goose reaches
//   through the proxy (connect only: the sandbox may not listen on them, so no command can take over the
//   port of a server that is down).
// No pseudo-terminal, no Unix sockets.

/** Hosts Goose reaches by itself and does without when refused: denied quietly, never asked about. */
export const GOOSE_QUIET_HOSTS = [
  'models.dev', // its model catalog, fetched at every start (no switch turns it off)
  'api.osv.dev', // a malware check before an npx / uvx MCP server starts (it fails open)
  'us.i.posthog.com', // telemetry (off anyway)
];

/** The ports of the tool library's HTTP MCP servers on this computer (and the gateway's, over HTTP). */
export const gooseLocalMcpPorts = localMcpPorts;

/** Whether the run talks HTTPS: its backend, or one of the tool library's HTTP MCP servers. */
export function gooseUsesHttps(run: Pick<BackendRun, 'kind' | 'endpoint'>, servers: readonly McpServerSpec[] = []): boolean {
  if (run.kind !== 'endpoint' || /^https:/i.test(run.endpoint?.baseUrl ?? '')) return true;
  return servers.some((s) => s.transport === 'http' && /^https:/i.test(s.url));
}

/** What Goose needs from the relay sandbox for one run (below full access). */
export function gooseSandbox(ctx: Pick<OpenRunContext, 'run' | 'o'>): OpenSandboxNeeds {
  const ports = gooseLocalMcpPorts(ctx.o.mcpServers);
  return {
    quietlyDeniedHosts: [...GOOSE_QUIET_HOSTS],
    ...(gooseUsesHttps(ctx.run, ctx.o.mcpServers) ? { allowTlsTrustd: true } : {}),
    ...(ports.length ? { connectPorts: ports } : {}),
  };
}

// --- Per-run settings ------------------------------------------------------------------------

/** The session mode for each permission: `approve` asks about every tool call; `auto` asks about none. */
export function gooseMode(permission: Permission): 'approve' | 'auto' {
  return permission === 'full' ? 'auto' : 'approve';
}

/** Goose's thinking-effort levels (`thinking_effort`); a provider may offer fewer (a custom endpoint: `off`). */
export const GOOSE_EFFORTS = ['off', 'low', 'medium', 'high', 'max'];

/** Goose's own instruction files, read from the working directory up to the repository root. */
export const GOOSE_HINT_FILES = ['.goosehints', 'AGENTS.md'];

/**
 * The platform extensions a run has besides `developer` (which `goose acp` always starts): `analyze`
 * (code structure), `summon` (`load`, `delegate`: subagents, whose tool calls are asked about like
 * the agent's own) and `todo` (its notes, shown as the plan). Left out: `apps` (writes HTML apps),
 * `extensionmanager` (would let the model turn on other extensions, such as computer control),
 * `scheduler`, `tom`, `chatrecall`, `summarize`, `code_execution`.
 */
export const GOOSE_PLATFORM_EXTENSIONS = ['analyze', 'summon', 'todo'];

/** The extension its subagents come from (`delegate`), left out with them (`subagents` in `nativeOff`). */
export const GOOSE_SUBAGENT_EXTENSION = 'summon';

/** The platform extensions a run has besides `developer`: all of `GOOSE_PLATFORM_EXTENSIONS`, `summon` only with its subagents. */
export function goosePlatformExtensions(off: readonly NativePart[] = []): string[] {
  return off.includes('subagents')
    ? GOOSE_PLATFORM_EXTENSIONS.filter((n) => n !== GOOSE_SUBAGENT_EXTENSION)
    : [...GOOSE_PLATFORM_EXTENSIONS];
}

/** `EXTENSIONS` for a run (Goose takes a config key's value from its upper-case variable, as JSON). */
export function gooseExtensionsEnv(off: readonly NativePart[] = []): string {
  const entries = Object.fromEntries(
    goosePlatformExtensions(off).map((name) => [name, { enabled: true, type: 'platform', name, description: '', bundled: true }]),
  );
  return JSON.stringify(entries);
}

/** One plugin folder Goose would load: a project's (`<cwd>/.agents/plugins/<name>`) or its home's. */
export interface GoosePluginDir {
  name: string;
  root: string;
  scope: 'project' | 'user';
}

/** The plugin folders Goose finds for `cwd` (each child folder of `.agents/plugins`), the project's first. */
export function goosePluginDirs(cwd: string, home: string): GoosePluginDir[] {
  const list = (dir: string, scope: GoosePluginDir['scope']): GoosePluginDir[] => {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => ({ name: e.name, root: join(dir, e.name), scope }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  };
  const project = join(cwd, '.agents', 'plugins');
  const user = join(home, '.agents', 'plugins');
  return [...(project === user ? [] : list(project, 'project')), ...list(user, 'user')];
}

/**
 * `PLUGINS` for a run: every plugin folder Goose would find, on or off (all off when the run leaves
 * plugins out, or one by its folder). Listing them all also keeps Goose from writing new ones into
 * `config.yaml`, which it does for a plugin it has not seen.
 */
export function goosePluginsEnv(plugins: readonly GoosePluginDir[], o: Pick<RunOptions, 'nativeOff' | 'nativeItems'>): string {
  const allOff = o.nativeOff?.includes('plugins') ?? false;
  const off = new Set(o.nativeItems?.plugins ?? []);
  return JSON.stringify(Object.fromEntries(plugins.map((p) => [p.root, { enabled: !allOff && !off.has(p.root) }])));
}

/**
 * Variables the server may have inherited that would change what Goose does, besides every `GOOSE_*`
 * one: config keys it reads from the environment first, and providers' addresses.
 */
export const GOOSE_INHERITED_VARS = [
  'EXTENSIONS',
  'PLUGINS',
  'CONTEXT_FILE_NAMES',
  'OPENAI_HOST',
  'OPENAI_BASE_PATH',
  'OPENAI_BASE_URL',
  'OPENAI_ORGANIZATION',
  'OPENAI_PROJECT',
  'OPENAI_CUSTOM_HEADERS',
  'OPENAI_TIMEOUT',
  'ANTHROPIC_HOST',
  'ANTHROPIC_TIMEOUT',
  'XAI_HOST',
  'SECURITY_PROMPT_ENABLED',
];

/**
 * Prefixes of inherited variables Goose would send its traces with: OpenTelemetry (`OTEL_EXPORTER_OTLP_*`,
 * `OTEL_*_EXPORTER`, `OTEL_SERVICE_NAME`…) and Langfuse (`LANGFUSE_*`), each a way out for the turn's
 * prompts and replies.
 */
export const GOOSE_TRACING_PREFIXES = ['OTEL_', 'LANGFUSE_'];

/** Takes out what the server inherited that would change what Goose does (not the home's own variables). */
export function cleanGooseEnv(env: NodeJS.ProcessEnv, keep: Record<string, string>): void {
  for (const name of Object.keys(env)) {
    if (name in keep) continue;
    if (name.startsWith('GOOSE_') || GOOSE_INHERITED_VARS.includes(name) || GOOSE_TRACING_PREFIXES.some((p) => name.startsWith(p)))
      delete env[name];
  }
}

/**
 * A custom endpoint as a Goose provider file (`config/custom_providers/<provider>.json`). Each model with
 * a context window known in Settings has it as its `context_limit`, which Goose takes before asking the
 * server (llama.cpp's `meta.n_ctx`), its catalog or its default of 128,000 tokens; only
 * `GOOSE_CONTEXT_LIMIT` comes first (`ContextLimitResolver`, Goose 1.58.1).
 */
export function gooseEndpointFile(
  endpoint: { id: string; name: string; baseUrl: string; models: string[]; apiKey?: string; limits?: Record<string, TokenLimits> },
  extraModel?: string,
): Record<string, unknown> {
  const models = [...new Set([...endpoint.models, ...(extraModel ? [extraModel] : [])].filter(Boolean))];
  return {
    name: gooseEndpointProvider(endpoint.id),
    engine: 'openai',
    display_name: endpoint.name || endpoint.id,
    description: 'Written by Harness Relay before each run; changes here are replaced.',
    api_key_env: endpoint.apiKey ? gooseEndpointKeyVar(endpoint.id) : '',
    requires_auth: Boolean(endpoint.apiKey),
    base_url: endpoint.baseUrl,
    models: models.map((name) => {
      const context = runLimits(endpoint, name)?.context;
      return { name, ...(context ? { context_limit: context } : {}) };
    }),
    supports_streaming: true,
    // Its typed models, without asking the endpoint for its list (Goose asks when the list is empty).
    ...(models.length ? { dynamic_models: false } : {}),
  };
}

/** Goose's own limit of one tool response, in characters, beyond which it goes to a file (`GOOSE_MAX_TOOL_RESPONSE_SIZE`, Goose 1.58.1). */
export const GOOSE_TOOL_RESPONSE_MAX = 200_000;

/**
 * The variables a run's model's limits set (Settings → Members → Model connections), none without them:
 * - `GOOSE_MAX_TOKENS`: its output limit, when known (otherwise Goose sends none, and the server gives
 *   an answer what the window has left);
 * - `GOOSE_MAX_TOOL_RESPONSE_SIZE`: one tool response at most `toolOutputChars()` (an eighth of the
 *   window) where that is less than Goose's 200,000 characters (some 50,000 tokens); a longer one goes
 *   to a file the agent can read in parts;
 * - `GOOSE_TOOL_PAIR_SUMMARIZATION` in a short window (`SHORT_CONTEXT`): Goose sums up the oldest tool
 *   calls and their results, ten at a time, once more than its cutoff (10 tool calls in such a window)
 *   come before the turn's own, so a full compaction comes later. It costs a model call for each, which
 *   a small window's server is spared from a compaction meanwhile.
 * Goose compacts at 80% of the window (`GOOSE_AUTO_COMPACT_THRESHOLD`), left as it is; its persistent
 * instructions are left out under 32,000 tokens by Goose itself.
 */
export function gooseContextEnv(l: TokenLimits | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  if (l?.output) env.GOOSE_MAX_TOKENS = String(l.output);
  if (l?.context) {
    const chars = toolOutputChars(l.context);
    if (chars < GOOSE_TOOL_RESPONSE_MAX) env.GOOSE_MAX_TOOL_RESPONSE_SIZE = String(chars);
    if (l.context <= SHORT_CONTEXT) env.GOOSE_TOOL_PAIR_SUMMARIZATION = 'true';
  }
  return env;
}

/** `config.yaml`: only what never differs between runs (the rest is in variables). */
export const GOOSE_CONFIG_YAML = [
  '# Written by Harness Relay before each run; changes here are replaced.',
  '# What a run decides (provider, model, mode, extensions, plugins) is in its environment instead.',
  'GOOSE_TELEMETRY_ENABLED: false',
  'GOOSE_DISABLE_KEYRING: true',
  'GOOSE_DISABLE_SESSION_NAMING: true',
  '',
].join('\n');

/** `permission.yaml` with no rules: in `approve` mode every tool call then comes to Harness Relay. */
export const GOOSE_PERMISSION_YAML = ['user:', '  always_allow: []', '  ask_before: []', '  never_allow: []', ''].join('\n');

/**
 * The shell Goose's `shell` tool runs commands with: the user's own `HOME` back, then bash. Fixed text
 * (AGENTS.md: no path in a shell's text): the home and the bash it runs come in its environment
 * (`gooseShellEnv`), and are taken out before bash starts.
 */
export const GOOSE_SHELL_WRAPPER = String.raw`#!/bin/sh
# Written by Harness Relay: Goose runs with a home of its own; its commands get the user's back.
HOME=$HARNESS_RELAY_USER_HOME
export HOME
b=$HARNESS_RELAY_GOOSE_BASH
[ -n "$b" ] || b=/bin/sh
unset HARNESS_RELAY_USER_HOME HARNESS_RELAY_GOOSE_BASH
exec "$b" "$@"
`;

/** What `GOOSE_SHELL_WRAPPER` reads: the user's real home and the bash it runs. */
export function gooseShellEnv(realHome: string, bash: string): Record<string, string> {
  return { HARNESS_RELAY_USER_HOME: realHome, HARNESS_RELAY_GOOSE_BASH: bash };
}

/** bash on PATH (as Goose would pick it), else /bin/sh. */
export function findBash(path = process.env.PATH ?? ''): string {
  for (const dir of delimiter === ':' ? searchDirs(path) : path.split(delimiter).filter(Boolean)) {
    const candidate = join(dir, 'bash');
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // not here
    }
  }
  return '/bin/sh';
}

/** Writes `content` at `path` unless it is there already: beside it, then renamed into place (parallel runs read old or new). */
function writeIfChanged(path: string, content: string, mode = 0o600): void {
  try {
    if (!lstatSync(path).isSymbolicLink() && readFileSync(path, 'utf8') === content) return;
  } catch {
    // not there yet
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.relay-${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temp, content, { mode, flag: 'wx' });
  try {
    renameSync(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/** Makes `path` and everything in it removable (a run may have taken write permission off), not following links. */
function unlock(path: string): void {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return;
  }
  if (!st.isDirectory()) return;
  chmodSync(path, 0o700);
  for (const name of readdirSync(path)) unlock(join(path, name));
}

/**
 * Makes `dir` a folder of its own (not a link) holding only the entries named in `keep`: anything else
 * an earlier run left there (a plugin, a skill, a recipe, a hints file…) is removed, so that a run
 * with full access cannot plant what a later read-only run of the same member then loads.
 */
export function resetGooseDir(dir: string, keep: readonly string[] = []): void {
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    st = undefined;
  }
  if (st && (!st.isDirectory() || st.isSymbolicLink())) rmSync(dir, { force: true, recursive: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(dir)) {
    if (keep.includes(name)) continue;
    unlock(join(dir, name));
    chmodSync(dir, 0o700);
    rmSync(join(dir, name), { recursive: true, force: true });
  }
}

/** What `prepare` needs besides the run (swapped in tests). */
export interface GoosePrepareDeps {
  /** The user's own home, for the commands Goose runs. */
  realHome: string;
  bash: string;
}

/**
 * Writes Goose's files in its home and its variables for one run: its config (`config.yaml`, an empty
 * `permission.yaml`, no `secrets.yaml`), each endpoint as a provider file, the shell wrapper; then the
 * provider, model, mode, extensions, plugins and instruction files in `ctx.env`.
 */
export function prepareGoose(ctx: OpenRunContext, deps: GoosePrepareDeps = { realHome: homedir(), bash: findBash(ctx.env.PATH) }): void {
  const { o, run, home, env } = ctx;
  const root = home.root;
  // GOOSE_PATH_ROOT and HOME: the conversation member's own folder.
  const own = home.state;
  checkGooseSessions(ctx);
  // Where an earlier version kept each session's cost between turns.
  rmSync(join(root, 'relay-cost'), { recursive: true, force: true });
  for (const dir of home.statePaths) mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Its config folders hold only what Harness Relay writes in them, every run (a run with full access
  // may have left anything there; a sandboxed one cannot write them).
  const config = join(own, 'config');
  const wanted = run.backends.endpoints.map((e) => `${gooseEndpointProvider(e.id)}.json`);
  resetGooseDir(config, ['config.yaml', 'permission.yaml', 'custom_providers']);
  const providers = join(config, 'custom_providers');
  resetGooseDir(providers, wanted);
  for (const dir of home.configPaths) if (dir !== config && dir !== join(root, 'bin')) resetGooseDir(dir);
  resetGooseDir(join(root, 'bin'), ['bash']);
  writeIfChanged(join(config, 'config.yaml'), GOOSE_CONFIG_YAML);
  writeIfChanged(join(config, 'permission.yaml'), GOOSE_PERMISSION_YAML);
  // Every endpoint as a provider (the same file for every run, so parallel runs agree).
  for (const e of run.backends.endpoints)
    writeIfChanged(join(providers, `${gooseEndpointProvider(e.id)}.json`), JSON.stringify(gooseEndpointFile(e), null, 2) + '\n');

  // The shell wrapper is a POSIX shell script, which Windows cannot run: there Goose keeps its own
  // shell (it runs only with full access there).
  const windows = (ctx.platform ?? process.platform) === 'win32';
  const shell = join(root, 'bin', 'bash');
  if (!windows) writeIfChanged(shell, GOOSE_SHELL_WRAPPER, 0o700);
  // The tool library's MCP servers get the user's HOME too (gooseMcpServers).
  ctx.state.realHome = deps.realHome;

  cleanGooseEnv(env, home.env);
  Object.assign(env, home.env, {
    GOOSE_PROVIDER: gooseProvider(run),
    GOOSE_MODEL: run.model,
    GOOSE_MODE: gooseMode(o.permission),
    ...(windows ? {} : { GOOSE_SHELL: shell, ...gooseShellEnv(deps.realHome, deps.bash) }),
    EXTENSIONS: gooseExtensionsEnv(o.nativeOff),
    PLUGINS: goosePluginsEnv(goosePluginDirs(o.cwd, own), o),
    CONTEXT_FILE_NAMES: JSON.stringify(o.nativeOff?.includes('instructions') ? [] : GOOSE_HINT_FILES),
    // A model server of the user's often serves one request at a time: one subagent at once there (5 by default).
    ...(run.kind === 'endpoint' ? { GOOSE_MAX_CONCURRENT_SUBAGENTS: '1' } : {}),
  });
  // The member's own limit: the model calls ("turns") Goose makes for one prompt before it stops to ask.
  const steps = agentLimitsFor('goose', o.limits)?.steps;
  if (steps) env.GOOSE_MAX_TURNS = String(steps);
  // The run's model's context window and output limit, and what a short window needs.
  Object.assign(env, gooseContextEnv(run.endpoint ? runLimits(run.endpoint, run.model) : undefined));
  if (run.endpoint?.apiKey) env[gooseEndpointKeyVar(run.endpoint.id)] = run.endpoint.apiKey;
}

/**
 * Before anything of a run is written in the state folder: what earlier runs' commands could have
 * left in Goose's sessions database. A resumed session gets back only what Harness Relay gave it
 * (`restoreGooseSession`; a keyless run never resumes); before a new session, the triggers and views
 * are dropped (`openRunDatabase`), since one could change the new session's row before it is sealed
 * (`sealGooseExtensions`). Before either, the signed-in servers of an earlier run that could not take
 * them out itself (the server stopped during it) are taken out (`stripGooseSignIns`). When that fails
 * the state starts over, empty (`startStateOver`). Then this run's signed-in servers are noted, for
 * the same reason (`GOOSE_SIGNINS_PENDING`).
 */
function checkGooseSessions(ctx: OpenRunContext): void {
  const { o, home } = ctx;
  const sealed = o.stateKey ? sealedFolder(home.root, o.stateKey) : undefined;
  try {
    // A link a command made in place of one of the database's folders would lead what follows to a database elsewhere.
    const link = gooseDbFolderLink(home.state);
    if (link) throw new Error(`${link}: not a folder (a link, a file…)`);
    const pending = sealed ? pendingGooseSignIns(sealed) : [];
    if (pending.length) stripGooseSignIns(home.state, { names: pending, secrets: [] });
    if (o.sessionId && sealed)
      restoreGooseSession(home.state, sealed, o.sessionId, o.nativeOff?.includes('subagents') ? [GOOSE_SUBAGENT_EXTENSION] : []);
    else if (existsSync(gooseSessionsDb(home.state))) openRunDatabase(gooseSessionsDb(home.state)).close();
  } catch (err) {
    startStateOver(ctx, err as Error);
  }
  if (!sealed) return;
  const { names } = gooseSignIns(o);
  if (names.length) {
    mkdirSync(sealed, { recursive: true, mode: 0o700 });
    writeFileSync(join(sealed, GOOSE_SIGNINS_PENDING), JSON.stringify({ names }), { mode: 0o600 });
  } else rmSync(join(sealed, GOOSE_SIGNINS_PENDING), { force: true });
}

// --- The session ------------------------------------------------------------------------------

/** Goose's sessions database in a run's state folder (its `data/` under `GOOSE_PATH_ROOT`). */
export function gooseSessionsDb(state: string): string {
  return join(state, 'data', 'sessions', 'sessions.db');
}

/** Where a session's extension list is kept in its row's `extension_data`. */
const GOOSE_EXTENSIONS_KEY = 'enabled_extensions.v0';

/** The file in a state key's sealed folder with the extension list its session started with. */
const SEALED_EXTENSIONS = 'goose-extensions.json';

/** The platform extensions a session may have: `developer` and the run's (`GOOSE_PLATFORM_EXTENSIONS`). */
const GOOSE_SESSION_PLATFORMS = new Set(['developer', ...GOOSE_PLATFORM_EXTENSIONS]);

/**
 * The columns of a session's row that change what Goose does with it once loaded, which Harness Relay
 * never sets (its briefing in `system_prompt_extras_json` is set again after every load): a recipe,
 * with extensions and instructions of its own, the system prompt, a container to run in.
 */
export const GOOSE_SESSION_CLEARED = [
  'recipe_json',
  'user_recipe_values_json',
  'system_prompt_override',
  'system_prompt_extras_json',
  'container_id',
];

type GooseExtension = { type?: unknown; name?: unknown } & Record<string, unknown>;

/** A session row's extension list, or undefined when it has none. */
function storedExtensions(extensionData: unknown): GooseExtension[] | undefined {
  if (typeof extensionData !== 'string') return undefined;
  try {
    const list = (JSON.parse(extensionData) as Record<string, { extensions?: unknown }>)?.[GOOSE_EXTENSIONS_KEY]?.extensions;
    return Array.isArray(list) ? (list as GooseExtension[]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The tool library's servers that signed in themselves in a run (`McpServerSpec.signedIn`): their
 * names, and the access tokens in their `Authorization` headers.
 */
export interface GooseSignIns {
  names: string[];
  secrets: string[];
}

/** A run's signed-in servers (`GooseSignIns`). */
export function gooseSignIns(o: Pick<RunOptions, 'mcpServers'>): GooseSignIns {
  const servers = (o.mcpServers ?? []).filter((s) => s.signedIn && s.transport === 'http');
  return {
    names: servers.map((s) => s.name),
    secrets: servers.flatMap((s) =>
      Object.entries(s.headers)
        .filter(([name]) => name.toLowerCase() === 'authorization')
        .map(([, value]) => value.replace(/^Bearer\s+/i, '').trim())
        .filter(Boolean),
    ),
  };
}

/** An extension list without the signed-in servers: those of their names, and any that holds one of their tokens. */
function withoutSignIns(extensions: GooseExtension[], s: GooseSignIns): GooseExtension[] {
  return extensions.filter((e) => {
    if (e?.type !== 'platform' && typeof e?.name === 'string' && s.names.includes(e.name)) return false;
    const text = JSON.stringify(e) ?? '';
    return !s.secrets.some((secret) => text.includes(secret));
  });
}

/**
 * The file in a state key's sealed folder naming the signed-in servers of the run under way, until it
 * has taken them out of Goose's database (`cleanupGoose`); a run that finds it there takes them out
 * first (the server stopped during the earlier one).
 */
export const GOOSE_SIGNINS_PENDING = 'goose-signins.json';

/** The signed-in servers' names an earlier run left noted (`GOOSE_SIGNINS_PENDING`). */
function pendingGooseSignIns(sealed: string): string[] {
  try {
    const kept = JSON.parse(readFileSync(join(sealed, GOOSE_SIGNINS_PENDING), 'utf8')) as { names?: unknown };
    return Array.isArray(kept.names) ? kept.names.filter((n): n is string => typeof n === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * The largest sessions database (with its write-ahead log) `stripGooseSignIns` rebuilds, on the
 * server's own thread; a larger one (a command's doing: no member's sessions come near it) is removed.
 */
export const GOOSE_REBUILD_MAX_BYTES = 128 * 1024 * 1024;

/**
 * The first of the sessions database's folders (`data`, `data/sessions` in the state folder) that is
 * not a real folder, or undefined: a run's commands may write there, and a link in place of one would
 * lead a rewrite or a removal to a database elsewhere (the user's own Goose sessions, another member's).
 * A folder that is not there is none: there is nothing in it.
 */
function gooseDbFolderLink(state: string): string | undefined {
  for (const dir of [join(state, 'data'), join(state, 'data', 'sessions')]) {
    try {
      if (!lstatSync(dir).isDirectory()) return dir;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      return dir;
    }
  }
  return undefined;
}

/** Removes the sessions database's files; through a folder that is a link (`gooseDbFolderLink`), only that link. */
function removeGooseDb(state: string): void {
  const link = gooseDbFolderLink(state);
  if (link) return removeTree(link);
  for (const f of gooseDbFiles(state)) rmSync(f, { force: true });
}

/** The sessions database's files: the database, and the journals SQLite keeps beside it. */
function gooseDbFiles(state: string): string[] {
  const file = gooseSessionsDb(state);
  return [file, `${file}-wal`, `${file}-shm`, `${file}-journal`];
}

/**
 * Pieces of a token, at least one of which is whole in a file that holds the token, even split across
 * SQLite's pages (an overflow page's content starts after 4 bytes of its own, every 4092 bytes or so):
 * its halves, or 1000 characters at most, end to end and at its end. A short token is looked for whole.
 */
export function secretPieces(secret: string): string[] {
  if (secret.length < 32) return [secret];
  const size = Math.min(Math.ceil(secret.length / 2), 1000);
  const pieces = new Set<string>();
  for (let at = 0; at + size <= secret.length; at += size) pieces.add(secret.slice(at, at + size));
  pieces.add(secret.slice(secret.length - size));
  return [...pieces];
}

/**
 * Whether a file holds any of the tokens (`secretPieces`); a missing file holds none. A run's commands
 * may have made it: it is opened without following a link nor waiting (a named pipe would hold the
 * server's thread forever), and read only when it is a plain file of a size a database could have;
 * anything else throws, and the database is then removed.
 */
function holdsSecret(file: string, secrets: readonly string[]): boolean {
  let fd: number;
  try {
    fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
  let bytes: Buffer;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${file}: not a plain file`);
    if (st.size > GOOSE_REBUILD_MAX_BYTES) throw new Error(`${file}: too large to read (${st.size} bytes)`);
    bytes = Buffer.alloc(st.size);
    let read = 0;
    while (read < st.size) {
      const n = readSync(fd, bytes, read, st.size - read, read);
      if (n === 0) break;
      read += n;
    }
    bytes = bytes.subarray(0, read);
  } finally {
    closeSync(fd);
  }
  return secrets.some((secret) => secretPieces(secret).some((piece) => bytes.includes(piece)));
}

/**
 * Takes the signed-in servers out of every session's extension list in Goose's sessions database (a
 * subagent's too), so that their access tokens stay nowhere once the turn is over: Goose keeps an HTTP
 * server's headers there as it was given them. The database is then rebuilt (`VACUUM`), since a row
 * written again leaves its earlier versions in the file's free space (Goose writes a session's row again
 * as its todo notes change, and so does this), and its files are read back once it is closed: none may
 * hold a token (`secrets`), anywhere (a part of a row not looked at, a log a process still holds open).
 * What a run's commands could have put in it is dropped first (`openRunDatabase`). Throws when any of
 * it fails; `cleanupGoose` then removes the database.
 */
export function stripGooseSignIns(state: string, s: GooseSignIns): void {
  if (!s.names.length && !s.secrets.length) return;
  const link = gooseDbFolderLink(state);
  if (link) throw new Error(`${link}: not a folder (a link, a file…)`);
  const files = gooseDbFiles(state);
  const file = files[0]!;
  if (!existsSync(file)) {
    // No database, nothing kept, but a journal could hold a token all the same.
    if (files.slice(1).some((f) => holdsSecret(f, s.secrets))) throw new Error('a journal of a database that is gone holds a token');
    return;
  }
  const size = files.slice(0, 2).reduce((sum, f) => sum + (existsSync(f) ? lstatSync(f).size : 0), 0);
  if (size > GOOSE_REBUILD_MAX_BYTES) throw new Error(`${file}: too large to rebuild (${size} bytes)`);
  const db = openRunDatabase(file);
  try {
    const rows = db.prepare('SELECT rowid AS at, extension_data FROM sessions').all() as { at: number; extension_data: unknown }[];
    const update = db.prepare('UPDATE sessions SET extension_data = ? WHERE rowid = ?');
    transaction(db, () => {
      for (const row of rows) {
        const extensions = storedExtensions(row.extension_data);
        if (!extensions) continue;
        const kept = withoutSignIns(extensions, s);
        if (kept.length === extensions.length) continue;
        const data = JSON.parse(String(row.extension_data)) as Record<string, unknown>;
        data[GOOSE_EXTENSIONS_KEY] = { ...(data[GOOSE_EXTENSIONS_KEY] as object), extensions: kept };
        update.run(JSON.stringify(data), row.at);
      }
    });
    db.exec('VACUUM');
  } finally {
    // The last connection's close writes the write-ahead log into the database, and removes it.
    db.close();
  }
  const holding = files.filter((f) => holdsSecret(f, s.secrets));
  if (holding.length) throw new Error(`${holding.join(', ')} still holds a signed-in server's token`);
}

/**
 * Once Goose's process is gone: its sessions database without the run's signed-in servers
 * (`stripGooseSignIns`), else (that failed) without the database: the member's next turn then starts a
 * fresh session, with the whole history. The run's note of its signed-in servers goes once either is done.
 */
export function cleanupGoose(ctx: Pick<OpenRunContext, 'o' | 'home'>): void {
  const s = gooseSignIns(ctx.o);
  if (!s.names.length) return;
  try {
    stripGooseSignIns(ctx.home.state, s);
  } catch (err) {
    console.warn("[goose] could not take the signed-in MCP servers' tokens out of its sessions; removing them:", (err as Error).message);
    removeGooseDb(ctx.home.state);
  }
  if (ctx.o.stateKey) rmSync(join(sealedFolder(ctx.home.root, ctx.o.stateKey), GOOSE_SIGNINS_PENDING), { force: true });
}

/**
 * Keeps the extension list Goose stored for a session it just started, in the key's sealed folder.
 * Called right after `session/new`, before the prompt: nothing of the run has run a command yet, so
 * the list is what Goose made of the run's own extensions, plugins and the tool library's servers,
 * but the servers that signed in themselves (`signIns`): their tokens are for this turn only, and a
 * resumed session gets them again from the load (`mcpServers`), with a fresh token.
 * Best-effort: without it a resumed session gets its platform extensions only.
 */
export function sealGooseExtensions(
  state: string,
  sealed: string,
  sessionId: string,
  signIns: GooseSignIns = { names: [], secrets: [] },
): void {
  const file = gooseSessionsDb(state);
  if (!plainDatabaseFiles(file)) return;
  try {
    const db = openSqliteFile(file);
    try {
      db.exec('PRAGMA busy_timeout = 3000');
      const row = db.prepare('SELECT extension_data FROM sessions WHERE id = ?').get(sessionId) as { extension_data?: unknown } | undefined;
      const stored = storedExtensions(row?.extension_data);
      if (!stored) return;
      const extensions = withoutSignIns(stored, signIns);
      mkdirSync(sealed, { recursive: true, mode: 0o700 });
      writeFileSync(join(sealed, SEALED_EXTENSIONS), JSON.stringify({ sessionId, extensions }), { mode: 0o600 });
    } finally {
      db.close();
    }
  } catch (err) {
    console.warn('[goose] could not keep the extension list of its new session:', (err as Error).message);
  }
}

/** The extension list sealed for this session, if any. */
function sealedExtensions(sealed: string, sessionId: string): GooseExtension[] | undefined {
  try {
    const kept = JSON.parse(readFileSync(join(sealed, SEALED_EXTENSIONS), 'utf8')) as { sessionId?: unknown; extensions?: unknown };
    return kept.sessionId === sessionId && Array.isArray(kept.extensions) ? (kept.extensions as GooseExtension[]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Before a run resumes a session, takes out of its row what the earlier runs' commands could have
 * put there (the database is in the member's state folder, which the sandbox lets them write): its
 * extension list goes back to the one sealed when the session started (`sealGooseExtensions`), or,
 * without one, to its own platform extensions that a run may have; and the columns Harness Relay
 * never sets are cleared (`GOOSE_SESSION_CLEARED`). Goose starts every extension in a loaded
 * session's list, a stdio one's command included, without asking, and ignores a list sent with
 * `session/load`. The tool library's servers are added back by the load (`mcpServers`). A trigger or
 * view a command planted to put the row back is dropped first (`openRunDatabase`), and the row is read
 * back once written. Fails closed: a session whose row cannot be checked is not resumed (`prepareGoose`
 * starts the state over, and the orchestrator then starts a fresh session).
 */
export function restoreGooseSession(
  state: string,
  sealed: string,
  sessionId: string,
  /** Platform extensions this run leaves out (its subagents' `summon`), taken out of the list a session started with. */
  leaveOut: readonly string[] = [],
): void {
  const file = gooseSessionsDb(state);
  if (!existsSync(file)) return; // nothing to resume: the load says so
  try {
    const db = openRunDatabase(file);
    try {
      // `table_xinfo`, not `table_info`: a generated column (one a command defined) is listed too.
      const columns = new Set((db.prepare('PRAGMA table_xinfo("sessions")').all() as { name: string }[]).map((c) => c.name));
      const row = db.prepare('SELECT extension_data FROM sessions WHERE id = ?').get(sessionId) as { extension_data?: unknown } | undefined;
      if (!row) return;
      let data: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(String(row.extension_data ?? '{}'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
      } catch {
        /* unreadable: only the extension list is put back */
      }
      const extensions = (
        sealedExtensions(sealed, sessionId) ??
        (storedExtensions(row.extension_data) ?? []).filter(
          (e) => e.type === 'platform' && typeof e.name === 'string' && GOOSE_SESSION_PLATFORMS.has(e.name),
        )
      ).filter((e) => !(e.type === 'platform' && typeof e.name === 'string' && leaveOut.includes(e.name)));
      data[GOOSE_EXTENSIONS_KEY] = { extensions };
      const written = JSON.stringify(data);
      const cleared = GOOSE_SESSION_CLEARED.filter((c) => columns.has(c));
      db.prepare(`UPDATE sessions SET extension_data = ?${cleared.map((c) => `, "${c}" = NULL`).join('')} WHERE id = ?`).run(
        written,
        sessionId,
      );
      // A column a command redefined (generated, say) can keep its value without an error.
      const after = db
        .prepare(`SELECT extension_data${cleared.map((c) => `, "${c}"`).join('')} FROM sessions WHERE id = ?`)
        .get(sessionId) as Record<string, unknown> | undefined;
      if (!after || after.extension_data !== written || cleared.some((c) => after[c] !== null))
        throw new Error('the row is not as it was written');
    } finally {
      db.close();
    }
  } catch (err) {
    throw new AgentRunError(t().gooseSessionNotChecked((err as Error).message));
  }
}

/** Said with the briefing: how Harness Relay shows Goose's todo notes. */
export const GOOSE_TODO_NOTE =
  'When you keep notes with your todo tool, Harness Relay shows them to the user as a checklist: in those notes, ' +
  'write each step as "- [ ] step", the one you are on as "- [~] step" and finished ones as "- [x] step".';

/** The text Goose's system prompt gets for the run: the briefing, and how the todo notes are shown. */
export function gooseBriefing(o: Pick<RunOptions, 'systemPrompt' | 'permission'>): string {
  const brief = acpBriefing(o, gooseAcp);
  return brief ? `${brief}\n\n${GOOSE_TODO_NOTE}` : GOOSE_TODO_NOTE;
}

/** What a session's config options say now (`currentValue` by id). */
function optionValue(options: AcpSessionState['configOptions'], id: string): unknown {
  return options?.find((c) => c?.id === id)?.currentValue;
}

/** The values an option offers, when it lists them. */
function optionValues(options: AcpSessionState['configOptions'], id: string): string[] | undefined {
  const o = options?.find((c) => c?.id === id) as { options?: { value?: unknown }[] } | undefined;
  return Array.isArray(o?.options) ? o.options.map((x) => String(x?.value)) : undefined;
}

/**
 * Once the session is there: the briefing, then the provider, model, effort and mode, in that order
 * (a loaded session keeps its own; setting the provider resets the model to the provider's default).
 */
export async function gooseAfterSession(
  conn: JsonRpcConnection,
  session: { sessionId: string; state: AcpSessionState; method: AcpSessionMethod },
  ctx: OpenRunContext,
): Promise<void> {
  const { sessionId, state } = session;
  const { o, run } = ctx;
  const cli = 'Goose';
  ctx.state.method = session.method;
  ctx.state.sessionId = sessionId;
  // A new session's extension list, kept where no run can change it, for the runs that resume it.
  if (session.method === 'new' && o.stateKey)
    sealGooseExtensions(ctx.home.state, sealedFolder(ctx.home.root, o.stateKey), sessionId, gooseSignIns(o));
  // Always, so that a loaded session's earlier briefing is replaced (empty text would clear it).
  await conn.request('_goose/unstable/session/system-prompt/set', {
    sessionId,
    mode: 'append',
    key: 'harness-relay',
    text: gooseBriefing(o),
  });

  let options = state.configOptions ?? [];
  const set = async (configId: string, value: string, rejected: (v: string, e: string) => string) => {
    const r = (await conn.request('session/set_config_option', { sessionId, configId, value }).catch((err: Error) => {
      throw new AgentRunError(rejected(value, err.message));
    })) as AcpSessionState | undefined;
    if (Array.isArray(r?.configOptions)) options = r.configOptions;
  };
  const provider = gooseProvider(run);
  if (optionValue(options, 'provider') !== provider)
    await set('provider', provider, (v, e) => t().openRejectedModel(cli, run.id, `${v}: ${e}`));
  if (optionValue(options, 'model') !== run.model) await set('model', run.model, (_v, e) => t().openRejectedModel(cli, run.id, e));
  if (o.effort && optionValue(options, 'thinking_effort') !== o.effort) {
    const offered = optionValues(options, 'thinking_effort');
    // A provider that has no such level (a custom endpoint offers only `off`) runs with its own.
    if (!offered || offered.includes(o.effort)) await set('thinking_effort', o.effort, (v, e) => t().openRejectedEffort(cli, v, e));
  }
  const mode = gooseMode(o.permission);
  const current = state.modes?.currentModeId ?? optionValue(options, 'mode');
  if (current !== mode || optionValue(options, 'mode') !== mode) {
    await conn.request('session/set_mode', { sessionId, modeId: mode }).catch((err: Error) => {
      throw new AgentRunError(t().openRejectedMode(cli, mode, err.message));
    });
  }
}

/**
 * Fields of `session/new` and `session/load`. Leaving out the MCP servers Goose loads by itself
 * (its plugins') takes the session's whole extension list (`_meta.enabledExtensions`, which then
 * replaces `mcpServers` too); a loaded session keeps the list it started with. `replayTail` keeps
 * `session/load` from replaying more than the last turn (its replay is not shown anyway).
 */
export function gooseSessionParams(ctx: OpenRunContext, method: AcpSessionMethod): Record<string, unknown> {
  const mcpServers = gooseMcpServers(ctx);
  if (method !== 'new') return { mcpServers, _meta: { replayTail: 1 } };
  if (!ctx.o.nativeOff?.includes('mcp')) return { mcpServers };
  const servers = mcpServers as Record<string, unknown>[];
  return {
    mcpServers,
    _meta: {
      enabledExtensions: [
        { type: 'platform', name: 'developer' },
        ...goosePlatformExtensions(ctx.o.nativeOff).map((name) => ({ type: 'platform', name })),
        ...servers.map((server) => ({ type: 'mcp', server, env_keys: [], scopes: [] })),
      ],
    },
  };
}

/**
 * The tool library's MCP servers for Goose (HTTP ones too: it takes them). A stdio server runs with
 * Goose's environment, whose `HOME` is the member's state folder: it gets the user's own `HOME` back,
 * as the shell does, and in the relay sandbox, where neither home is writable, the caches `npx`, `uvx`
 * and the like write go in the run's temp folder. What the tool library sets for a server wins.
 */
export function gooseMcpServers(ctx: Pick<OpenRunContext, 'o' | 'sandboxed' | 'tmpDir' | 'state'>): unknown[] {
  const home = typeof ctx.state.realHome === 'string' ? ctx.state.realHome : homedir();
  const caches = join(ctx.tmpDir, 'mcp-cache');
  const extra: Record<string, string> = {
    HOME: home,
    ...(ctx.sandboxed
      ? {
          npm_config_cache: join(caches, 'npm'),
          XDG_CACHE_HOME: join(caches, 'xdg'),
          UV_CACHE_DIR: join(caches, 'uv'),
          PIP_CACHE_DIR: join(caches, 'pip'),
        }
      : {}),
  };
  const servers = (ctx.o.mcpServers ?? []).map((s) => (s.transport === 'stdio' ? { ...s, env: { ...extra, ...s.env } } : s));
  return acpMcpServers(servers, { mcpCapabilities: { http: true } }, 'goose');
}

/**
 * Hands the reason for a refusal to the model: Goose ignores it on the answer, so it goes as a user
 * message into the running turn (`_goose/unstable/session/steer`), right after the declined call.
 */
export async function gooseAfterRefusal(
  conn: JsonRpcConnection,
  refusal: { sessionId: string; reason: string },
  ctx: OpenRunContext,
): Promise<void> {
  const runId = ctx.state.activeRunId;
  if (typeof runId !== 'string' || !runId) {
    console.warn('[goose] no running turn to pass a refusal to');
    return;
  }
  await conn.request('_goose/unstable/session/steer', {
    sessionId: refusal.sessionId,
    expectedRunId: runId,
    prompt: [{ type: 'text', text: `Harness Relay: ${refusal.reason}` }],
  });
}

/**
 * Sends a message the user wrote into the running turn (steering, `RunOptions.onSteer`), the way a
 * refusal's reason goes: `_goose/unstable/session/steer { sessionId, expectedRunId, prompt }`, which Goose
 * answers with `{ runId, messageId }` once it queued the message for the run's next safe point, and
 * refuses when no run is active or another one is ("no active run to steer", "expected active run id …";
 * `SteerSessionRequest` with 3 elements and `SteerSessionResponse` in goose 1.58.1's binary). True only
 * when it answered so; false before the run's id is known.
 */
export async function gooseSteer(
  conn: JsonRpcConnection,
  turn: { sessionId: string; text: string },
  ctx: OpenRunContext,
): Promise<boolean> {
  const runId = ctx.state.activeRunId;
  if (typeof runId !== 'string' || !runId) return false;
  try {
    const r = (await conn.request('_goose/unstable/session/steer', {
      sessionId: turn.sessionId,
      expectedRunId: runId,
      prompt: [{ type: 'text', text: turn.text }],
    })) as { runId?: unknown } | undefined;
    return typeof r?.runId === 'string' && r.runId !== '';
  } catch {
    return false;
  }
}

/** Keeps what the updates say about the run: the running turn's id (for steering). */
export function gooseFilterUpdate(
  params: { sessionId: string; update: Record<string, any> },
  ctx: OpenRunContext,
): Record<string, any> | undefined {
  const u = params.update;
  if (u?.sessionUpdate === 'session_info_update' && u._meta?.goose && 'activeRunId' in u._meta.goose)
    ctx.state.activeRunId = u._meta.goose.activeRunId ?? undefined;
  return u;
}

/**
 * What Goose has counted for a session and the subagents' sessions started from it: tokens (input
 * with the cached ones read and written, as Goose counts it), and the cost when any of its model
 * calls had a price.
 */
export interface GooseTotals {
  input: number;
  output: number;
  total: number;
  cost?: number;
}

/** A session not started yet. */
export const GOOSE_NOTHING_USED: GooseTotals = { input: 0, output: 0, total: 0 };

/** A column in SQL as a real when it holds a number (one a command wrote past 2^53 included), else NULL: text is no number. */
const real = (v: string) => `(CASE WHEN typeof(${v}) IN ('integer', 'real') THEN CAST(${v} AS REAL) END)`;
/** A number in SQL that counts: above 0 and finite (else 0). */
const positive = (v: string) => `(CASE WHEN ${v} > 0 AND ${v} < 1e300 THEN ${v} ELSE 0 END)`;
/** Whether a cost in SQL is one: 0 or more, and finite. */
const priced = (v: string) => `(${v} >= 0 AND ${v} < 1e300)`;

/**
 * Goose's own count of a session's usage (`get_session_usage_totals` in Goose 1.58.1), added up in
 * SQL so that one row comes back: for the session and every session started from it, the larger of
 * its running totals and the sum of its ledger rows. Every number is read as a real (an integer a
 * command wrote past 2^53 would otherwise fail every read), and a database from before Goose had a
 * ledger (it adds one when it starts) is read without it. Only numbers count (text, even of digits,
 * counts as nothing), and a ledger row's count that is not above 0, or cost below 0, adds nothing.
 */
const gooseTotalsSql = (ledger: boolean) => `
  WITH RECURSIVE tree(id) AS (
    SELECT id FROM sessions WHERE id = ?
    UNION
    SELECT s.id FROM sessions s JOIN tree ON s.parent_session_id = tree.id
  ),
  per AS (
    SELECT ${real('s.accumulated_input_tokens')} AS acc_input, ${real('s.accumulated_output_tokens')} AS acc_output,
           ${real('s.accumulated_total_tokens')} AS acc_total, ${real('s.accumulated_cost')} AS acc_cost,
           ${
             ledger
               ? `TOTAL(${positive(real('u.input_tokens'))}) AS ledger_input, TOTAL(${positive(real('u.output_tokens'))}) AS ledger_output,
           TOTAL(${positive(real('u.total_tokens'))}) AS ledger_total, SUM(CASE WHEN ${priced(real('u.cost'))} THEN ${real('u.cost')} END) AS ledger_cost`
               : 'NULL AS ledger_input, NULL AS ledger_output, NULL AS ledger_total, NULL AS ledger_cost'
           }
    FROM sessions s
    ${ledger ? 'LEFT JOIN usage_ledger u ON u.session_id = s.id' : ''}
    WHERE s.id IN (SELECT id FROM tree)
    GROUP BY s.id
  )
  SELECT SUM(MAX(${positive('acc_input')}, ${positive('ledger_input')})) AS input,
         SUM(MAX(${positive('acc_output')}, ${positive('ledger_output')})) AS output,
         SUM(MAX(${positive('acc_total')}, ${positive('ledger_total')})) AS total,
         SUM(CASE WHEN ${priced('acc_cost')} OR ${priced('ledger_cost')} THEN MAX(${positive('acc_cost')}, ${positive('ledger_cost')}) END) AS cost
  FROM per`;

/**
 * A session's totals in Goose's sessions database, counted as Goose counts them for its
 * `usage_update`: the session and every session started from it (`parent_session_id`: its
 * `delegate` subagents), each the larger of its running totals and the sum of its ledger rows (one
 * per model call, compaction's included). Nothing for a session the database does not have. The
 * database is the run's state, which its commands may write, read as `readRunDatabase` reads one;
 * undefined when it cannot be read. Opened read-only: Goose may be running.
 */
export async function gooseSessionTotals(file: string, sessionId: string): Promise<GooseTotals | undefined> {
  const read = await readRunDatabase(
    file,
    ['sessions', 'usage_ledger'],
    [
      { sql: gooseTotalsSql(true), params: [sessionId], needs: ['sessions', 'usage_ledger'] },
      { sql: gooseTotalsSql(false), params: [sessionId], needs: ['sessions'], unless: ['usage_ledger'] },
    ],
  );
  if (!read) return undefined;
  const row = (read.results[0] ?? read.results[1])?.[0] ?? {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  const cost = row.cost;
  return {
    input: num(row.input),
    output: num(row.output),
    total: num(row.total),
    ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { cost } : {}),
  };
}

/**
 * What a resumed session (with its subagents' sessions) had used before this turn, read once the run
 * is prepared and before Goose starts: the turn's usage is what it adds (`gooseUsage`).
 */
export async function gooseTotalsBefore(ctx: OpenRunContext): Promise<void> {
  if (ctx.o.sessionId) ctx.state.totalsBefore = await gooseSessionTotals(gooseSessionsDb(ctx.home.state), ctx.o.sessionId);
}

/**
 * The turn's tokens and cost: what the session's totals (its subagents' included) grew by. Goose's
 * output leaves out the reasoning of some providers (xAI's) that its total counts, so the output is
 * at least the total less the input. No numbers when either side is not known or the totals went
 * down (not the same session's); no cost when no model call of the session had a price, nor on the
 * user's own endpoint (`priced` false), whose model Goose prices by its name as a vendor's.
 */
export function gooseTurnUsage(
  before: GooseTotals | undefined,
  after: GooseTotals | undefined,
  priced = true,
): Pick<RunResult, 'costUsd' | 'inputTokens' | 'outputTokens'> {
  if (!before || !after) return {};
  const input = after.input - before.input;
  const output = after.output - before.output;
  const total = after.total - before.total;
  if (input < 0 || output < 0 || total < 0) return {};
  const cost = after.cost === undefined || !priced ? undefined : after.cost - (before.cost ?? 0);
  if (!input && !output && !total && !cost) return {};
  return {
    inputTokens: input,
    outputTokens: Math.max(output, total - input),
    ...(cost !== undefined && cost >= -1e-9 ? { costUsd: Math.max(0, Math.round(cost * 1e10) / 1e10) } : {}),
  };
}

/**
 * The turn's usage, from Goose's sessions database: its totals when the prompt answered (Goose has
 * stored every call of the turn by then) less those read before Goose started (`prepareGoose`). The
 * prompt's answer and `usage_update` are not used: the answer's tokens are the turn's last model
 * call only, and a total kept from an earlier turn's answer would miss a failed turn's calls.
 */
export async function gooseUsage(
  _result: Record<string, any> | undefined,
  _last: AcpUsageUpdate | undefined,
  ctx: OpenRunContext,
): Promise<Pick<RunResult, 'costUsd' | 'inputTokens' | 'outputTokens'>> {
  const sessionId = typeof ctx.state.sessionId === 'string' ? ctx.state.sessionId : undefined;
  if (!sessionId) return {};
  const before = ctx.state.method === 'new' ? GOOSE_NOTHING_USED : (ctx.state.totalsBefore as GooseTotals | undefined);
  return gooseTurnUsage(before, await gooseSessionTotals(gooseSessionsDb(ctx.home.state), sessionId), ctx.run.kind !== 'endpoint');
}

// --- Tool calls -----------------------------------------------------------------------------

/**
 * A tool's name as Goose knows it: `shell`, `write`, `edit`, `tree`, `analyze`, `read_image`, `load`,
 * `delegate`, `load_skill`, or `<extension>__<tool>`; from the call's `_meta`, else its title (a
 * subagent's call is only asked about: its title is all there is).
 */
export function gooseToolOf(call: AcpToolCall | undefined): string | undefined {
  const named = call?._meta?.goose?.toolCall?.toolName;
  if (typeof named === 'string' && named) return named;
  const title = typeof call?.title === 'string' ? call.title.split(' · ')[0]!.trim() : '';
  if (!title) return undefined;
  const at = title.indexOf(': ');
  return at > 0 ? `${title.slice(0, at).replace(/ /g, '_')}__${title.slice(at + 2).replace(/ /g, '_')}` : title.replace(/ /g, '_');
}

/** A tool row's name: Goose's tool, `<extension>: <tool>` for an extension's. */
export function gooseToolName(u: Record<string, any>): string {
  const tool = gooseToolOf(u as AcpToolCall);
  if (!tool) return String(u.title || 'tool');
  const at = tool.indexOf('__');
  return at > 0 ? `${tool.slice(0, at)}: ${tool.slice(at + 2)}` : tool;
}

/**
 * The options a reading program may have for its command to count as reading (an allowlist: any
 * other option asks). `flags`: one-letter options without a value, which may be grouped (`-la`);
 * `values`: one-letter options that take one (`-n 5`, `-n5`); `long`: `--name` (also `--name=value`)
 * and `--name=` (`--name=value` or `--name value`); `numeric`: `-20` (head, tail); `any`: every option
 * (programs that have none that writes a file or runs another program). Left out on purpose, among
 * others: `sort -o/--output/--compress-program/-T`, `find -exec/-execdir/-ok/-okdir/-delete/-fprint…/-fls`
 * (find's primaries are listed in FIND_PRIMARIES), `rg --pre/--pre-glob/-z/--search-zip/--hostname-bin`,
 * `tree -o/-R/-H`, `file -C`, `diff -l/--paginate`, `tail -f`. git is not here at all: its read commands
 * can run programs a repository's own config names (`core.fsmonitor`, diff drivers, aliases).
 */
interface ReadOptions {
  flags?: string;
  values?: string;
  long?: string[];
  numeric?: boolean;
  any?: boolean;
}

const GREP: ReadOptions = {
  flags: 'abcEFGHhIiLlnoPqRrsUuVvwxyZz',
  values: 'ABCDdefm',
  long: [
    'extended-regexp',
    'fixed-strings',
    'basic-regexp',
    'perl-regexp',
    'ignore-case',
    'no-ignore-case',
    'invert-match',
    'word-regexp',
    'line-regexp',
    'count',
    'files-with-matches',
    'files-without-match',
    'line-number',
    'no-filename',
    'with-filename',
    'only-matching',
    'quiet',
    'silent',
    'recursive',
    'dereference-recursive',
    'include=',
    'exclude=',
    'exclude-dir=',
    'exclude-from=',
    'color',
    'colour',
    'max-count=',
    'after-context=',
    'before-context=',
    'context=',
    'null',
    'null-data',
    'text',
    'binary-files=',
    'regexp=',
    'file=',
    'label=',
    'line-buffered',
    'no-messages',
    'devices=',
    'directories=',
    'byte-offset',
    'initial-tab',
  ],
};
const SUMS: ReadOptions = {
  flags: 'bctwz0',
  values: 'a',
  long: ['check', 'quiet', 'status', 'strict', 'tag', 'binary', 'text', 'warn', 'zero', 'algorithm='],
};

const READ_PROGRAMS: Record<string, ReadOptions> = {
  cat: {
    flags: 'AbeEnstTuv',
    long: ['number', 'number-nonblank', 'show-all', 'show-ends', 'show-tabs', 'show-nonprinting', 'squeeze-blank'],
  },
  head: { flags: 'qvz', values: 'nc', numeric: true, long: ['lines=', 'bytes=', 'quiet', 'silent', 'verbose', 'zero-terminated'] },
  // Not -f / -F: they follow the file for ever.
  tail: { flags: 'qvrz', values: 'nc', numeric: true, long: ['lines=', 'bytes=', 'quiet', 'silent', 'verbose', 'zero-terminated'] },
  ls: {
    flags: '1@aAbBcCdeFfgGhHiklLmnOopqrRsStTuUvwWxX%,',
    values: 'IDw',
    long: [
      'all',
      'almost-all',
      'color',
      'colour',
      'classify',
      'directory',
      'human-readable',
      'si',
      'inode',
      'recursive',
      'reverse',
      'size',
      'sort=',
      'time=',
      'time-style=',
      'group-directories-first',
      'ignore=',
      'hide=',
      'format=',
      'full-time',
      'no-group',
      'numeric-uid-gid',
      'dereference',
      'indicator-style=',
      'width=',
      'literal',
      'quoting-style=',
      'author',
      'file-type',
    ],
  },
  pwd: { flags: 'LP' },
  echo: { flags: 'neE' },
  // No option at all: bash's `printf -v NAME` assigns a variable (PATH, IFS, or an array element whose
  // subscript bash evaluates as code).
  printf: {},
  true: { any: true },
  wc: { flags: 'clmwL', long: ['lines', 'words', 'chars', 'bytes', 'max-line-length', 'files0-from='] },
  // Not -C / --compile (writes a compiled magic file), -z / -Z / --uncompress / --uncompress-noreport (run decompression programs).
  file: {
    flags: 'bcdhiIkLlNnprsv0',
    values: 'fF',
    long: ['brief', 'mime', 'mime-type', 'mime-encoding', 'dereference', 'no-dereference', 'keep-going', 'raw', 'special-files'],
  },
  stat: { flags: 'FLlnqrstx', values: 'fc', long: ['dereference', 'file-system', 'terse', 'format=', 'printf='] },
  du: {
    flags: 'acdhHkLmPsxgA',
    values: 'dBt',
    long: [
      'all',
      'apparent-size',
      'bytes',
      'human-readable',
      'si',
      'summarize',
      'max-depth=',
      'total',
      'dereference',
      'one-file-system',
      'block-size=',
      'exclude=',
    ],
  },
  df: {
    flags: 'ahHiklmPTgn',
    values: 't',
    long: ['all', 'human-readable', 'si', 'inodes', 'local', 'portability', 'print-type', 'total', 'output', 'type=', 'block-size='],
  },
  // Not -o (writes its output to a file), -R (writes a file in each folder with -H), -H.
  tree: {
    flags: 'adfFgilpsuhDCnNqrtvxJ',
    values: 'LIP',
    long: ['noreport', 'dirsfirst', 'gitignore', 'charset=', 'filelimit=', 'du', 'prune', 'sort='],
  },
  // Not -z / --search-zip (runs decompression programs), --pre / --pre-glob (runs a given program), --hostname-bin.
  rg: {
    flags: 'iIlLnNoqsSuUvwxF.0HhcP',
    values: 'ABCegmtTjfrEMd',
    long: [
      'ignore-case',
      'smart-case',
      'case-sensitive',
      'fixed-strings',
      'word-regexp',
      'line-regexp',
      'invert-match',
      'count',
      'count-matches',
      'files',
      'files-with-matches',
      'files-without-match',
      'line-number',
      'no-line-number',
      'column',
      'heading',
      'no-heading',
      'hidden',
      'no-ignore',
      'no-ignore-vcs',
      'no-ignore-parent',
      'follow',
      'glob=',
      'iglob=',
      'type=',
      'type-not=',
      'type-list',
      'max-count=',
      'max-depth=',
      'max-filesize=',
      'context=',
      'after-context=',
      'before-context=',
      'color=',
      'colors=',
      'json',
      'vimgrep',
      'only-matching',
      'replace=',
      'sort=',
      'sortr=',
      'multiline',
      'multiline-dotall',
      'null',
      'null-data',
      'trim',
      'stats',
      'unrestricted',
      'text',
      'binary',
      'pcre2',
      'engine=',
      'threads=',
      'max-columns=',
      'max-columns-preview',
      'passthru',
      'no-messages',
      'quiet',
      'regexp=',
      'file=',
      'encoding=',
      'path-separator=',
      'ignore-file=',
      'no-config',
      'with-filename',
      'no-filename',
      'byte-offset',
      'crlf',
      'one-file-system',
      'no-require-git',
    ],
  },
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  // Not -o / --output, -T (temporary files elsewhere), --compress-program (runs a program).
  sort: {
    flags: 'bdfgihMnRrsuVcCmz',
    values: 'ktS',
    long: [
      'numeric-sort',
      'general-numeric-sort',
      'human-numeric-sort',
      'month-sort',
      'version-sort',
      'random-sort',
      'reverse',
      'unique',
      'ignore-case',
      'ignore-leading-blanks',
      'dictionary-order',
      'ignore-nonprinting',
      'stable',
      'key=',
      'field-separator=',
      'check',
      'merge',
      'zero-terminated',
      'buffer-size=',
      'parallel=',
      'sort=',
    ],
  },
  cut: {
    flags: 'snzw',
    values: 'bcdf',
    long: ['bytes=', 'characters=', 'delimiter=', 'fields=', 'only-delimited', 'complement', 'output-delimiter=', 'zero-terminated'],
  },
  nl: { flags: 'p', values: 'bdfhilnsvw' },
  basename: { flags: 'az', values: 's', long: ['multiple', 'suffix=', 'zero'] },
  dirname: { flags: 'z', long: ['zero'] },
  realpath: {
    flags: 'eLmPqsz',
    long: [
      'canonicalize-existing',
      'canonicalize-missing',
      'logical',
      'physical',
      'quiet',
      'strip',
      'no-symlinks',
      'relative-to=',
      'relative-base=',
      'zero',
    ],
  },
  readlink: {
    flags: 'efmnqsvz',
    long: ['canonicalize', 'canonicalize-existing', 'canonicalize-missing', 'no-newline', 'quiet', 'silent', 'verbose', 'zero'],
  },
  which: { flags: 'as' },
  // Not -l / --paginate (runs pr).
  diff: {
    flags: 'abBcdeEfhHiNnpPqrsStTuwyZ',
    values: 'CUDFIxXSL',
    long: [
      'unified',
      'context',
      'brief',
      'recursive',
      'new-file',
      'unidirectional-new-file',
      'ignore-case',
      'ignore-all-space',
      'ignore-space-change',
      'ignore-blank-lines',
      'ignore-tab-expansion',
      'ignore-trailing-space',
      'text',
      'side-by-side',
      'suppress-common-lines',
      'color',
      'exclude=',
      'exclude-from=',
      'label=',
      'strip-trailing-cr',
      'report-identical-files',
      'minimal',
      'speed-large-files',
      'normal',
      'ifdef=',
      'width=',
      'tabsize=',
      'expand-tabs',
      'initial-tab',
      'show-c-function',
      'show-function-line=',
      'ignore-matching-lines=',
      'starting-file=',
      'no-dereference',
    ],
  },
  cmp: { flags: 'blsv', values: 'in', long: ['print-bytes', 'quiet', 'silent', 'verbose', 'ignore-initial=', 'bytes='] },
  whoami: {},
  uname: {
    flags: 'amnoprsvi',
    long: ['all', 'kernel-name', 'nodename', 'kernel-release', 'kernel-version', 'machine', 'processor', 'operating-system'],
  },
  id: { flags: 'aGgnPpru', long: ['groups', 'group', 'name', 'real', 'user', 'zero'] },
  column: { flags: 'tx', values: 'cs' },
  // jq has no option that writes a file or runs a program.
  jq: { any: true },
  od: { flags: 'bcCdDeFfHhIiLlOosvXx', values: 'AjNtw' },
  hexdump: { flags: 'bcCdovx', values: 'efns' },
  shasum: {
    flags: 'bcstUp0',
    values: 'a',
    long: ['algorithm=', 'binary', 'check', 'text', 'UNIVERSAL', 'portable', 'status', 'quiet', 'warn', 'strict', 'tag'],
  },
  sha256sum: SUMS,
  md5sum: SUMS,
  md5: { flags: 'pqrt', values: 's' },
};

/**
 * find's options and primaries that only read (an allowlist), and those of them that take a value (which
 * may start with `-`: `-mtime -5`). Not `-exec`, `-execdir`, `-ok`, `-okdir` (run programs), `-delete`,
 * `-fprint`, `-fprint0`, `-fprintf`, `-fls` (write files).
 */
const FIND_PRIMARIES = new Set([
  '-E',
  '-H',
  '-L',
  '-P',
  '-X',
  '-d',
  '-s',
  '-x',
  '-depth',
  '-follow',
  '-xdev',
  '-mount',
  '-not',
  '-and',
  '-or',
  '-a',
  '-o',
  '-true',
  '-false',
  '-prune',
  '-print',
  '-print0',
  '-ls',
  '-empty',
  '-nouser',
  '-nogroup',
  '-readable',
  '-writable',
  '-executable',
  '-quit',
]);
const FIND_VALUES = new Set([
  '-f',
  '-name',
  '-iname',
  '-path',
  '-ipath',
  '-wholename',
  '-iwholename',
  '-regex',
  '-iregex',
  '-lname',
  '-ilname',
  '-type',
  '-xtype',
  '-maxdepth',
  '-mindepth',
  '-size',
  '-mtime',
  '-mmin',
  '-atime',
  '-amin',
  '-ctime',
  '-cmin',
  '-Btime',
  '-Bmin',
  '-newer',
  '-anewer',
  '-cnewer',
  '-perm',
  '-user',
  '-group',
  '-uid',
  '-gid',
  '-links',
  '-inum',
  '-samefile',
  '-printf',
  '-regextype',
  '-fstype',
  '-flags',
]);

/** Whether every option of a reading program's arguments is on its allowlist. */
function readOptionsOk(program: string, args: readonly string[]): boolean {
  if (program === 'find') {
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (!a.startsWith('-') || a === '-') continue;
      if (FIND_VALUES.has(a) || /^-newer[aBcmt]{2}$/.test(a)) i++;
      else if (!FIND_PRIMARIES.has(a)) return false;
    }
    return true;
  }
  const spec = READ_PROGRAMS[program];
  if (!spec) return false;
  if (spec.any) return true;
  const long = new Set((spec.long ?? []).map((l) => l.replace(/=$/, '')));
  const longValue = new Set((spec.long ?? []).filter((l) => l.endsWith('=')).map((l) => l.slice(0, -1)));
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') return true; // the rest are operands
    if (!a.startsWith('-') || a === '-') continue;
    if (a.startsWith('--')) {
      const name = a.slice(2).split('=')[0]!;
      if (!long.has(name)) return false;
      if (longValue.has(name) && !a.includes('=')) i++;
      continue;
    }
    if (spec.numeric && /^-\d+$/.test(a)) continue;
    for (let k = 1; k < a.length; k++) {
      const ch = a[k]!;
      if (spec.flags?.includes(ch)) continue;
      if (!spec.values?.includes(ch)) return false;
      if (k === a.length - 1) i++; // its value is the next argument
      break;
    }
  }
  return true;
}

/**
 * The line as the shell sees its words, with quoted and escaped text masked (`_`); undefined when the
 * shell would rewrite a word before the program sees it: any `$` or backquote outside single quotes
 * (expansions, `$'…'` and `$"…"` quoting), and outside quotes a glob (`*`, `?`, `[`, so also `[[`), a
 * brace (`{`), a tilde, a comment (`#`), a parenthesis (subshells, `((…))`, functions), or an unclosed quote.
 */
export function shellMask(line: string): string | undefined {
  let out = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      out += ch === "'" ? ch : '_';
      continue;
    }
    if (ch === '$' || ch === '`') return undefined;
    if (ch === '\\') {
      out += '__';
      i++;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      out += ch === '"' ? ch : '_';
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }
    // Globs, braces, tilde, comments; and `(` / `)`: subshells, `(( … ))` arithmetic (which evaluates a
    // variable's value as code), function definitions.
    if ('*?[{~#()'.includes(ch)) return undefined;
    out += ch;
  }
  return quote ? undefined : out;
}

/**
 * A command line that only reads, as bash will run it: no word the shell rewrites (`shellMask`: no
 * expansion, glob, brace, tilde), no redirection or background job; each command begins with a reading
 * program named on its own (not `./cat`, not behind `xargs`, `env`, `nohup`, `eval`, a shell, a
 * variable set for it or on its own, a reserved word), and each of its options is on that program's
 * allowlist (`readOptionsOk`). Read-only runs these without asking (the relay sandbox keeps the folder
 * unwritable anyway); anything else asks.
 */
export function isReadOnlyCommand(line: string): boolean {
  const masked = shellMask(line);
  if (!masked?.trim() || /[<>]/.test(masked) || /(^|[^&])&([^&]|$)/.test(masked)) return false;
  // Every command, as the shell splits them, starts with a reading program's own name.
  const firsts = masked
    .split(/[;&|\n]/)
    .map((segment) => segment.trim().split(/\s+/)[0] ?? '')
    .filter(Boolean);
  if (!firsts.length || !firsts.every((w) => w === 'find' || Object.hasOwn(READ_PROGRAMS, w))) return false;
  let commands;
  try {
    commands = [...parseCommandLine(line), ...parseShellSyntax(line)]; // every command of both readings
  } catch {
    return false;
  }
  if (!commands.length) return false;
  return commands.every((c) => {
    if (c.privileged.length || c.dynamic || c.exact || c.assignments.length) return false;
    const [program, ...args] = c.args;
    if (!program || !(program === 'find' || Object.hasOwn(READ_PROGRAMS, program))) return false;
    return readOptionsOk(program, args);
  });
}

/** What a Goose tool call is, for the permission's decision and the approval card. */
export function gooseCallInfo(call: AcpToolCall, earlier: AcpToolCall | undefined): Partial<AcpCallInfo> {
  const tool = gooseToolOf(earlier) ?? gooseToolOf(call);
  const input = { ...earlier?.rawInput, ...call.rawInput } as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  const path = text(input.path);
  const base = { ...(tool ? { tool } : {}), ...(path ? { path } : {}) };
  switch (tool) {
    case 'shell': {
      const command = commandLine(input.command);
      if (command && isReadOnlyCommand(command)) return { ...base, kind: 'read', command: undefined };
      return { ...base, kind: 'execute', ...(command ? { command } : {}) };
    }
    case 'write':
    case 'edit':
      return { ...base, kind: 'edit' };
    case 'read_image':
      // It also fetches an http(s) URL.
      return path && /^https?:\/\//i.test(path) ? { tool, kind: 'fetch', url: path, path: undefined } : { ...base, kind: 'read' };
    case 'tree':
    case 'analyze':
    case 'load':
    case 'load_skill':
      return { ...base, kind: 'read' };
    case 'delegate': {
      // A subagent's own tool calls are asked about one by one; but a source (a recipe or agent, the
      // project's own among them) starts the extensions it declares, commands included, and `resume`
      // continues a subagent that such a source may have started.
      const source = text(input.source) ?? text(input.resume);
      return source ? { ...base, kind: 'other', path: source, reason: `delegate to ${source}` } : { ...base, kind: 'think' };
    }
    case 'todo__todo_write':
      // The todo tool only keeps notes.
      return { ...base, kind: 'think' };
    default:
      return { ...base, kind: 'other' };
  }
}

/**
 * What a Goose call does, from its tool (Goose's `kind` is `other` for every call): a shell command
 * runs (also a read-only one, which `gooseCallInfo` lets read), `write` and `edit` change a file,
 * `tree`, `analyze` and `read_image` read (`read_image` of a URL fetches). Undefined for the rest.
 */
export function gooseToolKind(u: Record<string, any>): ToolCallKind | undefined {
  const tool = gooseToolOf(u as AcpToolCall);
  const path = u?.rawInput?.path;
  switch (tool) {
    case 'shell':
      return 'execute';
    case 'write':
    case 'edit':
      return 'edit';
    case 'read_image':
      return typeof path === 'string' && /^https?:\/\//i.test(path) ? 'fetch' : 'read';
    case 'tree':
    case 'analyze':
      return 'read';
    default:
      return undefined;
  }
}

/** The todo tool: shown as the plan, not as a row. */
export function gooseHideTool(u: Record<string, any>): boolean {
  return gooseToolOf(u as AcpToolCall) === 'todo__todo_write';
}

/** The plan in the todo tool's notes: their list items (`- [ ]`, `- [~]`, `- [x]`, bullets, numbers). */
export function goosePlan(u: Record<string, any>): PlanEntry[] | undefined {
  const content = u?.rawInput?.content;
  if (typeof content !== 'string') return undefined;
  const entries: PlanEntry[] = [];
  for (const line of content.split('\n')) {
    // The spaces after the marker and the box taken at once (`(?=(\s+))\1`): given back one by one to `.*`, a line
    // with a line break it does not pass took the square of its length.
    const m = line.match(/^\s*(?:[-*+]|\d+[.)])(?=(\s+))\1(?:\[([ xX~>-])\](?=(\s*))\3)?(.*\S)\s*$/);
    if (!m) continue;
    const mark = m[2];
    entries.push({ text: m[4]!, status: mark === 'x' || mark === 'X' ? 'completed' : mark && mark !== ' ' ? 'in_progress' : 'pending' });
  }
  return entries.length ? entries : undefined;
}

// --- The adapter -------------------------------------------------------------------------------

export const gooseAcp: AcpAgentSpec = {
  provider: 'goose',
  implemented: true,
  args: () => ['acp'],
  home: gooseHome,
  // Rust's reqwest takes the sandbox's HTTP(S)_PROXY as it is.
  proxyEnv: {},
  prepare: async (ctx) => {
    prepareGoose(ctx);
    await gooseTotalsBefore(ctx);
  },
  sandbox: gooseSandbox,
  // The signed-in servers' tokens out of its sessions database.
  cleanup: cleanupGoose,
  // Set again after every session/load, in Goose's order (`gooseAfterSession`).
  model: { via: 'config' },
  effort: { via: 'config' },
  briefing: 'custom',
  sessionParams: gooseSessionParams,
  afterSession: gooseAfterSession,
  describeCall: (call, earlier) => gooseCallInfo(call, earlier),
  hideTool: gooseHideTool,
  planOf: goosePlan,
  toolName: gooseToolName,
  toolKind: gooseToolKind,
  afterRefusal: gooseAfterRefusal,
  steer: gooseSteer,
  filterUpdate: gooseFilterUpdate,
  usage: gooseUsage,
};

/** A clearer message for what Goose answers a failed turn with (its JSON-RPC error). */
export function gooseError(err: unknown, o: Pick<RunOptions, 'model' | 'backends'>): unknown {
  if (!(err instanceof AgentRunError) || err.aborted) return err;
  const message = err.message.replace(/:\s*\{"reason":"turn_failed"\}\s*$/, '');
  const parsed = parseBackendModel(o.model ?? '');
  const label = parsed && o.backends ? backendLabel(o.backends, parsed.backend) : (parsed?.backend ?? 'the backend');
  // xAI answers a wrong key with 400 "Incorrect API key provided"; OpenAI and Anthropic with 401 (Goose: "Authentication required").
  if (
    /^Authentication required\b/.test(message) ||
    /Authentication (failed|error)|Incorrect API key|invalid x-api-key|\(401\)/i.test(message)
  )
    return new AgentRunError(t().gooseAuthFailed(label), false, undefined, 'auth');
  if (/\(404\)/.test(message) && /model/i.test(message))
    return new AgentRunError(t().gooseModelNotFound(label, parsed?.model ?? o.model ?? ''), false, undefined, 'model');
  const unreachable = message.match(/Could not connect to ([^\s—]+)/);
  if (unreachable) return new AgentRunError(t().gooseUnreachable(label, unreachable[1]!), false, undefined, 'connection');
  // Through the relay sandbox's proxy, a backend that does not answer (a wrong port, a server that is
  // down) comes back as the proxy's own error, with no body: "Bad request (400): ." or "Server error
  // (502 Bad Gateway) at <url>: .". A model API's own 400 or 5xx always says something.
  const proxied = message.match(/\((400|502|503|504)\b[^)]*\)(?: at (\S+?))?:\s*\.?\s*(?:$|\n)/);
  if (proxied)
    return new AgentRunError(
      t().gooseUnreachable(label, (proxied[2] && urlHost(proxied[2])) || gooseBackendHost(o) || label),
      false,
      undefined,
      'connection',
    );
  return message === err.message ? err : new AgentRunError(message);
}

/** The host a run's model is on (`host` or `host:port`), from its model id and the backends. */
export function gooseBackendHost(o: Pick<RunOptions, 'model' | 'backends'>): string | undefined {
  const parsed = parseBackendModel(o.model ?? '');
  if (!parsed) return undefined;
  if (isApiBackend(parsed.backend)) return API_BACKEND_HOST[parsed.backend];
  const endpoint = o.backends?.endpoints.find((e) => e.id === parsed.backend);
  return endpoint ? urlHost(endpoint.baseUrl) : undefined;
}

/** Goose's runner: the generic ACP turn, with Goose's failures said plainly. */
export function gooseRunner(deps: Partial<AcpTurnDeps> = {}): AgentRunner {
  return {
    provider: 'goose',
    async run(o) {
      try {
        return await acpTurn(o, gooseAcp, { ...defaultAcpDeps, ...deps });
      } catch (err) {
        throw gooseError(err, o);
      }
    },
  };
}

// --- Asking Goose outside a run ------------------------------------------------------------------

/** One extension request to `goose acp` after `initialize`, without a session or a model; its result. */
export async function gooseAsk(
  bin: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  method: string,
  params: unknown,
  timeoutMs: number,
): Promise<any> {
  let result: any;
  let failure: string | undefined;
  const r = await converse({
    bin,
    args: ['acp'],
    cwd,
    env,
    timeoutMs,
    open: (write) =>
      write({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } },
      }),
    onMessage: (msg, write, finish) => {
      if (msg.id === 1) return write({ jsonrpc: '2.0', id: 2, method, params });
      if (msg.id !== 2) return;
      if (msg.error) failure = String(msg.error.message ?? 'error');
      else result = msg.result;
      finish();
    },
  });
  if (result === undefined)
    throw new Error(failure ?? (r.timedOut ? t().timedOut : r.stderr.trim().split('\n').pop() || t().exitedWithoutTurn('Goose', null)));
  return result;
}

/** Goose's catalog (`_goose/unstable/providers/list`) as `<backend>/<model>` ids, for the API backends. */
export function parseGooseCatalog(result: any): OpenCatalog {
  const models: ModelOption[] = [];
  for (const entry of Array.isArray(result?.entries) ? result.entries : []) {
    const backend = String(entry?.providerId ?? '');
    if (!(API_BACKENDS as readonly string[]).includes(backend)) continue;
    for (const m of Array.isArray(entry.models) ? entry.models : []) {
      if (typeof m?.id !== 'string' || !m.id) continue;
      models.push({ id: `${backend}/${m.id}`, ...(typeof m.name === 'string' && m.name ? { label: m.name } : {}) });
    }
  }
  return { models, efforts: GOOSE_EFFORTS };
}

/** Its model catalog: what Goose knows of each API backend's models (no key needed, no model API asked). */
export async function gooseModels(bin: string, env: NodeJS.ProcessEnv, timeoutMs = 30_000): Promise<OpenCatalog> {
  const root = openAgentHome(env);
  const result = await gooseAsk(bin, env, root, '_goose/unstable/providers/list', { providerIds: [...API_BACKENDS] }, timeoutMs);
  return parseGooseCatalog(result);
}

/** The repository root above `cwd` (a folder holding `.git`), else undefined. */
function gitRoot(cwd: string): string | undefined {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/** The instruction files Goose reads for `cwd`: its home's, then from the repository root down to `cwd`. */
export function gooseHintFiles(cwd: string, root: string): NativeMemoryFile[] {
  const files: string[] = [join(root, 'config', '.goosehints'), join(root, 'config', 'AGENTS.md'), join(root, '.agents', 'AGENTS.md')];
  const top = gitRoot(cwd);
  const dirs: string[] = [];
  for (let dir = cwd; ; dir = dirname(dir)) {
    dirs.unshift(dir);
    if (!top || dir === top || dirname(dir) === dir) break;
  }
  for (const dir of dirs) for (const name of GOOSE_HINT_FILES) files.push(join(dir, name));
  return [...new Set(files)].filter((p) => existsSync(p)).map((path) => ({ path, kind: 'instructions' as const }));
}

/** Reads a JSON file, or undefined. */
function readJson(path: string): any {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** What Goose's plugins bring: each plugin, its MCP servers (`.mcp.json`) and hooks (`hooks/hooks.json`). */
export function goosePluginParts(plugins: readonly GoosePluginDir[]): {
  plugins: NativePlugin[];
  mcpServers: NativeMcpServer[];
  hooks: NativeHook[];
} {
  const out = { plugins: [] as NativePlugin[], mcpServers: [] as NativeMcpServer[], hooks: [] as NativeHook[] };
  for (const p of plugins) {
    const source = `plugin ${p.name}`;
    out.plugins.push({ name: p.name, source: p.scope === 'project' ? 'project' : 'user', id: p.root });
    const mcp = readJson(join(p.root, '.mcp.json'));
    const servers = mcp?.mcpServers && typeof mcp.mcpServers === 'object' ? mcp.mcpServers : {};
    for (const [name, s] of Object.entries<any>(servers)) {
      out.mcpServers.push({ name: `${p.name}:${name}`, transport: s?.url ? 'http' : 'stdio', source });
    }
    const file = join(p.root, 'hooks', 'hooks.json');
    const hooks = readJson(file)?.hooks;
    for (const [event, groups] of Object.entries<any>(hooks && typeof hooks === 'object' ? hooks : {})) {
      for (const g of Array.isArray(groups) ? groups : []) {
        out.hooks.push({ event, ...(typeof g?.matcher === 'string' && g.matcher ? { matcher: g.matcher } : {}), source, file });
      }
    }
  }
  return out;
}

/** Goose's skills for `cwd`, as `_goose/unstable/sources/list` gives them. */
export function parseGooseSkills(result: any): NativeSkill[] {
  return (Array.isArray(result?.sources) ? result.sources : [])
    .filter((s: any) => s?.type === 'skill' && typeof s.name === 'string')
    .map((s: any) => ({
      name: s.name,
      description: typeof s.description === 'string' ? s.description : '',
      source: String(s.path ?? '').startsWith('builtin://') ? 'bundled' : s.global ? 'user' : 'project',
      ...(typeof s.path === 'string' && !s.path.startsWith('builtin://') ? { path: s.path } : {}),
    }));
}

/**
 * What Goose loads by itself for `cwd`, asked without a prompt: its skills (from Goose), its plugins
 * with their MCP servers and hooks, and its instruction files (from the folders it reads them in).
 */
export async function gooseNative(bin: string, env: NodeJS.ProcessEnv, cwd: string, timeoutMs = 20_000): Promise<NativeProbe> {
  // Where this start of Goose finds its config and plugins (`gooseHome`'s state folder).
  const root = env.GOOSE_PATH_ROOT || openAgentHome(env);
  const problems: NativeProbe['problems'] = [];
  let skills: NativeSkill[] = [];
  try {
    skills = parseGooseSkills(
      await gooseAsk(bin, env, cwd, '_goose/unstable/sources/list', { sourceType: 'skill', projectDir: cwd }, timeoutMs),
    );
  } catch (err) {
    problems.push({ kind: 'failed', detail: (err as Error).message });
  }
  const parts = goosePluginParts(goosePluginDirs(cwd, root));
  return {
    provider: 'goose',
    cwd,
    skills,
    mcpServers: parts.mcpServers,
    memory: gooseHintFiles(cwd, root),
    hooks: parts.hooks,
    plugins: parts.plugins,
    memoryFromFiles: true,
    nativeOff: [],
    nativeItems: {},
    asRun: false,
    problems,
    checkedAt: Date.now(),
  };
}

export const gooseAgent: OpenAgentDefinition = {
  provider: 'goose',
  process: gooseAcp,
  runner: gooseRunner(),
  efforts: GOOSE_EFFORTS,
  models: (bin, env) => gooseModels(bin, env),
  native: (bin, env, cwd, timeoutMs) => gooseNative(bin, env, cwd, timeoutMs),
};
