import { accessSync, constants, statSync } from 'node:fs';
import {
  PROVIDERS,
  PROVIDER_LABEL,
  customAcpSlug,
  isBuiltinProvider,
  isCustomAcpProvider,
  isEndpointCli,
  isOpenProvider,
  keyOnlyAccount,
  type AccountStatus,
  type AccountUsage,
  type BuiltinProvider,
  type CustomAcpHarnessView,
  type LoginMethod,
  type LoginSessionView,
  type LoginState,
  type ModelOption,
  type Provider,
  type ProviderAuth,
  type ProviderModels,
  type ProviderStatus,
} from '../shared/types';
import { findOnPath } from './executable';
import { tooOldFor } from '../shared/cliVersions';
import {
  antigravityHasKey,
  antigravityKeyOnly,
  antigravityLogout,
  antigravityProbeEnv,
  antigravityProbeSettings,
  ANTIGRAVITY_NO_BROWSER,
} from './agents/antigravity';
import { askCopilotModels, copilotHome, copilotLogout, copilotSignedInAs, copilotSignedOut } from './agents/copilot';
import { openAgents, versionEnv } from './agents/index';
import { belowFullAccessRefusal, defaultOpenDeps, type OpenProcessDeps } from './agents/open';
import { museKeyOnly, museProbeEnv } from './agents/muse';
import { backendLabel } from './backends';
import { HttpError } from './errors';
import { discoverModels, type DiscoveredModels } from './models';
import { CliLogin } from './login';
import { CliKilledError, cliVersion, parseVersion, tooOld, tooOldText } from './cliVersion';
import { CommandNotFoundError, capture, stripAnsi, tail } from './process';
import { CREDENTIAL_ENV, type SettingsStore } from './settings';
import { t } from './i18n';
import { askUsage, type UsageAnswer } from './usage';
import { WindowsScriptError } from './winLaunch';

// ---------------------------------------------------------------------------
// Status

export { parseVersion };

