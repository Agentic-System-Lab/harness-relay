import { resolve } from 'node:path';
import {
  PROVIDER_LABEL,
  customAcpSlug,
  isBuiltinProvider,
  isCustomAcpProvider,
  isOpenProvider,
  type BuiltinProvider,
  type OpenProvider,
  type Provider,
} from '../../shared/types';
import type { CustomAcpStore } from '../customAcpStore';
import { customAcpRunner } from './customAcp';
import { beingReplaced } from '../cliReplacing';
import { CliKilledError, CliTooOldError, tooOld } from '../cliVersion';
import { t } from '../i18n';
import { ANTIGRAVITY_MAX_PROMPT_BYTES, antigravityRunner } from './antigravity';
import { claudeRunner } from './claude';
import { clineAgent } from './cline';
import { codexRunner } from './codex';
import { copilotRunner } from './copilot';
import { gooseAgent } from './goose';
import { grokRunner } from './grok';
import { museRunner } from './muse';
import { openHomeEnv, type OpenAgentDefinition } from './open';
import { opencodeAgent } from './opencode';
import { openhandsAgent, OPENHANDS_MAX_PROMPT_BYTES } from './openhands';
import type { PromptByteEncoding } from '../promptFit';
import { piAgent } from './pi';
import { agentProtectedReads, realPath, signInFolders } from '../protect';
import { getWslHostBridge } from '../wslHostBridge';
import { AgentRunError, type AgentRunner, type RunOptions } from './types';

/** The open agents (OpenCode, Goose, Cline, OpenHands, Pi): each adapter's definition, from its own file. */
export const openAgents: Record<OpenProvider, OpenAgentDefinition> = {
  opencode: opencodeAgent,
  goose: gooseAgent,
  cline: clineAgent,
  openhands: openhandsAgent,
  pi: piAgent,
};

/**
 * Hard byte cap on one turn prompt for CLIs that silently truncate longer prompts from the tail
 * (Antigravity's `agy`: 192,000 UTF-8 bytes) or reject stdin JSON-RPC lines past a fixed buffer
 * (OpenHands' `openhands acp`: 65,536 JSON-UTF-8 bytes via Python's `asyncio.StreamReader`).
 * Undefined when the CLI has no such cap.
 */
export function providerPromptLimit(provider: Provider): { maxBytes: number; encoding: PromptByteEncoding } | undefined {
  if (provider === 'antigravity') return { maxBytes: ANTIGRAVITY_MAX_PROMPT_BYTES, encoding: 'utf8' };
  if (provider === 'openhands') return { maxBytes: OPENHANDS_MAX_PROMPT_BYTES, encoding: 'json-utf8' };
  return undefined;
}

/** The environment a CLI's version is asked in (`--version`): an open agent's own home, not the user's. */
export function versionEnv(p: Provider, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return isOpenProvider(p) ? openHomeEnv(openAgents[p].process, env) : env;
}

/**
 * The CLIs whose own sandbox reads a protected path as a pattern, and which refuse to run for one that looks like it
 * (`patternPath()`). Harness Relay's own sandbox (used by the open agents) matches its protected paths by name.
 */
export const PATTERN_SANDBOXES: ReadonlySet<Provider> = new Set<Provider>(['claude', 'codex', 'antigravity', 'copilot', 'grok', 'muse']);

/**
 * What a CLI's run may not read, as its own sandbox takes it: every account folder Harness Relay keeps is kept from
 * agents (`protectedReads()`, `signInFolders`), but the run's own, which its home variable names (`AGENT_HOME_ENV`,
 * set by `SettingsStore.env()`), in any spelling, where it is one of them (a link planted at its path, leading to
 * something else that is kept, gives nothing back); and, for a CLI whose sandbox reads them as patterns
 * (`PATTERN_SANDBOXES`), the spellings of the others with `*`, `?` or `[` (`patternPath()` would refuse every run for
 * one), which Harness Relay's own sandbox, taking every path as a name, keeps from its runs all the
 * same. The list as given (undefined for the adapter's own default) where nothing is left out, and always for an open
 * agent's run (an open agent is no account, and runs in that sandbox), one at full access (no sandbox), or with the
 * server not telling which folders (tests).
 */
