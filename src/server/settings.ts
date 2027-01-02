import { defaultProactiveSettings } from '../shared/proactive';
import { addWindowsGitToPath } from './gitProcess';
import { addRecommendedClisToPath } from './recommendedCliInstall';
import { normalizeExternalBotsSettings } from '../shared/externalBots';
import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, realpathSync, statSync, type BigIntStats } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  ACCOUNT_ID_RE,
  MAX_ACCOUNT_LABEL,
  agentLimitsFor,
  type AccountRunSettings,
  type AgentLimits,
  type CheckList,
  type CostOptimizationSettingsView,
  type CostOptimizationUpdate,
  type CostProxyLevel,
  DECISION_BACKENDS,
  type DecisionModelSettings,
  type DecisionModelView,
  type ExternalBotsSettings,
  LAB_MODES,
  type LabSettings,
  PROACTIVE_MODES,
  type ProactiveSettings,
  type LimitSource,
  type LimitsSettingsView,
  type PreviewDomainSettingsView,
  SERVER_LIMIT_KEYS,
  SERVER_LIMIT_SPECS,
  type ServerLimitKey,
  type ServerLimits,
  type TechDepth,
  customAcpSlug,
  isBuiltinProvider,
  isCustomAcpProvider,
  isEndpointCli,
  isOpenProvider,
  type BuiltinProvider,
  leadNativeFor,
  nativeItemsFor,
  nativeOffFor,
  nativeOnFor,
  leadRunForcedAllOff,
  leadRunMayTurnOn,
  resolveLeadNative,
  LEAD_RUN_KINDS,
  type LeadRunKind,
  runNativeOff,
  runNativeOn,
  PROVIDERS,
  SANDBOX_TERMINAL_SUPPORT,
  ALL_VOICE_MODELS,
  VOICE_CLOUD_APIS,
  VOICE_LANGUAGES,
  VOICE_MODES,
  VOICE_OPENAI_MODELS,
  TTS_GPU_MODELS,
  TTS_LOCAL_BACKENDS,
  TTS_LOCAL_MODELS,
  TTS_MODES,
  TTS_OPENAI_MODELS,
  TTS_OPENAI_VOICES,
  TTS_SPEECH_DEPTHS,
  type TtsEngineMode,
  type TtsGpuModelId,
  type TtsLocalBackendPref,
  type TtsLocalModelId,
  type TtsSettings,
  type TtsSpeechDepth,
  type LeadAgentSettings,
  type LeadNativeConfig,
  type NativeItemsOff,
  type NativeOnPart,
  type RelayToolGroup,
  type NativePart,
  type Permission,
  type Provider,
  type ProviderAccountUpdate,
  type ProviderStatus,
  type ProviderAccountView,
  type ProviderEnvView,
  type ProviderSettingsUpdate,
  type SettingsView,
  type VoiceCloudApi,
  type VoiceEngineMode,
  type VoiceLanguage,
  type VoiceModelId,
} from '../shared/types';
import { resolvePreviewDomain, validatePreviewDomain, validatePreviewDomainSyntax } from '../shared/previewDomain';
import type { RunBackends } from './agents/types';
import { claudeProviderSwitch, codexHomeFor, codexHomeKeys, envSignIn, passEnvList, withheldEnv } from './agentEnv';
import { INHERITED_BACKEND_VARS, ModelBackendStore, backendEnv } from './backends';
import { CustomAcpStore } from './customAcpStore';
import { CONFIG, ENV_LIMITS, limitsOf, type ServerConfig } from './config';
import { prepareCached, transaction, type Database } from './db';
import { onWindowsDrive, wslDrives } from './executable';
import { t } from './i18n';
import { devRunVars } from './ports';
import { applyAgentTelemetryEnv } from './telemetry';
import { maskSecret, type SecretStore } from './secrets';
import { PublishStore } from './publish/store';
import { googleOwnModel } from './roleGuides';
import { HandoffStore } from './handoffs';
import { ToolLibrary } from './tools';
import { SlackPosting } from './connectors/slack';
import { ConnectorStore } from './connectors/accounts';
import { McpOAuth } from './oauth/mcp';
import { OAuthService } from './oauth/service';
import { OAuthStore } from './oauth/store';
import { normalizeTsNetHost } from './tailscale';

export const DATA_DIR = resolve(process.env.RELAY_DATA_DIR ?? join(process.cwd(), 'data'));
export const DB_FILE = join(DATA_DIR, 'relay.db');

/** Voice input; an unset local model means the one recommended for this computer. */
export interface VoiceSettings {
  mode: VoiceEngineMode;
  cloudBackend: string;
  cloudModel: string;
  cloudApi: VoiceCloudApi;
  model?: VoiceModelId;
  language: VoiceLanguage;
  bin: string;
  diarization: boolean;
}

/** A CLI's settings, with its default account's key, name and run settings. */
interface ProviderSettings extends AccountRunSettings {
  bin: string;
  /** The default account's key. */
  apiKey: string;
  /** The default account's name. */
  accountLabel: string;
  /** Whether the CLI's commands may use a terminal in the relay sandbox (`SANDBOX_TERMINAL_SUPPORT`). */
  sandboxTerminal: boolean;
  /** Whether the user paused this member in Settings → Members without signing out or deleting it. */
  paused: boolean;
}

/** An account of a CLI besides its default one, with run settings of its own. */
interface AccountSettings extends AccountRunSettings {
  id: string;
  label: string;
  apiKey: string;
}

/** A new account's run settings: the CLI's own defaults, nothing left out. */
const freshRun = (): AccountRunSettings => ({ defaultModel: '', defaultEffort: '', nativeOff: [], nativeItems: {}, nativeOn: [] });

/** Applies an update's run settings to an account's: what the CLI cannot leave out is dropped. */
function applyRun(p: Provider, run: AccountRunSettings, u: ProviderAccountUpdate): void {
  if (u.defaultModel !== undefined) run.defaultModel = u.defaultModel.trim();
  if (u.defaultEffort !== undefined) run.defaultEffort = u.defaultEffort.trim();
  if (u.defaultLimits !== undefined) {
    const next = u.defaultLimits === null ? undefined : agentLimitsFor(p, u.defaultLimits);
    if (next) run.defaultLimits = next;
    else delete run.defaultLimits;
  }
  if (u.nativeOff !== undefined) run.nativeOff = nativeOffFor(p, u.nativeOff);
  if (u.nativeItems !== undefined) run.nativeItems = nativeItemsFor(p, u.nativeItems);
  if (u.nativeOn !== undefined) run.nativeOn = nativeOnFor(p, u.nativeOn);
}

/** Env var each CLI reads an API key from. Codex keys go through `codex login --with-api-key` instead. */
export const API_KEY_ENV: Partial<Record<Provider, string>> = {
  claude: 'ANTHROPIC_API_KEY',
  grok: 'XAI_API_KEY',
  antigravity: 'GEMINI_API_KEY',
  copilot: 'COPILOT_GITHUB_TOKEN',
  muse: 'META_API_KEY',
};

/**
 * The variables each CLI takes a sign-in from ahead of the one kept in its home: Claude Code reads
 * `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` and `CLAUDE_CODE_OAUTH_TOKEN` (`claude setup-token`)
 * before its own sign-in, then a profile `ANTHROPIC_PROFILE` names and workload identity federation
 * (`ANTHROPIC_FEDERATION_RULE_ID`, with the rest of `ACCOUNT_DROPPED_ENV`), Codex an API key from `CODEX_API_KEY` or `OPENAI_API_KEY`, Grok from
 * `XAI_API_KEY`, Cursor from `CURSOR_API_KEY` or `CURSOR_AUTH_TOKEN`, Antigravity from `GEMINI_API_KEY`
 * (ahead of the Google sign-in agy keeps, which its adapter makes it use: `antigravityRunSettings`),
 * Copilot from `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` or `GITHUB_TOKEN` (a GitHub token, in that order), Muse
 * Code from `META_API_KEY`. An account besides the default one gets none of them from the server's
 * environment (only its own key), or every such account would run as whoever they sign in. The open
 * agents have no sign-in, nor accounts: their keys are the model backends' (`INHERITED_BACKEND_VARS`).
 */
export const CREDENTIAL_ENV: Record<BuiltinProvider, readonly string[]> = {
  claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_PROFILE', 'ANTHROPIC_FEDERATION_RULE_ID'],
  codex: ['CODEX_API_KEY', 'OPENAI_API_KEY'],
  grok: ['XAI_API_KEY'],
  antigravity: ['GEMINI_API_KEY'],
  copilot: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'],
  muse: ['META_API_KEY'],
  opencode: [],
  goose: [],
  cline: [],
  openhands: [],
  pi: [],
};

/**
 * What else of the server's environment an account besides the default one does not get, with its
 * `CREDENTIAL_ENV`: what goes with a sign-in there. Claude Code's workload identity federation (its
 * organization, workspace, service account and identity token, which sign it in once the federation's
 * rule comes too), its OAuth refresh token, its keys for its other model providers (each taken with its
 * switch, every one of which such an account loses too: `claudeProviderSwitch()`), and Anthropic's
 * config folder, where Claude Code finds its profiles, the active one (`active_config`) signing it in
 * ahead of the sign-in in its home: such an account gets one of its own (`ANTHROPIC_CONFIG_DIR` in its
 * home, `env()`), or the user's (`ANTHROPIC_CONFIG_DIR`, else `$XDG_CONFIG_HOME/anthropic` or
 * `~/.config/anthropic`) would sign every account in as its profile. Claude Code 2.1.346, tried with a
 * stand-in for Anthropic's API.
 */
export const ACCOUNT_DROPPED_ENV: Partial<Record<Provider, readonly string[]>> = {
  claude: [
    'ANTHROPIC_ORGANIZATION_ID',
    'ANTHROPIC_WORKSPACE_ID',
    'ANTHROPIC_SERVICE_ACCOUNT_ID',
    'ANTHROPIC_IDENTITY_TOKEN',
    'ANTHROPIC_IDENTITY_TOKEN_FILE',
    'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
    'AWS_BEARER_TOKEN_BEDROCK',
    'ANTHROPIC_FOUNDRY_API_KEY',
    'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
    'ANTHROPIC_AWS_API_KEY',
    'ANTHROPIC_CONFIG_DIR',
  ],
};

/**
 * `env` without the variables `drop` names (in capitals), in any letter case on Windows, whose
 * variable names are the same in any letter case (a copy of its environment keeps the spelling they had).
 */
function dropVars(env: NodeJS.ProcessEnv, drop: (name: string) => boolean): void {
  const name = (k: string) => (process.platform === 'win32' ? k.toUpperCase() : k);
  for (const k of Object.keys(env)) if (drop(name(k))) delete env[k];
}

/**
 * Whether `env` has `name` (in capitals) set, in any letter case on Windows: to more than spaces, or with `blank`, to
 * anything at all.
 */
function hasVar(env: NodeJS.ProcessEnv, name: string, blank = false): boolean {
  return Object.keys(env).some(
    (k) => (process.platform === 'win32' ? k.toUpperCase() : k) === name && Boolean(blank ? env[k] : env[k]?.trim()),
  );
}

/** The program each CLI is started as when Settings names no executable path: its name on the PATH. */
export const DEFAULT_BIN: Record<BuiltinProvider, string> = {
  claude: 'claude',
  codex: 'codex',
  grok: 'grok',
  antigravity: 'agy',
  copilot: 'copilot',
  muse: 'muse',
  opencode: 'opencode',
  goose: 'goose',
  cline: 'cline',
  openhands: 'openhands',
  pi: 'pi',
};

/**
 * The variable that tells an open agent's adapter where its CLI's home is. The open agents always run
 * in a home of Harness Relay's own (`SettingsStore.openAgentHome`), never the user's, since Harness
 * Relay writes their config before each run; each adapter moves its CLI there with the CLI's own
 * variables (XDG folders, its home variable): `OpenAgentProcess.home` in `agents/open.ts`.
 */
export const OPEN_AGENT_HOME_ENV = 'HARNESS_RELAY_AGENT_HOME';
/**
 * Where an open agent's run learns the folders its CLI's homes were in before (a JSON list): an
 * agent-home folder used earlier in **Settings → Advanced → Members' work history**, or the data folder's own. What runs
 * kept in their `private/` folders there is kept from this run too (`privateRoots`).
 */
export const OPEN_AGENT_ROOTS_ENV = 'HARNESS_RELAY_AGENT_HOMES_BEFORE';

/**
 * Where an Antigravity account's home is: the folder its `.gemini` folder is in. Antigravity has no
 * variable of its own for it (only `HOME`, which would move the home folder of every command it runs
 * too), so its adapter passes `--gemini-dir <home>/.gemini` to `agy acp`, and `HOME` to the commands
 * that ask it something (`antigravityProbeEnv`). Unset: `~/.gemini`.
 */
export const ANTIGRAVITY_HOME_ENV = 'HARNESS_RELAY_ANTIGRAVITY_HOME';

/**
 * Set ('1') for an Antigravity account besides the default one, which runs on its own Gemini API key
 * only (`keyOnlyAccount`): its runs and questions tell agy to use the key (`modelProvider: "gemini"`),
 * so that it never falls back to the Google sign-in agy keeps in the system keyring, the default
 * account's; without a key it counts as signed out. Not passed on to agy.
 */
export const ANTIGRAVITY_KEY_ONLY_ENV = 'HARNESS_RELAY_ANTIGRAVITY_KEY_ONLY';

