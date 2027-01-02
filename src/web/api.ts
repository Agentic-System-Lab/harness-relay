import type { AttentionDigest } from '../shared/attention';
import type {
  AppPreviewRequest,
  AppPreviewSession,
  CrossProjectIntent,
  CrossProjectRelay,
  ExpiredApprovalRecord,
  LedgerCategory,
  LinkedProjectSummary,
  MemoryTidyPreview,
  MemoryTidyRunRecord,
  PinnedItemRef,
  PreviewStartProgress,
  ProjectLedgerEntry,
  ProjectLink,
  ProjectLinkRelation,
  ProjectsMapPayload,
  PublishedApp,
  PublishPlan,
  PublishRequest,
  PublishSettingsView,
  RenderRegion,
  SaveRecommendedCommandRequest,
  SaveRecommendedCommandResult,
  ExternalBotClientView,
  ExternalBotConsentView,
  ExternalBotCreatedToken,
  ExternalBotPreset,
  ExternalBotScope,
  ExternalBotsSettings,
  ExternalBotsView,
  TailscaleSetupOutcome,
  TailscaleSetupStatus,
  ActionGuardRule,
  ActionGuardTier,
  ChannelTunnelProvider,
  ChannelTunnelStatus,
  CoachingSnapshot,
  GlobalOutboxItem,
  InboundChannel,
  InboundChannelKind,
  OpsAuditCategory,
  OpsAuditEntry,
  OutboxStatus,
  TechDepth,
  ExperienceDryRunPreview,
  ExperienceScope,
  ExperienceSettings,
  ExperienceView,
  VirtualOfficeSnapshot,
} from '../shared/types';
import { parsePreviewStartEvent, sseMessages } from './appPreview';
import type { DraftApp, DraftAppAvailability } from '../shared/apps';
import { AUTH_KEY_HEADER, SIGNED_OUT } from '../shared/auth';
import { CWD_MISSING, DEFAULT_ACCOUNT, GIT_MISSING, STOP_HELD } from '../shared/types';
import type {
  AboutInfo,
  AppDependency,
  AppDependencyView,
  PreviewDockerView,
  HostedApp,
  HostedProvider,
  HostedAppStatus,
  AccountUsage,
  AlertPrefs,
  ApiBackend,
  BudgetLimit,
  BudgetStatus,
  BudgetUsage,
  CustomAcpCreateRequest,
  CustomAcpHarnessView,
  CustomAcpProbeRequest,
  CustomAcpProbeResponse,
  CustomAcpUpdateRequest,
  ModelBackendsView,
  OllamaStatusView,
  DecisionPresetId,
  DecisionSetupStatus,
  LabSettings,
  CostOptimizationSettingsView,
  CostOptimizationUpdate,
  GenerativeUiSettingsView,
  JobsSettingsView,
  UiAnswerValue,
  LabsView,
  ProactiveFeedbackType,
  ProactiveItem,
  ProactiveRuntimeStatus,
  ProactiveSettings,
  ModelEndpointUpdate,
  AgentConfig,
  ApprovalAnswer,
  AuthSessionView,
  ComputerInput,
  ComputerSettingsView,
  ComputerView,
  HandoverAnswer,
  HandoverInput,
  BranchPoint,
  ConversationBranchKind,
  ChatMessage,
  CheckCommand,
  CheckList,
  CheckOutcome,
  Permission,
  PermissionLevel,
  ProjectAskStartResponse,
  ProjectAskThread,
  ProjectBriefSynthesis,
  WorkspaceAskListItem,
  WorkspaceAskThread,
  ProjectStart,
  TaskReview,
  Conversation,
  ConversationGroup,
  PlannedThread,
  TaskBoard,
  TaskPartAction,
  TaskCard,
  TaskCardStatus,
  TaskMessage,
  ConversationSchedule,
  ConversationSettings,
  ConversationSummary,
  FileChange,
  FileListing,
  FilePreview,
  FileSaveRequest,
  FileFolderCreated,
  FileFolderRequest,
  FileUploadRequest,
  FileDeleteRequest,
  FileDeleted,
  FileWritten,
  GitInstallView,
  GitRequirement,
  GrokFolderTrust,
  OpenDryRunRequest,
  OpenDryRunResult,
  OpenProvider,
  InboxItem,
  InboxReadRequest,
  InboxSummary,
  CliInstallView,
  Lang,
  SandboxSetupView,
  CliLoginView,
  LoginMethod,
  LoginSessionView,
  McpServerUpdate,
  McpServerView,
  NativeItemsOff,
  NativePart,
  NativeSetup,
  PickedFolders,
  ProjectShareFileRef,
  ProjectSharePageInput,
  Provider,
  ProviderAccountUpdate,
  ProviderModels,
  RecommendationApplyRequest,
  RecommendationApplyResult,
  RecommendationDisableRequest,
  RecommendationsView,
  SkillContentUpdateResult,
  SkillPreview,
  ProviderSettingsUpdate,
  ProviderStatus,
  PushStatus,
  PushSubscriptionJson,
  ReportScreenshots,
  OutboxItem,
  CodeViewFile,
  CommandProposal,
  FixedCommand,
  FolderHandoffs,
  InteractiveSession,
  CalendarAccountUpdate,
  ConnectorsView,
  OAuthCalendar,
  OAuthClientUpdate,
  OAuthProviderId,
  OAuthSignInView,
  OAuthUse,
  OAuthView,
  MailAccountUpdate,
  NewScheduleHook,
  ScheduleUpdate,
  SearchResult,
  SkillMenu,
  SkillRequest,
  LimitsSettingsPatch,
  LimitsSettingsView,
  PreviewAutoCheckResult,
  PreviewAutoSetupRequest,
  PreviewDomainSettingsView,
  ServerLimits,
  SettingsUpdate,
  SettingsView,
  ShareFileInfo,
  ShareFileRef,
  SharedPage,
  SkillCandidate,
  ReviseTeamRequest,
  ChecksDraftRequest,
  ChecksRevision,
  GroupReorganize,
  GroupSuggestion,
  ScheduleDraftRequest,
  ScheduleRevision,
  TemplateDraftRequest,
  TemplateRevision,
  TeamPreset,
  TeamRevision,
  ToolLibraryUpdate,
  ToolLibraryView,
  MemoryNoteCreate,
  MemoryNoteUpdate,
  MemorySettings,
  MemoryView,
  SuggestionSettings,
  SuggestionsView,
  UpdateStatus,
  TtsBriefingResult,
  TtsGpuModelId,
  TtsLocalBackendId,
  TtsLocalModelId,
  TtsSettingsUpdate,
  TtsStatus,
  VoiceModelId,
  VoiceSettingsUpdate,
  VoiceStatus,
  ActiveMeetingSummary,
  MeetingAudioMode,
  MeetingContext,
  MeetingSegment,
  MeetingStream,
  MeetingSummaryRequest,
  MeetingView,
  WorkingDirectories,
  ZipCheck,
} from '../shared/types';
import { clearKey, readKey, signedOutAnswer, whileSigningIn, writeKey } from './auth';
import { currentLang, currentMessages } from './i18n';
import { markStop, stoppedSince } from './stopMarks';
import { timeoutSignal } from './util';

/**
 * How long a sign-in may take before it is given up (it is quick: the server checks a code against
 * the few live ones). Requests answered "signed out" meanwhile wait for it (`signedOutAnswer`), so
 * not for good either.
 */
export const SIGN_IN_TIMEOUT_MS = 30_000;

/** An account in a URL path: its id, or `default` for the default account. */
const accountPath = (account: string) => encodeURIComponent(account || DEFAULT_ACCOUNT);
/** An account as a query: none for the default account. */
const accountQuery = (account: string) => (account ? `?account=${encodeURIComponent(account)}` : '');

export const GIT_INSTALL_EVENT = 'relay:git-install';
export const GIT_AVAILABLE_EVENT = 'relay:git-available';

export function requestGitInstall(requirement: GitRequirement = 'git'): void {
  window.dispatchEvent(new CustomEvent(GIT_INSTALL_EVENT, { detail: requirement }));
}

const gitInstallPath = (requirement: GitRequirement) => `/api/git-install${requirement === 'gitBash' ? '?bash=1' : ''}`;

/** A request the server answered with an error; `status` is the HTTP status, `code` tells some errors apart. */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  /** The paths the error is about (the working directories that do not exist). */
  readonly paths?: string[];
  constructor(message: string, status: number, code?: string, paths?: string[]) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.paths = paths;
  }
}

/**
 * Runs `call`; if the server says working directories do not exist and `ask()` agrees (it is told
 * which: one to a line), runs it again with `createCwd: true`. Any other error, or a refusal, is thrown.
 */
/** The id the Files panel shows a project's folder under, on its board: its reads go to the project's routes. */
export const projectFilesId = (groupId: string): string => `project:${groupId}`;

/** Where the Files and App Preview routes go: a conversation's, or (`projectFilesId()`) a project's board's. */
function filesBase(id: string): string {
  return id.startsWith('project:')
    ? `/api/groups/${encodeURIComponent(id.slice('project:'.length))}`
    : `/api/conversations/${encodeURIComponent(id)}`;
}

export async function orCreateCwd<T>(call: (createCwd: boolean) => Promise<T>, ask: (missing: string) => boolean): Promise<T> {
  try {
    return await call(false);
  } catch (e) {
    if (!(e instanceof ApiError && e.code === CWD_MISSING) || !ask((e.paths ?? []).join('\n'))) throw e;
    return call(true);
  }
}

/** Every request names the UI language, so server messages come back in it. `key`: the one it sends. */
function headers(json: boolean, key: string | null): Record<string, string> {
  return {
    'X-Relay-Lang': currentLang(),
    ...(key ? { [AUTH_KEY_HEADER]: key } : {}),
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

/** The event the app listens for to show the sign-in page: the server no longer knows this browser. */
export const SIGNED_OUT_EVENT = 'relay:signed-out';

/** How a request is sent: again after an answer "signed out" (`resent`), or as the sign-in itself. */
interface Sending {
  resent?: boolean;
  signIn?: boolean;
  task?: boolean;
  keepalive?: boolean;
}

/**
 * An answer "signed out" to a request sent with `key`, read in full (`signedOutAnswer`): true when the
 * request is to be sent again with a new key. The page is told when this browser is signed out.
 */
async function signedOut(code: string | undefined, key: string | null, o: Sending): Promise<boolean> {
  // The sign-in's own request never waits for itself (and is never answered so).
  if (code !== SIGNED_OUT || o.signIn) return false;
  const answer = await signedOutAnswer(key, o.resent);
  if (answer === 'signed-out') window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  return answer === 'resend';
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal, o: Sending = {}): Promise<T> {
  const key = readKey();
  const requestHeaders = headers(method !== 'GET', key);
  if (
    (path === '/api/auth' || path === '/api/auth/login' || path === '/api/auth/restore') &&
    /Macintosh/.test(navigator.userAgent) &&
    navigator.maxTouchPoints > 1
  )
    requestHeaders['X-Relay-iPad'] = '1';
  const res = await fetch(path, {
    method,
    // Always JSON: the server rejects non-JSON writes as a CSRF guard.
    headers: requestHeaders,
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    signal,
    ...(o.keepalive ? { keepalive: true } : {}),
  });
  const data = await res.json().catch((err: unknown) => {
    if (o.task && res.ok) throw err;
    // Given up (its signal) while the answer was read: not an answer, but the request given up.
    if (signal?.aborted) throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
    return {};
  });
  if (!res.ok) {
    const err = data as { error?: string; code?: string; paths?: unknown };
    if (res.status === 401 && (await signedOut(err.code, key, o))) return request<T>(method, path, body, signal, { ...o, resent: true });
    const paths = Array.isArray(err.paths) ? err.paths.filter((p): p is string => typeof p === 'string') : undefined;
    if (err.code === GIT_MISSING) requestGitInstall();
    throw new ApiError(err.error ?? `${res.status} ${res.statusText}`, res.status, err.code, paths);
  }
  return data as T;
}

async function requestTtsAudioBlob(path: string, signal?: AbortSignal, o: Sending = {}): Promise<Blob> {
  const key = readKey();
  const res = await fetch(path, {
    method: 'GET',
    headers: headers(false, key),
    signal,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    if (res.status === 401 && (await signedOut(data.code, key, o))) return requestTtsAudioBlob(path, signal, { ...o, resent: true });
    throw new ApiError(data.error ?? `${res.status} ${res.statusText}`, res.status, data.code);
  }
  return res.blob();
}

async function requestTtsAudio(
  path: string,
  body: unknown,
  signal?: AbortSignal,
  o: Sending = {},
): Promise<{ blob: Blob; synthesizedRate?: number }> {
  const key = readKey();
  const res = await fetch(path, {
    method: 'POST',
    headers: headers(true, key),
    body: JSON.stringify(body ?? {}),
    signal,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    if (res.status === 401 && (await signedOut(data.code, key, o))) return requestTtsAudio(path, body, signal, { ...o, resent: true });
    throw new ApiError(data.error ?? `${res.status} ${res.statusText}`, res.status, data.code);
  }
  const rawRate = Number(res.headers.get('X-TTS-Synthesized-Rate'));
  const synthesizedRate = Number.isFinite(rawRate) && rawRate >= 0.5 && rawRate <= 2 ? rawRate : undefined;
  return { blob: await res.blob(), synthesizedRate };
}

// An uncertain delivery retains its ID across retries and reloads. Only the digest
// is persisted, so sending attachments does not put their contents in browser storage.
const taskAttempts = new Map<string, string>();
/**
 * `stopped`: whether the user pressed Stop in the chat since they sent it, asked after the digest, the last wait (what
 * follows runs at once, up to the request leaving): then it is not sent, refused as the server would (`STOP_HELD`), the
 * message box keeping it, and the slot of an earlier attempt left as it was, for a send that never left. `pressed`:
 * told once the first attempt of a message sent with `interrupt` leaves (Stop and ask this instead), a Stop the user
 * pressed, which the server counts as it takes the request (`Orchestrator.send()`); never for a later attempt of it,
 * which the server takes as the same request.
 */
async function postTask<T>(path: string, body: Record<string, unknown>, stopped?: () => boolean, pressed?: () => void): Promise<T> {
  const serialized = JSON.stringify({ ...body, createCwd: undefined, interrupt: undefined });
  const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const digest = crypto.subtle
    ? hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serialized))))
    : serialized;
  if (stopped?.()) throw new ApiError(currentMessages().composer.stopOutdated, 409, STOP_HELD);
  const slot = 'relay:task:' + path + ':' + digest;
  let saved = taskAttempts.get(slot);
  try {
    if (!saved && crypto.subtle) saved = sessionStorage.getItem(slot) ?? undefined;
  } catch {
    /* memory only */
  }
  // The original interrupt choice belongs to the attempt: a team may finish before the phone retries.
  const requestId = saved?.slice(0, 32) ?? hex(crypto.getRandomValues(new Uint8Array(16)));
  const interrupt = saved ? saved.endsWith('+') : body.interrupt === true;
  if (interrupt && !saved) pressed?.();
  const entry = requestId + (interrupt ? '+' : '-');
  taskAttempts.set(slot, entry);
  try {
    if (crypto.subtle) sessionStorage.setItem(slot, entry);
  } catch {
    /* memory only */
  }
  const forget = () => {
    if (taskAttempts.get(slot) !== entry) return;
    taskAttempts.delete(slot);
    try {
      if (crypto.subtle) sessionStorage.removeItem(slot);
    } catch {
      /* memory only */
    }
  };
  try {
    const payload = { ...body, ...(typeof body.interrupt === 'boolean' ? { interrupt } : {}), requestId };
    const result = await request<T>('POST', path, payload, undefined, { task: true });
    forget();
    return result;
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 400 || err.status === 404 || err.status === 409 || err.status === 422) forget();
      throw err;
    }
    throw new Error(currentMessages().chat.deliveryUnknown, { cause: err });
  }
}

