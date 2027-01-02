import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import {
  DEFAULT_COST_PROXY_MAX_BODY_MB,
  DEFAULT_LIMITS,
  DEFAULT_WORKSPACE_INDEX_MAX_CHARS,
  DEFAULT_WORKSPACE_INDEX_MAX_FILE_KB,
  DEFAULT_WORKSPACE_INDEX_MAX_FILES,
  DEFAULT_WORKSPACE_INDEX_MAX_ROWS,
  DEFAULT_WORKSPACE_INDEX_MIN_FILES,
  SERVER_LIMIT_KEYS,
  SERVER_LIMIT_SPECS,
  parseBackendModel,
  parseCliSubModel,
  SUB_MODEL_CLIS,
  type CostProxyLevel,
  type MailServer,
  type MemoryEmbeddingSettings,
  type ServerLimits,
  type TechDepth,
} from '../shared/types';
import { validatePreviewDomainSyntax } from '../shared/previewDomain';
import { parseDirectComputer, type DirectComputer } from './computer/direct';

/**
 * What the server's environment sets at startup besides its port, host and data folder
 * (`settings.ts`): limits that the UI keeps to as well (`GET /api/limits`), each agent turn's safety
 * timeout, and where voice input downloads its engine and models from and keeps them. Read once, when
 * the server starts; `index.ts` refuses to start on a value that is not valid (`CONFIG_PROBLEMS`)
 * rather than run with another one than the user meant.
 */
