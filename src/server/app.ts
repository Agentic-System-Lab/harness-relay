import type { HttpBindings } from '@hono/node-server';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants, existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { lstat, open, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { AUTH_KEY_HEADER, RELAY_FOLDER, SIGNED_OUT, browserLabel, mobileBrowserLabel } from '../shared/auth';
import { CODE_TTL_MS, HOST_SESSION_COOKIE, SESSION_COOKIE, SESSION_MAX_AGE_S, type AuthStore } from './auth';
import { externalBotRouteGate, normalizeExternalBotPublicOrigin, normalizeExternalBotWebhookUrl } from '../shared/externalBots';
import {
  EXTERNAL_BOT_APPROVAL_POLICIES,
  EXTERNAL_BOT_MAX_PERMISSIONS,
  EXTERNAL_BOT_PRESETS,
  type ExternalBotApprovalPolicy,
  type ExternalBotMaxPermission,
  type ExternalBotPreset,
  type ExternalBotScope,
  type ExternalBotsSettings,
  type ExternalBotsView,
} from '../shared/types';
import { ExternalBotsStore } from './externalBotsStore';
import { ExternalBotWebhooks } from './externalBotWebhooks';
import { mountExternalBotRoutes } from './externalMcp';
import { AppPreviews, isPreviewHost } from './appPreviews';
import { PreviewTlsManager } from './previewTls';
import {
  appProblems,
  changedPreviewTarget,
  detectPreviewTarget,
  hasPreviewableFolderEntry,
  previewAddress,
  previewParent,
  previewTarget,
  projectPreviewOwner,
  projectPreviewRequestAllowed,
} from './previewTarget';
import { previewPrivatePath } from './previewFiles';
import { AppPublisher } from './publish';
import type {
  AppPreviewRequest,
  CommandProposal,
  PinnedItemRef,
  PreviewTerminalEvent,
  PublishRequest,
  SkillRequest,
  TailscaleDesktopStatus,
  TailscaleSetupOutcome,
  TailscaleSetupStatus,
} from '../shared/types';
import { isTailscaleSetupReady, normalizeTsNetHost } from './tailscale';
import { canAdmitCustomAcp, customAcpFingerprint } from '../shared/customAcp';
import { firstDisallowedPausedProvider } from '../shared/memberPause';
import {
  CUSTOM_ACP_LIMITS,
  HANDOFF_LIMITS,
  LEAD_SKILL_AGENT_ID,
  MEETING_LIMITS,
  SKILL_MENU_LIMITS,
  STOP_HELD,
  applyConvPermissionToAgents,
  customAcpSlug,
  isBuiltinProvider,
  isCustomAcpProvider,
  nativeItemsFor,
  nativeOffFor,
  providerLabel,
  type BuiltinProvider,
  type CustomAcpProbeReport,
} from '../shared/types';
import { probeCustomAcpHarness } from './customAcpProbe';
import { OpenDryRunService } from './openDryRun';
import { commandFiles, dropPin, takePin } from './fixedCommands';
import { RECOMMENDED_SCRIPT_CONTENTS, materializeRecommendedScript } from './recommendedScripts';
import { createRecommendedCliManager, isManagedCliSlug, type RecommendedCliManager } from './recommendedCliInstall';
import { canInstallRecommendedCli, canRemoveRecommendedCli, recommendedToolById } from '../shared/recommendedTools';
import { buildCoachingSnapshot, isCoachingStage } from '../shared/coaching';
import { aboutInfo, relayVersion } from './about';
import { CliInstaller } from './cliInstall';
import { SandboxSetup } from './sandboxSetup';
import { composerSubmitWakesTask, messageTargetKind } from '../shared/projectAsk';
import { ledgerEntryExternallyVisible, projectLedgerNeedsReview } from '../shared/projectLedger';
import { isCrossProjectIntent, isProjectLinkRelation } from '../shared/crossProject';
import { commonAppDependencies, type AppDependencies } from './appDependencies';
import { GitInstall } from './gitInstall';
import { CONFIG, ENV_LIMITS, limitsOf } from './config';
import { APP_SERVERS, DRAFT_APPS, HOSTED_APPS, type DraftApp } from '../shared/apps';
import { TeamsGraph } from './connectors/teams';
import { OutlookGraph } from './connectors/outlookPs';
import { caldavDiscoverMayReuseSecret } from './connectors/icsFeed';
import { gwsStatus } from './connectors/gwsCli';
import { githubSignOut, githubStatus } from './connectors/apps';
import { draftAvailability } from './connectors/draftAvailability';
import { HostedAppChecks } from './connectors/hostedApps';
import { checkedVault } from './connectors/obsidian';
import { agentFolderOptions, agentHomeWarnings, realPath, relayFolderRefusal } from './protect';
import {
  PREVIEW_NOT_READY,
  DEFAULT_ACCOUNT,
  FILE_EDIT_LIMITS,
  FILE_LIMITS,
  FOLDER_BUSY,
  isFolderAttachment,
  type FileDeleteRequest,
  type FileSaveRequest,
  type FileFolderRequest,
  type FileUploadRequest,
  keyOnlyAccount,
  GROUP_LIMITS,
  PROJECT_ASK_LIMITS,
  WORKSPACE_ASK_LIMITS,
  PROJECT_BRIEF_LIMITS,
  PROJECT_PLAN_LIMITS,
  TASK_LIMITS,
  LANGS,
  PROVIDER_LABEL,
  isOpenProvider,
  PROVIDERS,
  SHARE_FILES_MAX,
  SHARE_FILES_MAX_BYTES,
  SHARE_FILE_MAX_BYTES,
  SHARE_FILE_REFUSED,
  SHARE_FILE_URL_MAX,
  SHARE_MAX_BYTES,
  TEAM_WORKTREE,
  TRACKING_LIMITS,
  VOICE_MAX_SECONDS,
  cwdsOf,
  cwdSettings,
  MAX_CWDS,
  projectRootsOf,
  pendingPlan,
  PUSH_GONE,
  PUSH_TAKEN,
  type ApprovalAnswer,
  HANDOVER_LIMITS,
  type ComputerScreenEvent,
  type HandoverAnswer,
  type HandoverScreenEvent,
  type CheckList,
  type AgentConfig,
  type Conversation,
  DEFAULT_LIMITS,
  SERVER_LIMIT_KEYS,
  type ServerLimits,
  type ConversationSchedule,
  type ConversationSettings,
  type NewScheduleHook,
  type ScheduleUpdate,
  type Lang,
  type PickedFolders,
  type ProactiveFeedbackType,
  LEDGER_CATEGORIES,
  LEDGER_LIMITS,
  type LedgerCategory,
  type ProjectLedgerEntry,
  type ProjectSharePageInput,
  type Provider,
  type ServerEvent,
  type ReportScreenshots,
  type ShareLink,
  type SharedPage,
  type TeamPreset,
  type WorkingDirectories,
  type ZipCheck,
  PERMISSION_LEVELS,
  PROJECT_STARTS,
  TASK_REVIEWS,
  TECH_DEPTHS,
  type TechDepth,
  PERMISSION_ORDER,
  CWD_MISSING,
  type Permission,
  type PermissionLevel,
  type CostOptimizationSettingsView,
  type CostOptimizationUpdate,
  type CostProxyLevel,
  type GenerativeUiSettingsView,
  type JobsSettingsView,
  UI_LIMITS,
  DECISION_MODEL_PRESETS,
  type DecisionPresetId,
  type LabsView,
  type PlannedThread,
  REVISE_REQUEST_MAX,
} from '../shared/types';
import { ADJUSTMENT_LIMIT, CHAT_TITLE_CHARS } from './projectAdjustments';
import { applyDiscoveryLeadEdit } from './projectDiscovery';
import { plannedThreads } from './projectPlan';
import { canChangeProjectCwd, projectExtraRootValid, projectFolderNesting, projectRoot } from './projectFolders';
import { repoRoot } from './workspace';
import { testDecisionEndpoint } from './decisionModel';
import { DecisionModelManager, detectDecisionHardware, managedDecisionPreset } from './decisionSetup';
import { OllamaManager } from './ollama';
import type { AgentsViewSync } from './agentsview';
import { freshTracking } from '../shared/tracking';
import { dependsGraph, dependsProblem } from '../shared/taskDepends';
import { scheduleSkillsDesign } from '../shared/skills';
import { hasRules } from '../shared/checks';
import { gatewayNode, sandboxAvailable, servingPort } from './relaySandbox';
import { checksEnvironment } from './checkCommands';
import { Handovers, checkInputs, type HandoverRefusal } from './browser/handover';
import { checkComputerInputs } from './computer/input';
import { processInGroup } from './computer/cua';
import { ComputerService } from './computer/session';
import { discoverCalendars } from './connectors/caldav';
import { calendarBackend } from './connectors/calendar';
import type { McpOAuth } from './oauth/mcp';
import type { OAuthService } from './oauth/service';
import { keptPasswordFits } from './connectors/accounts';
import { testMail } from './connectors/test';
import type { Scheduler } from './scheduler';
import {
  attachmentPath,
  attachmentsDir,
  checkFolderNames,
  decodeAttachments,
  isInlineImage,
  projectAskAttachmentPath,
  projectAskAttachmentsDir,
  safeFileName,
  sideAttachmentPath,
  sideAttachmentsDir,
  workspaceAskAttachmentPath,
  workspaceAskAttachmentsDir,
  type AttachmentPart,
  type AttachmentUpload,
} from './attachments';
import {
  fileInRoot,
  fileRoots,
  isProtectedRootLink,
  isSafeConfiguredRoot,
  listFolder,
  mediaInRoot,
  previewFile,
  readPreview,
  zipPlan,
  type ZipPlan,
} from './files';
import { fileKey, withheldFileKeys } from './db';
import { createFolder, deletePath, rootReadOnly, saveText, uploadFile } from './fileEdit';
import { zipStream } from './zip';
import { copyGrokTrust, restoreGrokTrustAll, trustGrokFolderAll } from './grokTrust';
import { NativeSetupService, listedFile, nativeForClient } from './native';
import { ChannelTunnelService } from './channelTunnel';
import { WorkspaceOpsService } from './workspaceOps';
import { registerWorkspaceOpsRoutes } from './workspaceOpsRoutes';
import type { Hub } from './hub';
import { byteRange, contentDisposition, mediaRoots, mediaType, resolveDownload, resolveMedia, resolveSideFollowUpMedia } from './media';
import { titleFrom } from '../shared/conversationTitle';
import { HttpError, forClient, scheduleForClient, type Orchestrator, type ScheduledSend } from './orchestrator';
import { KeyOnlyAccountError, type ProviderService } from './providers';
import { DATA_DIR, type SettingsStore } from './settings';
import { fileLinkCount, fileLinksIn, megabytesOver, replaceFileLinks, shareFileHref, shareSize } from '../shared/share';
import {
  ShareError,
  findProjectShareFiles,
  findShareFiles,
  gistDescription,
  gistFileNames,
  parseProjectShareFileRefs,
  parseProjectSharePages,
  parseShareFileRefs,
  readShareFiles,
  shareProjectToGist,
  shareToGist,
  GhLogin,
  unshareGist,
  validGistId,
  type FoundShareFile,
  type GistUpload,
} from './share';
import { parseScreenshots, uploadScreenshots } from './screenshots';
import { Updates } from './updates';
import { DesktopWsl } from './desktopWsl';
import { listEndpointModels, verifyEndpointModels } from './endpointModels';
import type { ProactiveService } from './proactive';
import type { Store, TaskRequest } from './store';
import {
  ensureFolder,
  expandPath,
  foldCase,
  validAccountLabel,
  validAgentHome,
  validApiBackend,
  validEndpointId,
  validateBackendKey,
  validateEndpoint,
  validateEndpointCatalog,
  validAgentsViewLink,
  validAgentsViewUrl,
  validDirectories,
  validDirectory,
  validGroupName,
  validVoiceModel,
  validateAccountUpdate,
  validateAgents,
  validateCustomAcpCreate,
  validateCustomAcpProbe,
  validateCustomAcpUpdate,
  validateLead,
  validateLeadByKind,
  validateNativeItems,
  validateNativeOff,
  validDecisionModel,
  validLabs,
  validProactive,
  validateMcpServer,
  validateProviderUpdate,
  validateInboxRead,
  validatePushSubscription,
  validateBudget,
  validateSchedule,
  serverTimeZone,
  validateChecks,
  validateSettings,
  validateConfirmPlanBody,
  validateRecommendationApply,
  validateRecommendationDisable,
  validateRecommendationId,
  validateRecommendationRemove,
  validateSkillContentUpdate,
  validateSkillReset,
  validateToolLibraryUpdate,
  validateMemoryNoteCreate,
  validateMemoryNoteUpdate,
  validateMemorySettings,
  validateSuggestionDecline,
  validateSuggestionRead,
  validateSuggestionSettings,
  validateExperienceDecline,
  validateExperienceRollback,
  validateExperienceSettings,
  validateExperienceSkillPatch,
  validConnectorId,
  validOAuthProvider,
  validOAuthUses,
  validateOAuthCalendar,
  validateOAuthClient,
  validateMailAccount,
  validateCalendarAccount,
  validateVoiceUpdate,
  validTtsBackend,
  validTtsGpuModel,
  validTtsModel,
  validateTtsRefVoice,
  validateTtsSpeak,
  validateTtsUpdate,
  validSkillPath,
  validSkillRequests,
} from './validate';
import { buildMeetingSummaryPrompt, meetingSummaryInstructions, meetingSummaryTemplate } from '../shared/meeting';
import { MeetingService } from './meetings';
import { TtsService } from './tts';
import { VoiceService } from './voice';
import { existingFolder, systemFolderPicker, type FolderPicker } from './folderPicker';
import { eventFromPayload, eventRefusal, nextRun, validTimeZone, watchOf, type EventFrom } from '../shared/schedule';
import { proposalUpdate } from '../shared/scheduleProposal';
import { checkReorganize } from './grouping';
import { cardStatus, changesTask, projectFolderOf, taskText, threadOf } from './taskGroups';
import { currentLang, parseLang, t, withLang } from './i18n';
import { testPayload, type AlertWatcher } from './alerts';
import type { PushService } from './push';

export interface AppDeps {
  /**
   * Signed-in browsers: every request but signing in must come from one (`src/server/auth.ts`).
   * Null takes no sign-in, for tests only: then any program on this computer could drive the agents.
   */
  auth: AuthStore | null;
  previews?: AppPreviews;
  /** Publishing previews to the user's Render and Neon accounts (`publish/`); created when not given. */
  publisher?: AppPublisher;
  store: Store;
  settings: SettingsStore;
  hub: Hub;
  orchestrator: Orchestrator;
  providers: ProviderService;
  /** Voice input; created on demand when not given (it does nothing until used). */
  voice?: VoiceService;
  /** Voice output (TTS) & spoken briefings; created on demand when not given. */
  tts?: TtsService;
  /** Managed System 1 decision model daemon (`ollaya`); created on demand when not given. */
  decisionManager?: DecisionModelManager;
  /** Local Ollama one-click installer/uninstaller and quick-connect model manager; created on demand when not given. */
  ollama?: OllamaManager;
  /** Automated compatibility & design/safety probe for user-connected custom ACP harnesses (swappable in tests). */
  probeCustomAcp?: typeof probeCustomAcpHarness;
  /** Isolated, read-only dry-run model connection tester for open-source coding agents (swappable in tests). */
  openDryRun?: OpenDryRunService;
  /** Local meeting notes; created on demand when not given. */
  meetings?: MeetingService;
  /** Universal workspace operations (Action Guard, Inbound Channels, Ops Audit); created when not given. */
  ops?: WorkspaceOpsService;
  /** Isolated public webhook ingress & one-click tunnel manager; created when not given. */
  channelTunnel?: ChannelTunnelService;
  /** Installs and removes the CLIs from Settings; created when not given (it does nothing until asked). */
  clis?: CliInstaller;
  /** Isolated one-click installer/remover for recommended official CLIs; created when not given. */
  recommendedCli?: RecommendedCliManager;
  /** What the agents' sandboxes need that is missing here, and installing it; created when not given. */
  sandboxSetup?: SandboxSetup;
  gitInstall?: GitInstall;
  appDependencies?: AppDependencies;
  /** Asks each CLI what it loads by itself; created when not given. */
  native?: NativeSetupService;
  /** Sends conversations to AgentsView; its last failure is shown with the settings. */
  agentsView?: AgentsViewSync;
  /** Extra Host names allowed besides localhost (RELAY_ALLOWED_HOSTS). */
  extraHosts?: string[];
  /**
   * Started by the desktop app (desktop/): it has no terminal, so a browser that is not signed in is
   * pointed at the app's menu (which opens a new sign-in link) instead of the link printed at start.
   */
  desktopApp?: boolean;
  /** Current private HTTPS endpoint for the listening port, from Tailscale Serve. */
  phoneAddress?: () => string | undefined | Promise<string | undefined>;
  /** Live computer Tailscale status probe for `GET /api/tailscale/status`. */
  tailscaleStatus?: () => TailscaleDesktopStatus | undefined | Promise<TailscaleDesktopStatus | undefined>;
  /** Configures persistent (`--bg`) Tailscale Serve sharing for `POST /api/tailscale/setup`. */
  tailscaleSetup?: () => TailscaleSetupOutcome | Promise<TailscaleSetupOutcome>;
  /** Called when `POST /api/tailscale/setup` verifies a new `.ts.net` hostname so startup hooks see it immediately. */
  onTailscaleHostAdded?: (host: string) => void;
  /** This Harness Relay's version, for a problem report (`about.ts`; a fake in tests). */
  version?: () => Promise<string>;
  /** Opens this computer's own folder dialog for the working directory box (a fake in tests). */
  folderPicker?: FolderPicker;
  /**
   * Puts a shared conversation's page on the web, with the files it takes along (its placeholder links
   * name them by their place in `files`), and takes it down (secret gists through `gh`; fakes in tests).
   */
  gists?: {
    /** `onFilesGist`: told of the files gist as soon as it is made, as it would be left without a page. */
    create(html: string, description: string, files?: GistUpload[], onFilesGist?: (gist: ShareLink) => void): Promise<ShareLink>;
    /** Multi-page project gist (`index.html` + `task-<n>.html` subpages) + optional files gist. */
    createProject?(
      indexHtml: string,
      pages: ProjectSharePageInput[],
      description: string,
      files?: GistUpload[],
      onFilesGist?: (gist: ShareLink) => void,
    ): Promise<ShareLink>;
    remove(id: string): Promise<void>;
  };
  /** The desktop app's updates (`updates.ts`); none when it is not given. */
  updates?: Updates;
  /** The Windows desktop app's WSL2 status and guided setup (`desktopWsl.ts`); none when not given. */
  desktopWsl?: DesktopWsl;
  /**
   * Tells the desktop app that started the server the language the chat in its window shows (its tray
   * menu, menu bar and dialogs follow it); none for `npm start` and `npm run dev`.
   */
  desktopLang?: (lang: Lang) => void;
  /** Accounts per CLI, team size and the turn timeout, from the environment (`config.ts`; others in tests). */
  limits?: ServerLimits;
  /** Which limit keys were set by the startup environment (tests passing `limits` infer differing keys when omitted). */
  envLimits?: Partial<ServerLimits>;
  /** Dedicated HTTPS preview domain from startup environment (`RELAY_PREVIEW_DOMAIN`; overridden by Settings → Advanced). */
  previewDomain?: string;
  previewTls?: PreviewTlsManager;
  /** Puts a problem report's screenshots on GitHub as a secret gist, and deletes it again (`gh`; fakes in tests). */
  screenshotGists?: {
    upload(files: GistUpload[]): Promise<ReportScreenshots>;
    remove(id: string): Promise<void>;
  };
  /** Signs gh in for sharing from the share dialog (`GhLogin`: gh's own device sign-in; fakes in tests). */
  teams?: Pick<TeamsGraph, 'status' | 'install' | 'connect' | 'disconnect' | 'connectPosting' | 'disconnectPosting'>;
  outlookPs?: Pick<OutlookGraph, 'connected' | 'status' | 'install' | 'connect' | 'disconnect' | 'connectSending' | 'disconnectSending'>;
  gwsCheck?: typeof gwsStatus;
  ghLogin?: Pick<GhLogin, 'start' | 'view' | 'cancel'>;
  /** Browsers' push subscriptions and sending to them (`push.ts`); without it, no push notifications. */
  push?: PushService;
  /** Tells subscribed browsers when agents finish or need the user, unless their page is in front (`alerts.ts`). */
  alerts?: AlertWatcher;
  /** Checks what an automation that starts when something happens waits for, on the user's Check now (`scheduler.ts`). */
  scheduler?: Pick<Scheduler, 'check'>;
  /** The hand-overs of the chats' browsers going on (`browser/handover.ts`): the browser tools' own, else none. */
  handovers?: Handovers;
  /** The chats' Cua computers (`computer/session.ts`): the computer tools' own; without it, one that never finds Cua. */
  computer?: ComputerService;
  /** Accounts that sign in with OAuth (`oauth/service.ts`); Settings' own when not given (stand-in providers in tests). */
  oauth?: OAuthService;
  /** The tool library MCP servers' own sign-ins (`oauth/mcp.ts`), with `oauth`'s sign-ins; Settings' own when not given. */
  mcpOAuth?: McpOAuth;
  /** Labs Proactive assistant engine (`src/server/proactive.ts`). */
  proactive?: ProactiveService;
  /**
   * Why Settings → Advanced → Labs' modes cannot run on this computer (no sandbox for the code, no Node.js), in the
   * request's language, or undefined when they can (a fake in tests: the real one starts a sandbox).
   */
  labsUnavailable?: () => Promise<string | undefined>;
  /** Returns true once the server has entered shutdown draining (rejects new requests with 503 while agents stop). */
  isShuttingDown?: () => boolean;
  /** External bots client/token/OAuth 2.1 store (defaults to one backed by `store.database` + `settings.secretStore()`). */
  externalBots?: ExternalBotsStore;
  /** Outbound signed HTTPS webhook dispatcher for External Bots (injectable in tests). */
  externalBotWebhooks?: ExternalBotWebhooks;
}

/** A recording of the longest allowed length (16 kHz, 16-bit mono WAV) in base64, with room to spare. */
const VOICE_MAX_BASE64 = Math.ceil(((VOICE_MAX_SECONDS + 10) * 32_000 * 4) / 3) + 1024;

/**
 * Refuses the files a share would take along when one cannot go (409, for the dialog to check them
 * again), or when there are too many of them, or too many bytes (413).
 */
function refuseShareFiles(found: FoundShareFile[]): void {
  const refused = found.find((f) => f.info.problem);
  if (refused) {
    const problem = refused.info.problem!;
    const reason = problem === 'too-large' ? t().shareFileTooLarge(shareSize(SHARE_FILE_MAX_BYTES)) : t().shareFileProblem[problem];
    throw new HttpError(409, t().shareFileRefused(refused.info.name, reason), SHARE_FILE_REFUSED);
  }
  if (found.length > SHARE_FILES_MAX) throw new HttpError(413, t().shareFilesTooMany(SHARE_FILES_MAX));
  const total = found.reduce((sum, f) => sum + (f.info.size ?? 0), 0);
  if (total > SHARE_FILES_MAX_BYTES) {
    throw new HttpError(413, t().shareFilesTooLarge(megabytesOver(total), shareSize(SHARE_FILES_MAX_BYTES)));
  }
}

/** A folder's real path (links resolved), as Grok sees it; the path itself when it cannot be resolved. */
function realDir(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

/** The HTTP API (`/api/*`). Static files and the listening server are set up in `index.ts`. */
/** The SHA-256 (hex) of a webhook's token: all the database keeps of it. */
export function hookHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * What a saved automation keeps of what it waits for when it is saved again: each trigger's, all of
 * it, while it stays (the same source, by its key: its conditions may change) and the automation stays
 * on; nothing of a trigger removed or whose source changed (a new one starts afresh), nor of any when
 * it is turned on again, so that what came while it was off does not start it.
 */
function keptWatches(prev: ConversationSchedule | undefined, update: ScheduleUpdate): Pick<ConversationSchedule, 'watches'> {
  if (!prev?.watches || prev.repeat.kind !== 'event' || update.repeat.kind !== 'event') return {};
  if (!prev.enabled && update.enabled) return {};
  const watches = update.repeat.triggers.flatMap((t) => watchOf(prev, t) ?? []);
  return watches.length ? { watches } : {};
}

/** A request's body as text, or undefined once it is longer than `max` bytes (reading stops there). */
async function readLimited(req: Request, max: number): Promise<string | undefined> {
  const reader = req.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Two hashes compared in constant time. */
function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** What the user changed on a proposed fixed command's card before saving it (checked again by the orchestrator). */
function proposalEdits(value: unknown): Partial<CommandProposal> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const v = value as Record<string, unknown>;
  const words = (x: unknown) => (Array.isArray(x) ? x.filter((w): w is string => typeof w === 'string') : undefined);
  return {
    ...(typeof v.name === 'string' ? { name: v.name } : {}),
    ...(typeof v.run === 'string' ? { run: v.run } : {}),
    ...(words(v.hosts) ? { hosts: words(v.hosts) } : {}),
    ...(words(v.secrets) ? { secrets: words(v.secrets) } : {}),
    ...(typeof v.cwd === 'string' ? { cwd: v.cwd } : {}),
    ...(typeof v.publishes === 'boolean' ? { publishes: v.publishes } : {}),
  };
}

/**
 * Whether an incoming webhook call (`POST /api/hooks/:id`) came directly from a local loopback peer
 * without proxy forwarding headers. Mirrors `hook_peer_allowed` in `bend/security.bend`.
 * - When the HTTP runtime provides `incoming.socket` (`hasIncoming === true`), `peer` MUST be a
 *   loopback address (`127.0.0.1`, `::1`, or `::ffff:127.0.0.1`); missing/unknown peer fails closed.
 * - Any forwarding header (`Forwarded`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`)
 *   is ALWAYS rejected so a reverse proxy or tailnet forwarder cannot reach local-only webhooks.
 */
export function isLoopbackWebhookRequest(peer: string | undefined, hasIncoming: boolean, hasForwardedHeaders: boolean): boolean {
  if (hasForwardedHeaders) return false;
  if (!hasIncoming) return true;
  return peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
}

/**
 * Validates a candidate Tailscale pairing origin for `POST /api/auth/codes`:
 * must be an `https://<name>.ts.net[:port]` origin (no path, query, fragment or credentials,
 * valid port 1–65535 when present) whose hostname (case-insensitive) is in `extraHosts`.
 * Mirrors `phone_origin_allowed` in `bend/security.bend`.
 */
export function allowedPhoneOrigin(url: string | undefined, extraHosts: readonly string[]): string | undefined {
  if (!url) return undefined;
  const m = /^https:\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.ts\.net)(?::([1-9]\d{0,4}))?$/i.exec(url);
  if (!m) return undefined;
  const host = m[1]!.toLowerCase();
  const portStr = m[2];
  if (portStr !== undefined) {
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  }
  const allowed = extraHosts.some((h) => h.trim().toLowerCase() === host);
  return allowed ? `https://${host}${portStr ? `:${portStr}` : ''}` : undefined;
}

/** Normalizes a Host header value for HTTPS comparison (lowercased, default `:443` stripped). */
export function normalizeHttpsHost(host: string | undefined): string | undefined {
  const trimmed = host?.trim().toLowerCase();
  if (!trimmed || /[\s/\\@]/.test(trimmed)) return undefined;
  return trimmed.endsWith(':443') ? trimmed.slice(0, -4) : trimmed;
}

/**
 * Whether `Origin` is an exact `https://` origin whose `host[:port]` (default 443 normalized) matches `Host`.
 * Rejects plain HTTP, cross-site origins, and same-host different-port origins (e.g. `:9999` vs `:443`).
 */
export function exactHttpsOriginMatchesHost(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || !origin.startsWith('https://')) return false;
  const target = normalizeHttpsHost(host);
  if (!target) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.origin !== origin) return false;
  return parsed.host.toLowerCase() === target;
}

/** Whether `Sec-Fetch-Site` allows same-origin HTTPS session restore (absent on older browsers, else strictly `same-origin`). */
export function secFetchSiteAllowsRestore(header: string | undefined): boolean {
  return header === undefined || header.trim().toLowerCase() === 'same-origin';
}

/**
 * Security gate for `POST /api/auth/restore` (restoring a missing `X-Relay-Key` from an inherited HTTPS
 * `__Host-` cookie when an iOS/macOS Home Screen web app launches after Safari copied cookies without `localStorage`).
 * Mirrors `https_session_restore_allowed` in `bend/security.bend`.
 */
export function httpsSessionRestoreAllowed(o: {
  isHttps: boolean;
  isLoopbackHost: boolean;
  hostAllowed: boolean;
  originExactMatch: boolean;
  secFetchSiteOk: boolean;
  hasValidHostCookie: boolean;
  withinRateLimit: boolean;
}): boolean {
  return (
    o.isHttps && !o.isLoopbackHost && o.hostAllowed && o.originExactMatch && o.secFetchSiteOk && o.hasValidHostCookie && o.withinRateLimit
  );
}

const FORWARDED_HEADERS = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'] as const;

export function createApp({
  auth,
  store,
  settings,
  hub,
  orchestrator,
  providers,
  voice = new VoiceService(settings),
  tts = new TtsService(settings),
  decisionManager = new DecisionModelManager(),
  ollama = new OllamaManager(DATA_DIR),
  probeCustomAcp = probeCustomAcpHarness,
  openDryRun = new OpenDryRunService({ settings, providers }),
  meetings = new MeetingService(store.database, voice, hub),
  ops = new WorkspaceOpsService(store.database, store),
  channelTunnel = new ChannelTunnelService(),
  clis = new CliInstaller(settings, { changed: (p) => providers.invalidate(p), busy: () => orchestrator.anyRunning() }),
  recommendedCli = createRecommendedCliManager(),
  sandboxSetup = new SandboxSetup({ changed: () => providers.invalidate() }),
  gitInstall = new GitInstall(sandboxSetup.linux, {}, clis),
  appDependencies = commonAppDependencies(sandboxSetup.linux, () => Boolean(settings.tools.browserStatus().using), clis),
  native = new NativeSetupService(settings),
  agentsView,
  extraHosts = [],
  desktopApp = false,
  phoneAddress,
  tailscaleStatus,
  tailscaleSetup,
  onTailscaleHostAdded,
  version = relayVersion,
  folderPicker = systemFolderPicker(),
  gists = {
    create: (html, description, files, onFilesGist) => shareToGist(html, description, undefined, files, { onFilesGist }),
    createProject: (indexHtml, pages, description, files, onFilesGist) =>
      shareProjectToGist(indexHtml, pages, description, undefined, files, { onFilesGist }),
    remove: unshareGist,
  },
  screenshotGists = { upload: (files) => uploadScreenshots(files), remove: unshareGist },
  ghLogin = new GhLogin(),
  teams = new TeamsGraph(),
  outlookPs = new OutlookGraph(),
  gwsCheck = gwsStatus,
  updates = new Updates(undefined, version),
  desktopWsl = new DesktopWsl(undefined),
  desktopLang,
  limits,
  envLimits,
  previewDomain,
  previewTls,
  push,
  alerts,
  scheduler,
  oauth = settings.oauth,
  mcpOAuth = settings.mcpOAuth,
  previews = new AppPreviews('test'),
  handovers = new Handovers(),
  computer = new ComputerService({
    run: () => Promise.reject(new Error('Cua is not installed')),
    available: () => false,
    startMcp: () => Promise.reject(new Error('Cua is not installed')),
    dataDir: DATA_DIR,
    handovers,
    folderOf: (id) => store.cwdOf(id),
  }),
  publisher = new AppPublisher(settings.publish, { owner: 'test' }),
  proactive,
  labsUnavailable = async () => {
    if (process.platform === 'win32') return t().labsWindows;
    if (!gatewayNode()) return t().labsNoNode;
    const sandbox = await sandboxAvailable();
    return sandbox.ok ? undefined : sandbox.reason;
  },
  isShuttingDown,
  externalBots = new ExternalBotsStore(store.database, settings.secretStore()),
  externalBotWebhooks,
}: AppDeps): Hono {
  const app = new Hono();
  const baseLimits = limits ?? limitsOf(CONFIG);
  const basePreviewDomain = previewDomain !== undefined ? previewDomain : CONFIG.previewDomain;
  const effectivePreviewDomain = () => settings.previewDomain(basePreviewDomain);
  const effectivePreviewHttpsPort = () => previewTls?.activeHttpsPort(effectivePreviewDomain());
  const envLimitSet: Partial<ServerLimits> =
    envLimits ??
    (limits ? Object.fromEntries(SERVER_LIMIT_KEYS.filter((k) => limits[k] !== DEFAULT_LIMITS[k]).map((k) => [k, limits[k]])) : ENV_LIMITS);
  const getLimits = () => settings.limits(baseLimits);
  // Cua installed from Settings (or updated over Harness Relay's own copy, its computers turned off first and
  // none started meanwhile): the desktop image its computers are made from is downloaded next.
  appDependencies.guard('cua', computer.installGuard());
  appDependencies.onInstalled('cua', () => computer.startImage());
  const hostedApps = new HostedAppChecks(settings);
  const availableDraftApps = draftAvailability(
    settings,
    oauth,
    providers,
    teams,
    hostedApps,
    undefined,
    undefined,
    undefined,
    outlookPs,
    gwsCheck,
  );
  /** The gists of report screenshots uploaded since the server started: only these can be deleted here. */
  const screenshots = new Set<string>();
  /**
   * The files gists of the shares being made: recorded as unfinished as soon as they exist, but not
   * listed, nor removed, until their share is done (after a restart, one left so is listed).
   */
  const making = new Set<string>();

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(
        { error: err.message, ...(err.code ? { code: err.code } : {}), ...(err.paths ? { paths: err.paths } : {}) },
        err.status,
      );
    }
    console.error('[server]', err);
    return c.json({ error: err.message || 'Internal error' }, 500);
  });

  // This server launches coding agents that can edit files, so only the local UI may talk to it:
  // block DNS-rebinding (Host) and cross-site requests (Origin / non-JSON simple POSTs).
  const allowedExtraHosts = new Set(
    [...extraHosts, ...(settings.tailscaleHost ? [settings.tailscaleHost] : [])].map((h) => h.trim().toLowerCase()).filter(Boolean),
  );
  const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
  const hostAllowed = (h: string) => LOCAL_HOST.test(h) || allowedExtraHosts.has(h.replace(/:\d+$/, '').toLowerCase());

  // Immediately tear down previews and open SSE streams whenever a browser session is revoked.
  auth?.onRevoke((id) => void previews.revokeBrowser(id));

  /** Whether this request arrived over HTTPS (remote Tailscale/proxy HTTPS uses `__Host-` + `Secure` cookies). */
  function isHttpsRequest(c: Context): boolean {
    if (c.req.url.startsWith('https://')) return true;
    const origin = c.req.header('origin');
    if (origin?.startsWith('https://')) return true;
    const xfProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    const host = (c.req.header('host') ?? '').replace(/:\d+$/, '').toLowerCase();
    return xfProto === 'https' && allowedExtraHosts.has(host);
  }

  /**
   * Reads the session cookie:
   * - On HTTPS requests, strictly requires the host-locked `__Host-` cookie (blocks sibling-domain
   *   `relay_session` cookie tossing).
   * - On plain-HTTP requests (including behind reverse proxies that strip `X-Forwarded-Proto` on `GET`
   *   after setting `__Host-relay_session` on `POST /api/auth/login`), checks `__Host-relay_session`
   *   first (browsers only store/send `__Host-` over HTTPS per RFC 6265bis) before falling back to
   *   `relay_session`.
   */
  function sessionCookieOf(c: Context): string | undefined {
    if (isHttpsRequest(c)) return getCookie(c, HOST_SESSION_COOKIE);
    return getCookie(c, HOST_SESSION_COOKIE) ?? getCookie(c, SESSION_COOKIE);
  }

  /** Subscribes `onRevoked` to fire if the current request's session is revoked while an SSE stream is open. */
  function watchSessionRevoke(c: Context, onRevoked: () => void): () => void {
    const sid = sessions.get(c.req.raw);
    if (!auth || !sid) return () => {};
    return auth.onRevoke((revokedId) => {
      if (revokedId === sid) onRevoked();
    });
  }

  // Preview hostnames serve only the selected app, even when its paths start with /api.
  app.use('*', async (c, next) => {
    if (isShuttingDown?.()) return c.json({ error: 'Server is shutting down' }, 503);
    const host = (c.req.header('host') ?? '').toLowerCase();
    if (isPreviewHost(host, effectivePreviewDomain())) {
      const probe = previewTls?.matchProbe(c.req.path, host, c.req.method);
      if (probe) {
        c.header('cache-control', 'no-store');
        return c.json(probe);
      }
      const peer = (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket.remoteAddress;
      const local =
        (peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1') &&
        !['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'].some((header) => c.req.header(header) !== undefined);
      return previews.fetch(c.req.raw, host, local);
    }
    await next();
  });

  app.use('/api/*', async (c, next) => {
    const host = c.req.header('host') ?? '';
    if (!hostAllowed(host)) return c.json({ error: 'Forbidden host' }, 403);
    const origin = c.req.header('origin');
    if (origin) {
      let originHost = '';
      try {
        originHost = new URL(origin).host;
      } catch {
        /* invalid origin */
      }
      if (!hostAllowed(originHost)) return c.json({ error: 'Forbidden origin' }, 403);
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const mediaType = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      if (mediaType !== 'application/json') {
        return c.json({ error: 'Content-Type must be application/json' }, 415);
      }
    }
    // User-facing server text follows the UI language — also in runs this request starts.
    return withLang(parseLang(c.req.header('x-relay-lang'), c.req.header('accept-language')), async () => {
      // A schedule's webhook or an inbound channel takes its own token instead (checked by its route), for programs, not browsers.
      if (
        auth &&
        !OPEN.has(`${c.req.method} ${c.req.path}`) &&
        !(c.req.method === 'POST' && (HOOK_PATH.test(c.req.path) || CHANNEL_INGEST_PATH.test(c.req.path)))
      ) {
        const session = auth.check(sessionCookieOf(c), requestKey(c));
        if (!session) return c.json({ error: desktopApp ? t().signedOutDesktop : t().signedOut, code: SIGNED_OUT }, 401);
        sessions.set(c.req.raw, session);
      }
      await next();
    });
  });

  // A write to a conversation takes the user's act as it reaches the server, before its body is read: a Stop they
  // press while the rest of it is on its way (a large upload, say) outdates it (`Orchestrator.actsFrom()`).
  // (`/:id/*` matches `/api/conversations/:id` itself too.)
  app.use('/api/conversations/:id/*', (c, next) =>
    ['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) ? next() : orchestrator.actsFrom(c.req.param('id'), next),
  );

  /**
   * What a request takes without a signed-in browser: asking whether it is one, signing in, restoring
   * an HTTPS Home Screen web app session from its inherited `__Host-` cookie (strictly same-origin HTTPS),
   * and the page an OAuth provider sent the browser back to posting what it got (its state is the proof:
   * the redirect brings no key, and in the desktop app it comes to the system browser, never signed in).
   */
  const OPEN = new Set(['GET /api/auth', 'POST /api/auth/login', 'POST /api/auth/restore', 'POST /api/oauth/callback']);
  /** The OAuth callbacks that named no sign-in lately: after too many, those that name none are refused a while. */
  const callbackMisses: number[] = [];
  /** A schedule's webhook (`POST /api/hooks/:id`): its route checks the token it was given. */
  const HOOK_PATH = /^\/api\/hooks\/[^/]+$/;
  /** An inbound channel's webhook (`POST /api/channels/:id/ingest`): its route checks its SHA-256 Bearer token. */
  const CHANNEL_INGEST_PATH = /^\/api\/channels\/[^/]+\/ingest$/;
  /** When each webhook was last called, by conversation: at most one call per `TRACKING_LIMITS.hookIntervalMs`. */
  const hookCalls = new Map<string, number>();
  /** The session each request came from. */
  const sessions = new WeakMap<Request, string>();

  /**
   * The key a request shows. The browser loads files by itself (images, videos, downloads, a folder's
   * ZIP), without the header: those GETs take the cookie alone (null), and read only files in the
   * conversation's folders, which an agent there can read anyway. The live updates (EventSource, which
   * sends no headers either) carry the key in the query.
   */
  function requestKey(c: Context): string | null | undefined {
    if (['GET', 'HEAD'].includes(c.req.method) && BROWSER_LOADS.test(c.req.path)) return null;
    if (c.req.method === 'GET' && (c.req.path === '/api/events' || /^\/api\/conversations\/[^/]+\/events$/.test(c.req.path))) {
      return c.req.query('key');
    }
    return c.req.header(AUTH_KEY_HEADER);
  }
  // (A project's files, on its board, load the same way: `/api/groups/:id/files/…`.)
  const BROWSER_LOADS =
    /^\/api\/(conversations\/[^/]+\/(attachments\/[^/]+|messages\/[^/]+\/(media|download)|side-follow-ups\/[^/]+\/messages\/[^/]+\/media|files\/(raw|download|zip))|groups\/[^/]+\/(files\/(raw|download|zip)|task\/asks\/[^/]+\/attachments\/[^/]+)|workspace\/ask\/attachments\/[^/]+)$/;

  // --- Signing in ---------------------------------------------------------------------

  const deviceLabel = (c: Context) => browserLabel(c.req.header('user-agent'), c.req.header('X-Relay-iPad') === '1');
  app.get('/api/auth', (c) => {
    const keyHeader = c.req.header(AUTH_KEY_HEADER);
    const session = auth?.check(sessionCookieOf(c), keyHeader);
    if (session && c.req.header('X-Relay-iPad') === '1') {
      const label = deviceLabel(c);
      if (mobileBrowserLabel(label)) auth?.noteIpad(session, label);
    }
    // On HTTPS remote hosts (e.g. Tailscale Serve), an iOS/macOS Home Screen web app inherits Safari's
    // `__Host-` cookie without `localStorage` (`X-Relay-Key`). Advertise restore only when the inherited
    // `__Host-` cookie itself is valid and unexpired on a non-loopback HTTPS allowed host.
    let restore = false;
    if (auth && !session && !keyHeader) {
      const host = c.req.header('host') ?? '';
      const hostname = host.replace(/:\d+$/, '').toLowerCase();
      const isHttps = isHttpsRequest(c);
      if (
        isHttps &&
        !LOCAL_HOST.test(host) &&
        allowedExtraHosts.has(hostname) &&
        secFetchSiteAllowsRestore(c.req.header('sec-fetch-site')) &&
        Boolean(auth.check(getCookie(c, HOST_SESSION_COOKIE), null))
      ) {
        restore = true;
      }
    }
    return c.json({
      signedIn: !auth || Boolean(session),
      ...(desktopApp ? { desktop: true } : {}),
      ...(restore ? { restore: true } : {}),
    });
  });

  app.post('/api/auth/login', async (c) => {
    if (!auth) throw new HttpError(404, 'Signing in is off');
    const { code } = await body<{ code?: unknown }>(c);
    // Counted after the body is read, right before the code is tried (both synchronous): requests
    // that hold their bodies back cannot all get past the limit together.
    if (auth.tooManyFailures()) throw new HttpError(429, t().signInTooMany);
    // A browser signed in already (a sign-in link opened in it again): its new session replaces that one.
    const previous = auth.check(sessionCookieOf(c), null);
    const signedIn = typeof code === 'string' ? auth.redeem(code, deviceLabel(c)) : undefined;
    if (!signedIn) throw new HttpError(400, t().signInWrongCode);
    if (previous) auth.revoke(previous);
    // HttpOnly: no page script reads it. Strict: no other site's request carries it.
    // On HTTPS, lock to this exact host with `__Host-` + `Secure` + `Path=/` (blocks sibling cookie tossing).
    if (isHttpsRequest(c)) {
      setCookie(c, HOST_SESSION_COOKIE, signedIn.cookie, {
        path: '/',
        httpOnly: true,
        secure: true,
        sameSite: 'Strict',
        maxAge: SESSION_MAX_AGE_S,
      });
    } else {
      setCookie(c, SESSION_COOKIE, signedIn.cookie, { path: '/api', httpOnly: true, sameSite: 'Strict', maxAge: SESSION_MAX_AGE_S });
    }
    return c.json({ key: signedIn.key });
  });

  /**
   * Restores a missing `X-Relay-Key` from an inherited HTTPS `__Host-` session cookie (e.g. an iOS 17.2+
   * or macOS Safari Home Screen / Dock web app that inherited Safari's cookies without `localStorage`).
   * Strictly refuses plain HTTP, loopback hosts, cross-port/cross-origin callers, and revoked cookies;
   * mints an independent session and rotates the web app's `__Host-` cookie.
   */
  app.post('/api/auth/restore', async (c) => {
    if (!auth) throw new HttpError(404, 'Signing in is off');
    const host = c.req.header('host') ?? '';
    const hostname = host.replace(/:\d+$/, '').toLowerCase();
    const isHttps = isHttpsRequest(c);
    const isLoopbackHost = LOCAL_HOST.test(host);
    const hostInAllowlist = allowedExtraHosts.has(hostname);
    const originExactMatch = exactHttpsOriginMatchesHost(c.req.header('origin'), host);
    const secFetchSiteOk = secFetchSiteAllowsRestore(c.req.header('sec-fetch-site'));
    const sourceId = isHttps ? auth.check(getCookie(c, HOST_SESSION_COOKIE), null) : undefined;
    const withinRateLimit = sourceId ? !auth.tooManyRestores(sourceId) : true;
    if (sourceId && !withinRateLimit && isHttps && !isLoopbackHost && hostInAllowlist && originExactMatch && secFetchSiteOk) {
      throw new HttpError(429, t().signInTooMany);
    }
    if (
      !httpsSessionRestoreAllowed({
        isHttps,
        isLoopbackHost,
        hostAllowed: hostInAllowlist,
        originExactMatch,
        secFetchSiteOk,
        hasValidHostCookie: Boolean(sourceId),
        withinRateLimit,
      })
    ) {
      return c.json({ error: desktopApp ? t().signedOutDesktop : t().signedOut, code: SIGNED_OUT }, 401);
    }
    const signedIn = auth.restoreSession(sourceId!, deviceLabel(c));
    if (!signedIn) {
      return c.json({ error: desktopApp ? t().signedOutDesktop : t().signedOut, code: SIGNED_OUT }, 401);
    }
    setCookie(c, HOST_SESSION_COOKIE, signedIn.cookie, {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
      maxAge: SESSION_MAX_AGE_S,
    });
    return c.json({ key: signedIn.key });
  });

  /** A code for another device (a phone), from a browser that is signed in. */
  app.post('/api/auth/codes', async (c) => {
    if (!auth) throw new HttpError(404, 'Signing in is off');
    const url = await Promise.resolve()
      .then(() => phoneAddress?.())
      .catch(() => undefined);
    const origin = allowedPhoneOrigin(url, [...allowedExtraHosts]);
    return c.json({ ...auth.createCode(CODE_TTL_MS.device), ...(origin ? { phoneUrl: origin } : {}) });
  });

  /** Builds a `TailscaleSetupStatus` snapshot by merging live probe state with this server's host allowlist. */
  function buildTailscaleStatus(raw: TailscaleDesktopStatus | undefined): TailscaleSetupStatus {
    const base: TailscaleDesktopStatus = raw ?? { installed: false, running: false, persistent: false };
    const dnsName = normalizeTsNetHost(base.dnsName);
    const hostAllowedForDns = Boolean(dnsName && allowedExtraHosts.has(dnsName));
    const ready = isTailscaleSetupReady({
      installed: base.installed,
      running: base.running,
      persistent: base.persistent,
      hostAllowed: hostAllowedForDns,
    });
    return {
      ...base,
      ...(dnsName ? { dnsName } : {}),
      hostAllowed: hostAllowedForDns,
      ready,
      desktopApp,
    };
  }

  app.get('/api/tailscale/status', async (c) => {
    const raw = await Promise.resolve()
      .then(() => tailscaleStatus?.())
      .catch(() => undefined);
    return c.json(buildTailscaleStatus(raw));
  });

  app.post('/api/tailscale/setup', async (c) => {
    const outcome: TailscaleSetupOutcome = await Promise.resolve()
      .then(() => tailscaleSetup?.() ?? ({ kind: 'missing' } as const))
      .catch((err: unknown) => ({ kind: 'failed' as const, output: err instanceof Error ? err.message : String(err) }));
    if (outcome.kind === 'ready') {
      const dnsName = normalizeTsNetHost(outcome.dnsName);
      if (dnsName) {
        allowedExtraHosts.add(dnsName);
        settings.setTailscaleHost(dnsName);
        onTailscaleHostAdded?.(dnsName);
      }
      const status = buildTailscaleStatus({
        installed: true,
        running: true,
        dnsName: outcome.dnsName,
        servedUrl: outcome.url,
        persistent: true,
        ...(outcome.openAtLogin !== undefined ? { openAtLogin: outcome.openAtLogin } : {}),
      });
      return c.json({ outcome, status });
    }
    const raw = await Promise.resolve()
      .then(() => tailscaleStatus?.())
      .catch(() => undefined);
    return c.json({ outcome, status: buildTailscaleStatus(raw) });
  });

  app.get('/api/auth/sessions', (c) => {
    const browsers = auth?.sessions(sessions.get(c.req.raw)) ?? [];
    for (const browser of browsers) {
      if (mobileBrowserLabel(browser.label)) browser.phone = alerts?.inFront(browser.id) ? 'online' : 'paired';
    }
    return c.json(browsers);
  });

  /** Signs a browser out (this one too: its cookie goes as well). */
  app.delete('/api/auth/sessions/:id', (c) => {
    if (!auth) throw new HttpError(404, 'Signing in is off');
    const id = c.req.param('id');
    if (!auth.revoke(id)) throw new HttpError(404, t().signInNoSession);
    if (id === sessions.get(c.req.raw)) {
      deleteCookie(c, SESSION_COOKIE, { path: '/api' });
      if (isHttpsRequest(c) || getCookie(c, HOST_SESSION_COOKIE) !== undefined) {
        deleteCookie(c, HOST_SESSION_COOKIE, { path: '/', secure: true });
      }
    }
    return c.json({ ok: true });
  });

  /**
   * Edit mode in a working directory that holds Harness Relay itself, or what decides how the agents
   * run (the home folder, a CLI's own folder or program), is refused (`relayFolderRefusal`).
   */
  function refuseRelayFolder(s: { permission: string; cwd: string; extraCwds?: readonly string[] }): void {
    const why = relayFolderRefusal(s, agentFolderOptions(settings));
    if (why) throw new HttpError(400, why, RELAY_FOLDER);
  }

  /**
   * The same for settings as sent, before `validateSettings` may create their working directories
   * (`defaults`: the ones they get without a `cwd`).
   */
  function refuseRelayFolderFirst(raw: unknown, defaults: { cwd: string; extraCwds?: readonly string[] }): void {
    const s = (raw ?? {}) as { permission?: unknown; cwd?: unknown; extraCwds?: unknown };
    const given = typeof s.cwd === 'string' && s.cwd.trim() !== '';
    const extra = given ? (Array.isArray(s.extraCwds) ? s.extraCwds : []) : (defaults.extraCwds ?? []);
    refuseRelayFolder({
      permission: String(s.permission ?? ''),
      cwd: expandPath(given ? (s.cwd as string) : defaults.cwd),
      extraCwds: extra.filter((d): d is string => typeof d === 'string' && d.trim() !== '').map(expandPath),
    });
  }

  /** The default working directories, as a new conversation gets them. */
  const defaultCwds = () => ({ cwd: settings.defaultCwd, extraCwds: settings.defaultExtraCwds });
  /** The default working directories after the first that exist (`~` expanded), as runs give them to the CLIs. */
  const defaultExtraDirs = () =>
    settings.defaultExtraCwds.map(expandPath).filter((dir) => {
      try {
        return statSync(dir).isDirectory();
      } catch {
        return false;
      }
    });

  /** The request's JSON body, which must be an object. */
  async function body<T>(c: Context): Promise<T> {
    let value: unknown;
    try {
      value = await c.req.json();
    } catch {
      throw new HttpError(400, 'Invalid JSON body');
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Invalid JSON body');
    return value as T;
  }

  function getConv(id: string): Conversation {
    const conv = store.get(id);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    return conv;
  }

  function provider(c: Context): BuiltinProvider {
    const p = c.req.param('provider') as string;
    if (!isBuiltinProvider(p)) throw new HttpError(404, t().unknownProvider(p));
    return p;
  }

  /** Ensures every custom ACP provider referenced by a team or lead exists in `settings.customAcp`. */
  function assertKnownProviders(list: readonly Provider[]): void {
    for (const p of list) {
      if (isCustomAcpProvider(p) && !settings.customAcp.has(customAcpSlug(p))) {
        throw new HttpError(400, t().customAcp.notFound(customAcpSlug(p)));
      }
    }
  }

  /**
   * Refuses assigning a paused member to a new team (or newly adding / switching a member onto a
   * paused provider when editing an existing team). Existing members already on that provider may
   * stay in place while unrelated team settings are edited, though they remain paused from speaking.
   */
  function assertNoPausedAssignment(
    next: readonly Pick<AgentConfig, 'id' | 'provider'>[],
    existing?: readonly Pick<AgentConfig, 'id' | 'provider'>[],
  ): void {
    const paused = firstDisallowedPausedProvider(next, (p) => settings.isProviderPaused(p), existing);
    if (paused) {
      throw new HttpError(409, t().memberPausedAssign(providerLabel(paused, settings.customAcp.list())));
    }
  }

  /**
   * The account a request is for: the `:account` path parameter, else the `account` query parameter;
   * empty or `default` = the CLI's default account (returned as empty), anything else one it has.
   */
  function account(c: Context, p: Provider): string {
    const raw = c.req.param('account') ?? c.req.query('account') ?? '';
    const id = raw === DEFAULT_ACCOUNT ? '' : raw;
    if (!settings.hasAccount(p, id)) throw new HttpError(404, t().unknownAccount(providerLabel(p), raw));
    return id;
  }

  // --- Settings & providers ----------------------------------------------------

  /** The settings, with how the last update of AgentsView (at the current address) went. */
  const settingsView = () => {
    const v = settings.view();
    const error = agentsView?.error;
    // As a new conversation's settings are checked (`~` expanded): where edit mode would be refused, New chat
    // and New automation start read-only rather than with Approve for me.
    const refused = relayFolderRefusal(
      { permission: 'edit', cwd: expandPath(v.defaultCwd), extraCwds: v.defaultExtraCwds.map(expandPath) },
      agentFolderOptions(settings),
    );
    return { ...v, ...(refused ? { defaultEditRefused: true as const } : {}), ...(error ? { agentsViewError: error } : {}) };
  };

  app.get('/api/settings', (c) => c.json(settingsView()));

  app.patch('/api/settings/checks-default', async (c) => {
    const patch = await body<Record<string, unknown>>(c);
    // Merge with the current default so simultaneous saves of hooks and other checks both survive.
    const { fromDefault: _copied, ...list } = validateChecks({ ...settings.checksDefault, ...patch });
    settings.setChecksDefault(hasRules(list) ? list : undefined);
    return c.json(list);
  });

  app.put('/api/settings', async (c) => {
    const b = await body<{
      defaultCwd?: unknown;
      defaultExtraCwds?: unknown;
      createCwd?: unknown;
      lead?: unknown;
      leadByKind?: unknown;
      agentHome?: unknown;
      agentsViewUrl?: unknown;
      agentsViewLink?: unknown;
      chatTitles?: unknown;
      focusReading?: unknown;
      techDepth?: unknown;
      coachingMode?: unknown;
      quietRuns?: unknown;
      memberAvatars?: unknown;
      checksDefault?: unknown;
    }>(c);
    if (b.chatTitles !== undefined && typeof b.chatTitles !== 'boolean') throw new HttpError(400, t().invalidField('chatTitles'));
    if (b.focusReading !== undefined && typeof b.focusReading !== 'boolean') throw new HttpError(400, t().invalidField('focusReading'));
    if (b.techDepth !== undefined && (typeof b.techDepth !== 'string' || !(TECH_DEPTHS as readonly string[]).includes(b.techDepth))) {
      throw new HttpError(400, t().invalidField('techDepth'));
    }
    if (b.coachingMode !== undefined && typeof b.coachingMode !== 'boolean') throw new HttpError(400, t().invalidField('coachingMode'));
    if (b.quietRuns !== undefined && typeof b.quietRuns !== 'boolean') throw new HttpError(400, t().invalidField('quietRuns'));
    if (b.memberAvatars !== undefined && typeof b.memberAvatars !== 'boolean') throw new HttpError(400, t().invalidField('memberAvatars'));
    // Validate everything before saving anything; the folders last, since creating them is a side effect.
    const lead = b.lead !== undefined ? validateLead(b.lead) : undefined;
    if (lead) {
      assertKnownProviders([lead.provider]);
      if (lead.provider !== settings.lead.provider && settings.isProviderPaused(lead.provider)) {
        throw new HttpError(409, t().memberPausedAssign(providerLabel(lead.provider, settings.customAcp.list())));
      }
    }
    const leadByKind = b.leadByKind !== undefined ? validateLeadByKind(b.leadByKind) : undefined;
    if (leadByKind) {
      const providersToCheck = Object.values(leadByKind)
        .filter((v): v is NonNullable<typeof v> => Boolean(v))
        .map((v) => v.provider);
      if (providersToCheck.length) assertKnownProviders(providersToCheck);
      for (const v of Object.values(leadByKind)) {
        if (v && settings.isProviderPaused(v.provider)) {
          throw new HttpError(409, t().memberPausedAssign(providerLabel(v.provider, settings.customAcp.list())));
        }
      }
    }
    // The team checks new chats start with: `null`, or a list without rules, for none.
    let checksDefault: CheckList | null | undefined;
    if (b.checksDefault === null) checksDefault = null;
    else if (b.checksDefault !== undefined) {
      const { fromDefault: _copied, ...list } = validateChecks(b.checksDefault);
      checksDefault = hasRules(list) ? list : null;
    }
    const viewUrl = b.agentsViewUrl !== undefined ? validAgentsViewUrl(b.agentsViewUrl) : undefined;
    const viewLink = b.agentsViewLink !== undefined ? validAgentsViewLink(b.agentsViewLink) : undefined;
    // The default working directories: `defaultCwd`, then the others (none when not given with it).
    const cwds =
      b.defaultCwd !== undefined ? validDirectories(b.defaultCwd, b.defaultExtraCwds, b.createCwd === true, 'defaultCwd') : undefined;
    // Not inside Harness Relay's folder or a default working directory (the new ones, when they change too).
    const home = b.agentHome !== undefined ? validAgentHome(b.agentHome, [process.cwd(), ...cwdsOf(cwds ?? defaultCwds())]) : undefined;
    // A turn that starts in the new home would find its CLI signed out, and its session elsewhere.
    if (home !== undefined && home !== settings.agentHome && orchestrator.anyRunning()) throw new HttpError(409, t().agentHomeBusy);
    // Created only now that nothing refuses the request.
    if (home) ensureFolder(home);
    if (cwds !== undefined) settings.setDefaultCwd(cwds.cwd, cwds.extraCwds);
    if (lead !== undefined) {
      // Its own agent config left out of the request: the one saved stays, while the lead stays on that CLI.
      const saved = settings.lead;
      const leftOut = (b.lead as { native?: unknown }).native === undefined;
      settings.setLead(leftOut && saved.provider === lead.provider && saved.native ? { ...lead, native: saved.native } : lead);
    }
    if (leadByKind !== undefined) settings.setLeadByKind(leadByKind);
    if (viewUrl !== undefined) settings.setAgentsViewUrl(viewUrl);
    if (viewLink !== undefined) settings.setAgentsViewLink(viewLink);
    if (checksDefault !== undefined) settings.setChecksDefault(checksDefault ?? undefined);
    if (typeof b.chatTitles === 'boolean') settings.setChatTitles(b.chatTitles);
    if (typeof b.focusReading === 'boolean') settings.setFocusReading(b.focusReading);
    if (typeof b.techDepth === 'string' && (TECH_DEPTHS as readonly string[]).includes(b.techDepth)) {
      settings.setTechDepth(b.techDepth as TechDepth);
    }
    if (typeof b.coachingMode === 'boolean') settings.setCoachingMode(b.coachingMode);
    if (typeof b.quietRuns === 'boolean') settings.setQuietRuns(b.quietRuns);
    if (typeof b.memberAvatars === 'boolean') settings.setMemberAvatars(b.memberAvatars);
    if (home !== undefined && home !== settings.agentHome) {
      settings.setAgentHome(home);
      for (const said of agentHomeWarnings(settings)) console.warn(said);
      // Another home (for every account): another sign-in, other models and other parts of its own.
      // A sign-in still running would finish in the old home.
      providers.invalidate();
      providers.cancelLogins();
    }
    return c.json(settingsView());
  });

  // --- Model backends: what the open agents run their models on (keys masked) ---------

  app.get('/api/backends', (c) => c.json(settings.backends.view()));

  // --- Labs: experimental ways agents use Harness Relay's own tools (runCode.ts) --------------------

  /** Settings → Advanced → Labs as the page shows it: the mode on now, where it comes from, and whether it can run here. */
  const labsView = async (): Promise<LabsView> => {
    const unavailable = await labsUnavailable();
    const { decision: _raw, ...base } = settings.labs();
    const decision = settings.decisionModelView();
    const proactiveStatus = proactive?.status();
    return {
      ...base,
      ...(decision ? { decision } : {}),
      ...(proactiveStatus ? { proactiveStatus } : {}),
      ...(unavailable ? { unavailable } : {}),
    };
  };
  app.get('/api/labs', async (c) => c.json(await labsView()));
  app.put('/api/labs', async (c) => {
    // Only a model connection set up now (an API backend with its key, or an endpoint), or an account of
    // one of the CLIs it can be asked through.
    const configured = settings.backends.configured();
    const raw = await body<Record<string, unknown>>(c);
    if (raw && typeof raw === 'object' && raw.mode === undefined && (raw.decision !== undefined || raw.proactive !== undefined)) {
      if (raw.decision !== undefined) {
        const decision = validDecisionModel(raw.decision);
        if (decision) {
          settings.setDecision(decision);
          if (!managedDecisionPreset(decision)) decisionManager.stop();
        }
      }
      if (raw.proactive !== undefined) {
        const nextProactive = validProactive(raw.proactive, configured, (p, account) => settings.hasAccount(p, account));
        if (nextProactive) {
          if (nextProactive.mode !== 'off' && proactive) await proactive.assertPrivacyAllowed(nextProactive);
          settings.setProactive(nextProactive);
          proactive?.noteLang(currentLang());
          proactive?.syncDesktopConfig();
        }
      }
      return c.json(await labsView());
    }
    const labs = validLabs(raw, configured, (p, account) => settings.hasAccount(p, account));
    if (labs.proactive && labs.proactive.mode !== 'off' && proactive) {
      await proactive.assertPrivacyAllowed(labs.proactive);
    }
    settings.setLabs(labs);
    if (labs.decision && !managedDecisionPreset(labs.decision)) decisionManager.stop();
    if (labs.proactive) {
      proactive?.noteLang(currentLang());
      proactive?.syncDesktopConfig();
    }
    return c.json(await labsView());
  });

  // --- Labs → Proactive assistant (`src/server/proactive.ts`) ------------------------------------
  app.get('/api/proactive/status', (c) => {
    if (!proactive) {
      return c.json({
        state: 'unavailable',
        pauseReason: 'no_desktop',
        captureHost: 'none',
        framesSkippedDiff: 0,
        framesObserved: 0,
        vlmCallsToday: 0,
        isLocalModel: true,
        calibrationBuckets: 0,
        unavailable: t().labsProactiveNoDesktop,
      });
    }
    proactive.noteLang(currentLang());
    return c.json(proactive.status());
  });
  app.post('/api/proactive/pause', (c) => {
    if (!proactive) throw new HttpError(400, t().labsProactiveNoDesktop);
    return c.json(proactive.setPaused(true));
  });
  app.post('/api/proactive/resume', (c) => {
    if (!proactive) throw new HttpError(400, t().labsProactiveNoDesktop);
    return c.json(proactive.setPaused(false));
  });
  app.post('/api/proactive/capture', (c) => {
    if (!proactive) throw new HttpError(400, t().labsProactiveCannotCapture);
    const st = proactive.status();
    if (st.state === 'off' || st.state === 'unavailable') throw new HttpError(409, st.unavailable ?? t().labsProactiveCannotCapture);
    proactive.noteLang(currentLang());
    proactive.requestCaptureNow();
    return c.json({ ok: true, status: st });
  });
  app.get('/api/proactive/items', (c) => c.json(proactive ? proactive.listItems() : []));
  app.post('/api/proactive/items/:id/delegate', async (c) => {
    if (!proactive) throw new HttpError(404, t().labsProactiveItemMissing);
    proactive.noteLang(currentLang());
    return c.json(await proactive.delegateItem(c.req.param('id')));
  });
  app.post('/api/proactive/items/:id/feedback', async (c) => {
    if (!proactive) throw new HttpError(404, t().labsProactiveItemMissing);
    const raw = await body<{ event?: unknown; dwellMs?: unknown; reason?: unknown }>(c);
    const allowed: readonly ProactiveFeedbackType[] = [
      'copy',
      'delegate',
      'dismiss',
      'quick_dismiss',
      'thumbs_down',
      'hovered_only',
      'explored_continued',
      'explored_abandoned',
    ];
    if (typeof raw?.event !== 'string' || !allowed.includes(raw.event as ProactiveFeedbackType)) {
      throw new HttpError(400, t().invalidField('event'));
    }
    const dwellMs =
      typeof raw.dwellMs === 'number' && Number.isFinite(raw.dwellMs) && raw.dwellMs >= 0 ? Math.round(raw.dwellMs) : undefined;
    const reason = typeof raw.reason === 'string' ? raw.reason : undefined;
    const item = proactive.recordItemFeedback(c.req.param('id'), raw.event as ProactiveFeedbackType, { dwellMs, reason });
    return c.json({ item });
  });
  app.post('/api/proactive/read', (c) => {
    proactive?.markRead();
    return c.json({ ok: true });
  });
  app.delete('/api/proactive/calibration', (c) => {
    proactive?.resetCalibration();
    return c.json({ ok: true, status: proactive?.status() });
  });
  const decisionSetupView = async () => ({
    ...decisionManager.status(),
    ...(await decisionManager.inspect()),
    hardware: await detectDecisionHardware(),
  });
  app.get('/api/labs/decision/setup', async (c) => c.json(await decisionSetupView()));
  app.post('/api/labs/decision/setup', async (c) => {
    const raw = await body<{ presetId?: unknown }>(c);
    const id = typeof raw?.presetId === 'string' ? raw.presetId : '';
    if (!DECISION_MODEL_PRESETS.some((p) => p.id === id)) {
      throw new HttpError(400, t().invalidField('presetId'));
    }
    decisionManager.startSetup(id as DecisionPresetId, settings);
    return c.json(await decisionSetupView());
  });
  app.delete('/api/labs/decision/setup', async (c) => {
    decisionManager.stop();
    return c.json(await decisionSetupView());
  });
  app.delete('/api/labs/decision/model', async (c) => {
    const raw = await body<{ name?: unknown }>(c);
    const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
    if (!name) throw new HttpError(400, t().invalidField('name'));
    try {
      await decisionManager.deleteModel(name, settings);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    return c.json({ status: await decisionSetupView(), labs: await labsView() });
  });
  app.delete('/api/labs/decision/runtime', async (c) => {
    await decisionManager.uninstall(settings);
    return c.json({ status: await decisionSetupView(), labs: await labsView() });
  });
  app.post('/api/labs/decision/test', async (c) => {
    const raw = await body<{ decision?: unknown }>(c);
    const validated = raw?.decision !== undefined ? validDecisionModel(raw.decision) : settings.decisionModel();
    if (!validated || validated.backend !== 'systemone') {
      throw new HttpError(400, t().labsDecisionNoUrl);
    }
    const prev = settings.decisionModel();
    const withKey =
      validated.apiKey === undefined && prev?.url && prev.apiKey
        ? (() => {
            try {
              return new URL(prev.url).origin === new URL(validated.url ?? '').origin ? { ...validated, apiKey: prev.apiKey } : validated;
            } catch {
              return validated;
            }
          })()
        : validated;
    return c.json(await testDecisionEndpoint(withKey));
  });

  // --- Background jobs: Settings → Tools → Tool library → Background jobs (jobs.ts) --------------------

  /** The switch, where it comes from, and why jobs cannot run on this computer (native Windows), if they cannot. */
  const jobsView = (): JobsSettingsView => ({
    ...settings.jobs(),
    ...(orchestrator.jobs.available() ? {} : { unavailable: t().jobs.windows }),
  });
  app.get('/api/jobs/settings', (c) => c.json(jobsView()));
  app.put('/api/jobs/settings', async (c) => {
    const b = await body<{ on?: unknown }>(c);
    if (typeof b.on !== 'boolean') throw new HttpError(400, t().invalidField('on'));
    settings.setJobs(b.on);
    return c.json(jobsView());
  });

  // --- Interactive replies (Generative UI): Settings → Tools → Tool library ---------------------------
  const generativeUiView = (): GenerativeUiSettingsView => settings.generativeUi();
  app.get('/api/generative-ui/settings', (c) => c.json(generativeUiView()));
  app.put('/api/generative-ui/settings', async (c) => {
    const b = await body<{ on?: unknown }>(c);
    if (typeof b.on !== 'boolean') throw new HttpError(400, t().invalidField('on'));
    settings.setGenerativeUi(b.on);
    return c.json(generativeUiView());
  });

  // --- Token cost optimization: Settings → Tools → Tool library ---------------------------------------
  const costOptView = (): CostOptimizationSettingsView => settings.costOptimization();
  app.get('/api/cost-optimization/settings', (c) => c.json(costOptView()));
  app.put('/api/cost-optimization/settings', async (c) => {
    const b = await body<{
      costProxy?: unknown;
      workspaceIndex?: unknown;
      workspaceIndexMinFiles?: unknown;
      workspaceIndexMaxFileKb?: unknown;
      workspaceIndexMaxFiles?: unknown;
    }>(c);
    const update: CostOptimizationUpdate = {};
    if (b.costProxy !== undefined) {
      if (b.costProxy !== 'off' && b.costProxy !== 'light' && b.costProxy !== 'medium' && b.costProxy !== 'heavy') {
        throw new HttpError(400, t().invalidField('costProxy'));
      }
      update.costProxy = b.costProxy as CostProxyLevel;
    }
    if (b.workspaceIndex !== undefined) {
      if (typeof b.workspaceIndex !== 'boolean') throw new HttpError(400, t().invalidField('workspaceIndex'));
      update.workspaceIndex = b.workspaceIndex;
    }
    const wholeIn = (val: unknown, field: string, min: number, max: number): number => {
      if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < min || val > max) {
        throw new HttpError(400, t().invalidField(field));
      }
      return val;
    };
    if (b.workspaceIndexMinFiles !== undefined) {
      update.workspaceIndexMinFiles = wholeIn(b.workspaceIndexMinFiles, 'workspaceIndexMinFiles', 0, 100_000);
    }
    if (b.workspaceIndexMaxFileKb !== undefined) {
      update.workspaceIndexMaxFileKb = wholeIn(b.workspaceIndexMaxFileKb, 'workspaceIndexMaxFileKb', 64, 20_480);
    }
    if (b.workspaceIndexMaxFiles !== undefined) {
      update.workspaceIndexMaxFiles = wholeIn(b.workspaceIndexMaxFiles, 'workspaceIndexMaxFiles', 100, 200_000);
    }
    if (!Object.keys(update).length) throw new HttpError(400, t().invalidField('costProxy'));
    settings.setCostOptimization(update);
    return c.json(costOptView());
  });

  app.post('/api/backends/endpoint-models', async (c) => {
    const { baseUrl, endpointId, apiKey } = validateEndpointCatalog(await body<unknown>(c));
    const key = apiKey === undefined ? settings.backends.endpointCatalogKey(endpointId, baseUrl) : apiKey;
    return c.json({ models: await listEndpointModels(baseUrl, key) });
  });

  // Each change to the backends refreshes the model menus and the agents' status, also one that failed
  // part way (an endpoint saved while the credential store refused its key).
  const changingBackends = <T>(change: () => T): T => {
    try {
      return change();
    } finally {
      providers.backendsChanged();
    }
  };

  // An API backend's key (openai, anthropic, xai): `{ apiKey }`, null or "" removes it.
  app.put('/api/backends/:id', async (c) => {
    const id = validApiBackend(c.req.param('id'));
    const key = validateBackendKey(await body<unknown>(c));
    changingBackends(() => settings.backends.setApiKey(id, key));
    return c.json(settings.backends.view());
  });

  // A saved key stays with its base URL. Changing the base URL clears it unless a replacement is sent.
  app.put('/api/backends/endpoints/:id', async (c) => {
    const id = validEndpointId(c.req.param('id'));
    const endpoint = validateEndpoint(await body<unknown>(c));
    // The context windows the server reports, read from the same answers as the check (none asked for a new name only).
    let reported: Awaited<ReturnType<typeof verifyEndpointModels>> | undefined;
    if (endpoint.verifyModels && !settings.backends.isEndpointRename(id, endpoint)) {
      const revision = settings.backends.endpointRevision(id);
      const key = endpoint.apiKey === undefined ? settings.backends.endpointCatalogKey(id, endpoint.baseUrl) : endpoint.apiKey;
      reported = await verifyEndpointModels(endpoint.baseUrl, key, endpoint.models, endpoint.allowMissingMetadata);
      if (settings.backends.endpointRevision(id) !== revision) throw new HttpError(409, t().endpointVerifyChanged);
    }
    changingBackends(() => settings.backends.putEndpoint(id, endpoint, reported));
    return c.json(settings.backends.view());
  });

  app.delete('/api/backends/endpoints/:id', (c) => {
    const id = validEndpointId(c.req.param('id'));
    changingBackends(() => settings.backends.deleteEndpoint(id));
    return c.json(settings.backends.view());
  });

  // A deleted endpoint's id, forgotten: its models go to their CLI as they are again.
  app.delete('/api/backends/deleted-endpoints/:id', (c) => {
    settings.backends.forgetDeletedEndpoint(validEndpointId(c.req.param('id')));
    return c.json(settings.backends.view());
  });

  // --- Local Ollama: one-click install/uninstall and quick-connect models ---------------------

  app.get('/api/backends/ollama', async (c) => c.json(await ollama.status(settings)));

  app.post('/api/backends/ollama/install', async (c) => c.json(await ollama.startInstall(settings, true)));

  app.delete('/api/backends/ollama/install', async (c) => {
    const status = await ollama.uninstall(settings, () => providers.backendsChanged());
    return c.json({ ollama: status, backends: settings.backends.view() });
  });

  app.post('/api/backends/ollama/models', async (c) => {
    const raw = await body<{ model?: unknown }>(c);
    const model = typeof raw?.model === 'string' ? raw.model : '';
    const status = await ollama.prepareModel(model, settings, () => providers.backendsChanged());
    return c.json(status);
  });

  app.delete('/api/backends/ollama/models', async (c) => {
    const raw = await body<{ model?: unknown }>(c);
    const model = typeof raw?.model === 'string' ? raw.model : '';
    const status = await ollama.disconnectModel(model, settings, () => providers.backendsChanged());
    return c.json({ ollama: status, backends: settings.backends.view() });
  });

  app.post('/api/backends/ollama/cancel', async (c) => c.json(await ollama.cancel(settings)));

  // --- Custom ACP harnesses: user-connected ACP-compatible CLIs with automated compatibility checks ---

  app.get('/api/custom-acp', (c) => c.json({ harnesses: settings.customAcp.list() }));

  app.post('/api/custom-acp/probe', async (c) => {
    const input = validateCustomAcpProbe(await body<unknown>(c));
    const report = await probeCustomAcp({ bin: input.bin, args: input.args, authMode: input.authMode });
    const probeId = settings.customAcp.recordProbe(input.bin, input.args, input.authMode, report);
    return c.json({ probeId, report });
  });

  app.post('/api/custom-acp', async (c) => {
    const input = validateCustomAcpCreate(await body<unknown>(c));
    if (settings.customAcp.count() >= CUSTOM_ACP_LIMITS.maxHarnesses) {
      throw new HttpError(409, t().customAcp.tooMany(CUSTOM_ACP_LIMITS.maxHarnesses));
    }
    const id = settings.customAcp.allocateId(input.id, input.name);
    if (!id) throw new HttpError(400, t().customAcp.invalidId);
    if (settings.customAcp.has(id)) throw new HttpError(409, t().customAcp.duplicateId(id));

    // Server-side enforcement: reuse only a fresh server-verified probe matching the exact (bin, args, authMode),
    // otherwise run the automated compatibility probe right here. Client-supplied verdicts are never trusted.
    let probeId = input.probeId;
    let report: CustomAcpProbeReport | undefined = settings.customAcp.takeVerifiedProbe(
      input.probeId,
      input.bin,
      input.args,
      input.authMode,
    );
    if (!report) {
      report = await probeCustomAcp({ bin: input.bin, args: input.args, authMode: input.authMode });
      probeId = settings.customAcp.recordProbe(input.bin, input.args, input.authMode, report);
    }

    const admission = canAdmitCustomAcp(report.verdict, Boolean(input.acknowledgeWarnings), true);
    if (admission === 'blocked_incompatible') {
      return c.json({ error: t().customAcp.blockedSave, probeId, report }, 422);
    }
    if (admission === 'blocked_unacknowledged_warnings') {
      return c.json({ error: t().customAcp.warningsNeedAck, probeId, report }, 409);
    }

    const now = Date.now();
    const harness = settings.customAcp.save({
      id,
      name: input.name,
      bin: input.bin,
      args: input.args,
      authMode: input.authMode,
      ...(input.defaultModel ? { defaultModel: input.defaultModel } : {}),
      ...(input.defaultEffort ? { defaultEffort: input.defaultEffort } : {}),
      probe: report,
      warningsAcknowledged: report.verdict === 'warnings' && Boolean(input.acknowledgeWarnings),
      createdAt: now,
      updatedAt: now,
    });
    providers.invalidate();
    return c.json({ harness, harnesses: settings.customAcp.list() }, 201);
  });

  app.put('/api/custom-acp/:id', async (c) => {
    const id = c.req.param('id').trim().toLowerCase();
    const existing = settings.customAcp.get(id);
    if (!existing) throw new HttpError(404, t().customAcp.notFound(id));
    const patch = validateCustomAcpUpdate(await body<unknown>(c));
    const nextName = patch.name ?? existing.name;
    const nextBin = patch.bin ?? existing.bin;
    const nextArgs = patch.args ?? existing.args;
    const nextAuth = patch.authMode ?? existing.authMode;
    const commandChanged =
      customAcpFingerprint(nextBin, nextArgs, nextAuth) !== customAcpFingerprint(existing.bin, existing.args, existing.authMode);

    let report = existing.probe;
    let probeId = patch.probeId;
    let warningsAck = existing.warningsAcknowledged;

    if (commandChanged || patch.probeId) {
      if (commandChanged && orchestrator.anyRunning()) throw new HttpError(409, t().customAcp.busy);
      const cached = settings.customAcp.takeVerifiedProbe(patch.probeId, nextBin, nextArgs, nextAuth);
      if (cached) {
        report = cached;
      } else {
        report = await probeCustomAcp({ bin: nextBin, args: nextArgs, authMode: nextAuth });
        probeId = settings.customAcp.recordProbe(nextBin, nextArgs, nextAuth, report);
      }
      const admission = canAdmitCustomAcp(report.verdict, Boolean(patch.acknowledgeWarnings), true);
      if (admission === 'blocked_incompatible') {
        return c.json({ error: t().customAcp.blockedSave, probeId, report }, 422);
      }
      if (admission === 'blocked_unacknowledged_warnings') {
        return c.json({ error: t().customAcp.warningsNeedAck, probeId, report }, 409);
      }
      warningsAck = report.verdict === 'warnings' && Boolean(patch.acknowledgeWarnings);
    }

    const nextPaused = patch.paused !== undefined ? patch.paused : Boolean(existing.paused);
    const harness = settings.customAcp.save({
      id,
      name: nextName,
      bin: nextBin,
      args: nextArgs,
      authMode: nextAuth,
      ...(patch.defaultModel !== undefined
        ? patch.defaultModel
          ? { defaultModel: patch.defaultModel }
          : {}
        : existing.defaultModel
          ? { defaultModel: existing.defaultModel }
          : {}),
      ...(patch.defaultEffort !== undefined
        ? patch.defaultEffort
          ? { defaultEffort: patch.defaultEffort }
          : {}
        : existing.defaultEffort
          ? { defaultEffort: existing.defaultEffort }
          : {}),
      probe: report,
      warningsAcknowledged: warningsAck,
      ...(nextPaused ? { paused: true } : {}),
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
    });
    if (patch.paused === true && !existing.paused) orchestrator.pauseProvider(existing.provider);
    providers.invalidate();
    return c.json({ harness, harnesses: settings.customAcp.list() });
  });

  app.delete('/api/custom-acp/:id', async (c) => {
    const id = c.req.param('id').trim().toLowerCase();
    const existing = settings.customAcp.get(id);
    if (!existing) throw new HttpError(404, t().customAcp.notFound(id));
    if (orchestrator.anyRunning()) throw new HttpError(409, t().customAcp.busy);
    settings.customAcp.remove(id);
    settings.resetLeadIfProvider(existing.provider);
    settings.tools.pruneProvider(existing.provider);
    for (const dir of settings.openAgentHomes(existing.provider)) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
    providers.invalidate();
    return c.json({ harnesses: settings.customAcp.list() });
  });

  // --- Tool library: MCP servers, skills and memory for the agents --------------

  // Mail accounts and calendars for Harness Relay's mail and calendar tools: their passwords go to the
  // credential store and come back masked only.
  app.get('/api/connectors', (c) => c.json(settings.connectors.view()));
  app.put('/api/connectors/mail/:id', async (c) =>
    c.json(settings.connectors.saveMail(validConnectorId(c.req.param('id')), validateMailAccount(await body<unknown>(c)))),
  );
  app.post('/api/connectors/calendar', async (c) =>
    c.json(settings.connectors.addDiscoveredCalendar(validateCalendarAccount(await body<unknown>(c)))),
  );
  app.put('/api/connectors/calendar/:id', async (c) =>
    c.json(settings.connectors.saveCalendar(validConnectorId(c.req.param('id')), validateCalendarAccount(await body<unknown>(c)))),
  );
  app.delete('/api/connectors/:kind/:id', (c) => {
    const kind = c.req.param('kind');
    if (kind !== 'mail' && kind !== 'calendar') throw new HttpError(404, t().connectorNotFound(c.req.param('id')));
    return c.json(settings.connectors.delete(kind, c.req.param('id')));
  });
  // The calendars an account has, from its server's address: their names and own addresses, to pick one.
  app.post('/api/connectors/calendar/discover', async (c) => {
    const b = await body<Record<string, unknown>>(c);
    const v = validateCalendarAccount({ ...b, name: 'x' });
    if (v.kind === 'ics') throw new HttpError(400, t().connectorBadUrl);
    // The password typed in the form, or the one kept for the account being edited, when the address
    // is its provider's (the kept one never goes to another server, and an ICS feed URL is never reused here).
    const kept = typeof b.id === 'string' ? settings.connectors.calendar(b.id) : undefined;
    const keptFits = Boolean(
      kept &&
      kept.account.id === b.id &&
      caldavDiscoverMayReuseSecret(kept.account.kind === 'ics', keptPasswordFits(kept.account.url, v.url)),
    );
    const password = v.password ?? (keptFits ? kept?.password : undefined);
    if (!password) throw new HttpError(400, kept && !keptFits ? t().connectorPasswordAgain : t().connectorPasswordRequired);
    try {
      return c.json({ ok: true, calendars: await discoverCalendars(v.url, { username: v.username, password }) });
    } catch (err) {
      // The server's own words (often English) after the request's language's.
      return c.json({ ok: false, error: t().connectorDiscoverFailed((err as Error).message) });
    }
  });

  // Try an account as saved: sign in to its mail server (IMAP, then SMTP's sign-in; with its password or its sign-in's token), or read its calendar.
  app.post('/api/connectors/:kind/:id/test', async (c) => {
    const kind = c.req.param('kind');
    const id = c.req.param('id');
    /** Reached through an account that signs in (its token), not a password. */
    let signedIn = false;
    try {
      if (kind === 'mail') {
        const m = settings.connectors.mail(id);
        if (!m || m.account.id !== id) throw new HttpError(404, t().connectorNotFound(id));
        signedIn = Boolean(m.account.oauth);
        await testMail(m.account, m.password, oauth);
      } else if (kind === 'calendar') {
        const cal = settings.connectors.calendar(id);
        if (!cal || cal.account.id !== id) throw new HttpError(404, t().connectorNotFound(id));
        signedIn = Boolean(cal.account.oauth);
        const now = Date.now();
        await calendarBackend(cal.account, cal.password, oauth).events(now, now + 86_400_000);
      } else throw new HttpError(404, t().connectorNotFound(id));
    } catch (err) {
      if (err instanceof HttpError) throw err;
      return c.json({ ok: false, error: t().connectorTestFailed((err as Error).message) });
    }
    return c.json({ ok: true, message: signedIn ? t().connectorTestOkSignedIn : t().connectorTestOk });
  });

  // --- Accounts that sign in with OAuth (Microsoft, Google), for the calendar and mail tools --------
  // The server runs each sign-in; the page starts it and shows how it went. Tokens never leave the
  // server: the page sees an account's address and state only.

  app.get('/api/oauth', (c) => c.json(oauth.view()));
  app.put('/api/oauth/clients/:provider', async (c) =>
    c.json(oauth.saveClient(validOAuthProvider(c.req.param('provider')), validateOAuthClient(await body<unknown>(c)))),
  );
  app.patch('/api/oauth/clients/:provider', async (c) => {
    const provider = validOAuthProvider(c.req.param('provider'));
    const input = await body<{ disabled?: unknown }>(c);
    if (typeof input?.disabled !== 'boolean') throw new HttpError(400, t().invalidField('disabled'));
    return c.json(oauth.setClientDisabled(provider, input.disabled));
  });
  // A sign-in for its uses (the calendar, mail), its provider's page to open, which sends the browser back
  // to this page's own web app when it is on this computer (`origin`), or a code to type on another device (`device`).
  // `account`: an account signing in again, or for another use: its uses are asked for too, and its address is the page's login hint.
  app.post('/api/oauth/signins', async (c) => {
    const b = await body<{ provider?: unknown; uses?: unknown; account?: unknown; origin?: unknown; device?: unknown }>(c);
    const provider = validOAuthProvider(String(b.provider ?? ''));
    const uses = validOAuthUses(b.uses);
    if (b.account !== undefined && (typeof b.account !== 'string' || !b.account || b.account.length > 64))
      throw new HttpError(400, t().invalidField('account'));
    const session = sessions.get(c.req.raw);
    return c.json(
      await oauth.startSignIn({
        provider,
        uses,
        ...(typeof b.account === 'string' ? { account: b.account } : {}),
        ...(session ? { session } : {}),
        ...(typeof b.origin === 'string' ? { origin: b.origin } : {}),
        port: servingPort(),
        device: b.device === true,
      }),
    );
  });
  app.get('/api/oauth/signins/:id', (c) => c.json(oauth.signIn(c.req.param('id'), sessions.get(c.req.raw))));
  // The address the provider's page sent the browser to, pasted (a browser on another computer).
  app.post('/api/oauth/signins/:id/address', async (c) => {
    const b = await body<{ address?: unknown }>(c);
    if (typeof b.address !== 'string' || b.address.length > 8000) throw new HttpError(400, t().oauthBadAddress);
    return c.json(await oauth.signIns.pasted(c.req.param('id'), b.address, sessions.get(c.req.raw)));
  });
  app.delete('/api/oauth/signins/:id', (c) => {
    oauth.signIns.cancel(c.req.param('id'), sessions.get(c.req.raw));
    return c.json({ ok: true });
  });
  // The user confirmed a sign-in whose page or token endpoint is not on its authorization server's own
  // origin (an MCP server's, `confirm`), having been shown where: only now is its page given.
  app.post('/api/oauth/signins/:id/confirm', (c) => c.json(oauth.signIns.confirm(c.req.param('id'), sessions.get(c.req.raw))));
  // The page the provider sent the browser back to (`/oauth/callback`) posts the code and state it got:
  // the state is the proof (OPEN above). It answers how that sign-in went, and whose account it is.
  app.post('/api/oauth/callback', async (c) => {
    const now = Date.now();
    while (callbackMisses.length && callbackMisses[0]! < now - 10 * 60_000) callbackMisses.shift();
    const b = await body<{ state?: unknown; code?: unknown; error?: unknown; iss?: unknown }>(c);
    const field = (v: unknown) => (typeof v === 'string' && v.length <= 4096 ? v : undefined);
    const state = field(b.state);
    // Guessing states is what the limit stops: a state a sign-in here gave always goes through.
    if (callbackMisses.length >= 20 && !oauth.signIns.knows(state)) throw new HttpError(429, t().oauthCallbackTooOften);
    try {
      const code = field(b.code);
      const error = field(b.error);
      // The issuer the redirect named (RFC 9207), even empty: one there that is not the sign-in's is refused.
      const iss = typeof b.iss === 'string' ? (field(b.iss) ?? '') : undefined;
      const v = await oauth.signIns.callback({
        ...(state ? { state } : {}),
        ...(code ? { code } : {}),
        ...(error ? { error } : {}),
        ...(iss !== undefined ? { iss } : {}),
      });
      // A library server Common apps added (Notion, Heptabase, Slack): its row there, for the page's way back.
      const app = v.server ? settings.tools.mcpServerById(v.server.id)?.app : undefined;
      return c.json({
        status: v.status,
        provider: v.provider,
        ...(v.account ? { email: v.account.email } : {}),
        ...(v.server ? { server: v.server.name } : {}),
        ...(app ? { app } : {}),
        ...(v.error ? { error: v.error } : {}),
      });
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) callbackMisses.push(now);
      throw err;
    }
  });
  // An account's calendars, to add to the calendar tools.
  app.get('/api/oauth/accounts/:id/calendars', async (c) => {
    try {
      return c.json(await oauth.calendars(c.req.param('id')));
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, t().connectorDiscoverFailed((err as Error).message));
    }
  });
  app.post('/api/oauth/accounts/:id/calendars', async (c) =>
    c.json(oauth.addCalendar(c.req.param('id'), validateOAuthCalendar(await body<unknown>(c)))),
  );
  // Its mail account, for the mail tools: at its provider's own servers, signed in to with its token.
  app.post('/api/oauth/accounts/:id/mail', (c) => c.json(oauth.addMail(c.req.param('id'))));
  app.delete('/api/oauth/accounts/:id/drive', (c) => c.json(oauth.removeDrive(c.req.param('id'))));
  // Removes the account, its tokens (Google's revoked), its calendars and mail accounts; Microsoft's pages to take the app's access away come back.
  app.delete('/api/oauth/accounts/:id', async (c) => {
    const removed = await oauth.removeAccount(c.req.param('id'));
    return c.json({ ...oauth.view(), connectors: settings.connectors.view(), ...removed });
  });

  app.get('/api/tools', (c) => c.json(settings.tools.view()));

  app.put('/api/tools', async (c) => {
    const custom = settings.customAcp.list().map((h) => h.provider);
    const update = validateToolLibraryUpdate(await body<unknown>(c), custom);
    assertKnownProviders([
      ...(update.skills?.flatMap((s) => s.providers ?? []) ?? []),
      ...Object.values(update.relayTools ?? {}).flatMap((list) => list ?? []),
      ...Object.keys(update.memory ?? {}).filter((k): k is Provider => k !== 'all'),
    ]);
    return c.json(settings.tools.update(update));
  });

  const recommendationReadiness = async () => {
    const [gh, tm] = await Promise.all([
      githubStatus().catch(() => ({ status: 'missing' as const })),
      teams.status().catch(() => ({ status: 'signed-out' as const })),
    ]);
    return settings.relayConnectionReady({
      github: gh.status === 'connected',
      ...(tm.status === 'connected' ? { teams: true } : {}),
    });
  };

  const cliProbe = (slug: string, binary: string) => recommendedCli.probe(slug, binary);

  app.get('/api/tools/recommendations', async (c) =>
    c.json(settings.tools.recommendationsView(await recommendationReadiness(), undefined, cliProbe)),
  );

  app.get('/api/tools/recommendations/preview', (c) => {
    const itemId = c.req.query('itemId') ?? '';
    return c.json(settings.tools.previewRecommendedSkill(itemId));
  });

  app.get('/api/tools/skills/preview', (c) => {
    const skillPath = c.req.query('path') ?? '';
    return c.json(settings.tools.previewLibrarySkill(skillPath));
  });

  app.put(
    '/api/tools/skills/content',
    bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json({ error: t().filesEdit.tooLarge }, 413) }),
    async (c) => {
      const req = validateSkillContentUpdate(await body<unknown>(c));
      return c.json(settings.tools.updateLibrarySkillContent(req.path, req.content));
    },
  );

  app.post('/api/tools/skills/reset', async (c) => {
    const req = validateSkillReset(await body<unknown>(c));
    return c.json(settings.tools.resetLibrarySkillContent(req.path));
  });

  app.post('/api/tools/recommendations/apply', async (c) => {
    const custom = settings.customAcp.list().map((h) => h.provider);
    const req = validateRecommendationApply(await body<unknown>(c), custom);
    assertKnownProviders(req.providers ?? []);
    return c.json(settings.tools.applyRecommendations(req, await recommendationReadiness(), cliProbe));
  });

  app.post('/api/tools/recommendations/disable', async (c) => {
    const req = validateRecommendationDisable(await body<unknown>(c));
    const library = settings.tools.setRecommendationDisabled(req.itemId, req.disabled);
    return c.json({ library, recommendations: settings.tools.recommendationsView(await recommendationReadiness(), undefined, cliProbe) });
  });

  app.post('/api/tools/recommendations/remove', async (c) => {
    const itemIds = validateRecommendationRemove(await body<unknown>(c));
    const library = settings.tools.removeRecommendations(itemIds);
    return c.json({ library, recommendations: settings.tools.recommendationsView(await recommendationReadiness(), undefined, cliProbe) });
  });

  // One-click isolated install / remove for verified recommended official CLIs (never auto-installed).
  app.post('/api/tools/recommendations/cli/install', async (c) => {
    const raw = await body<{ itemId?: unknown }>(c);
    const itemId = typeof raw.itemId === 'string' ? raw.itemId.trim() : '';
    const spec = recommendedToolById(itemId);
    const disabled = settings.tools.disabledRecommendations().includes(itemId);
    const allowed = canInstallRecommendedCli(
      Boolean(spec),
      spec?.kind === 'cli',
      Boolean(spec && spec.kind === 'cli' && isManagedCliSlug(spec.slug)),
      true,
      disabled,
    );
    if (!allowed || !spec || spec.kind !== 'cli') {
      throw new HttpError(400, t().invalidField('itemId'));
    }
    try {
      const installed = await recommendedCli.install(spec.slug);
      return c.json({
        installed,
        recommendations: settings.tools.recommendationsView(await recommendationReadiness(), undefined, cliProbe),
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, (err as Error).message);
    }
  });

  app.post('/api/tools/recommendations/cli/remove', async (c) => {
    const raw = await body<{ itemId?: unknown }>(c);
    const itemId = typeof raw.itemId === 'string' ? raw.itemId.trim() : '';
    const spec = recommendedToolById(itemId);
    const probe = spec && spec.kind === 'cli' ? recommendedCli.probe(spec.slug, spec.binary) : undefined;
    const allowed = canRemoveRecommendedCli(Boolean(spec), spec?.kind === 'cli', Boolean(probe?.managed), true);
    if (!allowed || !spec || spec.kind !== 'cli') {
      throw new HttpError(400, t().invalidField('itemId'));
    }
    try {
      const removed = await recommendedCli.remove(spec.slug);
      return c.json({
        removed,
        recommendations: settings.tools.recommendationsView(await recommendationReadiness(), undefined, cliProbe),
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, (err as Error).message);
    }
  });

  // Scheme A: Explicitly materialize a bundled offline skill script and pin it as a sandboxed Fixed Command.
  app.post('/api/tools/recommendations/command', async (c) => {
    const raw = await body<{ itemId?: unknown; folder?: unknown }>(c);
    const itemId = typeof raw.itemId === 'string' ? raw.itemId.trim() : '';
    const folder = typeof raw.folder === 'string' ? raw.folder.trim() : '';
    const spec = recommendedToolById(itemId);
    if (!spec || spec.kind !== 'skill' || !spec.commandTemplate) {
      throw new HttpError(400, t().invalidField('itemId'));
    }
    if (!folder) throw new HttpError(400, t().invalidField('folder'));
    const expandedFolder = expandPath(folder);
    refuseRelayFolder({ permission: 'edit', cwd: expandedFolder });
    const tpl = spec.commandTemplate;
    if (tpl.hosts.length > 0 || tpl.secrets.length > 0) {
      throw new HttpError(400, t().invalidField('itemId'));
    }
    const scriptEntry = RECOMMENDED_SCRIPT_CONTENTS[tpl.fileName];
    if (!scriptEntry) throw new HttpError(404, t().skillMissing);
    let materialized: { folder: string; scriptPath: string; created: boolean };
    try {
      materialized = materializeRecommendedScript(tpl.fileName, expandedFolder);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    const proposal = {
      name: tpl.name,
      run: tpl.command,
      secrets: [] as string[],
      hosts: [] as string[],
    };
    const id = settings.handoffs.commandId(materialized.folder, proposal.name);
    const old = settings.handoffs.pin(id);
    const pin = await takePin(materialized.folder, id, commandFiles(proposal, materialized.folder));
    const command = settings.handoffs.saveCommand(materialized.folder, id, proposal, pin);
    await dropPin(id, old, pin);
    return c.json({ command, scriptPath: materialized.scriptPath, created: materialized.created });
  });

  // Long-term memory (src/server/memory.ts): every change answers with the whole view, as Settings shows it.
  const memory = orchestrator.memory;
  app.get('/api/memory', (c) => c.json(memory.view()));
  app.put('/api/memory/settings', async (c) => c.json(memory.updateSettings(validateMemorySettings(await body<unknown>(c)))));
  app.post('/api/memory/notes', async (c) => {
    memory.add(validateMemoryNoteCreate(await body<unknown>(c)));
    return c.json(memory.view());
  });
  app.patch('/api/memory/notes/:id', async (c) => {
    memory.edit(c.req.param('id'), validateMemoryNoteUpdate(await body<unknown>(c)));
    return c.json(memory.view());
  });
  app.delete('/api/memory/notes/:id', (c) => {
    memory.remove(c.req.param('id'));
    return c.json(memory.view());
  });
  app.post('/api/memory/tidy', async (c) => {
    const b = await body<{ dryRun?: unknown }>(c).catch(() => ({ dryRun: undefined }));
    if (b && b.dryRun === true) {
      const preview = memory.dryRunTidy();
      return c.json({ preview, view: memory.view() });
    }
    memory.tidyNow();
    return c.json(memory.view());
  });
  app.get('/api/memory/tidy-runs', (c) => {
    const raw = Number(c.req.query('limit') ?? 20);
    const limit = Number.isInteger(raw) && raw > 0 ? Math.min(200, raw) : 20;
    return c.json({ runs: memory.tidyRuns(limit) });
  });

  // Suggestions to explore (src/server/suggestions.ts): each change answers with the whole view, as the lead member's card in Settings shows it.
  const suggestions = orchestrator.suggestions;
  app.get('/api/suggestions', (c) => c.json(suggestions.view()));
  /** The ones the inbox shows: waiting, or explored without asking lately. */
  app.get('/api/suggestions/inbox', (c) => c.json({ ...suggestions.view(), suggestions: suggestions.inbox() }));
  app.put('/api/suggestions/settings', async (c) => c.json(suggestions.updateSettings(validateSuggestionSettings(await body<unknown>(c)))));
  app.post('/api/suggestions/look', (c) => {
    suggestions.lookNow();
    return c.json(suggestions.view());
  });
  /** Explore: its chat starts (read-only, the lead agent designing the team); answers with the chat's id. */
  app.post('/api/suggestions/:id/explore', async (c) => {
    const { conversationId } = await suggestions.explore(c.req.param('id'));
    return c.json({ conversationId, view: suggestions.view() });
  });
  app.post('/api/suggestions/:id/decline', async (c) => {
    const { reason } = validateSuggestionDecline(await body<unknown>(c));
    suggestions.decline(c.req.param('id'), reason);
    return c.json(suggestions.view());
  });
  app.delete('/api/suggestions/:id', (c) => {
    suggestions.forget(c.req.param('id'));
    return c.json(suggestions.view());
  });
  /** The inbox showed these (`{ ids }`), or all: the bell no longer counts them. */
  app.post('/api/suggestions/read', async (c) => {
    const read = suggestions.markRead(validateSuggestionRead(await body<unknown>(c)));
    return c.json({ read });
  });

  // Experience distillation (src/server/experience.ts): periodic skill dreaming and review lifecycle.
  const experience = orchestrator.experience;
  app.get('/api/experience', (c) => c.json(experience.view()));
  app.put('/api/experience/settings', async (c) => c.json(experience.updateSettings(validateExperienceSettings(await body<unknown>(c)))));
  app.post('/api/experience/dream', async (c) => {
    const b = await body<{ dryRun?: unknown }>(c).catch(() => ({}) as { dryRun?: unknown });
    if (b && b.dryRun === true) {
      const preview = await experience.dryRunDream();
      return c.json({ preview, view: experience.view() });
    }
    return c.json(experience.dreamNow());
  });
  app.post('/api/experience/skills/:id/approve', (c) => c.json(experience.approveSkill(c.req.param('id'))));
  app.post('/api/experience/skills/:id/decline', async (c) => {
    const { reason } = validateExperienceDecline(await body<unknown>(c).catch(() => ({})));
    return c.json(experience.declineSkill(c.req.param('id'), reason));
  });
  app.patch('/api/experience/skills/:id', async (c) =>
    c.json(experience.editSkill(c.req.param('id'), validateExperienceSkillPatch(await body<unknown>(c)))),
  );
  app.post('/api/experience/skills/:id/archive', (c) => c.json(experience.archiveSkill(c.req.param('id'))));
  app.post('/api/experience/skills/:id/restore', (c) => c.json(experience.restoreSkill(c.req.param('id'))));
  app.post('/api/experience/skills/:id/rollback', async (c) => {
    const { version } = validateExperienceRollback(await body<unknown>(c));
    return c.json(experience.rollbackSkill(c.req.param('id'), version));
  });
  app.post('/api/experience/skills/:id/feedback', (c) => c.json(experience.recordFalseTrigger(c.req.param('id'))));
  app.delete('/api/experience/skills/:id', (c) => c.json(experience.removeSkill(c.req.param('id'))));
  app.post('/api/experience/patterns/:id/promote', (c) => c.json(experience.promotePattern(c.req.param('id'))));
  app.post('/api/experience/patterns/:id/dismiss', (c) => c.json(experience.dismissPattern(c.req.param('id'))));

  // Read the selected provider account's status. Hosted service credentials are managed by the provider.
  app.post('/api/apps/:app/hosted/:provider', async (c) => {
    const app = c.req.param('app');
    const p = c.req.param('provider');
    if (!Object.hasOwn(HOSTED_APPS, app)) throw new HttpError(404, t().invalidField('app'));
    if (p !== 'claude' && p !== 'codex') throw new HttpError(404, t().unknownProvider(p));
    const id = account(c, p);
    const { verify } = await body<{ verify?: unknown }>(c);
    if (verify !== undefined && typeof verify !== 'boolean') throw new HttpError(400, t().invalidField('verify'));
    return c.json({ status: await hostedApps.check(app as keyof typeof HOSTED_APPS, p, id, verify === true) });
  });
  app.get('/api/apps/availability', async (c) => {
    const permission = c.req.query('permission') ?? 'read-only';
    const app = c.req.query('app');
    if (!PERMISSION_ORDER.includes(permission as Permission)) throw new HttpError(400, t().invalidField('permission'));
    if (app !== undefined && app !== 'local' && !DRAFT_APPS.includes(app as DraftApp)) throw new HttpError(400, t().invalidField('app'));
    c.header('Cache-Control', 'no-store');
    return c.json(await availableDraftApps(permission as Permission, app as DraftApp | 'local' | undefined));
  });

  app.post('/api/apps/availability/slack/verify', async (c) => {
    const { permission } = await body<{ permission?: Permission }>(c);
    if (!permission || !PERMISSION_ORDER.includes(permission)) throw new HttpError(400, t().invalidField('permission'));
    return c.json(await availableDraftApps(permission, 'slack', true));
  });

  app.get('/api/apps/slack/posting', (c) => c.json(settings.slackPosting.view()));
  app.put('/api/apps/slack/posting', async (c) => c.json(await settings.slackPosting.connect((await body<{ token?: unknown }>(c))?.token)));
  app.delete('/api/apps/slack/posting', (c) => c.json(settings.slackPosting.disconnect()));

  app.get('/api/apps/teams', async (c) => c.json(await teams.status()));
  app.post('/api/apps/teams/install', async (c) => c.json(await teams.install()));
  app.post('/api/apps/teams/signin', async (c) => c.json(await teams.connect()));
  app.post('/api/apps/teams/posting', async (c) => c.json(await teams.connectPosting()));
  app.delete('/api/apps/teams/posting', async (c) => {
    teams.disconnectPosting();
    return c.json(await teams.status());
  });
  app.delete('/api/apps/teams/signin', async (c) => {
    teams.disconnect();
    return c.json(await teams.status());
  });

  app.get('/api/apps/outlook', async (c) => c.json(await outlookPs.status()));
  app.post('/api/apps/outlook/install', async (c) => c.json(await outlookPs.install()));
  app.post('/api/apps/outlook/signin', async (c) => c.json(await outlookPs.connect()));
  app.post('/api/apps/outlook/sending', async (c) => c.json(await outlookPs.connectSending()));
  app.delete('/api/apps/outlook/sending', async (c) => {
    outlookPs.disconnectSending();
    return c.json(await outlookPs.status());
  });
  app.delete('/api/apps/outlook/signin', async (c) => {
    outlookPs.disconnect();
    return c.json(await outlookPs.status());
  });

  app.get('/api/apps/gws', async (c) => c.json(await gwsCheck()));

  app.post('/api/apps/:app/signin', async (c) => {
    const app = c.req.param('app');
    if (!Object.hasOwn(APP_SERVERS, app)) throw new HttpError(404, t().invalidField('app'));
    const b = await body<{ origin?: unknown }>(c);
    const name = settings.tools.ensureApp(app as keyof typeof APP_SERVERS);
    return c.json(
      await mcpOAuth.startSignIn({
        name,
        session: sessions.get(c.req.raw),
        port: servingPort(),
        origin: typeof b.origin === 'string' ? b.origin : undefined,
      }),
    );
  });

  app.put('/api/apps/obsidian', async (c) => {
    const { path } = await body<{ path?: unknown }>(c);
    if (typeof path !== 'string') throw new HttpError(400, t().appsVault);
    const vault = path ? checkedVault(path, agentFolderOptions(settings)) : '';
    return c.json(settings.tools.setObsidianVault(vault));
  });

  app.post('/api/apps/obsidian', async (c) => {
    const { paths: requested } = await body<{ paths?: unknown }>(c);
    if (!Array.isArray(requested) || !requested.length) throw new HttpError(400, t().appsVault);
    const options = agentFolderOptions(settings);
    const paths = [...new Set(requested)].map((path) => {
      if (typeof path !== 'string' || !path) throw new HttpError(400, t().appsVault);
      return checkedVault(path, options);
    });
    return c.json(settings.tools.addObsidianVaults(paths));
  });
  app.delete('/api/apps/obsidian/:id', (c) => c.json(settings.tools.removeObsidianVault(c.req.param('id'))));

  // Adds a server, or (with `previousName`) replaces or renames one.
  app.put('/api/tools/mcp/:name', async (c) => {
    const custom = settings.customAcp.list().map((h) => h.provider);
    const { name, update } = validateMcpServer(c.req.param('name'), await body<unknown>(c), custom);
    assertKnownProviders(update.providers ?? []);
    return c.json(settings.tools.saveServer(name, update));
  });

  app.delete('/api/tools/mcp/:name', (c) => c.json(settings.tools.deleteServer(c.req.param('name'))));

  // An HTTP server's own sign-in (MCP's authorization): discovery, a client registered at its
  // authorization server, then that server's page to open, followed, finished from a pasted address and
  // cancelled as an account's sign-in is (`/api/oauth/signins/:id`, `/api/oauth/callback`). Its tokens
  // never come here: the library says whether it is signed in.
  app.post('/api/tools/mcp/:name/signin', async (c) => {
    const b = await body<{ origin?: unknown }>(c);
    const session = sessions.get(c.req.raw);
    return c.json(
      await mcpOAuth.startSignIn({
        name: c.req.param('name'),
        ...(session ? { session } : {}),
        ...(typeof b.origin === 'string' ? { origin: b.origin } : {}),
        port: servingPort(),
      }),
    );
  });
  // Signs it out: its tokens are deleted, and revoked at its authorization server when it has a revocation endpoint.
  app.delete('/api/tools/mcp/:name/signin', async (c) => {
    await mcpOAuth.signOut(c.req.param('name'));
    return c.json(settings.tools.view());
  });

  // The skills under a folder, to pick from before adding them (nothing is saved).
  app.get('/api/tools/skills/scan', (c) => {
    const path = validSkillPath(c.req.query('path'));
    return c.json({ path, skills: settings.tools.scanSkills(path) });
  });

  app.put('/api/settings/providers/:provider', async (c) => {
    const p = provider(c);
    const b = validateProviderUpdate(await body<unknown>(c));
    // An open agent gets no key of the server's environment to pass on (only its run's backend's).
    if (b.passEnv !== undefined && isOpenProvider(p)) throw new HttpError(400, t().passEnvOpenAgent(PROVIDER_LABEL[p]));
    const apiKeyChanged = b.apiKey !== undefined;
    if (b.apiKey !== undefined && b.apiKey !== null && p === 'codex') {
      // Codex keeps its own credentials.
      await providers.codexApiKeyLogin(b.apiKey);
      delete b.apiKey;
    }
    const wasPaused = settings.isProviderPaused(p);
    settings.update(p, b);
    if (b.paused === true && !wasPaused) orchestrator.pauseProvider(p);
    if (apiKeyChanged) providers.clearAuthExpired(p, '');
    providers.invalidate(p);
    return c.json(settingsView());
  });

  // A CLI's accounts besides its default one: each has a folder of its own for the CLI (its sign-in,
  // settings and sessions) and may have an API key of its own. Agents and the lead agent name theirs.
  app.post('/api/settings/providers/:provider/accounts', async (c) => {
    const p = provider(c);
    // An open agent has no sign-in, so no other account: it runs on the model backends.
    if (isOpenProvider(p)) throw new HttpError(400, t().openNoLogin(PROVIDER_LABEL[p]));
    const b = await body<{ label?: unknown }>(c);
    const label = validAccountLabel(b.label ?? '');
    const maxAccounts = getLimits().maxAccounts;
    if (settings.accountIds(p).length + 1 >= maxAccounts) throw new HttpError(409, t().tooManyAccounts(PROVIDER_LABEL[p], maxAccounts));
    const id = settings.addAccount(p, label);
    if (p === 'grok') {
      // The folders the default account trusts (which Settings shows) are trusted for this one too.
      try {
        copyGrokTrust(settings.env('grok'), settings.env('grok', id));
      } catch (err) {
        console.warn(`[settings] could not copy Grok's folder trust to account ${id}: ${(err as Error).message}`);
      }
    }
    providers.invalidate(p);
    return c.json({ id, settings: settingsView() });
  });

  // Renames an account (`default`: the default one), sets or removes its key, or changes how Harness
  // Relay runs it: its default model and effort, and what its runs leave out of what the CLI loads by
  // itself in its home. A Codex key signs the account in with it, in its own folder; Codex keeps it.
  app.put('/api/settings/providers/:provider/accounts/:account', async (c) => {
    const p = provider(c);
    const id = account(c, p);
    const b = validateAccountUpdate(await body<unknown>(c), p);
    const signIn = b.apiKey !== undefined;
    if (b.apiKey !== undefined && b.apiKey !== null && p === 'codex') {
      await providers.codexApiKeyLogin(b.apiKey, id);
      delete b.apiKey;
    }
    settings.updateAccount(p, id, b);
    if (signIn) providers.clearAuthExpired(p, id);
    // Its name and sign-in are in the status; its defaults are layered over the models at each request.
    if (signIn || b.label !== undefined) providers.invalidate(p);
    return c.json(settingsView());
  });

  // Removes an account besides the default one: signs it out (as far as the CLI can; a key it kept in
  // the system's credential store goes with it), forgets its key, and deletes its folder, with its
  // sign-in and the CLI's sessions. Agents that named it use the default account from then on.
  app.delete('/api/settings/providers/:provider/accounts/:account', async (c) => {
    const p = provider(c);
    const id = account(c, p);
    if (!id) throw new HttpError(400, t().defaultAccountStays);
    // A turn of this account would go on in a folder being deleted.
    if (orchestrator.anyRunning()) throw new HttpError(409, t().accountBusy);
    providers.forgetLogin(p, id);
    // Forgotten at once, with nothing awaited since the check: a turn that starts while the CLI signs
    // out runs as the default account, never in the folder about to go. The sign-out uses the
    // account's environment taken before (its id now names the default account).
    const env = settings.env(p, id);
    const home = settings.removeAccount(p, id);
    await providers.logoutIn(p, env, 15_000, keyOnlyAccount(p, id)).catch(() => {});
    if (home)
      await rm(home, { recursive: true, force: true }).catch((err: Error) =>
        console.warn(`[settings] could not delete ${home}: ${err.message}`),
      );
    providers.invalidate(p);
    return c.json(settingsView());
  });

  app.get('/api/providers', async (c) => c.json(await providers.statusAll(c.req.query('refresh') === '1')));

  // How much of an account's plan is used (`?account=<id>`, the default one without), as its CLI
  // reports it: asked without a prompt, in the account's home, and kept for a while (`?refresh=1`
  // asks again). Settings shows it in each account's block.
  app.get('/api/providers/:provider/usage', async (c) => {
    const p = provider(c);
    return c.json(await providers.usage(p, account(c, p), c.req.query('refresh') === '1'));
  });

  // Effective runtime limits the UI keeps to or shows (Settings → Advanced → Runtime limits overrides startup env, else defaults).
  app.get('/api/limits', (c) => c.json(getLimits()));

  // Settings → Advanced → Runtime limits: effective values, saved overrides, startup env values and source per key.
  app.get('/api/settings/limits', (c) => c.json(settings.limitsView(baseLimits, envLimitSet)));
  app.put('/api/settings/limits', async (c) => {
    const b = await body<Record<string, unknown>>(c);
    const res = settings.setLimits(b, baseLimits, envLimitSet);
    if ('error' in res) throw new HttpError(400, res.error);
    if ('autonomousBudgetUsd' in b || 'autonomousBudgetTokens' in b) {
      orchestrator.clearAutonomousBudgetHandBacks();
    }
    if ('globalMaxConcurrentRuns' in b) {
      orchestrator.admission.updateLimit(res.effective.globalMaxConcurrentRuns);
    }
    return c.json(res);
  });

  // Settings → Advanced → Remote app previews: live dedicated HTTPS domain override (wins over RELAY_PREVIEW_DOMAIN)
  // plus one-click DuckDNS/Cloudflare automatic DNS + ACME TLS setup and 3-step automated verification.
  const previewParentHosts = (c: Context): string[] => {
    let originHost = '';
    const originHeader = c.req.header('origin');
    if (originHeader) {
      try {
        originHost = new URL(originHeader).host;
      } catch {
        /* ignore malformed Origin */
      }
    }
    return [c.req.header('host') ?? '', originHost].filter(Boolean);
  };
  app.get('/api/settings/preview-domain', async (c) =>
    c.json(previewTls ? await previewTls.fullView(basePreviewDomain) : settings.previewDomainView(basePreviewDomain)),
  );
  app.put('/api/settings/preview-domain', async (c) => {
    if (previewTls?.isBusy()) throw new HttpError(409, t().previewAutoBusy);
    const b = await body<{ domain?: unknown }>(c);
    const res = settings.setPreviewDomain(b.domain, {
      envDomain: basePreviewDomain,
      parentHosts: previewParentHosts(c),
    });
    if ('error' in res) throw new HttpError(400, res.error);
    await previewTls?.onManualDomainChange(res.effective);
    return c.json(previewTls ? await previewTls.fullView(basePreviewDomain) : res);
  });
  app.post('/api/settings/preview-domain/auto', async (c) => {
    if (!previewTls) throw new HttpError(503, 'Automatic preview TLS is unavailable in this server mode.');
    const b = await body<{ provider?: unknown; domain?: unknown; token?: unknown; port?: unknown }>(c);
    const view = await previewTls.setup(
      {
        provider: b.provider as 'duckdns' | 'cloudflare',
        domain: typeof b.domain === 'string' ? b.domain : '',
        ...(typeof b.token === 'string' ? { token: b.token } : {}),
        ...(typeof b.port === 'number' ? { port: b.port } : {}),
      },
      { envDomain: basePreviewDomain, parentHosts: previewParentHosts(c) },
    );
    return c.json(view);
  });
  app.post('/api/settings/preview-domain/auto/renew', async (c) => {
    if (!previewTls) throw new HttpError(503, 'Automatic preview TLS is unavailable in this server mode.');
    return c.json(await previewTls.renew(basePreviewDomain, previewParentHosts(c)));
  });
  app.delete('/api/settings/preview-domain/auto', async (c) => {
    if (!previewTls) throw new HttpError(503, 'Automatic preview TLS is unavailable in this server mode.');
    return c.json(await previewTls.disable(basePreviewDomain));
  });
  app.post('/api/settings/preview-domain/check', async (c) => {
    if (!previewTls) throw new HttpError(503, 'Automatic preview verification is unavailable in this server mode.');
    const domain = effectivePreviewDomain();
    return c.json(await previewTls.check(domain, effectivePreviewHttpsPort()));
  });

  // Which Harness Relay this is, and on what, for a problem report the user sends by email.
  app.get('/api/about', async (c) => c.json(await aboutInfo(desktopApp, version)));

  // The desktop app's updates: this version, a newer one, an update under way (only the version for
  // `npm start`). Settings' "Check again" has the app ask GitHub now; Update has it ask the user, in its
  // own dialog on the computer it runs on, then update as from its menu.
  app.get('/api/update', async (c) => c.json(await updates.status()));
  app.post('/api/update/check', async (c) => c.json(await updates.check()));
  app.post('/api/update/install', (c) => {
    const asked = updates.install();
    if (asked !== 'asked') throw new HttpError(409, asked === 'under-way' ? t().updateUnderWay : t().updateNone);
    return c.json({ ok: true });
  });
  app.post('/api/update/rollback', (c) => {
    const asked = updates.rollback();
    if (asked !== 'asked') throw new HttpError(409, asked === 'under-way' ? t().rollbackUnderWay : t().rollbackNone);
    return c.json({ ok: true });
  });

  // The language the chat in the desktop app's window shows, as it opens and when the user picks
  // another: the app's menus and dialogs follow it. Nothing to tell without the app. Only from this
  // computer (the window loads 127.0.0.1): a phone's browser through the tailnet never changes them.
  app.put('/api/desktop/lang', async (c) => {
    const { lang } = await body<{ lang?: unknown }>(c);
    if (!LOCAL_HOST.test(c.req.header('host') ?? '')) throw new HttpError(403, t().desktopLangNotHere);
    if (typeof lang !== 'string' || !(LANGS as string[]).includes(lang)) throw new HttpError(400, t().invalidField('lang'));
    desktopLang?.(lang as Lang);
    return c.json({ ok: true });
  });

  // A problem report's screenshots, which a mail link cannot carry: one secret gist of them, uploaded
  // with the user's GitHub CLI when they press Upload, its page the link the mail carries. Deleting it
  // again (Remove upload) takes only one uploaded here since the server started.
  app.post('/api/report/screenshots', async (c) => {
    const b = await body<{ files?: unknown }>(c);
    const files = parseScreenshots(b.files);
    const shots = await gistCall(() => screenshotGists.upload(files));
    screenshots.add(shots.id);
    return c.json(shots);
  });

  app.delete('/api/report/screenshots/:id', async (c) => {
    const id = c.req.param('id');
    if (!validGistId(id) || !screenshots.has(id)) throw new HttpError(404, t().reportShotsNotFound);
    await gistCall(() => screenshotGists.remove(id));
    screenshots.delete(id);
    return c.json({ ok: true });
  });

  app.get('/api/models', async (c) => c.json(await providers.modelsAll(c.req.query('refresh') === '1')));

  // What the CLI loads by itself (its own skills, MCP servers, memory) for the default working
  // directory, in the home of the default account or the one `?account=<id>` names, with what that
  // account's runs leave out — or, with `scope: 'lead'`, with the lead member's custom config
  // (saved, or the draft `nativeOff` / `nativeItems` given here). A POST, because it starts the CLI
  // (Claude Code runs the project's hooks): the JSON content-type check keeps other sites from
  // setting it off. Answers are kept for a minute.
  app.post('/api/providers/:provider/native', async (c) => {
    const p = provider(c);
    const id = account(c, p);
    const b = await body<{ refresh?: unknown; scope?: unknown; nativeOff?: unknown; nativeItems?: unknown }>(c);
    if (b.scope !== undefined && b.scope !== 'account' && b.scope !== 'lead') throw new HttpError(400, t().invalidField('scope'));
    const scope = b.scope === 'lead' ? 'lead' : 'account';
    let override: { scope: 'lead'; off?: ReturnType<typeof nativeOffFor>; items?: ReturnType<typeof nativeItemsFor> } | undefined;
    if (scope === 'lead') {
      const savedLead = settings.lead;
      const savedNative = savedLead.provider === p ? savedLead.native : undefined;
      const off =
        b.nativeOff !== undefined
          ? nativeOffFor(p, validateNativeOff(b.nativeOff))
          : savedNative
            ? savedNative.nativeOff
            : settings.nativeOff(p, id || undefined);
      const items =
        b.nativeItems !== undefined
          ? nativeItemsFor(p, validateNativeItems(b.nativeItems))
          : savedNative
            ? savedNative.nativeItems
            : settings.nativeItems(p, id || undefined);
      override = { scope: 'lead', off, items };
    }
    const cwd = validDirectory(settings.defaultCwd);
    return c.json(nativeForClient(await native.get(p, cwd, b.refresh === true, id || undefined, defaultExtraDirs(), override)));
  });

  // Whether Grok trusts a folder (the default working directory unless `cwd` names one), and with
  // `trust: true` — sent after the user confirmed — record that it does, as `grok --trust` would.
  // A POST with a JSON body, so no other site can send it.
  app.post('/api/providers/grok/folder-trust', async (c) => {
    const b = await body<{ cwd?: unknown; trust?: unknown; folder?: unknown }>(c);
    const cwd = validDirectory(typeof b.cwd === 'string' && b.cwd.trim() ? b.cwd : settings.defaultCwd);
    const trust = b.trust === true;
    // Trusting asks Grok again, so the folder recorded is the one Grok decides trust for right now.
    const before = await native.get('grok', cwd, trust);
    const folder = before.trustFolder ?? realDir(cwd);
    const above = before.trustFolderAbove === true;
    if (!trust || before.folderTrusted === true) return c.json({ cwd, folder, above, trusted: before.folderTrusted });
    // The user confirmed trust in the folder they were shown; if Grok now names another, ask again.
    if (typeof b.folder === 'string' && b.folder !== folder) throw new HttpError(409, t().grokTrustFolderChanged(folder));
    // Every Grok account keeps its own trust, in its own folder: the folder is trusted for all of them
    // (or none, when one of them cannot be written).
    const envs = ['', ...settings.accountIds('grok')].map((id) => settings.env('grok', id));
    const written = trustGrokFolderAll(folder, envs);
    const after = await native.get('grok', cwd, true);
    if (after.folderTrusted === false) {
      // Grok did not take it: leave no entry behind that does nothing.
      restoreGrokTrustAll(written);
      throw new HttpError(409, t().grokTrustNotTaken(folder));
    }
    return c.json({ cwd, folder, above, trusted: after.folderTrusted });
  });

  // One of the files the CLI reported (an instruction or memory file, a skill's SKILL.md) for the
  // default account or `?account=<id>`, to read it in the UI. Any other path is refused, so this
  // cannot read other files on the computer.
  app.post('/api/providers/:provider/native/file', async (c) => {
    const p = provider(c);
    const id = account(c, p);
    const b = await body<{ path?: unknown; scope?: unknown }>(c);
    if (b.scope !== undefined && b.scope !== 'account' && b.scope !== 'lead') throw new HttpError(400, t().invalidField('scope'));
    const scope = b.scope === 'lead' ? 'lead' : 'account';
    const path = typeof b.path === 'string' ? b.path : '';
    // Checked against the answer the UI showed, however old: opening a file must not start the CLI.
    const probe = await native.latest(p, validDirectory(settings.defaultCwd), id || undefined, defaultExtraDirs(), scope);
    if (!path || !listedFile(probe, path)) throw new HttpError(404, t().nativeFileNotListed);
    return c.json(readPreview(path, path, t().nativeFileNotListed));
  });

  app.get('/api/providers/:provider/login-methods', (c) => c.json(providers.loginMethods(provider(c))));

  // Signing in and out: of the default account, or of the one `?account=<id>` names.
  app.post('/api/providers/:provider/login', async (c) => {
    const p = provider(c);
    const id = account(c, p);
    const b = await body<{ method?: string }>(c);
    await providers.assertNewEnough(p, id);
    try {
      return c.json(providers.startLogin(p, b.method, id));
    } catch (err) {
      if (err instanceof KeyOnlyAccountError) throw new HttpError(400, err.message);
      throw err;
    }
  });

  app.get('/api/providers/:provider/login', (c) => {
    const p = provider(c);
    return c.json(providers.login(p, account(c, p)));
  });

  app.post('/api/providers/:provider/login/input', async (c) => {
    const p = provider(c);
    const id = account(c, p);
    const b = await body<{ text?: string }>(c);
    const view = providers.sendLoginInput(p, String(b.text ?? ''), id);
    if (!view) throw new HttpError(404, t().noLogin);
    return c.json(view);
  });

  app.delete('/api/providers/:provider/login', (c) => {
    const p = provider(c);
    providers.cancelLogin(p, account(c, p));
    return c.json({ ok: true });
  });

  app.post('/api/providers/:provider/logout', async (c) => {
    const p = provider(c);
    const output = await providers.logout(p, account(c, p));
    return c.json({ ok: true, output });
  });

  // Isolated, read-only dry-run model connection test for open-source coding agents
  // (`opencode`, `goose`, `cline`, `openhands`, `pi`). Runs in an ephemeral temp directory
  // inside Harness Relay's OS sandbox with no MCP servers, no native items, and no approvals.
  app.post('/api/providers/:provider/dry-run', async (c) => {
    const p = provider(c);
    const b = await body<{ model?: unknown; effort?: unknown }>(c);
    if (b.model !== undefined && (typeof b.model !== 'string' || b.model.length > 256)) {
      throw new HttpError(400, t().invalidField('model'));
    }
    if (b.effort !== undefined && (typeof b.effort !== 'string' || b.effort.length > 64)) {
      throw new HttpError(400, t().invalidField('effort'));
    }
    const result = await openDryRun.run(
      p,
      {
        ...(typeof b.model === 'string' && b.model.trim() ? { model: b.model.trim() } : {}),
        ...(typeof b.effort === 'string' && b.effort.trim() ? { effort: b.effort.trim() } : {}),
      },
      c.req.raw.signal,
    );
    return c.json(result);
  });

  app.delete('/api/providers/:provider/dry-run', (c) => {
    const p = provider(c);
    if (!isOpenProvider(p)) throw new HttpError(400, t().openDryRunNotOpen);
    return c.json({ ok: true, cancelled: openDryRun.cancel(p) });
  });

  // --- Installing the CLIs ------------------------------------------------------------

  // How each CLI can be installed here, and what Harness Relay installed of it (with its install under
  // way, or the last one); Settings polls it while one runs.
  app.get('/api/clis', (c) => c.json(clis.views()));

  // Install a CLI in the background into a folder of its own (`cliInstall.ts`); poll GET /api/clis.
  app.post('/api/clis/:provider/install', (c) => c.json(clis.install(provider(c))));

  // Update what Harness Relay installed of a CLI in the background (the version an install puts in
  // now; the copy there stays when it fails); poll GET /api/clis, stop it as an install.
  app.post('/api/clis/:provider/update', (c) => c.json(clis.update(provider(c))));

  // Roll back to the copy an update replaced, kept for it: put back in place, the newer copy deleted (Update installs it again).
  app.post('/api/clis/:provider/rollback', async (c) => c.json(await clis.rollBack(provider(c))));

  // Stop the install (or update) under way.
  app.delete('/api/clis/:provider/install', (c) => c.json(clis.cancel(provider(c))));

  // Delete what Harness Relay installed of a CLI (only that: never a CLI installed another way).
  app.delete('/api/clis/:provider', async (c) => c.json(await clis.remove(provider(c))));

  // --- What the sandboxes need ---------------------------------------------------------

  const withDesktopWsl = <T extends object>(view: T) => {
    const wsl = desktopWsl.status();
    return wsl ? { ...view, wsl } : view;
  };

  // What the agents' OS sandboxes need that is missing here, how each is installed, and the install
  // under way or the last one (`sandboxSetup.ts`); Settings and New chat's dialog poll it while one runs.
  app.get('/api/sandbox-setup', (c) => c.json(withDesktopWsl(sandboxSetup.view())));

  // Install everything missing that can be installed here, in the background (one password prompt at most).
  app.post('/api/sandbox-setup/install', (c) => c.json(withDesktopWsl(sandboxSetup.install())));

  // Stop the install under way.
  app.delete('/api/sandbox-setup/install', (c) => c.json(withDesktopWsl(sandboxSetup.cancel())));

  // Windows desktop app: trigger guided WSL2 install/update/switch (and optional first-time data copy).
  app.post('/api/sandbox-setup/wsl', async (c) => {
    const raw = await body<{ migrateData?: unknown }>(c);
    if (raw.migrateData !== undefined && typeof raw.migrateData !== 'boolean') {
      throw new HttpError(400, t().invalidField('migrateData'));
    }
    const outcome = desktopWsl.setup(Boolean(raw.migrateData));
    if (outcome === 'unavailable') throw new HttpError(409, t().wslSetupUnavailable);
    if (outcome === 'already-wsl') throw new HttpError(409, t().wslSetupAlreadyWsl);
    if (outcome === 'busy') throw new HttpError(409, t().wslSetupBusy);
    if (outcome === 'no-action') throw new HttpError(409, t().wslSetupNoAction);
    return c.json(withDesktopWsl(sandboxSetup.view()));
  });

  for (const name of ['github', 'browser', 'cua'] as const) {
    const path = '/api/apps/' + name + '/install';
    app.get(path, (c) => c.json(appDependencies.view(name)));
    app.post(path, (c) => c.json(appDependencies.install(name)));
  }

  app.get('/api/apps/docker/install', async (c) => c.json(await appDependencies.dockerView()));
  app.post('/api/apps/docker/install', async (c) => c.json(await appDependencies.installDocker()));

  app.get('/api/git-install', async (c) => c.json(await gitInstall.view(c.req.query('bash') === '1' ? 'gitBash' : 'git')));
  app.post('/api/git-install', async (c) => c.json(await gitInstall.install(c.req.query('bash') === '1' ? 'gitBash' : 'git')));

  // --- Voice input -------------------------------------------------------------------

  app.get('/api/voice', (c) => c.json(voice.status()));

  app.put('/api/voice/settings', async (c) => c.json(voice.update(validateVoiceUpdate(await body<unknown>(c)))));

  // Install what is missing for a model (the engine, the model) in the background; poll GET /api/voice.
  app.post('/api/voice/install', async (c) => {
    const b = await body<{ model?: unknown }>(c);
    return c.json(voice.install(b.model === undefined ? voice.status().model : validVoiceModel(b.model)));
  });

  app.delete('/api/voice/install', (c) => c.json(voice.cancel()));

  app.delete('/api/voice/models/:model', (c) => c.json(voice.deleteModel(validVoiceModel(c.req.param('model')))));

  // Delete the downloaded models and engine.
  app.delete('/api/voice', async (c) => c.json(await voice.uninstall()));

  // Optional local multi-speaker diarization (sherpa-onnx) for meeting notes.
  app.post('/api/voice/diarization/install', (c) => {
    voice.diarization.install();
    return c.json(voice.status());
  });

  app.delete('/api/voice/diarization/install', (c) => {
    voice.diarization.cancel();
    return c.json(voice.status());
  });

  app.delete('/api/voice/diarization', async (c) => {
    await voice.diarization.uninstall();
    return c.json(voice.status());
  });

  // The user started recording or opened a new meeting note: load the model(s) while they prepare.
  app.post('/api/voice/prepare', async (c) => {
    const b = await body<{ diarization?: unknown }>(c).catch(() => ({}) as { diarization?: unknown });
    voice.prepare({ diarization: b?.diarization === true });
    return c.json({ ok: true });
  });

  // A recording (base64 16-bit PCM WAV) to text.
  app.post('/api/voice/transcribe', async (c) => {
    const b = await body<{ audio?: unknown }>(c);
    if (typeof b.audio !== 'string' || b.audio.length > VOICE_MAX_BASE64) throw new HttpError(400, t().voiceBadAudio);
    return c.json({ text: await voice.transcribe(Buffer.from(b.audio, 'base64')) });
  });

  // --- Voice output (TTS) & spoken oral briefings -----------------------------------

  app.get('/api/tts', (c) => c.json(tts.status()));

  app.put('/api/tts/settings', async (c) => c.json(tts.update(validateTtsUpdate(await body<unknown>(c)))));

  app.post('/api/tts/install', async (c) => {
    const b = await body<{ model?: unknown; backend?: unknown; gpuModel?: unknown }>(c).catch(
      () => ({}) as { model?: unknown; backend?: unknown; gpuModel?: unknown },
    );
    const model = b.model === undefined ? tts.status().local.model : validTtsModel(b.model);
    const backend = b.backend === undefined ? undefined : validTtsBackend(b.backend);
    const gpuModel = b.gpuModel === undefined ? undefined : validTtsGpuModel(b.gpuModel);
    return c.json(tts.install(model, backend, gpuModel));
  });

  app.delete('/api/tts/install', (c) => c.json(tts.cancel()));

  app.delete('/api/tts/models/:model', (c) => c.json(tts.deleteModel(validTtsModel(c.req.param('model')))));

  app.delete('/api/tts/gpu-models/:model', (c) => c.json(tts.deleteGpuModel(validTtsGpuModel(c.req.param('model')))));

  app.post(
    '/api/tts/ref-voice',
    bodyLimit({ maxSize: 7 * 1024 * 1024, onError: (c) => c.json({ error: t().ttsRefVoiceTooLarge }, 413) }),
    async (c) => {
      const { audio, text } = validateTtsRefVoice(await body<unknown>(c));
      return c.json(tts.saveRefVoice(audio, text));
    },
  );

  app.delete('/api/tts/ref-voice', (c) => c.json(tts.resetRefVoice()));

  app.get('/api/tts/ref-voice/audio', () => {
    const { audio, contentType } = tts.refVoiceAudio();
    return new Response(new Uint8Array(audio), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  app.delete('/api/tts', (c) => c.json(tts.uninstall()));

  app.post('/api/tts/prepare', (c) => c.json(tts.prepare()));

  app.post('/api/tts/speak', async (c) => {
    const input = validateTtsSpeak(await body<unknown>(c));
    const result = await tts.speak(input, c.req.raw.signal);
    return new Response(new Uint8Array(result.audio), {
      status: 200,
      headers: {
        'Content-Type': result.contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-TTS-Cache': result.cached ? 'hit' : 'miss',
        'X-TTS-Synthesized-Rate': String(result.synthesizedRate),
      },
    });
  });

  app.post('/api/conversations/:id/briefing', async (c) => {
    const conv = getConv(c.req.param('id'));
    const b = await body<{ lang?: unknown }>(c).catch(() => ({}) as { lang?: unknown });
    const lang = b?.lang === 'zh-TW' || b?.lang === 'en' ? b.lang : currentLang();
    return c.json(await tts.briefing(conv.id, conv.messages, lang, c.req.raw.signal));
  });

  // --- Meeting notes -------------------------------------------------------------

  if (!orchestrator.meetings) orchestrator.useMeetings(meetings);

  app.get('/api/meetings/active', (c) => c.json({ active: meetings.active() }));

  app.get('/api/conversations/:id/meeting', (c) => {
    const id = c.req.param('id');
    getConv(id);
    return c.json({ meeting: meetings.get(id) });
  });

  app.post('/api/conversations/:id/meeting', async (c) => {
    const id = c.req.param('id');
    const conv = getConv(id);
    const b = await body<{ title?: unknown; context?: unknown; audioMode?: unknown; captureScreen?: unknown }>(c);
    const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim() : conv.title;
    return c.json({ meeting: meetings.ensure(id, { title, context: b.context, audioMode: b.audioMode, captureScreen: b.captureScreen }) });
  });

  app.patch('/api/conversations/:id/meeting', async (c) => {
    const id = c.req.param('id');
    getConv(id);
    const b = await body<{ title?: unknown; notes?: unknown; context?: unknown; audioMode?: unknown; captureScreen?: unknown }>(c);
    return c.json({ meeting: meetings.update(id, b) });
  });

  app.post('/api/conversations/:id/meeting/start', async (c) => {
    const id = c.req.param('id');
    const conv = getConv(id);
    const b = await body<{ audioMode?: unknown; captureScreen?: unknown; title?: unknown }>(c);
    const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim() : conv.title;
    return c.json({ meeting: meetings.start(id, { audioMode: b.audioMode, captureScreen: b.captureScreen, title }) });
  });

  app.post('/api/conversations/:id/meeting/lease', async (c) => {
    const id = c.req.param('id');
    getConv(id);
    const b = await body<{ elapsedMs?: unknown; speechActive?: unknown }>(c);
    const elapsedMs = typeof b.elapsedMs === 'number' ? b.elapsedMs : undefined;
    const speechActive = b.speechActive === true;
    return c.json({ meeting: meetings.renewLease(id, { elapsedMs, speechActive }) });
  });

  app.post('/api/conversations/:id/meeting/pause', async (c) => {
    const id = c.req.param('id');
    getConv(id);
    const b = await body<{ elapsedMs?: unknown }>(c);
    const elapsedMs = typeof b.elapsedMs === 'number' ? b.elapsedMs : undefined;
    return c.json({ meeting: meetings.pause(id, { elapsedMs, reason: 'user' }) });
  });

  app.post('/api/conversations/:id/meeting/stop', async (c) => {
    const id = c.req.param('id');
    getConv(id);
    const b = await body<{ elapsedMs?: unknown }>(c);
    const elapsedMs = typeof b.elapsedMs === 'number' ? b.elapsedMs : undefined;
    meetings.stop(id, { elapsedMs });
    return c.json({ meeting: await meetings.refineSpeakers(id) });
  });

  app.post('/api/conversations/:id/meeting/audio', async (c) => {
    const id = c.req.param('id');
    getConv(id);
    const b = await body<{ stream?: unknown; audio?: unknown; startMs?: unknown; endMs?: unknown }>(c);
    const stream = b.stream === 'me' || b.stream === 'them' ? b.stream : undefined;
    if (!stream) throw new HttpError(400, t().invalidField('stream'));
    if (typeof b.audio !== 'string' || b.audio.length > VOICE_MAX_BASE64) throw new HttpError(400, t().voiceBadAudio);
    const startMs = typeof b.startMs === 'number' && Number.isFinite(b.startMs) && b.startMs >= 0 ? b.startMs : 0;
    const endMs = typeof b.endMs === 'number' && Number.isFinite(b.endMs) && b.endMs >= startMs ? b.endMs : startMs;
    const result = await meetings.ingestAudio(id, { stream, wav: Buffer.from(b.audio, 'base64'), startMs, endMs });
    return c.json(result);
  });

  app.post('/api/conversations/:id/meeting/gap', async (c) => {
    const id = c.req.param('id');
    getConv(id);
    const b = await body<{ stream?: unknown; startMs?: unknown; endMs?: unknown }>(c);
    const stream = b.stream === 'me' || b.stream === 'them' ? b.stream : undefined;
    if (!stream) throw new HttpError(400, t().invalidField('stream'));
    const startMs = typeof b.startMs === 'number' && Number.isFinite(b.startMs) && b.startMs >= 0 ? b.startMs : 0;
    const endMs = typeof b.endMs === 'number' && Number.isFinite(b.endMs) && b.endMs >= startMs ? b.endMs : startMs;
    return c.json({ segment: meetings.recordGap(id, { stream, startMs, endMs }) });
  });

  app.post('/api/conversations/:id/meeting/segments/:segId/star', async (c) => {
    const id = c.req.param('id');
    getConv(id);
    const segId = c.req.param('segId');
    const b = await body<{ starred?: unknown }>(c);
    const starred = typeof b.starred === 'boolean' ? b.starred : undefined;
    return c.json({ segment: meetings.toggleStar(id, segId, starred) });
  });

  app.post(
    '/api/conversations/:id/meeting/import',
    bodyLimit({ maxSize: MEETING_LIMITS.maxImportBytes * 6 + 64 * 1024, onError: (c) => c.json({ error: t().invalidField('text') }, 413) }),
    async (c) => {
      const id = c.req.param('id');
      const conv = getConv(id);
      const b = await body<{ text?: unknown; title?: unknown }>(c);
      if (typeof b.text !== 'string') throw new HttpError(400, t().meetingImportEmpty);
      const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim() : conv.title;
      return c.json({ meeting: meetings.importTranscript(id, b.text, title) });
    },
  );

  app.post('/api/conversations/:id/meeting/summarize', async (c) => {
    const id = c.req.param('id');
    const conv = getConv(id);
    const b = await body<{ runner?: unknown; template?: unknown; instructions?: unknown; elapsedMs?: unknown }>(c);
    const current = meetings.get(id);
    if (!current) throw new HttpError(404, t().meetingNotFound);
    // The user's act, as their request reached the server: refused before the recording is touched when a Stop of
    // theirs came after it (`userAct()`), and again after the last wait, for one pressed meanwhile.
    orchestrator.userAct(id);
    const elapsedMs = typeof b.elapsedMs === 'number' ? b.elapsedMs : undefined;
    if (current.status === 'recording' || current.status === 'paused') meetings.stop(id, { elapsedMs });
    const meeting = await meetings.refineSpeakers(id);
    const runner = b.runner === 'lead' ? 'lead' : 'team';
    const template = meetingSummaryTemplate(b.template);
    const instructions = meetingSummaryInstructions(b.instructions);
    let only: Conversation['agents'] | undefined;
    if (runner === 'lead' && conv.agents.length > 0) {
      const lead = settings.lead;
      const active = conv.agents.filter((a) => !settings.isProviderPaused(a.provider));
      const pool = active.length ? active : conv.agents;
      const match =
        pool.find((a) => a.provider === lead.provider && (a.account ?? '') === (lead.account ?? '')) ??
        pool.find((a) => a.provider === lead.provider) ??
        pool[0]!;
      only = [match];
    }
    // In a chat with no team yet, the lead member alone: no team is designed for the summary (`leadAlone()`).
    const soleMember = runner === 'lead' && !only ? await orchestrator.leadAlone(conv) : undefined;
    // Once the speakers and the lead member are worked out, a Stop pressed meanwhile refuses it, before the transcript's
    // cursor is moved: nothing is awaited from here until `send()` takes the act.
    orchestrator.userAct(id);
    meetings.resetPromptCursor(id);
    const promptText = buildMeetingSummaryPrompt(meeting, {
      runner,
      template,
      ...(instructions ? { instructions } : {}),
      lang: currentLang(),
    });
    // The chat is named after the summary once the team answered it (`Orchestrator.nameMeetingChat()`).
    await orchestrator.send(id, promptText, undefined, false, undefined, {
      ...(only ? { only } : {}),
      ...(soleMember ? { soleMember } : {}),
    });
    return c.json({ meeting: meetings.get(id) });
  });

  app.delete('/api/conversations/:id/meeting', (c) => {
    const id = c.req.param('id');
    getConv(id);
    return c.json({ meeting: meetings.discard(id) });
  });

  // --- Presets -------------------------------------------------------------------

  app.get('/api/presets', (c) => c.json(store.listPresets()));

  app.post('/api/presets', async (c) => {
    const b = await body<Partial<TeamPreset>>(c);
    const name = String(b.name ?? '')
      .trim()
      .slice(0, 100);
    if (!name) throw new HttpError(400, t().presetNameRequired);
    // A template has no working directories: only the default one is checked, as it always was.
    const s = validateSettings({ ...b.settings, cwd: settings.defaultCwd, extraCwds: [] }, defaultCwds());
    const id = typeof b.id === 'string' && /^user-[\w-]{1,80}$/.test(b.id) ? b.id : `user-${randomUUID()}`;
    const existingPreset = store.listPresets().find((p) => p.id === id);
    const preset: TeamPreset = {
      // Only ids of user templates can be reused (to update one); never a built-in template's.
      id,
      name,
      description:
        String(b.description ?? '')
          .trim()
          .slice(0, 2000) || undefined,
      agents: (() => {
        const list = validateAgents(b.agents, getLimits().maxTeamAgents);
        assertKnownProviders(list.map((a) => a.provider));
        assertNoPausedAssignment(list, existingPreset?.agents);
        return list;
      })(),
      // A template's own list: never marked as Settings' default (`fromDefault`), which it would replace.
      settings: { mode: s.mode, rounds: s.rounds, maxHops: s.maxHops, permission: s.permission, ...ownChecks(s.checks) },
    };
    store.savePreset(preset);
    return c.json(preset);
  });

  // The template editor asks the lead agent to draft its template (the editor's template comes along):
  // the answer is shown in the editor until the user saves it; nothing is saved here. Closing the
  // request (the editor, or Stop) stops the lead agent.
  app.post('/api/presets/draft', async (c) =>
    c.json(await orchestrator.drafts.template(await body<Record<string, unknown>>(c), c.req.raw.signal)),
  );

  app.delete('/api/presets/:id', (c) => {
    store.deletePreset(c.req.param('id'));
    return c.json({ ok: true });
  });

  // --- Sidebar groups -------------------------------------------------------------

  function getGroup(id: string) {
    const group = store.getGroup(id);
    if (!group) throw new HttpError(404, t().groupNotFound);
    return group;
  }

  app.get('/api/groups', (c) => c.json(orchestrator.listGroups()));

  app.post('/api/groups', async (c) => {
    const b = await body<{ name?: unknown }>(c);
    const groups = store.listGroups();
    if (groups.length >= GROUP_LIMITS.maxGroups) throw new HttpError(400, t().tooManyGroups(GROUP_LIMITS.maxGroups));
    const group = { id: randomUUID(), name: validGroupName(b.name, groups) };
    store.createGroup(group);
    return c.json(group);
  });

  // The lead agent's suggestions for the sidebar's groups (`request`: what the user wants, if they say),
  // for the user to take or leave; nothing changes here.
  app.post('/api/groups/suggest', async (c) =>
    c.json(await orchestrator.drafts.groups(await body<Record<string, unknown>>(c), c.req.raw.signal)),
  );

  // The suggestions the user took, applied together: new groups, new names, conversations moved (each
  // with its family of branches).
  app.post('/api/groups/reorganize', async (c) => {
    const checked = checkReorganize(
      await body<unknown>(c),
      store.listGroups(),
      (id) => store.exists(id),
      () => randomUUID(),
      (id) => store.familyGroupOf(id),
    );
    store.reorganize(checked);
    return c.json({ groups: orchestrator.listGroups(), created: checked.create });
  });

  app.patch('/api/groups/:id', async (c) => {
    const group = getGroup(c.req.param('id'));
    const b = await body<{ name?: unknown }>(c);
    const name = validGroupName(b.name, store.listGroups(), group.id);
    store.renameGroup(group.id, name);
    return c.json(orchestrator.groupWithProgress({ ...group, name }));
  });

  // Pin a group or project to the top of the sidebar (`pinned: true`), or unpin it. Pinning one that is
  // pinned already keeps its place among the pinned items.
  app.put('/api/groups/:id/pin', async (c) => {
    const group = getGroup(c.req.param('id'));
    const b = await body<{ pinned?: unknown }>(c);
    if (typeof b.pinned !== 'boolean') throw new HttpError(400, t().invalidField('pinned'));
    if (!store.setGroupPinned(group.id, b.pinned)) throw new HttpError(404, t().groupNotFound);
    return c.json({ ok: true });
  });

  // Reorder projects (`kind: 'project'`) or plain groups (`kind: 'group'`) in the sidebar.
  app.put('/api/groups/order', async (c) => {
    const b = await body<{ kind?: unknown; ids?: unknown }>(c);
    if (b.kind !== 'project' && b.kind !== 'group') throw new HttpError(400, t().invalidField('kind'));
    if (!Array.isArray(b.ids) || b.ids.length > 500 || !b.ids.every((id): id is string => typeof id === 'string' && id.length > 0)) {
      throw new HttpError(400, t().invalidField('ids'));
    }
    store.reorderGroups(b.kind, b.ids);
    return c.json({ ok: true });
  });

  // Reorder pinned items (conversations, groups, and projects together) in the sidebar's Pinned section.
  app.put('/api/pinned/order', async (c) => {
    const b = await body<{ items?: unknown }>(c);
    if (
      !Array.isArray(b.items) ||
      b.items.length > 2000 ||
      !b.items.every(
        (item): item is PinnedItemRef =>
          typeof item === 'object' &&
          item !== null &&
          ((item as PinnedItemRef).kind === 'conversation' || (item as PinnedItemRef).kind === 'group') &&
          typeof (item as PinnedItemRef).id === 'string' &&
          (item as PinnedItemRef).id.length > 0,
      )
    ) {
      throw new HttpError(400, t().invalidField('items'));
    }
    store.reorderPinned(b.items);
    return c.json({ ok: true });
  });

  // Its conversations go to the default group ("Other"); a task group's board goes with it.
  // Its chats go back to Chats, or, with `?chats=delete`, are deleted with it, each as its own delete would (a
  // run stopped first, its worktrees removed); a project's plan is set aside first, so that it starts none meanwhile.
  app.delete('/api/groups/:id', async (c) => {
    const id = getGroup(c.req.param('id')).id;
    const chats = c.req.query('chats');
    if (chats !== undefined && chats !== 'delete') throw new HttpError(400, t().invalidField('chats'));
    const threads = store.getGroup(id)?.task ? store.taskThreads(id).map((thread) => thread.id) : [];
    const linkedPartnerIds = store.getGroup(id)?.task ? store.linkedProjectSummaries(id).map((lp) => lp.projectId) : [];
    await orchestrator.withProjectDeletion(id, async () => {
      if (chats === 'delete') {
        // Stop and delete every chat together so a slow cleanup does not leave the other chats running.
        await Promise.all(
          store
            .list(() => false)
            .filter((s) => s.groupId === id)
            .map(async (conv) => {
              await orchestrator.deleteConversation(conv.id);
              await previews.stop(conv.id);
            }),
        );
      }
      await previews.stop(projectPreviewOwner(id));
      store.deleteGroup(id);
      orchestrator.removeProjectAskFiles(id);
    });
    const now = Date.now();
    for (const partnerId of linkedPartnerIds) {
      hub.emitGlobal({ type: 'board_changed', groupId: partnerId, at: now });
    }
    // The chats it kept: a review they waited for is settled.
    orchestrator.leftProject(id, threads);
    return c.json({ ok: true });
  });

  // --- Task groups (docs/architecture.md, "Task groups") ---------------------------

  function getTaskGroup(id: string) {
    const group = getGroup(id);
    if (!group.task) throw new HttpError(409, t().notTaskGroup);
    return group;
  }

  // Make a group a task group (`task: true`, with its goal when given) or a plain group again.
  app.put('/api/groups/:id/task', async (c) => {
    const b = await body<{
      task?: unknown;
      goal?: unknown;
      root?: unknown;
      extraRoots?: unknown;
      createRoot?: unknown;
      confirmRemoveExtraRoots?: unknown;
      permission?: unknown;
      leadReview?: unknown;
      techDepth?: unknown;
      review?: unknown;
      start?: unknown;
      budget?: unknown;
      attachments?: unknown;
      brief?: unknown;
      skipAdjustmentReview?: unknown;
    }>(c);
    const group = getGroup(c.req.param('id'));
    if (typeof b.task !== 'boolean') throw new HttpError(400, t().invalidField('task'));
    if (
      !b.task &&
      (b.review !== undefined ||
        b.start !== undefined ||
        b.budget !== undefined ||
        b.brief !== undefined ||
        b.skipAdjustmentReview !== undefined ||
        b.extraRoots !== undefined ||
        b.confirmRemoveExtraRoots !== undefined)
    )
      throw new HttpError(
        400,
        t().invalidField(
          b.review !== undefined
            ? 'review'
            : b.start !== undefined
              ? 'start'
              : b.brief !== undefined
                ? 'brief'
                : b.skipAdjustmentReview !== undefined
                  ? 'skipAdjustmentReview'
                  : b.extraRoots !== undefined
                    ? 'extraRoots'
                    : b.confirmRemoveExtraRoots !== undefined
                      ? 'confirmRemoveExtraRoots'
                      : 'budget',
        ),
      );
    if (b.confirmRemoveExtraRoots !== undefined && typeof b.confirmRemoveExtraRoots !== 'boolean') {
      throw new HttpError(400, t().invalidField('confirmRemoveExtraRoots'));
    }
    if (b.skipAdjustmentReview !== undefined && typeof b.skipAdjustmentReview !== 'boolean') {
      throw new HttpError(400, t().invalidField('skipAdjustmentReview'));
    }
    const brief = b.brief === undefined ? undefined : taskText(b.brief, 'brief', PROJECT_BRIEF_LIMITS.briefChars);
    const budget = b.budget === undefined ? undefined : validateBudget(b.budget, 'budget');
    const review = b.review === undefined ? undefined : TASK_REVIEWS.find((r) => r === b.review);
    if (b.review !== undefined && !review) throw new HttpError(400, t().invalidField('review'));
    const start = b.start === undefined ? undefined : PROJECT_STARTS.find((s) => s === b.start);
    if (b.start !== undefined && !start) throw new HttpError(400, t().invalidField('start'));
    // Validate goal BEFORE any folder creation / git init side effects.
    const goal = b.goal === undefined ? undefined : taskText(b.goal, 'goal', TASK_LIMITS.goalChars);
    // A task group needs a goal: given now, or the one it has (never cleared).
    if (b.task && !(goal ?? group.task?.goal)) throw new HttpError(400, t().taskGoalRequired);
    if (!b.task && b.attachments !== undefined) throw new HttpError(400, t().invalidField('attachments'));
    if (!b.task && b.permission !== undefined) throw new HttpError(400, t().invalidField('permission'));
    if (!b.task && b.leadReview !== undefined) throw new HttpError(400, t().invalidField('leadReview'));
    if (!b.task && b.techDepth !== undefined) throw new HttpError(400, t().invalidField('techDepth'));
    const techDepth: TechDepth | null | undefined =
      b.techDepth === undefined
        ? undefined
        : b.techDepth === null || b.techDepth === ''
          ? null
          : (TECH_DEPTHS.find((d) => d === b.techDepth) ??
            (() => {
              throw new HttpError(400, t().invalidField('techDepth'));
            })());
    const leadReview =
      b.leadReview === undefined
        ? undefined
        : typeof b.leadReview === 'boolean'
          ? b.leadReview
          : (() => {
              throw new HttpError(400, t().invalidField('leadReview'));
            })();
    const permission: PermissionLevel | undefined =
      b.permission === undefined
        ? undefined
        : (PERMISSION_LEVELS.find((p) => p === b.permission) ??
          (() => {
            throw new HttpError(400, t().invalidField('permission'));
          })());
    const attachments = b.attachments === undefined ? undefined : decodeAttachments(b.attachments);
    if (attachments?.length) checkFolderNames(attachments);
    if (b.task && start !== undefined && start !== 'clarify' && orchestrator.projectClarificationPending(group.id)) {
      throw new HttpError(409, t().projectClarificationNeedsAnswer);
    }
    // Its folder(s) (docs/architecture.md, "Project folders"): primary root set once, extraRoots editable anytime.
    // Every folder must allow edit mode, be a repository's own top folder, and never duplicate or nest with another.
    let root: string | undefined;
    let extraRoots: string[] | undefined;
    let extraRootsChanged = false;
    const sameRoot = (a: string, b: string) => foldCase(realPath(a)) === foldCase(realPath(b));
    const requestedRoot = b.root === undefined || b.root === null || b.root === '' ? (!group.task ? group.keptRoot : undefined) : b.root;
    const requestedExtraRootsRaw =
      b.extraRoots !== undefined ? b.extraRoots : !group.task && requestedRoot !== undefined ? group.keptExtraRoots : undefined;
    let requestedExtraRoots: string[] | undefined;
    if (b.task && requestedExtraRootsRaw !== undefined) {
      if (!Array.isArray(requestedExtraRootsRaw) || requestedExtraRootsRaw.some((d) => typeof d !== 'string')) {
        throw new HttpError(400, t().invalidField('extraRoots'));
      }
      requestedExtraRoots = requestedExtraRootsRaw.map((d) => d.trim()).filter(Boolean);
    }
    if (b.task && (requestedRoot !== undefined || requestedExtraRoots !== undefined)) {
      const validateExtraList = (list: readonly string[], checkRefusal: boolean) => {
        const withinLimit = list.length <= MAX_CWDS;
        let firstEditRefusal: string | undefined;
        let dupDir: string | undefined;
        for (let i = 1; i < list.length; i++) {
          const dir = list[i]!;
          if (checkRefusal && !firstEditRefusal) {
            firstEditRefusal = relayFolderRefusal({ permission: 'edit', cwd: dir }, agentFolderOptions(settings)) ?? undefined;
          }
          if (!dupDir && list.slice(0, i).some((prev) => sameRoot(prev, dir))) dupDir = dir;
        }
        const nested = projectFolderNesting(list);
        if (
          !projectExtraRootValid({
            withinLimit,
            notDuplicate: !dupDir,
            notNested: !nested,
            editAllowed: !firstEditRefusal,
          })
        ) {
          if (!withinLimit) throw new HttpError(400, t().tooManyCwds(MAX_CWDS));
          if (firstEditRefusal) throw new HttpError(400, firstEditRefusal);
          if (dupDir) throw new HttpError(400, t().cwdTwice(dupDir));
          throw new HttpError(400, t().projectFoldersNested(nested![0], nested![1]));
        }
      };

      let expandedRoot: string | undefined;
      if (requestedRoot !== undefined) {
        if (typeof requestedRoot !== 'string' || !requestedRoot.trim()) throw new HttpError(400, t().invalidField('root'));
        expandedRoot = expandPath(requestedRoot.trim());
        // Refused before it is made, then as it is (links resolved).
        const before = relayFolderRefusal({ permission: 'edit', cwd: expandedRoot }, agentFolderOptions(settings));
        if (before) throw new HttpError(400, before);
        const candidate = realPath(expandedRoot);
        const hadBefore = group.keptRoot ?? group.task?.root;
        if (hadBefore && !sameRoot(hadBefore, candidate)) throw new HttpError(409, t().projectRootSet);
      }

      const effectiveCandidateRoot = expandedRoot ?? group.task?.root;
      if (requestedExtraRoots !== undefined) {
        if (!effectiveCandidateRoot) {
          if (requestedExtraRoots.length > 0) throw new HttpError(400, t().projectExtraRootsRequireRoot);
        } else {
          const allCandidate = [effectiveCandidateRoot, ...requestedExtraRoots.map((d) => expandPath(d))];
          validateExtraList(allCandidate, true);
          // Check project busy state and unshared-removal confirmation BEFORE creating any directories on disk.
          const prevExtrasBefore = group.task?.extraRoots ?? [];
          const willChangeExtras =
            Boolean(group.task?.root) &&
            (prevExtrasBefore.length !== allCandidate.length - 1 || prevExtrasBefore.some((r, i) => !sameRoot(r, allCandidate[i + 1]!)));
          if (willChangeExtras) {
            if (orchestrator.isProjectFoldersBusy(group.id)) throw new HttpError(409, t().projectFoldersBusy);
            if (b.confirmRemoveExtraRoots !== true) {
              await orchestrator.checkRemovedExtraRootsUnshared(group.id, allCandidate.slice(1));
            }
          }
        }
      }

      // Check every candidate root/extraRoot for existing-repo-subdir or missing-under-repo conflicts BEFORE creating any directory.
      const toCheck: string[] = [
        ...(expandedRoot !== undefined ? [expandedRoot] : []),
        ...(effectiveCandidateRoot && requestedExtraRoots ? requestedExtraRoots.map((d) => expandPath(d)) : []),
      ];
      for (const dir of toCheck) {
        const candidate = realPath(dir);
        if (existsSync(candidate)) {
          if (statSync(candidate).isDirectory()) {
            const parentRepo = await repoRoot(candidate).catch(() => null);
            if (parentRepo && !sameRoot(parentRepo, candidate)) throw new HttpError(400, t().projectRootInRepo(parentRepo));
          }
        } else if (b.createRoot === true) {
          let anc = dirname(candidate);
          while (anc && !existsSync(anc) && dirname(anc) !== anc) anc = dirname(anc);
          if (existsSync(anc)) {
            const parentRepo = await repoRoot(anc).catch(() => null);
            if (parentRepo) throw new HttpError(400, t().projectRootInRepo(parentRepo));
          }
        }
      }

      // Validate (and optionally create) primary + extra folders together so a single 404 CWD_MISSING names all missing paths.
      let validatedExtras: string[] | undefined;
      if (requestedRoot !== undefined) {
        const validated = validDirectories(
          requestedRoot,
          requestedExtraRoots !== undefined ? requestedExtraRoots : undefined,
          b.createRoot === true,
          'root',
        );
        const refused = relayFolderRefusal({ permission: 'edit', cwd: validated.cwd }, agentFolderOptions(settings));
        if (refused) throw new HttpError(400, refused);
        const resolvedRoot = await projectRoot(validated.cwd);
        root = resolvedRoot;
        const latest = getGroup(group.id);
        const had = latest.keptRoot ?? latest.task?.root;
        if (had && !sameRoot(had, resolvedRoot)) throw new HttpError(409, t().projectRootSet);
        if (requestedExtraRoots !== undefined) validatedExtras = validated.extraCwds ?? [];
      } else if (requestedExtraRoots !== undefined && effectiveCandidateRoot) {
        const validated = validDirectories(effectiveCandidateRoot, requestedExtraRoots, b.createRoot === true, 'extraRoots');
        validatedExtras = validated.extraCwds ?? [];
      }

      if (validatedExtras !== undefined) {
        const effectiveRoot = root ?? group.task!.root!;
        const resolvedExtras: string[] = [];
        for (const asked of validatedExtras) {
          const refused = relayFolderRefusal({ permission: 'edit', cwd: asked }, agentFolderOptions(settings));
          if (refused) throw new HttpError(400, refused);
          resolvedExtras.push(await projectRoot(asked));
        }
        validateExtraList([effectiveRoot, ...resolvedExtras], false);
        extraRoots = resolvedExtras;
        const prevExtras = group.task?.extraRoots ?? [];
        extraRootsChanged =
          Boolean(group.task?.root) &&
          (prevExtras.length !== resolvedExtras.length || prevExtras.some((r, i) => !sameRoot(r, resolvedExtras[i]!)));
      }
    }
    // Updating extra folders on an active project syncs every project chat atomically first (refusing while busy or
    // when removing a folder with unshared changes unless confirmed), before any other metadata writes.
    if (b.task && extraRootsChanged && extraRoots !== undefined) {
      await orchestrator.updateProjectExtraRoots(group.id, extraRoots, {
        confirmRemove: b.confirmRemoveExtraRoots === true,
      });
      await previews.stop(projectPreviewOwner(group.id));
    }
    // A plain group again: the lead agent's plan for its chats, under way or waiting, goes with the project.
    const linkedPartnerIds = !b.task ? store.linkedProjectSummaries(group.id).map((lp) => lp.projectId) : [];
    if (!b.task) orchestrator.prepareProjectRemoval(group.id);
    const reviewBefore = group.task?.review ?? 'auto';
    const threads = b.task ? [] : store.taskThreads(group.id).map((thread) => thread.id);
    if (
      !store.setTaskGroup(group.id, b.task, goal, Date.now(), {
        root,
        ...(extraRoots !== undefined && !extraRootsChanged ? { extraRoots } : {}),
        permission,
        leadReview,
        ...(techDepth !== undefined ? { techDepth } : {}),
        review,
        start,
        ...(b.budget !== undefined ? { budget: budget ?? null } : {}),
        attachments,
        ...(brief !== undefined ? { brief } : {}),
        ...(b.skipAdjustmentReview === true ? { skipAdjustmentReview: true } : {}),
      })
    )
      throw new HttpError(404, t().groupNotFound);
    if (b.task && b.budget !== undefined) {
      for (const th of store.taskThreads(group.id)) {
        const ch = store.get(th.id);
        if (ch) {
          if (ch.schedule) orchestrator.clearScheduleBudgetHandBacks(ch, ch.schedule.id);
          else orchestrator.clearBudgetHandBack(ch);
          orchestrator.emitConversation(ch);
        }
      }
    }
    // A plain group again: a review its chats waited for is settled, and any board preview stops.
    if (!b.task) {
      orchestrator.removeProjectAskFiles(group.id);
      await previews.stop(projectPreviewOwner(group.id));
      orchestrator.leftProject(group.id, threads);
      const now = Date.now();
      for (const partnerId of linkedPartnerIds) {
        hub.emitGlobal({ type: 'board_changed', groupId: partnerId, at: now });
      }
    }
    if (b.task && (goal !== undefined || brief !== undefined)) {
      orchestrator.clearProjectBriefSyntheses(group.id, { includeRunning: false });
    }
    if (b.task && goal !== undefined && b.skipAdjustmentReview !== true) orchestrator.adjustments.changedGoal(group.id);
    // Its tasks no longer wait for the user's review: what waited goes on.
    if (b.task && review !== undefined && review !== reviewBefore) orchestrator.taskReviewChanged(group.id);
    return c.json(orchestrator.getGroup(group.id));
  });

  app.get('/api/groups/:id/task', (c) => c.json(orchestrator.taskBoard(getTaskGroup(c.req.param('id')).id)));
  app.get('/api/groups/:id/task/attention', (c) =>
    c.json(orchestrator.attentionDigest({ kind: 'project', groupId: getTaskGroup(c.req.param('id')).id })),
  );
  app.get('/api/attention', (c) => c.json(orchestrator.attentionDigest({ kind: 'all' })));

  // P2 B9: Global/project SSE push stream for TaskBoard & Attention updates (reduces polling).
  app.get('/api/events', (c) => {
    const groupFilter = c.req.query('groupId');
    const res = streamSSE(c, async (stream) => {
      let closed = false;
      let wake: (() => void) | undefined;
      const queue: string[] = [];
      const push = (payload: string) => {
        if (closed || stream.aborted) return;
        if (queue.length < 200) queue.push(payload);
        const w = wake;
        wake = undefined;
        w?.();
      };
      const unsub = hub.subscribeGlobal((e) => {
        if (groupFilter && e.groupId && e.groupId !== groupFilter) return;
        push(JSON.stringify(e));
      });
      const heartbeat = setInterval(() => {
        if (!closed && !stream.aborted) void stream.writeSSE({ event: 'ping', data: '' }).catch(() => undefined);
      }, 25_000);
      heartbeat.unref();
      const unsubRevoke = watchSessionRevoke(c, () => {
        closed = true;
        clearInterval(heartbeat);
        unsub();
        stream.abort();
        wake?.();
      });
      stream.onAbort(() => {
        closed = true;
        clearInterval(heartbeat);
        unsub();
        unsubRevoke();
        wake?.();
      });
      try {
        await stream.writeSSE({ event: 'ready', data: JSON.stringify({ at: Date.now() }) });
        while (!closed && !stream.aborted) {
          if (queue.length === 0) {
            await new Promise<void>((r) => {
              wake = r;
            });
            continue;
          }
          const next = queue.shift()!;
          await stream.writeSSE({ data: next });
        }
      } finally {
        closed = true;
        clearInterval(heartbeat);
        unsub();
        unsubRevoke();
      }
    });
    res.headers.set('cache-control', 'no-store');
    return res;
  });

  // P1 B1: Project Working State Ledger CRUD (user writes are immediately active; agent writes follow task review).
  app.get('/api/groups/:id/task/ledger', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const includeArchived = c.req.query('archived') === '1';
    return c.json({ entries: store.projectLedger(group.id, includeArchived) });
  });
  app.post('/api/groups/:id/task/ledger', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ category?: unknown; text?: unknown; shared?: unknown }>(c);
    if (typeof b.category !== 'string' || !(LEDGER_CATEGORIES as readonly string[]).includes(b.category)) {
      throw new HttpError(400, t().invalidField('category'));
    }
    if (b.shared !== undefined && typeof b.shared !== 'boolean') {
      throw new HttpError(400, t().invalidField('shared'));
    }
    const text = typeof b.text === 'string' ? b.text.trim() : '';
    if (!text || text.length > LEDGER_LIMITS.maxEntryChars) throw new HttpError(400, t().invalidField('text'));
    const existing = store.projectLedger(group.id);
    if (existing.length >= LEDGER_LIMITS.maxEntriesPerProject) {
      throw new HttpError(409, t().invalidField('ledger'));
    }
    const now = Date.now();
    const entry: ProjectLedgerEntry = {
      id: `pl_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      groupId: group.id,
      category: b.category as LedgerCategory,
      text,
      state: projectLedgerNeedsReview('user', group.task?.review ?? 'auto') ? 'pending' : 'active',
      ...(b.shared ? { shared: true } : {}),
      author: { kind: 'user' },
      createdAt: now,
      updatedAt: now,
    };
    store.saveProjectLedgerEntry(entry);
    hub.emitGlobal({ type: 'board_changed', groupId: group.id, at: now });
    if (ledgerEntryExternallyVisible(entry.state, Boolean(entry.shared))) {
      void orchestrator.notifyLinkedProjectsOfSharedLedger(group.id, entry.text).catch(() => undefined);
    }
    return c.json({ entry, entries: store.projectLedger(group.id) }, 201);
  });
  app.patch('/api/groups/:id/task/ledger/:entryId', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const existing = store.projectLedgerEntry(c.req.param('entryId'));
    if (!existing || existing.groupId !== group.id) throw new HttpError(404, t().messageNotFound);
    const b = await body<{ category?: unknown; text?: unknown; state?: unknown; shared?: unknown }>(c);
    const next: ProjectLedgerEntry = { ...existing, updatedAt: Date.now() };
    if (b.category !== undefined) {
      if (typeof b.category !== 'string' || !(LEDGER_CATEGORIES as readonly string[]).includes(b.category)) {
        throw new HttpError(400, t().invalidField('category'));
      }
      next.category = b.category as LedgerCategory;
    }
    if (b.text !== undefined) {
      const text = typeof b.text === 'string' ? b.text.trim() : '';
      if (!text || text.length > LEDGER_LIMITS.maxEntryChars) throw new HttpError(400, t().invalidField('text'));
      next.text = text;
      next.author = { kind: 'user' };
    }
    if (b.state !== undefined) {
      if (b.state !== 'active' && b.state !== 'archived') throw new HttpError(400, t().invalidField('state'));
      next.state = b.state;
    }
    if (b.shared !== undefined) {
      if (typeof b.shared !== 'boolean') throw new HttpError(400, t().invalidField('shared'));
      if (b.shared) next.shared = true;
      else delete next.shared;
    }
    const wasExternal = ledgerEntryExternallyVisible(existing.state, Boolean(existing.shared));
    const isExternal = ledgerEntryExternallyVisible(next.state, Boolean(next.shared));
    store.saveProjectLedgerEntry(next);
    hub.emitGlobal({ type: 'board_changed', groupId: group.id, at: next.updatedAt });
    if (isExternal && (!wasExternal || next.text !== existing.text)) {
      void orchestrator.notifyLinkedProjectsOfSharedLedger(group.id, next.text).catch(() => undefined);
    }
    return c.json({ entry: next, entries: store.projectLedger(group.id) });
  });
  app.delete('/api/groups/:id/task/ledger/:entryId', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const existing = store.projectLedgerEntry(c.req.param('entryId'));
    if (!existing || existing.groupId !== group.id) throw new HttpError(404, t().messageNotFound);
    store.deleteProjectLedgerEntry(existing.id);
    hub.emitGlobal({ type: 'board_changed', groupId: group.id, at: Date.now() });
    return c.json({ entries: store.projectLedger(group.id) });
  });

  // Cross-project links, Lead-to-Lead relays, and global cross-project map (Phase 1 - 3).
  app.get('/api/projects/map', (c) => c.json(orchestrator.projectsMap()));
  // Unified Agent Virtual Office read-only snapshot (all groups, projects, conversations & live states).
  app.get('/api/office', (c) => c.json(orchestrator.virtualOffice()));
  app.get('/api/groups/:id/task/links', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    return c.json({ links: store.projectLinks(group.id), linkedProjects: orchestrator.linkedProjectsOf(group.id) });
  });
  app.post('/api/groups/:id/task/links', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ targetGroupId?: unknown; relation?: unknown; note?: unknown }>(c);
    if (typeof b.targetGroupId !== 'string' || !b.targetGroupId.trim()) throw new HttpError(400, t().invalidField('targetGroupId'));
    if (!isProjectLinkRelation(b.relation)) throw new HttpError(400, t().invalidField('relation'));
    if (b.note !== undefined && typeof b.note !== 'string') throw new HttpError(400, t().invalidField('note'));
    const res = orchestrator.createProjectLink(group.id, b.targetGroupId.trim(), b.relation, b.note);
    return c.json(res, 201);
  });
  app.patch('/api/groups/:id/task/links/:linkId', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ relation?: unknown; note?: unknown }>(c);
    return c.json(orchestrator.updateProjectLink(group.id, c.req.param('linkId'), b));
  });
  app.delete('/api/groups/:id/task/links/:linkId', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    return c.json(orchestrator.deleteProjectLink(group.id, c.req.param('linkId')));
  });
  app.get('/api/groups/:id/task/relays', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    return c.json({ relays: store.projectRelays(group.id) });
  });
  app.post('/api/groups/:id/task/relays', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ targetGroupId?: unknown; intent?: unknown; text?: unknown; threadId?: unknown }>(c);
    if (typeof b.targetGroupId !== 'string' || !b.targetGroupId.trim()) throw new HttpError(400, t().invalidField('targetGroupId'));
    if (!isCrossProjectIntent(b.intent)) throw new HttpError(400, t().invalidField('intent'));
    if (typeof b.text !== 'string' || !b.text.trim()) throw new HttpError(400, t().invalidField('text'));
    if (b.threadId !== undefined && typeof b.threadId !== 'string') throw new HttpError(400, t().invalidField('threadId'));
    const relay = await orchestrator.sendCrossProjectRelay({
      fromGroupId: group.id,
      toGroupId: b.targetGroupId.trim(),
      intent: b.intent,
      text: b.text,
      origin: 'user',
      ...(b.threadId ? { threadId: b.threadId } : {}),
    });
    return c.json({ relay, relays: store.projectRelays(group.id) }, 201);
  });
  app.post('/api/groups/:id/task/relays/:relayId/approve', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const relay = orchestrator.approveCrossProjectRelay(group.id, c.req.param('relayId'));
    return c.json({ relay, relays: store.projectRelays(group.id) });
  });
  app.post('/api/groups/:id/task/relays/:relayId/retry', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const relay = orchestrator.retryCrossProjectRelay(group.id, c.req.param('relayId'));
    return c.json({ relay, relays: store.projectRelays(group.id) });
  });
  app.post('/api/groups/:id/task/relays/:relayId/dismiss', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const relay = orchestrator.dismissCrossProjectRelay(group.id, c.req.param('relayId'));
    return c.json({ relay, relays: store.projectRelays(group.id) });
  });

  // P1 B11: Restart-surviving readable expired approvals (inspect, dismiss, or user-clicked turn rerun).
  app.get('/api/conversations/:id/expired-approvals', (c) => {
    const id = c.req.param('id');
    if (!store.get(id)) throw new HttpError(404, t().conversationNotFound);
    return c.json({ expiredApprovals: store.expiredApprovals([id]) });
  });
  app.post('/api/conversations/:id/expired-approvals/:approvalId/dismiss', (c) => {
    const id = c.req.param('id');
    const approvalId = c.req.param('approvalId');
    const rec = store.expiredApproval(approvalId);
    if (!rec || rec.conversationId !== id) throw new HttpError(404, t().messageNotFound);
    store.dismissExpiredApproval(approvalId);
    return c.json({ expiredApprovals: store.expiredApprovals([id]) });
  });
  app.post('/api/conversations/:id/expired-approvals/:approvalId/rerun', async (c) => {
    const id = c.req.param('id');
    const approvalId = c.req.param('approvalId');
    await orchestrator.rerunExpiredApproval(id, approvalId);
    return c.json({ ok: true, expiredApprovals: store.expiredApprovals([id]) });
  });

  // Only the signed-in browser can download an original from the project it belongs to.
  app.get('/api/groups/:id/task/attachments/:attachmentId', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const [file] = store.storedFileData('project', group.id, c.req.param('attachmentId'));
    if (!file) throw new HttpError(404, t().attachmentNotFound);
    const headers = {
      'Content-Type': file.files ? 'application/zip' : 'application/octet-stream',
      'Content-Disposition': contentDisposition('attachment', file.files ? `${file.name}.zip` : file.name),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'no-store',
    };
    if (!file.files)
      return new Response(new Uint8Array(file.bytes.buffer as ArrayBuffer, file.bytes.byteOffset, file.bytes.byteLength), {
        status: 200,
        headers,
      });
    const entries = file.files.map((f) => ({
      name: `${file.name}/${f.path}`,
      mtime: group.task!.since,
      source: () => Readable.from([f.bytes]),
    }));
    return new Response(Readable.toWeb(Readable.from(zipStream(entries))) as ReadableStream, { headers });
  });

  // The folder New project suggests for a project named `name`: in the default folder, or beside the
  // repository the default folder is in (a project's folder is a repository's own top folder), never one there.
  app.get('/api/project-folder', async (c) => {
    const safe =
      (c.req.query('name') ?? '')
        .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
        .replace(/^[.\s-]+|[.\s-]+$/g, '')
        .slice(0, 80) || 'project';
    const base = settings.defaultCwd;
    const repo = await repoRoot(base).catch(() => null);
    const parent = repo ? dirname(repo) : base;
    let path = join(parent, safe);
    for (let n = 2; existsSync(path) && n < 100; n++) path = join(parent, `${safe}-${n}`);
    return c.json({ path });
  });

  // The lead agent plans the project's chats in the background (`mode`: `review`, for the user's review on the
  // board, or `auto`, its chats started once planned; `request`: what the user asks of the plan, on Plan again).
  app.post('/api/groups/:id/task/plan', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ mode?: unknown; request?: unknown }>(c);
    if (b.mode !== 'review' && b.mode !== 'auto') throw new HttpError(400, t().invalidField('mode'));
    const request = b.request === undefined ? '' : taskText(b.request, 'request', REVISE_REQUEST_MAX);
    orchestrator.planProject(group.id, b.mode, request);
    return c.json(orchestrator.taskBoard(group.id));
  });

  // Starts the plan's chats the user kept (including edits); the receipt also handles a lost response.
  app.post('/api/groups/:id/task/plan/start', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ threads?: unknown; version?: unknown }>(c);
    if (b.version !== undefined && (typeof b.version !== 'string' || !b.version)) throw new HttpError(400, t().invalidField('version'));
    const liveLimits = settings.limits();
    const priorThreads = store.taskPlan(group.id)?.threads?.length ?? 0;
    let threads: PlannedThread[];
    try {
      threads = plannedThreads(b.threads, [], {
        maxThreads: Math.max(liveLimits.projectPlanMaxThreads, priorThreads),
        maxDepends: liveLimits.projectMaxDependsOn,
      });
    } catch {
      throw new HttpError(400, t().invalidField('threads'));
    }
    const ids = await orchestrator.startPlannedThreads(group.id, threads, false, b.version);
    return c.json({ ids });
  });

  // Changes one chat of the proposed plan as the user wrote it (the board's pencil): `version`, the plan the page
  // shows (409 once it changed, started or is starting); the chat's title, what it handles, its first message and
  // the titles of the plan's chats it depends on; `renameMentions`, its old title in the others' words follows it.
  app.put('/api/groups/:id/task/plan/threads/:index', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const index = c.req.param('index');
    if (!/^\d{1,2}$/.test(index)) throw new HttpError(400, t().invalidField('index'));
    const b = await body<{
      version?: unknown;
      title?: unknown;
      purpose?: unknown;
      message?: unknown;
      dependsOn?: unknown;
      renameMentions?: unknown;
    }>(c);
    if (typeof b.version !== 'string' || !b.version) throw new HttpError(400, t().invalidField('version'));
    const liveLimits = settings.limits();
    const maxPlanDepends = Math.max(
      liveLimits.projectPlanMaxThreads,
      liveLimits.projectMaxDependsOn,
      store.taskPlan(group.id)?.threads?.length ?? 0,
    );
    const dependsOn = b.dependsOn ?? [];
    if (
      !Array.isArray(dependsOn) ||
      dependsOn.length > maxPlanDepends ||
      !dependsOn.every((title) => typeof title === 'string' && [...title].length <= PROJECT_PLAN_LIMITS.title)
    ) {
      throw new HttpError(400, t().invalidField('dependsOn'));
    }
    if (b.renameMentions !== undefined && typeof b.renameMentions !== 'boolean')
      throw new HttpError(400, t().invalidField('renameMentions'));
    // Counted by characters (code points), as a plan's chats are cut (`plannedThreads()`): a title the lead member
    // wrote with emoji at the limit is saved again as it is.
    const text = {
      title: taskText(b.title, 'title', Infinity, true),
      purpose: taskText(b.purpose, 'purpose', Infinity),
      message: taskText(b.message, 'message', Infinity, true),
    };
    const limits = { title: PROJECT_PLAN_LIMITS.title, purpose: TASK_LIMITS.purposeChars, message: PROJECT_PLAN_LIMITS.message };
    for (const field of ['title', 'purpose', 'message'] as const)
      if ([...text[field]].length > limits[field]) throw new HttpError(400, t().taskTooLong(limits[field]));
    orchestrator.editProjectPlan(group.id, b.version, Number(index), {
      ...text,
      dependsOn: dependsOn as string[],
      renameMentions: b.renameMentions === true,
    });
    return c.json(orchestrator.taskBoard(group.id));
  });

  // Sets the plan aside: stopped while it is being made.
  app.delete('/api/groups/:id/task/plan', (c) => {
    orchestrator.dropProjectPlan(getTaskGroup(c.req.param('id')).id);
    return c.json({ ok: true });
  });

  // Reads the saved lossless requirements brief (`project-brief.md`) for a project, when present.
  app.get('/api/groups/:id/task/brief', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    return c.json({ brief: store.projectBriefText(group.id) ?? '' });
  });

  // Starts a read-only 1-on-1 requirements-clarification chat with the lead member inside the project.
  app.post('/api/groups/:id/task/clarify', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ fromPlan?: unknown }>(c);
    if (b.fromPlan !== undefined && typeof b.fromPlan !== 'boolean') throw new HttpError(400, t().invalidField('fromPlan'));
    const chat = await orchestrator.startProjectClarification(group.id, { fromPlan: b.fromPlan === true });
    return c.json({ conversationId: chat.id }, 201);
  });

  // Starts (or reuses an in-flight) read-only background synthesis of a clarification chat into a refined
  // project goal and lossless brief. Never writes project state; only the user's explicit save (`PUT /api/groups/:id/task`) writes them.
  app.post('/api/groups/:id/task/clarify/synthesize', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ conversationId?: unknown; force?: unknown }>(c);
    if (typeof b.conversationId !== 'string' || !b.conversationId.trim()) throw new HttpError(400, t().invalidField('conversationId'));
    if (b.force !== undefined && typeof b.force !== 'boolean') throw new HttpError(400, t().invalidField('force'));
    const synthesis = await orchestrator.startProjectBriefSynthesis(group.id, b.conversationId.trim(), { force: b.force === true });
    return c.json(synthesis);
  });

  // Reads the persisted background brief synthesis state (`synthesizing`, `ready`, or `failed`) for a discovery chat.
  app.get('/api/groups/:id/task/clarify/synthesize', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const convId = c.req.query('conversationId')?.trim() ?? '';
    if (!convId) throw new HttpError(400, t().invalidField('conversationId'));
    const conv = store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    if (store.groupOf(convId) !== group.id) throw new HttpError(400, t().projectBriefWrongGroup);
    return c.json({ synthesis: store.briefSynthesis(convId) ?? null });
  });

  // Explicitly stops an in-flight background synthesis or discards its stored draft/error.
  app.delete('/api/groups/:id/task/clarify/synthesize', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const convId = c.req.query('conversationId')?.trim() ?? '';
    if (!convId) throw new HttpError(400, t().invalidField('conversationId'));
    orchestrator.cancelProjectBriefSynthesis(group.id, convId);
    return c.json({ ok: true });
  });

  app.post('/api/groups/:id/task/adjustments', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ request?: unknown; version?: unknown; initial?: unknown; briefUpdated?: unknown }>(c);
    if (b.version !== null && (typeof b.version !== 'string' || !b.version)) throw new HttpError(400, t().invalidField('version'));
    if (b.initial !== undefined && typeof b.initial !== 'boolean') throw new HttpError(400, t().invalidField('initial'));
    if (b.briefUpdated !== undefined && typeof b.briefUpdated !== 'boolean') {
      throw new HttpError(400, t().invalidField('briefUpdated'));
    }
    const request = b.request === undefined ? '' : taskText(b.request, 'request', REVISE_REQUEST_MAX);
    orchestrator.adjustments.request(group.id, request, b.version, b.initial === true, {
      briefUpdated: b.briefUpdated === true,
    });
    return c.json(orchestrator.taskBoard(group.id));
  });

  app.put('/api/groups/:id/task/adjustments/:itemId', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const itemId = c.req.param('itemId');
    if (!itemId) throw new HttpError(400, t().invalidField('itemId'));
    const b = await body<{
      version?: unknown;
      title?: unknown;
      purpose?: unknown;
      message?: unknown;
      goal?: unknown;
      brief?: unknown;
      dependsOn?: unknown;
      renameMentions?: unknown;
    }>(c);
    if (typeof b.version !== 'string' || !b.version) throw new HttpError(400, t().invalidField('version'));
    if (b.renameMentions !== undefined && typeof b.renameMentions !== 'boolean') {
      throw new HttpError(400, t().invalidField('renameMentions'));
    }
    let dependsOn: string[] | undefined;
    if (b.dependsOn !== undefined) {
      const maxDepends = settings.limits().projectMaxDependsOn;
      if (
        !Array.isArray(b.dependsOn) ||
        b.dependsOn.length > maxDepends ||
        !b.dependsOn.every((title) => typeof title === 'string' && [...title].length <= CHAT_TITLE_CHARS)
      ) {
        throw new HttpError(400, t().invalidField('dependsOn'));
      }
      dependsOn = b.dependsOn as string[];
    }
    const title = b.title === undefined ? undefined : taskText(b.title, 'title', Infinity);
    const purpose = b.purpose === undefined ? undefined : taskText(b.purpose, 'purpose', Infinity);
    const message = b.message === undefined ? undefined : taskText(b.message, 'message', Infinity);
    const goal = b.goal === undefined ? undefined : taskText(b.goal, 'goal', TASK_LIMITS.goalChars);
    const brief = b.brief === undefined ? undefined : taskText(b.brief, 'brief', PROJECT_BRIEF_LIMITS.briefChars);
    if (title !== undefined && [...title].length > PROJECT_PLAN_LIMITS.title) {
      throw new HttpError(400, t().taskTooLong(PROJECT_PLAN_LIMITS.title));
    }
    if (purpose !== undefined && [...purpose].length > TASK_LIMITS.purposeChars) {
      throw new HttpError(400, t().taskTooLong(TASK_LIMITS.purposeChars));
    }
    const maxMessage = Math.max(PROJECT_PLAN_LIMITS.message, TASK_LIMITS.messageChars);
    if (message !== undefined && [...message].length > maxMessage) {
      throw new HttpError(400, t().taskTooLong(maxMessage));
    }
    orchestrator.adjustments.edit(group.id, b.version, itemId, {
      ...(title !== undefined ? { title } : {}),
      ...(purpose !== undefined ? { purpose } : {}),
      ...(message !== undefined ? { message } : {}),
      ...(goal !== undefined ? { goal } : {}),
      ...(brief !== undefined ? { brief } : {}),
      ...(dependsOn !== undefined ? { dependsOn } : {}),
      ...(b.renameMentions !== undefined ? { renameMentions: b.renameMentions } : {}),
    });
    return c.json(orchestrator.taskBoard(group.id));
  });

  app.post('/api/groups/:id/task/adjustments/apply', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ version?: unknown; ids?: unknown }>(c);
    if (typeof b.version !== 'string' || !b.version) throw new HttpError(400, t().invalidField('version'));
    const maxItems = Math.max(
      settings.limits().projectAdjustmentLimit,
      ADJUSTMENT_LIMIT,
      store.storedAdjustments(group.id)?.items?.length ?? 0,
    );
    if (
      !Array.isArray(b.ids) ||
      !b.ids.length ||
      b.ids.length > maxItems ||
      !b.ids.every((i) => typeof i === 'string' && i) ||
      new Set(b.ids).size !== b.ids.length
    )
      throw new HttpError(400, t().invalidField('ids'));
    return c.json({ ids: await orchestrator.adjustments.apply(group.id, b.version, b.ids) });
  });

  app.delete('/api/groups/:id/task/adjustments', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const version = c.req.query('version');
    if (!version) throw new HttpError(400, t().invalidField('version'));
    orchestrator.adjustments.dismiss(group.id, version);
    return c.json({ ok: true });
  });

  app.post('/api/groups/:id/task/cards', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ title?: unknown; notes?: unknown; status?: unknown; threadId?: unknown }>(c);
    const maxCards = settings.limits().projectMaxCards;
    const card = store.addTaskCard(
      group.id,
      {
        title: taskText(b.title, 'title', TASK_LIMITS.cardTitleChars, true),
        notes: taskText(b.notes, 'notes', TASK_LIMITS.cardNotesChars) || undefined,
        status: b.status === undefined ? 'todo' : cardStatus(b.status),
        threadId: threadOf(store, group.id, b.threadId, 'threadId') ?? undefined,
        author: { kind: 'user' },
      },
      Date.now(),
      maxCards,
    );
    if (!card) throw new HttpError(409, t().taskBoardFull(maxCards));
    return c.json(card);
  });

  app.patch('/api/groups/:id/task/cards/:cardId', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const cardId = c.req.param('cardId');
    const b = await body<{ title?: unknown; notes?: unknown; status?: unknown; threadId?: unknown; approve?: unknown }>(c);
    if (b.approve !== undefined && typeof b.approve !== 'boolean') throw new HttpError(400, t().invalidField('approve'));
    const existing = store.taskCard(group.id, cardId);
    if (!existing) throw new HttpError(404, t().taskCardNotFound);
    const nextStatus = b.status !== undefined ? cardStatus(b.status) : existing.status;
    if (b.approve === true && nextStatus !== 'done') throw new HttpError(400, t().invalidField('approve'));
    const evidence =
      b.approve === true
        ? {
            kind: 'approved' as const,
            ...(existing.evidence?.ref ? { ref: existing.evidence.ref } : {}),
            ...(existing.evidence?.checkPassed ? { checkPassed: true } : {}),
            summary: 'Approved by user',
            verifiedAt: Date.now(),
            verifiedBy: 'user',
          }
        : undefined;
    const card = store.updateTaskCard(
      group.id,
      cardId,
      {
        ...(b.title !== undefined ? { title: taskText(b.title, 'title', TASK_LIMITS.cardTitleChars, true) } : {}),
        ...(b.notes !== undefined ? { notes: taskText(b.notes, 'notes', TASK_LIMITS.cardNotesChars) } : {}),
        ...(b.status !== undefined ? { status: nextStatus } : {}),
        ...(b.threadId !== undefined ? { threadId: threadOf(store, group.id, b.threadId, 'threadId') } : {}),
        ...(evidence ? { evidence } : {}),
      },
      Date.now(),
      'user',
      'user',
    );
    if (!card) throw new HttpError(404, t().taskCardNotFound);
    return c.json(card);
  });

  app.delete('/api/groups/:id/task/cards/:cardId', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    if (!store.deleteTaskCard(group.id, c.req.param('cardId'))) throw new HttpError(404, t().taskCardNotFound);
    return c.json({ ok: true });
  });

  // The search uses this history when the board preview reaches its message limit.
  app.get('/api/groups/:id/task/messages', (c) => c.json(store.taskMessages(getTaskGroup(c.req.param('id')).id, 'all')));

  // A person sends to project tasks. Only a member can address the project user; lead questions go via /task/ask.
  app.post('/api/groups/:id/task/messages', async (c) => {
    const b = await body<{ text?: unknown; to?: unknown; toUser?: unknown; toLead?: unknown }>(c);
    const group = getTaskGroup(c.req.param('id'));
    if (b.toUser !== undefined && b.toUser !== false) throw new HttpError(400, t().invalidField('toUser'));
    if (b.toLead !== undefined && b.toLead !== false) throw new HttpError(400, t().invalidField('toLead'));
    const text = taskText(b.text, 'text', TASK_LIMITS.messageChars, true);
    const to = threadOf(store, group.id, b.to, 'to');
    const target = to ? store.taskThreads(group.id).find((th) => th.id === to) : undefined;
    if (target?.role === 'discovery') throw new HttpError(400, t().invalidField('to'));
    const title = target?.title;
    const sent = store.addTaskMessage(group.id, {
      text,
      ...(to ? { to: { threadId: to, title: title! } } : {}),
    });
    // Sent to a chat by name, it starts that chat's turn when its team is not at work; to every chat, it
    // waits for each one's next turn (`composerSubmitWakesTask()`).
    if (composerSubmitWakesTask(messageTargetKind(to ?? ''), Boolean(to))) orchestrator.wakeThread(to!);
    return c.json(sent);
  });

  // Read-only background Q&A against the whole project via the lead member: never wakes execution tasks.
  app.post('/api/groups/:id/task/ask', async (c) => {
    const b = await body<{ question?: unknown; threadId?: unknown; attachments?: AttachmentUpload[] }>(c);
    const group = getTaskGroup(c.req.param('id'));
    const question = taskText(b.question, 'question', PROJECT_ASK_LIMITS.questionChars, false);
    if (b.threadId !== undefined && (typeof b.threadId !== 'string' || !b.threadId.trim())) {
      throw new HttpError(400, t().invalidField('threadId'));
    }
    const threadId = typeof b.threadId === 'string' ? b.threadId.trim() : undefined;
    return c.json(orchestrator.startProjectAsk(group.id, question, threadId, b.attachments));
  });

  app.get('/api/groups/:id/task/asks/:askId', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    return c.json(orchestrator.projectAskThread(group.id, c.req.param('askId')));
  });

  app.put('/api/groups/:id/task/asks/:askId/messages/:messageId', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ question?: unknown }>(c);
    const question = taskText(b.question, 'question', PROJECT_ASK_LIMITS.questionChars, false);
    return c.json(orchestrator.editProjectAsk(group.id, c.req.param('askId'), c.req.param('messageId'), question));
  });

  app.post('/api/groups/:id/task/asks/:askId/messages/:messageId/retry', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    return c.json(orchestrator.retryProjectAsk(group.id, c.req.param('askId'), c.req.param('messageId')));
  });

  app.get('/api/groups/:id/task/asks/:askId/attachments/:attachmentId', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const askId = c.req.param('askId');
    const part = store.projectAskAttachment(group.id, askId, c.req.param('attachmentId'));
    if (!part) throw new HttpError(404, t().attachmentNotFound);
    return serveAttachment(c, projectAskAttachmentsDir(group.id, askId), projectAskAttachmentPath(group.id, askId, part), part);
  });

  app.get('/api/groups/:id/task/asks/:askId/events', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const askId = c.req.param('askId');
    // Validate project & thread ownership before opening the SSE stream (404 on missing/cross-project).
    orchestrator.projectAskThread(group.id, askId);
    const SSE_MAX_QUEUE_BYTES = 2 * 1024 * 1024;
    const SSE_MAX_QUEUE_EVENTS = 500;
    const res = streamSSE(c, async (stream) => {
      let closed = false;
      let wake: (() => void) | undefined;
      const queue: string[] = [];
      let queuedBytes = 0;
      const notify = () => {
        const w = wake;
        wake = undefined;
        w?.();
      };
      const enqueue = (payload: string) => {
        if (closed || stream.aborted) return;
        const bytes = Buffer.byteLength(payload);
        if (queue.length > 0 && (queue.length >= SSE_MAX_QUEUE_EVENTS || queuedBytes + bytes > SSE_MAX_QUEUE_BYTES)) {
          closed = true;
          queue.length = 0;
          queuedBytes = 0;
          unsubscribe();
          stream.abort();
          notify();
          return;
        }
        queue.push(payload);
        queuedBytes += bytes;
        notify();
      };
      const unsubscribe = orchestrator.subscribeProjectAsk(
        group.id,
        askId,
        (ev) => {
          if (closed) return;
          enqueue(JSON.stringify(ev));
        },
        () => {
          closed = true;
          unsubscribe();
          notify();
        },
      );
      const unsubRevoke = watchSessionRevoke(c, () => {
        closed = true;
        unsubscribe();
        notify();
      });
      stream.onAbort(() => {
        closed = true;
        unsubscribe();
        notify();
      });
      try {
        let initialThread: ReturnType<typeof orchestrator.projectAskThread>;
        try {
          initialThread = orchestrator.projectAskThread(group.id, askId);
        } catch {
          return;
        }
        const initial = JSON.stringify({ type: 'thread', thread: initialThread });
        if (!closed && !stream.aborted) await stream.writeSSE({ data: initial });
        while (!stream.aborted && !closed) {
          if (queue.length) {
            const next = queue.shift()!;
            queuedBytes = Math.max(0, queuedBytes - Buffer.byteLength(next));
            await stream.writeSSE({ data: next });
            continue;
          }
          let timedOut = false;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              timedOut = true;
              resolve();
            }, 15_000);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          if (timedOut && !stream.aborted && !closed) {
            await stream.writeSSE({ event: 'ping', data: '' });
          }
        }
      } finally {
        closed = true;
        unsubscribe();
        unsubRevoke();
        notify();
      }
    });
    res.headers.set('cache-control', 'no-store');
    return res;
  });

  app.post('/api/groups/:id/task/asks/:askId/stop', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    return c.json(orchestrator.stopProjectAsk(group.id, c.req.param('askId')));
  });

  app.delete('/api/groups/:id/task/asks/:askId', (c) => {
    const group = getTaskGroup(c.req.param('id'));
    orchestrator.deleteProjectAsk(group.id, c.req.param('askId'));
    return c.json({ ok: true });
  });

  app.patch('/api/groups/:id/task/messages/:messageId', async (c) => {
    const b = await body<{ handled?: unknown }>(c);
    const group = getTaskGroup(c.req.param('id'));
    if (b.handled !== true) throw new HttpError(400, t().invalidField('handled'));
    if (!store.handleTaskMessage(group.id, c.req.param('messageId'))) throw new HttpError(404, t().taskUserMessageNotFound);
    return c.json({ ok: true });
  });

  // --- Notifications ---------------------------------------------------------------

  /** Whether this server sends push notifications: the key browsers subscribe with, or why not. */
  app.get('/api/push', (c) => c.json(push ? push.status() : { error: t().pushUnavailable('') }));

  /** Keeps this browser's push subscription and which alerts it wants, in the request's language. */
  app.put('/api/push/subscription', async (c) => {
    if (!push) throw new HttpError(503, t().pushUnavailable(''));
    const { subscription, prefs } = validatePushSubscription(await body<unknown>(c));
    let kept: ReturnType<PushService['subscribe']>;
    try {
      kept = push.subscribe(sessions.get(c.req.raw), subscription, prefs, currentLang());
    } catch (err) {
      throw new HttpError(503, (err as Error).message);
    }
    if (kept === 'taken') throw new HttpError(409, t().pushTaken, PUSH_TAKEN);
    if (kept === 'gone') throw new HttpError(409, t().pushGone, PUSH_GONE);
    return c.json({ ok: true });
  });

  /** Removes this browser's push subscription (only its own). */
  app.delete('/api/push/subscription', async (c) => {
    const { endpoint } = await body<{ endpoint?: unknown }>(c);
    if (push && typeof endpoint === 'string') push.unsubscribe(sessions.get(c.req.raw), endpoint);
    return c.json({ ok: true });
  });

  /** Sends this browser a test notification through its push service. */
  app.post('/api/push/test', async (c) => {
    const { endpoint } = await body<{ endpoint?: unknown }>(c);
    const sub = push && typeof endpoint === 'string' ? push.subscription(sessions.get(c.req.raw), endpoint) : undefined;
    if (!push || !sub) throw new HttpError(404, t().pushNotSubscribed);
    if ((await push.push(sub, testPayload(sub), { urgency: 'high', ttl: 60 })) !== 'sent') throw new HttpError(502, t().pushTestFailed);
    return c.json({ ok: true });
  });

  // The inbox (the sidebar's bell): every alert the team gave, kept by the server (`inbox.ts`), the
  // same for every signed-in browser.

  /** Every notification kept, the newest first. */
  app.get('/api/notifications', (c) => c.json(store.notifications()));

  /** How many items are in each inbox tab (Needs attention, unread Notifications, Suggestions) and where: asked with each poll. */
  app.get('/api/notifications/summary', (c) => {
    const { waiting, count: suggestionsCount } = orchestrator.suggestions.inboxSummaryWithCount();
    const waitingProactive = proactive?.inboxSummary();
    const attention = orchestrator.attentionDigest({ kind: 'all' });
    const attentionCount = attention.items.length + attention.truncated;
    return c.json({
      ...store.notificationSummary(),
      ...(attentionCount > 0 ? { attentionCount } : {}),
      ...(waiting ? { suggestions: waiting } : {}),
      ...(suggestionsCount > 0 ? { suggestionsCount } : {}),
      ...(waitingProactive ? { proactive: waitingProactive } : {}),
    });
  });

  /**
   * Marks notifications read: `{ ids }`, `{ conversationId }` (its chat was opened), `{ groupId }` (its project
   * was opened), `{ workspaceAsk: true }` (global Ask Lead panel was opened), or `{ all: true }` (all notifications).
   * Suggestions and proactive items are marked seen separately when the Suggestions tab is viewed.
   */
  app.post('/api/notifications/read', async (c) => {
    const which = validateInboxRead(await body<unknown>(c));
    const read = store.readNotifications(which);
    return c.json({ read });
  });

  /** Removes every notification. */
  app.delete('/api/notifications', (c) => {
    store.clearNotifications();
    return c.json({ ok: true });
  });

  /** The page went to the background (or came back): push notifications held for this browser go now. */
  app.post('/api/push/presence', async (c) => {
    const { visible, page } = await body<{ visible?: unknown; page?: unknown }>(c);
    alerts?.seen(sessions.get(c.req.raw), typeof page === 'string' ? page : undefined, visible === true);
    return c.json({ ok: true });
  });

  // --- Conversations ---------------------------------------------------------------

  // `page`: the asking page's own id; `visible=1`: it is in front, and tells this browser itself when
  // agents finish or need the user (no push notification is sent to it meanwhile, `alerts.ts`).
  app.get('/api/conversations', (c) => {
    const page = c.req.query('page');
    const visible = c.req.query('visible') === '1';
    if (page !== undefined || visible) alerts?.seen(sessions.get(c.req.raw), page, visible);
    return c.json(
      store.list(
        (id) => orchestrator.isRunning(id),
        (id) => orchestrator.isWaiting(id),
        (id) => orchestrator.isSorting(id),
      ),
    );
  });

  // Conversations whose title or messages contain every word of `q`.
  app.get('/api/search', (c) => c.json(store.search(c.req.query('q') ?? '')));

  // Global read-only background Q&A against the entire Harness Relay workspace via the lead member:
  // never touches host files, mutates workspace state, or wakes any chat, automation, or project task.
  app.get('/api/workspace/asks', (c) => c.json(orchestrator.workspaceAskThreads()));

  app.get('/api/workspace/asks/:askId', (c) => c.json(orchestrator.workspaceAskThread(c.req.param('askId'))));

  app.get('/api/workspace/ask', (c) => c.json(orchestrator.workspaceAskThread()));

  app.get('/api/coaching', (c) => {
    const rawConvId = c.req.query('conversationId')?.trim();
    const convId = rawConvId && rawConvId.length <= 128 ? rawConvId : undefined;
    return c.json(buildCoachingSnapshot(settings.coachingMode, store.coachingSignals(convId)));
  });

  const streamWorkspaceAskEvents = (c: Parameters<typeof streamSSE>[0], threadId?: string) => {
    if (threadId !== undefined) orchestrator.workspaceAskThread(threadId);
    const SSE_MAX_QUEUE_BYTES = 2 * 1024 * 1024;
    const SSE_MAX_QUEUE_EVENTS = 500;
    const res = streamSSE(c, async (stream) => {
      let closed = false;
      let wake: (() => void) | undefined;
      const queue: string[] = [];
      let queuedBytes = 0;
      const notify = () => {
        const w = wake;
        wake = undefined;
        w?.();
      };
      const enqueue = (payload: string) => {
        if (closed || stream.aborted) return;
        const bytes = Buffer.byteLength(payload);
        if (queue.length > 0 && (queue.length >= SSE_MAX_QUEUE_EVENTS || queuedBytes + bytes > SSE_MAX_QUEUE_BYTES)) {
          closed = true;
          queue.length = 0;
          queuedBytes = 0;
          unsubscribe();
          stream.abort();
          notify();
          return;
        }
        queue.push(payload);
        queuedBytes += bytes;
        notify();
      };
      const unsubscribe = orchestrator.subscribeWorkspaceAsk(
        (ev) => {
          if (closed) return;
          enqueue(JSON.stringify(ev));
        },
        {
          ...(threadId !== undefined ? { threadId } : {}),
          onClose: () => {
            closed = true;
            unsubscribe();
            notify();
          },
        },
      );
      const unsubRevoke = watchSessionRevoke(c, () => {
        closed = true;
        unsubscribe();
        notify();
      });
      stream.onAbort(() => {
        closed = true;
        unsubscribe();
        notify();
      });
      try {
        let initialThread: ReturnType<typeof orchestrator.workspaceAskThread>;
        try {
          initialThread = orchestrator.workspaceAskThread(threadId);
        } catch {
          return;
        }
        const initial = JSON.stringify({ type: 'thread', thread: initialThread });
        if (!closed && !stream.aborted) await stream.writeSSE({ data: initial });
        const initialThreads = JSON.stringify({ type: 'threads', threads: orchestrator.workspaceAskThreads() });
        if (!closed && !stream.aborted) await stream.writeSSE({ data: initialThreads });
        while (!stream.aborted && !closed) {
          if (queue.length) {
            const next = queue.shift()!;
            queuedBytes = Math.max(0, queuedBytes - Buffer.byteLength(next));
            await stream.writeSSE({ data: next });
            continue;
          }
          let timedOut = false;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              timedOut = true;
              resolve();
            }, 15_000);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          if (timedOut && !stream.aborted && !closed) {
            await stream.writeSSE({ event: 'ping', data: '' });
          }
        }
      } finally {
        closed = true;
        unsubscribe();
        unsubRevoke();
        notify();
      }
    });
    res.headers.set('cache-control', 'no-store');
    return res;
  };

  app.get('/api/workspace/ask/events', (c) => streamWorkspaceAskEvents(c));

  app.get('/api/workspace/asks/:askId/events', (c) => streamWorkspaceAskEvents(c, c.req.param('askId')));

  app.post('/api/workspace/ask', async (c) => {
    const b = await body<{ question?: unknown; threadId?: unknown; attachments?: AttachmentUpload[]; coachingStage?: unknown }>(c);
    const question = taskText(b.question, 'question', WORKSPACE_ASK_LIMITS.questionChars, false);
    if (b.threadId !== undefined && (typeof b.threadId !== 'string' || !b.threadId.trim())) {
      throw new HttpError(400, t().invalidField('threadId'));
    }
    const threadId = typeof b.threadId === 'string' ? b.threadId.trim() : undefined;
    const stage =
      b.coachingStage === undefined || b.coachingStage === null
        ? undefined
        : isCoachingStage(b.coachingStage)
          ? b.coachingStage
          : (() => {
              throw new HttpError(400, t().invalidField('coachingStage'));
            })();
    const v = voice.status();
    return c.json(orchestrator.startWorkspaceAsk(question, { mode: v.mode, ready: v.ready }, b.attachments, stage, threadId));
  });

  app.put('/api/workspace/asks/:askId/messages/:messageId', async (c) => {
    const b = await body<{ question?: unknown }>(c);
    const question = taskText(b.question, 'question', WORKSPACE_ASK_LIMITS.questionChars, false);
    const v = voice.status();
    return c.json(
      orchestrator.editWorkspaceAsk(c.req.param('messageId'), question, { mode: v.mode, ready: v.ready }, c.req.param('askId')),
    );
  });

  app.put('/api/workspace/ask/messages/:messageId', async (c) => {
    const b = await body<{ question?: unknown }>(c);
    const question = taskText(b.question, 'question', WORKSPACE_ASK_LIMITS.questionChars, false);
    const v = voice.status();
    return c.json(orchestrator.editWorkspaceAsk(c.req.param('messageId'), question, { mode: v.mode, ready: v.ready }));
  });

  app.post('/api/workspace/asks/:askId/messages/:messageId/retry', (c) => {
    const v = voice.status();
    return c.json(orchestrator.retryWorkspaceAsk(c.req.param('messageId'), { mode: v.mode, ready: v.ready }, c.req.param('askId')));
  });

  app.post('/api/workspace/ask/messages/:messageId/retry', (c) => {
    const v = voice.status();
    return c.json(orchestrator.retryWorkspaceAsk(c.req.param('messageId'), { mode: v.mode, ready: v.ready }));
  });

  app.get('/api/workspace/ask/attachments/:attachmentId', async (c) => {
    const part = store.workspaceAskAttachment(c.req.param('attachmentId'));
    if (!part) throw new HttpError(404, t().attachmentNotFound);
    return serveAttachment(c, workspaceAskAttachmentsDir(), workspaceAskAttachmentPath(part), part);
  });

  app.post('/api/workspace/asks/:askId/stop', (c) => c.json(orchestrator.stopWorkspaceAsk(c.req.param('askId'))));

  app.post('/api/workspace/ask/stop', (c) => c.json(orchestrator.stopWorkspaceAsk()));

  app.delete('/api/workspace/asks/:askId', (c) => {
    orchestrator.deleteWorkspaceAsk(c.req.param('askId'));
    return c.json({ ok: true });
  });

  app.delete('/api/workspace/ask', (c) => c.json(orchestrator.clearWorkspaceAsk()));

  // The working directories the working directory box offers: the default one, then the conversations'
  // own, the most recently used first; only folders that still exist.
  app.get('/api/cwds', async (c) => {
    // As a new conversation reads them (`~` expanded), so they are the folders conversations get by default.
    const defaults = cwdsOf(defaultCwds()).map(expandPath);
    // Each folder once, also when spelled in another case where the filesystem ignores case.
    const seen = new Set<string>();
    const paths = [...defaults, ...store.listCwds()].filter((p) => {
      const key = foldCase(resolve(p));
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const isDir = await Promise.all(
      paths.map((p) =>
        stat(p).then(
          (s) => s.isDirectory(),
          () => false,
        ),
      ),
    );
    const dirs = paths.filter((_, i) => isDir[i]).map((path) => (defaults.includes(path) ? { path, default: true as const } : { path }));
    return c.json({ home: homedir(), dirs, ...(canPick(c) ? { pick: true as const } : {}) } satisfies WorkingDirectories);
  });

  /**
   * Whether the folder dialog can be opened for this request: the browser runs on this computer (it
   * asks by a loopback name; through `tailscale serve` it asks by the tailnet's, from a phone, say,
   * which would never see a dialog opened here), and this computer has one.
   */
  const canPick = (c: Context) => LOCAL_HOST.test(c.req.header('host') ?? '') && folderPicker.available();
  /** A folder dialog is open: one at a time, so a second click does not hide a second one behind it. */
  let picking = false;

  // Opens this computer's own folder dialog at `start` (a path in the box, or the nearest folder of it
  // that exists; the default working directory when empty) and answers with the folders chosen (more
  // than one where the dialog lets the user pick several), none when cancelled. The system's dialog
  // closes when the request does; Windows' own, which the desktop app opens for a server in WSL2
  // (`parentFolderPicker`), stays open until the user closes it, and the app answers a second ask
  // meanwhile with no folder.
  app.post('/api/cwds/pick', async (c) => {
    const { start } = await body<{ start?: unknown }>(c);
    if (!LOCAL_HOST.test(c.req.header('host') ?? '')) throw new HttpError(403, t().pickFolderNotHere);
    if (!folderPicker.available()) throw new HttpError(503, t().pickFolderMissing);
    if (picking) throw new HttpError(409, t().pickFolderBusy);
    const from = typeof start === 'string' && start.trim() ? start : settings.defaultCwd;
    picking = true;
    try {
      const paths = await folderPicker.pick({
        title: t().pickFolderTitle,
        start: existingFolder(expandPath(from)),
        signal: c.req.raw.signal,
      });
      return c.json({ paths } satisfies PickedFolders);
    } catch (err) {
      throw new HttpError(502, t().pickFolderFailed((err as Error).message));
    } finally {
      picking = false;
    }
  });

  // Concurrent deliveries of one request wait for its first response. After a restart the
  // receipt lives with the message (or queue entry), including its original queued result.
  const submitting = new Map<string, { digest: string; done: Promise<unknown> }>();
  async function submitTask<T>(
    scope: string,
    id: unknown,
    payload: unknown,
    perform: (request?: TaskRequest, receipt?: ReturnType<Store['taskReceipt']>) => Promise<T>,
  ): Promise<T> {
    if (id === undefined) return perform();
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw new HttpError(400, t().invalidField('requestId'));
    const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const request = { scope, id, digest };
    const key = scope + '/' + id;
    const waiting = submitting.get(key);
    if (waiting) {
      if (waiting.digest !== digest) throw new HttpError(409, t().invalidField('requestId'));
      // The route is part of the key, so these two responses have the same type.
      return (await waiting.done) as T;
    }
    const receipt = store.taskReceipt(request);
    if (receipt && receipt.digest !== digest) {
      throw new HttpError(409, t().invalidField('requestId'));
    }
    const done = perform(request, receipt);
    submitting.set(key, { digest, done });
    try {
      return await done;
    } finally {
      submitting.delete(key);
    }
  }

  /**
   * Save a new conversation and set up its working directory; one that cannot be set up is not kept. Its first
   * message may carry skills picked in New chat (`first.skills`): one goes to its member alone, now, the chat's
   * team of one, with no team designed; several to the team the lead member designs for them. Refused (409), the
   * chat is not kept either.
   */
  async function newConversation(
    conv: Conversation,
    first?: { text: string; attachments?: AttachmentUpload[]; skills?: SkillRequest[] },
    request?: TaskRequest,
    resume = false,
    groupId?: string,
    dependsOn?: readonly string[],
    waitForDepends = false,
  ): Promise<void> {
    let deferredOpening = false;
    if (!resume) {
      if (groupId && orchestrator.isUpdatingProjectFolders(groupId)) throw new HttpError(409, t().projectFoldersBusy);
      store.create(conv, request);
      // Started in a group or a project (its board's New chat): in it before its first turn, which then knows
      // the project and the tasks it depends on. No warning: a new chat holds nothing to share yet. In a project
      // with a folder, it works in the project's folder, its team in its own worktree of it.
      if (groupId) {
        store.moveToGroup(conv.id, groupId);
        // Those still execution tasks in the project now that it is (one may have left while this one was made).
        const discoveryIds = new Set(
          store
            .taskThreads(groupId)
            .filter((th) => th.role === 'discovery')
            .map((th) => th.id),
        );
        const still = dependsOn?.filter((on) => store.groupOf(on) === groupId && !discoveryIds.has(on));
        if (still?.length) store.setTaskDepends(conv.id, groupId, still);
        const groupTask = store.getGroup(groupId)?.task;
        if (groupTask?.root) {
          try {
            await orchestrator.giveProjectFolder(conv.id, groupTask.root, undefined, groupTask.extraRoots ?? []);
          } catch (err) {
            store.delete(conv.id);
            throw err;
          }
          conv.settings = store.get(conv.id)!.settings;
        }
        // When the user explicitly opted to wait for unfinished dependencies, hold the text-only opening message in
        // `task_openings` (attachments/skills cannot be deferred losslessly) so it starts automatically once they finish.
        if (
          waitForDepends &&
          first &&
          !first.attachments?.length &&
          !first.skills?.length &&
          still?.length &&
          orchestrator.hasUnfinishedDepends(groupId, conv.id)
        ) {
          // Derive an initial title from the opening message so the deferred task doesn't stay "New conversation" while held.
          if (conv.title === t().defaultTitle) {
            const derived = titleFrom(first.text);
            if (derived) {
              conv.title = derived;
              store.saveMeta(conv);
            }
          }
          store.holdTaskOpening(groupId, conv.id, first.text, false, currentLang());
          if (request) store.recordTask(request, conv.id, false);
          deferredOpening = true;
        }
      }
    }
    if (deferredOpening) return;
    // Agents that may write need a git repository; set it up now so problems surface immediately.
    try {
      // Sending the first question prepares the same workspace as opening an empty chat.
      if (first)
        await orchestrator.send(conv.id, first.text, first.attachments, false, request, first.skills ? { skills: first.skills } : {});
      else {
        await orchestrator.prepareWorkspace(conv);
        if (request) store.recordTask(request, conv.id, false);
      }
    } catch (err) {
      if (!resume && (!request || store.taskReceipt(request)?.queued == null)) store.delete(conv.id);
      throw err;
    }
  }

  const clientConv = (conv: Conversation): Conversation => {
    const view = forClient(conv);
    const statuses = orchestrator.budgetStatusesFor(conv);
    const heldOpening = orchestrator.heldOpeningInfo(conv.id);
    const briefSynthesis = store.briefSynthesis(conv.id);
    return {
      ...view,
      ...(statuses.length ? { budgetStatuses: statuses } : {}),
      ...(heldOpening ? { heldOpening } : {}),
      ...(briefSynthesis ? { briefSynthesis } : {}),
    };
  };

  app.post('/api/conversations', async (c) => {
    const { requestId, ...b } = await body<
      Partial<Conversation> & {
        requestId?: unknown;
        createCwd?: unknown;
        firstMessage?: unknown;
        attachments?: AttachmentUpload[];
        groupId?: unknown;
        dependsOn?: unknown;
        waitForDepends?: unknown;
        skills?: unknown;
      }
    >(c);
    if (b.firstMessage !== undefined && typeof b.firstMessage !== 'string') throw new HttpError(400, t().invalidField('firstMessage'));
    // Skills picked in New chat (`POST /api/new-chat/skills`' menu), each for a CLI, with a first message to send
    // (auto team): one's member becomes the chat's team of one, with no team designed; several go to the team the
    // lead member designs for them.
    const skills = validSkillRequests(b.skills);
    if (skills && (skills.some((k) => !k.provider) || b.settings?.autoTeam !== true || !b.firstMessage?.trim())) {
      throw new HttpError(400, t().skillUnavailable);
    }
    const groupId = b.groupId === undefined || b.groupId === null || b.groupId === '' ? undefined : String(b.groupId);
    if (groupId !== undefined && !store.getGroup(groupId)) throw new HttpError(404, t().groupNotFound);
    if (groupId !== undefined && orchestrator.isUpdatingProjectFolders(groupId)) throw new HttpError(409, t().projectFoldersBusy);
    // A task of a project: the project's tasks it depends on (none in another group, nor in none).
    const dependsOn = b.dependsOn === undefined ? undefined : taskDependsOn(b.dependsOn, groupId);
    const firstMessage = b.firstMessage?.trim();
    if (b.attachments !== undefined && (!Array.isArray(b.attachments) || (b.attachments.length && !firstMessage))) {
      throw new HttpError(400, t().invalidField('attachments'));
    }
    const first = firstMessage ? { text: firstMessage, attachments: b.attachments, ...(skills ? { skills } : {}) } : undefined;
    const created = await submitTask('new', requestId, { ...b, createCwd: undefined }, async (request, receipt) => {
      if (receipt) {
        const previous = getConv(receipt.conversationId);
        if (receipt.queued === null) await newConversation(previous, first, request, true);
        return previous;
      }
      const now = Date.now();
      // Auto team: the lead agent designs the team for each question, starting with the first.
      // The agents first: creating a missing working directory is a side effect.
      const agents = b.settings?.autoTeam === true ? [] : validateAgents(b.agents, getLimits().maxTeamAgents);
      assertKnownProviders(agents.map((a) => a.provider));
      assertNoPausedAssignment(agents);
      // In a project with folder(s): those folders alone, whatever folders were sent (its team works in its own worktree of each).
      const projectRoots = groupId ? projectRootsOf(store.getGroup(groupId)?.task) : [];
      const asked = projectRoots.length
        ? { ...(b.settings ?? {}), cwd: projectRoots[0], extraCwds: projectRoots.length > 1 ? projectRoots.slice(1) : undefined }
        : b.settings;
      refuseRelayFolderFirst(asked, defaultCwds());
      const s = validateSettings(asked, defaultCwds(), b.createCwd === true);
      const budget = b.budget === undefined ? undefined : validateBudget(b.budget, 'budget');
      const conv: Conversation = {
        id: randomUUID(),
        title: String(b.title ?? '').trim() || t().defaultTitle,
        createdAt: now,
        updatedAt: now,
        agents,
        settings: s,
        messages: [],
        agentState: {},
        worktrees: {},
        ...(budget ? { budget } : {}),
      };
      await newConversation(conv, first, request, false, groupId, dependsOn, b.waitForDepends === true);
      return conv;
    });
    return c.json(clientConv(created));
  });

  function scheduleFileChanges(input: unknown) {
    const { attachments, removeAttachments = [] } = input as { attachments?: unknown; removeAttachments?: unknown };
    const add = decodeAttachments(attachments);
    // Each run writes its folders out later: a name this disk refuses is said now.
    checkFolderNames(add);
    if (!Array.isArray(removeAttachments) || !removeAttachments.every((id): id is string => typeof id === 'string')) {
      throw new HttpError(400, t().invalidField('removeAttachments'));
    }
    return { add, remove: removeAttachments };
  }

  // The schedule form asks the lead agent to draft the schedule (the form's schedule and the browser's
  // time zone come along): shown in the form until the user saves it.
  app.post('/api/schedules/draft', async (c) =>
    c.json(await orchestrator.drafts.schedule(await body<Record<string, unknown>>(c), c.req.raw.signal)),
  );

  // A new schedule (New schedule in the sidebar): a conversation for it, with auto team, whose lead
  // agent designs the team for the schedule's message now. Nothing runs until the schedule sends it;
  // until the team is confirmed, a time that comes due is skipped.
  /**
   * The chosen folders that are there, for what is asked before the missing ones (`paths`, as `CWD_MISSING` names
   * them) are made: New chat's `/` menu, a new automation's skills. The first that is there stands for the working
   * directory; none, and the default ones are used.
   */
  const foldersThere = (
    chosen: { cwd?: unknown; extraCwds?: unknown },
    paths: readonly string[] = [],
  ): { cwd?: string; extraCwds?: string[] } => {
    const missing = new Set(paths);
    const extra = Array.isArray(chosen.extraCwds) ? chosen.extraCwds : [];
    const there = [chosen.cwd, ...extra].filter(
      (d): d is string => typeof d === 'string' && d.trim() !== '' && !missing.has(expandPath(d)),
    );
    const [cwd, ...rest] = there;
    return cwd ? { cwd, extraCwds: rest } : {};
  };

  app.post('/api/schedules', async (c) => {
    const b = await body<{ title?: unknown; settings?: Record<string, unknown>; createCwd?: unknown; schedule?: unknown; hook?: unknown }>(
      c,
    );
    const now = Date.now();
    // The schedule first: creating a missing working directory is a side effect.
    const { skills: picked, ...update } = validateSchedule(b.schedule, now);
    // A new chat has no fixed command of its own yet, and its lead agent designs a team for the message.
    if (update.command) throw new HttpError(400, t().invalidField('command'));
    // Its skills are for CLIs (the chat has no team yet: `POST /api/new-chat/skills`' menu).
    if (picked?.some((k) => !k.provider)) throw new HttpError(400, t().skillUnavailable);
    const files = scheduleFileChanges(b.schedule);
    // A new automation names an account that is there, on or off.
    refuseMissingTrigger(update, true);
    refuseRelayFolderFirst(b.settings, defaultCwds());
    // Its skills are checked before a missing working directory is made (a side effect), as the form's menu lists
    // them for it (`POST /api/new-chat/skills`): with the folders that are there (`foldersThere()`), else the default ones.
    const given = { ...(b.settings ?? {}), autoTeam: true };
    let s: ConversationSettings;
    try {
      s = validateSettings(given, defaultCwds(), false);
    } catch (err) {
      if (!(b.createCwd === true && err instanceof HttpError && err.code === CWD_MISSING)) throw err;
      const there = foldersThere(b.settings ?? {}, err.paths);
      s = validateSettings({ ...given, cwd: there.cwd, extraCwds: there.extraCwds }, defaultCwds(), false);
    }
    const conv: Conversation = {
      id: randomUUID(),
      title:
        String(b.title ?? '')
          .trim()
          .slice(0, 200) ||
        titleFrom(update.text) ||
        t().defaultTitle,
      createdAt: now,
      updatedAt: now,
      agents: [],
      settings: s,
      messages: [],
      agentState: {},
      worktrees: {},
    };
    refuseForeignCommand(conv, update);
    // One skill: its member is the chat's team of one, and no team is designed. Several: the lead member designs the
    // team for the message, and says who uses each.
    const skilled = picked ? await orchestrator.newScheduleSkills(conv, picked) : undefined;
    if (skilled?.sole) conv.agents = [skilled.sole];
    if (b.createCwd === true) conv.settings = validateSettings(given, defaultCwds(), true);
    const schedule: ConversationSchedule = {
      ...update,
      lang: currentLang(),
      updatedAt: now,
      ...(skilled ? { skills: skilled.skills } : {}),
    };
    const next = update.enabled ? nextRun(schedule, now) : undefined;
    if (next !== undefined) schedule.nextRunAt = next;
    await newConversation(conv);
    try {
      store.setSchedule(conv, schedule, files.add, files.remove);
      orchestrator.systemNote(conv, t().scheduleCreatedNote);
      if (!skilled?.sole && !skilled?.direct) await orchestrator.designForSchedule(conv.id);
    } catch (err) {
      await orchestrator.deleteConversation(conv.id);
      throw err;
    }
    // Sorted into the user's sidebar groups by its message, as a new chat is by its first question, and
    // named after it when the user gave it no title.
    orchestrator.sortIntoGroup(conv, update.text, !String(b.title ?? '').trim());
    // Its webhook too, when asked for (New automation's "Create a webhook too"): the token goes back this once.
    const newHook = b.hook === true ? makeHook(conv) : undefined;
    return c.json({ ...clientConv(conv), ...(newHook ? { newHook } : {}) });
  });

  app.get('/api/conversations/:id', (c) => c.json(clientConv(getConv(c.req.param('id')))));

  app.get('/api/conversations/:id/budget', (c) => {
    const conv = getConv(c.req.param('id'));
    return c.json({
      budget: conv.budget ?? null,
      usage: store.conversationUsage(conv.id),
      statuses: orchestrator.budgetStatusesFor(conv),
    });
  });

  app.patch('/api/conversations/:id', async (c) => {
    const conv = getConv(c.req.param('id'));
    // Lead review may be switched (on the team design card) while this request is read and its
    // workspace prepared: that switch came after this request, so it stands.
    const reviewBefore = Boolean(conv.settings.leadReview);
    // So may steering (its own request, while the team replies): that switch stands too.
    const steerBefore = Boolean(conv.settings.steer);
    const b = await body<Partial<Conversation> & { createCwd?: unknown; budget?: unknown }>(c);
    const hasBudget = 'budget' in b;
    const nextBudget = hasBudget ? validateBudget(b.budget, 'budget') : undefined;
    const save = () => {
      if (b.title !== undefined) conv.title = String(b.title).trim().slice(0, 200) || conv.title;
      if (hasBudget) {
        if (nextBudget) conv.budget = nextBudget;
        else delete conv.budget;
      }
      conv.updatedAt = Date.now();
      store.saveMeta(conv);
      if (hasBudget) {
        if (conv.schedule) orchestrator.clearScheduleBudgetHandBacks(conv, conv.schedule.id);
        else orchestrator.clearBudgetHandBack(conv);
      }
      orchestrator.emitConversation(conv);
      // AgentsView shows the title as the thread's name (not for a conversation being deleted).
      if (b.title !== undefined) orchestrator.trace(conv);
      return c.json(clientConv(conv));
    };
    if (!b.agents && !b.settings) return save(); // renaming and budget updates are fine while the team replies
    let confirmed = false;
    // The user acting, as this request reached the server, for their Stop: the team set by hand answers as their act
    // (`startConfirmed()`). The change itself is never refused for a Stop (`refuse` false): one pressed while it was on
    // its way calls off the start alone, which then refuses it (`refuseOutdated()`).
    const act = orchestrator.userAct(conv.id, false);
    // Reserved while the workspace is prepared, so no run starts with half-changed settings.
    const res = await orchestrator.exclusive(
      conv.id,
      t().busySettings,
      async () => {
        const agents = b.agents ? applyDiscoveryLeadEdit(conv, validateAgents(b.agents, getLimits().maxTeamAgents)) : conv.agents;
        assertKnownProviders(agents.map((a) => a.provider));
        if (b.agents) assertNoPausedAssignment(agents, conv.agents);
        // After the agents: creating a missing working directory is a side effect.
        if (b.settings) refuseRelayFolderFirst(b.settings, conv.settings);
        const next = b.settings ? validateSettings(b.settings, conv.settings, b.createCwd === true) : { ...conv.settings };
        // A project's chat works in the project's folder(s) alone (managed in Project settings): never changed per-chat.
        if (!canChangeProjectCwd(Boolean(projectFolderOf(store, conv)), cwdsOf(conv.settings), cwdsOf(next))) {
          throw new HttpError(409, t().projectCwdFixed);
        }
        refuseRelayFolder(next);
        // Edits never switch auto team on or off; a team set by hand replaces the lead agent's pending
        // design (the next question is designed again).
        if (conv.settings.autoTeam) next.autoTeam = true;
        else delete next.autoTeam;
        if (b.settings) await orchestrator.prepareWorkspace({ ...conv, settings: next });
        if (Boolean(conv.settings.leadReview) !== reviewBefore) {
          if (conv.settings.leadReview) next.leadReview = true;
          else delete next.leadReview;
        }
        if (Boolean(conv.settings.steer) !== steerBefore) {
          if (conv.settings.steer) next.steer = true;
          else delete next.steer;
        }
        const prevPermission = conv.settings.permission;
        const nextAgents = b.agents ? agents : applyConvPermissionToAgents(prevPermission, next.permission, agents);
        conv.agents = nextAgents;
        conv.settings = next;
        confirmed = orchestrator.teamSetByHand(conv, Boolean(b.agents), prevPermission);
        return save();
      },
      {
        // Once it is let go: its folders (or permission) changed, their change tracking prepared ahead of the next turn; and
        // the team set by hand answers the question its design was for, before anything else that waits (`exclusive()`).
        then: () => {
          if (b.settings) orchestrator.warmTracking(conv);
          return confirmed && orchestrator.startConfirmed(conv, false, act);
        },
      },
    );
    return res;
  });

  // Put a conversation in a sidebar group; `groupId: null` is the default group ("Other").
  // A move into or out of a task group shares (or stops sharing) the task with the chat's agents: the
  // user confirmed the warning first (`confirmTask: true`).
  app.put('/api/conversations/:id/group', async (c) => {
    const conv = getConv(c.req.param('id'));
    const b = await body<{ groupId?: unknown; confirmTask?: unknown }>(c);
    const groupId = b.groupId === null || b.groupId === undefined || b.groupId === '' ? null : String(b.groupId);
    if (groupId !== null && !store.getGroup(groupId)) throw new HttpError(404, t().groupNotFound);
    if (b.confirmTask !== true && changesTask(store, conv.id, groupId)) throw new HttpError(409, t().taskMoveUnconfirmed);
    // Into a project with a folder: prepare every moving chat's worktree first so any failure leaves
    // the group, prior project metadata, and every chat's settings untouched.
    const task = groupId ? store.getGroup(groupId)?.task : undefined;
    const root = task?.root;
    const extraRoots = task?.extraRoots ?? [];
    const left = store.taskGroupOf(conv.id)?.id;
    const before = left ? store.taskThreads(left).map((thread) => thread.id) : [];
    await orchestrator.moveFamilyToProject(conv.id, groupId, root, extraRoots);
    if (left && left !== groupId) {
      for (const id of before) {
        if (store.groupOf(id) !== left) orchestrator.cancelBriefSynthesisForConversation(id);
      }
      // A review the chats that left waited for is settled; the tasks that waited for them start, if nothing else holds them.
      orchestrator.leftProject(left, before);
      for (const th of store.taskThreads(left)) {
        const ch = store.get(th.id);
        if (ch) {
          if (ch.schedule) orchestrator.clearScheduleBudgetHandBacks(ch, ch.schedule.id);
          else orchestrator.clearBudgetHandBack(ch);
          orchestrator.emitConversation(ch);
        }
      }
      orchestrator.releaseOpenings(left);
    }
    return c.json({ ok: true });
  });

  // The chat's folder shared with its project's by the user (the board's Share): checked as an agent's share is,
  // with explicit user-only overrides (`force` for secrets, `confirmChecks` to run commands after check-config
  // changes, `skipChecks` to share a checked candidate despite failed team checks). Never while its agents are at work.
  app.post('/api/conversations/:id/task-share', async (c) => {
    const conv = getConv(c.req.param('id'));
    const b = await body<{ force?: unknown; skipChecks?: unknown; confirmChecks?: unknown }>(c);
    return c.json(
      await orchestrator.exclusive(conv.id, t().busy, async () => {
        if (!store.taskGroupOf(conv.id)) throw new HttpError(409, t().notTaskThread);
        return orchestrator.shareWork(conv.id, '', undefined, {
          force: b.force === true,
          skipChecks: b.skipChecks === true,
          confirmChecks: b.confirmChecks === true,
        });
      }),
    );
  });

  // A manual turn from the board must still belong to this project and need no decision when clicked.
  app.post('/api/conversations/:id/task-read', async (c) => {
    const id = c.req.param('id');
    const { requestId, groupId } = await body<{ requestId?: unknown; groupId?: unknown }>(c);
    if (typeof groupId !== 'string' || !groupId) throw new HttpError(400, t().invalidField('groupId'));
    await submitTask('task-read/' + id, requestId, { groupId }, async (request, receipt) => {
      if (!receipt) await orchestrator.readTaskMessages(groupId, id, request);
    });
    return c.json({ ok: true }, 202);
  });

  /**
   * The project tasks a task depends on, checked (`dependsProblem()`): ids of `groupId`'s tasks, as a project's;
   * `id`, the task's own, when it is one already (its dependencies replaced), else a new one.
   */
  function taskDependsOn(input: unknown, groupId: string | undefined, id = ''): string[] {
    if (!Array.isArray(input) || !input.every((on) => typeof on === 'string')) throw new HttpError(400, t().invalidField('dependsOn'));
    const dependsOn = [...new Set(input as string[])];
    if (!dependsOn.length) return [];
    if (!groupId || !store.getGroup(groupId)?.task) throw new HttpError(400, t().taskDepends.notInProject);
    const threads = store.taskThreads(groupId);
    const discovery = new Set(threads.filter((th) => th.role === 'discovery').map((th) => th.id));
    const maxDepends = settings.limits().projectMaxDependsOn;
    const problem = dependsProblem(
      new Set(threads.map((thread) => thread.id)),
      dependsGraph(threads),
      id,
      dependsOn,
      discovery,
      maxDepends,
    );
    if (problem) throw new HttpError(400, problem === 'tooMany' ? t().taskDependsTooMany(maxDepends) : t().taskDepends[problem]);
    return dependsOn;
  }

  // The project tasks a task depends on, in place of those it did (`dependsOn: []`: none).
  app.put('/api/conversations/:id/task-depends', async (c) => {
    const conv = getConv(c.req.param('id'));
    // The body first: the project is the task's once it is read, not before (a move meanwhile).
    const b = await body<{ dependsOn?: unknown }>(c);
    const group = store.taskGroupOf(conv.id);
    if (!group) throw new HttpError(409, t().notTaskThread);
    store.setTaskDepends(conv.id, group.id, taskDependsOn(b.dependsOn, group.id, conv.id));
    // A task that waited to start may wait no longer (or for others: then it keeps waiting).
    orchestrator.releaseOpenings(group.id);
    // Refresh an open ChatView's `.held-opening-bar` `waitsFor` list if this task remains held.
    if (store.taskOpening(conv.id)) orchestrator.emitConversation(conv);
    return c.json({ ok: true });
  });

  // The user approves a finished task's work (its review hand-back, `TaskReview` `manual`): the project goes on.
  app.post('/api/conversations/:id/task-review', async (c) => {
    const conv = getConv(c.req.param('id'));
    await body<unknown>(c);
    orchestrator.approveTask(conv.id);
    return c.json({ ok: true });
  });

  // The user starts a task that waits for the tasks it depends on (`TaskThread.held`) now: its first message goes out.
  app.post('/api/conversations/:id/task-opening', async (c) => {
    const conv = getConv(c.req.param('id'));
    await body<unknown>(c);
    await orchestrator.openTaskNow(conv.id);
    return c.json({ ok: true });
  });

  // The user discards a task's held opening message without sending it.
  app.delete('/api/conversations/:id/task-opening', (c) => {
    const conv = getConv(c.req.param('id'));
    orchestrator.discardTaskOpening(conv.id);
    return c.json({ ok: true });
  });

  // What a thread of a task group is for in the task, as the user says it ('' clears it).
  app.put('/api/conversations/:id/task-purpose', async (c) => {
    const conv = getConv(c.req.param('id'));
    if (!store.taskGroupOf(conv.id)) throw new HttpError(409, t().notTaskThread);
    const b = await body<{ purpose?: unknown }>(c);
    const purpose = taskText(b.purpose, 'purpose', TASK_LIMITS.purposeChars).replace(/\s+/g, ' ');
    store.setTaskPurpose(conv.id, purpose, 'user');
    return c.json({ ok: true });
  });

  // Reorder top-level conversation families within one sidebar section (`groupId`, or `null` for Chats).
  // Strictly never moves conversations between groups/projects.
  app.put('/api/conversations/order', async (c) => {
    const b = await body<{ groupId?: unknown; ids?: unknown }>(c);
    if (b.groupId !== null && (typeof b.groupId !== 'string' || !b.groupId)) {
      throw new HttpError(400, t().invalidField('groupId'));
    }
    if (b.groupId !== null) getGroup(b.groupId);
    if (!Array.isArray(b.ids) || b.ids.length > 2000 || !b.ids.every((id): id is string => typeof id === 'string' && id.length > 0)) {
      throw new HttpError(400, t().invalidField('ids'));
    }
    store.reorderConversations(b.groupId, b.ids);
    return c.json({ ok: true });
  });

  // Pin a conversation to the top of the sidebar (`pinned: true`), or unpin it. Pinning one that is
  // pinned already keeps its place among the pinned ones.
  app.put('/api/conversations/:id/pin', async (c) => {
    const conv = getConv(c.req.param('id'));
    const b = await body<{ pinned?: unknown }>(c);
    if (typeof b.pinned !== 'boolean') throw new HttpError(400, t().invalidField('pinned'));
    if (!store.setPinned(conv.id, b.pinned)) throw new HttpError(404, t().conversationNotFound);
    return c.json({ ok: true });
  });

  // Set the conversation's schedule: a message the team is sent at set times (it replaces the one
  // there was). Saving starts its times afresh; what happened last time is kept. `fromProposal`: the
  // reply whose proposed schedule the user opened in the form to save it (its card then says so).
  app.put('/api/conversations/:id/schedule', async (c) => {
    const input = await body<unknown>(c);
    const conv = getConv(c.req.param('id'));
    const from = (input as { fromProposal?: unknown } | null)?.fromProposal;
    if (from !== undefined && (typeof from !== 'string' || !from)) throw new HttpError(400, t().invalidField('fromProposal'));
    if (from) orchestrator.proposalOf(conv.id, from);
    const saved = await saveSchedule(conv, input);
    if (from) orchestrator.markProposal(conv.id, from, 'created');
    return c.json(saved);
  });

  // A schedule an agent proposed in a reply (its card): create it as it is, in the browser's time zone,
  // or dismiss it. Either way the card says what became of it.
  app.post('/api/conversations/:id/messages/:messageId/schedule', async (c) => {
    const conv = getConv(c.req.param('id'));
    const messageId = c.req.param('messageId');
    const b = await body<{ action?: unknown; timeZone?: unknown }>(c);
    const proposal = orchestrator.proposalOf(conv.id, messageId);
    if (b.action === 'dismiss') {
      orchestrator.markProposal(conv.id, messageId, 'dismissed');
      return c.json({ ok: true });
    }
    if (b.action !== 'create') throw new HttpError(400, t().invalidField('action'));
    const tz = typeof b.timeZone === 'string' && validTimeZone(b.timeZone.trim()) ? b.timeZone.trim() : serverTimeZone();
    // The fixed command it names: one saved for this chat's working directory, by its name.
    const command = proposal.command ? settings.handoffs.commandByName(orchestrator.handoffFolder(conv), proposal.command) : undefined;
    if (proposal.command && !command) throw new HttpError(409, t().handoffs.proposalCommandMissing(proposal.command));
    const saved = await saveSchedule(conv, proposalUpdate(proposal, tz, command?.id));
    orchestrator.markProposal(conv.id, messageId, 'created');
    return c.json(saved);
  });

  // Answer a policy-refusal member handoff card: dismiss it, or switch/add another member to answer the original question.
  app.post('/api/conversations/:id/messages/:messageId/policy-handoff', async (c) => {
    const conv = getConv(c.req.param('id'));
    const messageId = c.req.param('messageId');
    const b = await body<{ action?: unknown; optionId?: unknown }>(c);
    if (b.action === 'dismiss') {
      const res = await orchestrator.answerPolicyHandoff(conv.id, messageId, { action: 'dismiss' });
      return c.json(res);
    }
    if (b.action === 'switch') {
      if (typeof b.optionId !== 'string' || !b.optionId.trim()) throw new HttpError(400, t().invalidField('optionId'));
      const res = await orchestrator.answerPolicyHandoff(conv.id, messageId, { action: 'switch', optionId: b.optionId.trim() });
      return c.json(res);
    }
    throw new HttpError(400, t().invalidField('action'));
  });

  /**
   * Saves `input` as the conversation's schedule, checked as the schedule form's is (it replaces the one
   * there was), and answers it as the browser sees it.
   */
  const saveSchedule = async (conv: Conversation, input: unknown) => {
    const now = Date.now();
    const { skills: picked, ...update } = validateSchedule(input, now);
    const files = scheduleFileChanges(input);
    refuseMissingTrigger(update);
    refuseForeignCommand(conv, update);
    // Scheduled messages go to the current team: there must be one, and not one waiting for confirmation
    // (one that only runs its fixed command, or only built-in skills on the configured lead member, needs no team).
    const leadOnly =
      Boolean(picked?.length) &&
      picked!.every(
        (r) => r.source === 'builtin' && (r.agentId === LEAD_SKILL_AGENT_ID || (!r.agentId && r.provider === settings.lead.provider)),
      );
    if (update.enabled && !update.commandOnly && ((conv.agents.length === 0 && !leadOnly) || pendingPlan(conv.messages))) {
      throw new HttpError(409, t().scheduleNeedsTeam);
    }
    // Its skills: for the team's members, each checked as a pick is.
    const skills = picked ? await orchestrator.scheduleSkills(conv, picked) : undefined;
    const prev = conv.schedule;
    // Several it did not have: the lead member designs the team for them once it is saved, as for a message's several
    // (`designForSchedule()`), so it must be able to now (checked before anything is saved).
    const designs = scheduleSkillsDesign(prev?.skills, skills);
    if (designs) orchestrator.checkSkillsDesign(conv);
    // Changing the message or the other choices keeps an interval's cadence; changing the times restarts it.
    const sameTimes = prev && JSON.stringify(prev.repeat) === JSON.stringify(update.repeat) && prev.timeZone === update.timeZone;
    const schedule: ConversationSchedule = {
      ...update,
      lang: currentLang(),
      updatedAt: sameTimes ? prev.updatedAt : now,
      ...(prev?.lastRunAt !== undefined ? { lastRunAt: prev.lastRunAt } : {}),
      ...(prev?.lastResult ? { lastResult: prev.lastResult } : {}),
      ...(prev?.lastError ? { lastError: prev.lastError } : {}),
      ...(prev?.lastChatId ? { lastChatId: prev.lastChatId } : {}),
      ...(prev?.hook ? { hook: prev.hook } : {}),
      ...keptWatches(prev, update),
      ...(skills ? { skills } : {}),
    };
    // The same goal keeps what the agents said of it (and a run still in flight); a reached goal is worked on
    // again once the schedule is on. A new goal starts afresh, and none drops the notes.
    if (update.goal) {
      const kept = prev?.goal === update.goal ? prev.tracking : undefined;
      const { retry: _retry, ...tracking } = kept ?? freshTracking();
      schedule.tracking = { ...tracking, ...(update.enabled && tracking.status === 'done' ? { status: 'working' as const } : {}) };
    }
    // A run still going stays the schedule's to try again only while the schedule stays on with the same goal: else
    // neither its failure nor a restart tries it again (its record's `tracking`, `DurableRunStore.releaseTracking()`).
    if (!update.goal || prev?.goal !== update.goal || !update.enabled) store.durable.releaseTracking(conv.id);
    const next = update.enabled ? nextRun(schedule, now) : undefined;
    if (next !== undefined) schedule.nextRunAt = next;
    store.setSchedule(conv, schedule, files.add, files.remove);
    orchestrator.clearScheduleBudgetHandBacks(conv, schedule.id ?? prev?.id, prev?.lastChatId);
    if (update.enabled) orchestrator.clearScheduleOperationalHandBacks(conv);
    orchestrator.emitConversation(conv);
    // Saved either way: a design that could not start says why in the chat, and Design again (`…/schedule/design`) tries
    // again. One the user's Stop called off (pressed while this was on its way) is no failure to tell, as a start's is not.
    if (designs) {
      await orchestrator.designForSchedule(conv.id).catch((err: Error) => {
        if (!(err instanceof HttpError && err.code === STOP_HELD)) orchestrator.systemNote(conv, t().runFailed(err.message));
      });
    }
    return scheduleForClient(schedule);
  };

  /** A schedule's fixed command is one saved for the conversation's own working directory. */
  const refuseForeignCommand = (conv: Conversation, update: ScheduleUpdate) => {
    if (!update.command) return;
    const cmd = settings.handoffs.command(update.command);
    if (!cmd || cmd.folder !== orchestrator.handoffFolder(conv)) throw new HttpError(400, t().handoffs.commandNotFound);
  };

  /**
   * An automation that starts when something happens, when it is on, waits for things that are there:
   * each mail account or calendar from Settings that one of its triggers names.
   */
  const refuseMissingTrigger = (update: ScheduleUpdate, always = false) => {
    // Turned off, it checks nothing: an automation whose account went can still be paused.
    if ((!update.enabled && !always) || update.repeat.kind !== 'event') return;
    for (const trigger of update.repeat.triggers) {
      if (trigger.source === 'mail' && !settings.connectors.mailById(trigger.account)) throw new HttpError(400, t().watchNoAccount);
      if (trigger.source === 'calendar' && !settings.connectors.calendarById(trigger.account))
        throw new HttpError(400, t().watchNoCalendar);
    }
  };

  // Check what the automation waits for now (Check now), as its next check would, even while it is off;
  // answers the schedule as it is then. The first check only records what is there.
  app.post('/api/conversations/:id/schedule/check', async (c) => {
    const conv = getConv(c.req.param('id'));
    if (conv.schedule?.repeat.kind !== 'event') throw new HttpError(409, t().watchNotEvent);
    if (!scheduler) throw new HttpError(503, t().watchNoScheduler);
    await scheduler.check(conv.id, true);
    const s = store.get(conv.id)?.schedule;
    return c.json(s ? scheduleForClient(s) : null);
  });

  // A webhook for the schedule: a new token (replacing the one it had), shown this once; only its hash is kept.
  const makeHook = (conv: Conversation): NewScheduleHook => {
    if (!conv.schedule) throw new HttpError(409, t().hookNeedsSchedule);
    if (conv.schedule.commandOnly) throw new HttpError(409, t().hookCommandOnly);
    const token = randomBytes(32).toString('base64url');
    store.setHook(conv, hookHash(token), Date.now());
    orchestrator.emitConversation(conv);
    // The server's system: the example to call it is written for that computer's shell.
    return {
      token,
      url: `http://127.0.0.1:${servingPort()}/api/hooks/${conv.id}`,
      hook: conv.schedule.hook!,
      platform: process.platform,
    };
  };
  app.post('/api/conversations/:id/schedule/hook', (c) => c.json(makeHook(getConv(c.req.param('id')))));

  app.delete('/api/conversations/:id/schedule/hook', (c) => {
    const conv = getConv(c.req.param('id'));
    if (conv.schedule?.hook) {
      store.setHook(conv, undefined, Date.now());
      orchestrator.emitConversation(conv);
    }
    return c.json({ ok: true });
  });

  // A program on this computer calls the schedule's webhook: the schedule's message goes now, with the JSON
  // body it posted in an <event> block. Loopback peers only (no remote peer, no proxy forwarding headers),
  // checked BEFORE token lookup so remote callers can neither trigger nor probe webhooks. Its token stands in
  // for a browser's sign-in; a wrong one, or none, is the same 404 as a conversation that does not exist.
  app.post('/api/hooks/:id', async (c) => {
    const incoming = (c.env as Partial<HttpBindings> | undefined)?.incoming;
    const peer = incoming?.socket?.remoteAddress;
    const hasForwarded = FORWARDED_HEADERS.some((header) => c.req.header(header) !== undefined);
    const localHost = LOCAL_HOST.test(c.req.header('host') ?? '');
    if (!localHost || !isLoopbackWebhookRequest(peer, Boolean(incoming), hasForwarded)) {
      return c.json({ error: 'Webhooks accept loopback requests only' }, 403);
    }
    const id = c.req.param('id');
    const given = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const stored = store.hookHash(id);
    if (!given || !stored || !sameHash(hookHash(given), stored)) throw new HttpError(404, t().hookNotFound);
    const conv = getConv(id);
    // For the automation as it is called: its send, and each retry of its signal, go to that one only, never to one made
    // again in the chat meanwhile (the body is read first).
    const from: EventFrom = { kind: 'webhook', automation: conv.schedule?.id ?? '' };
    // The test its send and each retry of its signal pass too (`eventRefusal()`): one that only runs its fixed command
    // never takes a webhook's call (its body would reach no one, and a program on this computer could run a command
    // that posts, even while the automation is paused), nor one whose goal is reached and that was turned off.
    const refused = eventRefusal(conv.schedule, from, { retry: false });
    if (!conv.schedule || refused === 'gone' || refused === 'remade' || refused === 'noHook') throw new HttpError(404, t().hookNotFound);
    if (refused === 'commandOnly') throw new HttpError(409, t().hookCommandOnly);
    // Refused before it is read when it says it is larger, and read no further than the limit when it does not say.
    const tooLarge = () => new HttpError(413, t().hookBodyTooLarge(TRACKING_LIMITS.eventBytes / 1000));
    if (Number(c.req.header('content-length') ?? 0) > TRACKING_LIMITS.eventBytes) throw tooLarge();
    const raw = await readLimited(c.req.raw, TRACKING_LIMITS.eventBytes);
    if (raw === undefined) throw tooLarge();
    let event: string;
    try {
      // `<` written as JSON's \u003c, the same data: a body cannot close the <event> block it goes in.
      event = (raw.trim() ? JSON.stringify(JSON.parse(raw), null, 2) : '{}').replace(/</g, '\\u003c');
    } catch {
      throw new HttpError(400, 'Invalid JSON body');
    }
    // Pretty-printed it may be longer than it came: cut to the limit, as it is only data.
    if (Buffer.byteLength(event) > TRACKING_LIMITS.eventBytes)
      event = Buffer.from(event).subarray(0, TRACKING_LIMITS.eventBytes).toString('utf8') + '\n…';
    const now = Date.now();
    // Prune stale rate-limit timestamps so deleted or one-off webhooks don't accumulate indefinitely.
    for (const [k, ts] of hookCalls) if (now - ts >= TRACKING_LIMITS.hookIntervalMs) hookCalls.delete(k);
    const last = hookCalls.get(id);
    if (last !== undefined && now - last < TRACKING_LIMITS.hookIntervalMs)
      throw new HttpError(429, t().hookTooOften(TRACKING_LIMITS.hookIntervalMs / 1000));
    if (refused === 'goalReached') throw new HttpError(409, t().hookGoalReached);
    hookCalls.set(id, now);
    // Recorded before it is sent (`durable_signals`): a run it starts that fails is sent again (`signal_retry`).
    const { signal } = store.durable.recordSignal({
      conversationId: id,
      kind: 'webhook',
      payload: { event, ...eventFromPayload(from) },
      maxAttempts: orchestrator.eventSignalAttempts(),
    });
    // In the automation's language as it was called: the automation may be removed while its call is sent.
    const lang = conv.schedule.lang;
    const settle = (sent: ScheduledSend) =>
      withLang(lang, () => orchestrator.settleSent(signal, sent, { held: 'settle', failed: 'settle' }));
    let sent: ScheduledSend;
    try {
      sent = await withLang(lang, () => orchestrator.sendScheduled(id, now, { event, from, signalId: signal.id }));
    } catch (err) {
      settle({ result: 'failed', reason: (err as Error).message });
      throw err;
    }
    // Not taken, the caller is told now, and calls again: not sent again behind its back.
    settle(sent);
    // The automation it was for, when that one is still there: one made again meanwhile was not called.
    const s = store.get(id)?.schedule;
    if (s?.hook && s.id === from.automation) {
      s.hook = { ...s.hook, lastAt: now };
      store.saveSchedule(store.get(id)!);
      orchestrator.emitConversation(store.get(id)!);
    }
    // Not taken (the user's Stop holding the chat too, `held`): 409, and the caller calls again later.
    if (sent.result === 'busy' || sent.result === 'skipped' || sent.result === 'failed' || sent.result === 'held') {
      const reason = sent.reason ?? t().scheduleBusy;
      throw new HttpError(409, reason.charAt(0).toUpperCase() + reason.slice(1));
    }
    const chatId = sent.result === 'sent' ? sent.chatId : undefined;
    return c.json({ ok: true, queued: sent.result === 'queued', ...(chatId ? { chatId } : {}) }, 202);
  });

  app.delete('/api/conversations/:id/schedule', (c) => {
    const conv = getConv(c.req.param('id'));
    if (conv.schedule) {
      const prevScheduleId = conv.schedule.id;
      const lastChatId = conv.schedule.lastChatId;
      conv.schedule = undefined;
      store.saveSchedule(conv);
      orchestrator.clearScheduleBudgetHandBacks(conv, prevScheduleId, lastChatId);
      orchestrator.emitConversation(conv);
    }
    return c.json({ ok: true });
  });

  // Have the lead agent design the team for the schedule's message (again), e.g. after a design was
  // stopped. Nothing runs once it is confirmed: the team gets the message when the schedule sends it.
  app.post('/api/conversations/:id/schedule/design', async (c) => {
    await orchestrator.designForSchedule(getConv(c.req.param('id')).id);
    return c.json({ ok: true }, 202);
  });

  // Send the schedule's message now, as it would be sent when it comes due (its times stay as they are).
  // `chatId`: the conversation it opened, for a schedule that opens a new one each time.
  app.post('/api/conversations/:id/schedule/run', async (c) => {
    // The user's own click: it goes after their Stop (`stopGate()`), and ends it when it sends the team its message;
    // `held` only when they pressed Stop while it was on its way (its fixed command running, say).
    const sent = await orchestrator.sendScheduled(c.req.param('id'), undefined, { byUser: true });
    if (sent.result === 'busy' || sent.result === 'skipped' || sent.result === 'failed' || sent.result === 'held') {
      const reason = sent.reason ?? t().scheduleBusy;
      // `held`: outdated by a Stop of theirs (their own act is never held otherwise), for them to do again.
      const code = sent.result === 'failed' ? sent.code : sent.result === 'held' ? STOP_HELD : undefined;
      throw new HttpError(409, reason.charAt(0).toUpperCase() + reason.slice(1), code);
    }
    const chatId = sent.result === 'sent' ? sent.chatId : undefined;
    // `ran`: its fixed command found nothing new, so nothing was sent; `noted`: run alone, it found
    // something, which a note in the chat says (nothing goes to the team).
    return c.json(
      {
        ok: true,
        queued: sent.result === 'queued',
        ...(sent.result === 'ran' ? { ran: true } : {}),
        ...(sent.result === 'noted' ? { noted: true } : {}),
        ...(chatId ? { chatId } : {}),
      },
      202,
    );
  });

  app.delete('/api/conversations/:id', async (c) => {
    // Stops a run first and waits for it to wind down, so nothing writes to the deleted conversation.
    const id = c.req.param('id');
    const project = store.taskGroupOf(id)?.id;
    await orchestrator.deleteConversation(id);
    await previews.stop(id);
    if (project) orchestrator.releaseOpenings(project);
    return c.json({ ok: true });
  });

  // Share the conversation: the web app makes the page (what it shows, without tool calls and
  // thinking); it goes up to GitHub as a secret gist with the user's GitHub CLI, read on Harness Relay's viewer.
  // `upTo`: the agent reply it ends with (recorded, for the list in Settings). `files`: the links of
  // the files to take along (each placeholder link on the page names one by its place here): the
  // files go into a second secret gist, read only as the replies' download links would serve them.
  app.post('/api/conversations/:id/share', async (c) => {
    const conv = getConv(c.req.param('id'));
    const b = await body<{ html?: unknown; upTo?: unknown; files?: unknown }>(c);
    if (typeof b.html !== 'string' || !b.html.trim()) throw new HttpError(400, t().shareEmpty);
    const refs = parseShareFileRefs(b.files);
    const linked = fileLinksIn(b.html);
    if (!refs || linked.some((n) => n >= refs.length)) throw new HttpError(400, t().shareBadFiles);
    // Each link to a file grows to its address on GitHub.
    const bytes = Buffer.byteLength(b.html) + fileLinkCount(b.html) * SHARE_FILE_URL_MAX;
    if (bytes > SHARE_MAX_BYTES) throw new HttpError(413, t().shareTooLarge(megabytesOver(bytes), shareSize(SHARE_MAX_BYTES)));
    const upTo = typeof b.upTo === 'string' ? b.upTo : undefined;
    // Measured first, and read only when they can all go along; checked again as read (one may have
    // changed since), never more than the limits in all.
    const found = await findShareFiles(
      conv,
      linked.map((n) => refs[n]!),
      upTo,
      (id) => store.get(id),
    );
    refuseShareFiles(found);
    await readShareFiles(found);
    refuseShareFiles(found);
    const names = gistFileNames(found.map((f) => f.info.name));
    const files: GistUpload[] = found.map((f, i) => ({ name: names[i]!, data: f.data! }));
    // The page's links name the request's files; the gist gets each file once.
    const fileOf = new Map<number, number>();
    found.forEach((f, i) => f.info.refs.forEach((r) => fileOf.set(linked[r]!, i)));
    const html = replaceFileLinks(b.html, (n) => shareFileHref(fileOf.get(n)!));

    const reply = upTo !== undefined ? conv.messages.find((m) => m.id === upTo) : undefined;
    const author = reply?.author;
    const agentName =
      author?.kind === 'agent' ? (reply!.agentName ?? conv.agents.find((a) => a.id === author.agentId)?.name ?? '') : undefined;
    const record = (link: ShareLink): SharedPage => ({
      ...link,
      conversationId: conv.id,
      title: conv.title,
      ...(reply && agentName !== undefined ? { upTo: { messageId: reply.id, agentName } } : {}),
      createdAt: Date.now(),
      ...(files.length ? { files: files.length } : {}),
    });
    // The files gist is listed as unfinished as soon as it is made, so it can be removed in Settings
    // also when the server stops before the share is done; forgotten again once the page is up, or
    // once the gist was deleted again (one left on GitHub stays listed).
    let pending: string | undefined;
    const onFilesGist = (gist: ShareLink) => {
      pending = gist.id;
      making.add(gist.id);
      store.addShare({ ...record(gist), unfinished: true });
    };
    let link: ShareLink;
    try {
      link = await gistCall(
        async () => {
          try {
            return await gists.create(html, gistDescription(conv.title), files, onFilesGist);
          } catch (err) {
            if (pending && err instanceof ShareError && !err.leftover) store.deleteShare(pending);
            throw err;
          }
        },
        (leftover) => store.addShare({ ...record(leftover), unfinished: true }),
      );
    } finally {
      if (pending) making.delete(pending);
    }
    const shared = record(link);
    if (pending && pending !== link.id) store.replaceShare(pending, shared);
    else store.addShare(shared);
    return c.json(shared);
  });

  // The files the messages of a share (up to and including `upTo`, or all) link to, by the links
  // given: each once, with its size, and why it cannot go along when it cannot.
  app.post('/api/conversations/:id/share/files', async (c) => {
    const conv = getConv(c.req.param('id'));
    const b = await body<{ files?: unknown; upTo?: unknown }>(c);
    const refs = parseShareFileRefs(b.files);
    if (!refs) throw new HttpError(400, t().shareBadFiles);
    const found = await findShareFiles(conv, refs, typeof b.upTo === 'string' ? b.upTo : undefined, (id) => store.get(id));
    return c.json({ files: found.map((f) => f.info) });
  });

  /** Resolves a task conversation strictly belonging to project `groupId` (and optionally in `allowedIds`). */
  function projectTaskConv(groupId: string, convId: string, allowedIds?: ReadonlySet<string>): Conversation | undefined {
    if (allowedIds && !allowedIds.has(convId)) return undefined;
    const threads = store.taskThreads(groupId);
    if (!threads.some((th) => th.id === convId)) return undefined;
    return store.get(convId);
  }

  // Measures files linked across a project's tasks and goal attachments before creating a project share.
  app.post('/api/groups/:id/task/share/files', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ files?: unknown; taskIds?: unknown }>(c);
    const refs = parseProjectShareFileRefs(b.files);
    if (!refs) throw new HttpError(400, t().shareBadFiles);
    let allowedIds: Set<string> | undefined;
    if (b.taskIds !== undefined) {
      if (!Array.isArray(b.taskIds) || !b.taskIds.every((x) => typeof x === 'string')) throw new HttpError(400, t().shareBadPages);
      allowedIds = new Set(b.taskIds);
    }
    const found = await findProjectShareFiles(refs, {
      taskConv: (convId) => projectTaskConv(group.id, convId, allowedIds),
      lookupConv: (convId) => store.get(convId),
      storedGoalFile: (attachmentId) => {
        const [file] = store.storedFileData('project', group.id, attachmentId);
        return file;
      },
    });
    return c.json({ files: found.map((f) => f.info) });
  });

  // Shares a project as one multi-file secret gist (`index.html` hub + per-task `task-<n>.html` pages)
  // plus an optional second secret gist for linked files across its tasks and goal attachments.
  app.post('/api/groups/:id/task/share', async (c) => {
    const group = getTaskGroup(c.req.param('id'));
    const b = await body<{ indexHtml?: unknown; pages?: unknown; files?: unknown; taskIds?: unknown }>(c);
    if (typeof b.indexHtml !== 'string' || !b.indexHtml.trim()) throw new HttpError(400, t().shareEmpty);
    const pages = parseProjectSharePages(b.pages);
    if (!pages) throw new HttpError(400, t().shareBadPages);
    const refs = parseProjectShareFileRefs(b.files);
    if (!refs) throw new HttpError(400, t().shareBadFiles);
    let allowedIds: Set<string> | undefined;
    if (b.taskIds !== undefined) {
      if (!Array.isArray(b.taskIds) || !b.taskIds.every((x) => typeof x === 'string')) throw new HttpError(400, t().shareBadPages);
      allowedIds = new Set(b.taskIds);
    }
    const allHtml = [b.indexHtml, ...pages.map((p) => p.html)];
    const linkedSet = new Set<number>();
    for (const doc of allHtml) {
      for (const n of fileLinksIn(doc)) linkedSet.add(n);
      const bytes = Buffer.byteLength(doc) + fileLinkCount(doc) * SHARE_FILE_URL_MAX;
      if (bytes > SHARE_MAX_BYTES) throw new HttpError(413, t().shareTooLarge(megabytesOver(bytes), shareSize(SHARE_MAX_BYTES)));
    }
    const linked = [...linkedSet];
    if (linked.some((n) => n >= refs.length)) throw new HttpError(400, t().shareBadFiles);

    const found = await findProjectShareFiles(
      linked.map((n) => refs[n]!),
      {
        taskConv: (convId) => projectTaskConv(group.id, convId, allowedIds),
        lookupConv: (convId) => store.get(convId),
        storedGoalFile: (attachmentId) => {
          const [file] = store.storedFileData('project', group.id, attachmentId);
          return file;
        },
      },
    );
    refuseShareFiles(found);
    await readShareFiles(found);
    refuseShareFiles(found);
    const names = gistFileNames(found.map((f) => f.info.name));
    const files: GistUpload[] = found.map((f, i) => ({ name: names[i]!, data: f.data! }));
    const fileOf = new Map<number, number>();
    found.forEach((f, i) => f.info.refs.forEach((r) => fileOf.set(linked[r]!, i)));
    const rewrite = (doc: string) => replaceFileLinks(doc, (n) => shareFileHref(fileOf.get(n)!));
    const indexHtml = rewrite(b.indexHtml);
    const rewrittenPages = pages.map((p) => ({ file: p.file, html: rewrite(p.html) }));

    const record = (link: ShareLink): SharedPage => ({
      ...link,
      kind: 'project',
      conversationId: group.id,
      groupId: group.id,
      title: group.name,
      createdAt: Date.now(),
      ...(rewrittenPages.length ? { tasks: rewrittenPages.length } : {}),
      ...(files.length ? { files: files.length } : {}),
    });

    let pending: string | undefined;
    const onFilesGist = (gist: ShareLink) => {
      pending = gist.id;
      making.add(gist.id);
      store.addShare({ ...record(gist), unfinished: true });
    };
    const recordLeftover = (leftover: ShareLink) => store.addShare({ ...record(leftover), unfinished: true });
    const createProject =
      gists.createProject ??
      ((html, subpages, description, uploadFiles, onFiles) =>
        subpages.length === 0
          ? gists.create(html, description, uploadFiles, onFiles)
          : shareProjectToGist(html, subpages, description, undefined, uploadFiles, {
              onFilesGist: onFiles,
              onExtraLeftover: recordLeftover,
            }));
    let link: ShareLink;
    try {
      link = await gistCall(async () => {
        try {
          return await createProject(indexHtml, rewrittenPages, gistDescription(group.name), files, onFilesGist);
        } catch (err) {
          if (pending && err instanceof ShareError && (!err.leftover || err.leftover.id !== pending)) store.deleteShare(pending);
          throw err;
        }
      }, recordLeftover);
    } finally {
      if (pending) making.delete(pending);
    }
    const shared = record(link);
    if (pending && pending !== link.id) store.replaceShare(pending, shared);
    else store.addShare(shared);
    return c.json(shared);
  });

  /** A gist call, its trouble reported to the user (gh missing, not signed in…), a gist it left behind to `leftover`. */
  async function gistCall<T>(fn: () => Promise<T>, leftover?: (link: ShareLink) => void): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof ShareError && err.leftover) leftover?.(err.leftover);
      if (err instanceof ShareError) throw new HttpError(502, err.message, err.code);
      throw err;
    }
  }

  // Signing gh in for sharing, from the share dialog when gh is not signed in: gh's own device sign-in,
  // whose code and link the dialog shows (as Settings does for the CLIs' sign-ins), on this computer.
  app.post('/api/gh/login', (c) => c.json(ghLogin.start()));
  app.get('/api/apps/github', async (c) => c.json(await githubStatus()));
  app.post('/api/apps/github/signout', async (c) => {
    await githubSignOut((await body<{ login?: unknown }>(c)).login);
    return c.json({ ok: true });
  });
  app.get('/api/gh/login', (c) => c.json(ghLogin.view()));
  app.delete('/api/gh/login', (c) => {
    ghLogin.cancel();
    return c.json({ ok: true });
  });

  // The conversations shared so far, the newest first (not those still being made); removing one
  // deletes its gists.
  app.get('/api/shares', (c) => c.json(store.listShares().filter((s) => !making.has(s.id))));

  // Both of a share's gists go: the files gist first, then the page's. The share is forgotten only once
  // both are gone, so one that could not be deleted stays listed, to be removed again (a gist already
  // gone counts as deleted then).
  app.delete('/api/shares/:id', async (c) => {
    const id = c.req.param('id');
    const share = validGistId(id) ? store.getShare(id) : undefined;
    if (!share) throw new HttpError(404, t().shareNotFound);
    // Its files are going up: deleting their gist now would leave the share without them.
    if (making.has(id)) throw new HttpError(409, t().shareBeingMade);
    const files = share.filesGist && share.filesGist !== id && validGistId(share.filesGist) ? [share.filesGist] : [];
    let failed: unknown;
    for (const gist of [...files, id]) {
      try {
        await gists.remove(gist);
      } catch (err) {
        failed ??= err;
      }
    }
    if (failed !== undefined) await gistCall(() => Promise.reject(failed));
    store.deleteShare(id);
    return c.json({ ok: true });
  });

  // Send a message. While the team replies it waits in the queue for the next turn ({ queued: true });
  // `interrupt` stops the team first and sends it now.
  app.post('/api/conversations/:id/messages', async (c) => {
    const { requestId, ...b } = await body<{
      text?: string;
      attachments?: AttachmentUpload[];
      interrupt?: boolean;
      followUp?: string;
      skill?: unknown;
      skills?: unknown;
      requestId?: unknown;
    }>(c);
    const id = c.req.param('id');
    const { queued } = await submitTask('send/' + id, requestId, b, async (request, receipt) => {
      if (receipt) return { queued: Boolean(receipt.queued) };
      if (b.followUp !== undefined && (typeof b.followUp !== 'string' || !b.followUp)) throw new HttpError(400, t().followUpUnavailable);
      // One skill or several (`skill` alone, as a page from before several could be picked sends it).
      const skills = validSkillRequests(b.skills, b.skill);
      const text = String(b.text ?? '');
      if (text.trim()) proactive?.noteUserQuestion(text);
      return orchestrator.send(id, text, b.attachments, b.interrupt === true, request, {
        followUp: b.followUp,
        ...(skills ? { skills } : {}),
      });
    });
    return c.json({ ok: true, queued }, 202);
  });

  // Private side follow-up on one finished agent reply (whole reply or selected text): never enters the main conversation.
  app.post('/api/conversations/:id/side-follow-ups', async (c) => {
    const b = await body<{
      messageId?: unknown;
      text?: unknown;
      attachments?: AttachmentUpload[];
      threadId?: unknown;
      kind?: unknown;
      quote?: unknown;
      quoteOccurrence?: unknown;
    }>(c);
    if (typeof b.messageId !== 'string' || !b.messageId) throw new HttpError(400, t().sideFollowUpUnavailable);
    if (b.text !== undefined && typeof b.text !== 'string') throw new HttpError(400, t().sideFollowUpEmpty);
    if (b.threadId !== undefined && (typeof b.threadId !== 'string' || !b.threadId)) throw new HttpError(400, t().sideFollowUpNotFound);
    if (b.kind !== undefined && b.kind !== 'message' && b.kind !== 'selection') throw new HttpError(400, t().invalidField('kind'));
    if (b.quote !== undefined && typeof b.quote !== 'string') throw new HttpError(400, t().sideFollowUpInvalidQuote);
    if (
      b.quoteOccurrence !== undefined &&
      (typeof b.quoteOccurrence !== 'number' || !Number.isSafeInteger(b.quoteOccurrence) || b.quoteOccurrence < 0)
    ) {
      throw new HttpError(400, t().invalidField('quoteOccurrence'));
    }
    const res = await orchestrator.sendSideFollowUp(c.req.param('id'), {
      messageId: b.messageId,
      text: typeof b.text === 'string' ? b.text : '',
      ...(b.attachments !== undefined ? { attachments: b.attachments } : {}),
      ...(b.threadId ? { threadId: b.threadId } : {}),
      ...(b.kind ? { kind: b.kind } : {}),
      ...(b.quote !== undefined ? { quote: b.quote } : {}),
      ...(b.quoteOccurrence !== undefined ? { quoteOccurrence: b.quoteOccurrence } : {}),
    });
    return c.json({ ok: true, ...res }, 202);
  });

  // Stop an active private side follow-up turn.
  app.post('/api/conversations/:id/side-follow-ups/:threadId/stop', (c) => {
    const id = c.req.param('id');
    getConv(id);
    const stopped = orchestrator.stopSideFollowUp(id, c.req.param('threadId'));
    return c.json({ ok: true, stopped });
  });

  // Edit a user question in a private side follow-up thread and ask again from there.
  app.put('/api/conversations/:id/side-follow-ups/:threadId/messages/:sideMessageId', async (c) => {
    const b = await body<{ text?: unknown }>(c);
    if (b.text !== undefined && typeof b.text !== 'string') throw new HttpError(400, t().sideFollowUpEmpty);
    const res = await orchestrator.resendSideFollowUp(
      c.req.param('id'),
      c.req.param('threadId'),
      c.req.param('sideMessageId'),
      typeof b.text === 'string' ? b.text : '',
    );
    return c.json({ ok: true, ...res }, 202);
  });

  // Retry a failed or stopped agent reply in a private side follow-up thread.
  app.post('/api/conversations/:id/side-follow-ups/:threadId/messages/:sideMessageId/retry', async (c) => {
    const res = await orchestrator.retrySideFollowUp(c.req.param('id'), c.req.param('threadId'), c.req.param('sideMessageId'));
    return c.json({ ok: true, ...res }, 202);
  });

  // The message box's `/` menu: the skills of the agents a message can be for (`Orchestrator.skillMenu()`).
  app.get('/api/conversations/:id/skills', async (c) => c.json(await orchestrator.skillMenu(getConv(c.req.param('id')).id)));

  // The `/` menu of a chat not made yet (New chat, New automation, New project): what a chat with no team in these
  // folders and with this permission lists (`Orchestrator.newChatSkillMenu()`). A POST with a JSON body, as it may
  // ask a CLI what it loads in those folders, so no other site can send it. Folders the form will create (missing
  // now) are asked about by no CLI: the menu then lists the built-in and the tool library's skills alone.
  app.post('/api/new-chat/skills', async (c) => {
    const b = await body<{ cwd?: unknown; extraCwds?: unknown; permission?: unknown }>(c);
    if (b.permission !== undefined && !PERMISSION_ORDER.includes(b.permission as Permission)) {
      throw new HttpError(400, t().invalidField('permission'));
    }
    const permission = (b.permission as Permission | undefined) ?? 'read-only';
    // The folders the chat would have (the default ones when none is chosen); one not there yet (New chat makes it)
    // is left out, the others kept.
    const chosen = b.cwd === undefined || b.cwd === '' ? defaultCwds() : { cwd: b.cwd, extraCwds: b.extraCwds };
    let folders: { cwd?: string; extraCwds?: string[] } = {};
    try {
      folders = validDirectories(chosen.cwd, chosen.extraCwds);
    } catch (err) {
      if (!(err instanceof HttpError && err.code === CWD_MISSING)) throw err;
      const there = foldersThere(chosen, err.paths);
      if (there.cwd) {
        try {
          folders = validDirectories(there.cwd, there.extraCwds);
        } catch (again) {
          if (!(again instanceof HttpError && again.code === CWD_MISSING)) throw again;
        }
      }
    }
    return c.json(await orchestrator.newChatSkillMenu({ ...folders, permission }));
  });

  // Take back a message still waiting in the queue; it is returned so the user can edit it.
  app.delete('/api/conversations/:id/queue/:messageId', (c) => c.json(orchestrator.withdraw(c.req.param('id'), c.req.param('messageId'))));

  // The conversation's run records, pending timers, signals and run log (docs/proposals/durable-runs.md), to inspect.
  app.get('/api/conversations/:id/durable', (c) => c.json(store.durable.conversationView(getConv(c.req.param('id')).id)));

  // One run's record and its log.
  app.get('/api/conversations/:id/runs/:runId/events', (c) => {
    const conv = getConv(c.req.param('id'));
    const run = store.durable.getRun(c.req.param('runId'));
    if (!run || run.conversationId !== conv.id) throw new HttpError(404, t().runNotFound);
    return c.json({ run, events: store.durable.runEvents(run.id) });
  });

  const serveAttachment = async (c: Context, rootDir: string, filePath: string, part: AttachmentPart): Promise<Response> => {
    const partDir = join(rootDir, part.id);
    const isRealDir = (dir: string) => {
      try {
        const s = lstatSync(dir);
        return !s.isSymbolicLink() && s.isDirectory();
      } catch {
        return false;
      }
    };
    if (!isRealDir(rootDir) || !isRealDir(partDir)) throw new HttpError(404, t().attachmentNotFound);
    if (isFolderAttachment(part)) {
      if (!isRealDir(filePath)) throw new HttpError(404, t().attachmentNotFound);
      let plan: ZipPlan | null;
      try {
        plan = await zipPlan(partDir, safeFileName(part.name));
      } catch {
        throw new HttpError(404, t().attachmentNotFound);
      }
      if (!plan) throw new HttpError(413, t().zipTooBig(FILE_LIMITS.zipItems, FILE_LIMITS.zipBytes / 1024 ** 3));
      return new Response(Readable.toWeb(Readable.from(zipStream(plan.entries))) as ReadableStream, {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': contentDisposition('attachment', `${plan.name}.zip`),
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          // Agents in edit mode may change what is in it: zipped afresh each time.
          'Cache-Control': 'no-store',
        },
      });
    }
    let fh: Awaited<ReturnType<typeof open>>;
    try {
      fh = await openRegularNoFollow(filePath);
    } catch {
      throw new HttpError(404, t().attachmentNotFound);
    }
    let handedOff = false;
    try {
      const { size } = await fh.stat();
      const inline = isInlineImage(part.mimeType);
      const headers: Record<string, string> = {
        'Content-Type': inline ? part.mimeType : 'application/octet-stream',
        'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', part.name),
        'Content-Length': String(size),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'private, max-age=31536000, immutable',
      };
      if (size <= 256 * 1024) {
        const data = await fh.readFile();
        return new Response(new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength), { status: 200, headers });
      }
      const stream = fh.createReadStream({ autoClose: true });
      const body = Readable.toWeb(stream) as ReadableStream;
      handedOff = true;
      c.req.raw.signal?.addEventListener('abort', () => stream.destroy(), { once: true });
      return new Response(body, { status: 200, headers });
    } finally {
      if (!handedOff) await fh.close().catch(() => {});
    }
  };

  // A file attached to a user message. Only common image types are shown inline; anything else
  // is a download, so an attached HTML or SVG file can never run in this origin. An attached folder
  // is a ZIP file of it, zipped as it is sent.
  app.get('/api/conversations/:id/attachments/:attachmentId', async (c) => {
    const conv = getConv(c.req.param('id'));
    const id = c.req.param('attachmentId');
    // Messages waiting in the queue show their files too; private side follow-ups serve from their isolated thread folder.
    let part = [...conv.messages, ...(conv.queue ?? [])]
      .flatMap((m) => m.parts)
      .find((p): p is AttachmentPart => p.type === 'attachment' && p.id === id);
    let sideThreadId: string | undefined;
    if (!part && conv.sideFollowUps?.length) {
      for (const th of conv.sideFollowUps) {
        const hit = th.messages.flatMap((m) => m.attachments ?? []).find((p) => p.id === id);
        if (hit) {
          part = hit;
          sideThreadId = th.id;
          break;
        }
      }
    }
    if (!part) throw new HttpError(404, t().attachmentNotFound);
    const rootDir = sideThreadId ? sideAttachmentsDir(conv.id, sideThreadId) : attachmentsDir(conv.id);
    const filePath = sideThreadId ? sideAttachmentPath(conv.id, sideThreadId, part) : attachmentPath(conv.id, part);
    return serveAttachment(c, rootDir, filePath, part);
  });

  // An image, video or audio file a reply embeds, e.g. ![chart](out/chart.png), or plays from a link
  // to it: only media files inside the working directory (or the agent's worktree, or the
  // attachments), served so they never run here.
  app.get('/api/conversations/:id/messages/:messageId/media', async (c) => {
    const conv = getConv(c.req.param('id'));
    const msg = conv.messages.find((m) => m.id === c.req.param('messageId'));
    const file =
      msg &&
      resolveMedia(
        c.req.query('path') ?? '',
        mediaRoots(conv, msg, (id) => store.get(id)),
      );
    if (!file) throw new HttpError(404, t().mediaNotFound);
    return sendFile(c, file);
  });

  // An image, video or audio file a private side follow-up agent reply embeds or plays: strictly
  // scoped to the conversation's working directories and THIS side thread's isolated folder
  // (never main-chat attachments and never another side thread's folder).
  app.get('/api/conversations/:id/side-follow-ups/:threadId/messages/:sideMessageId/media', async (c) => {
    const conv = getConv(c.req.param('id'));
    const thread = conv.sideFollowUps?.find((th) => th.id === c.req.param('threadId'));
    const sideMsg = thread?.messages.find((m) => m.id === c.req.param('sideMessageId'));
    const file = resolveSideFollowUpMedia(conv, thread, sideMsg, c.req.query('path') ?? '');
    if (!file) throw new HttpError(404, t().mediaNotFound);
    return sendFile(c, file);
  });

  // Local HTML file embedded as a sandboxed interactive widget (`![Title](out/sim.html)`): read safely
  // through the same containment rules as downloads, capped at UI_LIMITS.htmlFileBytes, returned as JSON
  // so it is never served directly as an executable document on the app origin.
  app.get('/api/conversations/:id/messages/:messageId/widget-file', async (c) => {
    const conv = getConv(c.req.param('id'));
    const msg = conv.messages.find((m) => m.id === c.req.param('messageId'));
    const rawPath = c.req.query('path') ?? '';
    if (!/\.html?$/i.test(rawPath)) throw new HttpError(404, t().generativeUi.widgetNotFound);
    const file =
      msg &&
      resolveDownload(
        rawPath,
        mediaRoots(conv, msg, (id) => store.get(id)),
      );
    // Re-check extension after symlink resolution so a symlink like `preview.html -> .env` is refused.
    if (!file || !/\.html?$/i.test(file)) throw new HttpError(404, t().generativeUi.widgetNotFound);
    let fh: Awaited<ReturnType<typeof open>>;
    try {
      fh = await openRegularNoFollow(file);
    } catch {
      throw new HttpError(404, t().generativeUi.widgetNotFound);
    }
    try {
      const st = await fh.stat();
      if (st.size > UI_LIMITS.htmlFileBytes) throw new HttpError(413, t().generativeUi.widgetTooLarge);
      const html = await fh.readFile('utf8');
      return c.json({ html });
    } finally {
      await fh.close().catch(() => {});
    }
  });

  // A file a reply links to, e.g. [Slides](out/deck.pptx): any file inside the same folders as its
  // media (never in .git), always as a download, so an HTML or SVG file can never run here.
  app.get('/api/conversations/:id/messages/:messageId/download', async (c) => {
    const conv = getConv(c.req.param('id'));
    const msg = conv.messages.find((m) => m.id === c.req.param('messageId'));
    const file =
      msg &&
      resolveDownload(
        c.req.query('path') ?? '',
        mediaRoots(conv, msg, (id) => store.get(id)),
      );
    if (!file) throw new HttpError(404, t().downloadNotFound);
    return sendFile(c, file, true);
  });

  // App previews use the same working directories and reply worktrees as Files and media;
  // on a project's board (`/api/groups/:id/preview*`) they use the project's folder alone.
  const previewScope = (c: Context, input?: Partial<AppPreviewRequest>) => {
    const id = c.req.param('id') ?? '';
    if (c.req.path.startsWith('/api/groups/')) {
      const group = getTaskGroup(id);
      const roots = projectRootsOf(group.task);
      if (!roots.length) throw new HttpError(404, t().fileRootNotFound);
      if (input && !projectPreviewRequestAllowed(true, input, roots.length)) throw new HttpError(400, t().previewTarget);
      const ownerId = projectPreviewOwner(group.id);
      const conv: Conversation = {
        id: ownerId,
        title: group.name,
        createdAt: 0,
        updatedAt: 0,
        agents: [],
        settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', ...cwdSettings(roots) },
        messages: [],
        agentState: {},
        worktrees: {},
      };
      return { ownerId, conv, alive: () => Boolean(store.getGroup(group.id)?.task?.root) };
    }
    const conv = getConv(id);
    return { ownerId: conv.id, conv, alive: () => store.exists(conv.id) };
  };
  const previewPost = (suffix: string, handler: (c: Context) => Response | Promise<Response>) => {
    app.post(`/api/conversations/:id${suffix}`, handler);
    app.post(`/api/groups/:id${suffix}`, handler);
  };
  const previewGet = (suffix: string, handler: (c: Context) => Response | Promise<Response>) => {
    app.get(`/api/conversations/:id${suffix}`, handler);
    app.get(`/api/groups/:id${suffix}`, handler);
  };
  const previewDelete = (suffix: string, handler: (c: Context) => Response | Promise<Response>) => {
    app.delete(`/api/conversations/:id${suffix}`, handler);
    app.delete(`/api/groups/:id${suffix}`, handler);
  };

  previewPost('/preview/target', async (c) => {
    previewParent(c.req.header('host') ?? '', c.req.header('origin'));
    const input = await body<Partial<AppPreviewRequest>>(c);
    const { conv } = previewScope(c, input);
    return c.json(detectPreviewTarget(conv, input, (id) => store.get(id), settings));
  });
  // The app a finished turn made, from the files it added or changed (the card, the header's button and the panel opening by itself).
  app.post('/api/conversations/:id/preview/changed', async (c) => {
    previewParent(c.req.header('host') ?? '', c.req.header('origin'));
    const input = await body<{ messageId?: unknown }>(c);
    const conv = getConv(c.req.param('id'));
    const lookup = (id: string) => store.get(id);
    try {
      return c.json(changedPreviewTarget(conv, input, lookup, settings));
    } catch (error) {
      // A new app that cannot run yet: why, for the chat to say and to ask its author to fix.
      if (!(error instanceof HttpError) || error.status !== 404 || typeof input.messageId !== 'string') throw error;
      const problem = appProblems(conv, input.messageId, lookup, settings, { added: true }).problems[0];
      if (problem) throw new HttpError(409, t().previewNotReady(problem.shown, problem.reason), PREVIEW_NOT_READY);
      throw error;
    }
  });
  previewPost('/preview', async (c) => {
    const parent = previewParent(c.req.header('host') ?? '', c.req.header('origin'));
    const address = previewAddress(parent, servingPort(), effectivePreviewDomain(), effectivePreviewHttpsPort());
    const input = await body<Partial<AppPreviewRequest>>(c);
    const { ownerId, conv, alive } = previewScope(c, input);
    const target = previewTarget(conv, input, (id) => store.get(id), settings);
    if (
      input.expectedFolder !== undefined &&
      (typeof input.expectedFolder !== 'string' ||
        !isAbsolute(input.expectedFolder) ||
        relative(input.expectedFolder, resolve(target.root, target.folder)))
    ) {
      throw new HttpError(409, t().previewFolderChanged);
    }
    const browser = sessions.get(c.req.raw);
    const live = browser && auth ? () => auth.hasSession(browser) : undefined;
    c.header('cache-control', 'no-store');
    const wantsStream = c.req.header('accept')?.toLowerCase().includes('text/event-stream') ?? false;
    if (!wantsStream) {
      return c.json(await previews.start(ownerId, target, address, parent.origin, c.req.raw.signal, live, alive, browser));
    }
    return streamSSE(c, async (stream) => {
      const ctrl = new AbortController();
      const queue: Array<{ data: string; isReady?: boolean }> = [];
      let done = false;
      let startedSession: { id: string } | undefined;
      let readySent = false;
      let wake: (() => void) | undefined;
      const abort = () => {
        ctrl.abort();
        wake?.();
      };
      c.req.raw.signal.addEventListener('abort', abort, { once: true });
      if (c.req.raw.signal.aborted) abort();
      stream.onAbort(abort);
      const unsubRevoke = watchSessionRevoke(c, abort);
      const push = (payload: unknown, isReady = false) => {
        queue.push({ data: JSON.stringify(payload), isReady });
        wake?.();
      };
      const running = previews
        .start(ownerId, target, address, parent.origin, ctrl.signal, live, alive, browser, (progress) => {
          push({ type: 'progress', ...progress });
        })
        .then(
          (session) => {
            startedSession = session;
            push({ type: 'ready', session }, true);
          },
          (err: unknown) => {
            if (ctrl.signal.aborted) return;
            const status = err instanceof HttpError ? err.status : 500;
            const message = err instanceof Error ? err.message : t().previewFailed;
            const code = err instanceof HttpError ? err.code : undefined;
            push({ type: 'error', status, message, ...(code ? { code } : {}) });
          },
        )
        .finally(() => {
          done = true;
          wake?.();
        });
      let ping = Date.now();
      try {
        while (!stream.aborted && !ctrl.signal.aborted) {
          while (queue.length && !stream.aborted && !ctrl.signal.aborted) {
            const item = queue.shift()!;
            await stream.writeSSE({ data: item.data });
            if (item.isReady) readySent = true;
          }
          if (done || stream.aborted || ctrl.signal.aborted) break;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 15_000);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          wake = undefined;
          if (!done && !stream.aborted && !ctrl.signal.aborted && Date.now() - ping >= 15_000) {
            ping = Date.now();
            await stream.writeSSE({ event: 'ping', data: '' });
          }
        }
      } finally {
        if (!done) ctrl.abort();
        unsubRevoke();
        c.req.raw.signal.removeEventListener('abort', abort);
        await running.catch(() => {});
        if (startedSession && !readySent) {
          await previews.stop(ownerId, startedSession.id).catch(() => {});
        }
      }
    });
  });
  // A container preview's terminal: what it shows, as SSE, for the browser that started it.
  const PREVIEW_STREAM_QUEUE = 2 * 1024 * 1024;
  previewGet('/preview/:previewId/terminal', (c) => {
    previewParent(c.req.header('host') ?? '', c.req.header('origin'));
    const { ownerId } = previewScope(c);
    const previewId = c.req.param('previewId') ?? '';
    const browser = sessions.get(c.req.raw);
    const terminal = previews.terminal(ownerId, previewId, browser);
    c.header('cache-control', 'no-store');
    return streamSSE(c, async (stream) => {
      let closed = false;
      const queue: PreviewTerminalEvent[] = [];
      let queued = 0;
      let wake: (() => void) | undefined;
      const unsubscribe = terminal.subscribe((event) => {
        // A browser that stops reading (a phone asleep) while the app keeps writing: past this, the
        // stream ends instead of growing, and the browser's next one starts from the replay.
        if (event.type === 'output' && (queued += event.data.length) > PREVIEW_STREAM_QUEUE) {
          queue.length = 0;
          closed = true;
        } else {
          queue.push(event);
          if (event.type === 'closed') closed = true;
        }
        wake?.();
      });
      let revoked = false;
      const unsubRevoke = watchSessionRevoke(c, () => {
        revoked = true;
        closed = true;
        wake?.();
      });
      stream.onAbort(() => {
        closed = true;
        wake?.();
      });
      let ping = Date.now();
      try {
        while (!stream.aborted && !revoked) {
          while (queue.length && !revoked) {
            const event = queue.shift()!;
            if (event.type === 'output') queued -= event.data.length;
            await stream.writeSSE({ data: JSON.stringify(event) });
          }
          if (closed || revoked) break;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 15_000);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          wake = undefined;
          if (revoked || stream.aborted) break;
          if (Date.now() - ping >= 15_000) {
            ping = Date.now();
            // Still this browser's, still running: that also keeps it from expiring as idle.
            try {
              previews.terminal(ownerId, previewId, browser);
            } catch {
              break;
            }
            await stream.writeSSE({ event: 'ping', data: '' });
          }
        }
      } finally {
        unsubRevoke();
        unsubscribe();
      }
    });
  });
  previewPost('/preview/:previewId/terminal', async (c) => {
    previewParent(c.req.header('host') ?? '', c.req.header('origin'));
    const { ownerId } = previewScope(c);
    const b = await body<{ input?: unknown; cols?: unknown; rows?: unknown }>(c);
    const terminal = previews.terminal(ownerId, c.req.param('previewId') ?? '', sessions.get(c.req.raw));
    if (b.input !== undefined) {
      if (typeof b.input !== 'string' || b.input.length > 65536) throw new HttpError(400, t().invalidField('input'));
      if (!terminal.input(b.input)) throw new HttpError(409, t().previewDocker.notRunning);
    }
    if (b.cols !== undefined || b.rows !== undefined) {
      const cols = Number(b.cols);
      const rows = Number(b.rows);
      if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 1000 || rows > 1000)
        throw new HttpError(400, t().invalidField('cols'));
      await terminal.resize(cols, rows);
    }
    return c.json({ ok: true });
  });
  // A single-use address that opens the preview's page in a tab of its own, for the browser that started it.
  previewPost('/preview/:previewId/tab', (c) => {
    previewParent(c.req.header('host') ?? '', c.req.header('origin'));
    const { ownerId } = previewScope(c);
    return c.json({ url: previews.tab(ownerId, c.req.param('previewId') ?? '', sessions.get(c.req.raw)) });
  });
  // Runs the main service again: with its own command, or with the command line given.
  previewPost('/preview/:previewId/run', async (c) => {
    previewParent(c.req.header('host') ?? '', c.req.header('origin'));
    const { ownerId } = previewScope(c);
    const b = await body<{ command?: unknown }>(c);
    if (
      b.command !== undefined &&
      (typeof b.command !== 'string' || !b.command.trim() || b.command.length > 4096 || /[\0\r\n]/.test(b.command))
    )
      throw new HttpError(400, t().invalidField('command'));
    const terminal = previews.terminal(ownerId, c.req.param('previewId') ?? '', sessions.get(c.req.raw));
    await terminal.run(b.command as string | undefined);
    return c.json({ ok: true });
  });
  // Browser-captured console/runtime errors from the preview iframe, stored for read-only agent observation.
  previewPost('/preview/:previewId/console', async (c) => {
    previewParent(c.req.header('host') ?? '', c.req.header('origin'));
    const { ownerId } = previewScope(c);
    const b = await body<{ message?: unknown }>(c);
    if (typeof b.message !== 'string' || !b.message.trim() || b.message.length > 4096)
      throw new HttpError(400, t().invalidField('message'));
    previews.recordConsoleError(ownerId, c.req.param('previewId') ?? '', b.message, sessions.get(c.req.raw));
    return c.json({ ok: true });
  });
  previewDelete('/preview/:previewId', async (c) => {
    previewParent(c.req.header('host') ?? '', c.req.header('origin'));
    const { ownerId } = previewScope(c);
    await previews.stop(ownerId, c.req.param('previewId'));
    return c.json({ ok: true });
  });

  // --- Publishing a previewed app (Render, Neon), only ever on the user's own request ----------------

  const conversationGone = (id: string) => !store.exists(id);
  app.get('/api/publish', (c) => c.json(publisher.view(conversationGone)));
  app.put('/api/publish/render', async (c) => {
    await publisher.setRenderKey((await body<{ apiKey?: unknown }>(c))?.apiKey);
    return c.json(publisher.view(conversationGone));
  });
  app.patch('/api/publish/render', async (c) => {
    publisher.updateRender((await body<{ ownerId?: unknown; region?: unknown }>(c)) ?? {});
    return c.json(publisher.view(conversationGone));
  });
  app.delete('/api/publish/render', (c) => {
    publisher.removeRender();
    return c.json(publisher.view(conversationGone));
  });
  app.put('/api/publish/neon', async (c) => {
    await publisher.setNeonKey((await body<{ apiKey?: unknown }>(c))?.apiKey);
    return c.json(publisher.view(conversationGone));
  });
  app.patch('/api/publish/neon', async (c) => {
    publisher.updateNeon((await body<{ orgId?: unknown }>(c)) ?? {});
    return c.json(publisher.view(conversationGone));
  });
  app.delete('/api/publish/neon', (c) => {
    publisher.removeNeon();
    return c.json(publisher.view(conversationGone));
  });
  app.get('/api/publish/apps/:appId', (c) => c.json(publisher.app(c.req.param('appId'), conversationGone)));
  app.delete('/api/publish/apps/:appId', async (c) => {
    await publisher.unpublish(c.req.param('appId'), c.req.query('database') === '1', c.req.query('forget') === '1');
    return c.json({ ok: true });
  });
  // A running preview the browser that started it tried: what publishing it would do, then publishing it.
  app.post('/api/conversations/:id/preview/:previewId/publish/plan', async (c) => {
    previewParent(c.req.header('host') ?? '', c.req.header('origin'));
    const conv = getConv(c.req.param('id'));
    const source = await previews.publishSource(conv.id, c.req.param('previewId'), sessions.get(c.req.raw), c.req.raw.signal);
    return c.json(await publisher.plan(source));
  });
  app.post('/api/conversations/:id/preview/:previewId/publish', async (c) => {
    previewParent(c.req.header('host') ?? '', c.req.header('origin'));
    const conv = getConv(c.req.param('id'));
    const request = (await body<Partial<PublishRequest>>(c)) ?? {};
    const source = await previews.publishSource(conv.id, c.req.param('previewId'), sessions.get(c.req.raw), c.req.raw.signal);
    return c.json(await publisher.publish(source, request));
  });

  // --- Browsing the working directory (and agents' worktrees) -------------------

  /** The folder a files request names (`root`: a `FileRoot.id`, `cwd` when absent) and the path inside it. */
  /**
   * The folders a files request may read: a conversation's (`fileRoots()`), or on a project's board
   * (`/api/groups/:id/files…`) the project's folder alone.
   */
  function scopeRoots(c: Context): ReturnType<typeof fileRoots> {
    const id = c.req.param('id') ?? '';
    if (c.req.path.startsWith('/api/groups/')) {
      const roots = projectRootsOf(getTaskGroup(id).task);
      if (!roots.length || roots.some((r) => !isSafeConfiguredRoot(r, roots))) throw new HttpError(404, t().fileRootNotFound);
      return roots.map((path, i) => ({ id: i === 0 ? 'cwd' : `cwd:${i}`, path, ...(i ? { cwd: i } : {}) }));
    }
    const conv = getConv(id);
    return fileRoots(conv);
  }

  /** A files read for a conversation and, the same, for a project's board. */
  const filesGet = (suffix: string, handler: (c: Context) => Response | Promise<Response>) => {
    app.get(`/api/conversations/:id${suffix}`, handler);
    app.get(`/api/groups/:id${suffix}`, handler);
  };

  function fileTarget(c: Context): { roots: ReturnType<typeof fileRoots>; root: string; path: string } {
    const roots = scopeRoots(c);
    const root = roots.find((r) => r.id === (c.req.query('root') || 'cwd'));
    if (!root) throw new HttpError(404, t().fileRootNotFound);
    return { roots, root: root.id, path: c.req.query('path') ?? '' };
  }
  const rootPath = (roots: ReturnType<typeof fileRoots>, id: string) => roots.find((r) => r.id === id)!.path;

  filesGet('/files', (c) => {
    const { roots, root, path } = fileTarget(c);
    const selected = roots.find((r) => r.id === root)!;
    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync.native(selected.path);
    } catch {
      throw new HttpError(404, t().fileRootNotFound);
    }
    if (isProtectedRootLink(selected.path, canonicalRoot)) throw new HttpError(404, t().fileRootNotFound);
    const isGroup = c.req.path.startsWith('/api/groups/');
    // A project's folder on its board is only read: files change from one of its chats.
    const readOnly = isGroup ? t().projectFilesReadOnly : rootReadOnly(selected, agentFolderOptions(settings));
    const listed = listFolder(canonicalRoot, path);
    const worktrees =
      !isGroup && selected.agentId ? (getConv(c.req.param('id') ?? '').worktrees[selected.agentId] ?? []).map((w) => w.path) : [];
    const previewable = hasPreviewableFolderEntry(canonicalRoot, listed.path, previewPrivatePath(settings, worktrees));
    return c.json({
      roots,
      root,
      canonicalRoot,
      ...listed,
      previewable,
      writable: !readOnly,
      ...(readOnly ? { readOnly } : {}),
    });
  });

  filesGet('/files/preview', (c) => {
    const { roots, root, path } = fileTarget(c);
    return c.json(previewFile(rootPath(roots, root), path));
  });

  // Images, videos and audio only, served like the media endpoint; text comes as JSON from /preview.
  filesGet('/files/raw', (c) => {
    const { roots, root, path } = fileTarget(c);
    return sendFile(c, mediaInRoot(rootPath(roots, root), path));
  });

  // Any file in the folder, as a download.
  filesGet('/files/download', (c) => {
    const { roots, root, path } = fileTarget(c);
    return sendFile(c, fileInRoot(rootPath(roots, root), path), true);
  });

  /** The name a root's ZIP file goes by: an agent's worktree is named after the folder and the agent (the team's, `team`). */
  const zipName = (c: Context, root: string): string | undefined => {
    if (c.req.path.startsWith('/api/groups/')) return undefined;
    const conv = getConv(c.req.param('id') ?? '');
    const found = fileRoots(conv).find((r) => r.id === root);
    if (!found?.agentId) return undefined;
    const agent = conv.agents.find((a) => a.id === found.agentId);
    const owner =
      found.agentId === TEAM_WORKTREE ? 'team' : found.agentId === LEAD_SKILL_AGENT_ID ? 'lead' : (agent?.name ?? found.agentId);
    return `${basename(cwdsOf(conv.settings)[found.cwd ?? 0] ?? conv.settings.cwd)}-${owner}`;
  };

  // What downloading a folder as a ZIP file would hold: all of it, or (when that is too much) only
  // what git does not ignore. Nothing is read or zipped.
  filesGet('/files/zip/check', async (c) => {
    const { roots, root, path } = fileTarget(c);
    const dir = rootPath(roots, root);
    const size = (p: ZipPlan | null) => (p ? { files: p.files, bytes: p.bytes } : null);
    const all = await zipPlan(dir, path);
    const check: ZipCheck = { all: size(all), ...(all ? {} : { unignored: size(await zipPlan(dir, path, { unignored: true })) }) };
    return c.json(check);
  });

  // A folder (the root too) as a ZIP file, zipped as it is sent; `unignored=1`: only what git does not
  // ignore. Like any download, it has no type the browser could render here.
  filesGet('/files/zip', async (c) => {
    const { roots, root, path } = fileTarget(c);
    const plan = await zipPlan(rootPath(roots, root), path, { unignored: c.req.query('unignored') === '1', name: zipName(c, root) });
    if (!plan) throw new HttpError(413, t().zipTooBig(FILE_LIMITS.zipItems, FILE_LIMITS.zipBytes / 1024 ** 3));
    const headers = {
      'Content-Type': 'application/zip',
      'Content-Disposition': contentDisposition('attachment', `${plan.name}.zip`),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'no-store',
    };
    if (c.req.method === 'HEAD') return new Response(null, { headers });
    return new Response(Readable.toWeb(Readable.from(zipStream(plan.entries))) as ReadableStream, { headers });
  });

  // --- Changing files in the working directory (the Files panel) ---------------

  /**
   * The working directory a files write names (`root`: a `FileRoot.id`, `cwd` when absent), checked to
   * take writes (`rootReadOnly`: never an agent's worktree) and that no run may be writing in it now
   * (409 `FOLDER_BUSY`). The caller writes at once, without awaiting anything, so that no run can start
   * writing there between this check and its write.
   */
  function writableRoot(convId: string, rootId: unknown): string {
    if (rootId !== undefined && typeof rootId !== 'string') throw new HttpError(400, t().invalidField('root'));
    const conv = getConv(convId);
    const root = fileRoots(conv).find((r) => r.id === (rootId || 'cwd'));
    if (!root) throw new HttpError(404, t().fileRootNotFound);
    const readOnly = rootReadOnly(root, agentFolderOptions(settings));
    if (readOnly) throw new HttpError(403, readOnly);
    let real: string;
    try {
      real = realpathSync(root.path);
    } catch {
      throw new HttpError(404, t().fileRootNotFound);
    }
    if (orchestrator.writingIn(conv.id, real)) throw new HttpError(409, t().filesEdit.busy, FOLDER_BUSY);
    return root.path;
  }

  /** A write's body may be at most `bytes` (413 before it is read in full); the routes' checks are exact. */
  const writeLimit = (bytes: number) => bodyLimit({ maxSize: bytes, onError: (c) => c.json({ error: t().filesEdit.tooLarge }, 413) });

  // A text file saved over the version the panel loaded (`version`), or made new (`version: null`).
  // JSON escapes can make text up to six times longer (`\u0001`), hence the body's limit.
  app.put('/api/conversations/:id/files/text', writeLimit(FILE_EDIT_LIMITS.maxEditBytes * 6 + 64 * 1024), async (c) => {
    const b = await body<Partial<FileSaveRequest>>(c);
    return c.json(saveText(writableRoot(c.req.param('id'), b.root), b.path, b.text, b.version));
  });

  // A file uploaded into a folder (and optional subfolders under `dir`), base64 as attachments are: one a request, a file there replaced only with `replace`.
  app.post('/api/conversations/:id/files/upload', writeLimit(Math.ceil(FILE_EDIT_LIMITS.maxUploadBytes / 3) * 4 + 64 * 1024), async (c) => {
    const b = await body<Partial<FileUploadRequest>>(c);
    return c.json(uploadFile(writableRoot(c.req.param('id'), b.root), b.dir ?? '', b.name, b.data, b.replace === true, b.subdir));
  });

  // A folder (with any missing parents under `dir`) created during a folder upload.
  app.post('/api/conversations/:id/files/folder', writeLimit(64 * 1024), async (c) => {
    const b = await body<Partial<FileFolderRequest>>(c);
    return c.json(createFolder(writableRoot(c.req.param('id'), b.root), b.dir ?? '', b.path));
  });

  // A file or a folder (with all it holds) deleted from the working directory; never the root itself.
  app.delete('/api/conversations/:id/files', async (c) => {
    const b = await body<Partial<FileDeleteRequest>>(c);
    const id = c.req.param('id');
    // Checked and held at once (nothing awaited between), then removed without blocking the server.
    return c.json(await deletePath(writableRoot(id, b.root), b.path, (folder) => orchestrator.holdForFiles(id, folder)));
  });

  /**
   * Opens a single regular file without following symlinks and without blocking on a FIFO, verifies
   * `fstat` is a regular file and not withheld (`withheldFileKeys`), and on Windows re-verifies
   * `lstat` matches the opened inode. Caller owns closing the returned `FileHandle`.
   */
  async function openRegularNoFollow(file: string): Promise<Awaited<ReturnType<typeof open>>> {
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const fh = await open(file, flags);
    try {
      const st = await fh.stat({ bigint: true });
      if (!st.isFile() || withheldFileKeys().has(fileKey(st))) {
        throw Object.assign(new Error('Refused non-regular or withheld file'), { code: 'ELOOP' });
      }
      if (!constants.O_NOFOLLOW) {
        const ls = await lstat(file, { bigint: true });
        if (ls.isSymbolicLink() || !ls.isFile() || ls.dev !== st.dev || ls.ino !== st.ino) {
          throw Object.assign(new Error('Refused symbolic link'), { code: 'ELOOP' });
        }
      }
      return fh;
    } catch (err) {
      await fh.close().catch(() => {});
      throw err;
    }
  }

  /**
   * An image, video or audio file to show, or (`download`) any file to save, so that it can never run in this
   * origin: a download has no type the browser could render, and both are sandboxed. Uses one opened file
   * descriptor for stat and streaming so a concurrent swap to a symlink or FIFO cannot race between checks.
   */
  async function sendFile(c: Context, file: string, download = false): Promise<Response> {
    let fh: Awaited<ReturnType<typeof open>>;
    try {
      fh = await openRegularNoFollow(file);
    } catch {
      throw new HttpError(404, t().fileNotFound);
    }
    let handedOff = false;
    try {
      const { size, mtimeMs } = await fh.stat();
      const etag = `W/"${size}-${Math.floor(mtimeMs)}"`;
      const lastModified = new Date(mtimeMs).toUTCString();
      const headers: Record<string, string> = {
        'Content-Type': download ? 'application/octet-stream' : mediaType(file)!,
        'Content-Disposition': contentDisposition(download ? 'attachment' : 'inline', basename(file)),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        // Agents may write the file again: check before reusing a cached copy.
        'Cache-Control': 'private, no-cache',
        ETag: etag,
        'Last-Modified': lastModified,
        'Accept-Ranges': 'bytes',
      };
      if (c.req.header('if-none-match') === etag) return new Response(null, { status: 304, headers });
      // Videos are fetched in ranges (Safari plays nothing otherwise, and seeking needs them), and a
      // download can go on where it stopped. A download's range of a file that changed since (If-Range,
      // which may not name a weak ETag) is the whole file again; video seeking stays as it was.
      const ifRange = download ? c.req.header('if-range') : undefined;
      const range = !ifRange || ifRange === lastModified ? byteRange(c.req.header('range'), size) : null;
      if (range === 'invalid') return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
      const { start, end } = range ?? { start: 0, end: size - 1 };
      if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      headers['Content-Length'] = String(size ? end - start + 1 : 0);
      const status = range ? 206 : 200;
      // HEAD (asked to check that a file is there) gets the headers only.
      if (c.req.method === 'HEAD' || !size) return new Response(null, { status, headers });
      const length = end - start + 1;
      // Read small files/slices directly so the FileHandle is closed immediately rather than waiting on Response consumption.
      if (length <= 256 * 1024) {
        const buf = Buffer.allocUnsafe(length);
        let filled = 0;
        while (filled < length) {
          const { bytesRead } = await fh.read(buf, filled, length - filled, start + filled);
          if (bytesRead === 0) break;
          filled += bytesRead;
        }
        headers['Content-Length'] = String(filled);
        return new Response(new Uint8Array(buf.buffer, buf.byteOffset, filled), { status, headers });
      }
      const stream = fh.createReadStream({ start, end, autoClose: true });
      const body = Readable.toWeb(stream) as ReadableStream;
      handedOff = true;
      c.req.raw.signal?.addEventListener('abort', () => stream.destroy(), { once: true });
      return new Response(body, { status, headers });
    } finally {
      if (!handedOff) await fh.close().catch(() => {});
    }
  }

  // Edit one of the user's messages: everything after it is dropped and the team answers again.
  app.put('/api/conversations/:id/messages/:messageId', async (c) => {
    const b = await body<{ text?: string }>(c);
    await orchestrator.resend(c.req.param('id'), c.req.param('messageId'), String(b.text ?? ''));
    return c.json({ ok: true }, 202);
  });

  // The user's Send or Discard on something an agent asked to send (the outbox): only this sends it.
  app.post('/api/conversations/:id/outbox/:itemId', async (c) => {
    const { action } = await body<{ action?: unknown }>(c);
    if (action !== 'send' && action !== 'discard') throw new HttpError(400, t().invalidField('action'));
    return c.json(await orchestrator.answerOutbox(c.req.param('id'), c.req.param('itemId'), action));
  });

  // Secrets and fixed commands (docs/architecture.md, "Secrets and fixed commands"). A secrets card's
  // answer: the values go to the credential store for the card's working directory, and never back.
  app.post('/api/conversations/:id/messages/:messageId/secrets/:partId', async (c) => {
    const b = await body<{ values?: unknown; decline?: unknown }>(c);
    const given = b.values && typeof b.values === 'object' && !Array.isArray(b.values) ? (b.values as Record<string, unknown>) : {};
    const values = Object.fromEntries(Object.entries(given).filter((e): e is [string, string] => typeof e[1] === 'string'));
    await orchestrator.answerSecrets(
      c.req.param('id'),
      c.req.param('messageId'),
      c.req.param('partId'),
      b.decline === true ? { decline: true } : { values },
    );
    return c.json({ ok: true });
  });

  // A proposed fixed command's card: save it (with the user's edits) or not, or tell the team about it.
  app.post('/api/conversations/:id/messages/:messageId/commands/:partId', async (c) => {
    const b = await body<{ action?: unknown; edits?: unknown; digest?: unknown }>(c);
    const [id, messageId, partId] = [c.req.param('id'), c.req.param('messageId'), c.req.param('partId')];
    if (b.digest !== undefined && (typeof b.digest !== 'string' || !/^[0-9a-f]{32}$/.test(b.digest))) {
      throw new HttpError(400, t().invalidField('digest'));
    }
    switch (b.action) {
      // The code it would run (`code`), whose digest Save sends back: Save pins that code alone.
      case 'code':
        return c.json(await orchestrator.commandCode(id, messageId, partId, proposalEdits(b.edits)));
      case 'save':
        return c.json(
          await orchestrator.saveCommand(
            id,
            messageId,
            partId,
            proposalEdits(b.edits),
            typeof b.digest === 'string' ? b.digest : undefined,
          ),
        );
      case 'dismiss':
        await orchestrator.dismissCommand(id, messageId, partId);
        return c.json({ ok: true });
      case 'continue':
      case 'share':
        await orchestrator.answerCommand(id, messageId, partId, b.action === 'share');
        return c.json({ ok: true });
      default:
        throw new HttpError(400, t().invalidField('action'));
    }
  });

  // An interactive command's card (docs/architecture.md, "Interactive commands"): the user starts it
  // (never an agent, nor an automation's run), types into it, answers its password helper, cancels it,
  // sends its masked output to the team, or does not run it.
  app.post('/api/conversations/:id/messages/:messageId/interactive/:partId', async (c) => {
    const b = await body<{ action?: unknown; workdir?: unknown; seen?: unknown; text?: unknown; hidden?: unknown; askId?: unknown }>(c);
    const [id, messageId, partId] = [c.req.param('id'), c.req.param('messageId'), c.req.param('partId')];
    const text = () => {
      if (typeof b.text !== 'string') throw new HttpError(400, t().invalidField('text'));
      return b.text;
    };
    switch (b.action) {
      case 'start': {
        const seen = Array.isArray(b.seen) ? b.seen.filter((f): f is string => typeof f === 'string') : [];
        return c.json(await orchestrator.startInteractive(id, messageId, partId, { workdir: b.workdir === true, seen }));
      }
      case 'input':
        orchestrator.interactiveInput(id, messageId, partId, text(), b.hidden === true);
        return c.json({ ok: true });
      case 'answer':
        if (typeof b.askId !== 'string') throw new HttpError(400, t().invalidField('askId'));
        orchestrator.interactiveAnswer(id, messageId, partId, b.askId, b.text === undefined ? undefined : text());
        return c.json({ ok: true });
      case 'cancel':
        orchestrator.cancelInteractive(id, messageId, partId);
        return c.json({ ok: true });
      case 'send':
        await orchestrator.sendInteractive(id, messageId, partId);
        return c.json({ ok: true });
      case 'dismiss':
        await orchestrator.dismissInteractive(id, messageId, partId);
        return c.json({ ok: true });
      default:
        throw new HttpError(400, t().invalidField('action'));
    }
  });

  // Try a saved fixed command of this chat's working directory: in the background, its card follows it.
  // `confirm`: the user confirmed trying one whose runs publish, post or send something.
  app.post('/api/conversations/:id/commands/:commandId/try', async (c) => {
    const b = await body<{ extra?: unknown; stdin?: unknown; confirm?: unknown }>(c);
    if (b.extra !== undefined && (typeof b.extra !== 'string' || b.extra.length > HANDOFF_LIMITS.commandLine)) {
      throw new HttpError(400, t().invalidField('extra'));
    }
    // `stdin`: what the user typed for it to read on its standard input, this run only.
    if (b.stdin !== undefined && typeof b.stdin !== 'string') throw new HttpError(400, t().invalidField('stdin'));
    if (typeof b.stdin === 'string' && new TextEncoder().encode(b.stdin).length > HANDOFF_LIMITS.input) {
      throw new HttpError(400, t().handoffs.inputTooLong(HANDOFF_LIMITS.input));
    }
    if (b.confirm !== undefined && typeof b.confirm !== 'boolean') throw new HttpError(400, t().invalidField('confirm'));
    await orchestrator.tryCommand(c.req.param('id'), c.req.param('commandId'), {
      ...(typeof b.extra === 'string' ? { extra: b.extra } : {}),
      ...(typeof b.stdin === 'string' && b.stdin ? { stdin: b.stdin } : {}),
      ...(b.confirm === true ? { confirm: true } : {}),
    });
    return c.json({ ok: true }, 202);
  });

  // Stop a fixed command's run that this chat's card follows (Try it, the outbox, its schedule): its card says it stopped.
  app.post('/api/conversations/:id/commands/:commandId/stop', (c) => {
    orchestrator.stopCommand(c.req.param('id'), c.req.param('commandId'));
    return c.json({ ok: true });
  });

  // Stop a background job of this chat (its card's Stop): it ends as stopped, and nobody is woken for it.
  app.post('/api/conversations/:id/jobs/:jobId/stop', (c) => {
    orchestrator.stopJob(c.req.param('id'), c.req.param('jobId'));
    return c.json({ ok: true });
  });

  // Approve what changed in a fixed command's code: `digest`, of the code whose diff the user saw (`GET
  // …/diff`), which is pinned again. Nothing runs: Try it, Send or its schedule does that.
  app.post('/api/conversations/:id/commands/:commandId/approve', async (c) => {
    const b = await body<{ digest?: unknown }>(c);
    if (typeof b.digest !== 'string' || !/^[0-9a-f]{32}$/.test(b.digest)) throw new HttpError(400, t().invalidField('digest'));
    await orchestrator.approveCommand(c.req.param('id'), c.req.param('commandId'), b.digest);
    return c.json({ ok: true });
  });

  // The fixed commands of this chat's working directory (the schedule's form offers them).
  app.get('/api/conversations/:id/commands', (c) =>
    c.json(settings.handoffs.commands(orchestrator.handoffFolder(getConv(c.req.param('id'))))),
  );

  // What changed in a fixed command's code since it was pinned, for its card.
  app.get('/api/conversations/:id/commands/:commandId/diff', async (c) =>
    c.json(await orchestrator.commandDiff(c.req.param('id'), c.req.param('commandId'))),
  );

  // Settings: every working directory's secrets (their names) and fixed commands; never a value.
  app.get('/api/handoffs', (c) => c.json({ storage: settings.handoffs.storage, folders: settings.handoffs.folders() }));

  // Settings: replace or remove one of a working directory's secrets, or remove a fixed command.
  app.put('/api/handoffs/secrets', async (c) => {
    const b = await body<{ folder?: unknown; name?: unknown; value?: unknown }>(c);
    const folder = knownHandoffFolder(b.folder);
    if (typeof b.name !== 'string' || typeof b.value !== 'string') throw new HttpError(400, t().invalidField('value'));
    settings.handoffs.setSecrets(folder, { [b.name]: b.value });
    return c.json({ ok: true });
  });
  app.post('/api/handoffs/secrets/delete', async (c) => {
    const b = await body<{ folder?: unknown; name?: unknown }>(c);
    const folder = knownHandoffFolder(b.folder);
    if (typeof b.name !== 'string') throw new HttpError(400, t().invalidField('name'));
    settings.handoffs.deleteSecret(folder, b.name);
    return c.json({ ok: true });
  });
  app.delete('/api/handoffs/commands/:commandId', async (c) => {
    const id = c.req.param('commandId');
    const { pin } = settings.handoffs.deleteCommand(id);
    await dropPin(id, pin);
    orchestrator.forgetCommand(id);
    // The schedules that ran it first run none now (their message alone), rather than failing at each time;
    // one that ran only it has nothing left to do, and is turned off.
    for (const convId of store.schedulesWithCommand(id)) {
      const conv = store.get(convId);
      if (!conv?.schedule || conv.schedule.command !== id) continue;
      const { command: _gone, commandOnly, nextRunAt: _next, ...rest } = conv.schedule;
      conv.schedule = commandOnly ? { ...rest, enabled: false } : { ...rest, ...(_next !== undefined ? { nextRunAt: _next } : {}) };
      store.saveSchedule(conv);
      orchestrator.emitConversation(conv);
    }
    return c.json({ ok: true });
  });

  /** A folder Settings lists (one that has secrets or fixed commands): no other one is given secrets from there. */
  function knownHandoffFolder(value: unknown): string {
    if (typeof value !== 'string' || !settings.handoffs.folders().some((f) => f.folder === value)) {
      throw new HttpError(404, t().invalidField('folder'));
    }
    return value;
  }

  // A hand-over of the chat's browser (`browser_hand_over`): why the user's answer, watcher or input was not taken.
  const handoverRefused = (why: HandoverRefusal | undefined) => {
    if (why === 'missing') throw new HttpError(404, t().handoverNotFound);
    if (why === 'state') throw new HttpError(409, t().handoverNotNow);
    if (why === 'mode') throw new HttpError(400, t().invalidField('mode'));
  };

  // The user's answer to a hand-over of the chat's browser: start it (in a window on the computer Harness
  // Relay runs on, or as a screencast in the chat), decline it, hand it back, or cancel it; with a note
  // to the agent. Only the first answer of each step counts.
  app.post('/api/conversations/:id/handovers/:handoverId', async (c) => {
    const conv = getConv(c.req.param('id'));
    const b = await body<{ action?: unknown; mode?: unknown; note?: unknown }>(c);
    const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, HANDOVER_LIMITS.noteMax) : undefined;
    let answer: HandoverAnswer;
    if (b.action === 'start') {
      if (b.mode !== 'window' && b.mode !== 'screencast' && b.mode !== 'computer') throw new HttpError(400, t().invalidField('mode'));
      answer = { action: 'start', mode: b.mode };
    } else if (b.action === 'done' || b.action === 'cancel') answer = { action: b.action, ...(note ? { note } : {}) };
    else throw new HttpError(400, t().invalidField('action'));
    handoverRefused(handovers.answer(conv.id, c.req.param('handoverId'), answer));
    return c.json({ ok: true });
  });

  // A hand-over's screencast, as SSE, for any signed-in browser (read with fetch: its key in the header):
  // the page's frames (the latest one only, for a browser that falls behind), where it is, the windows
  // it opened and the pages refused, and that it ended.
  app.get('/api/conversations/:id/handovers/:handoverId/screen', (c) => {
    const conv = getConv(c.req.param('id'));
    let frame: HandoverScreenEvent | undefined;
    const queue: HandoverScreenEvent[] = [];
    let ended = false;
    let wake: (() => void) | undefined;
    const watching = handovers.watch(conv.id, c.req.param('handoverId'), (e) => {
      if (e.type === 'frame') frame = e;
      else queue.push(e);
      if (e.type === 'ended') ended = true;
      wake?.();
    });
    if (typeof watching === 'string') handoverRefused(watching);
    const unwatch = watching as () => void;
    c.header('cache-control', 'no-store');
    return streamSSE(c, async (stream) => {
      let revoked = false;
      const unsubRevoke = watchSessionRevoke(c, () => {
        revoked = true;
        unwatch();
        wake?.();
      });
      stream.onAbort(() => {
        unwatch();
        wake?.();
      });
      try {
        while (!stream.aborted && !revoked) {
          while (!stream.aborted && !revoked && (queue.length || (frame && !ended))) {
            const next = queue.length ? queue.shift()! : frame!;
            if (next === frame) frame = undefined;
            await stream.writeSSE({ data: JSON.stringify(next) });
          }
          if (ended || revoked) break;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 15_000);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          wake = undefined;
          if (!stream.aborted && !revoked && !queue.length && !frame && !ended) await stream.writeSSE({ event: 'ping', data: '' });
        }
      } finally {
        unsubRevoke();
        unwatch();
      }
    });
  });

  // What the user does in a hand-over's screencast panel (clicks, scrolls, keys, text, an address,
  // Back and Forward, its size), in order: to the page, while they have it.
  app.post('/api/conversations/:id/handovers/:handoverId/input', async (c) => {
    const conv = getConv(c.req.param('id'));
    const b = await body<{ events?: unknown }>(c);
    const events = checkInputs(b.events);
    if (typeof events === 'string') throw new HttpError(400, t().invalidField('events'));
    handoverRefused(await handovers.input(conv.id, c.req.param('handoverId'), events));
    return c.json({ ok: true });
  });

  // --- The chat's computer (a Cua desktop: `computer/session.ts`) ------------------------------

  // Where the chat's computer stands, who has control, what was done on it lately.
  app.get('/api/conversations/:id/computer', (c) => c.json(computer.view(getConv(c.req.param('id')).id)));

  // The user starts it, takes control (the agents' calls wait), hands it back, or turns it off (suspended).
  app.post('/api/conversations/:id/computer', async (c) => {
    const conv = getConv(c.req.param('id'));
    const b = await body<{ action?: unknown; note?: unknown }>(c);
    const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, HANDOVER_LIMITS.noteMax) : undefined;
    switch (b.action) {
      case 'start':
        try {
          return c.json(computer.turnOn(conv.id));
        } catch (err) {
          throw new HttpError(409, (err as Error).message);
        }
      case 'take':
        return c.json(computer.takeControl(conv.id));
      case 'return':
        return c.json(computer.handBack(conv.id, note));
      case 'stop':
        return c.json(await computer.turnOff(conv.id));
      default:
        throw new HttpError(400, t().invalidField('action'));
    }
  });

  // Settings' download of the desktop image computers are made from (and on macOS and Windows Cua's own
  // Linux VM), in the background, so that a computer's first start takes seconds; GET /api/computer says how
  // it goes. It also starts by itself once Settings installed Cua.
  app.post('/api/computer/image', async (c) => {
    computer.refuseDirectImage();
    computer.startImage();
    return c.json(await computer.settingsView(false, () => store.folders()));
  });

  // Settings' guided container engine setup for Cua on Linux / WSL2: inside the Windows desktop app's
  // `HarnessRelay` WSL2 distro this asks the desktop app to install and start Docker Engine (`docker.io`)
  // as root (no UAC needed); on native Linux / standalone WSL2 it delegates to `appDependencies.installDocker()`.
  app.post('/api/computer/docker/setup', async (c) => {
    computer.refuseDirectImage();
    if (computer.usesBuiltinRuntime()) throw new HttpError(400, t().appInstallManual);
    if (desktopWsl?.status()?.runtime === 'wsl') {
      const outcome = desktopWsl.setupDocker(processInGroup('docker'));
      if (outcome === 'busy') throw new HttpError(409, t().computer.dockerBusy);
      if (outcome !== 'started') throw new HttpError(400, t().appInstallManual);
      return c.json(await computer.settingsView(false, () => store.folders()));
    }
    if (!appDependencies) throw new HttpError(400, t().appInstallManual);
    const view = await appDependencies.dockerView();
    if (view.state !== 'missing' || !view.canInstall) throw new HttpError(400, view.detail ?? t().appInstallManual);
    await appDependencies.installDocker();
    return c.json(await computer.settingsView(false, () => store.folders()));
  });

  // The desktop image's download alone, which Settings polls while it runs (the computers are not listed).
  app.get('/api/computer/image', (c) => c.json({ image: computer.imageState() ?? null }));

  // Settings' Cancel of the desktop image's download: it ends cancelled, and can be started again.
  app.delete('/api/computer/image', (c) => {
    computer.refuseDirectImage();
    computer.cancelImage();
    return c.json({ image: computer.imageState() ?? null });
  });

  // Settings' Remove Cua, in the background: this server's computers, Cua's downloads (unless another
  // sandbox uses them) and Harness Relay's own copy of cua; GET /api/computer says how it goes.
  app.post('/api/computer/remove', async (c) => {
    computer.startRemoval();
    return c.json(await computer.settingsView(false, () => store.folders()));
  });

  // Settings' Roll back, in the background: the copy of Cua Settings' last update replaced, back in place of
  // Harness Relay's own (its computers on turned off first); GET /api/computer says how it goes.
  app.post('/api/computer/rollback', async (c) => {
    computer.startRollback();
    return c.json(await computer.settingsView(false, () => store.folders()));
  });

  // Deletes one of this server's computers by its name (Settings' list), with its disk.
  app.delete('/api/computers/:name', async (c) => {
    if (!(await computer.removeByName(c.req.param('name')))) throw new HttpError(404, t().computer.unknown);
    return c.json({ ok: true });
  });

  // The computer's panel, as SSE for any signed-in browser (read with fetch: its key in the header): its
  // state as it changes, and its screen (the latest frame only, for a browser that falls behind), taken
  // while someone watches.
  app.get('/api/conversations/:id/computer/screen', (c) => {
    const conv = getConv(c.req.param('id'));
    let frame: ComputerScreenEvent | undefined;
    let state: ComputerScreenEvent | undefined;
    let wake: (() => void) | undefined;
    const unwatch = computer.watch(conv.id, (e) => {
      if (e.type === 'frame') frame = e;
      else state = e;
      wake?.();
    });
    c.header('cache-control', 'no-store');
    return streamSSE(c, async (stream) => {
      let revoked = false;
      const unsubRevoke = watchSessionRevoke(c, () => {
        revoked = true;
        unwatch();
        wake?.();
      });
      stream.onAbort(() => {
        unwatch();
        wake?.();
      });
      try {
        while (!stream.aborted && !revoked) {
          while (!stream.aborted && !revoked && (state || frame)) {
            const next = state ?? frame!;
            if (next === state) state = undefined;
            else frame = undefined;
            await stream.writeSSE({ data: JSON.stringify(next) });
          }
          if (revoked) break;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 15_000);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          wake = undefined;
          if (!stream.aborted && !revoked && !state && !frame) await stream.writeSSE({ event: 'ping', data: '' });
        }
      } finally {
        unsubRevoke();
        unwatch();
      }
    });
  });

  // What the user does in the computer's panel (clicks, drags, scrolling, keys, text), in order, while they
  // have control.
  app.post('/api/conversations/:id/computer/input', async (c) => {
    const conv = getConv(c.req.param('id'));
    const b = await body<{ events?: unknown }>(c);
    const events = checkComputerInputs(b.events);
    if (typeof events === 'string') throw new HttpError(400, t().invalidField('events'));
    if (!(await computer.input(conv.id, events))) throw new HttpError(409, t().computer.notYours);
    return c.json({ ok: true });
  });

  // A link to Cua's own viewer of the computer (smoother video, the clipboard), for a browser on this
  // computer, through Harness Relay's proxy: it takes input only while the user has control.
  app.post('/api/conversations/:id/computer/viewer', async (c) => {
    const conv = getConv(c.req.param('id'));
    return c.json(await computer.viewerLink(conv.id));
  });

  // Settings → Common apps → Computer: Cua as found here, whether its computers can run, and the chats'
  // computers. `?check=1` asks Cua what this computer can run (`cua runtime doctor`: seconds).
  app.get('/api/computer', async (c) => c.json(await computer.settingsView(c.req.query('check') === '1', () => store.folders())));

  // Answer an agent's request to do something its permission does not cover.
  app.post('/api/conversations/:id/approvals/:approvalId', async (c) => {
    const b = await body<ApprovalAnswer>(c);
    if (b.grantFolder !== undefined && typeof b.grantFolder !== 'boolean') {
      throw new HttpError(400, t().invalidField('grantFolder'));
    }
    if (b.grantFolder && b.allow) {
      throw new HttpError(400, t().invalidField('grantFolder'));
    }
    orchestrator.answerApproval(c.req.param('id'), c.req.param('approvalId'), b);
    return c.json({ ok: true });
  });

  // Ask the read-only lead member for a plain-language explanation of a pending approval request.
  app.post('/api/conversations/:id/approvals/:approvalId/explain', (c) => {
    orchestrator.explainApproval(c.req.param('id'), c.req.param('approvalId'));
    return c.json({ ok: true });
  });

  // A steps card (an agent's <steps> block), while the team waits for the user: tick a step as they go
  // (or untick it), kept for every browser.
  app.put('/api/conversations/:id/messages/:messageId/steps/:index', async (c) => {
    const { done } = await body<{ done?: unknown }>(c);
    if (typeof done !== 'boolean') throw new HttpError(400, t().invalidField('done'));
    const index = Number(c.req.param('index'));
    if (!Number.isSafeInteger(index) || index < 0) throw new HttpError(400, t().invalidField('index'));
    orchestrator.tickStep(c.req.param('id'), c.req.param('messageId'), index, done);
    return c.json({ ok: true });
  });

  // Answer it: the steps done (by index), the one the user is stuck at, a note. Their answer is posted as
  // their message, and the team goes on as after an answer to a question: the agent that asked first.
  app.post('/api/conversations/:id/messages/:messageId/steps/answer', async (c) => {
    const b = await body<{ done?: unknown; stuckAt?: unknown; note?: unknown }>(c);
    const index = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
    if (!Array.isArray(b.done) || !b.done.every(index)) throw new HttpError(400, t().invalidField('done'));
    if (b.stuckAt !== undefined && !index(b.stuckAt)) throw new HttpError(400, t().invalidField('stuckAt'));
    if (b.note !== undefined && typeof b.note !== 'string') throw new HttpError(400, t().invalidField('note'));
    const { queued } = await orchestrator.answerSteps(c.req.param('id'), c.req.param('messageId'), {
      done: [...new Set(b.done as number[])],
      ...(b.stuckAt !== undefined ? { stuckAt: b.stuckAt as number } : {}),
      ...(b.note !== undefined ? { note: b.note } : {}),
    });
    return c.json({ ok: true, queued }, 202);
  });

  // Answer an interactive `ui` card (`relay-ui`): validates values against the original spec, records the
  // answer on the part, posts the readable summary + structured `<ui_response>` and resumes the asking agent.
  app.post('/api/conversations/:id/messages/:messageId/ui-answer', async (c) => {
    const b = await body<{ partId?: unknown; values?: unknown; delegated?: unknown }>(c);
    if (typeof b.partId !== 'string' || !b.partId.trim()) throw new HttpError(400, t().invalidField('partId'));
    if (b.delegated !== undefined && typeof b.delegated !== 'boolean') throw new HttpError(400, t().invalidField('delegated'));
    const res = await orchestrator.answerUi(c.req.param('id'), c.req.param('messageId'), b.partId.trim(), b.values, b.delegated === true);
    return c.json({ ok: true, queued: res.queued, summary: res.summary }, 202);
  });

  // Let an agent answer again: its reply and everything after it are dropped.
  app.post('/api/conversations/:id/messages/:messageId/retry', async (c) => {
    await orchestrator.retry(c.req.param('id'), c.req.param('messageId'));
    return c.json({ ok: true }, 202);
  });

  // A member's turn put off until its plan's usage limit resets (`ChatMessage.limitRetryAt`): called off, so the
  // member does not take it again by itself.
  app.delete('/api/conversations/:id/messages/:messageId/limit-retry', (c) => {
    orchestrator.cancelLimitRetry(c.req.param('id'), c.req.param('messageId'));
    return c.json({ ok: true });
  });

  // Have the replies reviewed again: the lead review that failed or was skipped, its card ending the chat.
  app.post('/api/conversations/:id/messages/:messageId/review', async (c) => {
    await orchestrator.reviewAgain(c.req.param('id'), c.req.param('messageId'));
    return c.json({ ok: true }, 202);
  });

  // Team checks: the latest result's card. Check it again (a new result after it), go on without it
  // passing (what waits in the queue goes), or ask a member to fix it (a turn of its own).
  // `confirm`: run the commands the run's changes kept from running (it changed what they read).
  app.post('/api/conversations/:id/checks/:messageId/recheck', async (c) => {
    const b = await body<{ confirm?: unknown }>(c);
    return c.json(await orchestrator.recheckChecks(c.req.param('id'), c.req.param('messageId'), { confirm: b.confirm === true }));
  });

  // Run one command of the list being edited on the working directories as they are now, as the
  // checks would with the permission Team settings shows (`permission`), and say how it went (Team
  // settings' "Try it"); nothing is posted.
  app.post('/api/conversations/:id/checks/try', async (c) => {
    const b = await body<{ command?: unknown; permission?: unknown }>(c);
    const [command] = validateChecks({ commands: [b.command] }).commands ?? [];
    if (!command) throw new HttpError(400, t().invalidField('command'));
    if (b.permission !== undefined && !PERMISSION_ORDER.includes(b.permission as Permission))
      throw new HttpError(400, t().invalidField('permission'));
    return c.json(await orchestrator.tryCheckCommand(c.req.param('id'), command, b.permission as Permission | undefined));
  });

  // What team checks' commands can do on this computer: its system, and why Harness Relay's sandbox
  // cannot start here, if it cannot (below full access they then cannot run).
  app.get('/api/checks/environment', async (c) => c.json(await checksEnvironment(orchestrator.checkCommandDeps)));

  // The team checks editor asks the lead agent to draft its rules: for a conversation or a new chat it
  // reads the project first, read-only. Shown in the editor until the user saves it; nothing runs here.
  app.post('/api/checks/draft', async (c) =>
    c.json(await orchestrator.drafts.checks(await body<Record<string, unknown>>(c), c.req.raw.signal)),
  );

  app.post('/api/conversations/:id/checks/:messageId/skip', (c) =>
    c.json(orchestrator.skipChecks(c.req.param('id'), c.req.param('messageId'))),
  );

  app.post('/api/conversations/:id/checks/:messageId/fix', async (c) => {
    const b = await body<{ agentId?: unknown }>(c);
    if (typeof b.agentId !== 'string' || !b.agentId) throw new HttpError(400, t().invalidField('agentId'));
    await orchestrator.fixChecks(c.req.param('id'), c.req.param('messageId'), b.agentId);
    return c.json({ ok: true }, 202);
  });

  // Branch the conversation from an agent's reply: a new conversation with the messages up to and
  // including it, which goes on from there on its own (this one stays as it is). Answers with it.
  app.get('/api/conversations/:id/branch-point', (c) => c.json(orchestrator.branchPoint(c.req.param('id'), c.req.query('messageId'))));
  app.post('/api/conversations/:id/messages/:messageId/branch', async (c) => {
    const kind = c.req.query('kind') ?? 'child';
    if (kind !== 'child' && kind !== 'topic') throw new HttpError(400, t().badBranchKind);
    return c.json(forClient(await orchestrator.branch(c.req.param('id'), c.req.param('messageId'), kind)));
  });

  // Skip a lead-member team-design clarification pause and design the team immediately.
  app.post('/api/conversations/:id/clarify/skip', async (c) => {
    await orchestrator.skipDesignClarify(c.req.param('id'));
    return c.json({ ok: true }, 202);
  });

  // Accept the team the lead agent designed for a question (auto team); that team then answers it.
  app.post('/api/conversations/:id/messages/:messageId/confirm-plan', async (c) => {
    const rawText = await c.req.text();
    let parsed: unknown;
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
    }
    const { applyRecommendations } = validateConfirmPlanBody(parsed);
    const ready = applyRecommendations?.length ? await recommendationReadiness() : undefined;
    orchestrator.confirmPlan(c.req.param('id'), c.req.param('messageId'), applyRecommendations, ready);
    return c.json({ ok: true });
  });

  // Apply recommended tools from an already-confirmed (or auto-confirmed) team plan for subsequent turns.
  app.post('/api/conversations/:id/messages/:messageId/recommendations/apply', async (c) => {
    const b = await body<{ itemIds?: unknown }>(c);
    const { itemIds } = validateRecommendationApply({ itemIds: b.itemIds, mode: 'on-demand' });
    const res = orchestrator.applyPlanRecommendations(
      c.req.param('id'),
      c.req.param('messageId'),
      itemIds,
      await recommendationReadiness(),
    );
    return c.json(res);
  });

  // Dismiss a recommended tool on a plan card (optionally disabling it globally from future Auto Team proposals).
  app.post('/api/conversations/:id/messages/:messageId/recommendations/dismiss', async (c) => {
    const b = await body<{ itemId?: unknown; disable?: unknown }>(c);
    const itemId = validateRecommendationId({ itemId: b.itemId });
    if (b.disable !== undefined && typeof b.disable !== 'boolean') throw new HttpError(400, t().invalidField('disable'));
    orchestrator.dismissPlanRecommendation(c.req.param('id'), c.req.param('messageId'), itemId, Boolean(b.disable));
    return c.json({ ok: true });
  });

  // Lead review on or off, at any time (the team design card's box): read when the team has answered.
  app.put('/api/conversations/:id/lead-review', async (c) => {
    const b = await body<{ on?: unknown }>(c);
    if (typeof b.on !== 'boolean') throw new HttpError(400, t().invalidField('on'));
    const conv = orchestrator.setLeadReview(c.req.param('id'), b.on);
    return c.json({ leadReview: Boolean(conv.settings.leadReview) });
  });

  // Steering on or off, at any time (Team settings' box, also while the team replies): read as each message is sent.
  app.put('/api/conversations/:id/steer', async (c) => {
    const b = await body<{ on?: unknown }>(c);
    if (typeof b.on !== 'boolean') throw new HttpError(400, t().invalidField('on'));
    const conv = orchestrator.setSteer(c.req.param('id'), b.on);
    return c.json({ steer: Boolean(conv.settings.steer) });
  });

  // Decline it: the current team stays, and answers the question.
  app.post('/api/conversations/:id/messages/:messageId/decline-plan', async (c) => {
    orchestrator.declinePlan(c.req.param('id'), c.req.param('messageId'));
    return c.json({ ok: true });
  });

  // Save a team the lead agent designed (auto team) as a template.
  app.post('/api/conversations/:id/messages/:messageId/save-plan', async (c) => {
    const b = await body<{ name?: string }>(c);
    return c.json(orchestrator.savePlanAsPreset(c.req.param('id'), c.req.param('messageId'), b.name));
  });

  // Ask the lead agent to change the team being edited in the team drawer (the drawer's team comes
  // along). It returns the changed team, which the drawer shows until the user saves it; nothing in the
  // conversation changes here. Closing the request (the drawer, or Stop) stops the lead agent.
  app.post('/api/conversations/:id/revise-team', async (c) => {
    const b = await body<{ request?: unknown; agents?: unknown; settings?: unknown }>(c);
    return c.json(await orchestrator.reviseTeam(c.req.param('id'), b, c.req.raw.signal));
  });

  // Changes made by agents: per-message diff, per-agent (worktree) diff, and applying a worktree result.
  app.get('/api/conversations/:id/messages/:messageId/diff', async (c) =>
    c.text(await orchestrator.messageDiff(c.req.param('id'), c.req.param('messageId'))),
  );

  app.get('/api/conversations/:id/agents/:agentId/diff', async (c) =>
    c.text(await orchestrator.agentDiff(c.req.param('id'), c.req.param('agentId'))),
  );

  // Team checks run first, on the folders with the result in them: one that does not pass is not
  // applied (`held`: its card's id), unless `force` (the card's "Apply anyway").
  app.post('/api/conversations/:id/agents/:agentId/apply', async (c) => {
    // No body at all (as before `force`) is an apply with the checks.
    const text = await c.req.text();
    type ApplyBody = { force?: unknown; confirm?: unknown } | null;
    let b: ApplyBody = null;
    if (text.trim()) {
      try {
        b = JSON.parse(text) as ApplyBody;
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
    }
    // `confirm`: the result changed what the commands read, and the user had them run all the same.
    const { files, held } = await orchestrator.applyAgentWork(c.req.param('id'), c.req.param('agentId'), {
      force: b?.force === true,
      confirm: b?.confirm === true,
    });
    return c.json({ ok: true, files, ...(held ? { held } : {}) });
  });

  app.post('/api/conversations/:id/stop', (c) => {
    orchestrator.stop(c.req.param('id'));
    return c.json({ ok: true });
  });

  app.get('/api/conversations/:id/events', (c) => {
    const conv = getConv(c.req.param('id'));
    const SSE_MAX_QUEUE_BYTES = 4 * 1024 * 1024;
    const SSE_MAX_QUEUE_EVENTS = 2_000;
    return streamSSE(c, async (stream) => {
      let closed = false;
      let overflowed = false;
      let wake: (() => void) | undefined;
      // The snapshot is queued first after subscribing so every event the listener receives happened
      // after it. All writes flow through one serial bounded queue so slow/stalled clients cannot
      // accumulate unbounded in-flight write promises in server RAM.
      const queue: string[] = [];
      let queuedBytes = 0;
      const notify = () => {
        const w = wake;
        wake = undefined;
        w?.();
      };
      const enqueue = (payload: string) => {
        if (closed || stream.aborted) return;
        const bytes = Buffer.byteLength(payload);
        // Allow a single event when the backlog is empty so legitimate large events never disconnect healthy clients;
        // once a slow/stalled client builds a backlog past the cap, clear immediately and abort so RAM frees at once.
        if (queue.length > 0 && (queue.length >= SSE_MAX_QUEUE_EVENTS || queuedBytes + bytes > SSE_MAX_QUEUE_BYTES)) {
          overflowed = true;
          closed = true;
          queue.length = 0;
          queuedBytes = 0;
          unsubscribe();
          stream.abort();
          notify();
          return;
        }
        queue.push(payload);
        queuedBytes += bytes;
        notify();
      };
      const unsubscribe = hub.subscribe(conv.id, (e) => {
        if (closed) return;
        enqueue(JSON.stringify(e));
      });
      const unsubRevoke = watchSessionRevoke(c, () => {
        closed = true;
        unsubscribe();
        notify();
      });
      stream.onAbort(() => {
        closed = true;
        unsubscribe();
        notify();
      });
      try {
        const snapshot = JSON.stringify({
          type: 'snapshot',
          conversation: clientConv(conv),
          running: orchestrator.isRunning(conv.id),
          activeAgentIds: orchestrator.activeAgentIds(conv.id),
          commandRunning: orchestrator.commandRunning(conv.id),
          folderHeld: orchestrator.folderHeld(conv.id),
          preparing: orchestrator.isPreparing(conv.id),
        });
        if (!closed && !stream.aborted) await stream.writeSSE({ data: snapshot });
        // Opened: its folders' change tracking prepared ahead of the first turn (once each).
        if (!closed && !stream.aborted) orchestrator.warmTracking(conv);
        while (!stream.aborted && !closed) {
          if (queue.length) {
            const next = queue.shift()!;
            queuedBytes = Math.max(0, queuedBytes - Buffer.byteLength(next));
            await stream.writeSSE({ data: next });
            continue;
          }
          let timedOut = false;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              timedOut = true;
              resolve();
            }, 15_000);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          wake = undefined;
          if (timedOut && !stream.aborted && !closed && !queue.length) {
            await stream.writeSSE({ event: 'ping', data: '' });
          }
        }
        if (overflowed) queue.length = 0;
      } finally {
        unsubRevoke();
        unsubscribe();
      }
    });
  });

  orchestrator.workspaceOps ??= ops;
  registerWorkspaceOpsRoutes(app, { ops, orchestrator, store, settings, hub, tunnel: channelTunnel });

  // --- External bots (Remote MCP + OAuth 2.1 + Outbound Webhooks) ---------------------

  const botWebhooks =
    externalBotWebhooks ??
    new ExternalBotWebhooks({
      store: externalBots,
      settings: () => settings.externalBotsSettings(),
      browserInFront: () => Boolean(alerts?.anyInFront()),
    });

  const sharedTunnelRequests = new WeakSet<Request>();

  const hostMatchesPublicOrigin = (host: string, pub: string | undefined, allowBareHostname = false): boolean => {
    if (!pub) return false;
    try {
      const u = new URL(pub);
      const reqHost = host.trim().toLowerCase();
      if (allowBareHostname && reqHost === u.hostname.toLowerCase()) return true;
      if (u.port) return reqHost === u.host.toLowerCase();
      return reqHost === u.hostname.toLowerCase() || reqHost === `${u.hostname.toLowerCase()}:443`;
    } catch {
      return false;
    }
  };

  const effectiveExternalBotPublicOrigin = (cfg: ExternalBotsSettings): string | undefined =>
    cfg.publicOrigin ?? channelTunnel.activePublicUrl();

  const privateUiBase = async (): Promise<string> => {
    if (phoneAddress) {
      const phone = await Promise.resolve(phoneAddress()).catch(() => undefined);
      if (phone) return phone.replace(/\/+$/, '');
    }
    return `http://127.0.0.1:${servingPort()}`;
  };

  const externalBotBaseUrl = (c: Context, cfg: ExternalBotsSettings): string => {
    const pub = effectiveExternalBotPublicOrigin(cfg);
    if (pub) return pub;
    const host = c.req.header('host') || `127.0.0.1:${servingPort()}`;
    const fwdProto = (c.req.header('x-forwarded-proto') ?? '').split(',')[0]?.trim().toLowerCase();
    const proto = hostAllowed(host) && fwdProto === 'https' ? 'https' : c.req.url.startsWith('https://') ? 'https' : 'http';
    return `${proto}://${host}`;
  };

  const externalBotHostAllowed = (host: string, rawReq?: Request): boolean => {
    if (hostAllowed(host)) return true;
    const pub = settings.externalBotsSettings().publicOrigin;
    if (hostMatchesPublicOrigin(host, pub)) return true;
    const tunnelUrl = channelTunnel.activePublicUrl();
    const viaTunnel = Boolean(rawReq && sharedTunnelRequests.has(rawReq));
    return hostMatchesPublicOrigin(host, tunnelUrl, viaTunnel);
  };

  // Wire bot-owned conversation run outcomes to signed HTTPS outbound webhooks (non-blocking).
  orchestrator.onExternalBotEvent?.((ev) => {
    const eventName =
      ev.status === 'budget_exceeded'
        ? 'task.budget_exceeded'
        : ev.status === 'needs_user'
          ? 'task.needs_user'
          : ev.status === 'error'
            ? 'task.error'
            : 'task.done';
    void (async () => {
      const base = await privateUiBase();
      await botWebhooks.deliver({
        event: eventName,
        clientId: ev.clientId,
        conversationId: ev.conversationId,
        title: ev.title,
        status: ev.status,
        summary: ev.summary,
        urgent: ev.urgent,
        url: `${base}/#/c/${encodeURIComponent(ev.conversationId)}`,
      });
    })().catch(() => undefined);
  });

  const externalBotsView = async (c: Context): Promise<ExternalBotsView> => {
    const cfg = settings.externalBotsSettings();
    const localBase = `http://127.0.0.1:${servingPort()}`;
    const sharedTunnelUrl = channelTunnel.activePublicUrl();
    const sharedTunnelProvider = channelTunnel.activeProvider();
    let publicBase = effectiveExternalBotPublicOrigin(cfg);
    if (!publicBase && phoneAddress) {
      const phone = await Promise.resolve(phoneAddress()).catch(() => undefined);
      if (phone) publicBase = phone.replace(/\/+$/, '');
    }
    const effectiveBase = publicBase ?? externalBotBaseUrl(c, cfg);
    return {
      settings: cfg,
      localMcpUrl: `${localBase}/mcp/external`,
      mcpUrl: `${effectiveBase}/mcp/external`,
      oauthMetadataUrl: `${effectiveBase}/.well-known/oauth-protected-resource/mcp/external`,
      ...(sharedTunnelUrl ? { sharedTunnelUrl } : {}),
      ...(sharedTunnelProvider ? { sharedTunnelProvider } : {}),
      clients: externalBots.listClients(),
      activeBotRuns: orchestrator.activeExternalBotRuns?.() ?? 0,
    };
  };

  app.get('/api/external-bots', async (c) => c.json(await externalBotsView(c)));

  app.put('/api/external-bots', async (c) => {
    const b = await body<Record<string, unknown>>(c);
    const patch: Partial<ExternalBotsSettings> = {};
    if (b.enabled !== undefined) {
      if (typeof b.enabled !== 'boolean') throw new HttpError(400, t().invalidField('enabled'));
      patch.enabled = b.enabled;
    }
    if (b.publicOrigin !== undefined) {
      if (b.publicOrigin === null || b.publicOrigin === '') {
        patch.publicOrigin = undefined;
      } else if (typeof b.publicOrigin === 'string') {
        const checked = normalizeExternalBotPublicOrigin(b.publicOrigin);
        if (checked.error) throw new HttpError(400, t().invalidField('publicOrigin'));
        patch.publicOrigin = checked.value;
      } else {
        throw new HttpError(400, t().invalidField('publicOrigin'));
      }
    }
    if (b.maxPermission !== undefined) {
      if (typeof b.maxPermission !== 'string' || !(EXTERNAL_BOT_MAX_PERMISSIONS as readonly string[]).includes(b.maxPermission)) {
        throw new HttpError(400, t().invalidField('maxPermission'));
      }
      const nextPerm = b.maxPermission as ExternalBotMaxPermission;
      const curPerm = settings.externalBotsSettings().maxPermission;
      if (nextPerm === 'full' && curPerm !== 'full' && b.confirmFullAccess !== true) {
        throw new HttpError(400, t().invalidField('confirmFullAccess'));
      }
      patch.maxPermission = nextPerm;
    }
    if (b.approvals !== undefined) {
      if (typeof b.approvals !== 'string' || !(EXTERNAL_BOT_APPROVAL_POLICIES as readonly string[]).includes(b.approvals)) {
        throw new HttpError(400, t().invalidField('approvals'));
      }
      patch.approvals = b.approvals as ExternalBotApprovalPolicy;
    }
    if (b.maxConcurrentRuns !== undefined) {
      if (
        typeof b.maxConcurrentRuns !== 'number' ||
        !Number.isInteger(b.maxConcurrentRuns) ||
        b.maxConcurrentRuns < 1 ||
        b.maxConcurrentRuns > 5
      ) {
        throw new HttpError(400, t().invalidField('maxConcurrentRuns'));
      }
      patch.maxConcurrentRuns = b.maxConcurrentRuns;
    }
    if (b.defaultBudgetUsd !== undefined) {
      if (b.defaultBudgetUsd === null || b.defaultBudgetUsd === '') {
        patch.defaultBudgetUsd = undefined;
      } else if (
        typeof b.defaultBudgetUsd === 'number' &&
        Number.isFinite(b.defaultBudgetUsd) &&
        b.defaultBudgetUsd > 0 &&
        b.defaultBudgetUsd <= 500
      ) {
        patch.defaultBudgetUsd = b.defaultBudgetUsd;
      } else {
        throw new HttpError(400, t().invalidField('defaultBudgetUsd'));
      }
    }
    if (b.groupName !== undefined) {
      if (typeof b.groupName !== 'string' || !b.groupName.trim()) throw new HttpError(400, t().invalidField('groupName'));
      patch.groupName = b.groupName.trim();
    }
    if (b.quietWhenBrowserActive !== undefined) {
      if (typeof b.quietWhenBrowserActive !== 'boolean') throw new HttpError(400, t().invalidField('quietWhenBrowserActive'));
      patch.quietWhenBrowserActive = b.quietWhenBrowserActive;
    }
    settings.setExternalBotsSettings(patch);
    return c.json(await externalBotsView(c));
  });

  app.post('/api/external-bots/tokens', async (c) => {
    const b = await body<{ name?: unknown; preset?: unknown; scope?: unknown; webhookUrl?: unknown }>(c);
    if (typeof b.name !== 'string' || !b.name.trim()) throw new HttpError(400, t().invalidField('name'));
    const scope: ExternalBotScope = b.scope === 'write' ? 'write' : 'read';
    const preset: ExternalBotPreset | undefined =
      typeof b.preset === 'string' && (EXTERNAL_BOT_PRESETS as readonly string[]).includes(b.preset)
        ? (b.preset as ExternalBotPreset)
        : undefined;
    let webhookUrl: string | undefined;
    if (typeof b.webhookUrl === 'string' && b.webhookUrl.trim()) {
      const checked = normalizeExternalBotWebhookUrl(b.webhookUrl);
      if (checked.error) throw new HttpError(400, t().invalidField('webhookUrl'));
      webhookUrl = checked.value;
    }
    try {
      const created = externalBots.createClientWithToken({
        name: b.name.trim(),
        ...(preset ? { preset } : {}),
        scope,
        ...(webhookUrl ? { webhookUrl } : {}),
      });
      return c.json(created, 201);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
  });

  app.patch('/api/external-bots/clients/:id', async (c) => {
    const id = c.req.param('id');
    const b = await body<{ name?: unknown; scope?: unknown; webhookUrl?: unknown; rotateWebhookSecret?: unknown }>(c);
    const patch: { name?: string; scope?: ExternalBotScope; webhookUrl?: string | null; rotateWebhookSecret?: boolean } = {};
    if (b.name !== undefined) {
      if (typeof b.name !== 'string' || !b.name.trim()) throw new HttpError(400, t().invalidField('name'));
      patch.name = b.name.trim();
    }
    if (b.scope !== undefined) {
      if (b.scope !== 'read' && b.scope !== 'write') throw new HttpError(400, t().invalidField('scope'));
      patch.scope = b.scope;
    }
    if (b.webhookUrl !== undefined) {
      if (b.webhookUrl === null || b.webhookUrl === '') patch.webhookUrl = null;
      else if (typeof b.webhookUrl === 'string') {
        const checked = normalizeExternalBotWebhookUrl(b.webhookUrl);
        if (checked.error) throw new HttpError(400, t().invalidField('webhookUrl'));
        patch.webhookUrl = checked.value ?? null;
      } else {
        throw new HttpError(400, t().invalidField('webhookUrl'));
      }
    }
    if (b.rotateWebhookSecret === true) patch.rotateWebhookSecret = true;
    try {
      const updated = externalBots.updateClient(id, patch);
      if (!updated) throw new HttpError(404, 'External bot client not found');
      return c.json(updated);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, (err as Error).message);
    }
  });

  app.post('/api/external-bots/clients/:id/webhook/test', async (c) => {
    const id = c.req.param('id');
    if (!externalBots.getClient(id)) throw new HttpError(404, 'External bot client not found');
    const cfg = settings.externalBotsSettings();
    const res = await botWebhooks.test(id, externalBotBaseUrl(c, cfg));
    if (!res.sent) throw new HttpError(400, res.error ?? res.skippedReason ?? 'Webhook delivery failed');
    return c.json({ ok: true, status: res.status });
  });

  app.delete('/api/external-bots/clients/:id', (c) => {
    const id = c.req.param('id');
    if (!externalBots.revokeClient(id)) throw new HttpError(404, 'External bot client not found');
    return c.json({ ok: true });
  });

  // OAuth 2.1 browser consent API (signed-in browser only).
  app.get('/api/external-bots/oauth/pending/:requestId', (c) => {
    const cfg = settings.externalBotsSettings();
    if (!cfg.enabled) throw new HttpError(404, 'External bots are disabled');
    const pending = externalBots.getPendingConsent(c.req.param('requestId'), cfg.maxPermission);
    if (!pending) throw new HttpError(404, 'Authorization request not found or expired');
    return c.json(pending);
  });

  app.post('/api/external-bots/oauth/pending/:requestId/decision', async (c) => {
    const cfg = settings.externalBotsSettings();
    if (!cfg.enabled) throw new HttpError(404, 'External bots are disabled');
    const b = await body<{ approve?: unknown; scope?: unknown }>(c);
    if (typeof b.approve !== 'boolean') throw new HttpError(400, t().invalidField('approve'));
    const grantedScope: ExternalBotScope = b.scope === 'write' ? 'write' : 'read';
    const decided = externalBots.decidePendingConsent(c.req.param('requestId'), {
      approve: b.approve,
      grantedScope,
    });
    if (!decided) throw new HttpError(404, 'Authorization request not found or expired');
    return c.json(decided);
  });

  // Isolated sub-app for External Bot OAuth 2.1 + Streamable HTTP MCP routes.
  // Mounted on both the main `app` (for direct loopback / custom reverse-proxy access) AND on the
  // shared `channelTunnel` isolated public ingress (never exposing `/`, `/api/*`, or browser auth).
  // Mirrors `route_gate` in `bend/external_bots.bend`: disabled returns 404 BEFORE Host checks.
  const externalBotApp = new Hono();
  for (const prefix of [
    '/mcp/external',
    '/mcp/external/*',
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/*',
    '/.well-known/oauth-authorization-server',
  ]) {
    externalBotApp.use(prefix, async (c, next) => {
      const host = c.req.header('host') ?? '';
      const decision = externalBotRouteGate(settings.externalBotsSettings().enabled, externalBotHostAllowed(host, c.req.raw));
      if (decision === 'not_found') return c.json({ error: 'External bots are disabled' }, 404);
      if (decision === 'forbidden_host') return c.json({ error: 'Forbidden host' }, 403);
      await next();
    });
  }

  mountExternalBotRoutes(externalBotApp, {
    externalBots,
    store,
    settings,
    orchestrator,
    defaultCwds,
    baseUrlFor: externalBotBaseUrl,
    uiBaseFor: async (c, cfg) =>
      sharedTunnelRequests.has(c.req.raw) || effectiveExternalBotPublicOrigin(cfg) ? await privateUiBase() : externalBotBaseUrl(c, cfg),
    consentOriginFor: async (c) => {
      // Requests coming through the shared isolated public ingress never serve the Web UI (`/`).
      if (sharedTunnelRequests.has(c.req.raw)) {
        return { sameOrigin: false, uiBase: await privateUiBase() };
      }
      const host = c.req.header('host') ?? '';
      const cfg = settings.externalBotsSettings();
      const effectivePub = effectiveExternalBotPublicOrigin(cfg);
      // Split-tunnel requests arriving on `publicOrigin` (including Tailscale Funnel on `:8443` sharing
      // the same hostname as Tailscale Serve on `:443`) only expose `/mcp/external*` and `/.well-known/oauth-*`,
      // so serve the zero-JS handoff page unless `publicOrigin` is identical to the private UI origin.
      if (hostMatchesPublicOrigin(host, effectivePub)) {
        const uiBase = await privateUiBase();
        if (effectivePub && uiBase.toLowerCase() === effectivePub.toLowerCase()) {
          return { sameOrigin: true, uiBase: '' };
        }
        return { sameOrigin: false, uiBase };
      }
      if (hostAllowed(host)) return { sameOrigin: true, uiBase: '' };
      return { sameOrigin: false, uiBase: await privateUiBase() };
    },
  });

  app.route('/', externalBotApp);

  // Share the isolated public HTTPS ingress (`ChannelTunnelService`) cleanly between Inbound Channels
  // and External Bots with zero port 8443 conflict and zero exposure of `/` or `/api/*`.
  channelTunnel.setExternalBotHandler(
    async (req) => {
      sharedTunnelRequests.add(req);
      return externalBotApp.fetch(req);
    },
    () => settings.externalBotsSettings().enabled,
  );

  return app;
}

/** A list kept as a template's own, without the mark of Settings' default it may have been copied from. */
function ownChecks(list: CheckList | undefined): { checks?: CheckList } {
  if (!list) return {};
  const { fromDefault: _copied, ...own } = list;
  return { checks: own };
}