async function requestText(path: string, o: Sending = {}): Promise<string> {
  const key = readKey();
  const res = await fetch(path, { headers: headers(false, key) });
  const text = await res.text();
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    let code: string | undefined;
    try {
      const err = JSON.parse(text) as { error?: string; code?: string };
      msg = err.error ?? msg;
      code = err.code;
    } catch {
      /* not JSON */
    }
    if (res.status === 401 && (await signedOut(code, key, o))) return requestText(path, { resent: true });
    if (code === GIT_MISSING) requestGitInstall();
    throw new ApiError(msg, res.status, code);
  }
  return text;
}

type ScheduleSubmission = ScheduleUpdate & {
  attachments?: AttachmentUpload[];
  removeAttachments?: string[];
  /** The reply whose proposed schedule this is, opened in the form: its card then says it was created. */
  fromProposal?: string;
};

// Keep this browser's edits in submission order, even when the drawer is closed and reopened during an upload.
const scheduleWrites = new Map<string, Promise<unknown>>();

async function writeSchedule<T>(id: string, send: () => Promise<T>): Promise<T> {
  const previous = scheduleWrites.get(id);
  const next = previous ? previous.then(send, send) : send();
  scheduleWrites.set(id, next);
  try {
    return await next;
  } finally {
    if (scheduleWrites.get(id) === next) scheduleWrites.delete(id);
  }
}

/** A file attached to a message, as sent to the server, or a folder (`files`, its `mimeType` `FOLDER_MIME_TYPE`). */
export type AttachmentUpload =
  | {
      name: string;
      mimeType: string;
      /** Base64 contents. */
      data: string;
    }
  | {
      name: string;
      mimeType: string;
      /** Each file's path in the folder (with `/`) and its base64 contents. */
      files: { path: string; data: string }[];
    };

const fileQuery = (root: string, path: string) => new URLSearchParams({ root, path }).toString();