export interface ServerConfig extends ServerLimits {
  turnTimeoutMs: number;
  previewDomain?: string;
  /** Optional ACME v2 directory URL override (`RELAY_ACME_DIRECTORY_URL`, https or loopback stand-in; default Let's Encrypt production). */
  acmeDirectoryUrl?: string;
  /** The folder the voice models are in (`<base>/<file>`); undefined = Hugging Face, pinned to one commit. */
  voiceModelBaseUrl?: string;
  /** The folder the voice engine's archives are in (`<base>/<asset>`); undefined = whisper.cpp's release on GitHub (or `whisper-<tag>` for macOS prebuilt builds). */
  voiceEngineBaseUrl?: string;
  /** Where voice input keeps its models and engine; undefined = `voice` in the data folder. */
  voiceDir?: string;
  /**
   * Voice input's files come with this installation (`RELAY_VOICE_PROVIDED=on`, with `RELAY_VOICE_DIR`): the
   * engine, models and speaker separation's files in that folder (the Docker offline image's, read-only) are
   * used as they are, and Harness Relay never downloads, removes or uninstalls anything there.
   */
  voiceProvided: boolean;
  /**
   * The computer beside Harness Relay (`RELAY_COMPUTER=direct:<host>:<port>`, with `RELAY_COMPUTER_TOKEN_FILE`): a
   * Cua desktop already running there, every chat's computer, which Harness Relay never makes, suspends or
   * deletes (`computer/direct.ts`; the Docker setup's `computer` service). undefined = a computer per working
   * directory, made through `cua` on this machine.
   */
  computer?: DirectComputer;
  /**
   * The Chromium, Chrome or Edge the browser tools start (`RELAY_BROWSER`), unless Settings sets one; undefined =
   * the first one found (`browser/find.ts`).
   */
  browser?: string;
  /**
   * Where accounts that sign in with Microsoft do (`RELAY_MICROSOFT_LOGIN_URL`) and their calendars are
   * reached (`RELAY_MICROSOFT_GRAPH_URL`): another cloud than Microsoft's global one (a national one,
   * `https://login.microsoftonline.us` and `https://graph.microsoft.us`, say), or a stand-in on this
   * computer in the end-to-end tests. undefined = `https://login.microsoftonline.com` and
   * `https://graph.microsoft.com`.
   */
  microsoftLoginUrl?: string;
  microsoftGraphUrl?: string;
  /**
   * The mail servers an account that signs in with Microsoft is reached at for the mail tools
   * (`RELAY_MICROSOFT_IMAP`, `RELAY_MICROSOFT_SMTP`, as `host:port`): a stand-in on this computer in
   * the end-to-end tests, the only place plain TCP goes to. Not for a national cloud: its mail is not
   * supported yet, as the token for mail is asked for the global cloud's Exchange Online
   * (`https://outlook.office.com/…`), which another cloud's servers do not take. undefined =
   * `outlook.office365.com:993` (TLS) and `smtp.office365.com:587` (STARTTLS).
   */
  microsoftImap?: MailServer;
  microsoftSmtp?: MailServer;
  /** Optional default Microsoft Entra public client ID (`RELAY_MICROSOFT_CLIENT_ID`) and tenant (`RELAY_MICROSOFT_TENANT`) when none is saved in Settings. */
  microsoftClientId?: string;
  microsoftTenant?: string;
  /**
   * Settings → Advanced → Labs' mode until it is changed there (`SettingsStore.labs()`): whether agents get the
   * gateway's `run_code` tool (`RELAY_RUN_CODE=on`): JavaScript that calls the turn's other Harness Relay
   * tools as functions, run in Harness Relay's own sandbox with no network (`runCode.ts`). Off by
   * default: agents call those tools one at a time, as before.
   */
  runCode: boolean;
  /**
   * Whether the lead agent names new conversations after their first message, until it is changed in
   * Settings (`SettingsStore.chatTitles`): on unless `RELAY_CHAT_TITLES=off`.
   */
  chatTitles: boolean;
  /**
   * Whether chats open in focus reading (重點閱讀: each finished reply folded to its answer's opening, the round's
   * digest after it; `src/web/focus.ts`), until it is changed in Settings → Members → Lead member
   * (`SettingsStore.focusReading`): on unless `RELAY_FOCUS_READING=off`.
   */
  focusReading: boolean;
  /**
   * Default technical explanation depth (`plain` | `balanced` | `technical`), until changed in
   * Settings → Members → Lead member (`SettingsStore.techDepth`): `plain` unless `RELAY_TECH_DEPTH` sets another.
   */
  techDepth: TechDepth;
  /**
   * AI collaboration coaching mode (`src/shared/coaching.ts`), until changed in Settings → Members → Lead member
   * (`SettingsStore.coachingMode`): on unless `RELAY_COACHING_MODE=off`.
   */
  coachingMode: boolean;
  /**
   * Whether deterministic quiet runs and once-per-failure alert deduplication are enabled (`SettingsStore.quietRuns`):
   * on unless `RELAY_QUIET_RUNS=off`.
   */
  quietRuns: boolean;
  /**
   * Whether member cartoon character avatars with role-matched outfits and clickable profile dialogs are on
   * (`SettingsStore.memberAvatars`), until it is changed in Settings → Members → Available members: on unless
   * `RELAY_MEMBER_AVATARS=off`.
   */
  memberAvatars: boolean;
  /**
   * Whether long-term memory is on (`LongTermMemory.config`), until it is changed in Settings → Members → Lead
   * member: on unless `RELAY_LONG_TERM_MEMORY=off`.
   */
  longTermMemory: boolean;
  /** Default days archived memory notes stay restorable (`RELAY_MEMORY_ARCHIVE_RETENTION_DAYS`, 0–365, default 30). */
  memoryArchiveRetentionDays: number;
  /** Whether to use legacy BM25-only memory ranking (`RELAY_MEMORY_LEGACY_RANKING=on`, default off). */
  memoryLegacyRanking: boolean;
  /** Optional local-only embedding server defaults for long-term memory (`RELAY_MEMORY_EMBEDDING_*`, off by default). */
  memoryEmbedding: MemoryEmbeddingSettings;
  /**
   * Whether the lead agent suggests topics to explore from the user's chats (`Suggestions.config`), until it is
   * changed in Settings → Members → Lead member: on unless `RELAY_SUGGESTIONS=off`.
   */
  suggestions: boolean;
  /**
   * Whether experience distillation (periodic skill dreaming) is on (`ExperienceDistillation.config`), until it is
   * changed in Settings → Members → Lead member: on unless `RELAY_EXPERIENCE_DISTILLATION=off`.
   */
  experienceDistillation: boolean;
  /**
   * Whether members may start background jobs (`SettingsStore.jobsOn()`, `src/server/jobs.ts`), until it is
   * changed in Settings → Tools → Tool library: on unless `RELAY_BACKGROUND_JOBS=off`.
   */
  backgroundJobs: boolean;
  /**
   * Whether members may return interactive native UI cards and sandboxed canvases (`SettingsStore.generativeUiOn()`,
   * `src/shared/ui.ts`), until it is changed in Settings → Tools → Tool library: on unless `RELAY_GENERATIVE_UI=off`.
   */
  generativeUi: boolean;
  /**
   * RLM mode (`RELAY_RLM=<backend>/<model>`, a model connection of Settings), as Labs' mode until it is
   * changed there: `run_code` keeps a `state` for the rest of the agent's turn and gives the code
   * `llm_query()`, a question to this sub-model, which the server asks with no tools (`llmQuery.ts`). It
   * turns `run_code` on. undefined = off.
   */
  rlmModel?: string;
  /**
   * Stand-ins on this computer for publishing a previewed app, in the end-to-end tests only: Render's
   * API (`RELAY_RENDER_API_URL`), Neon's (`RELAY_NEON_API_URL`) and a folder of bare repositories in
   * GitHub's place (`RELAY_PUBLISH_GIT_DIR`, `<folder>/<owner>/<name>.git`). undefined =
   * `https://api.render.com/v1`, `https://console.neon.tech/api/v2` and `https://github.com`.
   */
  renderApiUrl?: string;
  neonApiUrl?: string;
  publishGitDir?: string;
  /**
   * A stand-in, in the end-to-end tests only, for a computer that shows windows (`RELAY_HEADLESS_WINDOWS=on`):
   * a hand-over's window can open wherever the server runs, and opens
   * headless, so that a test runs them without a display. false = where this computer can show one, for real.
   */
  headlessWindows: boolean;
  /**
   * Whether telemetry for supported coding-agent CLIs and third-party tools is left enabled
   * (`RELAY_TELEMETRY=on`). Off by default (`false`): Harness Relay disables telemetry across
   * coding agents and third-party libraries/tools unless explicitly opted in (`src/server/telemetry.ts`).
   */
  telemetry: boolean;
  /**
   * Phase 1 cost optimization (`RELAY_WORKSPACE_INDEX=off` turns it off until changed in Settings →
   * Tools → Tool library): expose the read-only SQLite `workspace_index` gateway tool when the
   * workspace meets `workspaceIndexMinFiles`. On by default.
   */
  workspaceIndex: boolean;
  /**
   * Minimum indexable file count (`RELAY_WORKSPACE_INDEX_MIN_FILES`, default 10, 0 = always) required
   * before `workspace_index` is attached to a turn, avoiding MCP schema overhead on tiny folders.
   */
  workspaceIndexMinFiles: number;
  /**
   * Maximum single file size in KB (`RELAY_WORKSPACE_INDEX_MAX_FILE_KB`, default 2048 = 2 MB) indexed
   * by `workspace_index`. Larger files are skipped so generated bundles or blobs never slow indexing.
   */
  workspaceIndexMaxFileKb: number;
  /**
   * Maximum number of files indexed in a single `workspace_index` database (`RELAY_WORKSPACE_INDEX_MAX_FILES`,
   * default 10,000).
   */
  workspaceIndexMaxFiles: number;
  /**
   * Default row cap (`RELAY_WORKSPACE_INDEX_MAX_ROWS`, default 100) for a `workspace_index` SQL query when
   * the agent omits `max_rows`.
   */
  workspaceIndexMaxRows: number;
  /**
   * Default serialized character cap (`RELAY_WORKSPACE_INDEX_MAX_CHARS`, default 16,000) for a single
   * `workspace_index` SQL response.
   */
  workspaceIndexMaxChars: number;
  /**
   * Phase 2 cost optimization (`RELAY_COST_PROXY=off|light|medium|heavy|on`, until changed in
   * Settings → Tools → Tool library): route eligible LLM API traffic through Harness Relay's loopback
   * tool-output compaction proxy (`src/server/llmCostProxy.ts`). On (`'medium'`) by default.
   */
  costProxy: CostProxyLevel;
  /**
   * Maximum request body size in MB accepted by the loopback LLM compaction proxy
   * (`RELAY_COST_PROXY_MAX_BODY_MB`, default 32).
   */
  costProxyMaxBodyMb: number;
}

