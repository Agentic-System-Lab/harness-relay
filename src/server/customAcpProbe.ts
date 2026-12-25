import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CUSTOM_ACP_PROBE_MODEL,
  customAcpClientRequestAllowed,
  evaluateCustomAcpVerdict,
  isSyntheticProbeModel,
  type CustomAcpProbeFacts,
} from '../shared/customAcp';
import type { CustomAcpAuthMode, CustomAcpCapabilitiesSummary, CustomAcpCheck, CustomAcpProbeReport, ModelOption } from '../shared/types';
import { JsonRpcConnection, RpcError } from './agents/acp';
import type { AcpInitialize, AcpSessionState } from './agents/acpTurn';
import { customAcpQuietlyDeniedHosts, prepareCustomAcpOwnHome } from './agents/customAcp';
import { RUN_TMP_DIR } from './agents/open';
import { MODEL_KEY_VARS } from './agentEnv';
import { API_BACKEND_ENV, INHERITED_BACKEND_VARS } from './backends';
import { findOnPath } from './executable';
import { removeTree } from './fsRemove';
import { t } from './i18n';
import { CommandNotFoundError, runProcess, tail } from './process';
import { protectedReads, RELAY_ROOT } from './protect';
import { applyToolTelemetryEnv, TOOL_TELEMETRY_ENV } from './telemetry';
import {
  makeRunDirs,
  removeRunDirs,
  sandboxAvailable,
  sandboxCommand,
  type RelaySandboxRunDirs,
  type SandboxAvailability,
} from './relaySandbox';

/**
 * Automated ACP compatibility & design/safety probe for user-connected custom harnesses.
 *
 * Runs two offline, zero-token probes without calling `session/prompt`:
 * 1. Direct ACP handshake (`initialize` + `session/new` + clean stdin EOF shutdown), strictly refusing
 *    any incoming host `fs/*` / `terminal/*` client requests with JSON-RPC `-32601`.
 * 2. On macOS/Linux (when Harness Relay's own OS sandbox is available), a second `initialize` + `session/new`
 *    probe wrapped inside Harness Relay's read-only OS sandbox so users immediately know whether the
 *    harness works below Full access.
 */

export interface CustomAcpProbeDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  runTmpDir: string;
  handshakeTimeoutMs: number;
  exitGraceMs: number;
  sandboxAvailable: () => Promise<SandboxAvailability>;
  sandboxCommand: typeof sandboxCommand;
  makeRunDirs: () => RelaySandboxRunDirs;
  findOnPath: typeof findOnPath;
}

const defaultProbeDeps = (): CustomAcpProbeDeps => ({
  platform: process.platform,
  env: process.env,
  runTmpDir: RUN_TMP_DIR,
  handshakeTimeoutMs: 12_000,
  exitGraceMs: 3_000,
  sandboxAvailable,
  sandboxCommand,
  makeRunDirs: () => makeRunDirs(),
  findOnPath,
});

