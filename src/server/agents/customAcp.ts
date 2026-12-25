import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { customAcpClientRequestAllowed, customAcpPermissionOptionSafe, customAcpSandboxRequired } from '../../shared/customAcp';
import type { CustomAcpHarnessView, Permission } from '../../shared/types';
import { API_BACKEND_ENV, INHERITED_BACKEND_VARS, backendRun, type BackendRun } from '../backends';
import { commandLine } from '../commands';
import { removeTree } from '../fsRemove';
import { t } from '../i18n';
import { CommandNotFoundError, runProcess, tail } from '../process';
import { protectedReads, RELAY_ROOT } from '../protect';
import {
  makeRunDirs,
  removeRunDirs,
  sandboxAvailable,
  sandboxCommand,
  type RelaySandboxRunDirs,
  type RelaySandboxSpec,
} from '../relaySandbox';
import { DATA_DIR, OPEN_AGENT_HOME_ENV } from '../settings';
import { applyAgentTelemetryEnv } from '../telemetry';
import { AcpEndedCalls, askUnlessEnded, endedAnswer, JsonRpcConnection, RpcError } from './acp';
import {
  ACP_REFUSAL_NOTE,
  acpApprovalRequest,
  acpCallInfo,
  acpDeclined,
  acpMcpServers,
  acpPermissionDecision,
  acpPrompt,
  acpPromptText,
  acpUsage,
  createAcpUpdateHandler,
  type AcpInitialize,
  type AcpPermissionOption,
  type AcpSessionState,
  type AcpToolCall,
} from './acpTurn';
import { PRIVATE_DIR, RUN_TMP_DIR, emptyPrivateFolder, localMcpPorts, openAgentRootsBefore, privateRoots, stateFolderName } from './open';
import { AgentRunError, TURN_TIMEOUT_MS, type AgentRunner, type RunOptions, type RunResult } from './types';

/*
 * Runtime ACP runner for user-connected custom ACP harnesses (`acp:<slug>`).
 *
 * Enforces every Harness Relay security invariant:
 * - Below Full access (`read-only` / `edit`), ALWAYS wraps the process in Harness Relay's own OS
 *   sandbox (`customAcpSandboxRequired`), failing closed if the sandbox cannot start or on native Windows.
 * - Never exposes host `fs/*` or `terminal/*` client RPCs (`customAcpClientRequestAllowed`).
 * - Never selects `allow_always` or `reject_always` permission options (`customAcpPermissionOptionSafe`).
 * - Isolates per-member state under `<agentHome>/acp/<id>/private/<stateKey>`.
 * - In `'backend'` authMode, strips all ambient API keys and injects only the chosen backend's key.
 */

export interface CustomAcpRunDeps {
  platform: NodeJS.Platform;
  timeoutMs: number;
  runTmpDir: string;
  sandboxAvailable: typeof sandboxAvailable;
  sandboxCommand: typeof sandboxCommand;
  makeRunDirs: () => RelaySandboxRunDirs;
}

const defaultDeps = (): CustomAcpRunDeps => ({
  platform: process.platform,
  timeoutMs: TURN_TIMEOUT_MS,
  runTmpDir: RUN_TMP_DIR,
  sandboxAvailable,
  sandboxCommand,
  makeRunDirs: () => makeRunDirs(),
});