/**
 * The whole numbers each limit may be set to: from one (from none for the automatic retries, model switches and
 * restarts carried on, which 0 turns off), and below a value no setup needs, to catch a typo.
 * The turn timeout and a background job's longest time limit go up to 7 days, well below the 24.8 days a
 * timer can wait (`setTimeout`). Shared with Settings → Advanced → Runtime limits (`SERVER_LIMIT_SPECS`).
 */
const RANGES = {
  RELAY_MAX_ACCOUNTS: [SERVER_LIMIT_SPECS.maxAccounts.min, SERVER_LIMIT_SPECS.maxAccounts.max],
  RELAY_MAX_TEAM_AGENTS: [SERVER_LIMIT_SPECS.maxTeamAgents.min, SERVER_LIMIT_SPECS.maxTeamAgents.max],
  RELAY_MAX_AUTO_TEAM_AGENTS: [SERVER_LIMIT_SPECS.maxAutoTeamAgents.min, SERVER_LIMIT_SPECS.maxAutoTeamAgents.max],
  RELAY_TURN_TIMEOUT_MIN: [SERVER_LIMIT_SPECS.turnTimeoutMinutes.min, SERVER_LIMIT_SPECS.turnTimeoutMinutes.max],
  RELAY_CHECK_AUTO_FIXES: [SERVER_LIMIT_SPECS.checkAutoFixes.min, SERVER_LIMIT_SPECS.checkAutoFixes.max],
  RELAY_JOBS_PER_CHAT: [SERVER_LIMIT_SPECS.jobsPerChat.min, SERVER_LIMIT_SPECS.jobsPerChat.max],
  RELAY_JOBS_RUNNING: [SERVER_LIMIT_SPECS.jobsRunning.min, SERVER_LIMIT_SPECS.jobsRunning.max],
  RELAY_JOB_MAX_HOURS: [SERVER_LIMIT_SPECS.jobMaxHours.min, SERVER_LIMIT_SPECS.jobMaxHours.max],
  RELAY_JOB_WAKES_IN_A_ROW: [SERVER_LIMIT_SPECS.jobWakesInARow.min, SERVER_LIMIT_SPECS.jobWakesInARow.max],
  RELAY_TURN_RETRIES: [SERVER_LIMIT_SPECS.turnRetries.min, SERVER_LIMIT_SPECS.turnRetries.max],
  RELAY_MODEL_SWITCHES: [SERVER_LIMIT_SPECS.modelSwitches.min, SERVER_LIMIT_SPECS.modelSwitches.max],
  RELAY_RESTART_RESUMES: [SERVER_LIMIT_SPECS.restartResumes.min, SERVER_LIMIT_SPECS.restartResumes.max],
  RELAY_WORKSPACE_INDEX_MIN_FILES: [0, 100_000],
  RELAY_WORKSPACE_INDEX_MAX_FILE_KB: [64, 20_480],
  RELAY_WORKSPACE_INDEX_MAX_FILES: [100, 200_000],
  RELAY_WORKSPACE_INDEX_MAX_ROWS: [10, 500],
  RELAY_WORKSPACE_INDEX_MAX_CHARS: [1_000, 64_000],
  RELAY_COST_PROXY_MAX_BODY_MB: [1, 256],
  RELAY_TURN_HEARTBEAT_MIN: [SERVER_LIMIT_SPECS.turnHeartbeatMinutes.min, SERVER_LIMIT_SPECS.turnHeartbeatMinutes.max],
  RELAY_FRESH_HISTORY_MAX_CHARS: [SERVER_LIMIT_SPECS.freshHistoryMaxChars.min, SERVER_LIMIT_SPECS.freshHistoryMaxChars.max],
  RELAY_EVENT_RETRIES: [SERVER_LIMIT_SPECS.eventRetries.min, SERVER_LIMIT_SPECS.eventRetries.max],
  RELAY_EVENT_RETRY_MIN: [SERVER_LIMIT_SPECS.eventRetryMinutes.min, SERVER_LIMIT_SPECS.eventRetryMinutes.max],
  RELAY_PAUSE_REMINDER_HOURS: [SERVER_LIMIT_SPECS.pauseReminderHours.min, SERVER_LIMIT_SPECS.pauseReminderHours.max],
  RELAY_AUTONOMOUS_BUDGET_USD: [SERVER_LIMIT_SPECS.autonomousBudgetUsd.min, SERVER_LIMIT_SPECS.autonomousBudgetUsd.max],
  RELAY_AUTONOMOUS_BUDGET_TOKENS: [SERVER_LIMIT_SPECS.autonomousBudgetTokens.min, SERVER_LIMIT_SPECS.autonomousBudgetTokens.max],
  RELAY_PROJECT_PLAN_MAX_THREADS: [SERVER_LIMIT_SPECS.projectPlanMaxThreads.min, SERVER_LIMIT_SPECS.projectPlanMaxThreads.max],
  RELAY_PROJECT_ADJUSTMENT_LIMIT: [SERVER_LIMIT_SPECS.projectAdjustmentLimit.min, SERVER_LIMIT_SPECS.projectAdjustmentLimit.max],
  RELAY_PROJECT_TASK_WAKES: [SERVER_LIMIT_SPECS.projectTaskWakes.min, SERVER_LIMIT_SPECS.projectTaskWakes.max],
  RELAY_PROJECT_MAX_DEPENDS_ON: [SERVER_LIMIT_SPECS.projectMaxDependsOn.min, SERVER_LIMIT_SPECS.projectMaxDependsOn.max],
  RELAY_PROJECT_MAX_CARDS: [SERVER_LIMIT_SPECS.projectMaxCards.min, SERVER_LIMIT_SPECS.projectMaxCards.max],
  RELAY_EXPECT_REPLY_REMINDER_HOURS: [SERVER_LIMIT_SPECS.expectReplyReminderHours.min, SERVER_LIMIT_SPECS.expectReplyReminderHours.max],
  RELAY_EXPECT_REPLY_TIMEOUT_HOURS: [SERVER_LIMIT_SPECS.expectReplyTimeoutHours.min, SERVER_LIMIT_SPECS.expectReplyTimeoutHours.max],
  RELAY_TASK_WAKE_BATCH_SECONDS: [SERVER_LIMIT_SPECS.taskWakeBatchSeconds.min, SERVER_LIMIT_SPECS.taskWakeBatchSeconds.max],
  RELAY_TASK_WAKE_WINDOW_MINUTES: [SERVER_LIMIT_SPECS.taskWakeWindowMinutes.min, SERVER_LIMIT_SPECS.taskWakeWindowMinutes.max],
  RELAY_TASK_WAKES_PER_WINDOW: [SERVER_LIMIT_SPECS.taskWakesPerWindow.min, SERVER_LIMIT_SPECS.taskWakesPerWindow.max],
  RELAY_MAX_CONCURRENT_RUNS: [SERVER_LIMIT_SPECS.globalMaxConcurrentRuns.min, SERVER_LIMIT_SPECS.globalMaxConcurrentRuns.max],
} as const;