/**
 * Whether a variable gives agy a sign-in or a model route besides its Gemini API key and the Google
 * sign-in it keeps: Google Cloud's Application Default Credentials (`AGY_ADC_AUTH`), or an LLM gateway of
 * its own (`AGY_LLM_GATEWAY_*`: its address, key, headers and certificates; `AGY_ACP_ENABLE_GATEWAY_AUTH`).
 * Tried with agy 1.5.14 on a stand-in Gemini API, with `modelProvider: "gemini"`: `AGY_ADC_AUTH` made it
 * sign in with those credentials instead, and a gateway made it send the gateway's key there and list its
 * models, which could be any; neither `GOOGLE_API_KEY`, `GOOGLE_GENAI_USE_VERTEXAI` nor the `AGY_CDE_*`
 * sign-ins changed the key or the API it used. `GOOGLE_GEMINI_BASE_URL` points a key at another server
 * than Google's Gemini API (agy 1.1.13's release notes; `scripts/cli-check` puts agy on its scripted
 * model with it), which could serve any model. Antigravity runs on a Gemini API key or a Google sign-in
 * only, and on Google's own models only (`antigravityGoogleModel`), so none of these reaches agy, the
 * server's own included. Named in any letter case (Windows ignores it).
 */
export function antigravityOtherSignIn(name: string): boolean {
  const n = name.toUpperCase();
  return n === 'AGY_ADC_AUTH' || n === 'AGY_ACP_ENABLE_GATEWAY_AUTH' || n.startsWith('AGY_LLM_GATEWAY_') || n === 'GOOGLE_GEMINI_BASE_URL';
}

/**
 * Where a Muse Code account's home is: its config folder is `<home>/config/muse` and its data folder
 * (sessions) `<home>/data/muse`. Muse has no variable of its own for them, only the XDG ones, which its
 * adapter sets from this one (`museProbeEnv`, `museEnv`). Unset: the user's own (`~/.config/muse`,
 * `~/.local/share/muse`).
 */
export const MUSE_HOME_ENV = 'HARNESS_RELAY_MUSE_HOME';

/**
 * Set ('1') for a Muse Code account besides the default one, which runs on its own Meta API key only
 * (`keyOnlyAccount`): Muse keeps its Meta sign-in in the login keychain on macOS under names its
 * folders do not change, so its runs never link the default account's sign-in. Not passed on to Muse.
 */
export const MUSE_KEY_ONLY_ENV = 'HARNESS_RELAY_MUSE_KEY_ONLY';

/**
 * The variable that moves each CLI's home: its sign-in, settings and session transcripts. Cursor's
 * moves its settings and sessions only: its sign-in stays where Cursor keeps it for the computer user
 * (on macOS, the keychain), see `CURSOR_SHARED_SIGN_IN`; Antigravity's is Harness Relay's own
 * (`ANTIGRAVITY_HOME_ENV`), and its Google sign-in stays in the system keyring, the default account's;
 * so is Muse Code's (`MUSE_HOME_ENV`).
 */
export const AGENT_HOME_ENV: Record<BuiltinProvider, string> = {
  claude: 'CLAUDE_CONFIG_DIR',
  codex: 'CODEX_HOME',
  grok: 'GROK_HOME',
  antigravity: ANTIGRAVITY_HOME_ENV,
  copilot: 'COPILOT_HOME',
  muse: MUSE_HOME_ENV,
  opencode: OPEN_AGENT_HOME_ENV,
  goose: OPEN_AGENT_HOME_ENV,
  cline: OPEN_AGENT_HOME_ENV,
  openhands: OPEN_AGENT_HOME_ENV,
  pi: OPEN_AGENT_HOME_ENV,
};

/** Where the open agents' homes are when no agent-home folder is set: in Harness Relay's data folder. */
export const OPEN_HOMES_DIR = join(DATA_DIR, 'agent-homes');

/**
 * Variables Claude Code sets for its own child processes. If Harness Relay is started from inside
 * a Claude Code session they would make the spawned `claude` think it is nested.
 */
const NESTED_AGENT_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'AI_AGENT',
];

const mask = maskSecret;

/** A stored JSON value, or undefined when it does not parse. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Name of an account's API key in the credential store (the default account's: `<provider>-api-key`). */
const keyName = (p: Provider, account = '') => (account ? `${p}-api-key-${account}` : `${p}-api-key`);

/** Real path of `path`, or of its longest existing prefix with the rest appended (O(log m) realpath calls). */
export function canonicalPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    if (dirname(path) === path) return path;
  }
  const prefixes: string[] = [];
  for (let p = dirname(path); ; p = dirname(p)) {
    prefixes.push(p);
    if (dirname(p) === p) break;
  }
  let resolved: string | undefined;
  let foundAt = prefixes.length - 1;
  try {
    resolved = realpathSync.native(prefixes[0]);
    foundAt = 0;
  } catch {
    let lo = 1;
    let hi = prefixes.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      try {
        resolved = realpathSync.native(prefixes[mid]);
        foundAt = mid;
        hi = mid - 1;
      } catch {
        lo = mid + 1;
      }
    }
  }
  let out = resolved ?? prefixes[prefixes.length - 1];
  for (let i = foundAt - 1; i >= 0; i--) out = join(out, basename(prefixes[i]));
  return join(out, basename(path));
}

/**
 * Whether `a` and `b` name the same folder, however they are spelled (a link on the way such as
 * `/var` against `/private/var`, or letter case on macOS, Windows and WSL's Windows drives).
 */
function sameFolder(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ra = resolve(a);
  const rb = resolve(b);
  if (ra === rb) return true;
  try {
    const sa = statSync(ra, { bigint: true });
    const sb = statSync(rb, { bigint: true });
    if (sa.ino !== 0n && sb.ino !== 0n) return sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    // One or both do not exist: compare their canonical paths (real path of the nearest existing parent).
  }
  const drives = wslDrives();
  const fold = (p: string) =>
    process.platform === 'darwin' || process.platform === 'win32' || (drives.length > 0 && onWindowsDrive(p, drives)) ? p.toLowerCase() : p;
  return fold(canonicalPath(ra)) === fold(canonicalPath(rb));
}

/** One account of one CLI, as a key of a set. */
const slot = (p: Provider, account = '') => `${p}\0${account}`;

/**
 * Where the CLIs' homes of the accounts besides each one's default go when there is no folder of the
 * CLIs' own (`agentHome`): Harness Relay's data folder.
 */
export const ACCOUNTS_DIR = join(DATA_DIR, 'accounts');

/**
 * A folder's identity on its volume (inode, birth time): what a path through a link to it shares, and what a copy of
 * it does not have, nor anything a run could write. Not the device number, which a reboot, a remount or a restored
 * volume can change (every folder recorded before would then be forgotten). Another folder may still match (one on
 * another volume with the same inode number where neither keeps a birth time, a snapshot's copy, a reused inode
 * number): a run cannot choose which, and a match only keeps that folder from runs too, or gives it back to the run
 * of the account whose path leads there. Where Node gets no birth time from the system (Linux without `statx`), it
 * gives the change time, so an account's folder written in drops off the list until it is recorded again.
 */
function folderIdentity(st: BigIntStats): string {
  return `${st.ino}:${st.birthtimeNs}`;
}

/**
 * Provider settings and app-wide settings, stored in SQLite and cached in memory.
 *
 * API keys go to `keyring`: the OS credential store when there is one, else the database encrypted
 * (`openSecretStore` in secrets.ts). Without one at all (tests) they stay in their columns as they
 * are; a key found there while there is one is moved into it.
 */
export class SettingsStore {
  private providers: Record<BuiltinProvider, ProviderSettings>;
  private cwd: string;
  /** The default's other working directories, after `cwd`. */
  private extraCwds: string[];
  private leadAgent: LeadAgentSettings = { provider: 'claude' };
  /** Optional per-LeadRunKind overrides (P1 B3: zero hardcoded defaults; unset kinds inherit `leadAgent`). */
  private leadOverrides: Partial<Record<LeadRunKind, LeadAgentSettings>> = {};
  /** Whether a lead member has been saved in `app_settings` (either chosen by the user or adopted from the first ready member). */
  private leadSaved = false;
  private voiceSettings: VoiceSettings = {
    mode: 'local',
    cloudBackend: 'openai',
    cloudModel: VOICE_OPENAI_MODELS[0],
    cloudApi: 'auto',
    language: 'auto',
    bin: '',
    diarization: false,
  };
  private ttsSettings: TtsSettings = {
    mode: 'browser',
    speechDepth: 'focus',
    autoRead: false,
    streamRead: false,
    rate: 1,
    distinctVoices: true,
    speakerCue: true,
    cloudBackend: 'openai',
    cloudModel: TTS_OPENAI_MODELS[0],
    cloudVoice: TTS_OPENAI_VOICES[0],
    localModel: TTS_LOCAL_MODELS[0],
    localGpuModel: TTS_GPU_MODELS[0],
    localBackend: 'auto',
    localBin: '',
    localRefVoiceText: '',
    briefingModel: '',
  };
  /** Folder of the CLIs' own homes (absolute); empty = their usual homes. */
  private agentHomeDir: string;
  /** AgentsView's origin; empty = off. */
  private agentsView: string;
  /** Where "Open AgentsView" goes, when not to `agentsView`. */
  private agentsViewLinkValue: string;
  /** User-configured Tailscale `.ts.net` hostname saved by Setup so standalone restarts keep allowing it. */
  private tailscaleHostValue: string;
  /** The account folders that could not be made, each said once (env() runs for every CLI start and status check). */
  private madeHomes = new Set<string>();
  /** With a keyring: accounts (`slot`) whose key is still in the database because moving it failed. */
  private keysLeftInDb = new Set<string>();
  /** Each CLI's accounts besides its default one, in the order they were added. */
  private accountList: Record<BuiltinProvider, AccountSettings[]>;
  /** The other providers' keys the user passes on to each CLI's runs all the same (`passEnv()`). */
  private passEnvLists: Partial<Record<Provider, string[]>> = {};
  /** MCP servers, skills and memory for the agents. */
  readonly tools: ToolLibrary;
  /** The mail accounts and calendars Harness Relay's mail and calendar tools use. */
  readonly connectors: ConnectorStore;
  readonly slackPosting: SlackPosting;
  /** Settings → Advanced → Publish to the cloud: the Render and Neon keys and the apps published from previews. */
  readonly publish: PublishStore;
  /** The working directories' secrets (values in the credential store) and fixed commands. */
  readonly handoffs: HandoffStore;
  /** Accounts that sign in with OAuth (Microsoft, Google), for the calendar tools so far. */
  readonly oauth: OAuthService;
  /** The tool library HTTP MCP servers' own sign-ins (MCP's authorization), through the same sign-ins. */
  readonly mcpOAuth: McpOAuth;
  /** The open agents' model backends (API keys and the user's own endpoints). */
  readonly backends: ModelBackendStore;
  /** User-connected custom ACP-compatible harnesses. */
  readonly customAcp: CustomAcpStore;