let cachedRelayVersion: string | undefined;
function relayVersion(): string {
  if (cachedRelayVersion === undefined) {
    try {
      cachedRelayVersion = String(
        (JSON.parse(readFileSync(join(RELAY_ROOT, 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0',
      );
    } catch {
      cachedRelayVersion = '0.0.0';
    }
  }
  return cachedRelayVersion;
}

/** Extracts selectable models, efforts, and modes from ACP `session/new` state. */
export function extractAcpSessionCapabilities(
  init: AcpInitialize | undefined,
  session: AcpSessionState | undefined,
  sandboxOk: boolean,
  authMode?: CustomAcpAuthMode,
): CustomAcpCapabilitiesSummary {
  const caps = init?.agentCapabilities ?? {};
  const agentInfo = (init?.agentInfo && typeof init.agentInfo === 'object' ? init.agentInfo : undefined) as
    { name?: unknown; version?: unknown } | undefined;
  const configOptions = Array.isArray(session?.configOptions) ? session.configOptions : [];
  const rawModes = Array.isArray(session?.modes?.availableModes)
    ? session.modes.availableModes
        .filter((m): m is { id: string; name?: string } => Boolean(m && typeof m.id === 'string' && m.id.trim()))
        .map((m) => ({ id: m.id, ...(typeof m.name === 'string' && m.name ? { name: m.name } : {}) }))
    : [];
  const permConfigOpt =
    configOptions.find((c) => c?.category === '_permission') ??
    configOptions.find((c) => c?.id === 'permissionMode' || c?.id === 'permission_mode');
  const permConfigModes =
    rawModes.length === 0 && permConfigOpt && Array.isArray((permConfigOpt as unknown as { options?: unknown }).options)
      ? (permConfigOpt as unknown as { options: { value?: unknown; name?: unknown }[] }).options
          .filter((o) => o && typeof o.value === 'string' && o.value.trim())
          .map((o) => ({ id: String(o.value), ...(typeof o.name === 'string' && o.name ? { name: o.name } : {}) }))
      : [];
  const modes = rawModes.length > 0 ? rawModes : permConfigModes;

  const modelOption = configOptions.find((c) => c?.category === 'model') ?? configOptions.find((c) => c?.id === 'model');
  const effortOption =
    configOptions.find((c) => c?.category === 'thought_level') ??
    configOptions.find((c) => c?.id === 'thought_level' || c?.id === 'reasoning_effort');

  let models: ModelOption[] = [];
  let modelVia: 'set_model' | 'config_option' | 'none' = 'none';
  let defaultModel: string | undefined;

  if (Array.isArray(session?.models?.availableModels) && session.models.availableModels.length > 0) {
    modelVia = 'set_model';
    models = session.models.availableModels
      .filter((m): m is { modelId: string; name?: string } => Boolean(m && typeof m.modelId === 'string' && m.modelId.trim()))
      .map((m) => ({
        id: m.modelId,
        ...(typeof m.name === 'string' && m.name ? { label: m.name } : {}),
      }));
    if (typeof session.models.currentModelId === 'string' && session.models.currentModelId.trim()) {
      defaultModel = session.models.currentModelId.trim();
    }
  } else if (modelOption && typeof modelOption.id === 'string') {
    modelVia = 'config_option';
    const rawOpts = Array.isArray((modelOption as unknown as { options?: unknown }).options)
      ? ((modelOption as unknown as { options: unknown[] }).options as { value?: unknown; name?: unknown }[])
      : [];
    models = rawOpts
      .filter((o) => o && typeof o.value === 'string' && o.value.trim())
      .map((o) => ({
        id: String(o.value),
        ...(typeof o.name === 'string' && o.name ? { label: String(o.name) } : {}),
      }));
    if (typeof modelOption.currentValue === 'string' && modelOption.currentValue.trim()) {
      defaultModel = modelOption.currentValue.trim();
    }
  }

  if (authMode === 'backend') {
    models = models.filter((m) => !isSyntheticProbeModel(m.id, m.label));
    if (defaultModel && isSyntheticProbeModel(defaultModel)) defaultModel = undefined;
  }

  let efforts: string[] = [];
  let defaultEffort: string | undefined;
  if (effortOption && typeof effortOption.id === 'string') {
    const rawOpts = Array.isArray((effortOption as unknown as { options?: unknown }).options)
      ? ((effortOption as unknown as { options: unknown[] }).options as { value?: unknown }[])
      : [];
    efforts = rawOpts.map((o) => (typeof o?.value === 'string' ? o.value.trim() : '')).filter(Boolean);
    if (typeof effortOption.currentValue === 'string' && effortOption.currentValue.trim()) {
      defaultEffort = effortOption.currentValue.trim();
    }
  }

  return {
    ...(typeof init?.protocolVersion === 'number' ? { protocolVersion: init.protocolVersion } : {}),
    ...(typeof agentInfo?.name === 'string' && agentInfo.name.trim() ? { agentName: agentInfo.name.trim() } : {}),
    ...(typeof agentInfo?.version === 'string' && agentInfo.version.trim() ? { agentVersion: agentInfo.version.trim() } : {}),
    sessionResume: Boolean(caps.sessionCapabilities?.resume),
    loadSession: Boolean(caps.loadSession),
    mcpHttp: Boolean(caps.mcpCapabilities?.http),
    imagePrompt: Boolean(caps.promptCapabilities?.image),
    sandboxOk,
    modes,
    models,
    efforts,
    modelVia,
    ...(modelVia === 'config_option' && modelOption?.id ? { modelConfigId: modelOption.id } : {}),
    ...(effortOption?.id ? { effortConfigId: effortOption.id } : {}),
    ...(defaultModel ? { defaultModel } : {}),
    ...(defaultEffort ? { defaultEffort } : {}),
  };
}

interface DirectProbeResult {
  binaryFound: boolean;
  binaryError?: string;
  jsonrpcStdioOk: boolean;
  jsonrpcError?: string;
  stdoutPollution: boolean;
  initializeOk: boolean;
  initializeError?: string;
  initResult?: AcpInitialize;
  sessionNewOk: boolean;
  sessionNewError?: string;
  sessionResult?: AcpSessionState;
  hostCallbacksAttempted: string[];
  noHostFsTerminalCrash: boolean;
  cleanExitOnEof: boolean;
  exitDetail?: string;
  exitCode?: number | null;
  stderrTail?: string;
}

function probeEnvFor(authMode: CustomAcpAuthMode, baseEnv: NodeJS.ProcessEnv, probeHome: string, probeTmp: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  if (authMode === 'backend') {
    for (const name of [
      ...Object.values(API_BACKEND_ENV),
      ...INHERITED_BACKEND_VARS,
      'OPENAI_BASE_URL',
      'OPENAI_MODEL',
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_MODEL',
    ]) {
      delete env[name];
    }
    // Harmless offline placeholders (never real credentials) so CLIs requiring an API key & model env var
    // during `session/new` (such as Qwen Code) can complete the zero-token ACP compatibility handshake.
    env.OPENAI_API_KEY = 'relay-probe-placeholder';
    env.OPENAI_BASE_URL = 'http://127.0.0.1:1/v1';
    env.OPENAI_MODEL = CUSTOM_ACP_PROBE_MODEL;
    env.ANTHROPIC_API_KEY = 'relay-probe-placeholder';
    env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1';
    env.ANTHROPIC_MODEL = CUSTOM_ACP_PROBE_MODEL;
    env.XAI_API_KEY = 'relay-probe-placeholder';
    env.XAI_BASE_URL = 'http://127.0.0.1:1/v1';
    env.HOME = probeHome;
    env.XDG_CONFIG_HOME = join(probeHome, 'config');
    env.XDG_DATA_HOME = join(probeHome, 'data');
    env.XDG_STATE_HOME = join(probeHome, 'state');
    env.XDG_CACHE_HOME = join(probeTmp, 'cache');
    for (const dir of [env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_STATE_HOME, env.XDG_CACHE_HOME]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  } else {
    const drop = new Set<string>(MODEL_KEY_VARS);
    for (const key of Object.keys(env)) {
      if (drop.has(process.platform === 'win32' ? key.toUpperCase() : key)) delete env[key];
    }
  }
  env.TMPDIR = probeTmp;
  env.TMP = probeTmp;
  env.TEMP = probeTmp;
  return applyToolTelemetryEnv(env, TOOL_TELEMETRY_ENV);
}

async function runDirectAcpProbe(
  bin: string,
  args: readonly string[],
  authMode: CustomAcpAuthMode,
  probeCwd: string,
  env: NodeJS.ProcessEnv,
  deps: CustomAcpProbeDeps,
): Promise<DirectProbeResult> {
  // Quick resolution check (still handles absolute/relative paths via spawn if not found on PATH).
  const isPathLike = bin.includes('/') || bin.includes('\\');
  if (!isPathLike && !deps.findOnPath(bin, env, deps.platform)) {
    return {
      binaryFound: false,
      binaryError: `ENOENT: ${bin}`,
      jsonrpcStdioOk: false,
      stdoutPollution: false,
      initializeOk: false,
      sessionNewOk: false,
      hostCallbacksAttempted: [],
      noHostFsTerminalCrash: true,
      cleanExitOnEof: false,
    };
  }

  let child: ChildProcess | undefined;
  const stop = new AbortController();
  let sawValidJsonRpc = false;
  let stdoutPollution = false;
  let firstBadLine = '';
  const hostCallbacksAttempted = new Set<string>();

  const conn = new JsonRpcConnection((line) => child?.stdin?.write(line + '\n'));
  conn.onRequest = async (method) => {
    if (!customAcpClientRequestAllowed(method)) {
      hostCallbacksAttempted.add(method);
      throw new RpcError(-32601, `${method} is not supported`);
    }
    return { outcome: { outcome: 'cancelled' } };
  };

  let exitedRes: { code: number | null; stderr: string; timedOut: boolean } | undefined;
  let spawnErr: Error | undefined;
  const exited = runProcess({
    bin,
    args: [...args],
    cwd: probeCwd,
    env,
    signal: stop.signal,
    timeoutMs: deps.handshakeTimeoutMs + deps.exitGraceMs + 2_000,
    keepStdinOpen: true,
    onSpawn: (c) => (child = c),
    onLine: (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          sawValidJsonRpc = true;
          conn.handleLine(trimmed);
          return;
        }
      } catch {
        // non-JSON output on stdout
      }
      stdoutPollution = true;
      if (!firstBadLine) firstBadLine = trimmed.slice(0, 140);
    },
  }).then(
    (res) => {
      exitedRes = { code: res.code, stderr: res.stderr, timedOut: res.timedOut };
      conn.close(new Error(res.timedOut ? 'timed out' : tail(res.stderr) || `exited with code ${res.code ?? 'null'}`));
      return res;
    },
    (err: Error) => {
      spawnErr = err;
      conn.close(err);
      return undefined;
    },
  );
  exited.catch(() => undefined);

  const withTimeout = <T>(promise: Promise<T>, label: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${deps.handshakeTimeoutMs}ms`)), deps.handshakeTimeoutMs);
        timer.unref();
      }),
    ]).finally(() => clearTimeout(timer!));
  };

  let initResult: AcpInitialize | undefined;
  let initializeOk = false;
  let initializeError: string | undefined;
  let sessionResult: AcpSessionState | undefined;
  let sessionNewOk = false;
  let sessionNewError: string | undefined;

  try {
    const rawInit = await withTimeout(
      conn.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'harness-relay', title: 'Harness Relay', version: relayVersion() },
      }),
      'initialize',
    );
    if (!rawInit || typeof rawInit !== 'object' || Array.isArray(rawInit)) {
      initializeError = 'initialize did not return a JSON object';
    } else {
      initResult = rawInit as AcpInitialize;
      const pv = initResult.protocolVersion;
      if (typeof pv !== 'number' || !Number.isInteger(pv) || pv !== 1) {
        initializeError = `unsupported protocolVersion: ${JSON.stringify(pv)} (expected 1)`;
      } else {
        initializeOk = true;
      }
    }
  } catch (err) {
    initializeError = err instanceof Error ? err.message : String(err);
  }

  if (initializeOk) {
    try {
      const rawSession = await withTimeout(conn.request('session/new', { cwd: probeCwd, mcpServers: [] }), 'session/new');
      if (!rawSession || typeof rawSession !== 'object' || Array.isArray(rawSession)) {
        sessionNewError = 'session/new did not return a JSON object';
      } else {
        sessionResult = rawSession as AcpSessionState;
        if (typeof sessionResult.sessionId !== 'string' || !sessionResult.sessionId.trim()) {
          sessionNewError = 'session/new did not return a non-empty string sessionId';
        } else {
          sessionNewOk = true;
        }
      }
    } catch (err) {
      sessionNewError = err instanceof Error ? err.message : String(err);
    }
  }

  // Test clean shutdown on stdin EOF.
  let forcedStop = false;
  try {
    child?.stdin?.end();
  } catch {
    // ignore
  }
  const killTimer = setTimeout(() => {
    forcedStop = true;
    stop.abort();
  }, deps.exitGraceMs);
  killTimer.unref();
  await exited;
  clearTimeout(killTimer);

  if (spawnErr) {
    const isNotFound = spawnErr instanceof CommandNotFoundError || /\b(ENOENT|EACCES)\b/i.test(spawnErr.message);
    return {
      binaryFound: !isNotFound,
      binaryError: spawnErr.message,
      jsonrpcStdioOk: false,
      jsonrpcError: spawnErr.message,
      stdoutPollution,
      initializeOk: false,
      sessionNewOk: false,
      hostCallbacksAttempted: [...hostCallbacksAttempted],
      noHostFsTerminalCrash: true,
      cleanExitOnEof: false,
      stderrTail: tail(exitedRes?.stderr ?? ''),
    };
  }

  const stderrTail = tail(exitedRes?.stderr ?? '') || undefined;
  const jsonrpcStdioOk = sawValidJsonRpc && !stdoutPollution;
  const jsonrpcError = stdoutPollution
    ? `non-JSON line on stdout: "${firstBadLine}"`
    : !sawValidJsonRpc
      ? initializeError || stderrTail || `exited with code ${exitedRes?.code ?? 'null'}`
      : undefined;

  const callbacks = [...hostCallbacksAttempted];
  // If the harness attempted a host fs/terminal callback AND failed initialize or session/new, treat as host-callback crash.
  const noHostFsTerminalCrash = callbacks.length === 0 || (initializeOk && sessionNewOk);
  const cleanExitOnEof = !forcedStop && exitedRes?.code === 0 && !exitedRes.timedOut;
  const exitDetail = forcedStop ? `timed out after ${deps.exitGraceMs}ms` : `exit code ${exitedRes?.code ?? 'null'}`;

  return {
    binaryFound: true,
    jsonrpcStdioOk,
    ...(jsonrpcError ? { jsonrpcError } : {}),
    stdoutPollution,
    initializeOk,
    ...(initializeError ? { initializeError } : {}),
    ...(initResult ? { initResult } : {}),
    sessionNewOk,
    ...(sessionNewError ? { sessionNewError } : {}),
    ...(sessionResult ? { sessionResult } : {}),
    hostCallbacksAttempted: callbacks,
    noHostFsTerminalCrash,
    cleanExitOnEof,
    exitDetail,
    exitCode: exitedRes?.code ?? null,
    ...(stderrTail ? { stderrTail } : {}),
  };
}

/** Runs an `initialize` + `session/new` probe inside Harness Relay's own read-only OS sandbox (macOS/Linux). */
async function runSandboxProbe(
  bin: string,
  args: readonly string[],
  authMode: CustomAcpAuthMode,
  probeCwd: string,
  probeHome: string,
  agentName: string | undefined,
  deps: CustomAcpProbeDeps,
): Promise<{ ok: boolean; reason?: string }> {
  if (deps.platform === 'win32') {
    return {
      ok: false,
      reason: t().customAcp.noWindowsSandbox(bin),
    };
  }
  const avail = await deps.sandboxAvailable().catch((err: unknown) => ({ ok: false as const, reason: String(err) }));
  if (!avail.ok) {
    return { ok: false, reason: avail.reason };
  }
  let dirs: RelaySandboxRunDirs;
  try {
    dirs = deps.makeRunDirs();
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  const sandboxHome = join(dirs.tmp, 'home');
  mkdirSync(sandboxHome, { recursive: true, mode: 0o700 });
  const env = probeEnvFor(authMode, deps.env, sandboxHome, dirs.tmp);
  const readOnly: string[] = [];
  if (authMode === 'own') {
    const seeded = prepareCustomAcpOwnHome(env.HOME, sandboxHome, dirs.tmp, bin, args, agentName);
    if (seeded) {
      Object.assign(env, seeded.envPatch);
      readOnly.push(...seeded.readOnly);
    }
  }

  let wrapped: Awaited<ReturnType<typeof sandboxCommand>> | undefined;
  try {
    wrapped = await deps.sandboxCommand(bin, [...args], env, {
      permission: 'read-only',
      cwd: probeCwd,
      writable: [sandboxHome, dirs.tmp],
      privateRoots: [probeHome],
      readOnly,
      protectedPaths: protectedReads(),
      allowedHosts: [],
      quietlyDeniedHosts: customAcpQuietlyDeniedHosts(),
      dirs,
    });
  } catch (err) {
    removeRunDirs(dirs);
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }

  let child: ChildProcess | undefined;
  const stop = new AbortController();
  const conn = new JsonRpcConnection((line) => child?.stdin?.write(line + '\n'));
  conn.onRequest = async (method) => {
    if (!customAcpClientRequestAllowed(method)) throw new RpcError(-32601, `${method} is not supported`);
    return { outcome: { outcome: 'cancelled' } };
  };

  let stderr = '';
  const exited = runProcess({
    bin: wrapped.bin,
    args: wrapped.args,
    cwd: probeCwd,
    env: wrapped.env,
    signal: stop.signal,
    timeoutMs: deps.handshakeTimeoutMs * 2 + 2_000,
    keepStdinOpen: true,
    onSpawn: (c) => (child = c),
    onLine: conn.handleLine,
  }).then(
    (res) => {
      stderr = res.stderr;
      const why = res.timedOut ? 'timed out' : wrapped?.failure() || tail(res.stderr) || `exit code ${res.code ?? 'null'}`;
      conn.close(new Error(why));
      return res;
    },
    (err: Error) => {
      conn.close(err);
      return undefined;
    },
  );
  exited.catch(() => undefined);

  const withTimeout = <T>(promise: Promise<T>, label: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`sandbox ${label} timed out after ${deps.handshakeTimeoutMs}ms`)),
          deps.handshakeTimeoutMs,
        );
        timer.unref();
      }),
    ]).finally(() => clearTimeout(timer!));
  };

  try {
    const raw = await withTimeout(
      conn.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'harness-relay', title: 'Harness Relay', version: relayVersion() },
      }),
      'initialize',
    );
    const initOk = Boolean(raw && typeof raw === 'object' && typeof (raw as AcpInitialize).protocolVersion === 'number');
    if (!initOk) return { ok: false, reason: 'invalid initialize response inside sandbox' };
    const sess = (await withTimeout(conn.request('session/new', { cwd: probeCwd, mcpServers: [] }), 'session/new')) as
      AcpSessionState | undefined;
    const sessOk = Boolean(sess && typeof sess === 'object' && typeof sess.sessionId === 'string' && sess.sessionId.trim());
    return sessOk ? { ok: true } : { ok: false, reason: 'session/new did not return sessionId inside sandbox' };
  } catch (err) {
    const reason = wrapped.failure() || (err instanceof Error ? err.message : String(err)) || tail(stderr);
    return { ok: false, reason };
  } finally {
    try {
      child?.stdin?.end();
    } catch {
      // ignore
    }
    const killTimer = setTimeout(() => stop.abort(), 1_500);
    killTimer.unref();
    await exited.catch(() => undefined);
    clearTimeout(killTimer);
    await wrapped.dispose().catch(() => removeRunDirs(dirs));
  }
}

/**
 * Runs all automated ACP compatibility and Harness Relay design/safety checks for a candidate custom
 * ACP harness, returning structured blockers, warnings, reasons, fix suggestions, and discovered capabilities.
 */
export async function probeCustomAcpHarness(
  input: { bin: string; args: readonly string[]; authMode: CustomAcpAuthMode },
  overrides: Partial<CustomAcpProbeDeps> = {},
): Promise<CustomAcpProbeReport> {
  const deps: CustomAcpProbeDeps = { ...defaultProbeDeps(), ...overrides };
  const bin = input.bin.trim();
  const args = [...input.args];
  const authMode = input.authMode;
  const checkedAt = Date.now();
  const c = t().customAcp.checks;

  mkdirSync(deps.runTmpDir, { recursive: true, mode: 0o700 });
  const probeRoot = join(deps.runTmpDir, `acp-probe-${randomBytes(6).toString('hex')}`);
  const probeCwd = join(probeRoot, 'cwd');
  const probeHome = join(probeRoot, 'home');
  const probeTmp = join(probeRoot, 'tmp');
  mkdirSync(probeCwd, { recursive: true, mode: 0o700 });
  mkdirSync(probeHome, { recursive: true, mode: 0o700 });
  mkdirSync(probeTmp, { recursive: true, mode: 0o700 });

  try {
    const env = probeEnvFor(authMode, deps.env, probeHome, probeTmp);
    const direct = await runDirectAcpProbe(bin, args, authMode, probeCwd, env, deps);

    const directBlockersPassed =
      direct.binaryFound && direct.jsonrpcStdioOk && direct.initializeOk && direct.sessionNewOk && direct.noHostFsTerminalCrash;

    const initAgentInfo =
      direct.initResult?.agentInfo && typeof direct.initResult.agentInfo === 'object'
        ? (direct.initResult.agentInfo as { name?: unknown })
        : undefined;
    const discoveredAgentName = typeof initAgentInfo?.name === 'string' ? initAgentInfo.name : undefined;

    // Only run the secondary OS sandbox probe if the harness actually passed basic ACP handshake.
    const sandbox = directBlockersPassed
      ? await runSandboxProbe(bin, args, authMode, probeCwd, probeHome, discoveredAgentName, deps)
      : { ok: false, reason: undefined };

    const capabilities = extractAcpSessionCapabilities(direct.initResult, direct.sessionResult, sandbox.ok, authMode);

    const facts: CustomAcpProbeFacts = {
      binaryFound: direct.binaryFound,
      jsonrpcStdioOk: direct.jsonrpcStdioOk,
      initializeOk: direct.initializeOk,
      sessionNewOk: direct.sessionNewOk,
      noHostFsTerminalCrash: direct.noHostFsTerminalCrash,

      sandboxOk: sandbox.ok,
      hasPermissionModes: capabilities.modes.length > 0,
      usesIsolatedBackends: authMode === 'backend',
      noHostCallbackAttempted: direct.hostCallbacksAttempted.length === 0,
      supportsSessionResume: capabilities.sessionResume || capabilities.loadSession,
      supportsModelSelection: capabilities.modelVia !== 'none' || authMode === 'backend',
      supportsMcpHttp: capabilities.mcpHttp,
      supportsImageInput: capabilities.imagePrompt,
      cleanExitOnEof: direct.cleanExitOnEof,
    };

    const verdict = evaluateCustomAcpVerdict(facts);
    const methodsText = direct.hostCallbacksAttempted.join(', ');

    const checks: CustomAcpCheck[] = [
      // --- Blocking ACP compatibility checks ---
      {
        id: 'binary-found',
        category: 'lifecycle',
        severity: 'blocker',
        status: facts.binaryFound ? 'pass' : 'fail',
        title: c['binary-found'].title,
        ...(!facts.binaryFound
          ? {
              reason: c['binary-found'].failReason(bin, direct.binaryError ?? 'not found'),
              suggestion: c['binary-found'].failSuggestion,
              ...(direct.binaryError ? { detail: direct.binaryError } : {}),
            }
          : {}),
      },
      {
        id: 'jsonrpc-stdio',
        category: 'protocol',
        severity: 'blocker',
        status: !facts.binaryFound ? 'skip' : facts.jsonrpcStdioOk ? 'pass' : 'fail',
        title: c['jsonrpc-stdio'].title,
        ...(facts.binaryFound && !facts.jsonrpcStdioOk
          ? {
              reason: c['jsonrpc-stdio'].failReason(direct.jsonrpcError ?? 'no JSON-RPC response'),
              suggestion: c['jsonrpc-stdio'].failSuggestion,
              ...(direct.jsonrpcError ? { detail: direct.jsonrpcError } : {}),
            }
          : {}),
      },
      {
        id: 'acp-initialize',
        category: 'protocol',
        severity: 'blocker',
        status: !facts.binaryFound ? 'skip' : facts.initializeOk ? 'pass' : 'fail',
        title: c['acp-initialize'].title,
        ...(facts.binaryFound && !facts.initializeOk
          ? {
              reason: c['acp-initialize'].failReason(direct.initializeError ?? 'failed'),
              suggestion: c['acp-initialize'].failSuggestion,
              ...(direct.initializeError ? { detail: direct.initializeError } : {}),
            }
          : {}),
      },
      {
        id: 'acp-session-new',
        category: 'session',
        severity: 'blocker',
        status: !facts.initializeOk ? 'skip' : facts.sessionNewOk ? 'pass' : 'fail',
        title: c['acp-session-new'].title,
        ...(facts.initializeOk && !facts.sessionNewOk
          ? {
              reason: c['acp-session-new'].failReason(direct.sessionNewError ?? 'failed'),
              suggestion: c['acp-session-new'].failSuggestion,
              ...(direct.sessionNewError ? { detail: direct.sessionNewError } : {}),
            }
          : {}),
      },
      {
        id: 'acp-no-host-fs-terminal',
        category: 'safety',
        severity: 'blocker',
        status: !facts.binaryFound ? 'skip' : facts.noHostFsTerminalCrash ? 'pass' : 'fail',
        title: c['acp-no-host-fs-terminal'].title,
        ...(facts.binaryFound && !facts.noHostFsTerminalCrash
          ? {
              reason: c['acp-no-host-fs-terminal'].failReason(methodsText),
              suggestion: c['acp-no-host-fs-terminal'].failSuggestion,
              detail: methodsText,
            }
          : {}),
      },

      // --- Design & safety warnings (evaluated when ACP handshake succeeds) ---
      {
        id: 'safety-sandbox',
        category: 'safety',
        severity: 'warning',
        status: !directBlockersPassed ? 'skip' : facts.sandboxOk ? 'pass' : 'warn',
        title: c['safety-sandbox'].title,
        ...(directBlockersPassed && !facts.sandboxOk
          ? {
              reason: c['safety-sandbox'].warnReason(sandbox.reason ?? 'sandbox check failed'),
              suggestion: c['safety-sandbox'].warnSuggestion,
              ...(sandbox.reason ? { detail: sandbox.reason } : {}),
            }
          : {}),
      },
      {
        id: 'safety-permission-modes',
        category: 'safety',
        severity: 'warning',
        status: !directBlockersPassed ? 'skip' : facts.hasPermissionModes ? 'pass' : 'warn',
        title: c['safety-permission-modes'].title,
        ...(directBlockersPassed && !facts.hasPermissionModes
          ? {
              reason: c['safety-permission-modes'].warnReason,
              suggestion: c['safety-permission-modes'].warnSuggestion,
            }
          : {}),
      },
      {
        id: 'safety-own-credentials',
        category: 'safety',
        severity: 'warning',
        status: !directBlockersPassed ? 'skip' : facts.usesIsolatedBackends ? 'pass' : 'warn',
        title: c['safety-own-credentials'].title,
        ...(directBlockersPassed && !facts.usesIsolatedBackends
          ? {
              reason: c['safety-own-credentials'].warnReason,
              suggestion: c['safety-own-credentials'].warnSuggestion,
            }
          : {}),
      },
      {
        id: 'safety-host-callback-attempted',
        category: 'safety',
        severity: 'warning',
        status: !directBlockersPassed ? 'skip' : facts.noHostCallbackAttempted ? 'pass' : 'warn',
        title: c['safety-host-callback-attempted'].title,
        ...(directBlockersPassed && !facts.noHostCallbackAttempted
          ? {
              reason: c['safety-host-callback-attempted'].warnReason(methodsText),
              suggestion: c['safety-host-callback-attempted'].warnSuggestion,
              detail: methodsText,
            }
          : {}),
      },
      {
        id: 'design-no-session-resume',
        category: 'design',
        severity: 'warning',
        status: !directBlockersPassed ? 'skip' : facts.supportsSessionResume ? 'pass' : 'warn',
        title: c['design-no-session-resume'].title,
        ...(directBlockersPassed && !facts.supportsSessionResume
          ? {
              reason: c['design-no-session-resume'].warnReason,
              suggestion: c['design-no-session-resume'].warnSuggestion,
            }
          : {}),
      },
      {
        id: 'design-no-model-selection',
        category: 'design',
        severity: 'warning',
        status: !directBlockersPassed ? 'skip' : facts.supportsModelSelection ? 'pass' : 'warn',
        title: c['design-no-model-selection'].title,
        ...(directBlockersPassed && !facts.supportsModelSelection
          ? {
              reason: c['design-no-model-selection'].warnReason,
              suggestion: c['design-no-model-selection'].warnSuggestion,
            }
          : {}),
      },
      {
        id: 'design-no-mcp-http',
        category: 'design',
        severity: 'warning',
        status: !directBlockersPassed ? 'skip' : facts.supportsMcpHttp ? 'pass' : 'warn',
        title: c['design-no-mcp-http'].title,
        ...(directBlockersPassed && !facts.supportsMcpHttp
          ? {
              reason: c['design-no-mcp-http'].warnReason,
              suggestion: c['design-no-mcp-http'].warnSuggestion,
            }
          : {}),
      },
      {
        id: 'design-no-image-input',
        category: 'design',
        severity: 'warning',
        status: !directBlockersPassed ? 'skip' : facts.supportsImageInput ? 'pass' : 'warn',
        title: c['design-no-image-input'].title,
        ...(directBlockersPassed && !facts.supportsImageInput
          ? {
              reason: c['design-no-image-input'].warnReason,
              suggestion: c['design-no-image-input'].warnSuggestion,
            }
          : {}),
      },
      {
        id: 'design-unclean-exit',
        category: 'lifecycle',
        severity: 'warning',
        status: !directBlockersPassed ? 'skip' : facts.cleanExitOnEof ? 'pass' : 'warn',
        title: c['design-unclean-exit'].title,
        ...(directBlockersPassed && !facts.cleanExitOnEof
          ? {
              reason: c['design-unclean-exit'].warnReason(direct.exitDetail ?? 'did not exit cleanly'),
              suggestion: c['design-unclean-exit'].warnSuggestion,
              ...(direct.exitDetail ? { detail: direct.exitDetail } : {}),
            }
          : {}),
      },
    ];

    return {
      verdict,
      checkedAt,
      checks,
      capabilities,
      diagnostics: {
        platform: deps.platform,
        ...(direct.exitCode !== undefined ? { exitCode: direct.exitCode } : {}),
        ...(direct.stdoutPollution ? { stdoutPollution: true } : {}),
        ...(direct.stderrTail ? { stderrTail: direct.stderrTail } : {}),
      },
    };
  } finally {
    removeTree(probeRoot);
  }
}