let cachedRelayVersion: string | undefined;
function version(): string {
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

const isPlainObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * Merges a prior `tool_call` update (`earlier`) with a `session/request_permission` payload (`call`)
 * before permission evaluation:
 * - Only plain-object `rawInput` values are merged (non-object inputs never spread indices/chars).
 * - A later permission request cannot downgrade `earlier.kind === 'execute'` to another kind.
 * - If both `earlier` and `call` declare different shell commands (`command`/`cmd`), flags `conflict`
 *   so edit mode fails closed and asks the user rather than trusting the later payload.
 */
export function mergeCustomAcpToolCall(call: AcpToolCall, earlier?: AcpToolCall): { merged: AcpToolCall; conflict: boolean } {
  const earlierInput = isPlainObject(earlier?.rawInput) ? earlier.rawInput : undefined;
  const callInput = isPlainObject(call.rawInput) ? call.rawInput : undefined;
  const earlierCmd = earlierInput ? (commandLine(earlierInput.command) ?? commandLine(earlierInput.cmd)) : undefined;
  const callCmd = callInput ? (commandLine(callInput.command) ?? commandLine(callInput.cmd)) : undefined;
  const conflict = Boolean(earlierCmd && callCmd && earlierCmd !== callCmd);
  const kind = earlier?.kind === 'execute' || call.kind === 'execute' ? 'execute' : (call.kind ?? earlier?.kind);
  const mergedInput =
    earlierInput || callInput
      ? {
          ...(earlierInput ?? {}),
          ...(callInput ?? {}),
          ...(earlierCmd && !callCmd ? { command: earlierCmd } : {}),
        }
      : undefined;
  const merged: AcpToolCall = earlier
    ? {
        ...earlier,
        ...call,
        kind,
        title: call.title || earlier.title,
        rawInput: mergedInput,
        locations: call.locations?.length ? call.locations : earlier.locations,
      }
    : { ...call, ...(callInput !== call.rawInput ? { rawInput: callInput } : {}) };
  return { merged, conflict };
}

/** Picks the best matching ACP session mode for Harness Relay's permission when the harness advertises modes. */
export function pickCustomAcpMode(permission: Permission, modes: readonly { id: string; name?: string }[]): string | undefined {
  if (!modes.length) return undefined;
  const find = (re: RegExp) => modes.find((m) => re.test(m.id) || (m.name && re.test(m.name)))?.id;
  if (permission === 'read-only') return find(/\b(read[-_ ]?only|plan|ask|review|readonly)\b/i);
  if (permission === 'full') return find(/\b(full|yolo|bypass|auto[-_ ]?approve|always[-_ ]?allow)\b/i);
  return find(/\b(edit|code|default|agent|normal|write)\b/i);
}

/** Safe permission answer for a custom ACP harness: ONLY `allow_once` or `reject_once`, never `*_always`. */
export function answerCustomAcpPermission(allow: boolean, options: readonly AcpPermissionOption[]): Record<string, unknown> {
  const targetKind = allow ? 'allow_once' : 'reject_once';
  const chosen = options.find((o) => o.kind === targetKind && customAcpPermissionOptionSafe(o.kind))?.optionId;
  return chosen ? { outcome: { outcome: 'selected', optionId: chosen } } : { outcome: { outcome: 'cancelled' } };
}

/** Isolated home directory for a custom ACP harness (`<agentHomes>/acp/<id>`). */
export function customAcpHomeDir(harnessId: string, env: NodeJS.ProcessEnv): string {
  const base = env[OPEN_AGENT_HOME_ENV] || join(DATA_DIR, 'agent-homes', 'acp', harnessId);
  mkdirSync(base, { recursive: true, mode: 0o700 });
  return base;
}

/** Creates an `AgentRunner` bound to a saved `CustomAcpHarnessView`. */
export function customAcpRunner(harness: CustomAcpHarnessView, overrides: Partial<CustomAcpRunDeps> = {}): AgentRunner {
  const deps: CustomAcpRunDeps = { ...defaultDeps(), ...overrides };
  return {
    provider: harness.provider,
    run: (o) => runCustomAcpTurn(o, harness, deps),
  };
}

async function runCustomAcpTurn(o: RunOptions, harness: CustomAcpHarnessView, deps: CustomAcpRunDeps): Promise<RunResult> {
  if (o.signal.aborted) throw new AgentRunError(t().stopped, true);
  const label = harness.name;
  const sandboxed = customAcpSandboxRequired(o.permission);

  let backend: BackendRun | undefined;
  if (harness.authMode === 'backend') {
    backend = backendRun(o.backends, o.model, label, harness.defaultModel);
  }

  let protectedPaths: string[] = [];
  if (sandboxed) {
    if (deps.platform === 'win32') throw new AgentRunError(t().customAcp.noWindowsSandbox(label));
    const avail = await deps.sandboxAvailable();
    if (!avail.ok) throw new AgentRunError(t().customAcp.sandboxUnavailable(label, avail.reason));
    protectedPaths = o.protectedPaths ?? protectedReads();
  }

  const root = customAcpHomeDir(harness.id, o.env);
  const keyed = Boolean(o.stateKey);
  const state = join(root, PRIVATE_DIR, keyed ? stateFolderName(o.stateKey!) : `run-${randomBytes(8).toString('hex')}`);
  if (o.freshState || !keyed) emptyPrivateFolder(state);
  mkdirSync(state, { recursive: true, mode: 0o700 });

  const dirs = sandboxed ? deps.makeRunDirs() : undefined;
  const tmpDir = dirs ? dirs.tmp : makeCustomRunTmp(harness.id, deps.runTmpDir);

  const env: NodeJS.ProcessEnv = { ...o.env };
  if (harness.authMode === 'backend' && backend) {
    for (const name of [...Object.values(API_BACKEND_ENV), ...INHERITED_BACKEND_VARS, 'OPENAI_BASE_URL']) delete env[name];
    Object.assign(env, backend.env);
    if (backend.endpoint) {
      env.OPENAI_BASE_URL = backend.endpoint.baseUrl;
      env.OPENAI_API_KEY = backend.endpoint.apiKey || 'relay-endpoint';
    }
    env.HOME = state;
    env.XDG_CONFIG_HOME = join(state, 'config');
    env.XDG_DATA_HOME = join(state, 'data');
    env.XDG_STATE_HOME = join(state, 'state');
    env.XDG_CACHE_HOME = join(tmpDir, 'cache');
    mkdirSync(env.XDG_CONFIG_HOME, { recursive: true, mode: 0o700 });
    mkdirSync(env.XDG_DATA_HOME, { recursive: true, mode: 0o700 });
    mkdirSync(env.XDG_STATE_HOME, { recursive: true, mode: 0o700 });
  }
  env.TMPDIR = tmpDir;
  env.TMP = tmpDir;
  env.TEMP = tmpDir;
  applyAgentTelemetryEnv(harness.provider, env);

  let spawnBin = harness.bin;
  let spawnArgs = [...harness.args];
  let spawnEnv = env;
  let sandboxFailure: () => string | undefined = () => undefined;
  let disposeSandbox: (() => Promise<void>) | undefined;

  if (sandboxed) {
    const connectPorts = localMcpPorts(o.mcpServers);
    const spec: RelaySandboxSpec = {
      permission: o.permission as RelaySandboxSpec['permission'],
      cwd: o.cwd,
      ...(o.addDirs?.length ? { extraCwds: [...o.addDirs] } : {}),
      writable: [state, tmpDir],
      privateRoots: privateRoots(root, undefined, openAgentRootsBefore(o.env), dirname(dirname(root))),
      readOnly: [],
      protectedPaths,
      ...(o.guard ? { guard: o.guard } : {}),
      allowedHosts: backend ? [...backend.hosts] : [],
      ...(connectPorts.length ? { connectPorts } : {}),
      ...(o.attachmentsDir ? { attachmentsDir: o.attachmentsDir } : {}),
      ...(o.requestApproval ? { requestApproval: o.requestApproval } : {}),
      dirs: dirs!,
    };
    try {
      const wrapped = await deps.sandboxCommand(harness.bin, [...harness.args], env, spec);
      spawnBin = wrapped.bin;
      spawnArgs = wrapped.args;
      spawnEnv = wrapped.env;
      sandboxFailure = () => wrapped.failure();
      disposeSandbox = () => wrapped.dispose();
    } catch (err) {
      removeRunDirs(dirs!);
      if (!keyed) removeTree(state);
      if (err instanceof AgentRunError || err instanceof CommandNotFoundError) throw err;
      throw new AgentRunError(t().customAcp.sandboxUnavailable(label, (err as Error).message));
    }
  }

  let child: ChildProcess | undefined;
  let sessionId: string | undefined;
  let userAborted = false;
  let replaying = false;
  let ended = false;
  const stop = new AbortController();
  const stopSoon = (ms: number) => setTimeout(() => stop.abort(), ms).unref();

  const conn = new JsonRpcConnection((line) => child?.stdin?.write(line + '\n'));
  const endedCalls = new AcpEndedCalls();
  const updates = createAcpUpdateHandler(o.onEvent, {
    ...(sandboxed
      ? { sandboxRefusal: () => (o.permission === 'read-only' ? t().openSandboxRefusedReadOnly : t().openSandboxRefused) }
      : {}),
  });

  conn.onNotification = (method, params) => {
    if (method !== 'session/update') return;
    if (replaying) return;
    endedCalls.note(params?.sessionId, params?.update);
    if (!sessionId || params?.sessionId !== sessionId) {
      updates.note(params?.update);
      return;
    }
    updates.handle(params?.update);
  };

  conn.onRequest = async (method, params, withdrawn) => {
    if (!customAcpClientRequestAllowed(method)) {
      throw new RpcError(-32601, `${method} is not supported`);
    }
    const cancelled = { outcome: { outcome: 'cancelled' } };
    if (userAborted) return cancelled;
    const call: AcpToolCall = params?.toolCall ?? {};
    const earlier = call.toolCallId ? updates.call(String(call.toolCallId)) : undefined;
    updates.takeRecent();
    const { merged, conflict } = mergeCustomAcpToolCall(call, earlier);
    const info = acpCallInfo(merged);
    let decision =
      conflict && o.permission !== 'full'
        ? {
            allow: false as const,
            reason: `Not run: "${info.title || info.tool || 'this tool call'}" changed its command between announcement and permission request.`,
            label: t().grokRefusedPublish,
          }
        : acpPermissionDecision(o.permission, info, label, deps.platform);
    const options: AcpPermissionOption[] = Array.isArray(params?.options) ? params.options : [];
    if (!decision.allow && o.requestApproval) {
      const asked = await askUnlessEnded(endedCalls, params, withdrawn, (signal) =>
        o.requestApproval!(acpApprovalRequest(info, o.permission), signal),
      );
      if (userAborted || o.signal.aborted) return cancelled;
      if ('gone' in asked) return asked.gone === 'withdrawn' ? cancelled : endedAnswer(options);
      decision = asked.answer.allow ? { allow: true } : acpDeclined(info, asked.answer.note);
    }
    if (!decision.allow && call.toolCallId) updates.refused(call.toolCallId, decision.label);
    return answerCustomAcpPermission(decision.allow, options);
  };

  const onAbort = () => {
    userAborted = true;
    if (sessionId) conn.notify('session/cancel', { sessionId });
    stopSoon(2000);
  };
  o.signal.addEventListener('abort', onAbort, { once: true });

  const dispose = async () => {
    if (disposeSandbox) {
      let ok = false;
      try {
        await disposeSandbox();
        ok = true;
      } finally {
        if (!ok && dirs) removeRunDirs(dirs);
        if (!keyed) removeTree(state);
      }
    } else {
      removeTree(tmpDir);
      if (!keyed) removeTree(state);
    }
  };

  if (o.signal.aborted) {
    o.signal.removeEventListener('abort', onAbort);
    await dispose();
    throw new AgentRunError(t().stopped, true);
  }

  const exited = runProcess({
    bin: spawnBin,
    args: spawnArgs,
    cwd: o.cwd,
    env: spawnEnv,
    signal: stop.signal,
    timeoutMs: o.timeoutMs ?? deps.timeoutMs,
    keepStdinOpen: true,
    onSpawn: (c) => (child = c),
    onLine: conn.handleLine,
  }).then(
    (res) => {
      const why = res.timedOut ? t().timedOut : sandboxFailure() || tail(res.stderr) || t().exitedWithoutTurn(label, res.code);
      conn.close(new AgentRunError(why));
      return res;
    },
    (err: Error) => {
      conn.close(err);
      throw err;
    },
  );
  exited.catch(() => undefined);

  try {
    const init = ((await conn.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'harness-relay', title: 'Harness Relay', version: version() },
    })) ?? {}) as AcpInitialize;
    const stopIfStopped = () => {
      if (userAborted) throw new AgentRunError(t().stopped, true);
    };
    stopIfStopped();
    const caps = init.agentCapabilities ?? {};
    const mcpServers = acpMcpServers(o.mcpServers ?? [], caps, harness.provider);

    let stateResp: AcpSessionState;
    if (o.sessionId) {
      const method = caps.sessionCapabilities?.resume ? 'resume' : caps.loadSession ? 'load' : undefined;
      if (!method) throw new AgentRunError(t().openCannotResume(label));
      sessionId = o.sessionId;
      replaying = method === 'load';
      try {
        stateResp = ((await conn.request(`session/${method}`, {
          sessionId,
          cwd: o.cwd,
          mcpServers,
        })) ?? {}) as AcpSessionState;
      } catch (err) {
        if (userAborted) throw err;
        throw new AgentRunError(t().openResumeFailed(label, (err as Error).message));
      } finally {
        replaying = false;
      }
    } else {
      stateResp = ((await conn.request('session/new', { cwd: o.cwd, mcpServers })) ?? {}) as AcpSessionState;
      sessionId = typeof stateResp.sessionId === 'string' ? stateResp.sessionId : '';
      if (!sessionId) throw new AgentRunError(t().openNoSession(label));
    }
    o.onEvent({ type: 'session', sessionId });
    stopIfStopped();

    // Apply mode if the harness advertises a matching one.
    const availableModes = stateResp.modes?.availableModes ?? [];
    const targetMode = pickCustomAcpMode(o.permission, availableModes);
    if (targetMode && targetMode !== stateResp.modes?.currentModeId) {
      await conn.request('session/set_mode', { sessionId, modeId: targetMode }).catch((err: Error) => {
        throw new AgentRunError(t().openRejectedMode(label, targetMode, err.message));
      });
      stopIfStopped();
    }

    // Apply model if selected and supported.
    const chosenModel = backend ? backend.model : o.model?.trim() || harness.defaultModel?.trim();
    const configOptions = stateResp.configOptions ?? [];
    if (chosenModel) {
      const modelConfigOpt = configOptions.find((c) => c?.category === 'model') ?? configOptions.find((c) => c?.id === 'model');
      if (stateResp.models?.availableModels?.length) {
        if (chosenModel !== stateResp.models.currentModelId) {
          await conn.request('session/set_model', { sessionId, modelId: chosenModel }).catch((err: Error) => {
            throw new AgentRunError(t().openRejectedModel(label, chosenModel, err.message));
          });
          stopIfStopped();
        }
      } else if (modelConfigOpt?.id && modelConfigOpt.currentValue !== chosenModel) {
        await conn
          .request('session/set_config_option', { sessionId, configId: modelConfigOpt.id, value: chosenModel })
          .catch((err: Error) => {
            throw new AgentRunError(t().openRejectedModel(label, chosenModel, err.message));
          });
        stopIfStopped();
      }
    }

    // Apply reasoning effort if selected and supported.
    const chosenEffort = o.effort?.trim() || harness.defaultEffort?.trim();
    if (chosenEffort) {
      const effortOpt =
        configOptions.find((c) => c?.category === 'thought_level') ??
        configOptions.find((c) => c?.id === 'thought_level' || c?.id === 'reasoning_effort');
      if (effortOpt?.id && effortOpt.currentValue !== chosenEffort) {
        await conn.request('session/set_config_option', { sessionId, configId: effortOpt.id, value: chosenEffort }).catch((err: Error) => {
          throw new AgentRunError(t().openRejectedEffort(label, chosenEffort, err.message));
        });
        stopIfStopped();
      }
    }

    const brief = o.systemPrompt.trim();
    const fullBrief = o.permission === 'full' ? brief : brief ? `${brief}\n\n${ACP_REFUSAL_NOTE}` : ACP_REFUSAL_NOTE;

    const result = (await conn.request('session/prompt', {
      sessionId,
      prompt: acpPrompt(o, fullBrief, Boolean(caps.promptCapabilities?.image), acpPromptText),
    })) as Record<string, any> | undefined;
    updates.finish();
    const ending = result?.stopReason !== 'cancelled' && !userAborted;
    if (userAborted) throw new AgentRunError(t().stopped, true);
    if (result?.stopReason === 'cancelled') {
      const f = updates.lastFailure;
      throw new AgentRunError(f ? t().openCancelled(label, f.tool, f.reason) : t().openCancelledNoReason(label));
    }
    if (result?.stopReason === 'refusal') throw new AgentRunError(t().openRefusal(label));
    ended = ending;
    return { sessionId, ...acpUsage(result, updates.lastUsage) };
  } catch (err) {
    if (userAborted) throw new AgentRunError(t().stopped, true);
    if (err instanceof AgentRunError) throw err;
    throw new AgentRunError(err instanceof Error ? err.message : String(err));
  } finally {
    updates.closeOpen(ended);
    o.signal.removeEventListener('abort', onAbort);
    try {
      child?.stdin?.end();
    } catch {
      // ignore
    }
    stopSoon(3000);
    await exited.catch(() => undefined);
    await dispose().catch((err: Error) => console.warn(`[${harness.provider}] cleanup failed:`, err.message));
  }
}

function makeCustomRunTmp(id: string, dir = RUN_TMP_DIR): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `acp-${id}-${randomBytes(6).toString('hex')}`);
  mkdirSync(path, { mode: 0o700 });
  return path;
}