/** Parses a whole-number environment variable within `[min, max]`; returns undefined when unset, NaN when invalid. */
function parseWholeEnv(raw: string | undefined, min: number, max: number): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const n = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : NaN;
}

/** Which runtime limits `env` explicitly set (valid values only), so Settings can distinguish env from default. */
export function readEnvLimits(env: NodeJS.ProcessEnv = process.env): Partial<ServerLimits> {
  const out: Partial<ServerLimits> = {};
  for (const key of SERVER_LIMIT_KEYS) {
    const spec = SERVER_LIMIT_SPECS[key];
    const parsed = parseWholeEnv(env[spec.env], spec.min, spec.max);
    if (parsed !== undefined && !Number.isNaN(parsed)) out[key] = parsed;
  }
  return out;
}

/** The configuration `env` sets, and what in it is not valid (each such value left at its default). */
export function readConfig(env: NodeJS.ProcessEnv = process.env): { config: ServerConfig; problems: string[] } {
  const problems: string[] = [];

  const whole = (name: keyof typeof RANGES, fallback: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const [min, max] = RANGES[name];
    const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (Number.isSafeInteger(n) && n >= min && n <= max) return n;
    problems.push(`${name}=${raw} is not a whole number from ${min} to ${max}.`);
    return fallback;
  };

  // The files are checked against their pinned size and SHA-256 wherever they come from, so a mirror
  // can serve them but not change them; plain http is fine for that reason (an office's own server).
  const base = (name: string): string | undefined => {
    const raw = env[name]?.trim();
    if (!raw) return undefined;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      // Not repeated: it may hold a password all the same, and this goes to the log.
      problems.push(`${name} is not a URL.`);
      return undefined;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      problems.push(`${name} must be an http or https URL, not ${url.protocol}.`);
      return undefined;
    }
    // The address shows in Settings' install log; fetch refuses one with a password anyway.
    if (url.username || url.password) {
      problems.push(`${name} must not hold a user name or password.`);
      return undefined;
    }
    if (url.search || url.hash) {
      problems.push(`${name} must be a folder's address, without ? or #.`);
      return undefined;
    }
    return url.href.replace(/\/+$/, '');
  };

  // An absolute path, or one from the home folder (`~`): the desktop app starts the server in a folder
  // of its own, so a relative one would not be where the user meant.
  const folder = (name: string): string | undefined => {
    const raw = env[name]?.trim();
    if (!raw) return undefined;
    const path = raw === '~' ? homedir() : /^~[\\/]/.test(raw) ? join(homedir(), raw.slice(2)) : raw;
    if (isAbsolute(path)) return resolve(path);
    problems.push(`${name}=${raw} is not an absolute path (or one starting with ~/).`);
    return undefined;
  };

  // Tokens go there: https, or plain http to this computer only (a stand-in).
  const secure = (name: string): string | undefined => {
    const url = base(name);
    if (!url) return undefined;
    const { protocol, hostname } = new URL(url);
    if (protocol === 'https:' || /^(127\.0\.0\.1|localhost|\[::1\])$/.test(hostname)) return url;
    problems.push(`${name} must be an https URL (plain http only to this computer).`);
    return undefined;
  };

  // A stand-in on this computer, and nothing else: an API a key goes to that is not the host's own.
  const local = (name: string): string | undefined => {
    const url = base(name);
    if (!url) return undefined;
    if (/^(127\.0\.0\.1|localhost|\[::1\])$/.test(new URL(url).hostname)) return url;
    problems.push(`${name} must be a stand-in's URL on this computer (127.0.0.1, localhost or [::1]).`);
    return undefined;
  };

  // A mail server a token goes to, as `host:port`: TLS, or STARTTLS on the port that asks for it
  // (IMAP's 143, SMTP's 587 and 25); plain TCP to this computer only (a stand-in).
  const mailServer = (name: string, kind: 'imap' | 'smtp'): MailServer | undefined => {
    const raw = env[name]?.trim();
    if (!raw) return undefined;
    const m = /^(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9.-]{1,253}):(\d{1,5})$/.exec(raw);
    const port = m ? Number(m[2]) : NaN;
    if (!m || port < 1 || port > 65535) {
      problems.push(`${name} must be a mail server's host:port.`);
      return undefined;
    }
    const host = m[1]!.replace(/^\[|\]$/g, '').toLowerCase();
    if (/^(127\.0\.0\.1|localhost|::1)$/.test(host)) return { host, port, security: 'none' };
    const starttls = kind === 'imap' ? port === 143 : port === 587 || port === 25;
    return { host, port, security: starttls ? 'starttls' : 'tls' };
  };

  // `on` or `off` (any letter case); unset or blank is off. Anything else is refused rather than read as either.
  const onOff = (name: string): boolean => {
    const raw = env[name]?.trim();
    if (!raw || raw.toLowerCase() === 'off') return false;
    if (raw.toLowerCase() === 'on') return true;
    problems.push(`${name}=${raw} is neither on nor off.`);
    return false;
  };

  // RLM mode: off, or the sub-model as `<backend>/<model>`, or through a CLI as
  // `cli:<provider>[:<account>][/<model>]`. Whether that connection or account is set up is found out
  // when the code asks it (Settings can change it meanwhile).
  const rlm = (): string | undefined => {
    const raw = env.RELAY_RLM?.trim();
    if (!raw || raw.toLowerCase() === 'off') return undefined;
    if (parseBackendModel(raw) || parseCliSubModel(raw)) return raw;
    problems.push(
      `RELAY_RLM=${raw} must be off, or the sub-model as <backend>/<model> (a model connection in Settings), such as anthropic/claude-haiku-5-5, or through ${SUB_MODEL_CLIS.join(', ')} as cli:<provider>[:<account>][/<model>], such as cli:claude/haiku.`,
    );
    return undefined;
  };
  const rlmModel = rlm();
  const runCode = onOff('RELAY_RUN_CODE');
  // On unless set to off.
  const onUnlessOff = (name: string): boolean => (env[name]?.trim() ? onOff(name) : true);
  const chatTitles = onUnlessOff('RELAY_CHAT_TITLES');
  const focusReading = onUnlessOff('RELAY_FOCUS_READING');
  const techDepth: TechDepth = (() => {
    const raw = env.RELAY_TECH_DEPTH?.trim().toLowerCase();
    if (!raw) return 'plain';
    if (raw === 'plain' || raw === 'balanced' || raw === 'technical') return raw;
    problems.push(`RELAY_TECH_DEPTH=${env.RELAY_TECH_DEPTH} must be plain, balanced or technical.`);
    return 'plain';
  })();
  const coachingMode = onUnlessOff('RELAY_COACHING_MODE');
  const quietRuns = onUnlessOff('RELAY_QUIET_RUNS');
  const memberAvatars = onUnlessOff('RELAY_MEMBER_AVATARS');
  const longTermMemory = onUnlessOff('RELAY_LONG_TERM_MEMORY');
  const memoryArchiveRetentionDays = (() => {
    const raw = env.RELAY_MEMORY_ARCHIVE_RETENTION_DAYS?.trim();
    if (!raw) return 30;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 365) {
      problems.push(`RELAY_MEMORY_ARCHIVE_RETENTION_DAYS=${raw} must be a whole number from 0 to 365.`);
      return 30;
    }
    return n;
  })();
  const memoryLegacyRanking = onOff('RELAY_MEMORY_LEGACY_RANKING');
  const memoryEmbeddingEnabled = onOff('RELAY_MEMORY_EMBEDDING_ENABLED');
  const memoryEmbeddingProvider = (() => {
    const raw = env.RELAY_MEMORY_EMBEDDING_PROVIDER?.trim().toLowerCase();
    if (!raw || raw === 'ollama') return 'ollama' as const;
    if (raw === 'openai-local' || raw === 'openai-compat') return 'openai-local' as const;
    problems.push(`RELAY_MEMORY_EMBEDDING_PROVIDER=${env.RELAY_MEMORY_EMBEDDING_PROVIDER} must be ollama or openai-local.`);
    return 'ollama' as const;
  })();
  const memoryEmbeddingUrl = local('RELAY_MEMORY_EMBEDDING_URL') ?? 'http://127.0.0.1:11434';
  const memoryEmbeddingModel = env.RELAY_MEMORY_EMBEDDING_MODEL?.trim() || 'nomic-embed-text';
  const memoryEmbedding: MemoryEmbeddingSettings = {
    enabled: memoryEmbeddingEnabled,
    provider: memoryEmbeddingProvider,
    baseUrl: memoryEmbeddingUrl,
    model: memoryEmbeddingModel,
  };
  const suggestions = onUnlessOff('RELAY_SUGGESTIONS');
  const experienceDistillation = onUnlessOff('RELAY_EXPERIENCE_DISTILLATION');
  const backgroundJobs = onUnlessOff('RELAY_BACKGROUND_JOBS');
  const generativeUi = onUnlessOff('RELAY_GENERATIVE_UI');
  if (rlmModel && env.RELAY_RUN_CODE?.trim().toLowerCase() === 'off')
    problems.push('RELAY_RLM needs run_code: leave RELAY_RUN_CODE unset, or set it to on.');
  // Files that come with the installation are in a folder of its own, never the data folder's `voice`.
  const voiceDir = folder('RELAY_VOICE_DIR');
  const voiceProvided = onOff('RELAY_VOICE_PROVIDED');
  if (voiceProvided && !env.RELAY_VOICE_DIR?.trim())
    problems.push('RELAY_VOICE_PROVIDED=on needs RELAY_VOICE_DIR: the folder that holds the voice engine and models.');

  // The computer beside Harness Relay: `direct:<host>:<port>`, and the file its token is in (both, or neither).
  const computer = (): DirectComputer | undefined => {
    const raw = env.RELAY_COMPUTER?.trim();
    const tokenFile = folder('RELAY_COMPUTER_TOKEN_FILE');
    if (!raw) {
      if (env.RELAY_COMPUTER_TOKEN_FILE?.trim()) problems.push('RELAY_COMPUTER_TOKEN_FILE is set without RELAY_COMPUTER.');
      return undefined;
    }
    const at = parseDirectComputer(raw);
    if (!at) {
      problems.push(`RELAY_COMPUTER=${raw} must be direct:<host>:<port>, such as direct:computer:3211 (a Cua desktop's cua-spacesd).`);
      return undefined;
    }
    if (!env.RELAY_COMPUTER_TOKEN_FILE?.trim()) {
      problems.push('RELAY_COMPUTER needs RELAY_COMPUTER_TOKEN_FILE: the file that holds the token its cua-spacesd takes.');
      return undefined;
    }
    return tokenFile ? { ...at, tokenFile } : undefined;
  };
  const directComputer = computer();

  const costProxy = (): CostProxyLevel => {
    const raw = env.RELAY_COST_PROXY?.trim().toLowerCase();
    if (!raw || raw === 'on') return 'medium';
    if (raw === 'off') return 'off';
    if (raw === 'light' || raw === 'medium' || raw === 'heavy') return raw;
    problems.push(`RELAY_COST_PROXY=${env.RELAY_COST_PROXY} must be off, on, light, medium, or heavy.`);
    return 'medium';
  };
  const costProxyLevel = costProxy();
  const workspaceIndex = onUnlessOff('RELAY_WORKSPACE_INDEX');
  const workspaceIndexMinFiles = whole('RELAY_WORKSPACE_INDEX_MIN_FILES', DEFAULT_WORKSPACE_INDEX_MIN_FILES);
  const workspaceIndexMaxFileKb = whole('RELAY_WORKSPACE_INDEX_MAX_FILE_KB', DEFAULT_WORKSPACE_INDEX_MAX_FILE_KB);
  const workspaceIndexMaxFiles = whole('RELAY_WORKSPACE_INDEX_MAX_FILES', DEFAULT_WORKSPACE_INDEX_MAX_FILES);
  const workspaceIndexMaxRows = whole('RELAY_WORKSPACE_INDEX_MAX_ROWS', DEFAULT_WORKSPACE_INDEX_MAX_ROWS);
  const workspaceIndexMaxChars = whole('RELAY_WORKSPACE_INDEX_MAX_CHARS', DEFAULT_WORKSPACE_INDEX_MAX_CHARS);
  const costProxyMaxBodyMb = whole('RELAY_COST_PROXY_MAX_BODY_MB', DEFAULT_COST_PROXY_MAX_BODY_MB);

  const maxTeamAgents = whole('RELAY_MAX_TEAM_AGENTS', DEFAULT_LIMITS.maxTeamAgents);
  const autoProblemsBefore = problems.length;
  const maxAutoTeamAgents = whole('RELAY_MAX_AUTO_TEAM_AGENTS', DEFAULT_LIMITS.maxAutoTeamAgents);
  // Only refuse an auto-team limit above the team limit when RELAY_MAX_AUTO_TEAM_AGENTS was explicitly set
  // and parsed cleanly: lowering RELAY_MAX_TEAM_AGENTS alone still lets the lead cap its auto-team at maxTeamAgents.
  if (env.RELAY_MAX_AUTO_TEAM_AGENTS?.trim() && problems.length === autoProblemsBefore && maxAutoTeamAgents > maxTeamAgents)
    problems.push(
      `RELAY_MAX_AUTO_TEAM_AGENTS=${maxAutoTeamAgents} is more than the members a team may have (RELAY_MAX_TEAM_AGENTS=${maxTeamAgents}): raise that too, or lower it.`,
    );
  const turnTimeoutMinutes = whole('RELAY_TURN_TIMEOUT_MIN', DEFAULT_LIMITS.turnTimeoutMinutes);
  const checkAutoFixes = whole('RELAY_CHECK_AUTO_FIXES', DEFAULT_LIMITS.checkAutoFixes);
  const jobsPerChat = whole('RELAY_JOBS_PER_CHAT', DEFAULT_LIMITS.jobsPerChat);
  const jobsRunning = whole('RELAY_JOBS_RUNNING', DEFAULT_LIMITS.jobsRunning);
  // A chat could never run more than the whole server does: say so rather than show a limit that never applies.
  if (jobsPerChat > jobsRunning)
    problems.push(
      `RELAY_JOBS_PER_CHAT=${jobsPerChat} is more than the background jobs this server runs at once (RELAY_JOBS_RUNNING=${jobsRunning}): raise that too, or lower it.`,
    );
  const previewDomainRaw = env.RELAY_PREVIEW_DOMAIN?.trim().toLowerCase();
  const previewDomainCheck = previewDomainRaw ? validatePreviewDomainSyntax(previewDomainRaw) : undefined;
  const previewDomain = previewDomainCheck?.ok ? previewDomainCheck.domain : undefined;
  if (previewDomainRaw && !previewDomainCheck?.ok)
    problems.push('RELAY_PREVIEW_DOMAIN must be a DNS domain for the dedicated HTTPS preview hosts.');

  const expectReplyReminderHours = whole('RELAY_EXPECT_REPLY_REMINDER_HOURS', DEFAULT_LIMITS.expectReplyReminderHours);
  const expectReplyTimeoutHours = whole('RELAY_EXPECT_REPLY_TIMEOUT_HOURS', DEFAULT_LIMITS.expectReplyTimeoutHours);
  if (expectReplyReminderHours > 0 && expectReplyTimeoutHours > 0 && expectReplyTimeoutHours <= expectReplyReminderHours) {
    problems.push(
      `RELAY_EXPECT_REPLY_TIMEOUT_HOURS=${expectReplyTimeoutHours} must be greater than RELAY_EXPECT_REPLY_REMINDER_HOURS=${expectReplyReminderHours} when both are enabled.`,
    );
  }
  const acmeDirectoryUrl = secure('RELAY_ACME_DIRECTORY_URL');
  const config: ServerConfig = {
    ...(previewDomain ? { previewDomain } : {}),
    ...(acmeDirectoryUrl ? { acmeDirectoryUrl } : {}),
    maxAccounts: whole('RELAY_MAX_ACCOUNTS', DEFAULT_LIMITS.maxAccounts),
    maxTeamAgents,
    maxAutoTeamAgents,
    turnTimeoutMinutes,
    turnTimeoutMs: turnTimeoutMinutes * 60_000,
    checkAutoFixes,
    jobsPerChat,
    jobsRunning,
    jobMaxHours: whole('RELAY_JOB_MAX_HOURS', DEFAULT_LIMITS.jobMaxHours),
    jobWakesInARow: whole('RELAY_JOB_WAKES_IN_A_ROW', DEFAULT_LIMITS.jobWakesInARow),
    turnRetries: whole('RELAY_TURN_RETRIES', DEFAULT_LIMITS.turnRetries),
    modelSwitches: whole('RELAY_MODEL_SWITCHES', DEFAULT_LIMITS.modelSwitches),
    restartResumes: whole('RELAY_RESTART_RESUMES', DEFAULT_LIMITS.restartResumes),
    turnHeartbeatMinutes: whole('RELAY_TURN_HEARTBEAT_MIN', DEFAULT_LIMITS.turnHeartbeatMinutes),
    freshHistoryMaxChars: whole('RELAY_FRESH_HISTORY_MAX_CHARS', DEFAULT_LIMITS.freshHistoryMaxChars),
    eventRetries: whole('RELAY_EVENT_RETRIES', DEFAULT_LIMITS.eventRetries),
    eventRetryMinutes: whole('RELAY_EVENT_RETRY_MIN', DEFAULT_LIMITS.eventRetryMinutes),
    pauseReminderHours: whole('RELAY_PAUSE_REMINDER_HOURS', DEFAULT_LIMITS.pauseReminderHours),
    autonomousBudgetUsd: whole('RELAY_AUTONOMOUS_BUDGET_USD', DEFAULT_LIMITS.autonomousBudgetUsd),
    autonomousBudgetTokens: whole('RELAY_AUTONOMOUS_BUDGET_TOKENS', DEFAULT_LIMITS.autonomousBudgetTokens),
    projectPlanMaxThreads: whole('RELAY_PROJECT_PLAN_MAX_THREADS', DEFAULT_LIMITS.projectPlanMaxThreads),
    projectAdjustmentLimit: whole('RELAY_PROJECT_ADJUSTMENT_LIMIT', DEFAULT_LIMITS.projectAdjustmentLimit),
    projectTaskWakes: whole('RELAY_PROJECT_TASK_WAKES', DEFAULT_LIMITS.projectTaskWakes),
    projectMaxDependsOn: whole('RELAY_PROJECT_MAX_DEPENDS_ON', DEFAULT_LIMITS.projectMaxDependsOn),
    projectMaxCards: whole('RELAY_PROJECT_MAX_CARDS', DEFAULT_LIMITS.projectMaxCards),
    expectReplyReminderHours,
    expectReplyTimeoutHours,
    taskWakeBatchSeconds: whole('RELAY_TASK_WAKE_BATCH_SECONDS', DEFAULT_LIMITS.taskWakeBatchSeconds),
    taskWakeWindowMinutes: whole('RELAY_TASK_WAKE_WINDOW_MINUTES', DEFAULT_LIMITS.taskWakeWindowMinutes),
    taskWakesPerWindow: whole('RELAY_TASK_WAKES_PER_WINDOW', DEFAULT_LIMITS.taskWakesPerWindow),
    globalMaxConcurrentRuns: whole('RELAY_MAX_CONCURRENT_RUNS', DEFAULT_LIMITS.globalMaxConcurrentRuns),
    voiceModelBaseUrl: base('RELAY_VOICE_MODEL_BASE_URL'),
    voiceEngineBaseUrl: base('RELAY_VOICE_ENGINE_BASE_URL'),
    voiceDir,
    voiceProvided: voiceProvided && Boolean(voiceDir),
    ...(directComputer ? { computer: directComputer } : {}),
    browser: folder('RELAY_BROWSER'),
    microsoftLoginUrl: secure('RELAY_MICROSOFT_LOGIN_URL'),
    microsoftGraphUrl: secure('RELAY_MICROSOFT_GRAPH_URL'),
    microsoftImap: mailServer('RELAY_MICROSOFT_IMAP', 'imap'),
    microsoftSmtp: mailServer('RELAY_MICROSOFT_SMTP', 'smtp'),
    microsoftClientId: (() => {
      const raw = env.RELAY_MICROSOFT_CLIENT_ID?.trim();
      if (!raw) return undefined;
      if (!/^[A-Za-z0-9._:-]{1,200}$/.test(raw)) {
        problems.push(
          'RELAY_MICROSOFT_CLIENT_ID must be a valid Microsoft Entra client ID (1–200 characters: letters, digits, ., _, :, -).',
        );
        return undefined;
      }
      return raw;
    })(),
    microsoftTenant: (() => {
      const raw = env.RELAY_MICROSOFT_TENANT?.trim();
      if (!raw) return undefined;
      if (!/^[A-Za-z0-9.-]{1,100}$/.test(raw)) {
        problems.push('RELAY_MICROSOFT_TENANT must be a tenant ID, domain, common, organizations, or consumers.');
        return undefined;
      }
      return raw;
    })(),
    runCode: runCode || Boolean(rlmModel),
    chatTitles,
    focusReading,
    techDepth,
    coachingMode,
    quietRuns,
    memberAvatars,
    longTermMemory,
    memoryArchiveRetentionDays,
    memoryLegacyRanking,
    memoryEmbedding,
    suggestions,
    experienceDistillation,
    backgroundJobs,
    generativeUi,
    ...(rlmModel ? { rlmModel } : {}),
    renderApiUrl: local('RELAY_RENDER_API_URL'),
    neonApiUrl: local('RELAY_NEON_API_URL'),
    publishGitDir: folder('RELAY_PUBLISH_GIT_DIR'),
    headlessWindows: onOff('RELAY_HEADLESS_WINDOWS'),
    telemetry: onOff('RELAY_TELEMETRY'),
    workspaceIndex,
    workspaceIndexMinFiles,
    workspaceIndexMaxFileKb,
    workspaceIndexMaxFiles,
    workspaceIndexMaxRows,
    workspaceIndexMaxChars,
    costProxy: costProxyLevel,
    costProxyMaxBodyMb,
  };
  return { config, problems };
}