export const api = {
  // signing in
  /** Whether the server knows this browser (always, when it takes no sign-in). */
  /** Whether this browser is signed in, whether the desktop app started the server, and whether HTTPS cookie restore is available. */
  authStatus: () => request<{ signedIn: boolean; desktop?: boolean; restore?: boolean }>('GET', '/api/auth'),
  /** Signs this browser in with a one-time code; the server sets its cookie, the key is kept here. */
  signIn: (code: string) =>
    whileSigningIn(
      (async () => {
        const timeout = timeoutSignal(SIGN_IN_TIMEOUT_MS);
        try {
          const { key } = await request<{ key?: unknown }>('POST', '/api/auth/login', { code }, timeout.signal, { signIn: true });
          // No key in the answer: none to keep (it would be the string "undefined").
          if (typeof key !== 'string') throw new Error(currentMessages().signIn.noAnswer);
          writeKey(key);
        } catch (e) {
          // The server's own answer stands, also one that came as the time ran out.
          throw timeout.signal.aborted && !(e instanceof ApiError) ? new Error(currentMessages().signIn.noAnswer) : e;
        } finally {
          timeout.clear();
        }
      })(),
    ),
  /** Restores a missing localStorage key from an inherited HTTPS `__Host-` cookie (e.g. iOS Home Screen web app). */
  restoreSession: () =>
    whileSigningIn(
      (async () => {
        const timeout = timeoutSignal(SIGN_IN_TIMEOUT_MS);
        try {
          const { key } = await request<{ key?: unknown }>('POST', '/api/auth/restore', {}, timeout.signal, { signIn: true });
          if (typeof key !== 'string') throw new Error(currentMessages().signIn.noAnswer);
          writeKey(key);
        } finally {
          timeout.clear();
        }
      })(),
    ),
  /** Live computer Tailscale setup state (installation, connection, persistent `--bg` Serve, allowed host). */
  tailscaleStatus: () => request<TailscaleSetupStatus>('GET', '/api/tailscale/status'),
  /** Configures persistent (`--bg`) Tailscale Serve sharing on this computer and saves its tailnet host. */
  tailscaleSetup: () => request<{ outcome: TailscaleSetupOutcome; status: TailscaleSetupStatus }>('POST', '/api/tailscale/setup'),
  /** A one-time code for another device (a phone), from this signed-in browser. */
  newSignInCode: () => request<{ code: string; expiresAt: number; phoneUrl?: string }>('POST', '/api/auth/codes'),
  signedInBrowsers: () => request<AuthSessionView[]>('GET', '/api/auth/sessions'),
  /** Signs a browser out; this one's key goes too when it is this one. */
  signOut: async (id: string, current: boolean) => {
    await request<{ ok: true }>('DELETE', `/api/auth/sessions/${encodeURIComponent(id)}`);
    if (current) clearKey();
  },
  // notifications
  /** The notification inbox (the sidebar's bell): every notification kept, the newest first. */
  notifications: () => request<InboxItem[]>('GET', '/api/notifications'),
  /** How many are unread and where, and the newest one's id. */
  notificationSummary: () => request<InboxSummary>('GET', '/api/notifications/summary'),
  /** Marks notifications read: these, those of one conversation, or all. */
  readNotifications: (which: InboxReadRequest) => request<{ read: number }>('POST', '/api/notifications/read', which),
  /** Removes every notification. */
  clearNotifications: () => request<{ ok: true }>('DELETE', '/api/notifications'),
  /** Whether the server sends push notifications: the key to subscribe with, or why not. */
  pushStatus: () => request<PushStatus>('GET', '/api/push'),
  /** Keeps this browser's push subscription and which alerts it wants. */
  pushSubscribe: (subscription: PushSubscriptionJson, prefs: AlertPrefs) =>
    request<{ ok: true }>('PUT', '/api/push/subscription', { subscription, prefs }),
  pushUnsubscribe: (endpoint: string) => request<{ ok: true }>('DELETE', '/api/push/subscription', { endpoint }),
  /** Has the server send this browser a test notification through its push service. */
  pushTest: (endpoint: string) => request<{ ok: true }>('POST', '/api/push/test', { endpoint }),
  /**
   * This page (`page`: its id) went to the background: kept alive as the page goes away (a phone
   * locking), so the server sends the push notifications it held for this browser now, unless another
   * page of it is still in front. Never fails.
   */
  presence: (visible: boolean, page: string) =>
    void fetch('/api/push/presence', {
      method: 'POST',
      keepalive: true,
      headers: headers(true, readKey()),
      body: JSON.stringify({ visible, page }),
    }).catch(() => undefined),
  /** The conversation's live updates. EventSource sends no headers, so the key goes in the query. */
  eventsUrl: (id: string) => {
    const key = readKey();
    return `/api/conversations/${id}/events${key ? `?key=${encodeURIComponent(key)}` : ''}`;
  },
  /** Global board/attention live updates (EventSource carries the session key in the query). */
  globalEventsUrl: (groupId?: string) => {
    const params = new URLSearchParams();
    if (groupId) params.set('groupId', groupId);
    const key = readKey();
    if (key) params.set('key', key);
    const qs = params.toString();
    return `/api/events${qs ? `?${qs}` : ''}`;
  },

  // conversations
  /**
   * `page`: this page's id, and whether it is in front: then it tells the user itself when agents
   * finish or need them, so its browser gets no push notification meanwhile.
   */
  listConversations: (page?: { id: string; inFront: boolean }) =>
    request<ConversationSummary[]>(
      'GET',
      `/api/conversations${page ? `?page=${encodeURIComponent(page.id)}${page.inFront ? '&visible=1' : ''}` : ''}`,
    ),
  getConversation: (id: string) => request<Conversation>('GET', `/api/conversations/${id}`),
  createConversation: (b: {
    title?: string;
    firstMessage?: string;
    attachments?: AttachmentUpload[];
    agents: AgentConfig[];
    settings: ConversationSettings;
    createCwd?: boolean;
    /** Started in this group or project: in it before its first turn. */
    groupId?: string;
    /** In a project: the project's tasks it depends on. */
    dependsOn?: string[];
    /** Hold the text-only first message until selected dependencies finish (`task_openings`). */
    waitForDepends?: boolean;
    /** Skills picked with `/` for the first message, each for a CLI (`newChatSkills()`'s menu). */
    skills?: SkillRequest[];
    /** Optional soft spending limit for this conversation. */
    budget?: BudgetLimit;
  }) => postTask<Conversation>('/api/conversations', b),
  updateConversation: (
    id: string,
    b: Partial<Pick<Conversation, 'title' | 'agents' | 'settings'>> & { budget?: BudgetLimit | null; createCwd?: boolean },
  ) => request<Conversation>('PATCH', `/api/conversations/${id}`, b),
  conversationBudget: (id: string) =>
    request<{ budget: BudgetLimit | null; usage: BudgetUsage; statuses: BudgetStatus[] }>('GET', `/api/conversations/${id}/budget`),
  deleteConversation: (id: string) => request<{ ok: true }>('DELETE', `/api/conversations/${id}`),
  /**
   * `groupId: null` puts it in the default group ("Other"). A move into or out of a task group is refused
   * (409) until the user confirmed its warning (`confirmTask`).
   */
  moveToGroup: (id: string, groupId: string | null, confirmTask = false) =>
    request<{ ok: true }>('PUT', `/api/conversations/${id}/group`, { groupId, ...(confirmTask ? { confirmTask: true } : {}) }),
  /**
   * The chat's folder shared with its project's (`force`: past what looked like a secret; `confirmChecks`:
   * confirm running check commands after check-config changes; `skipChecks`: bypass failed team checks on
   * the checked candidate version).
   */
  shareWithProject: (id: string, opts: boolean | { force?: boolean; skipChecks?: boolean; confirmChecks?: boolean } = false) => {
    const body = typeof opts === 'boolean' ? (opts ? { force: true } : {}) : opts;
    return request<Extract<TaskPartAction, { kind: 'share' }>>('POST', `/api/conversations/${encodeURIComponent(id)}/task-share`, body);
  },
  readTaskMessages: (groupId: string, id: string) =>
    postTask<{ ok: true }>(`/api/conversations/${encodeURIComponent(id)}/task-read`, { groupId }),
  /** What a thread of a task group is for in the task ('' clears it). */
  setTaskPurpose: (id: string, purpose: string) =>
    request<{ ok: true }>('PUT', `/api/conversations/${encodeURIComponent(id)}/task-purpose`, { purpose }),
  setTaskDepends: (id: string, dependsOn: string[]) =>
    request<{ ok: true }>('PUT', `/api/conversations/${encodeURIComponent(id)}/task-depends`, { dependsOn }),
  /** Approve a finished task's work (its review hand-back): its held messages go out and its dependents may start. */
  approveTask: (id: string) => request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/task-review`, {}),
  /** Start a task that waits for the tasks it depends on, now. */
  openTaskNow: (id: string) => request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/task-opening`, {}),
  /** Discard a task's held opening message without sending it. */
  discardTaskOpening: (id: string) => request<{ ok: true }>('DELETE', `/api/conversations/${encodeURIComponent(id)}/task-opening`),
  /** Pin it to the top of the sidebar, or unpin it. */
  pinConversation: (id: string, pinned: boolean) => request<{ ok: true }>('PUT', `/api/conversations/${id}/pin`, { pinned }),
  /** Reorder top-level conversation families within a single sidebar section (`groupId`, or `null` for Chats). */
  reorderConversations: (groupId: string | null, ids: string[]) =>
    request<{ ok: true }>('PUT', '/api/conversations/order', { groupId, ids }),
  /** Reorder pinned items (conversations, groups, and projects together) in the Pinned section. */
  reorderPinned: (items: PinnedItemRef[]) => request<{ ok: true }>('PUT', '/api/pinned/order', { items }),
  /** Set the conversation's schedule (it replaces the one there was). */
  saveSchedule: (id: string, b: ScheduleSubmission) =>
    writeSchedule(id, () => request<ConversationSchedule>('PUT', `/api/conversations/${id}/schedule`, b)),
  deleteSchedule: (id: string) => writeSchedule(id, () => request<{ ok: true }>('DELETE', `/api/conversations/${id}/schedule`)),
  /** A new schedule in a conversation of its own, whose lead agent designs the team for it now. */
  createSchedule: (b: {
    title?: string;
    settings: Partial<ConversationSettings>;
    createCwd?: boolean;
    schedule: ScheduleSubmission;
    hook?: boolean;
  }) => request<Conversation & { newHook?: NewScheduleHook }>('POST', '/api/schedules', b),
  /** Have the lead agent draft the schedule form's schedule; nothing is saved. */
  draftSchedule: (b: ScheduleDraftRequest, signal?: AbortSignal) => request<ScheduleRevision>('POST', '/api/schedules/draft', b, signal),
  /** A schedule an agent proposed in a reply: create it as it is, in the browser's time zone, or dismiss it. */
  answerProposal: (id: string, messageId: string, action: 'create' | 'dismiss', timeZone: string) =>
    writeSchedule(id, () =>
      request<ConversationSchedule | { ok: true }>('POST', `/api/conversations/${id}/messages/${messageId}/schedule`, { action, timeZone }),
    ),
  /** Answer a policy-refusal member handoff card: dismiss it, or switch/add another member to answer the original question. */
  answerPolicyHandoff: (id: string, messageId: string, body: { action: 'dismiss' } | { action: 'switch'; optionId: string }) =>
    request<{ status: 'pending' | 'switched' | 'dismissed'; added?: boolean; agentId?: string }>(
      'POST',
      `/api/conversations/${id}/messages/${messageId}/policy-handoff`,
      body,
    ),
  /** Have the lead agent design the team for the schedule's message (again). */
  designSchedule: (id: string) => request<{ ok: true }>('POST', `/api/conversations/${id}/schedule/design`),
  /** Send the schedule's message now; `queued` while the team replies, `chatId` when it opened a new conversation. */
  runSchedule: (id: string) =>
    request<{ ok: true; queued: boolean; ran?: boolean; noted?: boolean; chatId?: string }>(
      'POST',
      `/api/conversations/${id}/schedule/run`,
    ),
  /** Check what an automation that starts when something happens waits for, now: the schedule as it is then. */
  checkSchedule: (id: string) => request<ConversationSchedule | null>('POST', `/api/conversations/${id}/schedule/check`, {}),
  /** A webhook for the schedule (a new token replaces the one it had): the token, shown this once, and the address to call. */
  createScheduleHook: (id: string) => request<NewScheduleHook>('POST', `/api/conversations/${id}/schedule/hook`, {}),
  deleteScheduleHook: (id: string) => request<{ ok: true }>('DELETE', `/api/conversations/${id}/schedule/hook`),
  /** Conversations whose title or messages contain every word of `q`. */
  search: (q: string) => request<SearchResult[]>('GET', `/api/search?q=${encodeURIComponent(q)}`),
  /** The working directories to offer: the default one, then the conversations', the most recently used first. */
  cwds: () => request<WorkingDirectories>('GET', '/api/cwds'),
  /** Opens this computer's folder dialog at `start`; resolves when it closes (no `paths`: cancelled). */
  pickCwd: (start: string, signal?: AbortSignal) => request<PickedFolders>('POST', '/api/cwds/pick', { start }, signal),

  // sidebar groups
  listGroups: () => request<ConversationGroup[]>('GET', '/api/groups'),
  createGroup: (name: string) => request<ConversationGroup>('POST', '/api/groups', { name }),
  renameGroup: (id: string, name: string) => request<ConversationGroup>('PATCH', `/api/groups/${id}`, { name }),
  /** Pin a group or project to the top of the sidebar, or unpin it. */
  pinGroup: (id: string, pinned: boolean) => request<{ ok: true }>('PUT', `/api/groups/${encodeURIComponent(id)}/pin`, { pinned }),
  /** Reorder projects (`kind: 'project'`) or plain groups (`kind: 'group'`) in the sidebar. */
  reorderGroups: (kind: 'project' | 'group', ids: string[]) => request<{ ok: true }>('PUT', '/api/groups/order', { kind, ids }),
  /** Its conversations go to the default group ("Other"); a task group's board goes with it. */
  /** `chats`: its chats deleted with it, else they go back to Chats. */
  deleteGroup: (id: string, chats = false) =>
    request<{ ok: true }>('DELETE', `/api/groups/${encodeURIComponent(id)}${chats ? '?chats=delete' : ''}`),
  // task groups
  /** Make a group a task group (with its goal, when given) or a plain group again. */
  /** `root`: the project's primary folder (set once); `createRoot`: make missing folder(s); `more.extraRoots`: extra project folders. */
  setTaskGroup: (
    id: string,
    task: boolean,
    goal?: string,
    root?: string,
    createRoot = false,
    attachments?: AttachmentUpload[],
    permission?: PermissionLevel,
    more: {
      extraRoots?: string[];
      confirmRemoveExtraRoots?: boolean;
      leadReview?: boolean;
      techDepth?: TechDepth | null;
      review?: TaskReview;
      start?: ProjectStart;
      budget?: BudgetLimit | null;
      brief?: string;
      skipAdjustmentReview?: boolean;
    } = {},
  ) =>
    request<ConversationGroup>('PUT', `/api/groups/${encodeURIComponent(id)}/task`, {
      task,
      ...(goal !== undefined ? { goal } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(root ? { root } : {}),
      ...(more.extraRoots !== undefined ? { extraRoots: more.extraRoots } : {}),
      ...(createRoot ? { createRoot } : {}),
      ...(more.confirmRemoveExtraRoots ? { confirmRemoveExtraRoots: true } : {}),
      ...(permission !== undefined ? { permission } : {}),
      ...(more.leadReview !== undefined ? { leadReview: more.leadReview } : {}),
      ...(more.techDepth !== undefined ? { techDepth: more.techDepth } : {}),
      ...(more.review !== undefined ? { review: more.review } : {}),
      ...(more.start !== undefined ? { start: more.start } : {}),
      ...(more.budget !== undefined ? { budget: more.budget } : {}),
      ...(more.brief !== undefined ? { brief: more.brief } : {}),
      ...(more.skipAdjustmentReview ? { skipAdjustmentReview: true } : {}),
    }),
  taskBoard: (id: string) => request<TaskBoard>('GET', `/api/groups/${encodeURIComponent(id)}/task`),
  goalAttachment: async (id: string, fileId: string): Promise<Blob> => {
    const path = `/api/groups/${encodeURIComponent(id)}/task/attachments/${encodeURIComponent(fileId)}`;
    const res = await fetch(path, { headers: headers(false, readKey()) });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new ApiError(err.error ?? `${res.status} ${res.statusText}`, res.status, err.code);
    }
    return res.blob();
  },
  /** The lead agent plans the project's chats, in the background: for the user's review, or started at once (`auto`). */
  planProject: (id: string, mode: 'review' | 'auto', ask?: string) =>
    request<TaskBoard>('POST', `/api/groups/${encodeURIComponent(id)}/task/plan`, { mode, ...(ask ? { request: ask } : {}) }),
  /** Reads the saved lossless requirements brief (`project-brief.md`) for a project, when present. */
  projectBrief: (id: string) => request<{ brief: string }>('GET', `/api/groups/${encodeURIComponent(id)}/task/brief`),
  /** Starts a 1-on-1 requirements-clarification chat with the lead member inside the project. */
  startProjectClarification: (id: string, fromPlan = false) =>
    request<{ conversationId: string }>('POST', `/api/groups/${encodeURIComponent(id)}/task/clarify`, fromPlan ? { fromPlan: true } : {}),
  /** Starts (or reuses an in-flight) read-only background synthesis of a clarification chat into a draft goal and brief. */
  synthesizeProjectBrief: (id: string, conversationId: string, force = false) =>
    request<ProjectBriefSynthesis>('POST', `/api/groups/${encodeURIComponent(id)}/task/clarify/synthesize`, {
      conversationId,
      ...(force ? { force: true } : {}),
    }),
  /** Reads the persisted background brief synthesis state (`synthesizing`, `ready`, or `failed`) for a discovery chat. */
  getProjectBriefSynthesis: (id: string, conversationId: string) =>
    request<{ synthesis: ProjectBriefSynthesis | null }>(
      'GET',
      `/api/groups/${encodeURIComponent(id)}/task/clarify/synthesize?conversationId=${encodeURIComponent(conversationId)}`,
    ),
  /** Stops an in-flight background brief synthesis or discards its stored draft/error. */
  cancelProjectBriefSynthesis: (id: string, conversationId: string) =>
    request<{ ok: true }>(
      'DELETE',
      `/api/groups/${encodeURIComponent(id)}/task/clarify/synthesize?conversationId=${encodeURIComponent(conversationId)}`,
    ),
  /** Starts the plan's chats the user kept, then sets the plan aside. */
  startProjectPlan: (id: string, threads: PlannedThread[], version?: string) =>
    request<{ ids: string[] }>('POST', `/api/groups/${encodeURIComponent(id)}/task/plan/start`, { threads, version }),
  /** Changes one chat of the proposed plan (the board's pencil), on the plan's `version` the page shows. */
  editProjectPlan: (id: string, index: number, version: string, thread: PlannedThread, renameMentions: boolean) =>
    request<TaskBoard>('PUT', `/api/groups/${encodeURIComponent(id)}/task/plan/threads/${index}`, {
      version,
      title: thread.title,
      purpose: thread.purpose,
      message: thread.message,
      dependsOn: thread.dependsOn ?? [],
      renameMentions,
    }),
  /** The folder New project suggests for a project named `name` (in the default folder, or beside its repository). */
  projectFolder: (name: string) => request<{ path: string }>('GET', `/api/project-folder?name=${encodeURIComponent(name)}`),
  dropProjectPlan: (id: string) => request<{ ok: true }>('DELETE', `/api/groups/${encodeURIComponent(id)}/task/plan`),
  reviewProject: (id: string, version: string | null, context: string, initial = false, opts?: { briefUpdated?: boolean }) =>
    request<TaskBoard>('POST', `/api/groups/${encodeURIComponent(id)}/task/adjustments`, {
      version,
      ...(context ? { request: context } : {}),
      ...(initial ? { initial: true } : {}),
      ...(opts?.briefUpdated ? { briefUpdated: true } : {}),
    }),
  applyProjectAdjustments: (id: string, version: string, ids: string[]) =>
    request<{ ids: string[] }>('POST', `/api/groups/${encodeURIComponent(id)}/task/adjustments/apply`, { version, ids }),
  /** Edits one proposed project adjustment (`add`, `purpose`, `message`, `goal`, or `brief`) on the `version` the page shows. */
  editProjectAdjustment: (
    id: string,
    itemId: string,
    version: string,
    edit: {
      title?: string;
      purpose?: string;
      message?: string;
      goal?: string;
      brief?: string;
      dependsOn?: string[];
      renameMentions?: boolean;
    },
  ) =>
    request<TaskBoard>('PUT', `/api/groups/${encodeURIComponent(id)}/task/adjustments/${encodeURIComponent(itemId)}`, {
      version,
      ...edit,
    }),
  discardProjectAdjustments: (id: string, version: string) =>
    request<{ ok: true }>('DELETE', `/api/groups/${encodeURIComponent(id)}/task/adjustments?version=${encodeURIComponent(version)}`),
  addTaskCard: (id: string, card: { title: string; notes?: string; status?: TaskCardStatus; threadId?: string | null }) =>
    request<TaskCard>('POST', `/api/groups/${encodeURIComponent(id)}/task/cards`, card),
  updateTaskCard: (
    id: string,
    cardId: string,
    change: { title?: string; notes?: string; status?: TaskCardStatus; threadId?: string | null; approve?: boolean },
  ) => request<TaskCard>('PATCH', `/api/groups/${encodeURIComponent(id)}/task/cards/${encodeURIComponent(cardId)}`, change),
  deleteTaskCard: (id: string, cardId: string) =>
    request<{ ok: true }>('DELETE', `/api/groups/${encodeURIComponent(id)}/task/cards/${encodeURIComponent(cardId)}`),
  taskMessageHistory: (id: string, signal?: AbortSignal) =>
    request<TaskMessage[]>('GET', `/api/groups/${encodeURIComponent(id)}/task/messages`, undefined, signal),
  sendTaskMessage: (id: string, text: string, to?: string) =>
    request<TaskMessage>('POST', `/api/groups/${encodeURIComponent(id)}/task/messages`, { text, to }),
  askProject: (id: string, question: string, threadId?: string, attachments?: AttachmentUpload[]) =>
    request<ProjectAskStartResponse>('POST', `/api/groups/${encodeURIComponent(id)}/task/ask`, {
      question,
      ...(threadId ? { threadId } : {}),
      ...(attachments?.length ? { attachments } : {}),
    }),
  editProjectAsk: (id: string, askId: string, messageId: string, question: string) =>
    request<ProjectAskThread>(
      'PUT',
      `/api/groups/${encodeURIComponent(id)}/task/asks/${encodeURIComponent(askId)}/messages/${encodeURIComponent(messageId)}`,
      { question },
    ),
  retryProjectAsk: (id: string, askId: string, messageId: string) =>
    request<ProjectAskThread>(
      'POST',
      `/api/groups/${encodeURIComponent(id)}/task/asks/${encodeURIComponent(askId)}/messages/${encodeURIComponent(messageId)}/retry`,
    ),
  projectAskAttachmentUrl: (id: string, askId: string, attachmentId: string) =>
    `/api/groups/${encodeURIComponent(id)}/task/asks/${encodeURIComponent(askId)}/attachments/${encodeURIComponent(attachmentId)}`,
  projectAskThread: (id: string, askId: string, signal?: AbortSignal) =>
    request<ProjectAskThread>('GET', `/api/groups/${encodeURIComponent(id)}/task/asks/${encodeURIComponent(askId)}`, undefined, signal),
  /** Live SSE stream for Ask-the-Project text deltas and thread updates (uses header auth via fetch). */
  projectAskEvents: async (id: string, askId: string, signal: AbortSignal, resent = false): Promise<Response> => {
    const key = readKey();
    const res = await fetch(`/api/groups/${encodeURIComponent(id)}/task/asks/${encodeURIComponent(askId)}/events`, {
      headers: headers(false, key),
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (res.status === 401 && (await signedOut(err.code, key, { resent }))) {
        return api.projectAskEvents(id, askId, signal, true);
      }
      throw new ApiError(err.error ?? `${res.status} ${res.statusText}`, res.status, err.code);
    }
    return res;
  },
  stopProjectAsk: (id: string, askId: string) =>
    request<ProjectAskThread>('POST', `/api/groups/${encodeURIComponent(id)}/task/asks/${encodeURIComponent(askId)}/stop`),
  deleteProjectAsk: (id: string, askId: string) =>
    request<{ ok: true }>('DELETE', `/api/groups/${encodeURIComponent(id)}/task/asks/${encodeURIComponent(askId)}`),
  workspaceAskThreads: (signal?: AbortSignal) => request<WorkspaceAskListItem[]>('GET', '/api/workspace/asks', undefined, signal),
  workspaceAskThread: (askId?: string, signal?: AbortSignal) =>
    request<WorkspaceAskThread>(
      'GET',
      askId ? `/api/workspace/asks/${encodeURIComponent(askId)}` : '/api/workspace/ask',
      undefined,
      signal,
    ),
  coaching: (conversationId?: string, signal?: AbortSignal) =>
    request<CoachingSnapshot>(
      'GET',
      conversationId ? `/api/coaching?conversationId=${encodeURIComponent(conversationId)}` : '/api/coaching',
      undefined,
      signal,
    ),
  /** Live SSE stream for global Ask-the-Lead text deltas, thread updates, and thread list updates (uses header auth via fetch). */
  workspaceAskEvents: async (signal: AbortSignal, resent = false): Promise<Response> => {
    const key = readKey();
    const res = await fetch('/api/workspace/ask/events', {
      headers: headers(false, key),
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (res.status === 401 && (await signedOut(err.code, key, { resent }))) {
        return api.workspaceAskEvents(signal, true);
      }
      throw new ApiError(err.error ?? `${res.status} ${res.statusText}`, res.status, err.code);
    }
    return res;
  },
  askWorkspace: (
    question: string,
    attachments?: AttachmentUpload[],
    coachingStage?: import('../shared/types').CoachingStageId,
    threadId?: string,
  ) =>
    request<WorkspaceAskThread>('POST', '/api/workspace/ask', {
      question,
      ...(threadId ? { threadId } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(coachingStage ? { coachingStage } : {}),
    }),
  editWorkspaceAsk: (messageId: string, question: string, askId?: string) =>
    request<WorkspaceAskThread>(
      'PUT',
      askId
        ? `/api/workspace/asks/${encodeURIComponent(askId)}/messages/${encodeURIComponent(messageId)}`
        : `/api/workspace/ask/messages/${encodeURIComponent(messageId)}`,
      { question },
    ),
  retryWorkspaceAsk: (messageId: string, askId?: string) =>
    request<WorkspaceAskThread>(
      'POST',
      askId
        ? `/api/workspace/asks/${encodeURIComponent(askId)}/messages/${encodeURIComponent(messageId)}/retry`
        : `/api/workspace/ask/messages/${encodeURIComponent(messageId)}/retry`,
    ),
  workspaceAskAttachmentUrl: (attachmentId: string) => `/api/workspace/ask/attachments/${encodeURIComponent(attachmentId)}`,
  stopWorkspaceAsk: (askId?: string) =>
    request<WorkspaceAskThread>('POST', askId ? `/api/workspace/asks/${encodeURIComponent(askId)}/stop` : '/api/workspace/ask/stop'),
  deleteWorkspaceAsk: (askId: string) => request<{ ok: true }>('DELETE', `/api/workspace/asks/${encodeURIComponent(askId)}`),
  clearWorkspaceAsk: () => request<WorkspaceAskThread>('DELETE', '/api/workspace/ask'),
  handleTaskMessage: (id: string, messageId: string) =>
    request<{ ok: true }>('PATCH', `/api/groups/${encodeURIComponent(id)}/task/messages/${encodeURIComponent(messageId)}`, {
      handled: true,
    }),
  /** The lead agent's suggestions for the groups (`request`: what the user wants, if they say); nothing changes. */
  suggestGroups: (text: string, signal?: AbortSignal) => request<GroupSuggestion>('POST', '/api/groups/suggest', { request: text }, signal),
  /** The suggestions the user took, applied together. */
  reorganizeGroups: (b: GroupReorganize) =>
    request<{ groups: ConversationGroup[]; created: ConversationGroup[] }>('POST', '/api/groups/reorganize', b),
  /** While the team replies the message waits for the next turn (`queued`); `interrupt` stops the team and sends it now. */
  /** `skills`: those picked with `/` (one goes to its member alone; several through the team). */
  /** `since`: the user's Stops in this chat as they pressed Send (`stopMark()`): one pressed since keeps it from going. */
  send: (
    id: string,
    text: string,
    attachments: AttachmentUpload[] = [],
    interrupt = false,
    followUp?: string,
    skills?: SkillRequest[],
    since?: number,
  ) =>
    postTask<{ ok: true; queued: boolean }>(
      `/api/conversations/${id}/messages`,
      {
        text,
        attachments,
        interrupt,
        followUp,
        ...(skills?.length ? { skills } : {}),
      },
      () => stoppedSince(id, since),
      () => markStop(id),
    ),
  /** The message box's `/` menu: the skills of the agents a message can be for. */
  skills: (id: string, signal?: AbortSignal) => request<SkillMenu>('GET', `/api/conversations/${id}/skills`, undefined, signal),
  /**
   * The `/` menu of a chat not made yet (New chat, New automation, New project): what a chat with no team in these
   * folders and with this permission lists.
   */
  newChatSkills: (b: { cwd?: string; extraCwds?: string[]; permission?: Permission }, signal?: AbortSignal) =>
    request<SkillMenu>('POST', '/api/new-chat/skills', b, signal),
  /** Take back a message still waiting to be delivered; returns it. */
  withdraw: (id: string, messageId: string) => request<ChatMessage>('DELETE', `/api/conversations/${id}/queue/${messageId}`),
  attachmentUrl: (convId: string, attachmentId: string) => `/api/conversations/${convId}/attachments/${attachmentId}`,
  /** Serves the images, videos and audio a message embeds or plays; add `?path=`. */
  mediaBase: (convId: string, messageId: string) => `/api/conversations/${convId}/messages/${messageId}/media`,
  /** Serves the images, videos and audio a private side follow-up reply embeds or plays; add `?path=`. */
  sideFollowUpMediaBase: (convId: string, threadId: string, sideMessageId: string) =>
    `/api/conversations/${encodeURIComponent(convId)}/side-follow-ups/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(sideMessageId)}/media`,
  /** Downloads the files a message links to; add `?path=`. */
  downloadBase: (convId: string, messageId: string) => `/api/conversations/${convId}/messages/${messageId}/download`,
  resend: (id: string, messageId: string, text: string) =>
    request<{ ok: true }>('PUT', `/api/conversations/${id}/messages/${messageId}`, { text }),
  retry: (id: string, messageId: string) => request<{ ok: true }>('POST', `/api/conversations/${id}/messages/${messageId}/retry`),
  cancelLimitRetry: (id: string, messageId: string) =>
    request<{ ok: true }>('DELETE', `/api/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/limit-retry`),
  reviewAgain: (id: string, messageId: string) => request<{ ok: true }>('POST', `/api/conversations/${id}/messages/${messageId}/review`),
  /** Send a private side follow-up question on one finished agent reply (whole reply or selected text). */
  sendSideFollowUp: (
    id: string,
    b: {
      messageId: string;
      text: string;
      attachments?: AttachmentUpload[];
      threadId?: string;
      kind?: 'message' | 'selection';
      quote?: string;
      quoteOccurrence?: number;
    },
  ) =>
    request<{ ok: true; threadId: string; userMessageId: string; agentMessageId: string }>(
      'POST',
      `/api/conversations/${encodeURIComponent(id)}/side-follow-ups`,
      b,
    ),
  /** Stop an active private side follow-up turn. */
  stopSideFollowUp: (id: string, threadId: string) =>
    request<{ ok: true; stopped: boolean }>(
      'POST',
      `/api/conversations/${encodeURIComponent(id)}/side-follow-ups/${encodeURIComponent(threadId)}/stop`,
    ),
  /** Edit a private side follow-up user question and resend from there (dropping later messages in that thread). */
  resendSideFollowUp: (id: string, threadId: string, sideMessageId: string, text: string) =>
    request<{ ok: true; threadId: string; userMessageId: string; agentMessageId: string }>(
      'PUT',
      `/api/conversations/${encodeURIComponent(id)}/side-follow-ups/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(sideMessageId)}`,
      { text },
    ),
  /** Retry a failed or stopped agent reply in a private side follow-up thread. */
  retrySideFollowUp: (id: string, threadId: string, sideMessageId: string) =>
    request<{ ok: true; threadId: string; userMessageId: string; agentMessageId: string }>(
      'POST',
      `/api/conversations/${encodeURIComponent(id)}/side-follow-ups/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(sideMessageId)}/retry`,
    ),
  /** A new conversation with the messages up to and including this agent reply; returns it. */
  branchPoint: (id: string, messageId?: string) =>
    request<BranchPoint | null>(
      'GET',
      `/api/conversations/${encodeURIComponent(id)}/branch-point${messageId ? '?' + new URLSearchParams({ messageId }) : ''}`,
    ),
  branch: (id: string, messageId: string, kind: ConversationBranchKind = 'child') =>
    request<Conversation>(
      'POST',
      `/api/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/branch?kind=${kind}`,
    ),
  answerApproval: (id: string, approvalId: string, answer: ApprovalAnswer) =>
    request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/approvals/${encodeURIComponent(approvalId)}`, answer),
  explainApproval: (id: string, approvalId: string) =>
    request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/approvals/${encodeURIComponent(approvalId)}/explain`, {}),
  /** The user's answer to a hand-over of the chat's browser: start it, decline it, hand it back or cancel it. */
  answerHandover: (id: string, handoverId: string, answer: HandoverAnswer) =>
    request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/handovers/${encodeURIComponent(handoverId)}`, answer),
  /**
   * A hand-over's screencast, as the server streams it (SSE). Read with fetch, not EventSource, so that
   * the key goes in its header like every other request's.
   */
  handoverScreen: async (id: string, handoverId: string, signal: AbortSignal): Promise<Response> => {
    const res = await fetch(`/api/conversations/${encodeURIComponent(id)}/handovers/${encodeURIComponent(handoverId)}/screen`, {
      headers: headers(false, readKey()),
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      throw new ApiError(err.error ?? `${res.status} ${res.statusText}`, res.status, err.code);
    }
    return res;
  },
  /** What the user did in a hand-over's screencast panel, in order. */
  handoverInput: (id: string, handoverId: string, events: HandoverInput[]) =>
    request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/handovers/${encodeURIComponent(handoverId)}/input`, {
      events,
    }),
  /** The chat's computer (a Cua desktop): where it stands, who has control, what was done on it lately. */
  computer: (id: string) => request<ComputerView>('GET', `/api/conversations/${encodeURIComponent(id)}/computer`),
  /** Start it, take control of it, hand it back (with a note for an agent that asked), or turn it off. */
  computerAction: (id: string, action: 'start' | 'take' | 'return' | 'stop', note?: string) =>
    request<ComputerView>('POST', `/api/conversations/${encodeURIComponent(id)}/computer`, { action, ...(note ? { note } : {}) }),
  /** Remove Cua: this server's computers, Cua's downloads (unless another sandbox uses them), and Harness Relay's own copy. */
  removeCua: () => request<ComputerSettingsView>('POST', '/api/computer/remove', {}),
  rollbackCua: () => request<ComputerSettingsView>('POST', '/api/computer/rollback', {}),
  downloadComputerImage: () => request<ComputerSettingsView>('POST', '/api/computer/image', {}),
  setupComputerDocker: () => request<ComputerSettingsView>('POST', '/api/computer/docker/setup', {}),
  computerImage: () => request<{ image: ComputerSettingsView['image'] | null }>('GET', '/api/computer/image'),
  cancelComputerImage: () => request<{ image: ComputerSettingsView['image'] | null }>('DELETE', '/api/computer/image'),
  /** Delete one of this server's computers by its name (Settings' list). */
  deleteComputerNamed: (name: string) => request<{ ok: true }>('DELETE', `/api/computers/${encodeURIComponent(name)}`),
  /** The computer's panel, as the server streams it (SSE, read with fetch so that the key goes in its header). */
  computerScreen: async (id: string, signal: AbortSignal): Promise<Response> => {
    const res = await fetch(`/api/conversations/${encodeURIComponent(id)}/computer/screen`, { headers: headers(false, readKey()), signal });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      throw new ApiError(err.error ?? `${res.status} ${res.statusText}`, res.status, err.code);
    }
    return res;
  },
  /** What the user did in the computer's panel, in order, while they have control. */
  computerInput: (id: string, events: ComputerInput[]) =>
    request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/computer/input`, { events }),
  /** A link to Cua's own viewer of the computer, through Harness Relay's proxy: input only while the user has control. */
  computerViewer: (id: string) =>
    request<{ url: string; viewOnly: boolean }>('POST', `/api/conversations/${encodeURIComponent(id)}/computer/viewer`, {}),
  /** Settings → Common apps → Computer: Cua here, and the chats' computers; `check` asks what this computer can run. */
  computerSettings: (check = false) => request<ComputerSettingsView>('GET', '/api/computer' + (check ? '?check=1' : '')),
  connectors: () => request<ConnectorsView>('GET', '/api/connectors'),
  saveMailAccount: (id: string, b: MailAccountUpdate) => request<ConnectorsView>('PUT', `/api/connectors/mail/${id}`, b),
  addDiscoveredCalendar: (b: CalendarAccountUpdate) => request<ConnectorsView>('POST', '/api/connectors/calendar', b),
  saveCalendarAccount: (id: string, b: CalendarAccountUpdate) => request<ConnectorsView>('PUT', `/api/connectors/calendar/${id}`, b),
  deleteConnector: (kind: 'mail' | 'calendar', id: string) => request<ConnectorsView>('DELETE', `/api/connectors/${kind}/${id}`),
  testConnector: (kind: 'mail' | 'calendar', id: string) =>
    request<{ ok: boolean; message?: string; error?: string }>('POST', `/api/connectors/${kind}/${id}/test`, {}),
  discoverCalendars: (b: { url: string; username: string; password?: string; id?: string }, signal?: AbortSignal) =>
    request<{ ok: boolean; calendars?: { name: string; url: string }[]; error?: string }>(
      'POST',
      '/api/connectors/calendar/discover',
      b,
      signal,
    ),
  /** Accounts that sign in with OAuth, and the apps they sign in with: never a token. */
  oauth: () => request<OAuthView>('GET', '/api/oauth'),
  setOAuthClientDisabled: (provider: OAuthProviderId, disabled: boolean) =>
    request<OAuthView>('PATCH', `/api/oauth/clients/${provider}`, { disabled }),
  saveOAuthClient: (provider: OAuthProviderId, b: OAuthClientUpdate) => request<OAuthView>('PUT', `/api/oauth/clients/${provider}`, b),
  /** A sign-in for its uses: the provider's page sends the browser back to this page's own origin when it is on this computer. */
  /** `account`: the account signing in again, or for another use (its uses are asked for too, its address is the page's hint). */
  startOAuthSignIn: (provider: OAuthProviderId, uses: OAuthUse[], device = false, account?: string) =>
    request<OAuthSignInView>('POST', '/api/oauth/signins', {
      provider,
      uses,
      origin: location.origin,
      device,
      ...(account ? { account } : {}),
    }),
  oauthSignIn: (id: string) => request<OAuthSignInView>('GET', `/api/oauth/signins/${id}`),
  pasteOAuthAddress: (id: string, address: string) => request<OAuthSignInView>('POST', `/api/oauth/signins/${id}/address`, { address }),
  cancelOAuthSignIn: (id: string) => request<{ ok: true }>('DELETE', `/api/oauth/signins/${id}`),
  /** The user confirmed where a sign-in's page is (`OAuthSignInView.confirm`): the page comes back to open. */
  confirmOAuthSignIn: (id: string) => request<OAuthSignInView>('POST', `/api/oauth/signins/${id}/confirm`, {}),
  /** The page the provider sent the browser back to posts what it got: its state is the proof (no sign-in needed). */
  oauthCallback: (b: { state?: string; code?: string; error?: string; iss?: string }) =>
    request<{
      status: OAuthSignInView['status'];
      provider: OAuthSignInView['provider'];
      email?: string;
      server?: string;
      app?: McpServerView['app'];
      error?: string;
    }>('POST', '/api/oauth/callback', b),
  oauthCalendars: (id: string) => request<OAuthCalendar[]>('GET', `/api/oauth/accounts/${id}/calendars`),
  addOAuthCalendar: (id: string, b: { name: string; url: string }) =>
    request<ConnectorsView>('POST', `/api/oauth/accounts/${id}/calendars`, b),
  /** An account's mail account, for the mail tools (it must have signed in for mail). */
  addOAuthMail: (id: string) => request<ConnectorsView>('POST', `/api/oauth/accounts/${id}/mail`, {}),
  removeOAuthDrive: (id: string) => request<OAuthView>('DELETE', `/api/oauth/accounts/${id}/drive`),
  removeOAuthAccount: (id: string) =>
    request<OAuthView & { connectors: ConnectorsView; permissionsPages?: string[] }>('DELETE', `/api/oauth/accounts/${id}`),
  /** A secrets card's answer: the values (kept for its working directory, never shown again), or none. */
  answerSecrets: (id: string, messageId: string, partId: string, b: { values?: Record<string, string>; decline?: boolean }) =>
    request<{ ok: true }>(
      'POST',
      `/api/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/secrets/${encodeURIComponent(partId)}`,
      b,
    ),
  /** A proposed fixed command's card: save it (with edits), dismiss it, or tell the team about it (with its last run: `share`). */
  commandCard: (
    id: string,
    messageId: string,
    partId: string,
    action: 'save' | 'dismiss' | 'continue' | 'share',
    edits?: Partial<CommandProposal>,
    digest?: string,
  ) =>
    request<FixedCommand | { ok: true }>(
      'POST',
      `/api/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/commands/${encodeURIComponent(partId)}`,
      { action, ...(edits ? { edits } : {}), ...(digest ? { digest } : {}) },
    ),
  /** The code a proposed fixed command would run, and its digest, which Save sends back. */
  commandCode: (id: string, messageId: string, partId: string, edits?: Partial<CommandProposal>) =>
    request<{ diff: string; files: CodeViewFile[]; missing: string[]; elsewhere: string[]; digest: string }>(
      'POST',
      `/api/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/commands/${encodeURIComponent(partId)}`,
      { action: 'code', ...(edits ? { edits } : {}) },
    ),
  /** An interactive command's card: start it, type a line into it, answer its password helper, cancel it, send its output to the team, or not run it. */
  interactiveCard: (
    id: string,
    messageId: string,
    partId: string,
    b:
      | { action: 'start'; workdir: boolean; seen: string[] }
      | { action: 'input'; text: string; hidden: boolean }
      | { action: 'answer'; askId: string; text?: string }
      | { action: 'cancel' | 'send' | 'dismiss' },
  ) =>
    request<InteractiveSession | { ok: true }>(
      'POST',
      `/api/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/interactive/${encodeURIComponent(partId)}`,
      b,
    ),
  /** Try a saved fixed command (in the background: its card follows it). */
  tryCommand: (id: string, commandId: string, b: { extra?: string; stdin?: string; confirm?: boolean }) =>
    request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/commands/${encodeURIComponent(commandId)}/try`, b),
  /** Stop a background job of this chat (its card's Stop). */
  stopJob: (id: string, jobId: string) =>
    request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/jobs/${encodeURIComponent(jobId)}/stop`, {}),
  /** Stop a fixed command's run that this chat's card follows. */
  stopCommand: (id: string, commandId: string) =>
    request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/commands/${encodeURIComponent(commandId)}/stop`, {}),
  /** Approve what changed in a fixed command's code: the code whose diff had this digest is pinned again (nothing runs). */
  approveCommand: (id: string, commandId: string, digest: string) =>
    request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/commands/${encodeURIComponent(commandId)}/approve`, {
      digest,
    }),
  /** The fixed commands of a chat's working directory. */
  conversationCommands: (id: string) => request<FixedCommand[]>('GET', `/api/conversations/${encodeURIComponent(id)}/commands`),
  commandDiff: (id: string, commandId: string) =>
    request<{ changed: string[]; diff: string; files: CodeViewFile[]; missing: string[]; digest: string }>(
      'GET',
      `/api/conversations/${encodeURIComponent(id)}/commands/${encodeURIComponent(commandId)}/diff`,
    ),
  /** Settings: every working directory's secrets (names) and fixed commands. */
  handoffs: () => request<{ storage: boolean; folders: FolderHandoffs[] }>('GET', '/api/handoffs'),
  setHandoffSecret: (folder: string, name: string, value: string) =>
    request<{ ok: true }>('PUT', '/api/handoffs/secrets', { folder, name, value }),
  deleteHandoffSecret: (folder: string, name: string) => request<{ ok: true }>('POST', '/api/handoffs/secrets/delete', { folder, name }),
  deleteFixedCommand: (commandId: string) => request<{ ok: true }>('DELETE', `/api/handoffs/commands/${encodeURIComponent(commandId)}`),
  /** A steps card, while the team waits for the user: tick a step (by index) or untick it. */
  tickStep: (id: string, messageId: string, index: number, done: boolean) =>
    request<{ ok: true }>('PUT', `/api/conversations/${id}/messages/${messageId}/steps/${index}`, { done }),
  /** Answer it: posted as the user's message, and the team goes on with the agent that asked. */
  answerSteps: (id: string, messageId: string, answer: { done: number[]; stuckAt?: number; note?: string }) =>
    request<{ ok: true; queued: boolean }>('POST', `/api/conversations/${id}/messages/${messageId}/steps/answer`, answer),
  /** Send or discard what an agent asked to send (an outbox item); only Send sends it. */
  answerOutbox: (id: string, itemId: string, action: 'send' | 'discard') =>
    request<OutboxItem>('POST', `/api/conversations/${id}/outbox/${itemId}`, { action }),
  confirmPlan: (id: string, messageId: string, applyRecommendations?: string[]) =>
    request<{ ok: true }>(
      'POST',
      `/api/conversations/${id}/messages/${messageId}/confirm-plan`,
      applyRecommendations?.length ? { applyRecommendations } : undefined,
    ),
  skipDesignClarify: (id: string) => request<{ ok: true }>('POST', `/api/conversations/${encodeURIComponent(id)}/clarify/skip`),
  applyPlanRecommendations: (id: string, messageId: string, itemIds: string[]) =>
    request<{ applied: string[]; needsSignIn: string[]; needsConnection: string[] }>(
      'POST',
      `/api/conversations/${id}/messages/${messageId}/recommendations/apply`,
      { itemIds },
    ),
  dismissPlanRecommendation: (id: string, messageId: string, itemId: string, disable = false) =>
    request<{ ok: true }>('POST', `/api/conversations/${id}/messages/${messageId}/recommendations/dismiss`, { itemId, disable }),
  declinePlan: (id: string, messageId: string) =>
    request<{ ok: true }>('POST', `/api/conversations/${id}/messages/${messageId}/decline-plan`),
  /** Lead review on or off (at any time); returns whether it is on now. */
  setLeadReview: (id: string, on: boolean) => request<{ leadReview: boolean }>('PUT', `/api/conversations/${id}/lead-review`, { on }),
  /** Steering on or off, at any time (also while the team replies). */
  setSteer: (id: string, on: boolean) => request<{ steer: boolean }>('PUT', `/api/conversations/${id}/steer`, { on }),
  /** Team checks: the latest result's card. */
  recheckChecks: (id: string, messageId: string, confirm = false) =>
    request<ChatMessage>('POST', `/api/conversations/${id}/checks/${messageId}/recheck`, confirm ? { confirm } : {}),
  tryCheck: (id: string, command: CheckCommand, permission?: Permission) =>
    request<CheckOutcome>('POST', `/api/conversations/${id}/checks/try`, { command, ...(permission ? { permission } : {}) }),
  checksEnvironment: () => request<{ platform: string; sandbox?: string }>('GET', '/api/checks/environment'),
  /** Have the lead agent draft team checks (reading the project, when there is one); nothing is saved. */
  draftChecks: (b: ChecksDraftRequest, signal?: AbortSignal) => request<ChecksRevision>('POST', '/api/checks/draft', b, signal),
  skipChecks: (id: string, messageId: string) => request<ChatMessage>('POST', `/api/conversations/${id}/checks/${messageId}/skip`, {}),
  fixChecks: (id: string, messageId: string, agentId: string) =>
    request<{ ok: true }>('POST', `/api/conversations/${id}/checks/${messageId}/fix`, { agentId }),
  savePlan: (id: string, messageId: string, name?: string) =>
    request<TeamPreset>('POST', `/api/conversations/${id}/messages/${messageId}/save-plan`, { name }),
  /** Ask the lead agent to change the team being edited (nothing is saved); aborting `signal` stops it. */
  reviseTeam: (id: string, b: ReviseTeamRequest, signal?: AbortSignal) =>
    request<TeamRevision>('POST', `/api/conversations/${id}/revise-team`, b, signal),
  stop: (id: string) => {
    markStop(id);
    return request<{ ok: true }>('POST', `/api/conversations/${id}/stop`);
  },
  /**
   * Put the conversation's shared page (made by sharePage.tsx) on the web as a secret gist; `upTo`: the
   * reply it ends with; `files`: the links to the files that go along, into a gist of their own (the page's
   * placeholder links name them by their place here).
   */
  share: (id: string, html: string, upTo?: string, files: ShareFileRef[] = []) =>
    request<SharedPage>('POST', `/api/conversations/${id}/share`, { html, upTo, files }),
  /** The files these links of the shared messages point to: each once, with its size, or why it cannot go along. */
  shareFiles: (id: string, files: ShareFileRef[], upTo?: string) =>
    request<{ files: ShareFileInfo[] }>('POST', `/api/conversations/${id}/share/files`, { files, upTo }),
  /** Put a project's multi-file shared pages (`index.html` + `task-<n>.html`) on the web as a secret gist. */
  shareProject: (
    groupId: string,
    payload: { indexHtml: string; pages: ProjectSharePageInput[]; files?: ProjectShareFileRef[]; taskIds?: string[] },
  ) => request<SharedPage>('POST', `/api/groups/${encodeURIComponent(groupId)}/task/share`, payload),
  /** Check files linked across a project's tasks and goal attachments before creating a project share. */
  shareProjectFiles: (groupId: string, files: ProjectShareFileRef[], taskIds?: string[]) =>
    request<{ files: ShareFileInfo[] }>('POST', `/api/groups/${encodeURIComponent(groupId)}/task/share/files`, { files, taskIds }),
  /** The conversations shared so far, the newest first. */
  listShares: () => request<SharedPage[]>('GET', '/api/shares'),
  /** Delete a share's gist (its link stops working) and forget it. */
  deleteShare: (id: string) => request<{ ok: true }>('DELETE', `/api/shares/${id}`),
  messageDiff: (id: string, messageId: string) => requestText(`/api/conversations/${id}/messages/${messageId}/diff`),
  /** `agentId`: an agent's, or `TEAM_WORKTREE` for the team's own worktrees. */
  agentDiff: (id: string, agentId: string) => requestText(`/api/conversations/${id}/agents/${encodeURIComponent(agentId)}/diff`),
  /** Team checks run first: one that does not pass applies nothing (`held`, its card's id), unless `force`. */
  applyAgent: (id: string, agentId: string, o: { force?: boolean; confirm?: boolean } = {}) =>
    request<{ ok: true; files: FileChange[]; held?: string }>(
      'POST',
      `/api/conversations/${id}/agents/${encodeURIComponent(agentId)}/apply`,
      o.force || o.confirm ? o : undefined,
    ),

  // presets
  listPresets: () => request<TeamPreset[]>('GET', '/api/presets'),
  savePreset: (p: Partial<TeamPreset>) => request<TeamPreset>('POST', '/api/presets', p),
  /** Have the lead agent draft the template editor's template; nothing is saved. */
  draftTemplate: (b: TemplateDraftRequest, signal?: AbortSignal) => request<TemplateRevision>('POST', '/api/presets/draft', b, signal),
  deletePreset: (id: string) => request<{ ok: true }>('DELETE', `/api/presets/${id}`),

  // settings & providers
  // Tool library
  tools: () => request<ToolLibraryView>('GET', '/api/tools'),
  updateTools: (b: ToolLibraryUpdate) => request<ToolLibraryView>('PUT', '/api/tools', b),
  toolRecommendations: () => request<RecommendationsView>('GET', '/api/tools/recommendations'),
  applyRecommendations: (b: RecommendationApplyRequest) =>
    request<RecommendationApplyResult>('POST', '/api/tools/recommendations/apply', b),
  disableRecommendation: (b: RecommendationDisableRequest) =>
    request<{ library: ToolLibraryView; recommendations: RecommendationsView }>('POST', '/api/tools/recommendations/disable', b),
  removeRecommendation: (itemId: string) =>
    request<{ library: ToolLibraryView; recommendations: RecommendationsView }>('POST', '/api/tools/recommendations/remove', { itemId }),
  removeRecommendations: (itemIds: string[]) =>
    request<{ library: ToolLibraryView; recommendations: RecommendationsView }>('POST', '/api/tools/recommendations/remove', { itemIds }),
  previewRecommendedSkill: (itemId: string) =>
    request<SkillPreview>('GET', `/api/tools/recommendations/preview?itemId=${encodeURIComponent(itemId)}`),
  previewLibrarySkill: (path: string) => request<SkillPreview>('GET', `/api/tools/skills/preview?path=${encodeURIComponent(path)}`),
  updateLibrarySkillContent: (path: string, content: string) =>
    request<SkillContentUpdateResult>('PUT', '/api/tools/skills/content', { path, content }),
  resetLibrarySkillContent: (path: string) => request<SkillContentUpdateResult>('POST', '/api/tools/skills/reset', { path }),
  saveRecommendedCommand: (b: SaveRecommendedCommandRequest) =>
    request<SaveRecommendedCommandResult>('POST', '/api/tools/recommendations/command', b),
  installRecommendedCli: (itemId: string) =>
    request<{ installed: { installed: true; managed: true; version: string }; recommendations: RecommendationsView }>(
      'POST',
      '/api/tools/recommendations/cli/install',
      { itemId },
    ),
  removeRecommendedCli: (itemId: string) =>
    request<{ removed: { removed: true }; recommendations: RecommendationsView }>('POST', '/api/tools/recommendations/cli/remove', {
      itemId,
    }),
  // Long-term memory: each change answers with the whole view.
  memory: () => request<MemoryView>('GET', '/api/memory'),
  memorySettings: (s: Partial<MemorySettings>) => request<MemoryView>('PUT', '/api/memory/settings', s),
  addMemoryNote: (n: MemoryNoteCreate) => request<MemoryView>('POST', '/api/memory/notes', n),
  editMemoryNote: (id: string, patch: MemoryNoteUpdate) =>
    request<MemoryView>('PATCH', `/api/memory/notes/${encodeURIComponent(id)}`, patch),
  deleteMemoryNote: (id: string) => request<MemoryView>('DELETE', `/api/memory/notes/${encodeURIComponent(id)}`),
  tidyMemory: () => request<MemoryView>('POST', '/api/memory/tidy'),
  previewTidyMemory: () => request<{ preview: MemoryTidyPreview; view: MemoryView }>('POST', '/api/memory/tidy', { dryRun: true }),
  memoryTidyRuns: (limit = 20) => request<{ runs: MemoryTidyRunRecord[] }>('GET', `/api/memory/tidy-runs?limit=${limit}`),
  attention: (groupId?: string) =>
    request<AttentionDigest>('GET', groupId ? `/api/groups/${encodeURIComponent(groupId)}/task/attention` : '/api/attention'),
  dismissExpiredApproval: (convId: string, approvalId: string) =>
    request<{ expiredApprovals: ExpiredApprovalRecord[] }>(
      'POST',
      `/api/conversations/${encodeURIComponent(convId)}/expired-approvals/${encodeURIComponent(approvalId)}/dismiss`,
    ),
  rerunExpiredApproval: (convId: string, approvalId: string) =>
    request<{ ok: true; expiredApprovals: ExpiredApprovalRecord[] }>(
      'POST',
      `/api/conversations/${encodeURIComponent(convId)}/expired-approvals/${encodeURIComponent(approvalId)}/rerun`,
    ),
  projectLedger: (groupId: string) =>
    request<{ entries: ProjectLedgerEntry[] }>('GET', `/api/groups/${encodeURIComponent(groupId)}/task/ledger`),
  addProjectLedger: (groupId: string, b: { category: LedgerCategory; text: string; shared?: boolean }) =>
    request<{ entry: ProjectLedgerEntry; entries: ProjectLedgerEntry[] }>(
      'POST',
      `/api/groups/${encodeURIComponent(groupId)}/task/ledger`,
      b,
    ),
  updateProjectLedger: (
    groupId: string,
    entryId: string,
    b: { category?: LedgerCategory; text?: string; state?: 'active' | 'archived'; shared?: boolean },
  ) =>
    request<{ entry: ProjectLedgerEntry; entries: ProjectLedgerEntry[] }>(
      'PATCH',
      `/api/groups/${encodeURIComponent(groupId)}/task/ledger/${encodeURIComponent(entryId)}`,
      b,
    ),
  deleteProjectLedger: (groupId: string, entryId: string) =>
    request<{ entries: ProjectLedgerEntry[] }>(
      'DELETE',
      `/api/groups/${encodeURIComponent(groupId)}/task/ledger/${encodeURIComponent(entryId)}`,
    ),
  // Cross-project links, Lead-to-Lead relays, and global cross-project map (Phase 1 - 3).
  projectsMap: () => request<ProjectsMapPayload>('GET', '/api/projects/map'),
  projectLinks: (groupId: string) =>
    request<{ links: ProjectLink[]; linkedProjects: LinkedProjectSummary[] }>(
      'GET',
      `/api/groups/${encodeURIComponent(groupId)}/task/links`,
    ),
  createProjectLink: (groupId: string, b: { targetGroupId: string; relation: ProjectLinkRelation; note?: string }) =>
    request<{ link: ProjectLink; linkedProjects: LinkedProjectSummary[] }>(
      'POST',
      `/api/groups/${encodeURIComponent(groupId)}/task/links`,
      b,
    ),
  updateProjectLink: (groupId: string, linkId: string, b: { relation?: ProjectLinkRelation; note?: string }) =>
    request<{ link: ProjectLink; linkedProjects: LinkedProjectSummary[] }>(
      'PATCH',
      `/api/groups/${encodeURIComponent(groupId)}/task/links/${encodeURIComponent(linkId)}`,
      b,
    ),
  deleteProjectLink: (groupId: string, linkId: string) =>
    request<{ linkedProjects: LinkedProjectSummary[] }>(
      'DELETE',
      `/api/groups/${encodeURIComponent(groupId)}/task/links/${encodeURIComponent(linkId)}`,
    ),
  projectRelays: (groupId: string) =>
    request<{ relays: CrossProjectRelay[] }>('GET', `/api/groups/${encodeURIComponent(groupId)}/task/relays`),
  sendProjectRelay: (groupId: string, b: { targetGroupId: string; intent: CrossProjectIntent; text: string; threadId?: string }) =>
    request<{ relay?: CrossProjectRelay; relays: CrossProjectRelay[] }>(
      'POST',
      `/api/groups/${encodeURIComponent(groupId)}/task/relays`,
      b,
    ),
  approveProjectRelay: (groupId: string, relayId: string) =>
    request<{ relay: CrossProjectRelay; relays: CrossProjectRelay[] }>(
      'POST',
      `/api/groups/${encodeURIComponent(groupId)}/task/relays/${encodeURIComponent(relayId)}/approve`,
    ),
  retryProjectRelay: (groupId: string, relayId: string) =>
    request<{ relay: CrossProjectRelay; relays: CrossProjectRelay[] }>(
      'POST',
      `/api/groups/${encodeURIComponent(groupId)}/task/relays/${encodeURIComponent(relayId)}/retry`,
    ),
  dismissProjectRelay: (groupId: string, relayId: string) =>
    request<{ relay: CrossProjectRelay; relays: CrossProjectRelay[] }>(
      'POST',
      `/api/groups/${encodeURIComponent(groupId)}/task/relays/${encodeURIComponent(relayId)}/dismiss`,
    ),
  // Suggestions to explore (Settings → Members → Lead member): each change answers with the whole view.
  suggestions: () => request<SuggestionsView>('GET', '/api/suggestions'),
  inboxSuggestions: () => request<SuggestionsView>('GET', '/api/suggestions/inbox'),
  suggestionSettings: (s: Partial<SuggestionSettings>) => request<SuggestionsView>('PUT', '/api/suggestions/settings', s),
  lookForSuggestions: () => request<SuggestionsView>('POST', '/api/suggestions/look'),
  exploreSuggestion: (id: string) =>
    request<{ conversationId: string; view: SuggestionsView }>('POST', `/api/suggestions/${encodeURIComponent(id)}/explore`),
  declineSuggestion: (id: string, reason?: string) =>
    request<SuggestionsView>('POST', `/api/suggestions/${encodeURIComponent(id)}/decline`, reason ? { reason } : {}),
  forgetSuggestion: (id: string) => request<SuggestionsView>('DELETE', `/api/suggestions/${encodeURIComponent(id)}`),
  readSuggestions: (ids: string[]) => request<{ read: number }>('POST', '/api/suggestions/read', { ids }),
  // Experience distillation (Settings → Members → Lead member): periodic skill dreaming.
  experience: () => request<ExperienceView>('GET', '/api/experience'),
  experienceSettings: (s: Partial<ExperienceSettings>) => request<ExperienceView>('PUT', '/api/experience/settings', s),
  dreamExperience: () => request<ExperienceView>('POST', '/api/experience/dream', {}),
  dryRunExperience: () =>
    request<{ preview: ExperienceDryRunPreview; view: ExperienceView }>('POST', '/api/experience/dream', { dryRun: true }),
  approveExperienceSkill: (id: string) => request<ExperienceView>('POST', `/api/experience/skills/${encodeURIComponent(id)}/approve`),
  declineExperienceSkill: (id: string, reason?: string) =>
    request<ExperienceView>('POST', `/api/experience/skills/${encodeURIComponent(id)}/decline`, reason ? { reason } : {}),
  editExperienceSkill: (
    id: string,
    patch: {
      name?: string;
      description?: string;
      whenToUse?: string;
      doNotUseWhen?: string;
      body?: string;
      scope?: ExperienceScope;
      cwd?: string | null;
    },
  ) => request<ExperienceView>('PATCH', `/api/experience/skills/${encodeURIComponent(id)}`, patch),
  archiveExperienceSkill: (id: string) => request<ExperienceView>('POST', `/api/experience/skills/${encodeURIComponent(id)}/archive`),
  restoreExperienceSkill: (id: string) => request<ExperienceView>('POST', `/api/experience/skills/${encodeURIComponent(id)}/restore`),
  rollbackExperienceSkill: (id: string, version: number) =>
    request<ExperienceView>('POST', `/api/experience/skills/${encodeURIComponent(id)}/rollback`, { version }),
  feedbackExperienceSkill: (id: string) => request<ExperienceView>('POST', `/api/experience/skills/${encodeURIComponent(id)}/feedback`),
  removeExperienceSkill: (id: string) => request<ExperienceView>('DELETE', `/api/experience/skills/${encodeURIComponent(id)}`),
  promoteExperiencePattern: (id: string) => request<ExperienceView>('POST', `/api/experience/patterns/${encodeURIComponent(id)}/promote`),
  dismissExperiencePattern: (id: string) => request<ExperienceView>('POST', `/api/experience/patterns/${encodeURIComponent(id)}/dismiss`),
  startAppSignIn: (app: keyof typeof import('../shared/apps').APP_SERVERS) =>
    request<OAuthSignInView>('POST', `/api/apps/${app}/signin`, { origin: location.origin }),
  addObsidianVaults: (paths: string[]) => request<ToolLibraryView>('POST', '/api/apps/obsidian', { paths }),
  removeObsidianVault: (id: string) => request<ToolLibraryView>('DELETE', '/api/apps/obsidian/' + encodeURIComponent(id)),
  hostedAppStatus: (app: HostedApp, provider: HostedProvider, account: string, verify = false) =>
    request<{ status: HostedAppStatus }>('POST', '/api/apps/' + app + '/hosted/' + provider + accountQuery(account), { verify }),
  slackPosting: () => request<import('../shared/types').SlackPostingConnection>('GET', '/api/apps/slack/posting'),
  connectSlackPosting: (token: string) =>
    request<import('../shared/types').SlackPostingConnection>('PUT', '/api/apps/slack/posting', { token }),
  disconnectSlackPosting: () => request<import('../shared/types').SlackPostingConnection>('DELETE', '/api/apps/slack/posting'),
  teamsPosting: () => request<import('../shared/types').TeamsConnection>('POST', '/api/apps/teams/posting'),
  disconnectTeamsPosting: () => request<import('../shared/types').TeamsConnection>('DELETE', '/api/apps/teams/posting'),
  teamsStatus: () => request<import('../shared/types').TeamsConnection>('GET', '/api/apps/teams'),
  teamsInstall: () => request<import('../shared/types').TeamsConnection>('POST', '/api/apps/teams/install'),
  teamsConnect: () => request<import('../shared/types').TeamsConnection>('POST', '/api/apps/teams/signin'),
  teamsDisconnect: () => request<import('../shared/types').TeamsConnection>('DELETE', '/api/apps/teams/signin'),
  outlookStatus: () => request<import('../shared/types').OutlookPsConnection>('GET', '/api/apps/outlook'),
  outlookInstall: () => request<import('../shared/types').OutlookPsConnection>('POST', '/api/apps/outlook/install'),
  outlookConnect: () => request<import('../shared/types').OutlookPsConnection>('POST', '/api/apps/outlook/signin'),
  outlookDisconnect: () => request<import('../shared/types').OutlookPsConnection>('DELETE', '/api/apps/outlook/signin'),
  outlookSending: () => request<import('../shared/types').OutlookPsConnection>('POST', '/api/apps/outlook/sending'),
  disconnectOutlookSending: () => request<import('../shared/types').OutlookPsConnection>('DELETE', '/api/apps/outlook/sending'),
  gwsStatus: () => request<import('../shared/types').GwsConnection>('GET', '/api/apps/gws'),
  githubSignOut: (login: string) => request<{ ok: true }>('POST', '/api/apps/github/signout', { login }),
  verifyDraftSlack: (permission: Permission, signal?: AbortSignal) =>
    request<DraftAppAvailability>('POST', '/api/apps/availability/slack/verify', { permission }, signal),
  draftAppAvailability: (signal?: AbortSignal, permission: Permission = 'read-only', app?: DraftApp | 'local') => {
    const query = new URLSearchParams({ permission });
    if (app) query.set('app', app);
    return request<DraftAppAvailability>('GET', '/api/apps/availability?' + query, undefined, signal);
  },
  appDependency: (name: AppDependency, signal?: AbortSignal) =>
    request<AppDependencyView>('GET', '/api/apps/' + name + '/install', undefined, signal),
  installAppDependency: (name: AppDependency) => request<AppDependencyView>('POST', '/api/apps/' + name + '/install'),
  previewDocker: (signal?: AbortSignal) => request<PreviewDockerView>('GET', '/api/apps/docker/install', undefined, signal),
  installPreviewDocker: () => request<PreviewDockerView>('POST', '/api/apps/docker/install'),
  githubStatus: () => request<import('../shared/types').GithubConnection>('GET', '/api/apps/github'),
  saveMcpServer: (name: string, b: McpServerUpdate) => request<ToolLibraryView>('PUT', `/api/tools/mcp/${encodeURIComponent(name)}`, b),
  deleteMcpServer: (name: string) => request<ToolLibraryView>('DELETE', `/api/tools/mcp/${encodeURIComponent(name)}`),
  /** An HTTP server's own sign-in, followed as an account's is (`oauthSignIn`, `pasteOAuthAddress`, `cancelOAuthSignIn`). */
  startMcpSignIn: (name: string) =>
    request<OAuthSignInView>('POST', `/api/tools/mcp/${encodeURIComponent(name)}/signin`, { origin: location.origin }),
  signOutMcp: (name: string) => request<ToolLibraryView>('DELETE', `/api/tools/mcp/${encodeURIComponent(name)}/signin`),
  scanSkills: (path: string) =>
    request<{ path: string; skills: SkillCandidate[] }>('GET', `/api/tools/skills/scan?path=${encodeURIComponent(path)}`),

  appPreviewTarget: (id: string, target: AppPreviewRequest, signal?: AbortSignal) =>
    request<{ folder: string; mode: AppPreviewRequest['mode']; entry: string }>('POST', `${filesBase(id)}/preview/target`, target, signal),
  /** The app a finished turn made, from the files it added or changed (404: none that runs). */
  appPreviewChanged: (id: string, messageId: string, signal?: AbortSignal) =>
    request<{ folder: string; mode: AppPreviewRequest['mode']; entry: string; shown: string }>(
      'POST',
      `/api/conversations/${encodeURIComponent(id)}/preview/changed`,
      { messageId },
      signal,
    ),
  /** A single-use address that opens a running preview's page in a tab of its own. */
  appPreviewTab: (id: string, session: string) =>
    request<{ url: string }>('POST', `${filesBase(id)}/preview/${encodeURIComponent(session)}/tab`, {}),
  startAppPreview: async (
    id: string,
    target: AppPreviewRequest,
    signal: AbortSignal,
    onProgress?: (progress: PreviewStartProgress) => void,
    o: Sending = {},
  ): Promise<AppPreviewSession> => {
    if (!onProgress) return request<AppPreviewSession>('POST', `${filesBase(id)}/preview`, target, signal, o);
    const key = readKey();
    const res = await fetch(`${filesBase(id)}/preview`, {
      method: 'POST',
      headers: { ...headers(true, key), Accept: 'text/event-stream, application/json' },
      body: JSON.stringify(target),
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (res.status === 401 && (await signedOut(err.code, key, o))) {
        return api.startAppPreview(id, target, signal, onProgress, { ...o, resent: true });
      }
      throw new ApiError(err.error ?? `${res.status} ${res.statusText}`, res.status, err.code);
    }
    const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
    if (!contentType.includes('text/event-stream') || !res.body) {
      return (await res.json()) as AppPreviewSession;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let session: AppPreviewSession | undefined;
    let finished = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (value) buffer += decoder.decode(value, { stream: !done });
        else if (done) buffer += decoder.decode();
        const { messages, rest } = sseMessages(buffer);
        buffer = rest;
        for (const msg of messages) {
          const event = parsePreviewStartEvent(msg);
          if (!event) continue;
          if (event.type === 'progress') onProgress(event);
          else if (event.type === 'ready') session = event.session;
          else if (event.type === 'error') throw new ApiError(event.message, event.status, event.code);
        }
        if (done) {
          finished = true;
          break;
        }
      }
    } finally {
      if (!finished) void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (!session) throw new ApiError(currentMessages().appPreview.stepFailed.start, 502);
    return session;
  },
  /**
   * A container preview's terminal, as the server streams it (SSE). Read with fetch, not EventSource,
   * so that the key goes in its header like every other request's.
   */
  appPreviewTerminal: async (id: string, session: string, signal: AbortSignal): Promise<Response> => {
    const res = await fetch(`${filesBase(id)}/preview/${encodeURIComponent(session)}/terminal`, {
      headers: headers(false, readKey()),
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      throw new ApiError(err.error ?? `${res.status} ${res.statusText}`, res.status, err.code);
    }
    return res;
  },
  /** Keystrokes for a container preview's terminal, or its new size. */
  appPreviewTerminalSend: (id: string, session: string, body: { input?: string; cols?: number; rows?: number }) =>
    request<{ ok: true }>('POST', `${filesBase(id)}/preview/${encodeURIComponent(session)}/terminal`, body),
  /** Runs a container preview's app again: with its own command, or with the command line given. */
  appPreviewRun: (id: string, session: string, command?: string) =>
    request<{ ok: true }>('POST', `${filesBase(id)}/preview/${encodeURIComponent(session)}/run`, command === undefined ? {} : { command }),
  /** Reports a preview iframe runtime/console error so read-only agent preview observation can inspect it. */
  appPreviewConsoleError: (id: string, session: string, message: string) =>
    request<{ ok: true }>('POST', `${filesBase(id)}/preview/${encodeURIComponent(session)}/console`, {
      message,
    }),
  /** What publishing a running preview would do (Render, Neon), for the dialog. */
  publishPlan: (id: string, session: string) =>
    request<PublishPlan>('POST', `/api/conversations/${encodeURIComponent(id)}/preview/${encodeURIComponent(session)}/publish/plan`, {}),
  /** Starts publishing it: the app comes back at once, its steps followed with `publishedApp`. */
  publishPreview: (id: string, session: string, body: PublishRequest) =>
    request<PublishedApp>('POST', `/api/conversations/${encodeURIComponent(id)}/preview/${encodeURIComponent(session)}/publish`, body),
  publishSettings: () => request<PublishSettingsView>('GET', '/api/publish'),
  setRenderKey: (apiKey: string) => request<PublishSettingsView>('PUT', '/api/publish/render', { apiKey }),
  updateRender: (body: { ownerId?: string; region?: RenderRegion }) => request<PublishSettingsView>('PATCH', '/api/publish/render', body),
  removeRender: () => request<PublishSettingsView>('DELETE', '/api/publish/render'),
  setNeonKey: (apiKey: string) => request<PublishSettingsView>('PUT', '/api/publish/neon', { apiKey }),
  updateNeon: (body: { orgId?: string }) => request<PublishSettingsView>('PATCH', '/api/publish/neon', body),
  removeNeon: () => request<PublishSettingsView>('DELETE', '/api/publish/neon'),
  publishedApp: (appId: string) => request<PublishedApp>('GET', `/api/publish/apps/${encodeURIComponent(appId)}`),
  unpublishApp: (appId: string, database: boolean, forget = false) =>
    request<{ ok: true }>(
      'DELETE',
      `/api/publish/apps/${encodeURIComponent(appId)}${forget ? '?forget=1' : database ? '?database=1' : ''}`,
    ),
  stopAppPreview: (id: string, session: string) =>
    request<{ ok: true }>('DELETE', `${filesBase(id)}/preview/${encodeURIComponent(session)}`, undefined, undefined, { keepalive: true }),

  // Files of a conversation's working directory (root: 'cwd' or an agent id)
  listFiles: (id: string, root: string, path: string) => request<FileListing>('GET', `${filesBase(id)}/files?${fileQuery(root, path)}`),
  previewFile: (id: string, root: string, path: string) =>
    request<FilePreview>('GET', `${filesBase(id)}/files/preview?${fileQuery(root, path)}`),
  rawFileUrl: (id: string, root: string, path: string) => `${filesBase(id)}/files/raw?${fileQuery(root, path)}`,
  downloadFileUrl: (id: string, root: string, path: string) => `${filesBase(id)}/files/download?${fileQuery(root, path)}`,
  /** What a folder's ZIP file would hold (nothing is zipped). */
  checkZip: (id: string, root: string, path: string) =>
    request<ZipCheck>('GET', `${filesBase(id)}/files/zip/check?${fileQuery(root, path)}`),
  /** A folder as a ZIP file; `unignored`: only what git does not ignore. */
  zipUrl: (id: string, root: string, path: string, unignored = false) =>
    `${filesBase(id)}/files/zip?${fileQuery(root, path)}${unignored ? '&unignored=1' : ''}`,
  /** Saves a text file over the version it was loaded at, or (`version: null`) makes a new one. */
  saveFile: (id: string, file: FileSaveRequest) => request<FileWritten>('PUT', `/api/conversations/${id}/files/text`, file),
  /** Uploads one file into a folder (and optional `subdir`, base64); `replace` once the user agreed to replace one there. */
  uploadFile: (id: string, file: FileUploadRequest) => request<FileWritten>('POST', `/api/conversations/${id}/files/upload`, file),
  /** Ensures a relative folder exists under `dir` (for empty folders in a folder upload). */
  createFolder: (id: string, folder: FileFolderRequest) =>
    request<FileFolderCreated>('POST', `/api/conversations/${id}/files/folder`, folder),
  /** Deletes a file or a folder (with all it holds) in a working directory. */
  deleteFile: (id: string, file: FileDeleteRequest) => request<FileDeleted>('DELETE', `/api/conversations/${id}/files`, file),

  getSettings: () => request<SettingsView>('GET', '/api/settings'),
  // Model backends (the open agents): keys come back masked
  backends: () => request<ModelBackendsView>('GET', '/api/backends'),
  // Settings → Advanced → Labs
  labs: () => request<LabsView>('GET', '/api/labs'),
  updateLabs: (b: LabSettings | { decision: NonNullable<LabSettings['decision']> } | { proactive: ProactiveSettings }) =>
    request<LabsView>('PUT', '/api/labs', b),
  proactiveStatus: () => request<ProactiveRuntimeStatus>('GET', '/api/proactive/status'),
  proactivePause: () => request<ProactiveRuntimeStatus>('POST', '/api/proactive/pause'),
  proactiveResume: () => request<ProactiveRuntimeStatus>('POST', '/api/proactive/resume'),
  proactiveCapture: () => request<{ ok: true; status: ProactiveRuntimeStatus }>('POST', '/api/proactive/capture'),
  proactiveItems: () => request<ProactiveItem[]>('GET', '/api/proactive/items'),
  delegateProactiveItem: (id: string) =>
    request<{ conversationId: string; item: ProactiveItem }>('POST', `/api/proactive/items/${encodeURIComponent(id)}/delegate`),
  feedbackProactiveItem: (id: string, event: ProactiveFeedbackType, dwellMs?: number, reason?: string) =>
    request<{ item: ProactiveItem }>('POST', `/api/proactive/items/${encodeURIComponent(id)}/feedback`, {
      event,
      ...(dwellMs !== undefined ? { dwellMs } : {}),
      ...(reason ? { reason } : {}),
    }),
  readProactiveItems: () => request<{ ok: true }>('POST', '/api/proactive/read'),
  resetProactiveCalibration: () => request<{ ok: true; status?: ProactiveRuntimeStatus }>('DELETE', '/api/proactive/calibration'),
  decisionSetupStatus: () => request<DecisionSetupStatus>('GET', '/api/labs/decision/setup'),
  setupDecisionModel: (presetId: DecisionPresetId) => request<DecisionSetupStatus>('POST', '/api/labs/decision/setup', { presetId }),
  stopDecisionSetup: () => request<DecisionSetupStatus>('DELETE', '/api/labs/decision/setup'),
  deleteDecisionModel: (name: string) =>
    request<{ status: DecisionSetupStatus; labs: LabsView }>('DELETE', '/api/labs/decision/model', { name }),
  uninstallDecisionRuntime: () => request<{ status: DecisionSetupStatus; labs: LabsView }>('DELETE', '/api/labs/decision/runtime'),
  testDecisionModel: (decision?: NonNullable<LabSettings['decision']>) =>
    request<{ ok: true; latencyMs: number } | { ok: false; error: string }>(
      'POST',
      '/api/labs/decision/test',
      decision ? { decision } : {},
    ),
  // Settings → Tools → Tool library → Background jobs
  jobsSettings: () => request<JobsSettingsView>('GET', '/api/jobs/settings'),
  updateJobsSettings: (on: boolean) => request<JobsSettingsView>('PUT', '/api/jobs/settings', { on }),
  // Settings → Tools → Tool library → Interactive replies (Generative UI)
  generativeUiSettings: () => request<GenerativeUiSettingsView>('GET', '/api/generative-ui/settings'),
  updateGenerativeUiSettings: (on: boolean) => request<GenerativeUiSettingsView>('PUT', '/api/generative-ui/settings', { on }),
  costOptimizationSettings: () => request<CostOptimizationSettingsView>('GET', '/api/cost-optimization/settings'),
  updateCostOptimizationSettings: (u: CostOptimizationUpdate) =>
    request<CostOptimizationSettingsView>('PUT', '/api/cost-optimization/settings', u),
  answerUi: (convId: string, messageId: string, partId: string, values: Record<string, UiAnswerValue>, delegated?: boolean) =>
    request<{ ok: true; queued: boolean; summary: string }>('POST', `/api/conversations/${convId}/messages/${messageId}/ui-answer`, {
      partId,
      values,
      ...(delegated ? { delegated: true } : {}),
    }),
  widgetFile: (convId: string, messageId: string, path: string) =>
    request<{ html: string }>('GET', `/api/conversations/${convId}/messages/${messageId}/widget-file?path=${encodeURIComponent(path)}`),
  endpointModels: (b: { baseUrl: string; endpointId?: string; apiKey?: string | null }, signal?: AbortSignal) =>
    request<{ models: string[] }>('POST', '/api/backends/endpoint-models', b, signal),
  setBackendKey: (id: ApiBackend, apiKey: string | null) => request<ModelBackendsView>('PUT', `/api/backends/${id}`, { apiKey }),
  saveEndpoint: (id: string, b: ModelEndpointUpdate) =>
    request<ModelBackendsView>('PUT', `/api/backends/endpoints/${encodeURIComponent(id)}`, { ...b, verifyModels: true }),
  deleteEndpoint: (id: string) => request<ModelBackendsView>('DELETE', `/api/backends/endpoints/${encodeURIComponent(id)}`),
  forgetDeletedEndpoint: (id: string) => request<ModelBackendsView>('DELETE', `/api/backends/deleted-endpoints/${encodeURIComponent(id)}`),
  ollamaStatus: () => request<OllamaStatusView>('GET', '/api/backends/ollama'),
  installOllama: () => request<OllamaStatusView>('POST', '/api/backends/ollama/install', {}),
  uninstallOllama: () => request<{ ollama: OllamaStatusView; backends: ModelBackendsView }>('DELETE', '/api/backends/ollama/install', {}),
  connectOllamaModel: (model: string) => request<OllamaStatusView>('POST', '/api/backends/ollama/models', { model }),
  disconnectOllamaModel: (model: string) =>
    request<{ ollama: OllamaStatusView; backends: ModelBackendsView }>('DELETE', '/api/backends/ollama/models', { model }),
  cancelOllama: () => request<OllamaStatusView>('POST', '/api/backends/ollama/cancel', {}),
  // Settings → Members → Custom ACP harnesses
  customAcpList: () => request<{ harnesses: CustomAcpHarnessView[] }>('GET', '/api/custom-acp'),
  customAcpProbe: (b: CustomAcpProbeRequest) => request<CustomAcpProbeResponse>('POST', '/api/custom-acp/probe', b),
  customAcpCreate: (b: CustomAcpCreateRequest) =>
    request<{ harness: CustomAcpHarnessView; harnesses: CustomAcpHarnessView[] }>('POST', '/api/custom-acp', b),
  customAcpUpdate: (id: string, b: CustomAcpUpdateRequest) =>
    request<{ harness: CustomAcpHarnessView; harnesses: CustomAcpHarnessView[] }>('PUT', `/api/custom-acp/${encodeURIComponent(id)}`, b),
  customAcpDelete: (id: string) => request<{ harnesses: CustomAcpHarnessView[] }>('DELETE', `/api/custom-acp/${encodeURIComponent(id)}`),
  // The options as booleans: the server merges the patch into the default, so `false` turns one off.
  updateCheckDefaults: (patch: Omit<CheckList, 'fromDefault' | 'previewApp' | 'autoFix'> & { previewApp?: boolean; autoFix?: boolean }) =>
    request<CheckList>('PATCH', '/api/settings/checks-default', patch),
  updateSettings: (b: SettingsUpdate) => request<SettingsView>('PUT', '/api/settings', b),
  updateProvider: (p: Provider, b: ProviderSettingsUpdate) => request<SettingsView>('PUT', `/api/settings/providers/${p}`, b),
  models: (refresh = false) => request<ProviderModels[]>('GET', `/api/models${refresh ? '?refresh=1' : ''}`),
  providers: (refresh = false) => request<ProviderStatus[]>('GET', `/api/providers${refresh ? '?refresh=1' : ''}`),
  /**
   * Which Harness Relay this is, and on what, for a problem report. Given up on after 10 s: the report
   * then says the server did not answer, instead of waiting for good.
   */
  about: async () => {
    const timeout = timeoutSignal(10_000);
    try {
      return await request<AboutInfo>('GET', '/api/about', undefined, timeout.signal);
    } finally {
      timeout.clear();
    }
  },
  /** Effective runtime limits the UI keeps to or shows (`useLimits()`). */
  limits: () => request<ServerLimits>('GET', '/api/limits'),
  /** Settings → Advanced → Runtime limits: effective values, saved overrides, startup env and sources. */
  limitsSettings: () => request<LimitsSettingsView>('GET', '/api/settings/limits'),
  /** Saves or clears runtime limit overrides immediately without restarting the server. */
  updateLimitsSettings: (patch: LimitsSettingsPatch) => request<LimitsSettingsView>('PUT', '/api/settings/limits', patch),
  /** Settings → Advanced → Remote app previews: effective remote preview domain, saved override, env and source. */
  previewDomainSettings: () => request<PreviewDomainSettingsView>('GET', '/api/settings/preview-domain'),
  /** Saves or clears (`null`) the dedicated HTTPS remote preview domain override. */
  updatePreviewDomainSettings: (domain: string | null) =>
    request<PreviewDomainSettingsView>('PUT', '/api/settings/preview-domain', { domain }),
  /** One-click DuckDNS / Cloudflare automatic wildcard DNS + Let's Encrypt ACME DNS-01 + preview HTTPS listener setup. */
  setupPreviewDomainAuto: (req: PreviewAutoSetupRequest) =>
    request<PreviewDomainSettingsView>('POST', '/api/settings/preview-domain/auto', req),
  /** Renews the managed automatic wildcard certificate immediately. */
  renewPreviewDomainAuto: () => request<PreviewDomainSettingsView>('POST', '/api/settings/preview-domain/auto/renew', {}),
  /** Turns off automatic preview HTTPS and deletes saved tokens, keys, and domain override. */
  disablePreviewDomainAuto: () => request<PreviewDomainSettingsView>('DELETE', '/api/settings/preview-domain/auto'),
  /** Runs the 3-step automated verification (wildcard DNS, wildcard TLS cert, Host-preserving reachability). */
  checkPreviewDomain: () => request<PreviewAutoCheckResult>('POST', '/api/settings/preview-domain/check', {}),
  /** This version, and the desktop app's updates (only the version otherwise). */
  update: () => request<UpdateStatus>('GET', '/api/update'),
  /**
   * The same, quietly, for the page's watch on the server's version: a browser that is not signed in
   * (any failure) is no answer, rather than the sign-in page shown again.
   */
  serverVersion: async (): Promise<UpdateStatus> => {
    const res = await fetch('/api/update', { headers: headers(false, readKey()) });
    if (!res.ok) throw new Error(`${res.status}`);
    return (await res.json()) as UpdateStatus;
  },
  /** Has the desktop app ask GitHub for a new version now (at most every five minutes); what it knows once it has. */
  checkUpdate: () => request<UpdateStatus>('POST', '/api/update/check'),
  /** Has the desktop app update to the newer version: it asks the user first, in its own dialog. */
  installUpdate: () => request<{ ok: true }>('POST', '/api/update/install'),
  /** Has the desktop app roll back to the previous version: it asks the user first, in its own dialog. */
  rollbackUpdate: () => request<{ ok: true }>('POST', '/api/update/rollback'),
  /** Tells the desktop app the language its window's chat shows: its menus and dialogs follow it. */
  desktopLang: (lang: Lang) => request<{ ok: true }>('PUT', '/api/desktop/lang', { lang }),
  /** A problem report's screenshots (each base64) up to GitHub, as a secret gist through the user's gh. */
  uploadScreenshots: (images: string[]) =>
    request<ReportScreenshots>('POST', '/api/report/screenshots', { files: images.map((data) => ({ data })) }),
  /** Deletes the screenshots' gist again (one uploaded since the server started). */
  removeScreenshots: (id: string) => request<{ ok: true }>('DELETE', `/api/report/screenshots/${encodeURIComponent(id)}`),
  /** How much of an account's plan is used, as its CLI reports it (`refresh` asks the CLI again). */
  usage: (p: Provider, account = '', refresh = false) => {
    const query = [account && `account=${encodeURIComponent(account)}`, refresh && 'refresh=1'].filter(Boolean).join('&');
    return request<AccountUsage>('GET', `/api/providers/${p}/usage${query ? `?${query}` : ''}`);
  },
  /** What a CLI loads by itself in an account's home (empty: the default account's), with what its runs leave out. */
  nativeSetup: (
    p: Provider,
    refresh = false,
    account = '',
    lead?: { scope: 'lead'; nativeOff?: NativePart[]; nativeItems?: NativeItemsOff },
  ) => request<NativeSetup>('POST', `/api/providers/${p}/native${accountQuery(account)}`, { refresh, ...(lead ?? {}) }),
  nativeFile: (p: Provider, path: string, account = '', scope?: 'account' | 'lead') =>
    request<FilePreview>('POST', `/api/providers/${p}/native/file${accountQuery(account)}`, { path, ...(scope ? { scope } : {}) }),
  /**
   * Whether Grok trusts `cwd`. With `trustFolder`, trust it first: only after the user confirmed that
   * folder (the `folder` of an earlier answer); the server refuses if Grok now names another.
   */
  grokFolderTrust: (cwd: string, trustFolder?: string) =>
    request<GrokFolderTrust>('POST', '/api/providers/grok/folder-trust', {
      cwd,
      ...(trustFolder !== undefined ? { trust: true, folder: trustFolder } : {}),
    }),
  /** A CLI's accounts besides its default one (`account`: its id; empty = the default account). */
  addAccount: (p: Provider, label: string) =>
    request<{ id: string; settings: SettingsView }>('POST', `/api/settings/providers/${p}/accounts`, { label }),
  updateAccount: (p: Provider, account: string, b: ProviderAccountUpdate) =>
    request<SettingsView>('PUT', `/api/settings/providers/${p}/accounts/${accountPath(account)}`, b),
  removeAccount: (p: Provider, account: string) =>
    request<SettingsView>('DELETE', `/api/settings/providers/${p}/accounts/${accountPath(account)}`),
  loginMethods: (p: Provider) => request<LoginMethod[]>('GET', `/api/providers/${p}/login-methods`),
  startLogin: (p: Provider, method: string, account = '') =>
    request<LoginSessionView>('POST', `/api/providers/${p}/login${accountQuery(account)}`, { method }),
  getLogin: (p: Provider, account = '') => request<LoginSessionView | null>('GET', `/api/providers/${p}/login${accountQuery(account)}`),
  loginInput: (p: Provider, text: string, account = '') =>
    request<LoginSessionView>('POST', `/api/providers/${p}/login/input${accountQuery(account)}`, { text }),
  cancelLogin: (p: Provider, account = '') => request<{ ok: true }>('DELETE', `/api/providers/${p}/login${accountQuery(account)}`),
  /** gh's own sign-in, for sharing (the share dialog's gh help). */
  startGhLogin: () => request<CliLoginView>('POST', '/api/gh/login', {}),
  getGhLogin: () => request<CliLoginView | null>('GET', '/api/gh/login'),
  cancelGhLogin: () => request<{ ok: true }>('DELETE', '/api/gh/login'),
  logout: (p: Provider, account = '') =>
    request<{ ok: true; output: string }>('POST', `/api/providers/${p}/logout${accountQuery(account)}`),
  dryRunOpenAgent: (p: OpenProvider, b: OpenDryRunRequest = {}, signal?: AbortSignal) =>
    request<OpenDryRunResult>('POST', `/api/providers/${p}/dry-run`, b, signal),
  cancelOpenDryRun: (p: OpenProvider) => request<{ ok: true; cancelled: boolean }>('DELETE', `/api/providers/${p}/dry-run`),

  // installing the CLIs from Settings
  clis: () => request<CliInstallView[]>('GET', '/api/clis'),
  installCli: (p: Provider) => request<CliInstallView>('POST', `/api/clis/${p}/install`),
  updateCli: (p: Provider) => request<CliInstallView>('POST', `/api/clis/${p}/update`),
  rollbackCli: (p: Provider) => request<CliInstallView>('POST', `/api/clis/${p}/rollback`),
  cancelCliInstall: (p: Provider) => request<CliInstallView>('DELETE', `/api/clis/${p}/install`),
  removeCli: (p: Provider) => request<CliInstallView>('DELETE', `/api/clis/${p}`),
  gitInstall: (requirement: GitRequirement, signal?: AbortSignal) =>
    request<GitInstallView>('GET', gitInstallPath(requirement), undefined, signal),
  installGit: (requirement: GitRequirement) => request<GitInstallView>('POST', gitInstallPath(requirement)),
  sandboxSetup: () => request<SandboxSetupView>('GET', '/api/sandbox-setup'),
  installSandboxSetup: () => request<SandboxSetupView>('POST', '/api/sandbox-setup/install'),
  cancelSandboxSetup: () => request<SandboxSetupView>('DELETE', '/api/sandbox-setup/install'),
  setupWsl: (migrateData: boolean) => request<SandboxSetupView>('POST', '/api/sandbox-setup/wsl', { migrateData }),
  // voice input
  voice: () => request<VoiceStatus>('GET', '/api/voice'),
  updateVoice: (b: VoiceSettingsUpdate) => request<VoiceStatus>('PUT', '/api/voice/settings', b),
  /** Installs what is missing for `model` in the background (the engine, the model). */
  installVoice: (model?: VoiceModelId) => request<VoiceStatus>('POST', '/api/voice/install', { model }),
  cancelVoiceInstall: () => request<VoiceStatus>('DELETE', '/api/voice/install'),
  deleteVoiceModel: (model: VoiceModelId) => request<VoiceStatus>('DELETE', `/api/voice/models/${model}`),
  uninstallVoice: () => request<VoiceStatus>('DELETE', '/api/voice'),
  installVoiceDiarization: () => request<VoiceStatus>('POST', '/api/voice/diarization/install'),
  cancelVoiceDiarizationInstall: () => request<VoiceStatus>('DELETE', '/api/voice/diarization/install'),
  uninstallVoiceDiarization: () => request<VoiceStatus>('DELETE', '/api/voice/diarization'),
  prepareVoice: (opts?: { diarization?: boolean }) => request<{ ok: true }>('POST', '/api/voice/prepare', opts),
  /** `audio`: base64 16 kHz mono WAV. */
  transcribe: (audio: string) => request<{ text: string }>('POST', '/api/voice/transcribe', { audio }),

  // voice output (TTS) & spoken briefings
  tts: () => request<TtsStatus>('GET', '/api/tts'),
  updateTts: (b: TtsSettingsUpdate) => request<TtsStatus>('PUT', '/api/tts/settings', b),
  installTts: (model?: TtsLocalModelId, backend?: TtsLocalBackendId, gpuModel?: TtsGpuModelId) =>
    request<TtsStatus>('POST', '/api/tts/install', {
      ...(model ? { model } : {}),
      ...(backend ? { backend } : {}),
      ...(gpuModel ? { gpuModel } : {}),
    }),
  cancelTtsInstall: () => request<TtsStatus>('DELETE', '/api/tts/install'),
  deleteTtsModel: (model: TtsLocalModelId) => request<TtsStatus>('DELETE', `/api/tts/models/${encodeURIComponent(model)}`),
  deleteTtsGpuModel: (model: TtsGpuModelId) => request<TtsStatus>('DELETE', `/api/tts/gpu-models/${encodeURIComponent(model)}`),
  saveTtsRefVoice: (audioBase64: string, text: string) => request<TtsStatus>('POST', '/api/tts/ref-voice', { audioBase64, text }),
  resetTtsRefVoice: () => request<TtsStatus>('DELETE', '/api/tts/ref-voice'),
  ttsRefVoiceAudio: (signal?: AbortSignal) => requestTtsAudioBlob('/api/tts/ref-voice/audio', signal),
  uninstallTts: () => request<TtsStatus>('DELETE', '/api/tts'),
  prepareTts: () => request<TtsStatus>('POST', '/api/tts/prepare'),
  speakTts: (b: { text: string; speakerKey?: string; roster?: string[]; rate?: number; lang?: 'zh-TW' | 'en' }, signal?: AbortSignal) =>
    requestTtsAudio('/api/tts/speak', b, signal),
  conversationBriefing: (convId: string, b?: { lang?: 'zh-TW' | 'en' }, signal?: AbortSignal) =>
    request<TtsBriefingResult>('POST', `/api/conversations/${encodeURIComponent(convId)}/briefing`, b ?? {}, signal),

  // meeting notes
  activeMeeting: () => request<{ active: ActiveMeetingSummary | null }>('GET', '/api/meetings/active'),
  getMeeting: (convId: string) => request<{ meeting: MeetingView | null }>('GET', `/api/conversations/${convId}/meeting`),
  ensureMeeting: (
    convId: string,
    b: { title?: string; context?: MeetingContext; audioMode?: MeetingAudioMode; captureScreen?: boolean } = {},
  ) => request<{ meeting: MeetingView }>('POST', `/api/conversations/${convId}/meeting`, b),
  updateMeeting: (
    convId: string,
    b: { title?: string; notes?: string; context?: MeetingContext; audioMode?: MeetingAudioMode; captureScreen?: boolean },
  ) => request<{ meeting: MeetingView }>('PATCH', `/api/conversations/${convId}/meeting`, b),
  startMeeting: (convId: string, b: { audioMode?: MeetingAudioMode; captureScreen?: boolean; title?: string } = {}) =>
    request<{ meeting: MeetingView }>('POST', `/api/conversations/${convId}/meeting/start`, b),
  renewMeetingLease: (convId: string, b: { elapsedMs: number; speechActive: boolean }) =>
    request<{ meeting: MeetingView }>('POST', `/api/conversations/${convId}/meeting/lease`, b),
  pauseMeeting: (convId: string, b: { elapsedMs?: number } = {}) =>
    request<{ meeting: MeetingView }>('POST', `/api/conversations/${convId}/meeting/pause`, b),
  stopMeeting: (convId: string, b: { elapsedMs?: number } = {}) =>
    request<{ meeting: MeetingView }>('POST', `/api/conversations/${convId}/meeting/stop`, b),
  meetingAudio: (convId: string, b: { stream: MeetingStream; audio: string; startMs: number; endMs: number }) =>
    request<{ segment: MeetingSegment | null }>('POST', `/api/conversations/${convId}/meeting/audio`, b),
  meetingGap: (convId: string, b: { stream: MeetingStream; startMs: number; endMs: number }) =>
    request<{ segment: MeetingSegment }>('POST', `/api/conversations/${convId}/meeting/gap`, b),
  toggleMeetingStar: (convId: string, segId: string, starred?: boolean) =>
    request<{ segment: MeetingSegment }>('POST', `/api/conversations/${convId}/meeting/segments/${segId}/star`, {
      ...(starred !== undefined ? { starred } : {}),
    }),
  importMeetingTranscript: (convId: string, text: string, title?: string) =>
    request<{ meeting: MeetingView }>('POST', `/api/conversations/${convId}/meeting/import`, { text, ...(title ? { title } : {}) }),
  summarizeMeeting: (convId: string, b: MeetingSummaryRequest & { elapsedMs?: number } = {}) =>
    request<{ meeting: MeetingView }>('POST', `/api/conversations/${convId}/meeting/summarize`, b),
  discardMeeting: (convId: string) => request<{ meeting: MeetingView }>('DELETE', `/api/conversations/${convId}/meeting`),

  // external bots (Remote MCP + OAuth 2.1 + Outbound Webhooks)
  externalBots: () => request<ExternalBotsView>('GET', '/api/external-bots'),
  updateExternalBots: (
    patch: Omit<Partial<ExternalBotsSettings>, 'publicOrigin' | 'defaultBudgetUsd'> & {
      publicOrigin?: string | null;
      defaultBudgetUsd?: number | null;
      confirmFullAccess?: boolean;
    },
  ) => request<ExternalBotsView>('PUT', '/api/external-bots', patch),
  createExternalBotToken: (b: { name: string; preset?: ExternalBotPreset; scope: ExternalBotScope; webhookUrl?: string }) =>
    request<ExternalBotCreatedToken>('POST', '/api/external-bots/tokens', b),
  updateExternalBotClient: (
    id: string,
    patch: { name?: string; scope?: ExternalBotScope; webhookUrl?: string | null; rotateWebhookSecret?: boolean },
  ) =>
    request<{ client: ExternalBotClientView; webhookSecret?: string }>(
      'PATCH',
      `/api/external-bots/clients/${encodeURIComponent(id)}`,
      patch,
    ),
  testExternalBotWebhook: (id: string) =>
    request<{ ok: true; status?: number }>('POST', `/api/external-bots/clients/${encodeURIComponent(id)}/webhook/test`, {}),
  revokeExternalBotClient: (id: string) => request<{ ok: true }>('DELETE', `/api/external-bots/clients/${encodeURIComponent(id)}`),
  externalBotPendingConsent: (requestId: string) =>
    request<ExternalBotConsentView>('GET', `/api/external-bots/oauth/pending/${encodeURIComponent(requestId)}`),
  decideExternalBotConsent: (requestId: string, b: { approve: boolean; scope?: ExternalBotScope }) =>
    request<{ redirectUrl: string }>('POST', `/api/external-bots/oauth/pending/${encodeURIComponent(requestId)}/decision`, b),

  // Global Outbox (cross-conversation approval queue)
  globalOutbox: (opts?: { status?: OutboxStatus; limit?: number }) => {
    const q = new URLSearchParams();
    if (opts?.status) q.set('status', opts.status);
    if (opts?.limit) q.set('limit', String(opts.limit));
    const qs = q.toString();
    return request<{ items: GlobalOutboxItem[]; pendingCount: number }>('GET', `/api/outbox${qs ? `?${qs}` : ''}`);
  },
  batchAnswerOutbox: (action: 'send' | 'discard', items: { convId: string; itemId: string }[]) =>
    request<{ results: { convId: string; itemId: string; ok: boolean; error?: string }[]; pendingCount: number }>(
      'POST',
      '/api/outbox/batch',
      { action, items },
    ),

  // Action Guard & Ops Audit
  guardRules: () => request<{ rules: ActionGuardRule[] }>('GET', '/api/guard/rules'),
  createGuardRule: (b: { toolPattern: string; label: string; reason?: string; tier?: ActionGuardTier; enabled?: boolean }) =>
    request<{ rule: ActionGuardRule }>('POST', '/api/guard/rules', b),
  updateGuardRule: (id: string, b: Partial<Pick<ActionGuardRule, 'toolPattern' | 'label' | 'reason' | 'tier' | 'enabled'>>) =>
    request<{ rule: ActionGuardRule }>('PUT', `/api/guard/rules/${encodeURIComponent(id)}`, b),
  deleteGuardRule: (id: string) => request<{ ok: true }>('DELETE', `/api/guard/rules/${encodeURIComponent(id)}`),
  opsAudit: (opts?: { limit?: number; category?: OpsAuditCategory }) => {
    const q = new URLSearchParams();
    if (opts?.limit) q.set('limit', String(opts.limit));
    if (opts?.category) q.set('category', opts.category);
    const qs = q.toString();
    return request<{ entries: OpsAuditEntry[] }>('GET', `/api/audit${qs ? `?${qs}` : ''}`);
  },

  // Inbound Channels (External Webhooks) & Isolated Public Tunnel
  channelTunnelStatus: () => request<ChannelTunnelStatus>('GET', '/api/channels/tunnel'),
  startChannelTunnel: (provider: 'auto' | ChannelTunnelProvider = 'auto') =>
    request<ChannelTunnelStatus>('POST', '/api/channels/tunnel/start', { provider }),
  stopChannelTunnel: () => request<ChannelTunnelStatus>('POST', '/api/channels/tunnel/stop', {}),
  channels: () => request<{ channels: InboundChannel[] }>('GET', '/api/channels'),
  createChannel: (b: {
    kind: InboundChannelKind;
    name: string;
    eventFilter?: string;
    promptTemplate?: string;
    targetConversationId?: string;
    targetGroupId?: string;
    signingSecret?: string;
    enabled?: boolean;
  }) => request<{ channel: InboundChannel; token: string }>('POST', '/api/channels', b),
  updateChannel: (
    id: string,
    b: Partial<Pick<InboundChannel, 'name' | 'eventFilter' | 'promptTemplate' | 'targetConversationId' | 'targetGroupId' | 'enabled'>> & {
      signingSecret?: string | null;
    },
  ) => request<{ channel: InboundChannel }>('PATCH', `/api/channels/${encodeURIComponent(id)}`, b),
  deleteChannel: (id: string) => request<{ ok: true }>('DELETE', `/api/channels/${encodeURIComponent(id)}`),
  testChannel: (id: string, b?: { eventType?: string; payload?: unknown }) =>
    request<{ ok: true; conversationId: string; messageId: string }>('POST', `/api/channels/${encodeURIComponent(id)}/test`, b ?? {}),

  // Unified Agent Virtual Office (read-only snapshot)
  virtualOffice: () => request<VirtualOfficeSnapshot>('GET', '/api/office'),
};