function firstJsonObject(s: string): Record<string, any> | null {
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Copilot on a GitHub token from its environment, as its plan says. Any GitHub user's token opens a
 * session (a codespace gives every program one, `GITHUB_TOKEN`), with Copilot or without, so it counts
 * as signed in only once Copilot reports a plan for it (`account.getQuota`: limits, or a plan with
 * none). Copilot answering that it is not signed in is signed out; anything else cannot be told.
 */
export function copilotTokenAuth(u: UsageAnswer): ProviderAuth {
  const method = 'GitHub token';
  if (u.none === 'signedOut') return { loggedIn: false };
  // Not its plan's name: Copilot names Copilot Free's "individual" too.
  if (u.plan || u.limits.length > 0 || u.none === 'unlimited') return { loggedIn: true, method };
  return { loggedIn: null, method, detail: t().copilotTokenUnconfirmed(u.error ? tail(stripAnsi(u.error), 200) : undefined) };
}

/**
 * Whether an account is signed in, and how. Signed out, it says nothing more: the CLIs' own words for
 * that (Claude Code's `"authMethod": "none"`, Codex's "Not logged in") would only repeat the pill.
 */
async function checkAuth(p: Provider, bin: string, env: NodeJS.ProcessEnv): Promise<ProviderAuth> {
  switch (p) {
    case 'claude': {
      const r = await capture(bin, ['auth', 'status'], env);
      const j = firstJsonObject(r.stdout);
      if (!j) return { loggedIn: null, detail: tail(r.stderr || r.stdout, 200) };
      if (!j.loggedIn) return { loggedIn: false };
      return {
        loggedIn: true,
        method: j.authMethod,
        account: j.email ?? j.orgName,
        detail: j.subscriptionType ? t().planDetail(j.subscriptionType) : undefined,
      };
    }
    case 'codex': {
      const r = await capture(bin, ['login', 'status'], env);
      const out = stripAnsi(`${r.stdout}\n${r.stderr}`).trim();
      if (/not logged in/i.test(out)) return { loggedIn: false };
      const logged = /logged in/i.test(out);
      const method = out.match(/logged in using ([^\n]+)/i)?.[1]?.trim();
      return { loggedIn: logged ? true : null, method, detail: out.split('\n')[0] };
    }
    case 'grok': {
      const r = await capture(bin, ['models'], env);
      const out = stripAnsi(`${r.stdout}\n${r.stderr}`);
      if (/not (authenticated|signed in)/i.test(out)) return { loggedIn: false };
      const model = out.match(/Default model:\s*(\S+)/i)?.[1];
      return r.code === 0
        ? { loggedIn: true, detail: model ? t().defaultModelDetail(model) : undefined }
        : { loggedIn: null, detail: tail(out, 200) };
    }
    case 'antigravity': {
      // With a Gemini API key it runs on that key (its runs' own settings make agy use it).
      if (antigravityHasKey(env)) return { loggedIn: true, method: 'API key' };
      // An account besides the default one runs on its own key only: without one it is signed out,
      // whatever Google sign-in agy keeps (that is the default account's).
      if (antigravityKeyOnly(env)) return { loggedIn: false };
      // `agy models` answers only signed in ("Please sign in to view available models"); it opens no browser.
      const r = await capture(bin, [...antigravityProbeSettings(env), 'models'], antigravityProbeEnv(env), { timeoutMs: 30_000 });
      const out = stripAnsi(`${r.stdout}\n${r.stderr}`);
      if (/please sign in|not signed in|authentication required/i.test(out)) return { loggedIn: false };
      return r.code === 0 ? { loggedIn: true } : { loggedIn: null, detail: tail(out, 200) };
    }
    case 'copilot': {
      // It has no status command: a session opened over ACP, in a home and an empty folder of its own
      // (`askCopilotModels`), needs a working sign-in ("Authentication required" otherwise). No prompt
      // is sent. A GitHub token in its environment comes before the sign-in it keeps (Copilot's own
      // order), and is asked about too: one Copilot does not take (a classic token) fails the same way.
      // Who it is signed in as is in the account's `config.json`.
      const { opened, error } = await askCopilotModels(bin, env);
      if (opened) {
        if (CREDENTIAL_ENV.copilot.some((k) => env[k])) return copilotTokenAuth(await askUsage('copilot', bin, env));
        const login = copilotSignedInAs(copilotHome(env));
        return { loggedIn: true, ...(login ? { account: login } : {}) };
      }
      if (error && copilotSignedOut(error)) return { loggedIn: false };
      return { loggedIn: null, detail: error ? tail(stripAnsi(error), 200) : undefined };
    }
    case 'muse': {
      // `META_API_KEY` comes before any sign-in Muse keeps.
      if (env.META_API_KEY) return { loggedIn: true, method: 'API key' };
      // An account besides the default one runs on its own key only (`keyOnlyAccount`).
      if (museKeyOnly(env)) return { loggedIn: false };
      // `muse usage` answers signed in, and says "not logged in" otherwise; it opens no browser.
      const r = await capture(bin, ['usage'], museProbeEnv(env), { timeoutMs: 30_000 });
      const out = stripAnsi(`${r.stdout}\n${r.stderr}`).trim();
      if (/not logged in|run `?muse login/i.test(out)) return { loggedIn: false };
      return r.code === 0 ? { loggedIn: true, detail: out.split('\n')[0] || undefined } : { loggedIn: null, detail: tail(out, 200) };
    }
    default:
      return { loggedIn: null };
  }
}

/** How long an account's usage is kept before its CLI is asked again. */
export const USAGE_TTL_MS = 2 * 60_000;

/** One account of one CLI, as a key of a map. */
const slot = (p: Provider, account = '') => `${p}\0${account}`;

export class ProviderService {
  /** A CLI's in-flight probe is shared; completed answers expire twenty seconds after finishing. */
  private cache = new Map<Provider, { expires: number; status: Promise<ProviderStatus> }>();
  /** Latest settled status per provider, read synchronously with zero CLI spawning (`peekStatuses()`). */
  private lastStatus = new Map<Provider, ProviderStatus>();
  /** Latest settled usage per account (`slot`), read synchronously with zero CLI spawning (`peekUsage()`). */
  private lastUsage = new Map<string, AccountUsage>();
  /** The last `checkedAt` given: each check's is later, even if the clock is set back. */
  private lastCheckedAt = 0;
  /** Sign-ins running or finished, by account (`slot`). */
  private logins = new Map<string, LoginSession>();
  /** Models each account's CLI offers (`slot`): asked in its home, whose config has the CLI's own defaults. */
  private modelCache = new Map<string, { at: number; models: Promise<DiscoveredModels> }>();
  /**
   * How much of each account's plan is used (`slot`), as its CLI said: kept for `USAGE_TTL_MS`, and
   * the ask stopped (`stop`) when it is dropped while under way.
   */
  private usageCache = new Map<string, { at: number; done: boolean; stop: AbortController; usage: Promise<AccountUsage> }>();
  /** Each account's sign-in as its status check found it last (`slot`): a change drops its usage. */
  private lastSignIn = new Map<string, string>();

  constructor(
    private settings: SettingsStore,
    /** Asks a CLI about an account's usage (a stand-in in tests). */
    private ask: typeof askUsage = askUsage,
    /** This computer, for the open agents' refusals below full access (stand-ins in tests). */
    private here: Pick<OpenProcessDeps, 'platform' | 'sandboxAvailable'> = defaultOpenDeps,
  ) {}

  /**
   * Accounts whose sign-in was observed to expire during a live turn (`markAuthExpired()`), overlaid
   * onto `status()` until cleared by re-authentication (`clearAuthExpired()`, login, logout, or a succeeding turn).
   */
  private readonly runtimeExpired = new Map<string, { at: number; detail?: string }>();
  /** Optional listener called when an account signs in again or is cleared. */
  onAuthCleared?: (provider: Provider, account: string) => void;

  /** Record a live-turn sign-in expiry so `GET /api/providers` surfaces it immediately. */
  markAuthExpired(p: Provider, account = '', detail?: string): void {
    const id = this.settings.resolveAccount(p, account);
    this.runtimeExpired.set(slot(p, id), { at: Date.now(), ...(detail ? { detail } : {}) });
    this.cache.delete(p);
  }

  /** Inspect any runtime-observed sign-in expiry for `(p, account)`. */
  runtimeExpiredInfo(p: Provider, account = ''): { at: number; detail?: string } | undefined {
    return this.runtimeExpired.get(slot(p, this.settings.resolveAccount(p, account)));
  }

  /** Clear any runtime-observed sign-in expiry for `(p, account)`. */
  clearAuthExpired(p: Provider, account = ''): void {
    const id = this.settings.resolveAccount(p, account);
    this.runtimeExpired.delete(slot(p, id));
    this.cache.delete(p);
    this.onAuthCleared?.(p, id);
  }

  private overlayRuntimeExpiry(p: Provider, id: string, auth: ProviderAuth): ProviderAuth {
    const expired = this.runtimeExpired.get(slot(p, id));
    if (!expired) return auth;
    return {
      ...auth,
      loggedIn: false,
      expired: true,
      detail: expired.detail ?? auth.detail,
    };
  }

  invalidate(p?: Provider): void {
    if (p) {
      this.cache.delete(p);
      this.lastStatus.delete(p);
      for (const key of this.modelCache.keys()) if (key.startsWith(slot(p))) this.modelCache.delete(key);
      for (const key of [...this.usageCache.keys()]) if (key.startsWith(slot(p))) this.dropUsage(key);
      for (const key of [...this.lastUsage.keys()]) if (key.startsWith(slot(p))) this.lastUsage.delete(key);
    } else {
      this.cache.clear();
      this.lastStatus.clear();
      this.modelCache.clear();
      for (const key of [...this.usageCache.keys()]) this.dropUsage(key);
      this.lastUsage.clear();
    }
  }

  /** Zero-spawn read of cached provider statuses settled so far (never starts a CLI). */
  peekStatuses(): ProviderStatus[] {
    return [...this.lastStatus.values()];
  }

  /** Zero-spawn read of cached plan usage for `(p, account)`, or `undefined` on miss. */
  peekUsage(p: Provider, account = ''): AccountUsage | undefined {
    const id = this.settings.resolveAccount(p, account);
    return this.lastUsage.get(slot(p, id));
  }

  /** Forgets an account's usage (`slot`), stopping its ask if it is under way. */
  private dropUsage(key: string): void {
    const entry = this.usageCache.get(key);
    if (!entry) return;
    this.usageCache.delete(key);
    if (!entry.done) entry.stop.abort();
  }

  /**
   * How much of an account's plan is used (empty `account`: the default one), asked of its CLI in that
   * account's home without a prompt; kept for a while, as each ask starts the CLI. `refresh` asks
   * again, unless an ask is still under way (its answer is the fresh one).
   */
  usage(p: Provider, account = '', refresh = false): Promise<AccountUsage> {
    const id = this.settings.resolveAccount(p, account);
    const key = slot(p, id);
    const entry = this.usageCache.get(key);
    if (entry && (!entry.done || (!refresh && Date.now() - entry.at < USAGE_TTL_MS))) return entry.usage;
    const stop = new AbortController();
    const fresh = { at: Date.now(), done: false, stop, usage: this.askAccountUsage(p, id, stop.signal) };
    void fresh.usage.then(
      (u) => {
        if (this.usageCache.get(key) === fresh) this.lastUsage.set(key, u);
      },
      () => undefined,
    );
    void fresh.usage.finally(() => (fresh.done = true));
    this.usageCache.set(key, fresh);
    return fresh.usage;
  }

  private async askAccountUsage(p: Provider, id: string, signal: AbortSignal): Promise<AccountUsage> {
    const base = { provider: p, account: id };
    const env = this.settings.env(p, id);
    // An account that signs in with its key only has no plan without one (`keyOnlyAccount`); asking
    // its CLI would answer for the default account's sign-in.
    if (!isBuiltinProvider(p) || isOpenProvider(p) || (keyOnlyAccount(p, id) && !CREDENTIAL_ENV[p].some((k) => env[k]))) {
      return { ...base, limits: [], none: !isBuiltinProvider(p) || isOpenProvider(p) ? 'notReported' : 'signedOut', checkedAt: Date.now() };
    }
    try {
      return { ...base, ...(await this.ask(p, this.settings.bin(p), env, signal)), checkedAt: Date.now() };
    } catch (err) {
      // Kept a while and given to every browser: no translated text (the UI words `problem`).
      return {
        ...base,
        limits: [],
        ...(err instanceof CommandNotFoundError ? { problem: 'cliMissing' as const } : { error: (err as Error).message }),
        checkedAt: Date.now(),
      };
    }
  }

  /**
   * Models / effort levels of a CLI as one of its accounts runs it (empty: the default account), with
   * that account's own defaults in Harness Relay layered over the CLI's in its home.
   */
  async models(p: Provider, refresh = false, account = ''): Promise<ProviderModels> {
    if (isCustomAcpProvider(p)) {
      const h = this.settings.customAcp.get(customAcpSlug(p));
      if (!h) return { provider: p, models: [], efforts: [], source: 'builtin' };
      return this.customAcpModels(h);
    }
    const id = this.settings.resolveAccount(p, account);
    let entry = this.modelCache.get(slot(p, id));
    if (refresh || !entry || Date.now() - entry.at > 10 * 60_000) {
      const backends = { configured: this.settings.backends.configured(), endpoints: this.settings.backends.view().endpoints };
      entry = { at: Date.now(), models: discoverModels(p, this.settings.bin(p), this.settings.env(p, id), backends) };
      this.modelCache.set(slot(p, id), entry);
    }
    const d = await entry.models;
    const defaultLimits = this.settings.defaultLimits(p, id);
    return {
      ...d,
      ...(id ? { account: id } : {}),
      defaultModel: this.settings.defaultModel(p, id) || d.cliDefaultModel,
      // Model-specific defaults (e.g. codex catalog) are applied by the client per selected model.
      defaultEffort: this.settings.defaultEffort(p, id) || d.cliDefaultEffort,
      ...(defaultLimits ? { defaultLimits } : {}),
    };
  }

  private customAcpModels(h: CustomAcpHarnessView): ProviderModels {
    const caps = h.probe.capabilities;
    const models: ModelOption[] = [];
    if (h.authMode === 'backend') {
      // Only include ACP-advertised models that already carry a `<backend>/` prefix accepted by `backendRun()`.
      for (const m of caps.models) {
        if (m.id.includes('/')) models.push(m);
      }
      const endpoints = this.settings.backends.view().endpoints;
      for (const ep of endpoints) {
        for (const m of ep.models) {
          const id = `${ep.id}/${m}`;
          if (!models.some((x) => x.id === id)) models.push({ id, label: `${ep.name} / ${m}`, endpoint: ep.id });
        }
      }
    } else {
      models.push(...caps.models);
    }
    const defaultModel =
      h.authMode === 'backend'
        ? h.defaultModel || (caps.defaultModel?.includes('/') ? caps.defaultModel : models[0]?.id)
        : h.defaultModel || caps.defaultModel;
    return {
      provider: h.provider,
      models,
      efforts: [...caps.efforts],
      ...(caps.defaultModel && (h.authMode !== 'backend' || caps.defaultModel.includes('/')) ? { cliDefaultModel: caps.defaultModel } : {}),
      ...(caps.defaultEffort ? { cliDefaultEffort: caps.defaultEffort } : {}),
      ...(defaultModel ? { defaultModel } : {}),
      defaultEffort: h.defaultEffort || caps.defaultEffort,
      source: 'cli',
    };
  }

  /** Every account of every CLI, each CLI's default account first (`catalogFor` picks one out), plus custom ACP harnesses. */
  async modelsAll(refresh = false): Promise<ProviderModels[]> {
    const builtin = await Promise.all(
      PROVIDERS.map((p) => Promise.all(['', ...this.settings.accountIds(p)].map((id) => this.models(p, refresh, id)))),
    );
    const custom = this.settings.customAcp.list().map((h) => this.customAcpModels(h));
    return [...builtin.flat(), ...custom];
  }

  status(p: Provider, refresh = false): Promise<ProviderStatus> {
    const cached = this.cache.get(p);
    if (!refresh && cached && Date.now() < cached.expires) return cached.status;
    const entry = { expires: Infinity, status: this.checkStatus(p) };
    this.cache.set(p, entry);
    void entry.status.then(
      (status) => {
        // A refresh or account change replaced this entry. Its original callers still get their answer.
        if (this.cache.get(p) !== entry) return;
        this.lastStatus.set(p, status);
        entry.expires = Date.now() + 20_000;
        if (!status.installed) return;
        // Signed in as someone else (in a terminal, say), or on another key: its plan's usage is asked again.
        for (const a of status.accounts) {
          const now = JSON.stringify([a.auth.loggedIn, a.auth.account ?? '', a.auth.method ?? '', a.usingStoredApiKey]);
          const key = slot(p, a.id);
          const before = this.lastSignIn.get(key);
          this.lastSignIn.set(key, now);
          if (before !== undefined && before !== now) this.dropUsage(key);
        }
      },
      () => {
        if (this.cache.get(p) === entry) this.cache.delete(p);
      },
    );
    return entry.status;
  }

  private customAcpStatus(h: CustomAcpHarnessView): ProviderStatus {
    const checkedAt = (this.lastCheckedAt = Math.max(Date.now(), this.lastCheckedAt + 1));
    const bin = h.bin;
    const isPathLike = bin.includes('/') || bin.includes('\\');
    let found = false;
    if (isPathLike) {
      try {
        found = statSync(bin).isFile();
        if (found && this.here.platform !== 'win32') accessSync(bin, constants.X_OK);
      } catch {
        found = false;
      }
    } else {
      found = Boolean(findOnPath(bin, this.settings.env(h.provider), this.here.platform));
    }
    let auth: ProviderAuth;
    if (h.authMode === 'backend') {
      const configured = this.settings.backends.configured();
      const view = this.settings.backends.view();
      auth = configured.length
        ? { loggedIn: true, detail: t().openBackendsReady(configured.map((id) => backendLabel(view, id)).join(', ')) }
        : { loggedIn: false, detail: t().customAcp.noAuthBackend(h.name) };
    } else {
      auth = { loggedIn: true, detail: h.probe.capabilities.agentName || h.name };
    }
    return {
      provider: h.provider,
      installed: found,
      bin: h.bin,
      ...(h.probe.capabilities.agentVersion ? { version: h.probe.capabilities.agentVersion } : {}),
      auth,
      usingStoredApiKey: false,
      accounts: [{ id: '', label: h.name, auth, usingStoredApiKey: false }],
      checkedAt,
      customAcp: h,
      ...(h.paused ? { paused: true } : {}),
    };
  }

  private async checkStatus(p: Provider): Promise<ProviderStatus> {
    if (isCustomAcpProvider(p)) {
      const h = this.settings.customAcp.get(customAcpSlug(p));
      if (h) return this.customAcpStatus(h);
      const auth: ProviderAuth = { loggedIn: false };
      return {
        provider: p,
        installed: false,
        bin: '',
        auth,
        usingStoredApiKey: false,
        accounts: [{ id: '', label: '', auth, usingStoredApiKey: false }],
        checkedAt: Date.now(),
      };
    }
    const paused = this.settings.isProviderPaused(p);
    const checkedAt = (this.lastCheckedAt = Math.max(Date.now(), this.lastCheckedAt + 1));
    const bin = this.settings.bin(p);
    const env = this.settings.env(p);
    const ids = ['', ...this.settings.accountIds(p)];
    const account = (id: string, auth: ProviderAuth): AccountStatus => ({
      id,
      label: this.settings.accountLabel(p, id),
      auth,
      usingStoredApiKey: this.settings.hasStoredApiKey(p, id),
    });
    let status: ProviderStatus;
    try {
      // Asked again: an update since the last check is told at once, and the runs' check (`tooOld()`) has it too.
      const version = await cliVersion(bin, versionEnv(p, env), true);
      // Older than Harness Relay supports: nothing else is asked, as it might take the question for a prompt.
      const min = tooOldFor(p, version);
      if (min) {
        const accounts = ids.map((id) => account(id, { loggedIn: null }));
        const first = accounts[0]!;
        return {
          provider: p,
          installed: false,
          tooOld: min,
          bin,
          version,
          auth: first.auth,
          usingStoredApiKey: first.usingStoredApiKey,
          accounts,
          checkedAt,
          ...(paused ? { paused: true } : {}),
        };
      }
      // Each account signs in on its own, in its own home; an open agent has no sign-in (and no other account).
      const accounts = await Promise.all(
        ids.map(async (id) => {
          try {
            const raw = isOpenProvider(p) ? this.openAuth(p) : await checkAuth(p, bin, id ? this.settings.env(p, id) : env);
            return account(id, isOpenProvider(p) ? raw : this.overlayRuntimeExpiry(p, id, raw));
          } catch (err) {
            return account(id, this.overlayRuntimeExpiry(p, id, { loggedIn: null, detail: (err as Error).message }));
          }
        }),
      );
      const first = accounts[0]!;
      status = {
        provider: p,
        installed: true,
        bin,
        version,
        auth: first.auth,
        usingStoredApiKey: first.usingStoredApiKey,
        accounts,
        checkedAt,
        ...(paused ? { paused: true } : {}),
      };
    } catch (err) {
      // Not found: Settings says so in its own words, with where to install it. Anything else (the
      // file is there but cannot run, say) is told as it happened.
      const auth: ProviderAuth = { loggedIn: null, detail: err instanceof CommandNotFoundError ? undefined : (err as Error).message };
      const accounts = ids.map((id) => account(id, { loggedIn: null }));
      status = {
        provider: p,
        installed: false,
        bin,
        auth,
        usingStoredApiKey: accounts[0]!.usingStoredApiKey,
        accounts,
        checkedAt,
        ...(paused ? { paused: true } : {}),
      };
    }
    return status;
  }

  /**
   * An open agent has no sign-in: it is ready once at least one model backend is set up in Settings
   * (and its adapter is done).
   */
  private openAuth(p: Provider): ProviderAuth {
    if (isOpenProvider(p) && !openAgents[p].process.implemented)
      return { loggedIn: false, detail: t().openNotImplemented(PROVIDER_LABEL[p]) };
    const view = this.settings.backends.view();
    const configured = this.settings.backends.configured();
    if (!configured.length) return { loggedIn: false, detail: t().openNoBackend };
    return { loggedIn: true, detail: t().openBackendsReady(configured.map((id) => backendLabel(view, id)).join(', ')) };
  }

  /**
   * The open agents' status and models follow the model backends, and the model menus of Claude Code,
   * Codex and Grok list the endpoints' models too: asked again after a change (their sign-ins stay
   * cached). Cursor's menu has no endpoint models, so it stays.
   */
  backendsChanged(): void {
    for (const p of PROVIDERS) {
      if (isOpenProvider(p)) this.invalidate(p);
      else if (isEndpointCli(p)) for (const key of this.modelCache.keys()) if (key.startsWith(slot(p))) this.modelCache.delete(key);
    }
    for (const h of this.settings.customAcp.list()) this.invalidate(h.provider);
  }

  async statusAll(refresh = false): Promise<ProviderStatus[]> {
    const builtin = await Promise.all(PROVIDERS.map((p) => this.status(p, refresh)));
    const custom = this.settings.customAcp.list().map((h) => this.customAcpStatus(h));
    const list = [...builtin, ...custom];
    if (!this.settings.leadChosen) {
      const refused = await this.refusedBelowFullAccess(list);
      this.settings.adoptFirstLead(list, (p) => !refused.has(p));
    }
    return list;
  }

  /**
   * The ready open agents (and custom ACP harnesses) whose runs below full access are refused on this
   * computer (`belowFullAccessRefusal()`): the lead member's runs are all read-only, so none of them is
   * adopted as the lead, and `plannerContext()` leaves them out below full access.
   */
  async refusedBelowFullAccess(list?: readonly ProviderStatus[]): Promise<Set<Provider>> {
    const statuses = list ?? (await this.statusAll());
    const ready = statuses
      .filter((s) => s.installed && s.auth.loggedIn === true)
      .map((s) => s.provider)
      .filter(isOpenProvider);
    const refusals = await Promise.all(
      ready.map((p) =>
        belowFullAccessRefusal(openAgents[p].process, {
          platform: this.here.platform,
          sandboxTerminal: this.settings.sandboxTerminal(p),
          sandboxAvailable: () => this.here.sandboxAvailable(),
        }).catch((err: unknown) => String(err)),
      ),
    );
    const out = new Set<Provider>(ready.filter((_, i) => refusals[i]));
    for (const s of statuses) {
      if (isCustomAcpProvider(s.provider) && s.customAcp) {
        if (this.here.platform === 'win32' || !s.customAcp.probe.capabilities.sandboxOk) out.add(s.provider);
      }
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Login / logout

  loginMethods(p: Provider): LoginMethod[] {
    return loginMethodSpecs(p).map(({ id, key }) => {
      const [label, description] = t().login[key]!;
      return { id, label, description };
    });
  }

  /**
   * Refuses (409) when the CLI is older than Harness Relay supports (`tooOld()`): a sign-in or sign-out
   * it does not know would be taken for a prompt.
   */
  async assertNewEnough(p: Provider, account = ''): Promise<void> {
    const old = await tooOld(p, this.settings.bin(p), versionEnv(p, this.settings.env(p, account))).catch((err: unknown) => {
      throw err instanceof CliKilledError ? new HttpError(409, err.message) : err;
    });
    if (old) throw new HttpError(409, tooOldText(p, old));
  }

  /** Signs an account in (empty `account`: the default one), with the CLI's own flow, in its home. */
  startLogin(p: Provider, methodId?: string, account = ''): LoginSessionView {
    if (!isBuiltinProvider(p)) throw new HttpError(400, t().openNoLogin(p));
    // Its sign-in would replace the default account's (see `keyOnlyAccount`).
    if (keyOnlyAccount(p, this.settings.resolveAccount(p, account))) throw new KeyOnlyAccountError(p);
    const specs = loginMethodSpecs(p);
    const method = specs.find((m) => m.id === methodId) ?? specs[0];
    if (!method) throw new HttpError(400, t().openNoLogin(PROVIDER_LABEL[p]));
    this.logins.get(slot(p, account))?.cancel();
    // Antigravity's sign-in (`agy acp --login`) finds the account's home by `HOME` (`antigravityProbeEnv`),
    // Muse Code's by its XDG folders (`museProbeEnv`).
    const own = this.settings.env(p, account);
    const env = { ...(p === 'antigravity' ? antigravityProbeEnv(own) : p === 'muse' ? museProbeEnv(own) : own), ...method.env };
    let session: LoginSession;
    try {
      session = new LoginSession(p, account, method, this.settings.bin(p), env, (state) => {
        if (state === 'success') this.clearAuthExpired(p, account);
        this.invalidate(p);
      });
    } catch (err) {
      // On Windows, a script whose program cannot be told: the user sets the program's path. In WSL, a
      // CLI only Windows' folders have (spawnInteractive): not there for the server.
      if (err instanceof WindowsScriptError || err instanceof CommandNotFoundError) throw new HttpError(400, err.message);
      throw err;
    }
    this.logins.set(slot(p, account), session);
    return session.view();
  }

  login(p: Provider, account = ''): LoginSessionView | null {
    return this.logins.get(slot(p, account))?.view() ?? null;
  }

  sendLoginInput(p: Provider, text: string, account = ''): LoginSessionView | null {
    const s = this.logins.get(slot(p, account));
    if (!s) return null;
    s.write(text);
    return s.view();
  }

  cancelLogin(p: Provider, account = ''): void {
    this.logins.get(slot(p, account))?.cancel();
  }

  /** Stops every sign-in still running (their homes changed); they are forgotten. */
  cancelLogins(): void {
    for (const s of this.logins.values()) s.cancel();
    this.logins.clear();
  }

  /** Forgets an account's sign-in and usage, stopping them if they still run (the account was removed). */
  forgetLogin(p: Provider, account: string): void {
    this.cancelLogin(p, account);
    this.logins.delete(slot(p, account));
    this.dropUsage(slot(p, account));
    this.lastSignIn.delete(slot(p, account));
    this.clearAuthExpired(p, account);
  }

  async logout(p: Provider, account = '', timeoutMs = 30_000): Promise<string> {
    if (!loginMethodSpecs(p).length) throw new HttpError(400, t().openNoLogin(isBuiltinProvider(p) ? PROVIDER_LABEL[p] : p));
    const env = this.settings.env(p, account);
    return this.logoutIn(p, env, timeoutMs, keyOnlyAccount(p, this.settings.resolveAccount(p, account)));
  }

  /**
   * Signs the CLI out in the environment given: an account's, taken while it was still one (a removed
   * account's id names the default account).
   */
  async logoutIn(p: Provider, env: NodeJS.ProcessEnv, timeoutMs = 30_000, keyOnly = false): Promise<string> {
    if (!isBuiltinProvider(p)) throw new HttpError(400, t().openNoLogin(p));
    // An Antigravity or Muse account that signs in with its key only has no sign-in of its own to drop.
    if ((p === 'antigravity' || p === 'muse') && keyOnly) {
      this.invalidate(p);
      return '';
    }
    await this.assertNewEnough(p);
    const bin = this.settings.bin(p);
    if (p === 'antigravity' || p === 'copilot') {
      try {
        await (p === 'antigravity' ? antigravityLogout : copilotLogout)(bin, env, timeoutMs);
      } finally {
        this.invalidate(p);
      }
      return '';
    }
    const args = p === 'claude' ? ['auth', 'logout'] : ['logout'];
    // `muse logout` drops the stored key and the Meta sign-in, not a `META_API_KEY`.
    const r = await capture(bin, args, p === 'muse' ? museProbeEnv(env) : env, { timeoutMs });
    this.invalidate(p);
    if (r.code !== 0) throw new Error(tail(r.stderr || r.stdout, 300) || t().logoutFailed(r.code));
    return tail(r.stdout || r.stderr, 300);
  }

  /** Codex stores API keys itself; the key is piped to `codex login --with-api-key` (in the account's home) and not kept here. */
  async codexApiKeyLogin(key: string, account = ''): Promise<string> {
    await this.assertNewEnough('codex', account);
    const r = await capture(this.settings.bin('codex'), ['login', '--with-api-key'], this.settings.env('codex', account), {
      stdin: key.trim() + '\n',
      timeoutMs: 30_000,
    });
    if (r.code === 0) this.clearAuthExpired('codex', account);
    this.invalidate('codex');
    if (r.code !== 0) throw new Error(tail(r.stderr || r.stdout, 300) || t().codexLoginFailed(r.code));
    return tail(r.stdout || r.stderr, 300);
  }

  shutdown(): void {
    for (const s of this.logins.values()) s.cancel();
  }
}

// ---------------------------------------------------------------------------
// Login sessions: run the CLI's own login flow headlessly and surface its URL / code.

/** Flow kind for ordering: whenever a cloud provider offers both browser and device-code sign-in, browser comes first and device code second. */
export type LoginMethodKind = 'browser' | 'device' | 'other';

export interface LoginMethodSpec {
  id: string;
  key: string;
  kind: LoginMethodKind;
  args: string[];
  env?: Record<string, string>;
  failsWith?: RegExp;
}

/**
 * Canonical login method ordering: when a provider offers both browser sign-in and device-code
 * sign-in, browser sign-in is always placed first (index 0, default) and device-code sign-in
 * second (index 1), followed by any remaining methods in their original relative order. Providers
 * without both keep their original order unchanged.
 */
export function orderLoginMethods<T extends { kind: LoginMethodKind }>(methods: readonly T[]): T[] {
  const browserIdx = methods.findIndex((m) => m.kind === 'browser');
  const deviceIdx = methods.findIndex((m) => m.kind === 'device');
  if (browserIdx < 0 || deviceIdx < 0) return [...methods];
  return [methods[browserIdx]!, methods[deviceIdx]!, ...methods.filter((_, i) => i !== browserIdx && i !== deviceIdx)];
}

/**
 * `key` names the method's label and description in the server messages (i18n.ts); `env` is added to
 * the CLI's environment for the sign-in.
 */
const LOGIN_METHODS: Record<BuiltinProvider, LoginMethodSpec[]> = {
  claude: [
    {
      id: 'claudeai',
      key: 'claudeSubscription',
      kind: 'other',
      args: ['auth', 'login', '--claudeai'],
    },
    {
      id: 'console',
      key: 'claudeConsole',
      kind: 'other',
      args: ['auth', 'login', '--console'],
    },
  ],
  codex: [
    {
      id: 'browser',
      key: 'codexBrowser',
      kind: 'browser',
      args: ['login'],
    },
    {
      id: 'device',
      key: 'codexDevice',
      kind: 'device',
      args: ['login', '--device-auth'],
    },
  ],
  grok: [
    {
      id: 'oauth',
      key: 'grokBrowser',
      kind: 'browser',
      args: ['login', '--oauth'],
    },
    {
      id: 'device',
      key: 'grokDevice',
      kind: 'device',
      args: ['login', '--device-auth'],
    },
  ],
  // `agy acp --login` prints its link (it opens no browser when it finds itself over SSH:
  // `ANTIGRAVITY_NO_BROWSER`), then reads the code the page shows, or the page's whole address.
  antigravity: [
    {
      id: 'google',
      key: 'antigravityGoogle',
      kind: 'other',
      args: ['acp', '--login'],
      env: { ...ANTIGRAVITY_NO_BROWSER },
    },
  ],
  // `copilot login --device-code` prints GitHub's device link and a code, and waits for it to be
  // authorized. Where it finds no credential store to keep the token in (a Linux server without a
  // keyring), it says so and exits 0 all the same: that sign-in failed, and its words say what to do.
  copilot: [
    {
      id: 'device',
      key: 'copilotDevice',
      kind: 'device',
      args: ['login', '--device-code'],
      failsWith: /token was not saved/i,
    },
  ],
  // `muse login` prints its device link and code (it opens a browser only when Enter is pressed in a terminal).
  muse: [
    {
      id: 'meta',
      key: 'museMeta',
      kind: 'device',
      args: ['login'],
    },
  ],
  // The open agents have no sign-in: they use the model backends in Settings.
  opencode: [],
  goose: [],
  cline: [],
  openhands: [],
  pi: [],
};

/** Canonical ordered login method definitions for a provider (empty for open and custom ACP agents). */
export function loginMethodSpecs(p: Provider): LoginMethodSpec[] {
  if (!isBuiltinProvider(p)) return [];
  return orderLoginMethods(LOGIN_METHODS[p]);
}

/** A browser sign-in asked for an account that signs in with its API key only (`keyOnlyAccount`). */
export class KeyOnlyAccountError extends Error {
  constructor(p: Provider) {
    super(p === 'muse' ? t().museAccountLogin : t().antigravityAccountLogin);
  }
}

/** An account's sign-in, as Settings shows it: the CLI's own flow (`CliLogin`), for one account. */
class LoginSession extends CliLogin {
  constructor(
    readonly provider: Provider,
    readonly account: string,
    /** `failsWith`: what in its output means the sign-in failed, whatever its exit code. */
    readonly method: { id: string; args: string[]; failsWith?: RegExp },
    bin: string,
    env: NodeJS.ProcessEnv,
    onDone: (state: LoginState) => void,
  ) {
    super(bin, method.args, env, method.failsWith, onDone);
  }

  override view(): LoginSessionView {
    return { ...super.view(), provider: this.provider, account: this.account, method: this.method.id };
  }
}