/** The limits of a configuration, as `GET /api/limits` gives them. */
export function limitsOf(c: ServerLimits): ServerLimits {
  return {
    maxAccounts: c.maxAccounts,
    maxTeamAgents: c.maxTeamAgents,
    maxAutoTeamAgents: c.maxAutoTeamAgents,
    turnTimeoutMinutes: c.turnTimeoutMinutes,
    checkAutoFixes: c.checkAutoFixes,
    jobsPerChat: c.jobsPerChat,
    jobsRunning: c.jobsRunning,
    jobMaxHours: c.jobMaxHours,
    jobWakesInARow: c.jobWakesInARow,
    turnRetries: c.turnRetries,
    modelSwitches: c.modelSwitches,
    restartResumes: c.restartResumes,
    turnHeartbeatMinutes: c.turnHeartbeatMinutes,
    freshHistoryMaxChars: c.freshHistoryMaxChars,
    eventRetries: c.eventRetries,
    eventRetryMinutes: c.eventRetryMinutes,
    pauseReminderHours: c.pauseReminderHours,
    autonomousBudgetUsd: c.autonomousBudgetUsd,
    autonomousBudgetTokens: c.autonomousBudgetTokens,
    projectPlanMaxThreads: c.projectPlanMaxThreads,
    projectAdjustmentLimit: c.projectAdjustmentLimit,
    projectTaskWakes: c.projectTaskWakes,
    projectMaxDependsOn: c.projectMaxDependsOn,
    projectMaxCards: c.projectMaxCards,
    expectReplyReminderHours: c.expectReplyReminderHours,
    expectReplyTimeoutHours: c.expectReplyTimeoutHours,
    taskWakeBatchSeconds: c.taskWakeBatchSeconds,
    taskWakeWindowMinutes: c.taskWakeWindowMinutes,
    taskWakesPerWindow: c.taskWakesPerWindow,
    globalMaxConcurrentRuns: c.globalMaxConcurrentRuns,
  };
}

const read = readConfig();
/** This server's configuration, from its environment at startup. */
export const CONFIG: ServerConfig = read.config;
/** Runtime limits explicitly set in this server's startup environment. */
export const ENV_LIMITS: Partial<ServerLimits> = readEnvLimits();
/** What in this server's environment is not valid; the server does not start while there is any. */
export const CONFIG_PROBLEMS: readonly string[] = read.problems;