  constructor(
    private db: Database,
    private keyring?: SecretStore,
  ) {
    this.slackPosting = new SlackPosting(keyring);
    this.publish = new PublishStore(db, keyring);
    this.handoffs = new HandoffStore(db, keyring);
    const empty = (): ProviderSettings => ({
      bin: '',
      apiKey: '',
      accountLabel: '',
      defaultModel: '',
      defaultEffort: '',
      nativeOff: [],
      nativeItems: {},
      nativeOn: [],
      sandboxTerminal: false,
      paused: false,
    });
    this.providers = Object.fromEntries(PROVIDERS.map((p) => [p, empty()])) as Record<BuiltinProvider, ProviderSettings>;
    const rows = db
      .prepare(
        'SELECT provider, bin, api_key, account_label, default_model, default_effort, default_limits, native_off, native_items, native_on, sandbox_terminal, paused FROM provider_settings',
      )
      .all() as {
      provider: BuiltinProvider;
      bin: string;
      api_key: string;
      account_label: string;
      default_model: string;
      default_effort: string;
      default_limits: string;
      native_off: string;
      native_items: string;
      native_on: string;
      sandbox_terminal: number;
      paused?: number;
    }[];
    for (const r of rows) {
      if (!isBuiltinProvider(r.provider)) continue;
      const defaultLimits = r.default_limits ? agentLimitsFor(r.provider, parseJson(r.default_limits)) : undefined;
      this.providers[r.provider] = {
        bin: r.bin,
        apiKey: r.api_key,
        accountLabel: r.account_label,
        defaultModel: r.default_model,
        defaultEffort: r.default_effort,
        ...(defaultLimits ? { defaultLimits } : {}),
        nativeOff: nativeOffFor(r.provider, r.native_off.split(',')),
        nativeItems: nativeItemsFor(r.provider, parseJson(r.native_items)),
        nativeOn: nativeOnFor(r.provider, r.native_on.split(',')),
        sandboxTerminal: SANDBOX_TERMINAL_SUPPORT.includes(r.provider) && r.sandbox_terminal === 1,
        paused: r.paused === 1,
      };
    }
    // The open agents have no sign-in, so no accounts: none is ever added for them.
    this.accountList = Object.fromEntries(PROVIDERS.map((p): [BuiltinProvider, AccountSettings[]] => [p, []])) as Record<
      BuiltinProvider,
      AccountSettings[]
    >;
    const accounts = db
      .prepare(
        `SELECT id, provider, label, api_key, default_model, default_effort, default_limits, native_off, native_items, native_on
         FROM provider_accounts ORDER BY position, created_at`,
      )
      .all() as {
      id: string;
      provider: Provider;
      label: string;
      api_key: string;
      default_model: string;
      default_effort: string;
      default_limits: string;
      native_off: string;
      native_items: string;
      native_on: string;
    }[];
    for (const a of accounts) {
      if (isBuiltinProvider(a.provider) && !isOpenProvider(a.provider) && ACCOUNT_ID_RE.test(a.id)) {
        const defaultLimits = a.default_limits ? agentLimitsFor(a.provider, parseJson(a.default_limits)) : undefined;
        this.accountList[a.provider].push({
          id: a.id,
          label: a.label,
          apiKey: a.api_key,
          defaultModel: a.default_model,
          defaultEffort: a.default_effort,
          ...(defaultLimits ? { defaultLimits } : {}),
          nativeOff: nativeOffFor(a.provider, a.native_off.split(',')),
          nativeItems: nativeItemsFor(a.provider, parseJson(a.native_items)),
          nativeOn: nativeOnFor(a.provider, a.native_on.split(',')),
        });
      }
    }
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'default_cwd'").get() as { value: string } | undefined;
    this.cwd = row?.value ?? process.env.RELAY_DEFAULT_CWD ?? process.cwd();
    const extra = parseJson(this.appSetting('default_extra_cwds') ?? '[]');
    this.extraCwds = Array.isArray(extra) ? extra.filter((d): d is string => typeof d === 'string' && d.length > 0) : [];
    this.agentHomeDir = this.appSetting('agent_home') ?? '';
    this.loadPassEnv();
    this.rememberOpenAgentRoot();
    this.agentsView = this.appSetting('agentsview_url') ?? '';
    this.agentsViewLinkValue = this.appSetting('agentsview_link') ?? '';
    this.tailscaleHostValue = normalizeTsNetHost(this.appSetting('tailscale_host')) ?? '';
    this.customAcp = new CustomAcpStore(db);
    const lead = db.prepare("SELECT value FROM app_settings WHERE key = 'lead_agent'").get() as { value: string } | undefined;
    if (lead) {
      try {
        const v = JSON.parse(lead.value) as LeadAgentSettings;
        const validLead =
          isBuiltinProvider(v.provider) || (isCustomAcpProvider(v.provider) && this.customAcp.has(customAcpSlug(v.provider)));
        if (validLead) {
          const native = isBuiltinProvider(v.provider) ? leadNativeFor(v.provider, v.native) : undefined;
          this.leadAgent = {
            provider: v.provider,
            model: v.model || undefined,
            effort: v.effort || undefined,
            account: typeof v.account === 'string' && ACCOUNT_ID_RE.test(v.account) ? v.account : undefined,
            ...(native ? { native } : {}),
          };
          this.leadSaved = true;
        }
      } catch {
        /* keep the default */
      }
    }
    const leadOverridesRow = db.prepare("SELECT value FROM app_settings WHERE key = 'lead_by_kind'").get() as { value: string } | undefined;
    if (leadOverridesRow) {
      try {
        const parsed = JSON.parse(leadOverridesRow.value) as Record<string, LeadAgentSettings>;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            if (!(LEAD_RUN_KINDS as readonly string[]).includes(k) || !v || typeof v !== 'object') continue;
            const validLead =
              isBuiltinProvider(v.provider) || (isCustomAcpProvider(v.provider) && this.customAcp.has(customAcpSlug(v.provider)));
            if (!validLead) continue;
            const native = isBuiltinProvider(v.provider) ? leadNativeFor(v.provider, v.native) : undefined;
            this.leadOverrides[k as LeadRunKind] = {
              provider: v.provider,
              model: v.model || undefined,
              effort: v.effort || undefined,
              account: typeof v.account === 'string' && ACCOUNT_ID_RE.test(v.account) ? v.account : undefined,
              ...(native ? { native } : {}),
            };
          }
        }
      } catch {
        /* ignore malformed overrides */
      }
    }
    const voice = db.prepare("SELECT value FROM app_settings WHERE key = 'voice'").get() as { value: string } | undefined;
    if (voice) {
      try {
        const v = JSON.parse(voice.value) as Partial<VoiceSettings>;
        this.voiceSettings = {
          mode: VOICE_MODES.includes(v.mode as VoiceEngineMode) ? v.mode! : 'local',
          cloudBackend: typeof v.cloudBackend === 'string' && v.cloudBackend.trim() ? v.cloudBackend.trim() : 'openai',
          cloudModel: typeof v.cloudModel === 'string' ? v.cloudModel.trim() : VOICE_OPENAI_MODELS[0],
          cloudApi: VOICE_CLOUD_APIS.includes(v.cloudApi as VoiceCloudApi) ? v.cloudApi! : 'auto',
          model: ALL_VOICE_MODELS.includes(v.model as VoiceModelId) ? v.model : undefined,
          language: VOICE_LANGUAGES.includes(v.language as VoiceLanguage) ? v.language! : 'auto',
          bin: typeof v.bin === 'string' ? v.bin : '',
          diarization: Boolean(v.diarization),
        };
      } catch {
        /* keep the defaults */
      }
    }
    const tts = db.prepare("SELECT value FROM app_settings WHERE key = 'tts'").get() as { value: string } | undefined;
    if (tts) {
      try {
        const tv = JSON.parse(tts.value) as Partial<TtsSettings>;
        this.ttsSettings = {
          mode: TTS_MODES.includes(tv.mode as TtsEngineMode) ? tv.mode! : 'browser',
          speechDepth: TTS_SPEECH_DEPTHS.includes(tv.speechDepth as TtsSpeechDepth) ? tv.speechDepth! : 'focus',
          autoRead: Boolean(tv.autoRead),
          streamRead: Boolean(tv.streamRead),
          rate: typeof tv.rate === 'number' && Number.isFinite(tv.rate) && tv.rate >= 0.5 && tv.rate <= 2 ? tv.rate : 1,
          distinctVoices: tv.distinctVoices === undefined ? true : Boolean(tv.distinctVoices),
          speakerCue: tv.speakerCue === undefined ? true : Boolean(tv.speakerCue),
          cloudBackend: typeof tv.cloudBackend === 'string' && tv.cloudBackend.trim() ? tv.cloudBackend.trim() : 'openai',
          cloudModel: typeof tv.cloudModel === 'string' ? tv.cloudModel.trim() : TTS_OPENAI_MODELS[0],
          cloudVoice: typeof tv.cloudVoice === 'string' && tv.cloudVoice.trim() ? tv.cloudVoice.trim() : TTS_OPENAI_VOICES[0],
          localModel: (TTS_LOCAL_MODELS as readonly string[]).includes(tv.localModel as string)
            ? (tv.localModel as TtsLocalModelId)
            : TTS_LOCAL_MODELS[0],
          localGpuModel: (TTS_GPU_MODELS as readonly string[]).includes(tv.localGpuModel as string)
            ? (tv.localGpuModel as TtsGpuModelId)
            : TTS_GPU_MODELS[0],
          localBackend:
            (tv.localBackend as string) === 'sherpa-cuda'
              ? 'qwen-cuda'
              : (TTS_LOCAL_BACKENDS as readonly string[]).includes(tv.localBackend as string)
                ? (tv.localBackend as TtsLocalBackendPref)
                : 'auto',
          localBin: typeof tv.localBin === 'string' ? tv.localBin : '',
          localRefVoiceText: typeof tv.localRefVoiceText === 'string' ? tv.localRefVoiceText.trim().slice(0, 300) : '',
          briefingModel: typeof tv.briefingModel === 'string' ? tv.briefingModel.trim() : '',
        };
      } catch {
        /* keep the defaults */
      }
    }
    if (keyring) this.loadKeys(keyring);
    this.tools = new ToolLibrary(db, keyring, DATA_DIR, () => this.customAcp.list().map((h) => h.provider));
    this.connectors = new ConnectorStore(db, keyring);
    this.oauth = new OAuthService(new OAuthStore(db, keyring), this.connectors);
    this.mcpOAuth = new McpOAuth(this.tools, this.oauth.signIns);
    this.backends = new ModelBackendStore(db, keyring);
  }

  /** Resets the saved Lead member if it pointed to a custom ACP harness that is being removed. */
  resetLeadIfProvider(provider: Provider): boolean {
    if (this.leadAgent.provider !== provider) return false;
    this.leadAgent = { provider: 'claude' };
    this.leadSaved = false;
    this.db.prepare("DELETE FROM app_settings WHERE key = 'lead_agent'").run();
    return true;
  }

  /** Fast local readiness check for built-in Relay app groups (used by recommendations and Auto Team). */
  relayConnectionReady(extra?: Partial<Record<RelayToolGroup, boolean>>): Partial<Record<RelayToolGroup, boolean>> {
    const accounts = this.oauth.store.accounts().filter((a) => a.status === 'connected');
    const googleOk = !this.oauth.clientProblem('google');
    const msOk = !this.oauth.clientProblem('microsoft');
    return {
      browser: Boolean(this.tools.browserStatus().using),
      obsidian: this.tools.obsidianVaults().length > 0,
      mail: this.connectors.mailAccounts().some((c) => !c.oauth || accounts.some((a) => a.id === c.oauth && a.uses.includes('mail'))),
      calendar: this.connectors
        .calendarAccounts()
        .some((c) => !c.oauth || accounts.some((a) => a.id === c.oauth && a.uses.includes('calendar'))),
      drive: googleOk && accounts.some((a) => a.provider === 'google' && (a.uses.includes('drive') || a.uses.includes('documents'))),
      slack: this.slackPosting.view().status === 'connected',
      teams: msOk && accounts.some((a) => a.provider === 'microsoft' && a.uses.includes('teams')),
      github: false,
      ...extra,
    };
  }

  /** Reads the keys from the keyring, moving any still in the database (saved before) into it. */
  private loadKeys(keyring: SecretStore): void {
    let moved = false;
    for (const p of PROVIDERS) {
      if (!API_KEY_ENV[p]) continue;
      const accounts: { id: string; key: { apiKey: string }; save: () => void }[] = [
        { id: '', key: this.providers[p], save: () => this.saveProvider(p) },
        ...this.accountList[p].map((a) => ({ id: a.id, key: a, save: () => this.saveAccount(p, a) })),
      ];
      for (const { id, key, save } of accounts) {
        const what = id ? `the ${p} API key of account ${id}` : `the ${p} API key`;
        if (key.apiKey) {
          try {
            keyring.set(keyName(p, id), key.apiKey);
            if (keyring.get(keyName(p, id)) !== key.apiKey) throw new Error('the stored key reads back differently');
            save(); // clears the database copy
            moved = true;
          } catch (err) {
            this.keysLeftInDb.add(slot(p, id));
            console.warn(`[settings] could not move ${what} to the credential store: ${(err as Error).message}`);
          }
          continue;
        }
        try {
          key.apiKey = keyring.get(keyName(p, id)) ?? '';
        } catch (err) {
          console.warn(`[settings] could not read ${what} from the credential store: ${(err as Error).message}`);
        }
      }
    }
    // Write the scrubbed page into the database file now; until a checkpoint the old plaintext stays there.
    if (moved) this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  /** The account's key lives in the database rather than the keyring. */
  private keyInDb(p: Provider, account = ''): boolean {
    return !this.keyring || this.keysLeftInDb.has(slot(p, account));
  }

  private savedLimitsRaw: string | undefined;
  private savedLimitsParsed: Partial<ServerLimits> | undefined;

  private appSetting(key: string): string | undefined {
    const row = prepareCached(this.db, 'SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  private saveAppSetting(key: string, value: string): void {
    prepareCached(this.db, 'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
      key,
      value,
    );
  }

  /** The pass-through lists (`app_settings` key `pass_env`, `{ [provider]: names }`), each checked again as it is read. */
  private loadPassEnv(): void {
    const saved = parseJson(this.appSetting('pass_env') ?? '{}');
    if (!saved || typeof saved !== 'object') return;
    for (const p of PROVIDERS) {
      if (isOpenProvider(p)) continue;
      const list = passEnvList((saved as Record<string, unknown>)[p]);
      if (list && 'names' in list && list.names.length) this.passEnvLists[p] = list.names;
    }
  }

  /**
   * The variables the user passes on to a CLI's runs although they are another model provider's keys
   * (Settings → its card → Environment variables), for every one of its accounts; none for an open agent.
   */
  passEnv(p: Provider): string[] {
    return [...(this.passEnvLists[p] ?? [])];
  }

  /** Saved first, then kept in memory, so that a write that fails leaves both as they were. */
  private setPassEnv(p: Provider, names: string[]): void {
    const next = { ...this.passEnvLists };
    if (names.length) next[p] = [...names];
    else delete next[p];
    this.saveAppSetting('pass_env', JSON.stringify(next));
    this.passEnvLists = next;
  }

  /**
   * The other model providers' keys of the server's environment that a CLI's runs as `account` are
   * not given (`withheldEnv()`): for Codex, those its account's `config.toml` names are its own.
   */
  withheldEnv(p: Provider, account?: string): string[] {
    if (!isCustomAcpProvider(p) && isOpenProvider(p)) return [];
    const codexKeys = p === 'codex' ? codexHomeKeys(codexHomeFor(this.accountHome(p, account))) : [];
    return withheldEnv(p, process.env, { pass: this.passEnv(p), codexKeys });
  }

  /**
   * The variable of the server's environment the CLI's default account signs in with (`envSignIn()`):
   * the first one set in the CLI's order, unless the API key Settings keeps for it comes first.
   */
  signInEnv(p: Provider): string | undefined {
    return envSignIn(p, process.env, this.hasStoredApiKey(p) ? API_KEY_ENV[p] : undefined);
  }

  /** Settings' view of a CLI's environment variables (names only); undefined for an open agent. */
  private envView(p: Provider): ProviderEnvView | undefined {
    if (isOpenProvider(p)) return undefined;
    const signIn = this.signInEnv(p);
    return { ...(signIn ? { signIn } : {}), withheld: this.withheldEnv(p), pass: this.passEnv(p) };
  }

  /** Folder of the CLIs' own homes when Harness Relay runs them; empty = each CLI's usual home. */
  get agentHome(): string {
    return this.agentHomeDir;
  }

  /** `dir`: an absolute path (validated by the caller), or empty to turn it off. */
  setAgentHome(dir: string): void {
    this.agentHomeDir = dir;
    this.saveAppSetting('agent_home', dir);
    this.rememberOpenAgentRoot();
    this.makeSignInHomes();
  }

  /** The folder the open agents' homes are in now: the agent-home folder, else the data folder's. */
  private openAgentRoot(): string {
    return this.agentHomeDir || OPEN_HOMES_DIR;
  }

  /** `agentRootsUsed()` as read, until `rememberOpenAgentRoot()` adds one. */
  private rootsUsed?: string[];

  /** The agent-home folders the open agents' homes have been in (kept in `app_settings`, read once). */
  private agentRootsUsed(): string[] {
    if (this.rootsUsed) return [...this.rootsUsed];
    let used: unknown;
    try {
      used = JSON.parse(this.appSetting('open_agent_roots') ?? '[]');
    } catch {
      used = [];
    }
    this.rootsUsed = Array.isArray(used) ? used.filter((r): r is string => typeof r === 'string' && r !== '') : [];
    return [...this.rootsUsed];
  }

  /**
   * The folders the CLIs' own folder was in before, but those in use now (its current folder, and
   * the data folder's own for open agents or accounts when those are in use), compared as folders on
   * disk rather than by spelling alone (links such as `/var` vs `/private/var`, letter case on macOS
   * and Windows): each may still hold the account folders it had there (`signInHomes()` keeps them).
   */
  formerAgentHomes(): string[] {
    const active = [this.openAgentRoot(), this.accountsDir];
    const seen: string[] = [];
    for (const root of this.agentRootsUsed()) {
      if (active.some((dir) => sameFolder(root, dir))) continue;
      if (seen.some((dir) => sameFolder(root, dir))) continue;
      seen.push(root);
    }
    return seen;
  }

  /** Keeps an agent-home folder the open agents' homes are in now among those they have been in. */
  private rememberOpenAgentRoot(): void {
    const used = this.agentRootsUsed();
    if (this.agentHomeDir && !used.includes(this.agentHomeDir)) {
      const next = [...used, this.agentHomeDir];
      this.saveAppSetting('open_agent_roots', JSON.stringify(next));
      this.rootsUsed = next;
    }
  }

  /**
   * Every folder the open agents' homes have been in, the one now first: what their runs kept in each
   * stays theirs (no other run reads it) and goes with its conversation, also after **Settings → Agent
   * sessions** moved the homes elsewhere.
   */
  openAgentRoots(): string[] {
    return [...new Set([this.openAgentRoot(), OPEN_HOMES_DIR, ...this.agentRootsUsed()])];
  }

  /** An open agent's (or custom ACP harness's) home in each folder it has been in (`openAgentRoots`), the one now first. */
  openAgentHomes(p: Provider): string[] {
    if (isCustomAcpProvider(p)) {
      const slug = customAcpSlug(p);
      return this.openAgentRoots().map((root) => join(root, 'acp', slug));
    }
    return this.openAgentRoots().map((root) => join(root, p));
  }

  /** The home a CLI's default account uses under Harness Relay, or undefined when it uses its usual one. */
  agentHomeFor(p: Provider): string | undefined {
    if (isCustomAcpProvider(p)) return this.agentHomeDir ? join(this.agentHomeDir, 'acp', customAcpSlug(p)) : undefined;
    return this.agentHomeDir ? join(this.agentHomeDir, p) : undefined;
  }

  /**
   * An open agent's (or custom ACP harness's) home: in the agent-home folder when one is set, else in Harness Relay's data
   * folder (`OPEN_HOMES_DIR`). Never the user's own: Harness Relay writes its config before each run.
   * Created (owner-only) by the adapter before the CLI starts (`openAgentHome()` in agents/open.ts).
   */
  openAgentHome(p: Provider): string {
    if (isCustomAcpProvider(p)) return this.agentHomeFor(p) ?? join(OPEN_HOMES_DIR, 'acp', customAcpSlug(p));
    return this.agentHomeFor(p) ?? join(OPEN_HOMES_DIR, p);
  }

  /**
   * The model backends with their keys, for one run: all of them for an open agent (or a custom ACP
   * harness configured with `authMode: 'backend'`); for Claude Code, Codex, Grok and Copilot the user's
   * own endpoints only; for Antigravity, Muse Code, and own-credential custom ACP harnesses none.
   */
  backendsFor(p: Provider): RunBackends {
    const all = this.backends.forRun();
    if (isOpenProvider(p)) return all;
    if (isCustomAcpProvider(p)) {
      const h = this.customAcp.get(customAcpSlug(p));
      return h?.authMode === 'backend' ? all : { apis: {}, endpoints: [] };
    }
    if (!isEndpointCli(p)) return { apis: {}, endpoints: [] };
    // The deleted endpoints too, so that a model of one fails rather than reach the CLI's own service.
    return { apis: {}, endpoints: all.endpoints, ...(all.deletedEndpoints ? { deletedEndpoints: all.deletedEndpoints } : {}) };
  }

  // --- Accounts: each CLI's default account, and any others, each with a home of its own ----------

  /** Where the homes of the accounts besides the CLIs' default ones are: the CLIs' own folder, or `ACCOUNTS_DIR`. */
  get accountsDir(): string {
    return this.agentHomeDir || ACCOUNTS_DIR;
  }

  /** The ids of a CLI's accounts besides its default one, in order. */
  accountIds(p: Provider): string[] {
    if (!isBuiltinProvider(p)) return [];
    return this.accountList[p].map((a) => a.id);
  }

  /** Whether `account` is one of the CLI's accounts (empty: the default account, always). */
  hasAccount(p: Provider, account: string | undefined): boolean {
    if (!isBuiltinProvider(p)) return !account;
    return !account || this.accountList[p].some((a) => a.id === account);
  }

  /** The account a run uses: `account` while the CLI has it, else the default account (empty). */
  resolveAccount(p: Provider, account: string | undefined): string {
    return account && this.hasAccount(p, account) ? account : '';
  }

  /** The name the user gave the account; empty = none. */
  accountLabel(p: Provider, account = ''): string {
    if (!isBuiltinProvider(p)) return '';
    if (!account) return this.providers[p].accountLabel;
    return this.accountList[p].find((a) => a.id === account)?.label ?? '';
  }

  /**
   * The CLI's home for an account: the default account's as `agentHomeFor` (undefined = the CLI's
   * usual home), any other's a folder of its own, `<accountsDir>/<provider>-<id>`.
   */
  accountHome(p: Provider, account = ''): string | undefined {
    const id = this.resolveAccount(p, account);
    return id ? join(this.accountsDir, `${p}-${id}`) : this.agentHomeFor(p);
  }

  /** The homes of every account besides the default ones (which `agentHome` and the CLIs' usual homes are). */
  accountHomes(): string[] {
    return PROVIDERS.flatMap((p) => this.accountList[p].map((a) => join(this.accountsDir, `${p}-${a.id}`)));
  }

  /**
   * Every account folder Harness Relay keeps for a CLI with a sign-in, with its sign-in, settings and sessions: each
   * account's besides the default one, and each default one's in the CLIs' own folder, where they are now and in
   * each agent-home folder they have been in, and every folder there named as an account's is (`<cli>-<id>`), so that
   * the copy a removed account left in a folder it moved from is kept too (only as `addAccount()` names them: a user's
   * own `claude-code` there is not one). Each only where the folder its path leads to is one Harness Relay made, its
   * identity recorded (`isAccountFolder()`): in a folder the CLIs' own folder has left, a link planted there or one
   * folder up, or a folder a run made, leads to none, nor does a copy anywhere, and none keeps what it points at (a
   * project, to deny it to its runs, or a protected secret, to take it off a CLI's list), while the user's own link to
   * an account folder they moved on its volume still counts. Where they are now, the folder at each account's path is
   * Harness Relay's (`env()` records it), so the CLIs' own folder belongs where no run writes (`agentHomeInTemp()`). Kept from every
   * agent below full access but the run of that account
   * (`protectedReads()`, `protectSignInFolders()`; a CLI's run without those whose path its sandbox would read as a
   * pattern, `runProtectedPaths()`). Not a default account's usual home in the user's home folder (`~/.claude`), which
   * is the user's own CLI's, and which some CLIs read by themselves whatever their home.
   */
  signInHomes(): string[] {
    const signIn = PROVIDERS.filter((p) => !isOpenProvider(p));
    const named = new RegExp(`^(${signIn.join('|')})-[0-9a-f]{8}$`);
    const homes = (root: string, defaults: boolean): string[] => {
      let found: string[] = [];
      try {
        found = readdirSync(root, { withFileTypes: true })
          .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && named.test(d.name))
          .map((d) => join(root, d.name));
      } catch {
        // Not there (yet): what its accounts would be named still counts.
      }
      return [
        ...(defaults ? signIn.map((p) => join(root, p)) : []),
        ...signIn.flatMap((p) => this.accountList[p].map((a) => join(root, `${p}-${a.id}`))),
        ...found,
      ];
    };
    const roots = [...new Set([...(this.agentHomeDir ? [this.agentHomeDir] : []), ...this.agentRootsUsed()])];
    const all = [...roots.flatMap((root) => homes(root, true)), ...(roots.includes(ACCOUNTS_DIR) ? [] : homes(ACCOUNTS_DIR, false))];
    return [...new Set(all)].filter((home) => this.isAccountFolder(home));
  }

  /** The identities of the account folders Harness Relay made (`makeAccountFolder()`, kept in `app_settings`, read once). */
  private accountIdSet?: Set<string>;

  private accountFolderIds(): Set<string> {
    if (this.accountIdSet) return this.accountIdSet;
    let ids: unknown;
    try {
      ids = JSON.parse(this.appSetting('account_folders') ?? '[]');
    } catch {
      ids = [];
    }
    this.accountIdSet = new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
    return this.accountIdSet;
  }

  /**
   * Whether a path leads to an account folder Harness Relay made, whichever way it gets there: the folder it really is,
   * through any link, has an identity Harness Relay recorded (`makeAccountFolder()`), in its database, which no run
   * writes, of no folder but that one (a copy, or a folder moved to another volume, is another).
   */
  isAccountFolder(path: string): boolean {
    try {
      const st = statSync(path, { bigint: true });
      return st.isDirectory() && this.accountFolderIds().has(folderIdentity(st));
    } catch {
      return false;
    }
  }

  /**
   * Make an account folder, owner-only, where missing, and record it as Harness Relay's (`isAccountFolder()`): only a
   * folder that is one itself where it is, never through a link there (planted in place of one, pointing at a project,
   * which would then count as an account's). Its identity is the one read at that place, so a link swapped in after it
   * leads elsewhere, to a folder that is not recorded.
   */
  private makeAccountFolder(home: string): void {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const st = lstatSync(home, { bigint: true });
    if (!st.isDirectory()) return;
    const ids = this.accountFolderIds();
    const id = folderIdentity(st);
    if (ids.has(id)) return;
    ids.add(id);
    this.saveAppSetting('account_folders', JSON.stringify([...ids]));
  }

  /**
   * The account folders as they are now, made owner-only where missing and recorded as Harness Relay's
   * (`makeAccountFolder()`): there before any run, so that a turn already running when an account first signs in is
   * kept from its sign-in too (a sandbox keeps only what exists as it starts). Each is otherwise made when the account
   * runs (`env()`). Once, the first time (none recorded yet), the folders an earlier version made in the CLIs' own folder
   * and the data folder's for accounts are recorded too, the copies removed accounts left among them included (folders
   * there, not links); never one in a folder the CLIs' own folder has left, nor one a run makes there later.
   */
  makeSignInHomes(): void {
    const signIn = PROVIDERS.filter((p) => !isOpenProvider(p));
    const named = new RegExp(`^(${signIn.join('|')})-[0-9a-f]{8}$`);
    const first = this.appSetting('account_folders') === undefined;
    const left = first
      ? [...new Set([this.accountsDir, ACCOUNTS_DIR])].flatMap((root) => {
          try {
            return readdirSync(root, { withFileTypes: true })
              .filter((d) => d.isDirectory() && named.test(d.name))
              .map((d) => join(root, d.name));
          } catch {
            return [];
          }
        })
      : [];
    const homes = [...signIn.flatMap((p) => this.agentHomeFor(p) ?? []), ...this.accountHomes()];
    for (const home of [...homes, ...left]) this.keepAccountFolder(home);
    // Recorded now, even with none: from here on only the folders Harness Relay makes.
    if (first) this.saveAppSetting('account_folders', JSON.stringify([...this.accountFolderIds()]));
  }

  /** `makeAccountFolder()`, saying once a folder it could not make. */
  private keepAccountFolder(home: string): void {
    try {
      this.makeAccountFolder(home);
    } catch (err) {
      if (this.madeHomes.has(home)) return;
      this.madeHomes.add(home);
      console.warn(`[settings] could not create ${home}: ${(err as Error).message}`);
    }
  }

  private saveAccount(p: BuiltinProvider, a: AccountSettings): void {
    const position = this.accountList[p].indexOf(a);
    const limits = agentLimitsFor(p, a.defaultLimits);
    this.db
      .prepare(
        `INSERT INTO provider_accounts (id, provider, label, api_key, position, created_at, default_model, default_effort, default_limits, native_off, native_items, native_on)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET label = excluded.label, api_key = excluded.api_key, position = excluded.position,
           default_model = excluded.default_model, default_effort = excluded.default_effort, default_limits = excluded.default_limits,
           native_off = excluded.native_off, native_items = excluded.native_items, native_on = excluded.native_on`,
      )
      .run(
        a.id,
        p,
        a.label,
        this.keyInDb(p, a.id) ? a.apiKey : '',
        position < 0 ? 0 : position,
        Date.now(),
        a.defaultModel,
        a.defaultEffort,
        limits ? JSON.stringify(limits) : '',
        a.nativeOff.join(','),
        JSON.stringify(a.nativeItems),
        a.nativeOn.join(','),
      );
  }

  /**
   * Adds an account to a CLI, signed out and with no key; returns its id. The caller checks the
   * account limit (`RELAY_MAX_ACCOUNTS`, else 10). Its home starts empty, so it runs with the CLI's own defaults and leaves nothing out.
   */
  addAccount(p: BuiltinProvider, label: string): string {
    let id: string;
    do id = randomBytes(4).toString('hex');
    while (PROVIDERS.some((q) => this.accountList[q].some((a) => a.id === id)));
    const account: AccountSettings = { id, label: label.trim().slice(0, MAX_ACCOUNT_LABEL), apiKey: '', ...freshRun() };
    this.accountList[p].push(account);
    this.saveAccount(p, account);
    // Its folder, there before it signs in: kept from the runs that start from now on (`signInHomes()`).
    if (!isOpenProvider(p)) this.makeSignInHomes();
    return id;
  }

  /**
   * Renames an account, sets or removes its key, or changes its defaults or what its runs leave out
   * (empty `account`: the default one).
   */
  updateAccount(p: BuiltinProvider, account: string, u: ProviderAccountUpdate): void {
    if (!account) {
      const s = this.providers[p];
      if (u.label !== undefined) s.accountLabel = u.label.trim().slice(0, MAX_ACCOUNT_LABEL);
      if (u.apiKey !== undefined && API_KEY_ENV[p]) s.apiKey = this.storeKey(p, '', u.apiKey);
      applyRun(p, s, u);
      this.saveProvider(p);
      return;
    }
    const a = this.accountList[p].find((x) => x.id === account);
    if (!a) return;
    if (u.apiKey !== undefined && API_KEY_ENV[p]) a.apiKey = this.storeKey(p, account, u.apiKey);
    if (u.label !== undefined) a.label = u.label.trim().slice(0, MAX_ACCOUNT_LABEL);
    applyRun(p, a, u);
    this.saveAccount(p, a);
  }

  /**
   * Forgets an account other than the default one, with its key; returns its home, which the caller
   * deletes (its sign-in and the CLI's sessions are in it). Agents that named it use the default account.
   */
  removeAccount(p: BuiltinProvider, account: string): string | undefined {
    const a = this.accountList[p].find((x) => x.id === account);
    if (!a) return undefined;
    const home = this.accountHome(p, account);
    if (this.keyring && API_KEY_ENV[p]) {
      try {
        this.keyring.delete(keyName(p, account));
      } catch (err) {
        console.warn(
          `[settings] could not remove the ${p} API key of account ${account} from the credential store: ${(err as Error).message}`,
        );
      }
    }
    this.keysLeftInDb.delete(slot(p, account));
    this.accountList[p] = this.accountList[p].filter((x) => x !== a);
    this.db.prepare('DELETE FROM provider_accounts WHERE id = ?').run(account);
    this.accountList[p].forEach((x) => this.saveAccount(p, x));
    if (this.leadAgent.provider === p && this.leadAgent.account === account) this.setLead({ ...this.leadAgent, account: undefined });
    return home;
  }

  /**
   * Stores an account's key in the keyring when there is one (never falling back to the database
   * silently: the user is told and decides), and returns the key to keep in memory.
   */
  private storeKey(p: Provider, account: string, apiKey: string | null): string {
    const key = (apiKey ?? '').trim();
    if (this.keyring) {
      try {
        if (key) this.keyring.set(keyName(p, account), key);
        else this.keyring.delete(keyName(p, account));
      } catch (err) {
        throw new Error(t().keyringFailed((err as Error).message));
      }
      this.keysLeftInDb.delete(slot(p, account));
    }
    return key;
  }

  /** AgentsView's origin, e.g. http://127.0.0.1:8080; empty = off. */
  get agentsViewUrl(): string {
    return this.agentsView;
  }

  setAgentsViewUrl(url: string): void {
    this.agentsView = url;
    this.saveAppSetting('agentsview_url', url);
  }

  /** Where "Open AgentsView" goes (e.g. its Tailscale address); empty = `agentsViewUrl`. Only shown as a link. */
  get agentsViewLink(): string {
    return this.agentsViewLinkValue;
  }

  setAgentsViewLink(url: string): void {
    this.agentsViewLinkValue = url;
    this.saveAppSetting('agentsview_link', url);
  }

  /** Saved Tailscale `.ts.net` hostname from Setup (empty when unset or invalid). */
  get tailscaleHost(): string {
    return this.tailscaleHostValue;
  }

  setTailscaleHost(host: string): void {
    const clean = normalizeTsNetHost(host) ?? '';
    this.tailscaleHostValue = clean;
    this.saveAppSetting('tailscale_host', clean);
  }

  /**
   * The lead agent names each new conversation after its first message, in a few words, in place of
   * that message's first line (`AutoGrouper`): as Settings says, else as the environment does
   * (`CONFIG.chatTitles`, on unless `RELAY_CHAT_TITLES=off`).
   */
  get chatTitles(): boolean {
    const v = this.appSetting('chat_titles');
    return v === undefined ? CONFIG.chatTitles : v !== 'off';
  }

  setChatTitles(on: boolean): void {
    this.saveAppSetting('chat_titles', on ? 'on' : 'off');
  }

  /**
   * Chats open in focus reading (重點閱讀, `src/web/focus.ts`): each finished reply folded to its answer's opening,
   * the round's digest after it. As Settings says, else as the environment does (`CONFIG.focusReading`, on unless
   * `RELAY_FOCUS_READING=off`). A reading choice only: nothing an agent sees or does depends on it.
   */
  get focusReading(): boolean {
    const v = this.appSetting('focus_reading');
    return v === undefined ? CONFIG.focusReading : v !== 'off';
  }

  setFocusReading(on: boolean): void {
    this.saveAppSetting('focus_reading', on ? 'on' : 'off');
  }

  /**
   * Default technical explanation depth (`plain` | `balanced` | `technical`), overridden per project or
   * per conversation (`src/shared/communication.ts`). As Settings says, else `CONFIG.techDepth` (`plain`).
   */
  get techDepth(): TechDepth {
    const v = this.appSetting('tech_depth');
    return v === 'plain' || v === 'balanced' || v === 'technical' ? v : CONFIG.techDepth;
  }

  setTechDepth(depth: TechDepth): void {
    this.saveAppSetting('tech_depth', depth);
  }

  /**
   * AI collaboration coaching mode (`src/shared/coaching.ts`): 4-stage behavioral milestones,
   * real-work workflow playbooks, Lead Brief Coach clarifications, just-in-time workflow nudges,
   * and plain-language safety reassurance. As Settings says, else `CONFIG.coachingMode` (on unless
   * `RELAY_COACHING_MODE=off`).
   */
  get coachingMode(): boolean {
    const v = this.appSetting('coaching_mode');
    return v === undefined ? CONFIG.coachingMode : v !== 'off';
  }

  setCoachingMode(on: boolean): void {
    this.saveAppSetting('coaching_mode', on ? 'on' : 'off');
  }

  /**
   * Deterministic quiet runs and once-per-failure alert deduplication (`RELAY_QUIET_RUNS`, default on).
   * Turning off restores every `done` / `error` alert for system-triggered runs.
   */
  get quietRuns(): boolean {
    const v = this.appSetting('quiet_runs');
    return v === undefined ? CONFIG.quietRuns : v !== 'off';
  }

  setQuietRuns(on: boolean): void {
    this.saveAppSetting('quiet_runs', on ? 'on' : 'off');
  }

  /**
   * Show cartoon character avatars dressed for each member's role with a clickable role profile modal
   * (`src/shared/avatar.ts`, `src/web/avatars.ts`). As Settings says, else as the environment does
   * (`CONFIG.memberAvatars`, on unless `RELAY_MEMBER_AVATARS=off`). Purely visual: nothing an agent
   * sees or does depends on it.
   */
  get memberAvatars(): boolean {
    const v = this.appSetting('member_avatars');
    return v === undefined ? CONFIG.memberAvatars : v !== 'off';
  }

  setMemberAvatars(on: boolean): void {
    this.saveAppSetting('member_avatars', on ? 'on' : 'off');
  }

  /** The team checks new chats and automations start with (validated by the caller); none: undefined. */
  get checksDefault(): CheckList | undefined {
    const list = parseJson(this.appSetting('checks_default') ?? 'null') as CheckList | null;
    return list && typeof list === 'object' && !Array.isArray(list) ? list : undefined;
  }

  /** Keeps `list` as the default, or none (`undefined`). */
  setChecksDefault(list: CheckList | undefined): void {
    if (list) this.saveAppSetting('checks_default', JSON.stringify(list));
    else this.db.prepare("DELETE FROM app_settings WHERE key = 'checks_default'").run();
  }

  /** The agent that designs the team for auto-team conversations. */
  get lead(): LeadAgentSettings {
    return {
      ...this.leadAgent,
      ...(this.leadAgent.native
        ? {
            native: {
              nativeOff: [...this.leadAgent.native.nativeOff],
              nativeItems: Object.fromEntries(Object.entries(this.leadAgent.native.nativeItems).map(([k, ids]) => [k, [...(ids ?? [])]])),
              nativeOn: [...this.leadAgent.native.nativeOn],
            },
          }
        : {}),
    };
  }

  /** Optional per-LeadRunKind overrides (P1 B3). Unset kinds inherit `this.lead` — zero hardcoded defaults. */
  get leadByKind(): Partial<Record<LeadRunKind, LeadAgentSettings>> {
    const out: Partial<Record<LeadRunKind, LeadAgentSettings>> = {};
    for (const [k, v] of Object.entries(this.leadOverrides) as [LeadRunKind, LeadAgentSettings | undefined][]) {
      if (!v) continue;
      out[k] = {
        ...v,
        ...(v.native
          ? {
              native: {
                nativeOff: [...v.native.nativeOff],
                nativeItems: Object.fromEntries(Object.entries(v.native.nativeItems).map(([nk, ids]) => [nk, [...(ids ?? [])]])),
                nativeOn: [...v.native.nativeOn],
              },
            }
          : {}),
      };
    }
    return out;
  }

  /** Effective lead settings for a specific background/lead run kind: explicit override if set, else global `lead`. */
  leadFor(kind: LeadRunKind): LeadAgentSettings {
    const o = this.leadOverrides[kind];
    if (!o) return this.lead;
    return {
      ...o,
      ...(o.native
        ? {
            native: {
              nativeOff: [...o.native.nativeOff],
              nativeItems: Object.fromEntries(Object.entries(o.native.nativeItems).map(([nk, ids]) => [nk, [...(ids ?? [])]])),
              nativeOn: [...o.native.nativeOn],
            },
          }
        : {}),
    };
  }

  /** Update per-LeadRunKind overrides (`null` removes an override so it inherits the global lead). */
  setLeadByKind(patch: Partial<Record<LeadRunKind, LeadAgentSettings | null>>): void {
    for (const [k, v] of Object.entries(patch) as [LeadRunKind, LeadAgentSettings | null | undefined][]) {
      if (!(LEAD_RUN_KINDS as readonly string[]).includes(k)) continue;
      if (v === null) {
        delete this.leadOverrides[k];
      } else if (v) {
        const native = isBuiltinProvider(v.provider) ? leadNativeFor(v.provider, v.native) : undefined;
        this.leadOverrides[k] = {
          provider: v.provider,
          model: v.model?.trim() || undefined,
          effort: v.effort?.trim() || undefined,
          account: v.account && this.hasAccount(v.provider, v.account) ? v.account : undefined,
          ...(native ? { native } : {}),
        };
      }
    }
    if (Object.keys(this.leadOverrides).length) {
      this.saveAppSetting('lead_by_kind', JSON.stringify(this.leadOverrides));
    } else {
      this.db.prepare("DELETE FROM app_settings WHERE key = 'lead_by_kind'").run();
    }
  }

  private leadListeners: Array<() => void> = [];

  /** Subscribe to changes to the configured lead member (`setLead()`). Returns an unsubscribe callback. */
  onLeadChange(fn: () => void): () => void {
    this.leadListeners.push(fn);
    return () => {
      const i = this.leadListeners.indexOf(fn);
      if (i >= 0) this.leadListeners.splice(i, 1);
    };
  }

  /** Whether a lead member was saved, by the user or adopted (`adoptFirstLead()`): it is never changed then. */
  get leadChosen(): boolean {
    return this.leadSaved;
  }

  setLead(lead: LeadAgentSettings): void {
    const native = leadNativeFor(lead.provider, lead.native);
    this.leadAgent = {
      provider: lead.provider,
      model: lead.model?.trim() || undefined,
      effort: lead.effort?.trim() || undefined,
      account: lead.account && this.hasAccount(lead.provider, lead.account) ? lead.account : undefined,
      ...(native ? { native } : {}),
    };
    this.leadSaved = true;
    this.db
      .prepare("INSERT INTO app_settings (key, value) VALUES ('lead_agent', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(this.leadAgent));
    for (const fn of [...this.leadListeners]) fn();
  }

  /**
   * When no lead member has been saved yet (fresh installation), adopts the first ready member as the
   * lead so adding a non-Claude CLI or open-source member first works immediately without a warning.
   * Persists the choice once adopted so later installations never switch the lead unexpectedly.
   * Never a member whose read-only runs, which are all the lead's, are refused here (`canLead`:
   * `ProviderService.statusAll()` leaves out each open agent `belowFullAccessRefusal()` refuses).
   */
  adoptFirstLead(statuses: readonly ProviderStatus[], canLead: (p: Provider) => boolean = () => true): boolean {
    if (this.leadSaved) return false;
    const readyOf = (s: ProviderStatus): { ready: boolean; account?: string } => {
      if (s.paused || this.isProviderPaused(s.provider) || !s.installed || s.tooOld || !canLead(s.provider)) return { ready: false };
      if (isOpenProvider(s.provider)) return { ready: s.auth.loggedIn === true };
      const acc = s.accounts.find((a) => a.auth.loggedIn || a.usingStoredApiKey);
      return acc ? { ready: true, account: acc.id || undefined } : { ready: false };
    };
    const current = statuses.find((s) => s.provider === this.leadAgent.provider);
    if (current) {
      const cur = readyOf(current);
      if (cur.ready) {
        this.setLead({ provider: current.provider, ...(cur.account ? { account: cur.account } : {}) });
        return true;
      }
    }
    for (const s of statuses) {
      const r = readyOf(s);
      if (r.ready) {
        this.setLead({ provider: s.provider, ...(r.account ? { account: r.account } : {}) });
        return true;
      }
    }
    return false;
  }

  private static readonly DECISION_KEY_SLOT = 'labs:decision:apiKey';

  private readDecisionKey(saved: Partial<DecisionModelSettings> | undefined): string | undefined {
    if (!saved || saved.backend !== 'systemone') return undefined;
    if (this.keyring) {
      try {
        return this.keyring.get(SettingsStore.DECISION_KEY_SLOT) || undefined;
      } catch {
        return undefined;
      }
    }
    return saved.apiKey || undefined;
  }

  private sameOrigin(a: string | undefined, b: string | undefined): boolean {
    if (!a || !b) return false;
    try {
      return new URL(a).origin === new URL(b).origin;
    } catch {
      return false;
    }
  }

  private resolveDecisionForSave(next: DecisionModelSettings, prev: DecisionModelSettings | undefined): DecisionModelSettings {
    if (next.backend !== 'systemone') {
      if (this.keyring) {
        try {
          this.keyring.delete(SettingsStore.DECISION_KEY_SLOT);
        } catch {
          /* ignore */
        }
      }
      const { apiKey: _drop, ...rest } = next;
      return rest;
    }
    let effectiveKey: string | undefined;
    if (next.apiKey === '') {
      effectiveKey = undefined;
    } else if (next.apiKey !== undefined) {
      effectiveKey = next.apiKey;
    } else if (this.sameOrigin(prev?.url, next.url)) {
      effectiveKey = prev?.apiKey;
    }
    const { apiKey: _drop, ...withoutKey } = next;
    if (this.keyring) {
      if (effectiveKey) this.keyring.set(SettingsStore.DECISION_KEY_SLOT, effectiveKey);
      else {
        try {
          this.keyring.delete(SettingsStore.DECISION_KEY_SLOT);
        } catch {
          /* ignore */
        }
      }
      return withoutKey;
    }
    return effectiveKey ? { ...withoutKey, apiKey: effectiveKey } : withoutKey;
  }

  /**
   * Settings → Advanced → Labs: the mode saved there; until it is changed there, the environment's (`RELAY_RLM`,
   * else `RELAY_RUN_CODE`); else off. Also returns the optional saved decision model settings.
   */
  labs(env: Pick<ServerConfig, 'runCode' | 'rlmModel'> = CONFIG): LabSettings & { source: 'saved' | 'env' | 'default' } {
    const saved = parseJson(this.appSetting('labs') ?? 'null') as Partial<LabSettings> | null;
    const rawDecision =
      saved?.decision && (DECISION_BACKENDS as readonly unknown[]).includes(saved.decision.backend) ? saved.decision : undefined;
    const decisionKey = this.readDecisionKey(rawDecision);
    const decision = rawDecision
      ? (() => {
          const { apiKey: _k, ...rest } = rawDecision;
          return decisionKey ? { ...rest, apiKey: decisionKey } : rest;
        })()
      : undefined;
    const proactive =
      saved?.proactive && (PROACTIVE_MODES as readonly unknown[]).includes(saved.proactive.mode)
        ? { ...defaultProactiveSettings(), ...saved.proactive }
        : undefined;
    if (saved && (LAB_MODES as readonly unknown[]).includes(saved.mode) && (saved.mode !== 'rlm' || typeof saved.rlmModel === 'string'))
      return {
        mode: saved.mode!,
        ...(saved.mode === 'rlm' ? { rlmModel: saved.rlmModel } : {}),
        ...(decision ? { decision } : {}),
        ...(proactive ? { proactive } : {}),
        source: 'saved',
      };
    if (env.rlmModel)
      return { mode: 'rlm', rlmModel: env.rlmModel, ...(decision ? { decision } : {}), ...(proactive ? { proactive } : {}), source: 'env' };
    if (env.runCode) return { mode: 'code', ...(decision ? { decision } : {}), ...(proactive ? { proactive } : {}), source: 'env' };
    return { mode: 'off', ...(decision ? { decision } : {}), ...(proactive ? { proactive } : {}), source: 'default' };
  }

  /** Proactive assistant settings as saved in Labs, or default (`mode: 'off'`) when unset. */
  proactive(): ProactiveSettings {
    return this.labs().proactive ?? defaultProactiveSettings();
  }

  /** Updates only the Labs proactive settings without clobbering `mode` or `decision`. */
  setProactive(next: ProactiveSettings): void {
    const raw = parseJson(this.appSetting('labs') ?? 'null') as Partial<LabSettings> | null;
    const prevDecision = this.labs().decision;
    const storedDecision = prevDecision ? this.resolveDecisionForSave(prevDecision, prevDecision) : undefined;
    const base =
      raw && (LAB_MODES as readonly unknown[]).includes(raw.mode)
        ? { mode: raw.mode, ...(raw.mode === 'rlm' && raw.rlmModel ? { rlmModel: raw.rlmModel } : {}) }
        : {};
    this.saveAppSetting(
      'labs',
      JSON.stringify({
        ...base,
        ...(storedDecision ? { decision: storedDecision } : {}),
        proactive: next,
      }),
    );
  }

  /** Decision model settings as saved in Labs, or undefined when off / unset. */
  decisionModel(): DecisionModelSettings | undefined {
    const d = this.labs().decision;
    return d && d.backend !== 'off' ? d : undefined;
  }

  /** Decision model settings with any SystemOne API key masked for the browser. */
  decisionModelView(): DecisionModelView | undefined {
    const d = this.labs().decision;
    if (!d) return undefined;
    const { apiKey, ...rest } = d;
    return apiKey ? { ...rest, apiKeyMasked: maskSecret(apiKey) } : rest;
  }

  /** Updates only the Labs decision model settings without clobbering a `mode` inherited from env or `proactive`. */
  setDecision(next: DecisionModelSettings): void {
    const raw = parseJson(this.appSetting('labs') ?? 'null') as Partial<LabSettings> | null;
    const prev = this.labs().decision;
    const prevProactive = this.labs().proactive;
    const storedDecision = this.resolveDecisionForSave(next, prev);
    const base =
      raw && (LAB_MODES as readonly unknown[]).includes(raw.mode)
        ? { mode: raw.mode, ...(raw.mode === 'rlm' && raw.rlmModel ? { rlmModel: raw.rlmModel } : {}) }
        : {};
    this.saveAppSetting(
      'labs',
      JSON.stringify({
        ...base,
        decision: storedDecision,
        ...(prevProactive ? { proactive: prevProactive } : {}),
      }),
    );
  }

  /** Keeps Settings → Advanced → Labs' mode (validated by the caller: `validLabs()`), over the environment's from now on. */
  setLabs(labs: LabSettings): void {
    const prev = this.labs().decision;
    const prevProactive = this.labs().proactive;
    const storedDecision =
      labs.decision !== undefined
        ? this.resolveDecisionForSave(labs.decision, prev)
        : prev
          ? this.resolveDecisionForSave(prev, prev)
          : undefined;
    const storedProactive = labs.proactive !== undefined ? labs.proactive : prevProactive;
    this.saveAppSetting(
      'labs',
      JSON.stringify({
        mode: labs.mode,
        ...(labs.mode === 'rlm' ? { rlmModel: labs.rlmModel } : {}),
        ...(storedDecision ? { decision: storedDecision } : {}),
        ...(storedProactive ? { proactive: storedProactive } : {}),
      }),
    );
  }

  /**
   * Settings → Tools → Tool library → Background jobs (`src/server/jobs.ts`): whether members of a chat that
   * may edit files can start them. On by default: a choice saved there, off included, stays; until then the
   * environment's (`RELAY_BACKGROUND_JOBS=off`, `CONFIG.backgroundJobs`).
   */
  jobsOn(byDefault: boolean = CONFIG.backgroundJobs): boolean {
    return this.jobs(byDefault).on;
  }

  /** The background jobs' switch and where it comes from: saved in Settings, the environment's off, or the default (on). */
  jobs(byDefault: boolean = CONFIG.backgroundJobs): { on: boolean; source: 'saved' | 'env' | 'default' } {
    const saved = this.appSetting('background_jobs');
    if (saved === 'on' || saved === 'off') return { on: saved === 'on', source: 'saved' };
    return byDefault ? { on: true, source: 'default' } : { on: false, source: 'env' };
  }

  /** Keeps the background jobs' switch, over the environment's from now on. */
  setJobs(on: boolean): void {
    this.saveAppSetting('background_jobs', on ? 'on' : 'off');
  }

  /**
   * Settings → Tools → Tool library → Interactive replies (`src/shared/ui.ts`): whether members may
   * return declarative native UI cards (`relay-ui`) and sandboxed canvases (`relay-html`). On by default:
   * a saved choice stays; until then the environment's (`RELAY_GENERATIVE_UI=off`, `CONFIG.generativeUi`).
   */
  generativeUiOn(byDefault: boolean = CONFIG.generativeUi): boolean {
    return this.generativeUi(byDefault).on;
  }

  /** The interactive replies switch and where it comes from: saved in Settings, env off, or default (on). */
  generativeUi(byDefault: boolean = CONFIG.generativeUi): { on: boolean; source: 'saved' | 'env' | 'default' } {
    const saved = this.appSetting('generative_ui');
    if (saved === 'on' || saved === 'off') return { on: saved === 'on', source: 'saved' };
    return byDefault ? { on: true, source: 'default' } : { on: false, source: 'env' };
  }

  /** Keeps the interactive replies switch, over the environment's from now on. */
  setGenerativeUi(on: boolean): void {
    this.saveAppSetting('generative_ui', on ? 'on' : 'off');
  }

  /**
   * Settings → Tools → Tool library → Token cost optimization:
   * loopback tool-output compaction proxy (`costProxy`, default `'medium'`) and read-only SQLite
   * `workspace_index` gateway tool (`workspaceIndex`, default `true`, min files default `10`).
   * Saved choices in `app_settings` win over startup environment variables (`CONFIG`), which win over defaults.
   */
  costOptimization(
    defaults: {
      costProxy: CostProxyLevel;
      workspaceIndex: boolean;
      workspaceIndexMinFiles: number;
      workspaceIndexMaxFileKb: number;
      workspaceIndexMaxFiles: number;
    } = {
      costProxy: CONFIG.costProxy,
      workspaceIndex: CONFIG.workspaceIndex,
      workspaceIndexMinFiles: CONFIG.workspaceIndexMinFiles,
      workspaceIndexMaxFileKb: CONFIG.workspaceIndexMaxFileKb,
      workspaceIndexMaxFiles: CONFIG.workspaceIndexMaxFiles,
    },
  ): CostOptimizationSettingsView {
    const savedProxy = this.appSetting('cost_proxy');
    let costProxy: CostProxyLevel;
    let costProxySource: 'saved' | 'env' | 'default';
    if (savedProxy === 'off' || savedProxy === 'light' || savedProxy === 'medium' || savedProxy === 'heavy') {
      costProxy = savedProxy;
      costProxySource = 'saved';
    } else {
      costProxy = defaults.costProxy;
      costProxySource = defaults.costProxy === 'medium' ? 'default' : 'env';
    }

    const savedIndex = this.appSetting('workspace_index');
    let workspaceIndex: boolean;
    let workspaceIndexSource: 'saved' | 'env' | 'default';
    if (savedIndex === 'on' || savedIndex === 'off') {
      workspaceIndex = savedIndex === 'on';
      workspaceIndexSource = 'saved';
    } else {
      workspaceIndex = defaults.workspaceIndex;
      workspaceIndexSource = defaults.workspaceIndex ? 'default' : 'env';
    }

    const savedInt = (key: string, min: number, max: number, fallback: number): number => {
      const raw = this.appSetting(key);
      const n = raw !== undefined ? Number(raw) : NaN;
      return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
    };

    const workspaceIndexMinFiles = savedInt('workspace_index_min_files', 0, 100_000, defaults.workspaceIndexMinFiles);
    const workspaceIndexMaxFileKb = savedInt('workspace_index_max_file_kb', 64, 20_480, defaults.workspaceIndexMaxFileKb);
    const workspaceIndexMaxFiles = savedInt('workspace_index_max_files', 100, 200_000, defaults.workspaceIndexMaxFiles);

    return {
      costProxy,
      costProxySource,
      workspaceIndex,
      workspaceIndexSource,
      workspaceIndexMinFiles,
      workspaceIndexMaxFileKb,
      workspaceIndexMaxFiles,
    };
  }

  /** Saves Token cost optimization preferences in `app_settings`, taking effect from the next turn. */
  setCostOptimization(u: CostOptimizationUpdate): void {
    if (u.costProxy !== undefined) this.saveAppSetting('cost_proxy', u.costProxy);
    if (u.workspaceIndex !== undefined) this.saveAppSetting('workspace_index', u.workspaceIndex ? 'on' : 'off');
    if (u.workspaceIndexMinFiles !== undefined) this.saveAppSetting('workspace_index_min_files', String(u.workspaceIndexMinFiles));
    if (u.workspaceIndexMaxFileKb !== undefined) this.saveAppSetting('workspace_index_max_file_kb', String(u.workspaceIndexMaxFileKb));
    if (u.workspaceIndexMaxFiles !== undefined) this.saveAppSetting('workspace_index_max_files', String(u.workspaceIndexMaxFiles));
  }

  /** Saved runtime limit overrides from `app_settings` (`limits`), keeping only valid in-range integers. */
  private savedLimits(): Partial<ServerLimits> {
    const rawStr = this.appSetting('limits');
    if (this.savedLimitsParsed !== undefined && rawStr === this.savedLimitsRaw) return this.savedLimitsParsed;
    const raw = parseJson(rawStr ?? 'null');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      this.savedLimitsRaw = rawStr;
      return (this.savedLimitsParsed = {});
    }
    const out: Partial<ServerLimits> = {};
    for (const key of SERVER_LIMIT_KEYS) {
      const v = (raw as Record<string, unknown>)[key];
      const spec = SERVER_LIMIT_SPECS[key];
      if (typeof v === 'number' && Number.isSafeInteger(v) && v >= spec.min && v <= spec.max) out[key] = v;
    }
    this.savedLimitsRaw = rawStr;
    return (this.savedLimitsParsed = out);
  }

  /**
   * Effective runtime limits: saved overrides in Settings → Advanced → Runtime limits win over startup
   * environment variables (`CONFIG`), which win over `DEFAULT_LIMITS`.
   */
  limits(env: ServerLimits = CONFIG): ServerLimits {
    return { ...limitsOf(env), ...this.savedLimits() };
  }

  /** Effective runtime limits with their saved overrides, startup env values and source per key. */
  limitsView(envConfig: ServerLimits = CONFIG, envSet: Partial<ServerLimits> = ENV_LIMITS): LimitsSettingsView {
    const saved = this.savedLimits();
    const effective: ServerLimits = { ...limitsOf(envConfig), ...saved };
    const env: Partial<ServerLimits> = {};
    const sources = {} as Record<ServerLimitKey, LimitSource>;
    for (const key of SERVER_LIMIT_KEYS) {
      if (envSet[key] !== undefined) env[key] = envSet[key];
      sources[key] = saved[key] !== undefined ? 'saved' : envSet[key] !== undefined ? 'env' : 'default';
    }
    return { effective, saved, env, sources };
  }

  /**
   * Validates and applies a patch of runtime limits (`number` saves an override, `null` clears it back to env/default).
   * Returns `{ error }` on invalid input or cross-limit conflict without modifying stored values.
   */
  setLimits(
    patch: Record<string, unknown>,
    envConfig: ServerLimits = CONFIG,
    envSet: Partial<ServerLimits> = ENV_LIMITS,
  ): LimitsSettingsView | { error: string } {
    const nextSaved: Partial<ServerLimits> = { ...this.savedLimits() };
    for (const [key, raw] of Object.entries(patch)) {
      if (!(SERVER_LIMIT_KEYS as readonly string[]).includes(key)) return { error: t().limitUnknown(key) };
      const k = key as ServerLimitKey;
      if (raw === null) {
        delete nextSaved[k];
        continue;
      }
      const spec = SERVER_LIMIT_SPECS[k];
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < spec.min || raw > spec.max) {
        return { error: t().limitInvalid(spec.env, spec.min, spec.max) };
      }
      nextSaved[k] = raw;
    }
    const nextEffective: ServerLimits = { ...limitsOf(envConfig), ...nextSaved };
    if (nextEffective.jobsPerChat > nextEffective.jobsRunning) {
      return { error: t().limitJobsPerChatExceedsRunning(nextEffective.jobsPerChat, nextEffective.jobsRunning) };
    }
    if (nextSaved.maxAutoTeamAgents !== undefined && nextEffective.maxAutoTeamAgents > nextEffective.maxTeamAgents) {
      return { error: t().limitAutoTeamExceedsTeam(nextEffective.maxAutoTeamAgents, nextEffective.maxTeamAgents) };
    }
    if (
      nextEffective.expectReplyReminderHours > 0 &&
      nextEffective.expectReplyTimeoutHours > 0 &&
      nextEffective.expectReplyTimeoutHours <= nextEffective.expectReplyReminderHours
    ) {
      return {
        error: t().limitReplyTimeoutNotAfterReminder(nextEffective.expectReplyTimeoutHours, nextEffective.expectReplyReminderHours),
      };
    }
    if (Object.keys(nextSaved).length === 0) this.db.prepare("DELETE FROM app_settings WHERE key = 'limits'").run();
    else this.saveAppSetting('limits', JSON.stringify(nextSaved));
    return this.limitsView(envConfig, envSet);
  }

  /** Saved remote preview domain from `app_settings` (`preview_domain`), failing closed on invalid values. */
  private savedPreviewDomain(): string | undefined {
    const raw = this.appSetting('preview_domain');
    if (typeof raw !== 'string') return undefined;
    const checked = validatePreviewDomainSyntax(raw);
    return checked.ok ? checked.domain : undefined;
  }

  /**
   * Effective remote preview domain: saved override in Settings → Advanced → Remote app previews wins over
   * startup `RELAY_PREVIEW_DOMAIN` (`CONFIG.previewDomain`), failing closed when neither is valid.
   */
  previewDomain(envDomain: string | undefined = CONFIG.previewDomain): string | undefined {
    return resolvePreviewDomain(this.savedPreviewDomain(), envDomain).effective;
  }

  /** Effective remote preview domain with its saved override, startup env value, and source. */
  previewDomainView(envDomain: string | undefined = CONFIG.previewDomain): PreviewDomainSettingsView {
    const saved = this.savedPreviewDomain();
    const envCheck = typeof envDomain === 'string' ? validatePreviewDomainSyntax(envDomain) : undefined;
    const env = envCheck?.ok ? envCheck.domain : undefined;
    const resolved = resolvePreviewDomain(saved, env);
    return {
      ...(resolved.effective ? { effective: resolved.effective } : {}),
      ...(saved ? { saved } : {}),
      ...(env ? { env } : {}),
      source: resolved.source,
    };
  }

  /**
   * Validates and saves (or clears, with `null` / empty string) the remote preview domain in `app_settings`.
   * Rejects invalid DNS syntax, `.localhost`, and any domain sharing a site with a non-local `parentHost`
   * without modifying stored values.
   */
  setPreviewDomain(
    raw: unknown,
    opts: { envDomain?: string; parentHost?: string; parentHosts?: readonly string[] } = {},
  ): PreviewDomainSettingsView | { error: string } {
    const envDomain = opts.envDomain !== undefined ? opts.envDomain : CONFIG.previewDomain;
    if (raw === null || (typeof raw === 'string' && raw.trim() === '')) {
      this.db.prepare("DELETE FROM app_settings WHERE key = 'preview_domain'").run();
      return this.previewDomainView(envDomain);
    }
    if (typeof raw !== 'string') return { error: t().previewDomainInvalid };
    const hosts = [opts.parentHost, ...(opts.parentHosts ?? [])].filter((h): h is string => Boolean(h));
    let checked = validatePreviewDomain(raw, hosts[0]);
    for (let i = 1; checked.ok && i < hosts.length; i++) {
      checked = validatePreviewDomain(raw, hosts[i]);
    }
    if (!checked.ok) {
      if (checked.error === 'localhost') return { error: t().previewDomainLocalhost };
      if (checked.error === 'same-site') return { error: t().previewDomainSameSite };
      return { error: t().previewDomainInvalid };
    }
    this.saveAppSetting('preview_domain', checked.domain);
    return this.previewDomainView(envDomain);
  }

  /** Voice input settings. */
  get voice(): VoiceSettings {
    return { ...this.voiceSettings };
  }

  setVoice(update: Partial<VoiceSettings>): void {
    const next = { ...this.voiceSettings };
    if (update.mode !== undefined) next.mode = update.mode;
    if (update.cloudBackend !== undefined) next.cloudBackend = update.cloudBackend.trim() || 'openai';
    if (update.cloudModel !== undefined) next.cloudModel = update.cloudModel.trim();
    if (update.cloudApi !== undefined) next.cloudApi = update.cloudApi;
    if (update.model !== undefined) next.model = update.model;
    if (update.language !== undefined) next.language = update.language;
    if (update.bin !== undefined) next.bin = update.bin.trim();
    if (update.diarization !== undefined) next.diarization = Boolean(update.diarization);
    this.voiceSettings = next;
    this.db
      .prepare("INSERT INTO app_settings (key, value) VALUES ('voice', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(next));
  }

  /** Voice output (TTS) settings. */
  get tts(): TtsSettings {
    return { ...this.ttsSettings };
  }

  setTts(update: Partial<TtsSettings>): void {
    const next = { ...this.ttsSettings };
    if (update.mode !== undefined) next.mode = update.mode;
    if (update.speechDepth !== undefined) next.speechDepth = update.speechDepth;
    if (update.autoRead !== undefined) next.autoRead = Boolean(update.autoRead);
    if (update.streamRead !== undefined) next.streamRead = Boolean(update.streamRead);
    if (update.rate !== undefined && Number.isFinite(update.rate)) next.rate = Math.max(0.5, Math.min(2, update.rate));
    if (update.distinctVoices !== undefined) next.distinctVoices = Boolean(update.distinctVoices);
    if (update.speakerCue !== undefined) next.speakerCue = Boolean(update.speakerCue);
    if (update.cloudBackend !== undefined) next.cloudBackend = update.cloudBackend.trim() || 'openai';
    if (update.cloudModel !== undefined) next.cloudModel = update.cloudModel.trim();
    if (update.cloudVoice !== undefined) next.cloudVoice = update.cloudVoice.trim() || TTS_OPENAI_VOICES[0];
    if (update.localModel !== undefined) next.localModel = update.localModel;
    if (update.localGpuModel !== undefined) next.localGpuModel = update.localGpuModel;
    if (update.localBackend !== undefined) next.localBackend = update.localBackend;
    if (update.localBin !== undefined) next.localBin = update.localBin.trim();
    if (update.localRefVoiceText !== undefined) next.localRefVoiceText = update.localRefVoiceText.trim().slice(0, 300);
    if (update.briefingModel !== undefined) next.briefingModel = update.briefingModel.trim();
    this.ttsSettings = next;
    this.db
      .prepare("INSERT INTO app_settings (key, value) VALUES ('tts', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(next));
  }

  private saveProvider(p: BuiltinProvider): void {
    const s = this.providers[p];
    const limits = agentLimitsFor(p, s.defaultLimits);
    this.db
      .prepare(
        `INSERT INTO provider_settings (provider, bin, api_key, account_label, default_model, default_effort, default_limits, native_off, native_items, native_on, sandbox_terminal, paused)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider) DO UPDATE SET
           bin = excluded.bin, api_key = excluded.api_key, account_label = excluded.account_label,
           default_model = excluded.default_model, default_effort = excluded.default_effort, default_limits = excluded.default_limits,
           native_off = excluded.native_off, native_items = excluded.native_items, native_on = excluded.native_on,
           sandbox_terminal = excluded.sandbox_terminal, paused = excluded.paused`,
      )
      .run(
        p,
        s.bin,
        this.keyInDb(p) ? s.apiKey : '',
        s.accountLabel,
        s.defaultModel,
        s.defaultEffort,
        limits ? JSON.stringify(limits) : '',
        s.nativeOff.join(','),
        JSON.stringify(s.nativeItems),
        s.nativeOn.join(','),
        s.sandboxTerminal ? 1 : 0,
        s.paused ? 1 : 0,
      );
  }

  /** Whether this added member (built-in CLI, open agent, or custom ACP harness) is paused in Settings → Members. */
  isProviderPaused(p: Provider): boolean {
    if (isCustomAcpProvider(p)) return Boolean(this.customAcp.get(customAcpSlug(p))?.paused);
    if (isBuiltinProvider(p)) return Boolean(this.providers[p].paused);
    return false;
  }

  bin(p: Provider): string {
    if (isCustomAcpProvider(p)) return this.customAcp.get(customAcpSlug(p))?.bin ?? '';
    return this.providers[p].bin.trim() || DEFAULT_BIN[p];
  }

  /** The executable path set for the CLI (by the user, or by an install from Settings); empty = none, its name on the PATH. */
  customBin(p: Provider): string {
    if (isCustomAcpProvider(p)) return this.customAcp.get(customAcpSlug(p))?.bin ?? '';
    return this.providers[p].bin.trim();
  }

  /**
   * How a run as `account` goes (empty or one the CLI does not have, such as one removed since: the
   * default account, as `env()` does).
   */
  private run(p: BuiltinProvider, account?: string): AccountRunSettings {
    const id = this.resolveAccount(p, account);
    return (id && this.accountList[p].find((a) => a.id === id)) || this.providers[p];
  }

  /**
   * The model an agent of this account runs when it names none; empty = the CLI's own default. For
   * Antigravity, which runs on Google's own models only (`googleOwnModel`), a default saved for another
   * maker's model (one a Google AI plan listed before that rule) is left for agy's own default.
   */
  defaultModel(p: Provider, account?: string): string {
    if (isCustomAcpProvider(p)) return this.customAcp.get(customAcpSlug(p))?.defaultModel?.trim() ?? '';
    const model = this.run(p, account).defaultModel.trim();
    return p === 'antigravity' && model && !googleOwnModel(model) ? '' : model;
  }

  /** The effort an agent of this account runs with when it names none; empty = the CLI's own default. */
  defaultEffort(p: Provider, account?: string): string {
    if (isCustomAcpProvider(p)) return this.customAcp.get(customAcpSlug(p))?.defaultEffort?.trim() ?? '';
    return this.run(p, account).defaultEffort.trim();
  }

  /** Default per-member limit (`AGENT_LIMITS`) for this account when a member sets none of its own; undefined = none. */
  defaultLimits(p: Provider, account?: string): AgentLimits | undefined {
    if (!isBuiltinProvider(p)) return undefined;
    return agentLimitsFor(p, this.run(p, account).defaultLimits);
  }

  /** What this CLI loads by itself in the account's home that Harness Relay's runs leave out. */
  nativeOff(p: Provider, account?: string): NativePart[] {
    if (!isBuiltinProvider(p)) return [];
    return [...this.run(p, account).nativeOff];
  }

  /** Single items of what this CLI loads by itself in the account's home that Harness Relay's runs leave out. */
  nativeItems(p: Provider, account?: string): NativeItemsOff {
    if (!isBuiltinProvider(p)) return {};
    return Object.fromEntries(Object.entries(this.run(p, account).nativeItems).map(([kind, ids]) => [kind, [...(ids ?? [])]]));
  }

  /**
   * What one run of this CLI as the account leaves out and turns on, at the run's permission: the
   * account's choices, with the subagents of the CLIs that have them at full access only left out below
   * it (`runNativeOff`). Never reads the lead member's custom config (`lead.native`).
   */
  runNative(
    p: Provider,
    account: string | undefined,
    permission: Permission,
  ): { nativeOff: NativePart[]; nativeItems: NativeItemsOff; nativeOn: NativeOnPart[] } {
    return {
      nativeOff: runNativeOff(p, permission, this.nativeOff(p, account)),
      nativeItems: this.nativeItems(p, account),
      nativeOn: runNativeOn(p, permission, this.nativeOn(p, account)),
    };
  }

  /**
   * What one run of the lead member leaves out and turns on, by what it does (`LeadRunKind`): its own custom
   * config when set (`lead.native`), else its chosen account's (`runNative()`), with `permission` enforced
   * (read-only for its background runs). A run that reads beyond its chat (`leadRunForcedAllOff()`) leaves out
   * every supported part whatever it says, and every run but a built-in skill's turn (`leadRunMayTurnOn()`) turns
   * nothing on. Lead runs only; team members use `runNative()`.
   */
  leadRunNative(
    lead: LeadAgentSettings,
    kind: LeadRunKind,
    permission: Permission = 'read-only',
  ): { nativeOff: NativePart[]; nativeItems: NativeItemsOff; nativeOn: NativeOnPart[] } {
    const accountNative: LeadNativeConfig = {
      nativeOff: this.nativeOff(lead.provider, lead.account),
      nativeItems: this.nativeItems(lead.provider, lead.account),
      nativeOn: this.nativeOn(lead.provider, lead.account),
    };
    const run = resolveLeadNative(lead.provider, permission, accountNative, lead.native, leadRunForcedAllOff(kind));
    return leadRunMayTurnOn(kind) ? run : { ...run, nativeOn: [] };
  }

  /**
   * A built-in skill's turn as the lead member (`LEAD_SKILL_AGENT_ID`), on the CLI and account that turn runs as
   * now, which a failed model may have moved: the lead member's own config while the lead is still on that CLI,
   * else that account's choices; never the account the lead was set to, nor another CLI's config.
   */
  leadSkillNative(
    provider: Provider,
    account: string | undefined,
    permission: Permission,
  ): { nativeOff: NativePart[]; nativeItems: NativeItemsOff; nativeOn: NativeOnPart[] } {
    const lead = this.leadAgent;
    return this.leadRunNative(
      { provider, account, ...(lead.provider === provider && lead.native ? { native: lead.native } : {}) },
      'doctor',
      permission,
    );
  }

  /** What Harness Relay's runs of this CLI as the account turn on that they otherwise leave off (`NATIVE_ON_SUPPORT`). */
  nativeOn(p: Provider, account?: string): NativeOnPart[] {
    if (!isBuiltinProvider(p)) return [];
    return [...this.run(p, account).nativeOn];
  }

  /** Whether the user lets this CLI's commands use a terminal in the relay sandbox (`ProviderSettingsView.sandboxTerminal`). */
  sandboxTerminal(p: Provider): boolean {
    if (!isBuiltinProvider(p)) return false;
    return this.providers[p].sandboxTerminal;
  }

  /** Whether Harness Relay keeps an API key for the account (empty: the default one) and gives it to the CLI. */
  hasStoredApiKey(p: Provider, account = ''): boolean {
    if (!isBuiltinProvider(p)) return false;
    return Boolean(API_KEY_ENV[p] && this.apiKey(p, account));
  }

  private apiKey(p: BuiltinProvider, account: string): string {
    const id = this.resolveAccount(p, account);
    return id ? (this.accountList[p].find((a) => a.id === id)?.apiKey ?? '') : this.providers[p].apiKey;
  }

  get defaultCwd(): string {
    return this.cwd;
  }

  /** The default's other working directories, after `defaultCwd`. */
  get defaultExtraCwds(): string[] {
    return [...this.extraCwds];
  }

  /** The default working directories, `cwd` first (`extraCwds` absent: none besides it). */
  setDefaultCwd(cwd: string, extraCwds: string[] = []): void {
    this.cwd = cwd;
    this.extraCwds = [...extraCwds];
    transaction(this.db, () => {
      this.db
        .prepare("INSERT INTO app_settings (key, value) VALUES ('default_cwd', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(cwd);
      this.saveAppSetting('default_extra_cwds', JSON.stringify(this.extraCwds));
    });
  }

  /** What a CLI has once for all its accounts (and the default account's key); the rest is `updateAccount`. */
  update(p: BuiltinProvider, u: ProviderSettingsUpdate): void {
    const s = this.providers[p];
    if (u.apiKey !== undefined && API_KEY_ENV[p]) s.apiKey = this.storeKey(p, '', u.apiKey);
    if (u.bin !== undefined) s.bin = u.bin.trim();
    if (u.sandboxTerminal !== undefined) s.sandboxTerminal = SANDBOX_TERMINAL_SUPPORT.includes(p) && u.sandboxTerminal;
    if (u.paused !== undefined) s.paused = Boolean(u.paused);
    transaction(this.db, () => {
      this.saveProvider(p);
      if (u.passEnv !== undefined && !isOpenProvider(p)) this.setPassEnv(p, u.passEnv);
    });
  }

  view(): SettingsView {
    return {
      defaultCwd: this.cwd,
      defaultExtraCwds: [...this.extraCwds],
      lead: this.lead,
      ...(Object.keys(this.leadOverrides).length ? { leadByKind: this.leadByKind } : {}),
      agentHome: this.agentHomeDir,
      agentsViewUrl: this.agentsView,
      agentsViewLink: this.agentsViewLinkValue,
      chatTitles: this.chatTitles,
      focusReading: this.focusReading,
      techDepth: this.techDepth,
      coachingMode: this.coachingMode,
      quietRuns: this.quietRuns,
      memberAvatars: this.memberAvatars,
      ...(this.checksDefault ? { checksDefault: this.checksDefault } : {}),
      customAcp: this.customAcp.list(),
      providers: PROVIDERS.map((p) => {
        const accounts = this.accountViews(p);
        const environment = this.envView(p);
        return {
          provider: p,
          bin: this.providers[p].bin,
          apiKeyMasked: accounts[0]!.apiKeyMasked,
          apiKeyStorage: accounts[0]!.apiKeyStorage,
          accounts,
          sandboxTerminal: this.providers[p].sandboxTerminal,
          ...(environment ? { environment } : {}),
          ...(this.providers[p].paused ? { paused: true } : {}),
        };
      }),
    };
  }

  /** A CLI's accounts as Settings shows them, the default one first. */
  private accountViews(p: BuiltinProvider): ProviderAccountView[] {
    return ['', ...this.accountIds(p)].map((id) => {
      const home = this.accountHome(p, id);
      const run = this.run(p, id);
      return {
        id,
        label: this.accountLabel(p, id),
        apiKeyMasked: mask(this.apiKey(p, id)),
        apiKeyStorage: API_KEY_ENV[p] ? (this.keyInDb(p, id) ? 'database' : this.keyring!.storage) : undefined,
        ...(home ? { home } : {}),
        defaultModel: run.defaultModel,
        defaultEffort: run.defaultEffort,
        ...(agentLimitsFor(p, run.defaultLimits) ? { defaultLimits: agentLimitsFor(p, run.defaultLimits) } : {}),
        nativeOff: this.nativeOff(p, id),
        nativeItems: this.nativeItems(p, id),
        nativeOn: this.nativeOn(p, id),
      };
    });
  }

  /**
   * Environment for a spawned CLI: the server's env, minus nesting markers and the ports `npm run dev`
   * set for itself (`devRunVars()`) and other model providers' keys (`withheldEnv()`: a CLI keeps its
   * own, and those the user passes on to it), plus stored API keys.
   * With an agent home set, the CLI's home variable points into it, replacing any the server was
   * started with, so the CLI's sign-in, settings and sessions are Harness Relay's own.
   *
   * `account`: one of the CLI's accounts besides its default one (an unknown one is the default
   * account). Its home is a folder of its own, and it gets its own key only: the credentials the
   * server was started with (`CREDENTIAL_ENV`, and what goes with them: `ACCOUNT_DROPPED_ENV`) are
   * the default account's. A Claude Code account's Anthropic config folder is in its home too.
   *
   * An open agent gets the configured model backends' keys instead of any the server inherited, and
   * `OPEN_AGENT_HOME_ENV` names its home (always one of Harness Relay's own).
   */
  env(p: Provider, account?: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (process.platform === 'win32') addWindowsGitToPath(env);
    addRecommendedClisToPath(env);
    const outside = new Set<string>([...NESTED_AGENT_VARS, ...devRunVars()]);
    dropVars(env, (k) => outside.has(k));
    if (isCustomAcpProvider(p)) {
      const h = this.customAcp.get(customAcpSlug(p));
      if (h?.authMode === 'backend') {
        const inherited = new Set<string>(INHERITED_BACKEND_VARS);
        dropVars(env, (k) => inherited.has(k));
        Object.assign(env, backendEnv(this.backends.forRun()));
      } else {
        const withheld = new Set(this.withheldEnv(p));
        dropVars(env, (k) => withheld.has(k));
      }
      Object.assign(env, {
        [OPEN_AGENT_HOME_ENV]: this.openAgentHome(p),
        [OPEN_AGENT_ROOTS_ENV]: JSON.stringify(this.openAgentRoots().slice(1)),
      });
      return applyAgentTelemetryEnv(p, env);
    }
    if (isOpenProvider(p)) {
      // Only the backends set up in Settings: not a key or an address the server inherited.
      const inherited = new Set<string>(INHERITED_BACKEND_VARS);
      dropVars(env, (k) => inherited.has(k));
      Object.assign(env, backendEnv(this.backends.forRun()), {
        [OPEN_AGENT_HOME_ENV]: this.openAgentHome(p),
        [OPEN_AGENT_ROOTS_ENV]: JSON.stringify(this.openAgentRoots().slice(1)),
      });
      return applyAgentTelemetryEnv(p, env);
    }
    const id = this.resolveAccount(p, account);
    const withheld = new Set(this.withheldEnv(p, id));
    dropVars(env, (k) => withheld.has(k));
    const keyVar = API_KEY_ENV[p];
    const key = this.apiKey(p, id);
    // The default Claude Code account keeps the user's Anthropic config folder when the server's environment
    // names one, or a profile in it (`ANTHROPIC_CONFIG_DIR`, `ANTHROPIC_PROFILE`): read before the drops below.
    const userAnthropic = p === 'claude' && !id && (hasVar(env, 'ANTHROPIC_CONFIG_DIR') || hasVar(env, 'ANTHROPIC_PROFILE'));
    // The server's own sign-ins are the default account's (a Claude Code switch to a model provider too,
    // whatever its name: it would take the account's place).
    if (id) {
      const dropped = new Set([...CREDENTIAL_ENV[p], ...(ACCOUNT_DROPPED_ENV[p] ?? [])]);
      dropVars(env, (k) => dropped.has(k) || (p === 'claude' && claudeProviderSwitch(k)));
    }
    if (keyVar && key) env[keyVar] = key;
    if (p === 'antigravity') for (const k of Object.keys(env)) if (antigravityOtherSignIn(k)) delete env[k];
    if (p === 'antigravity' && id) env[ANTIGRAVITY_KEY_ONLY_ENV] = '1';
    if (p === 'muse' && id) env[MUSE_KEY_ONLY_ENV] = '1';
    const home = this.accountHome(p, id);
    if (home) {
      // Codex refuses a CODEX_HOME that does not exist. Each time: a folder gone since (made again by the CLI, or now)
      // is recorded as it is now.
      this.keepAccountFolder(home);
      env[AGENT_HOME_ENV[p]] = home;
      // Anthropic's config folder of a Claude Code home of Harness Relay's own (another account's, or the
      // default one's in the CLIs' own folder): its own, as its sign-in is (`ACCOUNT_DROPPED_ENV`). The
      // default account's is the one the server's environment names, or the profile it names is in.
      if (p === 'claude' && !userAnthropic) env.ANTHROPIC_CONFIG_DIR = join(home, 'anthropic');
    }
    return applyAgentTelemetryEnv(p, env);
  }

  /** External Bots (Remote MCP + OAuth 2.1 + Outbound Webhooks) configuration; disabled by default. */
  externalBotsSettings(): ExternalBotsSettings {
    const raw = this.appSetting('external_bots_settings');
    if (!raw) return normalizeExternalBotsSettings(undefined);
    try {
      return normalizeExternalBotsSettings(JSON.parse(raw) as Partial<ExternalBotsSettings>);
    } catch {
      return normalizeExternalBotsSettings(undefined);
    }
  }

  /** Persists normalized External Bots settings in `app_settings`. */
  setExternalBotsSettings(next: Partial<ExternalBotsSettings>): ExternalBotsSettings {
    const current = this.externalBotsSettings();
    const merged: Partial<ExternalBotsSettings> = {
      ...current,
      ...next,
    };
    if ('publicOrigin' in next && !next.publicOrigin) delete merged.publicOrigin;
    if ('defaultBudgetUsd' in next && (next.defaultBudgetUsd === undefined || next.defaultBudgetUsd === null)) {
      delete merged.defaultBudgetUsd;
    }
    const normalized = normalizeExternalBotsSettings(merged);
    this.saveAppSetting('external_bots_settings', JSON.stringify(normalized));
    return normalized;
  }

  /** Secret store handle (OS credential store or encrypted SQLite) for webhook signing secrets. */
  secretStore(): SecretStore | undefined {
    return this.keyring;
  }
}