export function runProtectedPaths(provider: Provider, o: Pick<RunOptions, 'permission' | 'env' | 'protectedPaths'>): string[] | undefined {
  const variable = signInFolders.homeVar?.(provider);
  if (isOpenProvider(provider) || o.permission === 'full' || !variable) return o.protectedPaths;
  // However each is spelled: through a link, or a folder that is one (`/var` on macOS).
  const at = (p: string) => resolve(realPath(p));
  const own = o.env[variable]?.trim();
  const given = o.protectedPaths ?? agentProtectedReads();
  // Nothing kept (Windows: `protectedReads()`): nothing to give back.
  if (!given.length) return o.protectedPaths;
  const patterns = PATTERN_SANDBOXES.has(provider) && given.some((p) => /[*?[]/.test(p));
  if (!own && !patterns) return o.protectedPaths;
  const accounts = new Set((signInFolders.homes?.() ?? []).map(at));
  const mine = own && accounts.has(at(own)) ? at(own) : undefined;
  if (!mine && !patterns) return o.protectedPaths;
  const kept = given.filter((p) => {
    const real = at(p);
    return real !== mine && !(/[*?[]/.test(p) && accounts.has(real));
  });
  // The list as given when nothing was left out: Grok names its sandbox profile after a list it is given, and resumes a
  // session only under the profile it began with.
  return kept.length === given.length ? o.protectedPaths : kept;
}

/**
 * In Windows desktop WSL2 NAT mode, rewrites loopback custom-endpoint URLs (when not already
 * routed through `LlmCostProxy` or listening inside WSL2) and loopback HTTP MCP server URLs to
 * ephemeral `WslHostBridge` forwarders so child CLIs reach Windows' localhost transparently.
 * Returns `o` untouched everywhere else.
 */
async function bridgeRunOptions(o: RunOptions): Promise<RunOptions> {
  const bridge = getWslHostBridge();
  if (!bridge?.connected()) return o;
  let nextBackends = o.backends;
  if (nextBackends?.endpoints.length) {
    let changed = false;
    const endpoints = await Promise.all(
      nextBackends.endpoints.map(async (ep) => {
        const forwarded = await bridge.forwardLoopbackUrl(ep.baseUrl);
        if (forwarded !== ep.baseUrl) {
          changed = true;
          return { ...ep, baseUrl: forwarded };
        }
        return ep;
      }),
    );
    if (changed) nextBackends = { ...nextBackends, endpoints };
  }
  let nextMcp = o.mcpServers;
  if (nextMcp?.length) {
    let changed = false;
    const servers = await Promise.all(
      nextMcp.map(async (s) => {
        if (s.transport !== 'http') return s;
        const forwarded = await bridge.forwardLoopbackUrl(s.url);
        if (forwarded !== s.url) {
          changed = true;
          return { ...s, url: forwarded };
        }
        return s;
      }),
    );
    if (changed) nextMcp = servers;
  }
  if (nextBackends === o.backends && nextMcp === o.mcpServers) return o;
  return { ...o, ...(nextBackends ? { backends: nextBackends } : {}), ...(nextMcp ? { mcpServers: nextMcp } : {}) };
}

/**
 * The runner `runner()` gives, refusing a run on a CLI older than Harness Relay supports (`tooOld()`)
 * before it starts: it would take what it is started with for a prompt (Codex 0.27 opens its terminal
 * UI and fails). The runner is looked up when a run starts: its module may still be loading when this
 * one is (an import cycle through `models.ts`).
 */
export function newEnoughOnly(provider: BuiltinProvider, runner: () => AgentRunner): AgentRunner {
  return {
    provider,
    run: async (o) => {
      // Its program being replaced from Settings (an update, or a switch back): not there, or half there.
      if (beingReplaced(provider, o.bin)) throw new AgentRunError(t().cliBeingReplaced(PROVIDER_LABEL[provider]));
      const old = await tooOld(provider, o.bin, versionEnv(provider, o.env)).catch((err: unknown) => {
        // Killed as it starts (macOS, a revoked signature): the turn says so, as the CLI's card does.
        throw err instanceof CliKilledError ? new AgentRunError(err.message) : err;
      });
      if (old) throw new AgentRunError(new CliTooOldError(provider, old).message);
      // Every session the CLI reports, as soon as it does (a run that fails later made one all the same).
      const onEvent: typeof o.onEvent = (e) => {
        if (e.type === 'session') logSession(provider, e.sessionId);
        o.onEvent(e);
      };
      // Every account folder kept from it, but its own (`runProtectedPaths()`).
      const protectedPaths = runProtectedPaths(provider, o);
      const bridged = await bridgeRunOptions(o);
      const result = await runner().run({ ...bridged, onEvent, ...(protectedPaths ? { protectedPaths } : {}) });
      if (result.sessionId) logSession(provider, result.sessionId);
      return result;
    },
  };
}

/**
 * Where every session a CLI reports for one of Harness Relay's runs is kept (the server sets `record`:
 * `Store.recordCliSession`), whatever the run: a member's turn, the lead agent's, a draft, a question to
 * RLM's sub-model. Reading the user's own sessions outside Harness Relay leaves these out
 * (`src/server/outsideHistory.ts`). Unset (tests), nothing is kept.
 */
export const sessionLog: { record?: (provider: Provider, sessionId: string) => void } = {};

function logSession(provider: Provider, sessionId: string): void {
  try {
    sessionLog.record?.(provider, sessionId);
  } catch (err) {
    console.warn(`[agents] could not keep ${provider}'s session id:`, (err as Error).message);
  }
}

export const runners: Record<BuiltinProvider, AgentRunner> = {
  claude: newEnoughOnly('claude', () => claudeRunner),
  codex: newEnoughOnly('codex', () => codexRunner),
  grok: newEnoughOnly('grok', () => grokRunner),
  antigravity: newEnoughOnly('antigravity', () => antigravityRunner),
  copilot: newEnoughOnly('copilot', () => copilotRunner),
  muse: newEnoughOnly('muse', () => museRunner),
  opencode: newEnoughOnly('opencode', () => opencodeAgent.runner),
  goose: newEnoughOnly('goose', () => gooseAgent.runner),
  cline: newEnoughOnly('cline', () => clineAgent.runner),
  openhands: newEnoughOnly('openhands', () => openhandsAgent.runner),
  pi: newEnoughOnly('pi', () => piAgent.runner),
};

/** Resolves the runner for any provider: built-in CLI runner, or a saved custom ACP harness runner. */
export function runnerFor(provider: Provider, customAcp?: CustomAcpStore): AgentRunner | undefined {
  if (isBuiltinProvider(provider)) return runners[provider];
  if (isCustomAcpProvider(provider)) {
    const harness = customAcp?.get(customAcpSlug(provider));
    if (!harness) return undefined;
    const inner = customAcpRunner(harness);
    return {
      provider: inner.provider,
      run: async (o) => inner.run(await bridgeRunOptions(o)),
    };
  }
  return undefined;
}

export * from './types';
