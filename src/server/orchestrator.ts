import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { mergeCompactionUsage } from '../shared/compaction';
import { isDefaultMeetingTitle, isMeetingSummaryRequest, meetingSummaryTitleFrom } from '../shared/meeting';
import { projectLedgerNeedsReview, splitLedgerBlocks } from '../shared/projectLedger';
import { clampExternalBotPermission, externalBotNeedsUserEmitAllowed, externalBotRunEndWebhookAllowed } from '../shared/externalBots';
import { RunAdmissionGate, type RunEntryPoint } from '../shared/runAdmission';
import { taskProgressDone } from '../shared/projectProgress';
import {
  projectAskCanEdit,
  projectAskCanSend,
  projectAskCommitAllowed,
  projectAskDeleteAllowed,
  projectAskHasContent,
} from '../shared/projectAsk';
import { workspaceAskCanSend, workspaceAskCommitAllowed, workspaceAskHasContent } from '../shared/workspaceAsk';
import { sanitizeAskHistory } from './projectAsk';
import {
  canApplyPlanRecommendation,
  canAutoProceedPlan,
  recommendedToolById,
  shouldAutoApplyPlanRecommendations,
  shouldAwaitPlanConfirmation,
} from '../shared/recommendedTools';
import type { AppPreviews } from './appPreviews';
import { claudeProviderSwitch } from './agentEnv';
import { claudeEndpointUrl, claudeUserSettings } from './agents/claude';
import { codexFirstPartyOpenAiEligible } from './agents/codex';
import { GROK_CLI_CHAT_PROXY_UPSTREAM, GROK_XAI_API_UPSTREAM, grokFirstPartyProxyTargets } from './agents/grok';
import { diffProxyMetrics, proxyRouteEligible, type LlmCostProxy, type ProxyRouteHandle, type ProxyRouteMetrics } from './llmCostProxy';
import { workspaceHasMinFiles, workspaceIndexGranted } from './workspaceIndex';
import { conversationHasPreviewCandidate } from './previewObserve';
import type {
  Suggestion,
  BudgetCheckHit,
  BudgetLimit,
  BudgetStatus,
  BudgetUsage,
  CheckCommand,
  CheckOutcome,
  CompactionUsage,
  DurableCheckpoint,
  DurableRunOrigin,
  DurableRunRecord,
  DurableSignalRecord,
  DurableTimerRecord,
  Permission,
  ChecksResult,
  ConversationSettings,
  TeamPlan,
  AgentConfig,
  AgentSessionState,
  ApprovalAnswer,
  ApprovalReview,
  AgentWorktree,
  BranchPart,
  BranchPoint,
  ConversationBranchKind,
  ChatMessage,
  Conversation,
  ConversationBranch,
  ConversationGroup,
  ConversationSchedule,
  EventSource,
  FileChange,
  LeadReview,
  MessageChanges,
  DecisionUsage,
  PlanRecommendedTool,
  PlanUsage,
  RelayToolGroup,
  ReportedUsage,
  MessagePart,
  MemoryPartNote,
  HandoverPart,
  OutboxItem,
  Lang,
  PlannedThread,
  TaskBoard,
  TaskPartAction,
  TaskThread,
  ProgressStatus,
  Provider,
  ScheduleProposal,
  ScheduleProposalStatus,
  LeadAgentSettings,
  RunPause,
  RunResume,
  RunErrorKind,
  ProviderModels,
  TrackedRun,
  TeamPreset,
  TeamRevision,
  CheckFinding,
  CodeViewFile,
  CommandProposal,
  FixedCommand,
  FixedCommandRun,
  InteractiveSession,
  SecretAsk,
  ShareWorkOptions,
  HandoffBlock,
  ProjectAskHistoryEntry,
  ProjectAskStartResponse,
  ProjectAskStreamEvent,
  ProjectAskThread,
  ProjectBriefDraft,
  ProjectBriefSynthesis,
  StepsPart,
  TaskUndone,
  WorkspaceAskHistoryEntry,
  WorkspaceAskReply,
  WorkspaceAskStreamEvent,
  WorkspaceAskThread,
} from '../shared/types';
import { titleFrom } from '../shared/conversationTitle';
import {
  BUDGET_EXCEEDED,
  DOCTOR_SKILL,
  SKILL_MENU_LIMITS,
  FIXED_COMMAND_NEWS,
  HANDOFF_LIMITS,
  INTERACTIVE_LIMITS,
  MAX_CWDS,
  STOP_HELD,
  attachmentLabel,
  applyConvPermissionToAgents,
  allowRuleApplies,
  effectiveMemberApprovals,
  effectiveMemberPermission,
  effectiveTurnPermission,
  isAutonomousBudgetRun,
  isEffortAllowed,
  isSubModelCli,
  isUnattendedRun,
  levelSettings,
  mayAddAllowRule,
  mayExplainApproval,
  mayGrantBlockedFolder,
  memberInheritsConvAllowRules,
  normalizeAutoTeamMemberPermission,
  normalizePlannedMemberPermission,
  projectOpeningUnattended,
  resolveRunEffort,
  PROVIDERS,
  SCHEDULE_LIMITS,
} from '../shared/types';
import type { SkillInvocation, SkillMenu, SkillMenuGroup, SkillRequest, SkillUse } from '../shared/types';
import type {
  DurableRunPhase,
  GatewayGroup,
  HandBackReason,
  JobPart,
  JobWake,
  Mode,
  SideFollowUpKind,
  SideFollowUpMessage,
  SideFollowUpThread,
  WakeReason,
} from '../shared/types';
import { failureKey, needsOf, QUIET_ORIGINS, QUIET_PARTS, quietOutcome, repeatFailureStep } from '../shared/notify';
import { buildAttention, type AttentionDigest } from '../shared/attention';
import type { AlertKind, ConversationSummary } from '../shared/types';
import {
  decideTaskWake,
  formatWakeHeader,
  mergeWakePayload,
  reasonsForCauses,
  TASK_WAKE_RETRY_DELAYS,
  wakeReasonsOf,
  type TaskWakeTimerPayload,
  type WakeCause,
} from '../shared/taskWake';
import {
  JobManager,
  JobRefused,
  defaultJobDeps,
  jobEventText,
  jobLine,
  jobWakesInARow,
  reconcileDetachedJobs,
  type Job,
  type JobPlace,
} from './jobs';
import { checkProposal, interactiveLine, maskValues, refusedHostsToTell, splitHandoffs, withoutHandoffBlocks } from '../shared/handoffs';
import { askingReplies, splitAsk } from '../shared/ask';
import { splitSteps, stepsAnswerText, stepsOfMessage, withoutStepsTail } from '../shared/steps';
import { splitHtmlWidgets, splitUi, uiAnswerSummary, uiPartsOfMessage, validateUiAnswer } from '../shared/ui';
import {
  eventRefusal,
  nextRun,
  nextScheduleHealth,
  shouldHibernateIdle,
  signalEventFrom,
  type EventFrom,
  type EventRefusal,
} from '../shared/schedule';
import { freshTracking, replyBlocksGoal, retryDelayMs, splitProgress, withNote } from '../shared/tracking';
import {
  AUTONOMOUS_BUDGET_WINDOW_MS,
  DEFAULT_AUTONOMOUS_BUDGET,
  addBudgetUsage,
  budgetStatuses,
  checkBudgetHierarchy,
  effectiveClaudeBudgetUsd,
  type BudgetScopeEntry,
} from '../shared/budget';
import { AuthAlertTracker } from '../shared/authAlert';
import {
  CHECK_LIMITS,
  CHECK_RESULT_LIMITS,
  GIT_MISSING,
  HOOK_PROVIDERS,
  LEAD_SKILL_AGENT_ID,
  LEDGER_LIMITS,
  leadRecord,
  MEMORY_LIMITS,
  TASK_LIMITS,
  OPEN_PROVIDERS,
  PROVIDER_LABEL,
  REVISE_REQUEST_MAX,
  STEPS_LIMITS,
  TEAM_WORKTREE,
  UI_LIMITS,
  agentLimitsFor,
  STEER_PROVIDERS,
  currentPlan,
  cwdsOf,
  isCustomAcpProvider,
  isEndpointCli,
  API_BACKENDS,
  isApiBackend,
  isOpenProvider,
  parseBackendModel,
  type ApiBackend,
  pendingPlan,
  permissionAbove,
  permissionLevel,
  planSavable,
  providerLabel,
} from '../shared/types';
import {
  addressedFollowUp,
  followUpId,
  followUpSource,
  followUpSources,
  inferFollowUp,
  topicCutoff,
  type FollowUpSource,
} from '../shared/followUp';
import {
  SIDE_FOLLOW_UP_QUESTION_MAX,
  findExistingSideFollowUp,
  isValidSideFollowUpQuote,
  sideFollowUpMayStart,
  sideFollowUpSettings,
  sideFollowUpTarget,
} from '../shared/sideFollowUp';
import { activeSpeakers, firstDisallowedPausedProvider, memberCanSpeak } from '../shared/memberPause';
import { AgentRunError, providerPromptLimit, runnerFor, runners, type AgentEvent, type RunResult } from './agents';
import { promptByteLength, promptContentByteLength } from './promptFit';
import { appProblems } from './previewTarget';
import { withSubModelTokens, type SubModelTokens } from './runCode';
import { emptyStateFolder, removeConversationState } from './agents/open';
import { stateKeys, type ApprovalRequest, type RunOptions, type SteerTurn } from './agents/types';
import {
  GATEWAY_FULL_ACCESS_ONLY,
  GATEWAY_OVER_HTTP,
  GATEWAY_SANDBOXED_MCP,
  gatewayToolNamed,
  reservedMcpName,
  type GatewayJobs,
  type GatewayTool,
  type ToolGateway,
} from './gateway';
import { outboxAnswerText, type Outbox } from './outbox';
import type { TraceSink } from './agentsview';
import { approvalKeys, exactLineRule, isAllowed } from './approvals';
import { HttpError } from './errors';
import { AutoGrouper } from './grouping';
import { draftsDir, LeadDrafts } from './leadDrafts';
import { projectInputs } from './projectInputs';
import type { ProjectBriefAlertEvent, WorkspaceAskAlertEvent } from './alerts';
import { AdjustmentReviews, type ProposedProjectAdjustments } from './adjustmentReviews';
import { quiescenceHasSignal } from './projectAdjustments';
import {
  briefSynthesisCommitAllowed,
  briefSynthesisStartAction,
  buildDiscoveryOpeningMessage,
  buildDiscoveryPlanFollowUpMessage,
  clarificationTranscript,
  latestCompletedMessageId,
  syncedDiscoveryLeadAgent,
} from './projectDiscovery';
import {
  discoveryCanStartSynthesis,
  discoveryClarifyAction,
  hasUserAnsweredDiscoveryLead,
  projectClarificationBlocksPlan,
} from '../shared/projectDiscovery';
import { snippet } from '../shared/notify';
import { editPlannedThread, needsPlanOpening, planEditable, projectTitleKey, type PlannedThreadEdit } from './projectPlan';
import { doctorSection, skillSection, type DoctorCli } from './doctor';
import { nativeProblemText, probeCompleteness, type NativeProbe } from './native';
import { cliSkillOptions, isDoctor, leadSkillGroup, skillGroup } from './skillMenu';
import { assignSkills, leadOnlySkills, skillOf, skillRequestOf, skillsOf, skillTyped, typedSkills } from '../shared/skills';
import type { SkillInfo } from './tools';
import { LongTermMemory, memorySeenKey, type MemoryCardRef } from './memory';
import { Suggestions } from './suggestions';
import { collectTurnRecalledNotes, mergeRecalledMemoryNotes, splitMemory, type MemoryOp } from '../shared/memory';
import { mayReviewAgain, reviewStart, unfinishedReview } from '../shared/review';
import { findThread, splitTask, type TaskOp } from '../shared/task';
import {
  TASK_READ_SEEN,
  TASK_SEEN,
  applyTaskOps,
  jobEndChecksTask,
  openingAutoGoes,
  openingGoes,
  outstandingBlocks,
  projectFolderOf,
  runEndStep,
  stoppedLast,
  taskDone,
  taskNow,
  taskStallReason,
  sharesWithProject,
  stillUndone,
  undoneOf,
  wakePermissionCeiling,
  wakeReplyCycleBlocked,
  wakesInARow,
  withdrawnOnPass,
} from './taskGroups';
import { handBackNote, handBackOf, handBackReason, handedBack, pendingJobHandBack, relayMade, withoutHandBack } from '../shared/handBack';
import { knownSecrets } from './projectSecrets';
import {
  extractQueryTokens,
  sanitizeWorkspaceAskHistory,
  selectHighlightConversationIds,
  type WorkspaceProjectBoardStats,
  type WorkspaceSetupSnapshot,
} from './workspaceAsk';
import {
  defaultFixedCommandDeps,
  dropPin,
  codeView,
  commandFiles,
  manifestChanges,
  manifestDigest,
  pinChanges,
  pinDiff,
  pinManifest,
  runFixedCommand,
  takePin,
  type FixedCommandDeps,
  type FixedRunProgress,
  type PinEntry,
} from './fixedCommands';
import type { CommandPin } from './handoffs';
import { asksAgain, handoffCardBlock, handoffGaps, secretsScripts, wakesAfter, wakesBefore, type HandoffGap } from './handoffGaps';
import { defaultInteractiveDeps, InteractiveRun, workdirConfigFiles, workdirDigest, type InteractiveDeps } from './interactive';
import { splitSchedule } from '../shared/scheduleProposal';
import type { Hub } from './hub';
import {
  PLANNER_BRIEFING,
  PlanUnavailableError,
  REVISER_BRIEFING,
  assignmentKey,
  assignmentModel,
  buildPlannerPrompt,
  buildRevisePrompt,
  decidePlan,
  decideRevision,
  draftPlace,
  fallbackPlan,
  fitAgents,
  historyForLead,
  keepMemberIds,
  memberAvailable,
  planFollowsTeam,
  leadReply,
  skillsForPlan,
  planSchema,
  revisionSchema,
  teamSettings,
  type PlanConversation,
  type PlanProject,
  type PlanDecision,
  type PlannerContext,
  type TeamDraft,
} from './planner';
import {
  attachmentsDir,
  checkFolderNames,
  copyAttachments,
  copyShownFiles,
  decodeAttachments,
  imageInputs,
  projectAskAttachmentsDir,
  removeAttachments,
  removeProjectAskAttachments,
  removeSideAttachments,
  removeSideGeneratedMedia,
  removeWorkspaceAskAttachments,
  saveAttachments,
  sideAttachmentsDir,
  sideAttachmentsRoot,
  sideImageInputs,
  workspaceAskAttachmentsDir,
  writeAttachments,
  writeAttachmentsIn,
  type AttachmentPart,
  type AttachmentUpload,
} from './attachments';
import {
  GENERATED_MEDIA_FILE_RE,
  allowedGeneratedMediaRoots,
  finalizeGeneratedMedia,
  finalizeGeneratedMediaText,
  persistGeneratedMedia,
  type SavedGeneratedMedia,
} from './generatedMedia';
import { mediaRoots, sideFollowUpMediaRoots } from './media';
import {
  budgetedPinnedNotes,
  buildBriefing,
  buildSideFollowUpBriefing,
  buildSideFollowUpPrompt,
  buildSteerPrompt,
  buildTurnPrompt,
  canReadFiles,
  handoffsNow,
  replyRepairPrompt,
  undoneNote,
  scheduleNow,
  notesForAgent,
  outboxNotes,
  commandRunNotes,
  outputForAgent,
  isForwardable,
  isPass,
  parseMentions,
  renderMessage,
  type BriefingWorkspace,
  type TurnInfo,
} from './prompt';
import {
  DURABLE_LIMITS,
  cutOffKind,
  designOf,
  makeUpStep,
  eventSignalAttempts,
  pauseReminderSends,
  makeUpTimerStillClaimed,
  recoveryStep as durableRecoveryStep,
  heldForUser as holdsForUser,
  signalRetryDelayMs,
  stopActorOf,
  stopGate,
  stopHoldAfter,
  type StopActor,
  type StopHoldEvent,
  type UserHolds,
  attemptSession,
  signalAtRestart,
  shouldCompactForProviderByteLimit,
  takesWaitingMessages,
  waitsAtRestart,
  signalFailsWithRun,
  usageResetWakeAt,
  type MakeUpStep,
  type PendingStep,
} from '../shared/durable';
import { compactFreshHistory, compactHistoryToBytes } from './continueAsNew';
import { withOutputActivity } from './process';
import { limitRetryTime, StartClaims, type TimerClaimToken, type TimerOptions } from './durableRuns';
import { TurnHeartbeat } from './heartbeat';
import { API_BACKEND_UPSTREAM, endpointModel } from './backends';
import { checkModel } from './modelCheck';
import {
  COOLDOWN_MS,
  RETRIED_KINDS,
  SWITCHED_KINDS,
  assignmentKey as recoveryKey,
  classifyRunError,
  effectiveAssignment,
  fallbackChoices,
  freshSessionRetry,
  recoveryStep,
  retryDelayMs as turnRetryDelayMs,
  type AccountModels,
  type Assignment,
} from './turnRecovery';
import { REVIEWER_BRIEFING, REVIEW_SCHEMA, buildReviewPrompt, hasNewReplies, parseReviewReply, reviewMaterial } from './reviewer';
import {
  decideApproval,
  decideFirstQuestionSolo,
  decideKeepTeam,
  decideLeadReviewNeeded,
  decideRoundContinue,
  selectFirstQuestionExamples,
  type FirstQuestionExample,
} from './decisionModel';
import {
  APPROVAL_EXPLAINER_BRIEFING,
  APPROVAL_EXPLAIN_SCHEMA,
  APPROVAL_REVIEWER_BRIEFING,
  APPROVAL_REVIEW_LIMITS,
  APPROVAL_SCHEMA,
  NoDecision,
  buildApprovalExplainPrompt,
  buildApprovalPrompt,
  neverReviewed,
  nothingToReview,
  parseApprovalExplainReply,
  parseApprovalReply,
  reviewKey,
  type ApprovalExplainVerdict,
  type ApprovalVerdict,
} from './approvalReview';
import {
  RunCheck,
  baselineIn,
  checksResult,
  listPatterns,
  mergeDefaultChecks,
  recheck as recheckFrom,
  type CheckFolders,
  type StoredBaseline,
  type WorktreeChange,
} from './checks';
import {
  blocking,
  checksFailed,
  checksHold,
  hasApplyChecks,
  hasChecks,
  hasRules,
  isProtected,
  latestChecks,
  needsFix,
  autoFixStep,
  overallStatus,
  protectedPatterns,
  resolveShareOverrides,
  sharePreCheckDecision,
} from '../shared/checks';
import {
  PACKAGE_JSON_KEYS,
  checkConfigFiles,
  commandCwd,
  checkTreesDir,
  defaultCheckCommandDeps,
  linkDependencies,
  namedFiles,
  relativeInside,
  runCheckCommand,
  type CheckCommandDeps,
  type CheckCommandPlace,
} from './checkCommands';
import { privateRoots } from './agents/open';
import { agentProtectedReads, copilotPolicyCwdDir, isOutsideRel, protectedReads, relaySandboxDirs } from './protect';
import { questionDir } from './cliSubModel';
import {
  importChatFiles,
  type ChatFileImport,
  projectBroughtNote,
  projectConflictNote,
  projectHead,
  projectReadDirs,
  projectRebaseHead,
  secretScan,
  secretScanPaths,
  secretsInChange,
} from './projectFolders';
import { redactKeyFormats, redactValues } from './redact';
import { DATA_DIR, OPEN_HOMES_DIR, type SettingsStore } from './settings';
import type { SendingHold, Store, StoredProjectPlan, TaskRequest, ThreadRuntimeSummary } from './store';
import {
  applyOnto,
  applyPatch,
  addCheckTree,
  applyPatchIn,
  type CheckedPatch,
  checkPatch,
  commitWorktree,
  fileAt,
  createWorktree,
  projectGitPaths,
  isolatedProjectCheckout,
  diffFiles,
  diffText,
  dropKeptCommits,
  ensureRepo,
  forgetCommits,
  keepCommits,
  repoRoot,
  trackingReady,
  warmUp,
  wouldWarm,
  removeWorktree,
  treeOf,
  snapshot,
  worktreeChanged,
  worktreeCwd,
  worktreeHead,
} from './workspace';
import { currentLang, isBranchTitle, isDefaultTitle, runForAgent, t, withLang } from './i18n';
import { foldCase, sameFolder, validateAgents, validateSettings } from './validate';
import { agentFolderOptions, relayFolderRefusal, tempFolders } from './protect';
import { scheduleTime } from './scheduler';
import { guardByName, realPath, scanGuard, writeGuard, type WriteGuard } from './writeGuard';
import { costOf, coverAll, protectedPathsMax, unseen, type Unseen } from './treeScan';
import { turnHooks, type TurnHooks } from './hooks';
import type { MeetingService } from './meetings';

/** Sensitive directory names never offered as one-click blocked-folder grants. */
const BLOCKED_FOLDER_DENY_NAMES = new Set([
  '.git',
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.docker',
  '.config',
  '.claude',
  '.codex',
  '.grok',
  '.gemini',
  '.copilot',
  '.cursor',
  '.agents',
  '.opencode',
  '.goose',
  '.cline',
  '.openhands',
  '.pi',
]);

/** Top-level OS subtrees never offered as one-click blocked-folder grants (blocks descendants too). */
const BLOCKED_FOLDER_SYSTEM_TREES = new Set([
  '/etc',
  '/private/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/root',
  '/boot',
  '/run',
  '/System',
  '/Library',
  '/Applications',
  '/proc',
  '/sys',
  '/dev',
]);

/** Exact OS root paths never offered as grants (without blocking temp folders inside `/private/var/folders`). */
const BLOCKED_FOLDER_EXACT_ROOTS = new Set(['/var', '/private/var']);

/** Windows OS / user-profile trees never offered as one-click blocked-folder grants. */
function windowsBlockedTrees(): string[] {
  if (process.platform !== 'win32') return [];
  return [
    process.env.SystemRoot || 'C:\\Windows',
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    process.env.ProgramData || 'C:\\ProgramData',
    process.env.APPDATA,
    process.env.LOCALAPPDATA,
  ].filter((p): p is string => Boolean(p && p.trim()));
}

/**
 * Resolves a sandbox-blocked path into a safe, existing directory candidate that may be added to
 * `conv.settings.extraCwds` instead of running outside the sandbox. Returns undefined whenever the
 * path is missing, already covered by or enclosing `cwds`, a filesystem/temp/OS root, a sensitive
 * dot-folder, refused by `relayFolderRefusal()`, or overlapping any protected path.
 */
export function resolveBlockedFolderCandidate(
  blockedPath: string | undefined,
  cwds: readonly string[],
  protectedList: readonly string[],
  refusalFn: (dir: string) => string | undefined,
): string | undefined {
  const raw = blockedPath?.trim();
  if (!raw || !isAbsolute(raw)) return undefined;
  // Reject raw paths targeting sensitive dot-directories or OS/home trees before any parent fallback,
  // so a non-existent sensitive path (e.g. ~/.local on Windows or a missing .ssh folder) never degrades
  // into granting its parent directory (such as homedir() or a sibling project).
  const rawResolved = resolve(raw);
  const rawFolded = foldCase(rawResolved);
  const rawSegments = rawResolved.split(/[\\/]+/).filter(Boolean);
  if (rawSegments.some((seg) => BLOCKED_FOLDER_DENY_NAMES.has(seg.toLowerCase()))) return undefined;
  const sysTrees = [...BLOCKED_FOLDER_SYSTEM_TREES, ...windowsBlockedTrees()];
  const homeSensitives = [join(homedir(), 'Library'), join(homedir(), '.local')];
  for (const tree of [...sysTrees, ...homeSensitives]) {
    for (const base of [tree, realPath(tree)]) {
      if (!isOutsideRel(relative(foldCase(base), rawFolded))) return undefined;
    }
  }
  let target: string | undefined;
  try {
    if (statSync(raw).isDirectory()) target = raw;
  } catch {
    // Non-existent path: try its parent directory below.
  }
  if (!target) {
    const parent = dirname(raw);
    if (!parent || parent === raw) return undefined;
    try {
      if (statSync(parent).isDirectory()) target = parent;
    } catch {
      return undefined;
    }
  }
  if (!target) return undefined;
  const canonical = realPath(target);
  const canFolded = foldCase(canonical);
  // Never grant a filesystem root (e.g. `/` or `C:\`) or the user's home directory itself.
  if (dirname(canonical) === canonical) return undefined;
  if (sameFolder(canonical, realPath(homedir()))) return undefined;
  // Never grant a shared temp root, top-level OS directory, ~/Library, ~/.local, or Windows OS/AppData trees.
  if (tempFolders().some((tf) => sameFolder(canonical, tf))) return undefined;
  for (const exactRoot of BLOCKED_FOLDER_EXACT_ROOTS) {
    if (sameFolder(canonical, exactRoot)) return undefined;
  }
  for (const sysTree of sysTrees) {
    if (!isOutsideRel(relative(foldCase(realPath(sysTree)), canFolded))) return undefined;
  }
  for (const homeSensitive of homeSensitives) {
    if (!isOutsideRel(relative(foldCase(realPath(homeSensitive)), canFolded))) return undefined;
  }
  // Never grant a path inside sensitive dot-directories (.git, .ssh, .aws, agent configs, etc.).
  const segments = canonical.split(/[\\/]+/).filter(Boolean);
  if (segments.some((seg) => BLOCKED_FOLDER_DENY_NAMES.has(seg.toLowerCase()))) return undefined;
  // Reject both paths already covered by `cwds` AND ancestors enclosing any `cwd` (which would widen to sibling projects).
  if (
    cwds.some((c) => {
      const rc = foldCase(realPath(c));
      return !isOutsideRel(relative(rc, canFolded)) || !isOutsideRel(relative(canFolded, rc));
    })
  )
    return undefined;
  // Must pass Relay/home/agent-config folder protection.
  if (refusalFn(canonical) !== undefined) return undefined;
  // Must not lie inside OR enclose any protected path (DATA_DIR, ~/.claude, sign-in homes, sandbox run dirs).
  for (const prot of protectedList) {
    if (!prot) continue;
    const rp = foldCase(realPath(prot));
    if (!isOutsideRel(relative(rp, canFolded)) || !isOutsideRel(relative(canFolded, rp))) {
      return undefined;
    }
  }
  return canonical;
}

/** Folders as the user knows them: relative to the first of `bases` that holds each, else as they are. */
export function shownIn(paths: readonly string[], bases: readonly string[]): string[] {
  return paths.map((p) => {
    for (const base of bases) {
      const rel = relative(base, p);
      // The folder itself, by its name.
      if (rel === '') return basename(p) || p;
      if (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) return rel.split(sep).join('/');
    }
    return p;
  });
}

/**
 * A member's turn's `guard` (the team's protected paths, for its CLI to refuse writing), none when there is none:
 * with what they match now, every folder read or protected whole (`scanGuard()`).
 */
async function guardOf(list: ConversationSettings['checks'], dirs: string[]): Promise<{ guard?: WriteGuard }> {
  // Never a reason for a turn to fail: without it, the checks after the team has answered still find them.
  try {
    const guard = writeGuard(list, dirs);
    return guard ? { guard: await scanGuard(guard) } : {};
  } catch (err) {
    console.warn(`[checks] could not give the team's protected paths to the turn: ${(err as Error).message}`);
    return {};
  }
}

/** Translate a rule's absolute folder to the copy of its most specific working directory. */
function mapCheckFolder<T extends { cwd?: string }>(rule: T, copies: readonly { userCwd: string; cwd: string }[]): T {
  if (!rule.cwd || !isAbsolute(rule.cwd)) return rule;
  const dir = realPath(rule.cwd);
  let best: { originalLength: number; cwd: string } | undefined;
  for (const copy of copies) {
    const original = realPath(copy.userCwd);
    const within = dir === original ? '' : relativeInside(original, dir);
    if (within !== undefined && (!best || original.length > best.originalLength)) {
      best = { originalLength: original.length, cwd: join(copy.cwd, within) };
    }
  }
  return best ? { ...rule, cwd: best.cwd } : rule;
}

/** Concise one-line-per-rule summary of blocking team check outcomes for a refused project share. */
function summarizeBlockingChecks(outcomes: readonly CheckOutcome[]): string {
  const parts: string[] = [];
  for (const o of outcomes) {
    if (!blocking(o)) continue;
    if (o.rule === 'command') {
      const why = o.reason ?? (o.exitCode !== undefined ? `exit ${o.exitCode}` : o.status);
      parts.push(`${o.command ?? 'command'}: ${why}`);
    } else if (o.rule === 'paths') {
      const names = (o.findings ?? []).map((f) => f.path).filter(Boolean);
      parts.push(names.length ? `protected paths: ${names.join(', ')}` : (o.reason ?? 'protected paths'));
    } else if (o.rule === 'preview') {
      parts.push(o.reason ?? 'app preview');
    } else {
      parts.push(o.reason ?? o.rule);
    }
  }
  return parts.join('\n').slice(0, 600);
}

export { HttpError };

/** A conversation as sent to the browser: without the agents' CLI session bookkeeping (it grows with the chat). */
export function forClient(conv: Conversation): Conversation {
  const { schedule, ...rest } = conv;
  return { ...rest, agentState: {}, ...(schedule ? { schedule: scheduleForClient(schedule) } : {}) };
}

/**
 * A schedule as browsers get it (in a conversation, its `conversation` event, the schedule routes'
 * answers): what an automation's checks keep of every event and file they saw (each trigger's
 * `seen`, `files`) stays in the server, where only the checks read it, and so does its own id.
 */
export function scheduleForClient(s: ConversationSchedule): ConversationSchedule {
  const { id: _id, ...rest } = s;
  if (!rest.watches) return rest;
  return { ...rest, watches: rest.watches.map(({ seen: _seen, files: _files, heldFiles: _held, ...watch }) => watch) };
}

/** A reversible import of one chat’s files into its project worktree. */
interface ProjectFolderImport {
  conv: Conversation;
  copied: boolean;
  files?: ChatFileImport;
  worktree?: AgentWorktree;
  previous?: AgentWorktree;
}

/** Where agents of one run write. */
interface RunWorkspace {
  /**
   * The working directories, in order, each with the root of the repository it is in; set when
   * agents may write (edit / full). Two may be in the same repository.
   */
  folders?: { cwd: string; root: string }[];
  /**
   * The agents work in git worktrees: in parallel mode with write access each in its own, or with
   * `team` all of them in the conversation's.
   */
  isolated: boolean;
  /**
   * The members share the conversation's own worktrees (`TEAM_WORKTREE`), one for each repository,
   * taking turns as in the shared working directories: another conversation was writing in one of
   * them when the run started, or the team's work there is not applied yet. Made (or made again from
   * new snapshots) before the first turn (`prepareTeamWorktrees`).
   */
  team?: boolean;
}

/** How deep a folder is, links resolved (as written when it cannot be): for making outer repositories first. */
function realDepth(dir: string): number {
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {
    /* not there: as written */
  }
  return real.split(/[\\/]+/).filter(Boolean).length;
}

/**
 * Whether a reply was the first to change files in one of these worktrees as they are now: its
 * changes start from the snapshot the worktree was made from (each later turn's start from the turn
 * before). A rewind drops the replies after a point, so this one left means some reply made there is.
 */
function madeIn(m: ChatMessage, worktrees: AgentWorktree[]): boolean {
  return Boolean(
    m.changes?.some(
      (c) => c.isolated && c.files.length && worktrees.some((w) => w.root === c.root && w.branch === c.branch && w.base === c.base),
    ),
  );
}

/** The repositories of a run's working directories, each once, in the order of the directories. */
function rootsOf(ws: RunWorkspace): string[] {
  return [...new Set((ws.folders ?? []).map((f) => f.root))];
}

/**
 * Names for repositories in one diff (their folders' names, then ` (2)`… for a name already taken),
 * so that the diffs of several can be read one after another.
 */
function folderLabels(roots: string[]): Map<string, string> {
  const labels = new Map<string, string>();
  const taken = new Set<string>();
  for (const root of roots) {
    const name = basename(root) || 'root';
    let label = name;
    for (let n = 2; taken.has(label); n++) label = `${name} (${n})`;
    taken.add(label);
    labels.set(root, label);
  }
  return labels;
}

/** A member's turn moved to another account of its CLI (`Orchestrator.movedAway`). */
interface Away {
  provider: Provider;
  /** The member's own model and effort as it is set: a change to either ends the move. */
  member: { model?: string; effort?: string };
  /** The member's own account and the model of it that failed (named, `effectiveAssignment()`): passed over. */
  from: Assignment;
  /** Where the turn went on, and with what effort. */
  to: Assignment;
  effort?: string;
  kind: RunErrorKind;
}

interface Run {
  followUp?: string; // Excerpt of the source reply; empty when resuming a directed exchange.
  /** A skill the user picked (`/name`): its member alone, one turn, no relay handoff; kept through a pause. */
  direct?: true;
  usageQuestionId?: string;
  abort: AbortController;
  active: Set<string>;
  /**
   * The fixed commands whose runs this run's replies put in the outbox: their pins are checked once it
   * ends (its folders let go), and their cards say whether the code changed (`checkCommandPin()`).
   */
  pinChecks?: Set<string>;
  /**
   * "Approve for me": the requests the lead agent approved in this run, by what they would do exactly
   * (`reviewKey()`), with its reason: the same request again is allowed without another review.
   */
  reviewed?: Map<string, string>;
  /** Turns not over yet, by message id: a reply is marked done before its turn records the files it changed. */
  turns: Set<string>;
  ws: RunWorkspace;
  /** Repository roots (or folders) this run holds the directory lock on. */
  lockRoots?: string[];
  /**
   * The team writes in the working directories again (none is another conversation's now, and its own
   * worktrees hold nothing that is not applied): they are removed before the first turn.
   */
  dropTeamWorktrees?: boolean;
  /**
   * Autonomous run (started by an automation, unattended job wake, auto-fix, auto-exploration,
   * or non-user project wake): subject to the rolling-24h autonomous budget safety net and
   * autonomous spend attribution (`messages.autonomous`). Cleared once one of the user's own
   * messages reaches the run.
   */
  autonomous?: boolean;
  /**
   * True when this autonomous run is an interactive teammate cross-thread project wake (`wakeThread()`
   * with no unattended/refuseApprovals provenance): still budget-bounded by `isAutonomousRun()`, while
   * preserving the thread's configured permission (already privilege-gated by `wakePermissionCeiling`).
   */
  projectWake?: boolean;
  /**
   * True when this autonomous run is a wake from a background job started by an interactive (user-watched)
   * turn (with no `unattended`/`refuseApprovals` provenance): still budget-bounded by `isAutonomousRun()`
   * and `jobWakesInARow`, while preserving the conversation's and member's configured permission, approvals,
   * `allowRules`, session state, gateway/browser access, and handoff cards (`isUnattendedRun() === false`).
   */
  watchedJobWake?: boolean;
  /**
   * Enforces strictly read-only execution at `effectiveTurnPermission()` for every turn in this run,
   * even if the conversation is on `'full'` access (where per-member caps are cleared).
   */
  forcedReadOnly?: boolean;
  /**
   * A schedule started it and nobody may be watching: actions the permission does not cover are
   * refused automatically instead of asked (the schedule's `approvals`), unless the conversation
   * always allows them. Cleared once one of the user's own messages reaches the run: they are here.
   */
  refuseApprovals?: boolean;
  /**
   * The lead review alone, which the user asked for again (`reviewAgain()`): no turns, no checks, no pre-filter, no
   * folder taken. The id of the card whose replies it reviews, which it turns back to reviewing in place.
   */
  reviewOnly?: string;
  /** Auto team: the lead agent designs the team for the question, and that is all this run does. */
  designs?: boolean;
  /** Verify an approved full-access design before applying its team. */
  checkPlan?: ChatMessage;
  /** The design is for the conversation's schedule: this is its message, which nobody posted (`designForSchedule`). */
  designFor?: string;
  /** The design needed no confirmation (`autoConfirm`): once this run ends, the team answers. */
  answerNext?: boolean;
  /** The team's turns are over and the lead agent reviews its replies (lead review). */
  reviewing?: boolean;
  /** Stops the review alone (lead review switched off while it runs): the run then ends as usual. */
  reviewAbort?: AbortController;
  /** Settles once the run has finished, including its clean-up. */
  done: Promise<void>;
  /** A schedule that tracks a goal started this run (`StartOptions.tracking`): `from` is where its replies begin in the chat. */
  tracking?: TrackedRun & { from: number };
  /** Where this run's replies begin in the chat (the team checks' card reads them from there). */
  from: number;
  /** The result posted before an answer resumed this run, if it still needs its checks completed. */
  pausedChecks?: ChatMessage;
  /** The team checks of this run (`ConversationSettings.checks`): where its folders started, who changed what since. */
  checks?: RunCheck;
  /** The team checks could not start (why): the run's card says so; never a pass. */
  checksError?: string;
  /**
   * A schedule started it and none of the user's own messages has reached it: team checks that do not
   * pass are a failure of the schedule of this conversation (its id).
   */
  unattended?: string;
  /** Only scheduled messages may leave the queue during this run. */
  scheduledQueueOnly?: boolean;
  /** The user asked a member to fix this team checks result (its message id): the member is shown it, seen or not. */
  fixChecks?: string;
  /** Relay itself asked for that fix (`CheckList.autoFix`): which automatic fix in a row this run is. */
  autoFix?: number;
  /** The team checks did not pass and fix themselves: the fix to start once this run ends (`startAutoFix`). */
  autoFixNext?: { messageId: string; agentId: string; attempt: number; externalBot?: boolean };
  /** Steering: the members whose running turn can take a message now (`RunOptions.onSteer`), by agent id. */
  steers?: Map<string, TurnSteer>;
  /** The members of the parallel round under way: a message is steered into all of them, or none. */
  round?: string[];
  /**
   * This run carries on one that Harness Relay stopping cut off (`RunResume`): the members cut off then, each told so
   * on its next turn (`TurnInfo.cutOff`). How many times in a row it carried on is its record's (`DurableRunRecord.resumes`).
   */
  cutOff?: Set<string>;
  /** Meeting notes prompt cursor per agent during this run (so every speaker sees the run's delta once). */
  meetingPromptedBy?: Map<string, number>;
  /** Highest meeting segment seq delivered to at least one speaker in this run (committed at run end). */
  meetingPromptedSeq?: number;
  /** The run's record (`durable_runs`, `DurableRunStore`): what a restart carries on, and its log. */
  durableRunId: string;
  /** Durable run origin (`DurableRunOrigin`), used by RFC-002 `<wake>` headers and RFC-003 `quietOutcome()`. */
  origin: DurableRunOrigin;
  /** Structured wake reasons for system-triggered runs (`<wake reasons="..."/>`). */
  wakeReasons?: WakeReason[];
  /**
   * Whether a real user request initiated this run (persisted in `DurableCheckpoint.userRequested`;
   * undefined on pre-RFC-003 checkpoints fails closed to `true` so it is never silenced).
   */
  userRequested?: boolean;
  /** Conversation need at run start (`needsOf(summary)`), used by `quietOutcome()` to detect new needs. */
  needAtStart?: AlertKind;
  /** Index in `conv.messages` where this run's agent replies begin (`conv.messages.slice(replyStart)`). */
  replyStart: number;
  /** True when this run was initiated by a connected external bot (Remote MCP). */
  externalBot?: boolean;
  /** True once a `task.needs_user` approval webhook has been emitted for the current active wait (coalesces repeats). */
  notifiedApprovalWait?: boolean;
  /** The signal that started it (`durable_signals`): settled, or tried again, once the run ends. */
  signalId?: string;
  /**
   * A member's turn taken again once its plan's usage limit reset: its record's origin is `usage_reset` (so also when a
   * restart carries it on), and its failure on that limit is not put off again (`usageResetWakeAt()`), so a plan that
   * keeps running out wakes a member once.
   */
  madeUp?: boolean;
  /** Precomputed schedule written atomically into the initial durable checkpoint in `createRun()`. */
  precomputedSchedule?: Schedule;
}

/** A member's running turn that can take a message now (steering). */
interface TurnSteer {
  steer: SteerTurn;
  /** The turn took this message: it counts as seen by the member once the turn ends well. */
  took: (messageId: string) => void;
}

/**
 * The user acting (their message, a click that starts a run, Run once now), for the user's Stop (`stopGate()`): taken
 * where it reaches the server (`Orchestrator.actsFrom()`), with how many times they had pressed Stop in the chat then
 * (`stops`), and carried to the start it makes. A Stop they press while it is on its way outdates it (`stopActorOf()`):
 * it is refused then, before anything of it is done and wherever it lands after a wait (`userAct()`,
 * `refuseOutdated()`), but for what is decided already (a card's answer, which waits as Harness Relay's). None for
 * everything else, an automation's time, event or webhook call included, which the Stop holds back.
 */
export interface Act {
  readonly stops: number;
}

interface StartOptions {
  /**
   * The user acting, for the user's Stop (`stopGate()`): none (`undefined`) for every other start, which a Stop holds
   * back (refused while it holds the chat). Said by every start, never left out.
   */
  act: Act | undefined;
  /**
   * Carry on a run Harness Relay stopping cut off: its record (carried on already: `DurableRunStore.carryOn()`), where
   * its turns stood, and who speaks now (`resumeInterrupted()`).
   */
  restart?: { runId: string; record: RunResume; schedule: Schedule; cutOff: string[]; userRequested?: boolean };
  openingSource?: ChatMessage['openingSource'];
  followUp?: FollowUpSource;
  /** The skill the user picked for this message (`/name`), kept on it: it goes to that member alone (`only`). */
  skill?: SkillInvocation;
  /**
   * The skills the user picked for this message when they picked several, kept on it (`MessagePart.skills`): it
   * goes to the team, each skill to the member that uses it once the team is known (`assignSkillsFor()`).
   */
  skills?: SkillUse[];
  /** Several skills in a chat with auto team: the lead member designs the team for them, whatever else holds. */
  skillsDesign?: boolean;
  /** The original question when confirming a plan or retrying one of its replies. */
  usageQuestionId?: string;
  request?: TaskRequest;
  /** Runs once the workspace is ready and locked, just before the message is posted. */
  beforePost?: () => void;
  /** Run just these agents, for one round (retrying replies). */
  only?: AgentConfig[];
  /** The user asked for the round's lead review again (`reviewAgain()`): no turns, the review alone, on this card. */
  reviewOnly?: string;
  /**
   * The lead member alone, for a meeting summary in a chat with no team yet (`leadAlone()`): it becomes
   * the chat's team of one as the run starts, and answers alone, with no team designed. Undone when the
   * run does not start; left out when a team came meanwhile.
   */
  soleMember?: AgentConfig;
  /**
   * The user's message is a question of their own (sent, or edited): in an auto-team conversation the
   * lead agent designs the team for it first, unless it answers an agent's question (`new` only) or
   * @mentions members of the current team, who answer it.
   */
  question?: 'new' | 'edited';
  /** The current team answers: no team design (the team was just confirmed, or a schedule or a waiting message starts the run). */
  keepTeam?: boolean;
  /**
   * The user's message answers this agent alone (its steps card): while others wait for the user too,
   * only it goes on, and the team keeps waiting for theirs (`takePause`).
   */
  answers?: string;
  /** Attached files of the new user message (already saved). */
  files?: AttachmentPart[];
  /** Post the messages waiting in the queue first: they were sent before this one, and start the run too. */
  queue?: boolean;
  /** Leave the user's messages waiting for a failed check to be resolved. */
  scheduledQueueOnly?: boolean;
  /** The conversation's schedule sends the message (it is marked `scheduled`). */
  scheduled?: boolean;
  /** The body a program sent through the schedule's webhook, kept with the scheduled message (`ChatMessage.event`). */
  event?: string;
  /** Where `event` came from when it was not the webhook: what an automation's trigger found (`ChatMessage.eventSource`). */
  eventSource?: EventSource;
  /** A background job's end Harness Relay sends (`jobEnded()`): which job, and whose run started it (`ChatMessage.job`). */
  jobWake?: ChatMessage['job'];
  /** A schedule that tracks a goal starts the run. */
  tracking?: TrackedRun;
  /** The conversation whose schedule sends the message, when it is not this one (a new chat each time). */
  scheduleSource?: string;
  /** The user asked a member (`only`) to fix this team checks result (its message id). */
  fixChecks?: string;
  /** Relay itself asked (`CheckList.autoFix`): which automatic fix in a row this is. */
  autoFix?: number;
  /** Relay itself sent it, for the project messages the chat was sent by name (`wakeThread()`). */
  taskWake?: ChatMessage['taskWake'];
  /** The user's message carries structured values submitted from an interactive `ui` card (`answerUi`). */
  uiReply?: ChatMessage['uiReply'];
  /** Posted from a handoff/command card (`answerCard`): excluded from "Approve for me" user-words evidence. */
  cardAnswer?: true;
  /** The lead agent designs the team for the conversation's schedule, and nobody answers (`designForSchedule`). */
  designSchedule?: boolean;
  checkPlan?: ChatMessage;
  /**
   * Refuse approval requests automatically in this run (see `Run.refuseApprovals`) — if every message
   * it starts with came from the schedule.
   */
  refuseApprovals?: boolean;
  /** The signal that starts it (`durable_signals`): settled, or tried again, by its end. */
  signalId?: string;
  /** What started it, when the options alone do not say (`DurableRunOrigin`). */
  origin?: DurableRunOrigin;
  /** Structured wake reasons from `requestTaskWake()` (RFC-002). */
  wakeReasons?: readonly WakeReason[];
  /** Current retry attempt when re-trying a transient `startInBackground()` failure for `project_wake`. */
  wakeRetryAttempt?: number;
  /** Explicitly carried `userRequested` provenance (e.g. via `answerNext`). */
  userRequested?: boolean;
  /** True when started through the External Bot Remote MCP endpoint. */
  externalBot?: boolean;
  /**
   * A member's turn taken again once its plan's usage limit reset (`makeUpTurn()`, `Run.madeUp`), with the message its
   * failed reply answered (`question`, none when it answered none): the run posts nothing of its own, so it answers that
   * one, never the chat's newest message guessed in its place.
   */
  madeUp?: {
    question: string | undefined;
    /** Each member it takes again, by its claimed timer token: one whose timer is cancelled meanwhile takes no turn. */
    takes?: { timerId: string; generation: number; agentId: string; agentName: string; messageId: string | undefined; tries: number }[];
  };
  /**
   * The timers whose handler starts this run (`handleDurableTimer()`): claimed until its record exists, which fires them
   * (`createRun()`), so Harness Relay stopping before then leaves them to fire again.
   */
  claims?: readonly TimerClaimToken[];
  /**
   * The automation whose run this carries on, where no message of it starts this one (`Run.unattended`): a turn put
   * off in an automation's run is taken again as that run would have taken it.
   */
  unattended?: string;
  /** Autonomous run carried across a checkpoint, usage-limit retry, or auto-confirmed team plan (`Run.autonomous`). */
  autonomous?: boolean;
  /** Interactive teammate project wake carried across a checkpoint, usage-limit retry, or auto-confirmed team plan (`Run.projectWake`). */
  projectWake?: boolean;
  /** Watched background job wake carried across a checkpoint, usage-limit retry, or auto-confirmed team plan (`Run.watchedJobWake`). */
  watchedJobWake?: boolean;
  /** Enforces strictly read-only execution for every turn in this run regardless of conversation permission (`Run.forcedReadOnly`). */
  forcedReadOnly?: boolean;
}

/** The one timer of a member's turn put off until its plan's usage limit resets, in a conversation (`usage_reset`). */
function limitRetryKey(convId: string, agentId: string): string {
  return `usage-reset:${convId}:${agentId}`;
}

/** The phases a run cut off in that do not carry on by themselves after a restart, which the chat says (`recoverRun()`). */
function cutOffNotes(phase: DurableRunRecord['phase']): boolean {
  return phase === 'planning' || phase === 'checks' || phase === 'lead_review';
}

/** Why a signal's try failed with no run of it to blame (`failSignal()`'s reason): its chat busy, no start, a restart. */
type SignalFailReason = 'held' | 'not started' | 'restart';

/**
 * Whether two turns put off until a usage limit resets are taken again in one run (`makeUpTurn()`): to be taken the same
 * way (its approvals, its automation) for the same message (what their failed replies answered, `questionOf`), so the
 * run that takes them is as each one's own would have been, whichever runs put them off (one taken apart from the
 * other waits for it, and may give up).
 */
function takenAlike(a: DurableTimerRecord, b: DurableTimerRecord, questionOf: (t: DurableTimerRecord) => string | undefined): boolean {
  const way = (t: DurableTimerRecord) => [
    t.payload.refuseApprovals === true,
    t.payload.unattended ?? null,
    t.payload.autonomous === true,
    t.payload.projectWake === true,
    t.payload.watchedJobWake === true,
    t.payload.autoFix ?? null,
    t.payload.forcedReadOnly === true,
    questionOf(t) ?? null,
  ];
  return JSON.stringify(way(a)) === JSON.stringify(way(b));
}

/** A timer set again as it was: its kind, conversation, run and key. */
function timerOf(t: DurableTimerRecord): TimerOptions {
  return {
    kind: t.kind,
    wakeAt: t.wakeAt,
    ...(t.conversationId ? { conversationId: t.conversationId } : {}),
    ...(t.runId ? { runId: t.runId } : {}),
    ...(t.dedupeKey ? { dedupeKey: t.dedupeKey } : {}),
    payload: t.payload,
  };
}

/** Whether a run's turns record (`RunResume`) is in a shape this server reads: a newer or older one's may not be. */
function resumeReadable(r: RunResume): boolean {
  const ids = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  return (
    typeof r === 'object' &&
    r !== null &&
    ids(r.active) &&
    ids(r.participants) &&
    Array.isArray(r.rest) &&
    r.rest.every((x) => typeof x?.agentId === 'string') &&
    Number.isFinite(r.round) &&
    Number.isFinite(r.rounds) &&
    Number.isFinite(r.at) &&
    (r.question === undefined || typeof r.question === 'string') &&
    (r.answering === undefined || ids(r.answering))
  );
}

/** What starts a run (`DurableRunOrigin`), by its options, where the caller does not say (`StartOptions.origin`). */
function originOf(opts: StartOptions): DurableRunOrigin {
  if (opts.madeUp) return 'usage_reset';
  if (opts.autoFix) return 'auto_fix';
  if (opts.taskWake) return 'project_wake';
  if (opts.jobWake) return 'job';
  if (opts.scheduled) return opts.event === undefined ? 'schedule' : opts.eventSource ? 'event' : 'webhook';
  return 'user';
}

/**
 * How a scheduled message went. `busy`: not now — a settings change or an apply holds the
 * conversation, or the server is stopping — so
 * try again shortly (`reason` says why). `chatId`: the conversation it opened (`newChat`).
 */
/**
 * How an automation's message is sent (`sendScheduled()`): with an event, where it came from (`from`: the automation it
 * came for, a trigger's or a webhook's call); a time the scheduler sends (`retries`, its try `attempt`); the signal that
 * records it (`signalId`).
 */
export interface ScheduledSendOptions {
  event?: string;
  eventSource?: EventSource;
  from?: EventFrom;
  attempt?: number;
  retries?: boolean;
  signalId?: string;
  /**
   * The user's Run once now: their own act, which goes after their Stop (`stopGate()`), and ends it when it sends the
   * team its message (a fixed command that finds nothing, or a new chat, leaves the chat as it is).
   */
  byUser?: boolean;
}

export type ScheduledSend =
  | { result: 'sent'; chatId?: string }
  | { result: 'queued' }
  /** Its fixed command ran and found nothing for the team: no message. */
  | { result: 'ran' }
  /** Its fixed command ran alone (`commandOnly`) and found something, which a note in the chat says: no message. */
  | { result: 'noted' }
  | { result: 'busy'; reason?: string }
  | { result: 'skipped'; reason: string }
  /**
   * The user's Stop holds the chat (`stopGate()`): not made, as when the chat waits for the user's answer: a time is
   * skipped (`Scheduler`), what a watch or its fixed command found is kept for a later check, a webhook's call is
   * refused (409), a retry is set again for later, not counted (`settleSent()`). A fixed command alone (`commandOnly`)
   * runs all the same, as it does while the chat waits for an answer.
   */
  | { result: 'held'; reason: string }
  /** `noted`: the chat has a note of it already (its fixed command's), which the scheduler does not repeat. */
  | { result: 'failed'; reason: string; code?: string; noted?: boolean };

/** What a scheduled message carries of the event that sent it: its body, and where it came from when not the webhook. */
type ScheduledEvent = Pick<ChatMessage, 'event' | 'eventSource' | 'job'>;

/**
 * Whether the user sent a message themselves (typed it, or answered a card): not their automation's
 * (`scheduled`), nor what Harness Relay sent by itself (a background job's end, an automatic team-check
 * fix, an agent-initiated project wake, or a lead-written exploration prompt). One of these reaching a
 * run says they are here.
 */
export const byUser = (m: ChatMessage): boolean => !m.scheduled && !relayMade(m) && !m.externalBot;

/**
 * Whether a message may go with a skill the user picked (`/name`, `Orchestrator.send()`), which is for one
 * member, now: never while the team works (or is set up, or its design waits, or the lead agent reviews),
 * waits for the user's answer or has messages in the queue, so it is never queued nor steered; never as an
 * answer to a card or a "stop and ask this instead"; never with another recipient (a follow-up, `only`,
 * `soleMember`, a lead-written opening, an interactive reply's answer); never without text or files; and only
 * for a member that has the skill now. Pure: `skill_starts_now` in `bend/orchestrator.bend`.
 */
export function skillMayStart(s: {
  busy: boolean;
  paused: boolean;
  queued: boolean;
  answersOrInterrupts: boolean;
  otherRecipient: boolean;
  content: boolean;
  memberHas: boolean;
}): boolean {
  return !s.busy && !s.paused && !s.queued && !s.answersOrInterrupts && !s.otherRecipient && s.content && s.memberHas;
}

/**
 * Whether a relay reply's @mentions hand the floor on: only from a reply that spoke, and never in a directed
 * run (a follow-up's, or a picked skill's, also once it resumes after a question). Pure: `relay_hands_off`.
 */
export const relayHandsOff = (spoke: boolean, followUp: boolean, direct: boolean): boolean => spoke && !followUp && !direct;

/**
 * Who starts a relay run (`Orchestrator.schedule()`): the members the message @mentions and those its several skills
 * are for that have not answered it yet (`skilledToStart()`), in the team's order, else the leader alone. A member
 * given a skill always gets a turn, as an @mentioned one does. Pure: `relay_member_starts`.
 */
export function relayStarters<T extends { id: string }>(team: readonly T[], mentioned: readonly T[], skilled: readonly T[]): T[] {
  const named = new Set([...mentioned, ...skilled].map((a) => a.id));
  const starters = [...mentioned, ...team.filter((a) => skilled.some((k) => k.id === a.id) && !mentioned.some((m) => m.id === a.id))];
  return named.size ? starters : team.slice(0, 1);
}

/**
 * A relay run's handoffs (`Schedule.hopsLeft`): the team's `maxHops`, or, when its starters (`first`, in their order)
 * include members given one of the question's skills (`skilled`), as many as it takes for the last of them to get its
 * turn however few the team's are. Pure: `relay_hops`.
 */
export function relayHops<T extends { id: string }>(maxHops: number, first: readonly T[], skilled: readonly T[]): number {
  const last = first.findLastIndex((a) => skilled.some((k) => k.id === a.id));
  return Math.max(maxHops, last + 1);
}

/**
 * Whether a run is direct (`Run.direct`): a picked skill's, or the run that resumes one after its member asked
 * the user (`RunPause.direct`), so that the answer stays that member's alone. Pure: `run_direct`.
 */
export const runDirect = (pickedSkill: boolean, resumed: boolean, pausedDirect: boolean): boolean =>
  pickedSkill || (resumed && pausedDirect);

/**
 * Whether an automation's message with skills goes now (`deliverScheduled()`): never queued, as a skill is for its
 * member now (`skillMayStart()`); while the team replies or messages wait it is tried again later (`busy`), and while
 * a member waits for the user's answer it is skipped, as any scheduled message is. Mirrors `scheduled_skill_send` in
 * `bend/automations.bend`.
 */
export function scheduledSkillSend(replying: boolean, queued: boolean, paused: boolean): 'send' | 'busy' | 'skipped' {
  if (paused && !replying) return 'skipped';
  if (replying || queued) return 'busy';
  return 'send';
}

/**
 * Whether an automation that opens a new chat each time goes now (`deliverScheduled()`): its chat copies the team as
 * it is, so with several skills it waits (`busy`, tried again) while the lead member designs the team for them, whose
 * members they go to; otherwise it always goes, as its own chat's run, queue or pause hold nothing up there. Never
 * queued. Mirrors `new_chat_skill_send` in `bend/automations.bend`.
 */
export const newChatSkillSend = (skills: number, designing: boolean): 'send' | 'busy' => (skills > 1 && designing ? 'busy' : 'send');

/**
 * Whether the members that asked the user go on when the run resumes (`takePause`): always once answered;
 * skipped (Continue), the others go on without them, but a direct run has no others, so its member goes on
 * alone. Mirrors `askers_go_on` in `bend/orchestrator.bend`.
 */
export const askersGoOn = (skipped: boolean, direct: boolean): boolean => !skipped || direct;

/**
 * The settings a `/` menu is made for: a chat's folders and permission, or New chat's before its chat is made,
 * whose folder may be one it will create (none then: no CLI is asked).
 */
export type SkillSettings = Pick<ConversationSettings, 'permission' | 'extraCwds'> & { cwd?: string };

/** To whom an automation's message with skills goes (`Orchestrator.scheduledSkills()`). */
type ScheduledSkills = Pick<StartOptions, 'only' | 'skill' | 'skills'>;

/** A run that could not start: the conversation is busy for a moment (409) or the server is stopping (503), or else it failed. */
/** The code of the refusal of an automation's message whose automation was deleted or made again as it went (`automationGone()`). */
const AUTOMATION_CHANGED = 'automation_changed';

/**
 * Why the user's Stop holds back an automation's message: it waits for them, as while the chat waits for their answer;
 * or, their own Run once now (`act`), a Stop they pressed while it was on its way (`stopActorOf()`): they run it again.
 */
const stopHeldReason = (act: Act | undefined): string => (act ? t().stopOutdated : t().scheduleStopHeld);

function sendFailure(err: unknown, act: Act | undefined): ScheduledSend {
  if (err instanceof HttpError && err.code === AUTOMATION_CHANGED) return { result: 'skipped', reason: err.message };
  // The user's Stop holds the chat (after its own look at the hold), or, their own Run once now, they pressed Stop while it
  // was on its way: held, as it would have been, refused.
  if (err instanceof HttpError && err.code === STOP_HELD) return { result: 'held', reason: stopHeldReason(act) };
  if (err instanceof HttpError && (err.status === 409 || err.status === 503)) return { result: 'busy', reason: err.message };
  return { result: 'failed', reason: (err as Error).message, ...(err instanceof HttpError && err.code ? { code: err.code } : {}) };
}

/**
 * Copies of messages with new ids (a branch's): what a lead review says of a copied message (a reply
 * it read or points out, where it started reading) points at its copy, and of one not copied, at nothing.
 */
function copyMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  // An outbox card still waiting belongs to its own conversation, which alone can send it: a copy keeps only answered ones.
  const copies = messages.map((m) => {
    const copy = { ...structuredClone(m), id: randomUUID() };
    copy.parts = copy.parts.filter((p) => p.type !== 'outbox' || p.status !== 'pending');
    // A command the user runs from a card runs for its own conversation: the copy's card says it stopped.
    for (const p of copy.parts) {
      // So does a fixed command's run from a card: it goes on for the conversation it was started in.
      if (p.type === 'command' && p.run?.status === 'running') {
        const { endsAt: _endsAt, ...run } = p.run;
        p.run = { ...run, status: 'error', stopped: true };
      }
      // A background job goes on for the conversation it was started in, which alone is woken by it.
      if (p.type === 'job' && p.status === 'running') {
        p.status = 'stopped';
        p.reason = t().jobs.inOriginal;
        p.woke = 'none';
      }
      // Its hand-back waits for the run of the conversation it was started in.
      if (p.type === 'job') delete p.handBackPending;
      if (p.type !== 'interactive' || p.session?.state !== 'running') continue;
      const { asking: _asking, ...session } = p.session;
      p.session = { ...session, state: 'stopped' };
    }
    // A branch is no run of the schedule: its replies carry no goal on. Nor does a member there take a turn again
    // after a usage limit: that timer is the original conversation's (`usage_reset`).
    delete copy.tracked;
    delete copy.limitRetryAt;
    return copy;
  });
  const ids = new Map(messages.map((m, i) => [m.id, copies[i]!.id]));
  for (const m of copies) {
    for (const part of m.parts) {
      if (part.type !== 'text' || !part.followUp) continue;
      const replyId = ids.get(part.followUp.replyId);
      if (replyId) part.followUp.replyId = replyId;
      else delete part.followUp;
    }
    if (m.usageQuestionId) m.usageQuestionId = ids.get(m.usageQuestionId);
    if (m.uiReply) {
      const targetId = ids.get(m.uiReply.messageId);
      if (targetId) m.uiReply = { ...m.uiReply, messageId: targetId };
      else delete m.uiReply;
    }
    if (m.checks) {
      m.checks.historical = true;
      if (m.checks.replyIds) m.checks.replyIds = m.checks.replyIds.flatMap((id) => ids.get(id) ?? []);
      if (m.checks.appReplies) m.checks.appReplies = m.checks.appReplies.flatMap((id) => ids.get(id) ?? []);
    }
    if (!m.review) continue;
    if (m.review.replyIds) m.review.replyIds = m.review.replyIds.flatMap((id) => ids.get(id) ?? []);
    // Where a review that failed or was stopped started: the branch's next review reads from there too.
    if (m.review.fromId) {
      const from = ids.get(m.review.fromId);
      if (from) m.review.fromId = from;
      else delete m.review.fromId;
    }
    m.review.highlights = m.review.highlights?.map(({ messageId, ...h }) => {
      const id = messageId && ids.get(messageId);
      return id ? { ...h, messageId: id } : h;
    });
    if (!m.review.highlights) delete m.review.highlights;
  }
  return copies;
}

/** A tracked run as a message or a pause keeps it: without the run's own place in the chat. */
function runOf(r: TrackedRun & { from?: number }): TrackedRun {
  return { sourceId: r.sourceId, due: r.due, attempt: r.attempt, retries: r.retries };
}

/** Longest name of a template saved from a plan. */
const MAX_PRESET_NAME = 100;

/**
 * A team design was stopped (or cut short) since the team last spoke: the question it was for still
 * waits for its team, so Continue designs it again.
 */
function designOwed(messages: ChatMessage[]): boolean {
  const plan = latestDesignSinceReply(messages);
  return Boolean(plan && plan.status !== 'ready');
}

function latestDesignSinceReply(messages: ChatMessage[]): ChatMessage['plan'] {
  return messages.findLast((m) => m.author.kind === 'agent' || m.plan)?.plan;
}

/**
 * Where the lead agent's question starts: after the team last spoke or a team was designed, so what
 * the user said meanwhile counts (a stopped design's question too).
 */
function questionStart(messages: ChatMessage[]): number {
  return messages.findLastIndex((m) => m.author.kind === 'agent' || m.plan?.status === 'ready') + 1;
}

/** How long the `/` menu and the doctor's report wait for a CLI to say what it loads by itself (it goes on, and is kept). */
const SKILL_NATIVE_WAIT_MS = 15_000;

/** Where the lead agent's choices come from (signed-in CLIs, their models, the templates). */
export interface PlannerSource {
  /**
   * What the lead may choose from; with `cwd`, also what each CLI loads by itself there (with the
   * other working directories, `addDirs`, as runs have them). Below full access (`permission !== 'full'`),
   * providers refused by Harness Relay's sandbox on this computer are omitted.
   */
  context(cwd?: string, addDirs?: readonly string[], checkUsage?: boolean, permission?: Permission): Promise<PlannerContext>;
  /**
   * The model an open agent with none of its own runs on: the one its model picker shows as the
   * default (Settings' default, else its CLI catalog's default on a configured backend). The other
   * CLIs choose their own default, as their picker says.
   */
  defaultModel?(p: Provider): Promise<string | undefined>;
  /**
   * What a CLI loads by itself in `cwd` as the account's runs leave it (`NativeSetupService.known()`): the
   * last answer however old, the CLI asked only when there is none yet (or what the runs leave out changed
   * since), never again in the background. For the `/` menu and the doctor's report.
   */
  native?(p: Provider, cwd: string, account?: string, addDirs?: readonly string[]): Promise<NativeProbe>;
  /**
   * The models one account of a CLI runs (its catalog, as its model picker shows it), and the accounts of a CLI
   * that are signed in: where a member's turn may move when its model keeps failing (`fallbackChoices()`).
   */
  models?(p: Provider, account: string): Promise<ProviderModels>;
  accounts?(p: Provider): Promise<string[]>;
  /** Earliest future usage-limit reset timestamp (epoch ms) for an account, if known (`durable_timers`: `usage_reset`). */
  usageResetAt?(p: Provider, account: string): Promise<number | undefined>;
}

/** Waits `ms`, or fails as a stopped turn does once `signal` aborts (the user's Stop, the server stopping). */
function waitOrStop(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new AgentRunError(t().stopped, true));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AgentRunError(t().stopped, true));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function textOf(m: ChatMessage): string {
  return m.parts
    .filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n\n')
    .trim();
}

/** Most messages that may wait in a conversation's queue. */
const MAX_QUEUE = 20;
/** The latest requests whose Stop was counted, kept by conversation (`Orchestrator.countStop()`): a retry comes soon. */
const STOP_REQUESTS_KEPT = 32;

/** Why an action was refused in a run a schedule started, as the agent is told (prompts stay in English). */
const UNATTENDED_REFUSAL =
  'This run was started by a schedule and nobody may be watching, so actions outside your permission are refused automatically.';

/**
 * Who answers a run the user's `messages` start: the agents they @mention, or the whole team when
 * none does or one of them mentions nobody (it is for everyone).
 */
function mentionsOf(messages: ChatMessage[], agents: AgentConfig[]): AgentConfig[] {
  const named: AgentConfig[] = [];
  for (const m of messages) {
    const found = parseMentions(textOf(m), agents);
    if (!found.length) return [];
    for (const a of found) if (!named.includes(a)) named.push(a);
  }
  return named;
}

/** A waiting message is for these agents: it @mentions one of them, or nobody. */
function isFor(m: ChatMessage, recipients: AgentConfig[], agents: AgentConfig[]): boolean {
  const named = parseMentions(textOf(m), agents);
  return !named.length || named.some((a) => recipients.some((r) => r.id === a.id));
}

const attachmentsOf = (m: ChatMessage) => m.parts.filter((p): p is AttachmentPart => p.type === 'attachment');

/**
 * A branch's copied messages in parts, oldest first (`ConversationBranch.earlier`, then the part of the
 * conversation it was branched from), each with the index of its last message here. One whose last
 * message was just `dropped` from the end ends with the last message left; one whose last message is
 * not here otherwise cannot be placed, and is left out. So is a part left with nothing (ending where
 * the one before it ends, or before the first message).
 */
function branchParts(
  conv: Pick<Conversation, 'branch' | 'messages'>,
  dropped: ReadonlySet<string> = new Set(),
): { part: BranchPart; end: number }[] {
  if (!conv.branch) return [];
  const { earlier = [], independent: _independent, worktreeSources: _worktrees, ...main } = conv.branch;
  const out: { part: BranchPart; end: number }[] = [];
  for (const part of [...earlier].reverse().concat(main)) {
    const at = conv.messages.findIndex((m) => m.id === part.afterId);
    const end = at >= 0 ? at : dropped.has(part.afterId) ? conv.messages.length - 1 : -1;
    if (end > (out.at(-1)?.end ?? -1)) out.push({ part: { ...part, afterId: conv.messages[end]!.id }, end });
  }
  return out;
}

/** A copied reply keeps its original worktree even when its intermediate topic is deleted. */
function copiedWorktrees(conv: Pick<Conversation, 'id' | 'branch' | 'messages'>, copied: readonly ChatMessage[]) {
  const sources = new Map<string, string>();
  const parts = branchParts(conv);
  for (const [index, msg] of copied.entries()) {
    for (const c of msg.changes ?? []) {
      if (c.isolated && c.branch)
        sources.set(c.branch, conv.branch?.worktreeSources?.[c.branch] ?? parts.find((p) => p.end >= index)?.part.fromId ?? conv.id);
    }
  }
  return sources.size ? { worktreeSources: Object.fromEntries(sources) } : {};
}

/** A branch made of `parts`, oldest first: the last is the one it was branched from (undefined: none). */
function branchOfParts(parts: readonly BranchPart[]): ConversationBranch | undefined {
  const main = parts.at(-1);
  if (!main) return undefined;
  const earlier = parts.slice(0, -1).reverse();
  return { ...main, ...(earlier.length ? { earlier } : {}) };
}

/**
 * Where a branch from the reply at `index` comes from (`copies`: the copied messages, with their new
 * ids): the conversation that reply was written in. Up to its branch point, a branch's messages were
 * copied: a reply there was written in the conversation it was copied from, or further up for a branch
 * of a branch, so the new branch is a branch of that one, as if it had been branched there, and only
 * the parts before the reply come along as `earlier`. `titleOf`: a conversation's title now (for a
 * deleted one, the title the sidebar shows for it; undefined: the one it had when copied is kept).
 */
export function branchOrigin(
  conv: Conversation,
  index: number,
  copies: readonly Pick<ChatMessage, 'id'>[],
  titleOf: (id: string) => string | undefined = () => undefined,
): ConversationBranch {
  const titled = (p: BranchPart): BranchPart => ({ ...p, fromTitle: titleOf(p.fromId) ?? p.fromTitle });
  // Copied replies in an independent topic can start children in its new family.
  const parts = conv.branch?.independent ? [] : branchParts(conv);
  const at = parts.findIndex((p) => p.end >= index);
  const from: BranchPart = at < 0 ? { fromId: conv.id, fromTitle: conv.title, afterId: '' } : titled(parts[at]!.part);
  const before = (at < 0 ? parts : parts.slice(0, at)).map(({ part, end }) => ({ ...titled(part), afterId: copies[end]!.id }));
  return branchOfParts([...before, { ...from, afterId: copies[index]!.id }])!;
}

/** A folder's real path (links resolved), or the path as it is when it cannot be read. */
function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** A chat that explores a suggestion (`startExploration`): its first message is the lead agent's prompt. */
export function exploresSuggestion(conv: Pick<Conversation, 'messages'>): boolean {
  return conv.messages.some((m) => m.author.kind === 'user' && m.openingSource === 'exploration');
}

/**
 * Where a branch's copied messages end once the messages `dropped` were cut from its end (a retry or an
 * edit): each part that lost its last message ends with the last one left, and one left with nothing
 * goes, so with none of the conversation it was branched from left, it is a branch of the one further
 * up. Undefined once nothing copied is left: it is no longer a branch.
 */
export function branchAfterCut(
  conv: Pick<Conversation, 'branch' | 'messages'>,
  dropped: ReadonlySet<string>,
): ConversationBranch | undefined {
  const branch = branchOfParts(branchParts(conv, dropped).map((p) => p.part));
  if (!branch) return undefined;
  const sources = conv.branch?.worktreeSources;
  const kept = conv.messages.flatMap((m) =>
    (m.changes ?? []).flatMap((c) => (c.branch && sources?.[c.branch] ? [[c.branch, sources[c.branch]]] : [])),
  );
  return {
    ...branch,
    ...(conv.branch?.independent ? { independent: true } : {}),
    ...(kept.length ? { worktreeSources: Object.fromEntries(kept) } : {}),
  };
}

/**
 * The notice for the hand-off blocks a reply wrote past its limits (`HANDOFF_LIMITS`, `INTERACTIVE_LIMITS`),
 * which got no card: for the user, and for the agent on its next turn. Undefined when none was left out.
 */
export function leftOutNotice(left: { secrets: string[]; commands: string[]; interactive: number }): MessagePart | undefined {
  const parts: string[] = [];
  const told: string[] = [];
  if (left.secrets.length) {
    parts.push(t().handoffs.leftOutSecrets(HANDOFF_LIMITS.secretsPerReply, left.secrets));
    told.push(`at most ${HANDOFF_LIMITS.secretsPerReply} secrets (left out: ${left.secrets.join(', ')})`);
  }
  if (left.commands.length) {
    parts.push(t().handoffs.leftOutCommands(HANDOFF_LIMITS.commandsPerReply, left.commands));
    told.push(`at most ${HANDOFF_LIMITS.commandsPerReply} fixed commands (left out: ${left.commands.join(', ')})`);
  }
  if (left.interactive) {
    parts.push(t().handoffs.leftOutInteractive(INTERACTIVE_LIMITS.perReply, left.interactive));
    told.push(`at most ${INTERACTIVE_LIMITS.perReply} interactive commands (${left.interactive} left out)`);
  }
  if (!parts.length) return undefined;
  return {
    type: 'notice',
    text: parts.join(' '),
    forAgent: `Your last reply asked for more cards than a reply may: ${told.join('; ')}. The user got no card for those left out. If they are still needed, put them in this reply, and do not tell the user about cards they did not get.`,
  };
}

/**
 * Where a branch from the reply at `index` waits for the user: a reply that asked the user something
 * keeps its question open there, whatever the user answered here since, so they can answer it another
 * way. Branched where this conversation waits now, the branch waits the same way. Otherwise the agent
 * that asked (in parallel mode, with the others whose questions in its round came before) answers
 * first once the user replies, followed in roundtable mode by the members after it in that round, and
 * in later rounds by the members the question was for, as the run would have gone on.
 */
export function branchPause(conv: Conversation, index: number): RunPause | undefined {
  const reply = conv.messages[index];
  if (reply?.author.kind !== 'agent' || !reply.asked) return undefined;
  if (conv.pause && conv.messages.slice(index + 1).every((m) => m.author.kind === 'system')) {
    // The same wait, but no run of the schedule: the branch's answer carries no goal on.
    const { tracked: _schedules, ...pause } = structuredClone(conv.pause);
    return pause;
  }
  const { mode, rounds } = conv.settings;
  const askerId = reply.author.agentId;
  if (reply.usageQuestionId && followUpId(conv.messages.find((m) => m.id === reply.usageQuestionId))) {
    return { mode, followUp: true, askers: [askerId], rest: [], participants: [askerId], round: 1, rounds: 1 };
  }
  // A skill the user picked for it: the answer is its own alone, as in the run (`Run.direct`).
  const skillQuestion = reply.usageQuestionId ? conv.messages.find((m) => m.id === reply.usageQuestionId) : undefined;
  const multiUses = skillsOf(skillQuestion);
  if (skillOf(skillQuestion)?.agentId === askerId || (askerId === LEAD_SKILL_AGENT_ID && !multiUses?.length)) {
    return { mode, direct: true, askers: [askerId], rest: [], participants: [askerId], round: 1, rounds: 1 };
  }
  if (mode === 'relay') {
    // The teammates its reply handed to speak once it has answered, as in the run.
    const by = conv.agents.find((a) => a.id === askerId)?.name ?? reply.agentName;
    const rest = parseMentions(textOf(reply), conv.agents, askerId).map((a) => ({ agentId: a.id, ...(by ? { handedBy: by } : {}) }));
    return { mode, askers: [askerId], rest, participants: [], round: 1, rounds: 1 };
  }
  const asked = conv.messages.slice(0, index).findLastIndex((m) => m.author.kind === 'user');
  const question = conv.messages[asked];
  const mentioned = question ? mentionsOf([question], conv.agents) : [];
  const hasLeadSkill = askerId === LEAD_SKILL_AGENT_ID || Boolean(multiUses?.some((u) => !u.unused && u.agentId === LEAD_SKILL_AGENT_ID));
  const participantIds = [...(hasLeadSkill ? [LEAD_SKILL_AGENT_ID] : []), ...(mentioned.length ? mentioned : conv.agents).map((a) => a.id)];
  const round = reply.meta?.round ?? 1;
  const askers =
    mode === 'parallel'
      ? [
          ...new Set(
            conv.messages
              .slice(asked + 1, index + 1)
              .flatMap((m) => (m.author.kind === 'agent' && m.asked && (m.meta?.round ?? 1) === round ? [m.author.agentId] : [])),
          ),
        ]
      : [askerId];
  const at = participantIds.indexOf(askerId);
  const rest = mode === 'roundtable' && at >= 0 ? participantIds.slice(at + 1).map((agentId) => ({ agentId })) : [];
  return { mode, askers, rest, participants: participantIds, round, rounds };
}

/** What a user message asks: its text, and the names of the files attached to it. */
function questionOf(m: ChatMessage): string {
  const files = attachmentsOf(m).map(attachmentLabel);
  return textOf(m) + (files.length ? `\n\n(Attached files: ${files.join(', ')})` : '');
}

/** Whether the agent said or did anything in its reply yet: Harness Relay's own notes (`notice`) and input context (`memory-recalled`) are not its words. */
function agentSaid(msg: ChatMessage): boolean {
  return msg.parts.some((p) => p.type !== 'notice' && p.type !== 'memory-recalled');
}

/**
 * A finished reply that ends with the ask marker asks the user something: the marker is taken out of
 * the message. Returns whether it asks.
 */
function takeAsk(msg: ChatMessage): boolean {
  for (let i = msg.parts.length - 1; i >= 0; i--) {
    const part = msg.parts[i]!;
    if (part.type !== 'text') continue;
    const { text, asks } = splitAsk(part.text);
    if (text === part.text) return false;
    if (text) part.text = text;
    else msg.parts.splice(i, 1);
    return asks;
  }
  return false;
}

/**
 * Takes a finished reply's hand-off blocks (`<secret>`, `<command>`, `<command-run>`: see
 * `src/shared/handoffs.ts`) out of its text, anywhere in it; returns them in order.
 */
function takeHandoffBlocks(msg: ChatMessage): HandoffBlock[] {
  const blocks: HandoffBlock[] = [];
  for (let i = msg.parts.length - 1; i >= 0; i--) {
    const part = msg.parts[i]!;
    if (part.type !== 'text') continue;
    const split = splitHandoffs(part.text);
    if (!split.blocks.length) continue;
    blocks.unshift(...split.blocks);
    if (split.text) part.text = split.text;
    else msg.parts.splice(i, 1);
  }
  return blocks;
}

function reportedUsage(result?: ReportedUsage): ReportedUsage {
  return { costUsd: result?.costUsd, inputTokens: result?.inputTokens, outputTokens: result?.outputTokens };
}

/** Add the figures reported by distinct CLI calls, leaving unreported metrics unknown. */
function addUsage(a: ReportedUsage, b: ReportedUsage): ReportedUsage {
  const sum = (x?: number, y?: number) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
  return {
    costUsd: sum(a.costUsd, b.costUsd),
    inputTokens: sum(a.inputTokens, b.inputTokens),
    outputTokens: sum(a.outputTokens, b.outputTokens),
  };
}

/** An interactive command's run from its card, by its conversation and card (a branch copies a card's id). */
const interactiveKey = (convId: string, partId: string) => `${convId}\u0000${partId}`;

/** A secrets card, by conversation and card (a branch copies the card's id). */
const secretsCardKey = (convId: string, partId: string) => `${convId}\n${partId}`;

/** How a member's `seen` keeps the version of the working directory's secrets and commands it heard last. */
const HANDOFFS_SEEN = 'handoffs:';
/** A member's `seen` key of this chat's automation as it last heard it (`scheduleNow()`). */
const SCHEDULE_SEEN = 'schedule:';

/** The name outbox items of fixed command runs are kept under (no gateway tool has it). */
export const FIXED_COMMAND_TOOL = 'relay_fixed_command';

/**
 * Extract fenced ```` ```relay-ui ```` and ```` ```relay-html ```` blocks from a finished reply's text
 * parts into persistent `ui` and `html-widget` parts (`src/shared/ui.ts`). Returns whether any extracted
 * `ui` part asks the user for a decision (`asks: true`).
 */
function takeGenerativeUi(msg: ChatMessage): boolean {
  let asks = false;
  let uiIdx = 0;
  let widgetIdx = 0;
  const nextParts: MessagePart[] = [];
  for (const part of msg.parts) {
    if (part.type !== 'text') {
      nextParts.push(part);
      continue;
    }
    const uiSplit = splitUi(part.text, {
      maxBlocks: Math.max(0, UI_LIMITS.maxBlocksPerReply - uiIdx),
      maxDecisions: asks ? 0 : UI_LIMITS.maxDecisionBlocksPerReply,
    });
    const htmlSplit = splitHtmlWidgets(uiSplit.text, {
      maxWidgets: Math.max(0, UI_LIMITS.maxWidgetsPerReply - widgetIdx),
    });
    if (htmlSplit.text) nextParts.push({ ...part, text: htmlSplit.text });
    for (const b of uiSplit.blocks) {
      if (uiIdx >= UI_LIMITS.maxBlocksPerReply) break;
      const blockAsks = b.asks && !asks;
      if (blockAsks) asks = true;
      nextParts.push({
        type: 'ui',
        id: `ui_${uiIdx++}`,
        spec: b.spec,
        asks: blockAsks,
        ...(b.dropped > 0 ? { dropped: b.dropped } : {}),
      });
    }
    for (const w of htmlSplit.widgets) {
      if (widgetIdx >= UI_LIMITS.maxWidgetsPerReply) break;
      nextParts.push({
        type: 'html-widget',
        id: `widget_${widgetIdx++}`,
        ...(w.artifactId ? { artifactId: w.artifactId } : {}),
        ...(w.title ? { title: w.title } : {}),
        html: w.html,
        ...(w.summary ? { summary: w.summary } : {}),
      });
    }
  }
  msg.parts = nextParts;
  return asks;
}

/**
 * Take the steps block off a finished reply (see `src/shared/steps.ts`): the reply keeps its steps as a
 * `steps` part, at its end. Returns whether it had one: such a reply asks the user.
 */
function takeSteps(msg: ChatMessage): boolean {
  for (let i = msg.parts.length - 1; i >= 0; i--) {
    const part = msg.parts[i]!;
    if (part.type !== 'text') continue;
    const { text, steps } = splitSteps(part.text);
    if (!steps) return false;
    if (text) part.text = text;
    else msg.parts.splice(i, 1);
    msg.parts.push({ type: 'steps', items: steps.map((step) => ({ text: step })) });
    return true;
  }
  return false;
}

/**
 * Take the `<progress>` block off the end of a reply (see `src/shared/tracking.ts`): what it says, or
 * undefined when the reply's last text has none. The reply keeps it as a `progress` part.
 */
function takeProgress(msg: ChatMessage): { status: ProgressStatus; text: string } | undefined {
  for (let i = msg.parts.length - 1; i >= 0; i--) {
    const part = msg.parts[i]!;
    if (part.type !== 'text') continue;
    const { text, progress } = splitProgress(part.text);
    if (!progress) return undefined;
    if (text) part.text = text;
    else msg.parts.splice(i, 1);
    msg.parts.push({ type: 'progress', status: progress.status, text: progress.text });
    return progress;
  }
  return undefined;
}

/**
 * Take the `<schedule>` blocks out of a finished reply's text (see `src/shared/scheduleProposal.ts`):
 * the last usable one stays with the reply as a `schedule` part, a card the user creates it from (or not).
 */
function takeSchedule(msg: ChatMessage): void {
  let proposal: ScheduleProposal | undefined;
  for (let i = msg.parts.length - 1; i >= 0; i--) {
    const part = msg.parts[i]!;
    if (part.type !== 'text') continue;
    const split = splitSchedule(part.text);
    if (!split.proposal) continue;
    // Read from the end: the first one found is the reply's last.
    proposal ??= split.proposal;
    if (split.text) part.text = split.text;
    else msg.parts.splice(i, 1);
  }
  if (proposal) msg.parts.push({ type: 'schedule', proposal });
}

/** Where a run begins: round 1 with everyone taking part, or — after the user answered a question — where the team stopped. */
interface Schedule {
  participants: AgentConfig[];
  round: number;
  rounds: number;
  /** Who speaks in the first round, in order (relay: the first queue). */
  first: { agent: AgentConfig; handedBy?: string }[];
  /** Relay: handoffs left. */
  hopsLeft: number;
  /** Agents whose question the user just answered: told so on their next turn. */
  answering: Set<string>;
  /**
   * The user answered one of several agents that wait for them (a steps card): only it speaks, then
   * the team waits again, for these agents and any that ask now.
   */
  waiting?: RunPause;
}

/** What `takesWaitingMessages()` reads of a run: whether it answers a message of its own. */
function ownMessage(run: Pick<Run, 'fixChecks' | 'madeUp'>): { fixChecks: boolean; madeUp: boolean } {
  return { fixChecks: Boolean(run.fixChecks), madeUp: Boolean(run.madeUp) };
}

/**
 * Where a run's turns start (`Schedule`), as its record keeps where they stand (`RunResume`): nobody's turn under way
 * yet, every one of the first round (or relay queue) still to speak. A restart that finds it carries the run on from
 * its start, telling no member it was cut off (`restartSchedule()`).
 */
function startPlace(
  mode: Mode,
  s: Schedule,
): Pick<RunResume, 'mode' | 'active' | 'rest' | 'participants' | 'round' | 'rounds' | 'hopsLeft'> {
  return {
    mode,
    active: [],
    rest: s.first.map((f) => ({ agentId: f.agent.id, ...(f.handedBy ? { handedBy: f.handedBy } : {}) })),
    participants: mode === 'relay' ? [] : s.participants.map((a) => a.id),
    round: s.round,
    rounds: s.rounds,
    ...(mode === 'relay' ? { hopsLeft: s.hopsLeft } : {}),
  };
}

/** How many lines a reply's project cards have (`task` parts' actions). */
function taskActionCount(msg: ChatMessage): number {
  return msg.parts.reduce((n, p) => n + (p.type === 'task' ? p.actions.length : 0), 0);
}

/** The most files a share's project message names: the others' count follows (all are in the project's folder). */
const SHARED_FILES_LISTED = 50;

/**
 * Drives a conversation: decides which agent speaks next, builds each agent's prompt from the
 * messages it hasn't seen yet, runs the CLI, and streams the result to connected browsers.
 */
export class Orchestrator {
  private runs = new Map<string, Run>();
  /** Global run concurrency admission gate with human-wait seat yielding (P2 B12). */
  readonly admission = new RunAdmissionGate();
  private readonly externalBotListeners = new Set<
    (ev: {
      clientId: string;
      conversationId: string;
      title: string;
      status: 'done' | 'needs_user' | 'error' | 'budget_exceeded';
      summary: string;
      urgent: boolean;
    }) => void
  >();
  private readonly reservedExternalBotRuns = new Set<string>();

  /** Subscribes to run completion / needs-user / budget transitions on external-bot conversations (for outbound webhooks). */
  onExternalBotEvent(
    fn: (ev: {
      clientId: string;
      conversationId: string;
      title: string;
      status: 'done' | 'needs_user' | 'error' | 'budget_exceeded';
      summary: string;
      urgent: boolean;
    }) => void,
  ): () => void {
    this.externalBotListeners.add(fn);
    return () => this.externalBotListeners.delete(fn);
  }

  private emitExternalBotEvent(
    conv: Conversation,
    status: 'done' | 'needs_user' | 'error' | 'budget_exceeded',
    summary: string,
    urgent: boolean,
  ): void {
    if (!conv.botSource || this.externalBotListeners.size === 0 || this.closing || this.deleting.has(conv.id)) return;
    const payload = {
      clientId: conv.botSource.clientId,
      conversationId: conv.id,
      title: conv.title,
      status,
      summary: summary.slice(0, 600),
      urgent,
    };
    for (const fn of this.externalBotListeners) {
      try {
        fn(payload);
      } catch {
        /* listener handles its own async errors */
      }
    }
  }

  /** Number of currently active or synchronously reserved runs started by external bots. */
  activeExternalBotRuns(): number {
    const ids = new Set<string>(this.reservedExternalBotRuns);
    for (const [id, r] of this.runs) if (r.externalBot) ids.add(id);
    return ids.size;
  }

  /** Synchronously reserves an external-bot concurrency slot before async `send()` setup to prevent TOCTOU races. */
  reserveExternalBotSlot(convId: string, maxConcurrent: number): boolean {
    if (this.reservedExternalBotRuns.has(convId)) return true;
    const r = this.runs.get(convId);
    if (r?.externalBot) return true;
    if (this.activeExternalBotRuns() >= maxConcurrent) return false;
    this.reservedExternalBotRuns.add(convId);
    return true;
  }

  releaseExternalBotSlot(convId: string): void {
    this.reservedExternalBotRuns.delete(convId);
  }
  /** Conversations in the post-run cleanup window (`afterRunEnd` + `trace`) after `runs.delete`, kept pinned in `Store.cache`. */
  private finishing = new Set<string>();
  /**
   * A member's turn moved to another account of its CLI (`moveTo`), by conversation and member: its next turns start
   * there while its own account's model is passed over, in the session they have there, rather than a fresh one each.
   */
  private movedAway = new Map<string, Away>();
  /** The runs `stopAll()` stopped, by their record's id: marked clean once their CLIs are gone (`stoppedCleanly()`). */
  private stoppedRuns = new Set<string>();
  /** How long before a failed turn's retry `n` (`retryDelayMs()`); the tests shorten it. */
  retryWaitMs: (n: number) => number = turnRetryDelayMs;
  /**
   * Conversations between a request's check and its effect: a run being set up, a result being
   * applied, settings being changed. Nothing else may start on them meanwhile.
   */
  private reserved = new Map<string, Promise<void>>();
  /** Runs started without waiting for them (`startInBackground()`), until each is set up or fails. */
  private wakeTimers = new Map<string, NodeJS.Timeout>();
  /** In-process fast-wake timer for `task_wake` coalescing/deferral; `durable_timers` remains the source of truth. */
  private armSoon(dedupeKey: string, wakeAt: number): void {
    const prev = this.wakeTimers.get(dedupeKey);
    if (prev) clearTimeout(prev);
    if (this.closing) return;
    const now = this.clock();
    const delay = Math.max(1, Math.min(2_147_000_000, wakeAt - now));
    const handle = setTimeout(() => {
      this.wakeTimers.delete(dedupeKey);
      if (this.closing) return;
      const tNow = this.clock();
      const pending = this.store.durable.timerByKey(dedupeKey);
      if (!pending || pending.status !== 'pending') return;
      if (pending.wakeAt > tNow) {
        this.armSoon(dedupeKey, pending.wakeAt);
        return;
      }
      const claimed = this.store.durable.claimTimer(pending.id, tNow);
      if (claimed) void this.handleDurableTimer(claimed);
    }, delay);
    handle.unref?.();
    this.wakeTimers.set(dedupeKey, handle);
  }

  private clearWakeTimers(): void {
    for (const handle of this.wakeTimers.values()) clearTimeout(handle);
    this.wakeTimers.clear();
    if (this.detachedJobPoll) {
      clearInterval(this.detachedJobPoll);
      this.detachedJobPoll = undefined;
    }
  }

  private starting = new Map<string, Promise<void>>();
  /**
   * Conversations whose run is being set up, by what holds each meanwhile (a message sent then waits in the queue):
   * a start (`start()`), or the hold of a run a restart carries on (`holdForCarryOn()`), from the moment that is decided
   * until its start lets go. The user's Stop marks the claims a conversation has then (`stop()`), before there is a run to
   * stop, and a start reads its own: it stops the run it registers (which so ends as any run stopped does). A claim goes
   * with its owner, and its Stop with it: a Stop never reaches a later run (what Harness Relay would start by itself
   * after it waits on the Stop's own hold, `Conversation.heldByStop`).
   */
  private claims = new StartClaims();
  /** Conversations whose run (running or being set up) only designs the team: nobody is replying yet. */
  private designing = new Set<string>();
  /** Conversations whose run has the lead agent review the team's replies: the team has answered. */
  private reviewing = new Set<string>();
  /** Conversations whose run (running or being set up) is the lead agent's review alone (Review again). */
  private reviewOnly = new Set<string>();
  /** Conversations being deleted. */
  private deleting = new Set<string>();
  /** The server is shutting down: nothing new starts. */
  private closing = false;
  /** Repository root → conversation currently writing to its working tree. */
  private dirLocks = new Map<string, string>();
  /**
   * How many times each folder was locked for writing since the server started (a run that writes, an
   * action allowed in a read-only run, an apply): an automation that waits for files compares it
   * between checks (`folderWrites()`), so a run that began and ended between two checks is the team's too.
   */
  private writeCounts = new Map<string, number>();
  /** This server's own: counts from another start are not compared. */
  private readonly writesEpoch = randomUUID();
  /** Approval requests waiting for the user, by approval part id. */
  /**
   * The approval requests shown in the chat, by id, until they are answered. `reviewing`: the lead agent
   * reviews it first ("Approve for me"); the user may answer meanwhile, but is not waited for yet.
   */
  private approvals = new Map<
    string,
    {
      convId: string;
      reviewing?: boolean;
      done: boolean;
      resolve: (a: ApprovalAnswer & { expired?: boolean; unattended?: boolean }) => void;
      explain?: () => void;
      grantFolder?: () => string;
    }
  >();
  /** Hand-overs of the chat's browser waiting for the user or in their hands (`browser_hand_over`), by card id: their conversation. */
  private handovers = new Map<string, string>();
  /** The secrets cards whose answer was posted (by `secretsCardKey()`): posted once. */
  private secretsAnswered = new Set<string>();
  /** Sorts new conversations into the user's sidebar groups. */
  private grouper: AutoGrouper;
  /** The lead agent's drafts for the editors that are not a conversation's team (a template, team checks, a schedule, the sidebar's groups). */
  readonly drafts: LeadDrafts;
  readonly adjustments: AdjustmentReviews;
  /** Long-term memory: the notes agents keep across conversations, and the lead agent's tidying of them. */
  readonly memory: LongTermMemory;
  /** Suggestions to explore: topics the lead agent finds in the user's chats, and the chats that explore them. */
  readonly suggestions: Suggestions;
  /**
   * The lead agent changing a team at the user's request (team drawer), by conversation: the latest
   * request, and any it replaced whose lead process has not ended yet. Only the latest one answers.
   */
  private revisions = new Map<string, Set<{ abort: AbortController; done: Promise<unknown> }>>();
  /** Branches being made, by the conversation they come from: deleting it, and shutdown, wait for them. */
  private branching = new Map<string, Set<Promise<Conversation>>>();
  /** Active agent turns, so pausing a member aborts only its own in-flight turn without stopping teammates. */
  private activeTurns = new Set<{ provider: Provider; abort: AbortController }>();
  /** Active isolated side follow-up turns, keyed by `${convId}\0${threadId}`. */
  private sideFollowUpRuns = new Map<
    string,
    { convId: string; threadId: string; messageId: string; provider: Provider; abort: AbortController; done: Promise<void> }
  >();

  private isPaused(p: Provider): boolean {
    return this.settings.isProviderPaused(p);
  }

  private pausedLabel(p: Provider): string {
    return providerLabel(p, this.settings.customAcp.list());
  }

  /**
   * Called when the user pauses a member in Settings → Members: aborts any in-flight turn or side
   * follow-up running on that provider and cancels pending usage-reset make-up timers for it,
   * leaving teammates and all saved credentials/sessions untouched.
   */
  pauseProvider(p: Provider): void {
    for (const turn of this.activeTurns) {
      if (turn.provider === p) turn.abort.abort();
    }
    for (const side of this.sideFollowUpRuns.values()) {
      if (side.provider === p) side.abort.abort();
    }
    for (const summary of this.store.list(() => false)) {
      const usageTimers = this.store.durable.liveTimers(summary.id).filter((timer) => timer.kind === 'usage_reset');
      if (!usageTimers.length) continue;
      const conv = this.store.get(summary.id);
      if (!conv) continue;
      for (const timer of usageTimers) {
        const agentId = typeof timer.payload.agentId === 'string' ? timer.payload.agentId : undefined;
        const provider =
          (typeof timer.payload.provider === 'string' ? (timer.payload.provider as Provider) : undefined) ??
          (agentId ? this.agentById(conv, agentId)?.provider : undefined);
        if (provider === p) {
          this.store.durable.cancelTimer(timer.id);
          const msg = conv.messages.find((m) => m.id === timer.payload.messageId);
          if (msg) this.clearLimitRetry(conv, msg);
        }
      }
    }
  }

  /**
   * Runs a provider CLI call with an extra `AbortController` registered in `activeTurns`, so pausing
   * that provider in Settings immediately aborts in-flight lead operations (design, review, revision)
   * and model checks without affecting other providers.
   */
  private async withProviderAbort<T>(
    provider: Provider,
    parent: AbortSignal,
    fn: (signal: AbortSignal, pauseAbort: AbortController) => Promise<T>,
  ): Promise<T> {
    const pauseAbort = new AbortController();
    const active = { provider, abort: pauseAbort };
    this.activeTurns.add(active);
    try {
      return await fn(AbortSignal.any([parent, pauseAbort.signal]), pauseAbort);
    } finally {
      this.activeTurns.delete(active);
    }
  }
  /**
   * Each conversation's latest note of its schedule's skipped times (`noteSkipped()`): the note; the
   * schedule as the scheduler left it, which any save of the user's (and switching it off or on, and
   * deleting it) replaces with another object, whatever it changed; the first and the latest time it
   * counts, how many and why. The scheduler's own writes replace the schedule too: `record()`'s after
   * each time, whose object this keeps, and an automation's watches, whose schedule (it starts when
   * something happens) leaves no such note. A time the schedule did not skip ends the note
   * (`sendScheduled()`: from the scheduler, Run now, the webhook or a trigger), and so does deleting the
   * conversation. Kept in memory only: after a restart the next skipped time starts a note.
   */
  private skipNotes = new Map<
    string,
    { messageId: string; schedule: ConversationSchedule | undefined; first: number; last: number; count: number; why: string }
  >();

  /** The clock tracking schedules' notes and retries go by (the scheduler's, in tests). */
  clock: () => number = Date.now;
  /** Deduplicated runtime auth-expiry tracker per (provider, account). */
  readonly authAlerts = new AuthAlertTracker(undefined, () => this.clock());
  /** Called once (deduplicated per provider+account) when a turn fails due to an expired sign-in with no fallback account. */
  onAuthExpired?: (ev: {
    convId: string;
    convTitle: string;
    provider: Provider;
    account: string;
    accountLabel: string;
    detail: string;
  }) => void;
  /** Called when an account that had an expired sign-in succeeds a turn or signs in again. */
  onAuthRecovered?: (ev: { provider: Provider; account: string }) => void;
  /** Called when a `commandOnly` schedule finishes with news, a changed script pin, or a failure (inbox/alerts). */
  onCommandOnly?: (ev: {
    convId: string;
    convTitle: string;
    status: 'news' | 'changed' | 'failed';
    commandName: string;
    detail?: string;
  }) => void;
  /** How team checks' commands are run (swapped in tests). */
  checkCommandDeps: CheckCommandDeps = defaultCheckCommandDeps;
  /** How fixed commands run (swapped in tests). */
  fixedCommandDeps: FixedCommandDeps = defaultFixedCommandDeps;
  /** Conversations whose team checks' commands run by themselves (Check again, Try it): Stop stops them. */
  private checking = new Map<string, AbortController>();
  /** That work, until it has finished its clean-up (`settled()` waits for it). */
  private checkWork = new Set<Promise<unknown>>();
  /**
   * Fixed commands' runs under way, by command id (one at a time each), with the conversation whose card
   * follows each (Stop on it, or deleting it, stops it), and the work of those Try it started.
   */
  private commandRuns = new Map<string, { abort: AbortController; convId?: string }>();
  private commandWork = new Set<Promise<unknown>>();
  /**
   * The conversations whose automation's send that runs its fixed command first is under way (`trySendScheduled()`),
   * from the command's run, or the finding held for this try, until its message went or what it found is held again:
   * one at a time, another meanwhile busy (tried again later, or told so), so that what it found goes once. What it
   * found while the team could not take its message is kept with the automation for the next try
   * (`Store.holdScheduleEvent()`), across a restart.
   */
  private sendingFound = new Set<string>();
  /**
   * The fixed commands, and the interactive commands in the working directory, running for each
   * conversation: its folder is held meanwhile (`lockDirs()`), and the conversation is busy (`isBusy()`:
   * nothing starts until they end), so that no run writes where they run, nor changes the code a command
   * runs once pinned.
   */
  private folderHolds = new Map<string, number>();
  /** For each conversation, how many of its working directories are being prepared for change tracking (`warmTracking()`). */
  private preparingTracking = new Map<string, number>();
  /** Working directories whose change tracking is known ready (`warmTracking()`): no git process to look again. */
  private trackedCwds = new Set<string>();
  /**
   * Each folder a conversation holds (`holdFolder()`): how many holds it has, and whether the
   * conversation had a lock on it before (left to it once they end). Each folder is let go when its own
   * holds end, whatever else the conversation holds.
   */
  private heldFolders = new Map<string, Map<string, { holds: number; had: boolean }>>();
  /** How many of a conversation's holds are the Files panel's deletes (`holdForFiles()`), so that a refusal says what holds it. */
  private filesHolds = new Map<string, number>();
  /** How interactive commands run (swapped in tests); `askpass` is the gateway's, once there is one. */
  interactiveDeps: InteractiveDeps = defaultInteractiveDeps;
  /** Interactive commands running from their cards, by conversation and card (`interactiveKey()`), and their cards' pending updates. */
  private interactive = new Map<string, { convId: string; messageId: string; partId: string; run: InteractiveRun }>();
  private interactiveUpdates = new Map<string, NodeJS.Timeout>();
  /**
   * Steering: per conversation, the messages being sent while the team replies, one after another in the
   * order they were sent (each waits for the one before it to go into running turns or into the queue).
   */
  private steering = new Map<string, Promise<void>>();
  /**
   * The user's Stops in the chat (`countStop()`), counted by conversation while the server runs: an act of theirs carries
   * the count it found (`actsFrom()`), so that a Stop pressed while it is on its way outdates it (`actorOf()`). Forgotten
   * with the chat.
   */
  private stops = new Map<string, number>();
  /**
   * The requests whose Stop was counted (`countStop()`), by conversation, the latest `STOP_REQUESTS_KEPT`: a later attempt
   * of the same request (sent again once its first failed) counts it no more, as the browser counts one press once
   * (`src/web/api.ts`). Forgotten with the chat.
   */
  private stopRequests = new Map<string, Set<string>>();
  /**
   * The request being handled on a conversation (`actsFrom()`), with the user's act it took as it reached the server.
   * Carried into everything it starts, as the request's language is (`withLang()`), but read only while it is handled
   * (`open`): a run or a timer it started that goes on after it is Harness Relay's (`userAct()` gives it no act).
   */
  private readonly requests = new AsyncLocalStorage<{ readonly convId: string; act: Act; open: boolean }>();
  /**
   * Background jobs (Settings → Tools → Tool library, `jobs.ts`): the members' long commands that go on after
   * their turns; their cards are kept up to date and the member that started one is woken when it ends.
   */
  jobs!: JobManager;
  /** Local meeting notes service (`meetings.ts`): supplies transcript deltas and the `meeting_transcript` tool. */
  meetings?: MeetingService;
  /** App preview manager (`appPreviews.ts`): grants the read-only `preview_observe` tool scoped to each conversation. */
  previews?: AppPreviews;
  /** Harness Relay's own tools (`gateway.ts`), when the server runs them, and their outbox. */
  gateway?: ToolGateway;
  outbox?: Outbox;
  /** Optional Phase 2 loopback LLM compaction proxy (controlled live by `SettingsStore.costOptimization()`). */
  costProxy?: LlmCostProxy;
  private readonly costProxyRoutes = new Map<
    string,
    { handle: ProxyRouteHandle; sessionId?: string; level: 'light' | 'medium' | 'heavy' }
  >();
  /** Told when a conversation is deleted (its browser closes, and its profile goes). */
  onDelete?: (convId: string) => void;
  /** New suggestions to explore (waiting, or explored without asking): the push notifications. */
  onSuggestions?: (made: Suggestion[]) => void;
  /** New project task adjustment suggestions: the push notifications. */
  onProjectAdjustments?: (proposed: ProposedProjectAdjustments) => void;
  /** Background project brief synthesis finished or failed: the push notifications. */
  onProjectBrief?: (ev: ProjectBriefAlertEvent) => void;
  /** Background global Ask-the-Lead finished or failed: the push notifications. */
  onWorkspaceAsk?: (ev: WorkspaceAskAlertEvent) => void;
  /** An automation still waits for the user's answer, a while after it asked (`pause_reminder`): reminded by a notification. */
  onReminder?: (convId: string) => void;
  /** In-flight background project brief synthesis jobs, keyed by discovery conversation id. */
  private briefSyntheses = new Map<string, { groupId: string; abort: AbortController }>();
  private briefSynthesisJobs = new Set<Promise<void>>();
  /** In-flight background Ask-the-Project Q&A runs, keyed by `project_ask_threads.id`. */
  private projectAsks = new Map<string, { groupId: string; messageId: string; abort: AbortController; streamingText: string }>();
  private projectAskJobs = new Set<Promise<void>>();
  private projectAskListeners = new Map<string, Set<{ onEvent: (ev: ProjectAskStreamEvent) => void; onClose?: () => void }>>();
  /** In-flight background global Ask-the-Lead run (single-flight), with live partial answer buffer. */
  private workspaceAskRun?: { messageId: string; abort: AbortController; streamingText: string };
  private workspaceAskJobs = new Set<Promise<void>>();
  private workspaceAskListeners = new Set<(ev: WorkspaceAskStreamEvent) => void>();

  private readonly planner: PlannerSource;
  private readonly hasPlanner: boolean;
  private unsubscribeLead?: () => void;

  constructor(
    private store: Store,
    private hub: Hub,
    private settings: SettingsStore,
    planner?: PlannerSource,
    /** Told after each turn and run, to send the conversation to AgentsView. */
    private traces?: TraceSink,
  ) {
    this.hasPlanner = Boolean(planner);
    this.planner = planner ?? { context: async () => ({ available: [], catalog: [], presets: store.listPresets() }) };
    this.grouper = new AutoGrouper(
      store,
      settings,
      (conv, provider, sessionId) => this.linkSession(conv, provider, sessionId),
      (p, chosen, account) => this.modelFor(p, chosen, account),
      (conv) => {
        this.emitConversation(conv);
        // AgentsView shows the title as the thread's name.
        this.trace(conv);
      },
      (p, model, chosen, account) => this.effortFor(p, model, chosen, account),
    );
    this.drafts = new LeadDrafts(
      store,
      settings,
      this.planner,
      (p, chosen, account) => this.modelFor(p, chosen, account),
      undefined,
      (p, model, chosen, account) => this.effortFor(p, model, chosen, account),
    );
    this.adjustments = new AdjustmentReviews(store, this.drafts, {
      unavailable: (id) => {
        if (this.closing) return new HttpError(503, t().shuttingDown);
        if (this.deletingProjects.has(id)) return new HttpError(409, t().projectPlanChanged);
        return undefined;
      },
      clarificationPending: (id) => this.projectClarificationPending(id),
      create: (id, threads) => this.plannedChats(id, threads),
      open: (group, id, message) => this.openPlannedChat(group, id, message, true),
      wake: (convId) => {
        this.wakeThread(convId);
      },
      proposed: (proposal) => this.onProjectAdjustments?.(proposal),
      maxDepends: () => this.settings.limits().projectMaxDependsOn,
      timeoutMs: () => this.settings.limits().turnTimeoutMinutes * 60_000,
    });
    this.memory = new LongTermMemory(store, settings, {
      cardChanged: (note, status) => this.updateMemoryCard(note, status),
      modelFor: (p, chosen, account) => this.modelFor(p, chosen, account),
      effortFor: (p, model, chosen, account) => this.effortFor(p, model, chosen, account),
    });
    this.suggestions = new Suggestions(store, settings, {
      explore: (s, auto) => this.startExploration(s, auto),
      announce: (made) => this.onSuggestions?.(made),
      modelFor: (p, chosen, account) => this.modelFor(p, chosen, account),
      effortFor: (p, model, chosen, account) => this.effortFor(p, model, chosen, account),
    });
    this.useJobs(new JobManager({ ...defaultJobDeps(), limits: () => this.settings.limits() }));
    this.jobs.onPersist = (rec) => this.store.saveBackgroundJob(rec);
    this.jobs.onStatusChange = (id, status, exitCode, endedAt) => this.store.updateBackgroundJobStatus(id, status, exitCode, endedAt);
    store.recoverTaskPlans();
    for (const id of store.pendingGoalReviews()) this.adjustments.changedGoal(id);
    this.syncDiscoveryLeads();
    this.unsubscribeLead = settings.onLeadChange?.(() => this.syncDiscoveryLeads());
    this.store.setPinCheck((id) => this.isPinned(id));
  }

  /** Whether `convId` has any live in-memory orchestrator/SSE holder and must stay resident in `Store.cache`. */
  isPinned(convId: string): boolean {
    if (
      this.runs.has(convId) ||
      this.finishing.has(convId) ||
      this.reserved.has(convId) ||
      this.starting.has(convId) ||
      this.claims.has(convId) ||
      this.designing.has(convId) ||
      this.reviewing.has(convId) ||
      this.reviewOnly.has(convId) ||
      this.deleting.has(convId) ||
      this.checking.has(convId) ||
      this.sendingFound.has(convId) ||
      this.opening.has(convId) ||
      this.folderHolds.has(convId) ||
      this.preparingTracking.has(convId) ||
      this.heldFolders.has(convId) ||
      this.filesHolds.has(convId) ||
      this.steering.has(convId) ||
      this.revisions.has(convId) ||
      this.branching.has(convId) ||
      this.briefSyntheses.has(convId) ||
      this.hub.hasSubscribers(convId)
    ) {
      return true;
    }
    for (const sh of this.sharing) if (sh.convId === convId) return true;
    for (const a of this.approvals.values()) if (a.convId === convId) return true;
    for (const c of this.handovers.values()) if (c === convId) return true;
    for (const s of this.sideFollowUpRuns.values()) if (s.convId === convId) return true;
    for (const r of this.commandRuns.values()) if (r.convId === convId) return true;
    for (const i of this.interactive.values()) if (i.convId === convId) return true;
    if (this.jobs?.running(convId).length) return true;
    return false;
  }

  /** The background jobs' manager (one with stand-ins, in tests): its cards and ends come here. */
  useJobs(jobs: JobManager): void {
    jobs.onUpdate = (job) => this.jobCard(job);
    jobs.onEnd = (job) => this.jobEnded(job);
    this.jobs = jobs;
  }

  /** Local meeting notes service: supplies `<meeting_transcript>` deltas and grants the `meeting_transcript` tool. */
  useMeetings(meetings: MeetingService): void {
    this.meetings = meetings;
  }

  /** App preview manager: supplies the read-only `preview_observe` tool for each conversation's own preview. */
  usePreviews(previews: AppPreviews): void {
    this.previews = previews;
  }

  /** Known secret values for `conv`, used to mask read-only preview observation output. */
  secretValuesFor(conv: Conversation): Promise<string[]> {
    return this.threadSecrets(conv);
  }

  /**
   * The model a run of `p` (as `account`) gets: the one chosen, else that account's default in Settings; for an open agent with
   * neither, the default its model picker shows (`PlannerSource.defaultModel`), so that what runs is
   * what the picker said. Undefined: the CLI decides (an open agent then says to pick one).
   */
  async modelFor(p: Provider, chosen?: string, account?: string): Promise<string | undefined> {
    const model = chosen?.trim() || this.settings.defaultModel(p, account);
    if (model || !isOpenProvider(p) || !this.planner.defaultModel) return model || undefined;
    try {
      return (await this.planner.defaultModel(p)) || undefined;
    } catch (err) {
      console.warn(`[orchestrator] could not ask for ${p}'s default model:`, (err as Error).message);
      return undefined;
    }
  }

  /**
   * The reasoning effort a run of `p` on `model` (as `account`) sends: `chosen`, else that account's
   * default in Settings, checked against the model's supported efforts (`resolveRunEffort()`). An effort
   * the model does not take is mapped to its fallback or dropped so the CLI runs at its own default.
   */
  async effortFor(p: Provider, model: string | undefined, chosen?: string, account?: string): Promise<string | undefined> {
    const defaultEffort = this.settings.defaultEffort(p, account) || undefined;
    if (!chosen?.trim() && !defaultEffort) return undefined;
    const catalog = await this.catalogOf(p, this.settings.resolveAccount(p, account));
    return resolveRunEffort(catalog, model, chosen, defaultEffort, p);
  }

  /**
   * A run is under way: registered, or being set up (`starting`, from the moment `start()` is called,
   * before its workspace is prepared). A run that follows another (a message sent during a review or
   * with "stop and send this instead", what waited for a run of its own, the team the lead agent just
   * designed) is set up after the one before has ended, with git awaited meanwhile: counted from its
   * start, the conversations' list never shows the conversation done in between, so the sidebar shows
   * no gap and no "agents finished" notification goes out before the run that answers is over. (The
   * open chat's status event still says the run before ended, after Stop or "stop and send this
   * instead", until the next one is registered: `emitStatus()`.)
   */
  isRunning(id: string): boolean {
    return this.runs.has(id) || this.claims.has(id) || this.checking.has(id);
  }

  /**
   * How many conversations have agents at work: a run (replying, designing a team, waiting for an
   * approval) or one being set up, the lead agent changing a team or sorting the conversation into a
   * group, a branch being made, a change being made to the conversation (`reserved`: a parallel
   * reply applied to the working directory, a settings change), or a fixed command's run. A team waiting for the user's answer
   * or for its team to be confirmed has none. The desktop app waits until there are none before it
   * switches to a new version.
   */
  busy(): number {
    return new Set([
      ...this.runs.keys(),
      ...this.claims.keys(),
      ...this.reserved.keys(),
      ...this.revisions.keys(),
      ...this.branching.keys(),
      ...this.grouper.sorting(),
      // The lead agent drafting for an editor (a template, team checks, a schedule, the sidebar's groups).
      ...this.drafts.keys(),
      // The lead agent tidying the long-term memory, which no conversation owns.
      ...(this.memory.tidying ? ['memory'] : []),
      // The lead agent looking through the chats for topics to suggest, which no conversation owns either (once it
      // is asked: a pass a run's end starts by itself reads first, and often stops there).
      ...(this.suggestions.asking ? ['suggestions'] : []),
      // A fixed command's run (Try it, the outbox, a schedule): an update would stop it halfway, a post half sent.
      ...[...this.commandRuns.entries()].map(([id, r]) => r.convId ?? `command:${id}`),
      // A background job: an update would stop it, and its work with it.
      ...this.jobs.running().map((j) => j.convId),
    ]).size;
  }

  /** The lead agent is sorting this new conversation into one of the user's groups. */
  isSorting(id: string): boolean {
    return this.grouper.isSorting(id);
  }

  /**
   * Have the lead agent sort a new conversation into one of the user's sidebar groups, by what it is
   * about, and (`name`: its title is the one `about` gave it) name it.
   */
  sortIntoGroup(conv: Conversation, about: string, name = false): void {
    this.grouper.start(conv, about, name);
  }

  /** Some conversation is replying, being set up, or being sorted into a group. */
  anyRunning(): boolean {
    return (
      this.runs.size > 0 ||
      this.claims.size > 0 ||
      this.grouper.busy ||
      this.drafts.busy ||
      this.revisions.size > 0 ||
      this.memory.tidying ||
      this.suggestions.looking
    );
  }

  /**
   * Shutting down, once every CLI process is gone (`killAll()`): a run whose team was taking turns carries on once the
   * server starts again, its members resuming their sessions (`DurableRunRecord.clean`), as no CLI of theirs is left
   * running. A server that never gets this far leaves them unmarked, and the next start gives them fresh sessions.
   */
  stoppedCleanly(): void {
    this.store.durable.markCleanShutdown([...this.stoppedRuns]);
    this.stoppedRuns.clear();
  }

  /** Running, or reserved by a request that will change it. */
  private isBusy(id: string): boolean {
    // A fixed command, or an interactive command in the working directory, holding the folder (`folderHolds`):
    // nothing starts there until it ends (a message, Retry, Resend, Fix, a team confirmed, a schedule's time).
    return this.runs.has(id) || this.reserved.has(id) || this.deleting.has(id) || this.folderHolds.has(id);
  }

  /** Reserve a conversation; the returned function releases it (once). */
  private reserve(convId: string): () => void {
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    this.reserved.set(convId, released);
    return () => {
      if (this.reserved.get(convId) === released) this.reserved.delete(convId);
      release();
    };
  }

  /** Why nothing new may start on this conversation now, if anything. */
  private checkAvailable(convId: string, busyMessage: string): void {
    if (this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    // No team replies then: say what holds it (the composer sends nothing meanwhile, `folderHeld()`).
    if (this.folderHolds.has(convId) && !this.runs.has(convId)) throw new HttpError(409, this.heldMessage(convId));
    if (this.isBusy(convId)) throw new HttpError(409, busyMessage);
  }

  /**
   * Run `fn` with the conversation reserved: no run, apply or settings change can start on it until
   * `fn` settles (requests in between get 409 `busyMessage`), and a delete waits for it. Once it is let go, one decision
   * picks what starts: what the request starts itself, once `fn` went well (`then`, whether it started something: a team
   * set by hand answers the question its design was for), else what waits for the chat (`startWhenFree()`, which the
   * user's Stop holds: `userHolds()`).
   */
  async exclusive<T>(convId: string, busyMessage: string, fn: () => Promise<T>, opts: { then?: () => boolean } = {}): Promise<T> {
    this.checkAvailable(convId, busyMessage);
    const release = this.reserve(convId);
    let went = false;
    try {
      const out = await fn();
      went = true;
      return out;
    } finally {
      release();
      if (!(went && opts.then?.())) this.startWhenFree(convId);
    }
  }

  /**
   * Delete a conversation: let a request that is changing it finish, stop its run and wait until the
   * run has wound down (it still writes its final state), then remove its worktrees, kept snapshot
   * refs and rows.
   */
  async deleteConversation(convId: string): Promise<void> {
    this.deleting.add(convId);
    this.meetings?.onConversationDeleted(convId);
    try {
      // A branch being made from it is still copying its attached files.
      await Promise.allSettled([...(this.branching.get(convId) ?? [])]);
      // A command the user runs from one of its cards stops with it, and so does a fixed command's run its card follows.
      this.stopInteractive(convId);
      for (const r of this.commandRuns.values()) if (r.convId === convId) r.abort.abort();
      // Its background jobs stop, nobody woken.
      const jobsStopped = this.jobs.stopConversation(convId, t().jobs.stoppedDeleted);
      this.clearJobWake(convId);
      // A team checks' command running by itself is stopped: its reservation then ends at once.
      this.checking.get(convId)?.abort();
      this.briefSyntheses.get(convId)?.abort.abort();
      this.briefSyntheses.delete(convId);
      // A run being set up gives up when it sees the delete; a settings change or an apply finishes.
      for (let pending = this.reserved.get(convId); pending; pending = this.reserved.get(convId)) await pending;
      const run = this.runs.get(convId);
      if (run) {
        run.abort.abort();
        await run.done;
      }
      await this.grouper.cancel(convId);
      this.told.delete(convId);
      // Where its members' turns went on meanwhile (`movedAway`), by conversation and member.
      for (const key of this.movedAway.keys()) if ((JSON.parse(key) as string[])[0] === convId) this.movedAway.delete(key);
      // Stop every one first, then wait: one slow to end must not keep the others going.
      const revisions = [...(this.revisions.get(convId) ?? [])];
      for (const r of revisions) r.abort.abort();
      await Promise.all(revisions.map((r) => r.done.catch(() => undefined)));
      // Stop any active private side follow-up turns on this conversation and wait for them to settle.
      const sideRuns = [...this.sideFollowUpRuns.values()].filter((r) => r.convId === convId);
      for (const r of sideRuns) r.abort.abort();
      await Promise.all(sideRuns.map((r) => r.done.catch(() => undefined)));
      // Their folders go once they ended (results and logs alike).
      await jobsStopped;
      this.jobs.remove(convId);
      const conv = this.store.get(convId);
      const taskGroupId = this.store.taskGroupOf(convId)?.id;
      if (conv) {
        await this.cleanupWorktrees(conv);
        // What each open agent kept for its members, its lead agent and its group sorter.
        const members = new Set([...conv.agents.map((a) => a.id), ...Object.keys(conv.agentState)]);
        removeConversationState(
          [
            ...OPEN_PROVIDERS.flatMap((p) => this.settings.openAgentHomes(p)),
            ...this.settings.customAcp.list().flatMap((h) => this.settings.openAgentHomes(h.provider)),
          ],
          convId,
          [...members],
          (conv.sideFollowUps ?? []).map((th) => th.id),
        );
      }
      // A schedule that opened it no longer links to it.
      for (const id of this.store.delete(convId)) {
        const linked = this.store.get(id);
        if (linked) this.emitConversation(linked);
      }
      if (taskGroupId) this.settleUnneededUnsharedGates(taskGroupId);
      this.traces?.forget?.(convId);
      this.outbox?.forget(convId);
      this.skipNotes.delete(convId);
      // Once the chat is gone, where a late Stop counts nothing (`countStop()`): kept if deleting it failed before.
      this.stops.delete(convId);
      this.stopRequests.delete(convId);
      for (const key of this.secretsAnswered) if (key.startsWith(`${convId}\n`)) this.secretsAnswered.delete(key);
      for (const [key, entry] of this.costProxyRoutes) {
        if (key.startsWith(`${convId}\0`)) {
          entry.handle.close();
          this.costProxyRoutes.delete(key);
        }
      }
      this.onDelete?.(convId);
    } finally {
      this.deleting.delete(convId);
    }
  }

  /** Every run finished (or `ms` passed): used on shutdown before the database closes. */
  async settled(ms: number): Promise<void> {
    const all = Promise.allSettled([
      ...[...this.runs.values()].map((r) => r.done),
      ...[...this.revisions.values()].flatMap((set) => [...set].map((r) => r.done)),
      ...[...this.sideFollowUpRuns.values()].map((r) => r.done),
      ...[...this.branching.values()].flatMap((set) => [...set]),
      ...this.checkWork,
      ...this.commandWork,
      this.jobs.settled(),
      this.grouper.settled(),
      this.drafts.settled(),
      this.adjustments.settled(),
      this.briefSynthesesSettled(),
      this.projectAsksSettled(),
      this.workspaceAsksSettled(),
      this.memory.settled(),
      this.suggestions.settled(),
    ]);
    await Promise.race([all, new Promise((r) => setTimeout(r, ms).unref())]);
  }

  activeAgentIds(id: string): string[] {
    return [...(this.runs.get(id)?.active ?? [])];
  }

  /** An agent in this conversation is waiting for the user to approve something. */
  isWaiting(id: string): boolean {
    for (const a of this.approvals.values()) if (a.convId === id && !a.reviewing) return true;
    // An agent handed the browser to the user (a sign-in), and waits for it back.
    for (const c of this.handovers.values()) if (c === id) return true;
    // Something an agent asked to send waits in the outbox for the user.
    return (this.outbox?.waiting(id) ?? 0) > 0;
  }

  /** At startup: the cards of items a stop of the server cut off while sending say so (`Outbox.interrupted`). */
  reconcileOutbox(): void {
    for (const item of this.outbox?.interrupted ?? []) this.updateOutboxCard(item);
  }

  /** The card of an outbox item in its reply, as the item now is. */
  private updateOutboxCard(item: OutboxItem, forAgent?: string): void {
    const conv = this.store.get(item.convId);
    const msg = conv?.messages.find((m) => m.id === item.messageId);
    const part = msg?.parts.find((p): p is Extract<MessagePart, { type: 'outbox' }> => p.type === 'outbox' && p.id === item.id);
    if (!conv || !msg || !part) return;
    part.status = item.status;
    if (item.result !== undefined) part.result = item.result;
    // How it ended, for the agent that asked: in its next turn (`outboxNotes()`).
    if (item.status !== 'pending' && item.status !== 'sending') part.forAgent = forAgent ?? withLang('en', () => outboxAnswerText(item));
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  /**
   * The working directory's secrets (names) and fixed commands for a member's turn prompt (`handoffsNow()`),
   * when they are not what its session last heard (`seen`, as `handoffs:<digest>`): undefined when they are,
   * or when there is nothing and it never heard of any. `text` is '' once all of them are gone.
   */
  private handoffsNow(conv: Conversation, seen: ReadonlySet<string>): { text: string; key: string } | undefined {
    const folder = this.handoffFolder(conv);
    const text = handoffsNow({
      secrets: this.settings.handoffs.secretNames(folder).map((s) => s.name),
      commands: this.settings.handoffs.commands(folder),
    });
    const key = `${HANDOFFS_SEEN}${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
    if (seen.has(key)) return undefined;
    if (!text && ![...seen].some((k) => k.startsWith(HANDOFFS_SEEN))) return undefined;
    return { text, key };
  }

  /**
   * This chat's automation for a member's turn prompt (`scheduleNow()`), when it is not what its session
   * last heard (`seen`, as `schedule:<digest>`): undefined when it is, or when there is none and it never
   * heard of one. `text` is '' once it is gone. However it changed (an agent's proposal created, the
   * user's own edit in the form, a run's result), the member hears it at its next turn.
   */
  private scheduleNow(conv: Conversation, seen: ReadonlySet<string>): { text: string; key: string } | undefined {
    const s = conv.schedule;
    const command = s?.command ? this.settings.handoffs.command(s.command)?.name : undefined;
    const text = scheduleNow(s, command);
    const key = `${SCHEDULE_SEEN}${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
    if (seen.has(key)) return undefined;
    if (!text && ![...seen].some((k) => k.startsWith(SCHEDULE_SEEN))) return undefined;
    return { text, key };
  }

  /** The working directory a conversation's secrets and fixed commands are kept for: its first one, as a real path. */
  handoffFolder(conv: Conversation): string {
    return realPath(conv.settings.cwd);
  }

  /**
   * Takes a finished reply's hand-off blocks out of its text and records them: the secrets it asks for
   * and the fixed commands it proposes become cards that wait for the user (returns whether there is
   * one); a run of a saved fixed command goes to the outbox, for the user to send. `again`: a second
   * take-out for the same reply (the run that asked for the cards it left out), where what the reply has
   * already counts against each limit, and a secret it asks for or a command it proposes already gets
   * no second card. `automation`: whether an automation's run wrote it, which every take-out of the reply
   * must say (`handoffCardBlock()`): its cards are never acted on, nor replace one the user may act on.
   */
  private takeHandoffs(conv: Conversation, msg: ChatMessage, agent: AgentConfig, o: { automation: boolean; again?: boolean }): boolean {
    const blocks = takeHandoffBlocks(msg);
    if (!blocks.length) return false;
    const folder = this.handoffFolder(conv);
    const store = this.settings.handoffs;
    const had = {
      secrets: new Set(o.again ? msg.parts.flatMap((p) => (p.type === 'secrets' ? p.asks.map((a) => a.name) : [])) : []),
      commands: new Set(o.again ? msg.parts.flatMap((p) => (p.type === 'command' ? [p.proposal.name] : [])) : []),
      interactive: o.again ? msg.parts.filter((p) => p.type === 'interactive').length : 0,
    };
    const asks: SecretAsk[] = [];
    // The blocks past a reply's limits: the user and, on its next turn, the agent are told which.
    const left = { secrets: [] as string[], commands: [] as string[], interactive: 0 };
    for (const b of blocks) {
      if (b.kind !== 'secret' || asks.some((a) => a.name === b.name) || had.secrets.has(b.name)) continue;
      if (had.secrets.size + asks.length >= HANDOFF_LIMITS.secretsPerReply) {
        if (!left.secrets.includes(b.name)) left.secrets.push(b.name);
        continue;
      }
      asks.push({
        name: b.name,
        ...(b.label ? { label: b.label } : {}),
        ...(b.reason ? { reason: b.reason } : {}),
        ...(b.url ? { url: b.url } : {}),
        status: 'waiting',
        ...(store.has(folder, b.name) ? { had: true } : {}),
      });
    }
    if (asks.length) msg.parts.push({ type: 'secrets', id: randomUUID(), folder, asks });
    let proposed = 0;
    const renewed = new Set<string>();
    let replaced = false;
    for (const b of blocks) {
      if (b.kind !== 'command') continue;
      if (had.commands.has(b.name)) {
        // Proposed again by the run that asked for left-out cards (its secrets named, say): it replaces the
        // reply's own card of that name, while the user has not decided it.
        const card = msg.parts.find(
          (p): p is Extract<MessagePart, { type: 'command' }> => p.type === 'command' && p.proposal.name === b.name,
        );
        if (card?.status === 'proposed') {
          const { kind: _kind, input, ...proposal } = b;
          card.proposal = proposal;
          if (input) card.input = input;
          else delete card.input;
          replaced = true;
        }
        continue;
      }
      if (had.commands.size + proposed >= HANDOFF_LIMITS.commandsPerReply) {
        if (!left.commands.includes(b.name)) left.commands.push(b.name);
        continue;
      }
      const { kind: _kind, input, ...proposal } = b;
      // A saved command of the same name would be replaced (its schedules and outbox runs then run this one).
      // One an automation's run proposed is never saved from its card: nobody watched that run. Nor on native Windows,
      // where Harness Relay's own sandbox does not run: the card says so at once.
      const blocked = handoffCardBlock(this.fixedCommandDeps.platform === 'win32', o.automation);
      msg.parts.push({
        type: 'command',
        id: randomUUID(),
        folder,
        proposal,
        status: 'proposed',
        ...(store.commandByName(folder, proposal.name) ? { replaces: true } : {}),
        ...(input ? { input } : {}),
        ...(blocked ? { blocked } : {}),
      });
      if (!blocked) renewed.add(proposal.name);
      proposed++;
    }
    if (renewed.size) this.supersedeProposals(conv, msg, folder, renewed);
    // Commands for the user to run themselves: never started from an automation's run, nor on native Windows.
    let interactive = 0;
    const blocked = handoffCardBlock(this.interactiveDeps.platform === 'win32', o.automation);
    for (const b of blocks) {
      if (b.kind !== 'interactive') continue;
      if (had.interactive + interactive >= INTERACTIVE_LIMITS.perReply) {
        left.interactive++;
        continue;
      }
      const configFiles = workdirConfigFiles(folder);
      msg.parts.push({
        type: 'interactive',
        id: randomUUID(),
        folder,
        run: b.run,
        ...(b.reason ? { reason: b.reason } : {}),
        ...(b.workdir ? { workdir: true } : {}),
        configFiles,
        configDigest: workdirDigest(folder, configFiles),
        ...(blocked ? { blocked } : {}),
        status: 'proposed',
      });
      interactive++;
    }
    const leftOut = leftOutNotice(left);
    if (leftOut) msg.parts.push(leftOut);
    for (const b of blocks) {
      if (b.kind !== 'command-run') continue;
      const cmd = store.commandByName(folder, b.name);
      if (!cmd || !this.outbox) {
        msg.parts.push({ type: 'notice', text: t().handoffs.noCommand(b.name) });
        continue;
      }
      const { item, existing } = this.outbox.add(
        {
          convId: conv.id,
          messageId: msg.id,
          agentId: agent.id,
          agentName: agent.name,
          tool: FIXED_COMMAND_TOOL,
          title: t().handoffs.outboxTitle(cmd.name),
          preview: {
            fields: [
              { label: t().handoffs.fieldCommand, value: cmd.run },
              { label: t().handoffs.fieldFolder, value: cmd.cwd ? join(folder, cmd.cwd) : folder },
              ...(cmd.hosts.length ? [{ label: t().handoffs.fieldHosts, value: cmd.hosts.join(', ') }] : []),
            ],
            ...(b.input ? { body: b.input } : {}),
          },
        },
        // What the card showed, pinned: a command saved again with another command line is not run for it.
        { commandId: cmd.id, run: cmd.run, hosts: cmd.hosts, secrets: cmd.secrets, cwd: cmd.cwd ?? '', input: b.input },
      );
      if (!existing)
        msg.parts.push({
          type: 'outbox',
          id: item.id,
          tool: item.tool,
          title: item.title,
          preview: item.preview,
          status: 'pending',
          command: { id: cmd.id },
        });
    }
    return asks.length > 0 || proposed > 0 || interactive > 0 || replaced;
  }

  /**
   * The cards a finished reply leaves the user without (`handoffGaps()`): a script its turn wrote that
   * reads $RELAY_SECRETS_FILE in a reply that proposes no command and with none to run it (not on native
   * Windows, where no fixed command runs), and a secret a command it proposes names that is neither kept
   * nor asked for on a card, while the reply has room for one; and a command it proposes that runs such
   * a script but names no secret. None for a reply that passed. `worktrees`: a parallel turn's, whose
   * files are read there. `scripts`: those found already (a second check reads no file again). None
   * when they cannot be told (a working directory gone): the reply stands as it is.
   */
  private async replyGaps(
    conv: Conversation,
    msg: ChatMessage,
    o: { worktrees?: readonly AgentWorktree[]; scripts?: string[] } = {},
  ): Promise<{ gaps: HandoffGap[]; scripts: string[] }> {
    try {
      return await this.gapsOf(conv, msg, o);
    } catch (err) {
      console.warn('[orchestrator] could not check the cards a reply needs:', (err as Error).message);
      return { gaps: [], scripts: [] };
    }
  }

  private async gapsOf(
    conv: Conversation,
    msg: ChatMessage,
    o: { worktrees?: readonly AgentWorktree[]; scripts?: string[] },
  ): Promise<{ gaps: HandoffGap[]; scripts: string[] }> {
    if (isPass(textOf(msg))) return { gaps: [], scripts: [] };
    const folder = this.handoffFolder(conv);
    const proposed = msg.parts.flatMap((p) => (p.type === 'command' ? [p.proposal] : []));
    // Read only where they would count: no command proposed, or one that names no secret.
    const count = !proposed.length || proposed.some((c) => !c.secrets.length);
    const scripts =
      o.scripts ??
      (this.fixedCommandDeps.platform === 'win32' || !count
        ? []
        : await secretsScripts(msg.changes, folder, (root) => o.worktrees?.find((w) => w.root === root)?.path));
    const room = HANDOFF_LIMITS.secretsPerReply - msg.parts.reduce((n, p) => n + (p.type === 'secrets' ? p.asks.length : 0), 0);
    if (!scripts.length && !(room > 0 && proposed.some((c) => c.secrets.length))) return { gaps: [], scripts };
    const store = this.settings.handoffs;
    const parts = [...conv.messages.filter((m) => m !== msg), msg].flatMap((m) => m.parts);
    const gaps = handoffGaps({
      scripts,
      commands: [
        ...store.commands(folder),
        ...parts.flatMap((p) => (p.type === 'command' && p.folder === folder && p.status === 'proposed' ? [p.proposal] : [])),
      ],
      proposed,
      asked: new Set([
        ...store.secretNames(folder).map((s) => s.name),
        ...parts.flatMap((p) =>
          p.type === 'secrets' && p.folder === folder ? p.asks.filter((a) => a.status !== 'saved').map((a) => a.name) : [],
        ),
      ]),
    });
    // The secrets past the reply's limit could get no card, neither from the agent nor from Harness Relay.
    let secrets = 0;
    return { gaps: gaps.filter((g) => g.kind !== 'secret' || secrets++ < room), scripts };
  }

  /**
   * What a reply still leaves the user without once its agent was asked for it, or could not be: a card
   * of Harness Relay's own for the secrets its proposed commands name, and a note of each script no
   * command runs, for the user and, at its next turn, the agent. Returns whether it asks the user.
   */
  private fillGaps(conv: Conversation, msg: ChatMessage, agent: AgentConfig, gaps: readonly HandoffGap[]): boolean {
    const asks: SecretAsk[] = gaps.flatMap((g) =>
      g.kind === 'secret' ? [{ name: g.name, reason: t().handoffs.secretForCommand(g.command), status: 'waiting' as const }] : [],
    );
    if (asks.length) msg.parts.push({ type: 'secrets', id: randomUUID(), folder: this.handoffFolder(conv), asks, byRelay: true });
    for (const g of gaps) {
      if (g.kind !== 'unnamed') continue;
      msg.parts.push({
        type: 'notice',
        text: t().handoffs.commandWithoutSecrets(agent.name, g.command, g.path),
        forAgent: `The fixed command "${g.command}" your last reply proposed runs the file ${JSON.stringify(g.path)}, which reads $RELAY_SECRETS_FILE, but names no secret, so a run of it gets none. If it needs secrets, propose it again with secrets="…" naming them, and a <secret> block for each not kept yet.`,
      });
    }
    const scripts = gaps.flatMap((g) => (g.kind === 'script' ? [g.path] : []));
    if (scripts.length) {
      const one = scripts.length === 1;
      const named = scripts.map((p) => JSON.stringify(p)).join(', ');
      msg.parts.push({
        type: 'notice',
        text: t().handoffs.scriptWithoutCommand(agent.name, scripts),
        forAgent: `The file${one ? '' : 's'} ${named}, which your last reply wrote, ${one ? 'reads' : 'read'} $RELAY_SECRETS_FILE, but no fixed command runs ${one ? 'it' : 'them'}, so the user got no card to save and try ${one ? 'it' : 'them'} with. If ${one ? 'it is' : 'they are'} meant to run as a fixed command, propose ${one ? 'it' : 'them'} with a <command> block, and a <secret> block for each secret not kept yet.`,
      });
    }
    return asks.length > 0;
  }

  /**
   * A reply proposed fixed commands named `names` for `folder`: the cards of replies before the user's
   * latest message proposing one of those names, still undecided, are dismissed as superseded, so that
   * the user saves the latest. Cards since that message stay (the same reply's, a parallel teammate's in
   * the same round): the user picks one of them.
   */
  private supersedeProposals(conv: Conversation, msg: ChatMessage, folder: string, names: ReadonlySet<string>): void {
    const at = conv.messages.findIndex((m) => m.id === msg.id);
    const since = conv.messages.slice(0, at < 0 ? conv.messages.length : at).findLastIndex((m) => m.author.kind === 'user');
    for (const m of conv.messages.slice(0, Math.max(since, 0))) {
      let changed = false;
      for (const part of m.parts) {
        if (part.type !== 'command' || part.status !== 'proposed' || part.folder !== folder || !names.has(part.proposal.name)) continue;
        part.status = 'dismissed';
        part.superseded = true;
        changed = true;
      }
      if (changed) this.saveCard(conv, m);
    }
  }

  /** A secrets or command card of a reply. */
  private handoffCard<K extends 'secrets' | 'command' | 'interactive'>(
    convId: string,
    messageId: string,
    partId: string,
    type: K,
  ): { conv: Conversation; msg: ChatMessage; part: Extract<MessagePart, { type: K }> } {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    const msg = conv.messages.find((m) => m.id === messageId);
    const part = msg?.parts.find((p): p is Extract<MessagePart, { type: K }> => p.type === type && 'id' in p && p.id === partId);
    if (!msg || !part) throw new HttpError(404, t().handoffs.cardNotFound);
    return { conv, msg, part };
  }

  private saveCard(conv: Conversation, msg: ChatMessage): void {
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  /** Posts the user's answer to a card as their message, which the team takes as the answer to its question. */
  /** Posts a card's answer as the user's message, or queues it; false when neither could be (the queue was full). */
  private async answerCard(convId: string, text: string): Promise<boolean> {
    // Decided already, the answer is never refused for the user's Stop (`userAct()`'s `refuse`).
    const act = this.userAct(convId, false);
    if (!this.outdated(convId, act)) {
      try {
        await this.send(convId, text, undefined, false, undefined, { by: act, cardAnswer: true });
        return true;
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
      }
    }
    // Refused at the last moment (`cardAnswerable()` was asked before the card was decided), or a Stop of the user's came
    // after it: the card is decided, so its answer waits in the queue, which goes once the conversation can take it,
    // never lost; Harness Relay's when a Stop came after it (one pressed meanwhile too), which the Stop's hold holds back.
    const conv = this.store.get(convId);
    if (!conv) return false;
    try {
      this.enqueue(conv, text, undefined, { act: this.outdated(convId, act) ? undefined : act, cardAnswer: true });
      return true;
    } catch {
      /* the queue is full: the card says what was decided */
      return false;
    }
  }

  /**
   * Refuses, as `send()` would, the user's answer on a card while it could not be posted (the conversation
   * held for a moment, its queue full): asked before the card is decided, so that it can be answered again.
   */
  private cardAnswerable(convId: string, msg?: ChatMessage): void {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    // Its reply still being written (its agent asked once more for the cards it left out): the answer
    // would wait behind the question that reply ends with, so it waits for the reply instead.
    if (msg?.status === 'streaming') throw new HttpError(409, t().handoffs.replyWriting);
    if (this.queues(conv)) {
      if ((conv.queue?.length ?? 0) >= MAX_QUEUE) throw new HttpError(409, t().queueFull(MAX_QUEUE));
      return;
    }
    this.getIdle(convId);
  }

  /**
   * The user's answer to a secrets card: the values given (kept for the card's folder, in the credential
   * store, never in the chat), or none (`decline`). Asks left without a value are declined. The answer
   * the team gets names them, never a value.
   */
  async answerSecrets(
    convId: string,
    messageId: string,
    partId: string,
    answer: { values?: Record<string, string>; decline?: boolean },
  ): Promise<void> {
    const { conv, msg, part } = this.handoffCard(convId, messageId, partId, 'secrets');
    const waiting = part.asks.filter((a) => a.status === 'waiting');
    if (!waiting.length) throw new HttpError(409, t().handoffs.cardDecided);
    this.cardAnswerable(convId, msg);
    let saved: string[] = [];
    if (!answer.decline) {
      const values = Object.fromEntries(
        Object.entries(answer.values ?? {}).filter(
          (e): e is [string, string] => waiting.some((a) => a.name === e[0]) && typeof e[1] === 'string' && Boolean(e[1].trim()),
        ),
      );
      if (!Object.keys(values).length) throw new HttpError(400, t().handoffs.noValues);
      this.settings.handoffs.setSecrets(part.folder, values);
      saved = Object.keys(values);
    }
    for (const a of waiting) a.status = saved.includes(a.name) ? 'saved' : 'declined';
    this.saveCard(conv, msg);
    await this.secretsDecided(conv, part);
  }

  /**
   * A secrets card with no ask waiting any more: the team gets the user's answer, which names every secret
   * given and those not, never a value.
   */
  private async secretsDecided(conv: Conversation, part: Extract<MessagePart, { type: 'secrets' }>): Promise<void> {
    const key = secretsCardKey(conv.id, part.id);
    if (this.secretsAnswered.has(key)) return;
    this.secretsAnswered.add(key);
    const names = (status: SecretAsk['status']) => part.asks.filter((a) => a.status === status).map((a) => a.name);
    await this.answerCard(conv.id, t().handoffs.secretsAnswer(names('saved'), names('declined')));
  }

  /**
   * The code a proposed fixed command would run (`codeView()`), for the user to look at before its first Save
   * if they want to, and its digest, which Save sends back (the card reads it itself when the code was not
   * opened): Save pins that code, and no other. Refused while a run writes in its folder, and when the code
   * changed while it was read.
   */
  async commandCode(
    convId: string,
    messageId: string,
    partId: string,
    edits: Partial<CommandProposal> = {},
  ): Promise<{ diff: string; files: CodeViewFile[]; missing: string[]; elsewhere: string[]; digest: string }> {
    const { conv, part } = this.handoffCard(convId, messageId, partId, 'command');
    if (part.status !== 'proposed') throw new HttpError(409, t().handoffs.cardDecided);
    if (part.blocked) throw new HttpError(409, part.blocked === 'windows' ? t().handoffs.windows : t().handoffs.commandBlocked);
    const proposal = checkProposal({ ...part.proposal, ...edits });
    if (!proposal) throw new HttpError(400, t().handoffs.badCommand);
    if (this.writingIn(convId, part.folder)) throw new HttpError(409, t().handoffs.folderBusy);
    const named = commandFiles(proposal, part.folder);
    // Compared with the folder as it was before this conversation's agents first changed files there
    // (a turn's kept snapshot), so that what they wrote shows, committed or not.
    const root = (await repoRoot(part.folder).catch(() => null)) ?? undefined;
    const base = root ? this.firstBase(conv, root) : undefined;
    const manifest = await this.steadyManifest(part.folder, named, async (now) => {
      const values = Object.values(this.settings.handoffs.values(part.folder));
      return codeView(part.folder, now, values, { named, ...(proposal.cwd ? { cwd: proposal.cwd } : {}), ...(base ? { base } : {}) });
    });
    return { ...manifest.view, digest: manifestDigest(manifest.now) };
  }

  /**
   * Starts what waits for the chat (`startNext()`) once something that held it let go, if nothing else holds it: a
   * schedule's own command run, a request that reserved it (`exclusive()`), a folder's hold (`holdFolder()`), the hold of
   * a run a restart carries on (`holdForCarryOn()`). The one way each of them starts what waits: never after the user's
   * Stop, which holds it until the user goes on (`userHolds()`). Whether something started.
   */
  private startWhenFree(convId: string): boolean {
    const conv = this.store.get(convId);
    return Boolean(conv && !this.closing && !this.deleting.has(convId) && !this.isBusy(convId) && this.startNext(conv, undefined));
  }

  /**
   * A fixed command the user removed: a run of it under way stops. (What an automation held of its finding goes as the
   * automation is saved without it, `Store.saveSchedule()`.)
   */
  forgetCommand(commandId: string): void {
    // A run of it under way stops: the user removed what it runs.
    this.commandRuns.get(commandId)?.abort.abort();
  }

  /**
   * The snapshot of `root` taken before this conversation's first turn that changed files there (in the
   * working tree, not an agent's worktree), or undefined when none did.
   */
  private firstBase(conv: Conversation, root: string): string | undefined {
    for (const m of conv.messages) for (const c of m.changes ?? []) if (c.root === root && !c.isolated) return c.base;
    return undefined;
  }

  /**
   * A folder's pin manifest, and what `read` makes of it, only when the code did not change meanwhile (else
   * 409): what the user is shown is the code the digest is of.
   */
  private async steadyManifest<T>(
    folder: string,
    named: readonly string[],
    read: (now: Record<string, PinEntry>) => Promise<T>,
  ): Promise<{ now: Record<string, PinEntry>; view: T }> {
    let now: Record<string, PinEntry>;
    let view: T;
    let after: Record<string, PinEntry>;
    try {
      now = await pinManifest(folder, named);
      view = await read(now);
      after = await pinManifest(folder, named);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(409, (err as Error).message);
    }
    if (manifestDigest(after) !== manifestDigest(now)) throw new HttpError(409, t().handoffs.changingNow);
    return { now, view };
  }

  /**
   * The user saves a proposed fixed command (as it is, or with their edits), pinned to its folder's code as
   * it is now, which must be the code `commandCode()` read (`digest`): the code the user opened on its card,
   * or, when they saved without opening it, read by the card at once. Code changed since is refused.
   */
  async saveCommand(
    convId: string,
    messageId: string,
    partId: string,
    edits: Partial<CommandProposal> = {},
    digest?: string,
  ): Promise<FixedCommand> {
    const { conv, msg, part } = this.handoffCard(convId, messageId, partId, 'command');
    if (part.status !== 'proposed') throw new HttpError(409, t().handoffs.cardDecided);
    if (part.blocked) throw new HttpError(409, part.blocked === 'windows' ? t().handoffs.windows : t().handoffs.commandBlocked);
    const proposal = checkProposal({ ...part.proposal, ...edits });
    if (!proposal) throw new HttpError(400, t().handoffs.badCommand);
    const store = this.settings.handoffs;
    const id = store.commandId(part.folder, proposal.name);
    if (this.commandRuns.has(id)) throw new HttpError(409, t().handoffs.commandRunning);
    const refused = this.writeRefusal(part.folder);
    if (refused) throw new HttpError(409, refused);
    const old = store.pin(id);
    let pin: CommandPin;
    try {
      pin = await takePin(part.folder, id, commandFiles(proposal, part.folder));
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
    // Pinned only as `commandCode()` read it (its digest): code changed since is refused.
    if (manifestDigest(pin.manifest) !== digest) {
      await dropPin(id, pin, old);
      throw new HttpError(409, digest ? t().handoffs.codeChangedSaving : t().handoffs.codeNotSeen);
    }
    const command = store.saveCommand(part.folder, id, proposal, pin);
    await dropPin(id, old, pin);
    // The other cards proposing this name in the chat would replace it now.
    this.markNamesakes(conv, part.folder, proposal.name, part.id);
    part.proposal = proposal;
    part.status = 'saved';
    part.commandId = id;
    delete part.run;
    this.saveCard(conv, msg);
    return command;
  }

  /** The user does not save a proposed fixed command: the team is told. */
  async dismissCommand(convId: string, messageId: string, partId: string): Promise<void> {
    const { conv, msg, part } = this.handoffCard(convId, messageId, partId, 'command');
    if (part.status !== 'proposed') throw new HttpError(409, t().handoffs.cardDecided);
    this.cardAnswerable(convId, msg);
    part.status = 'dismissed';
    this.saveCard(conv, msg);
    await this.answerCard(convId, t().handoffs.commandDismissed(part.proposal.name));
  }

  /**
   * The user tells the team about a saved command's card: that it is saved, and, with `share`, how its
   * last run from the card went (its output, its secrets masked).
   */
  async answerCommand(convId: string, messageId: string, partId: string, share: boolean): Promise<void> {
    const { conv, msg, part } = this.handoffCard(convId, messageId, partId, 'command');
    if (part.status !== 'saved') throw new HttpError(409, t().handoffs.cardDecided);
    this.cardAnswerable(convId, msg);
    const run = share && part.run && part.run.status !== 'running' ? part.run : undefined;
    // Sent as the answer: the chat has it, so the agent's next turn does not tell it again (`commandRunNotes()`).
    // Marked before it is sent (the turn it starts reads it), and not, should it go nowhere.
    if (run) {
      part.sharedAt = run.at;
      this.saveCard(conv, msg);
    }
    const posted = await this.answerCard(convId, t().handoffs.commandAnswer(part.proposal.name, run));
    if (run && !posted && part.sharedAt === run.at) {
      delete part.sharedAt;
      this.saveCard(conv, msg);
    }
  }

  /** A saved command of this conversation's working directory. */
  private ownCommand(convId: string, commandId: string): { conv: Conversation; cmd: FixedCommand } {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    const cmd = this.settings.handoffs.command(commandId);
    if (!cmd || cmd.folder !== this.handoffFolder(conv)) throw new HttpError(404, t().handoffs.commandNotFound);
    return { conv, cmd };
  }

  /**
   * Try it, on a fixed command's card: one run, in the background (its card follows it). `extra`: words
   * added to its command line for this run only. A command whose runs publish, post or send something
   * (`publishes`) runs only once the user confirmed it (`confirm`), as a try really does it.
   */
  async tryCommand(convId: string, commandId: string, o: { extra?: string; stdin?: string; confirm?: boolean } = {}): Promise<void> {
    const { conv, cmd } = this.ownCommand(convId, commandId);
    if (this.commandRuns.has(cmd.id)) throw new HttpError(409, t().handoffs.commandRunning);
    if (cmd.publishes && !o.confirm) throw new HttpError(409, t().handoffs.confirmPublish(cmd.name));
    this.trackCommand(
      this.executeCommand(conv, cmd, 'try', { ...(o.extra?.trim() ? { extra: o.extra } : {}), ...(o.stdin ? { stdin: o.stdin } : {}) }),
    );
  }

  /**
   * Stop, on a fixed command's card while it runs: its run, whatever started it (Try it, the outbox, its
   * schedule), when its card is this conversation's. The run ends as stopped, and its folder is let go.
   */
  stopCommand(convId: string, commandId: string): void {
    // Its run first: the command may have been removed in Settings while it ran.
    const run = this.commandRuns.get(commandId);
    if (run && run.convId === convId) {
      // A Stop of the user's that leaves nothing of the team's going holds the chat for them until they go on, as the
      // chat's Stop does for a command alone (`stop()`); the team's run going on is not theirs to hold back. It calls off
      // nothing else of theirs (no `countStop()`): it is meant for its command.
      if (!this.isRunning(convId)) this.stopHold(convId, 'stop');
      return run.abort.abort();
    }
    this.ownCommand(convId, commandId);
    throw new HttpError(409, t().handoffs.commandNotRunning);
  }

  // Background jobs ---------------------------------------------------------------------------

  /**
   * Whether this conversation's turns may start background jobs: Settings → Tools → Tool library has them on,
   * on a system that runs them, in a chat that may edit files (a read-only one runs no code of its own).
   */
  private jobsOn(conv: Conversation, agent?: Pick<AgentConfig, 'permission'>): boolean {
    return (
      this.jobs.available() &&
      this.settings.jobsOn() &&
      effectiveMemberPermission(conv.settings.permission, agent?.permission) !== 'read-only'
    );
  }

  /** A conversation's job cards, the oldest first. */
  private jobParts(conv: Conversation): JobPart[] {
    return conv.messages.flatMap((m) => m.parts.filter((p): p is JobPart => p.type === 'job'));
  }

  /**
   * What a turn's job tools reach (`GatewayContext.jobs`): its own conversation's jobs. A job it starts
   * runs where the turn works (its worktrees in parallel mode), and its card goes in the turn's reply.
   */
  private turnJobs(
    conv: Conversation,
    agent: AgentConfig,
    msg: ChatMessage,
    place: { cwd: string; addDirs: string[] },
    run: { unattended: boolean; automation?: string },
    beforeCard: () => void,
    turn: AbortSignal,
    permission: Permission = effectiveMemberPermission(conv.settings.permission, agent.permission),
  ): GatewayJobs {
    const own = (id: string): JobPart => {
      const part = this.jobParts(conv).find((p) => p.id === id);
      if (!part) throw new Error(`There is no background job ${id} in this chat: job_status lists them.`);
      return part;
    };
    return {
      start: async (req) => {
        const stopping = () => new JobRefused('Harness Relay is stopping: no background job can start now.');
        if (this.closing) throw stopping();
        // What it may not reach, the project's secret files found first (without holding the event loop).
        const where = await this.jobPlace(conv, place.cwd, place.addDirs, permission);
        if (this.closing) throw stopping();
        // The turn stopped or ended meanwhile: its reply is done, and nobody may be woken for a job of it.
        if (turn.aborted) throw new JobRefused('This turn has ended: no background job can start from it now.');
        const job = this.jobs.start(
          {
            convId: conv.id,
            agentId: agent.id,
            agentName: agent.name,
            messageId: msg.id,
            unattended: run.unattended,
            ...(run.automation ? { automation: run.automation } : {}),
          },
          req,
          where,
        );
        beforeCard();
        msg.parts.push(job.part);
        this.saveCard(conv, msg);
        return job.part;
      },
      list: () => this.jobParts(conv),
      output: (id, o) => this.jobs.output(own(id), o, conv.id),
      stop: (id) => {
        const part = own(id);
        // Only this chat's: a branch's copy of a card names a job that goes on in the chat it was started in.
        if (this.jobs.get(part.id)?.convId !== conv.id || !this.jobs.stop(part.id, t().jobs.stoppedByAgent(agent.name)))
          return `The background job "${part.name}" (${part.id}) is not running in this chat: it ${part.status}.`;
        return `Stopping the background job "${part.name}" (${part.id}). Its card says once it stopped; you are not woken for it.`;
      },
    };
  }

  /**
   * Where a job runs and what it may not reach: as the team checks' commands, in the turn's own folders. In WSL2
   * the protected paths hold the Windows folders the desktop app names (`windowsProtectedDirs()`); in a project's
   * chat, also what its member's own turn may not read (`projectDenials()`): the other chats' worktrees and the
   * project's secret files.
   */
  private async jobPlace(
    conv: Conversation,
    cwd: string,
    addDirs: string[],
    permission: Permission = conv.settings.permission,
  ): Promise<JobPlace> {
    const unsandboxed = permission === 'full';
    const worktreesDir = join(DATA_DIR, 'worktrees');
    if (!unsandboxed) mkdirSync(worktreesDir, { recursive: true, mode: 0o700 });
    return {
      cwd,
      extraCwds: addDirs,
      unsandboxed,
      // A job runs in Harness Relay's own sandbox, which takes every path as a name.
      protectedPaths: unsandboxed
        ? []
        : [...protectedReads({ platform: this.jobs.platform }), ...(await this.projectDenials(conv, true)).paths],
      privateRoots: unsandboxed
        ? []
        : [...privateRoots(this.settings.openAgentHome('opencode'), undefined, this.settings.openAgentRoots()), worktreesDir],
    };
  }

  /** Stop, on a job's card: the job ends as stopped, and nobody is woken for it. */
  stopJob(convId: string, jobId: string): void {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    const part = this.jobParts(conv).find((p) => p.id === jobId);
    if (!part) throw new HttpError(404, t().jobs.notFound);
    const job = this.jobs.get(jobId);
    if (!job || job.convId !== convId || !this.jobs.stop(jobId, t().jobs.stoppedByUser)) throw new HttpError(409, t().jobs.notRunning);
  }

  /** A job's card changed: copied into its reply (found again, in case the reply was read anew), and shown. */
  private jobCard(job: Job): void {
    // A conversation being deleted is written no more: its rows are going.
    if (this.deleting.has(job.convId)) return;
    const conv = this.store.get(job.convId);
    const msg = conv?.messages.find((m) => m.id === job.messageId);
    const part = msg?.parts.find((p): p is JobPart => p.type === 'job' && p.id === job.part.id);
    if (!conv || !msg || !part) return;
    if (part !== job.part) Object.assign(part, job.part);
    this.saveCard(conv, msg);
  }

  /**
   * A job ended (its card final): the member that started it is woken with a message of Harness
   * Relay's (`@` it, the job's end as the message's event), unless it asked not to be, the conversation is
   * going, or jobs woke the team `jobWakesInARow` times in a row without the user (`RELAY_JOB_WAKES_IN_A_ROW`): then
   * Relay hands the chat back to the user (`handBack()`, `job-wakes`), once the team's run ends if it is at work.
   * A team at work, waiting for the user, handed back to them, held by failed team checks or by something else,
   * gets the message in its queue, as a message the user sends meanwhile would wait.
   */
  private jobEnded(job: Job): void {
    const woke = (w: JobWake) => {
      job.part.woke = w;
      this.jobCard(job);
    };
    if (this.closing || this.deleting.has(job.convId)) return woke('none');
    const conv = this.store.get(job.convId);
    if (!conv) return;
    // Stopped by the user or by a member, or silent (`wake: false`): whoever stopped it knows, but a project task
    // whose run settled while this job ran may now be settled and ready for review or to release downstream openings.
    if (!job.part.wake || (job.part.status === 'stopped' && job.stopReason)) {
      woke('off');
      const replying = this.runs.has(conv.id) || this.claims.has(conv.id);
      const jobUnattended =
        job.automation || job.unattended
          ? { unattended: job.automation ?? conv.id, ...(job.unattended ? { refuseApprovals: true } : {}) }
          : undefined;
      if (jobEndChecksTask(replying, this.jobs.running(conv.id).length, false)) {
        // RFC-002 F3(a): silent job end checks pending cross-thread wakes (still respects Stop gate in wakeThread).
        if (!this.requestTaskWake(conv.id, { kind: 'busy-end' })) this.taskRunEnded(conv, jobUnattended);
      }
      return;
    }
    const limit = this.jobs.limits.jobWakesInARow;
    const replying = this.runs.has(conv.id) || this.claims.has(conv.id);
    const budgetHit = this.checkBudgetHit(conv, { scheduleSourceId: job.automation, autonomous: true });
    if (budgetHit) {
      woke('limit');
      if (!replying) this.handleBudgetExceeded(conv, budgetHit);
      return;
    }
    if (jobWakesInARow(conv.messages, conv.queue) >= limit) {
      woke('limit');
      // While the team works, once its run ends (`takeHandBack()`): a later turn of the run would end the hand-back
      // unseen. Marked on the job's card, so that a run carried on after a restart ends it too.
      if (replying && this.markHandBackPending(conv, job)) return;
      if (!handedBack(conv.messages)) this.handBack(conv, 'job-wakes', t().jobs.wakeLimit(job.part.name, limit));
      return;
    }
    const agent = conv.agents.find((a) => a.id === job.agentId);
    const text = t().jobs.wakeMessage(agent?.name, job.part.name, job.part.status);
    const event = jobEventText(job.part, job.agentName, this.jobs.endTail(job));
    const wake: NonNullable<ChatMessage['job']> = {
      id: job.part.id,
      ...(job.unattended ? { unattended: true as const } : {}),
      ...(job.automation ? { automation: job.automation } : {}),
    };
    // Held for the user (a question, failed checks, a design that failed, a hand-back at one of Relay's limits): the
    // job's end waits for them in the queue, as every start Harness Relay makes by itself does (`heldForUser()`).
    const userHeld = this.heldForUser(conv);
    // Recorded before it is acted on, once for each job (`durable_signals`): never woken for twice. A wake is not tried
    // again (its message is in the chat): its run's end settles it.
    const { signal, duplicate } = this.store.durable.recordSignal({
      conversationId: conv.id,
      kind: 'job_ended',
      idempotencyKey: `job:${job.part.id}`,
      payload: { jobId: job.part.id, status: job.part.status },
      maxAttempts: 1,
    });
    if (duplicate) return;
    if (replying || userHeld || !this.mayStart(conv)) {
      if ((conv.queue?.length ?? 0) >= MAX_QUEUE) {
        this.store.durable.failSignal(signal.id, { reason: 'queue full', retryFirstMs: this.eventRetryFirstMs() });
        return woke('none');
      }
      this.enqueue(conv, text, undefined, { job: { event, wake } });
      // In the queue, kept with the conversation: the run that takes it answers it.
      this.store.durable.completeSignal(signal.id);
      // Held by something that lets go by itself (a settings change, an apply, a fixed command): looked at again.
      if (!replying && !userHeld) this.retryJobWake(conv.id);
      return woke('queued');
    }
    woke('woke');
    this.start(conv, text, {
      // A job's end: Harness Relay's own start.
      act: undefined,
      keepTeam: true,
      queue: true,
      event,
      eventSource: 'job',
      jobWake: wake,
      refuseApprovals: job.unattended,
      signalId: signal.id,
    }).catch((err) => {
      woke('none');
      this.store.durable.failSignal(signal.id, { reason: 'not started', retryFirstMs: this.eventRetryFirstMs() });
      if (!(err instanceof HttpError && err.status === 404)) this.systemNote(conv, t().runFailed((err as Error).message));
      this.emitStatus(conv.id);
    });
  }

  /**
   * A job's wake waits in the queue of a conversation held for a moment: it goes once the hold ends, looked at every
   * `queueRetryMs` for a while (a `queue_retry` timer, so a restart meanwhile does not forget it).
   */
  private retryJobWake(convId: string, tries = 0): void {
    this.store.durable.scheduleTimer({
      kind: 'queue_retry',
      conversationId: convId,
      dedupeKey: `queue-retry:${convId}`,
      wakeAt: this.clock() + DURABLE_LIMITS.queueRetryMs,
      payload: { tries, lang: currentLang() },
    });
  }

  /**
   * The `queue_retry` timer fired: the job's wake held in the queue goes now (`retryJobWake()`), or is looked at again
   * later, or given up. Whether a run starts, taking over `claims`.
   */
  private jobWakeDue(conv: Conversation, tries: number, claims?: readonly TimerClaimToken[]): boolean {
    if (!conv.queue?.some((m) => m.eventSource === 'job')) return false;
    if (this.mayStart(conv)) return this.startNext(conv, undefined, claims);
    if (tries < DURABLE_LIMITS.queueRetries) this.retryJobWake(conv.id, tries + 1);
    return false;
  }

  private clearJobWake(convId: string): void {
    this.store.durable.cancelTimers(convId, ['queue_retry']);
  }

  /**
   * The user looked at what changed in a fixed command's code (`commandDiff()`) and approves it: its code
   * is pinned again, only as they saw it (`digest`: the digest of the code whose diff they read). Nothing
   * runs: Try it, Send or its schedule does that. The cards of this conversation that waited on it say so.
   */
  async approveCommand(convId: string, commandId: string, digest: string): Promise<void> {
    const { conv, cmd } = this.ownCommand(convId, commandId);
    if (this.commandRuns.has(cmd.id)) throw new HttpError(409, t().handoffs.commandRunning);
    if (this.writingIn(convId, cmd.folder)) throw new HttpError(409, t().handoffs.folderBusy);
    const old = this.settings.handoffs.pin(cmd.id);
    let pin: CommandPin;
    try {
      pin = await takePin(cmd.folder, cmd.id, commandFiles(cmd, cmd.folder));
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
    if (manifestDigest(pin.manifest) !== digest) {
      await dropPin(cmd.id, pin, old);
      throw new HttpError(409, t().handoffs.changedAgain);
    }
    this.settings.handoffs.repin(cmd.id, pin);
    await dropPin(cmd.id, old, pin);
    this.settings.handoffs.clearChangedRun(cmd.id);
    this.markCommandChanged(conv.id, cmd.id, undefined);
  }

  /** What changed in a fixed command's pinned code now (every file, when it has no pin); [] when nothing did. */
  private async commandChanges(cmd: FixedCommand): Promise<string[]> {
    const pin = this.settings.handoffs.pin(cmd.id);
    if (!pin) return ['.'];
    return pinChanges(cmd.folder, pin, commandFiles(cmd, cmd.folder));
  }

  /**
   * Checks a fixed command's pin for the runs of it waiting in a conversation's outbox, and has their
   * cards say whether its code changed (never throws: a check that cannot be made leaves them as they are).
   */
  private async checkCommandPin(convId: string, commandId: string): Promise<void> {
    try {
      const conv = this.store.get(convId);
      const cmd = this.settings.handoffs.command(commandId);
      if (!conv || !cmd || cmd.folder !== this.handoffFolder(conv) || this.writingIn(convId, cmd.folder)) return;
      const changed = await this.commandChanges(cmd);
      this.markCommandChanged(convId, commandId, changed.length ? changed : undefined, 'holds');
    } catch (err) {
      console.warn('[orchestrator] could not check a fixed command for the outbox:', (err as Error).message);
    }
  }

  /**
   * The cards of a conversation that wait on a fixed command's code: its runs waiting in the outbox (which
   * Send runs once it is approved) list what changed (`changed`), or nothing once it was approved; its
   * notes that a run did not happen (`command-changed`) and its cards whose last run did not, for the
   * same reason, say it is approved.
   */
  private markCommandChanged(
    convId: string,
    commandId: string,
    changed: string[] | undefined,
    how: 'approved' | 'holds' = 'approved',
  ): void {
    const conv = this.store.get(convId);
    if (!conv) return;
    // Its pin found to hold without an approval (the code put back): only its runs in the outbox stop waiting.
    const approved = !changed && how === 'approved';
    for (const msg of conv.messages) {
      let touched = false;
      for (const p of msg.parts) {
        if (p.type === 'outbox' && p.status === 'pending' && p.command?.id === commandId) {
          const before = JSON.stringify(p.command.changed ?? null);
          if (changed?.length) p.command.changed = changed.slice(0, 50);
          else delete p.command.changed;
          if (JSON.stringify(p.command.changed ?? null) !== before) touched = true;
        } else if (approved && p.type === 'command-changed' && p.commandId === commandId && !p.approved) {
          p.approved = true;
          touched = true;
        } else if (approved && p.type === 'command' && p.commandId === commandId && p.run?.status === 'changed') {
          delete p.run;
          touched = true;
        }
      }
      if (touched) this.saveCard(conv, msg);
    }
  }

  /** A fixed command's run, waited for at shutdown before the database closes. */
  private trackCommand<T>(work: Promise<T>): Promise<T> {
    this.commandWork.add(work);
    void work.finally(() => this.commandWork.delete(work));
    return work;
  }

  /** What changed in a fixed command's code since it was pinned: the files, and git's diff of them (its secrets masked). */
  async commandDiff(
    convId: string,
    commandId: string,
  ): Promise<{ changed: string[]; diff: string; files: CodeViewFile[]; missing: string[]; digest: string }> {
    const { cmd } = this.ownCommand(convId, commandId);
    const pin = this.settings.handoffs.pin(cmd.id);
    if (!pin) return { changed: [], diff: '', files: [], missing: [], digest: '' };
    if (this.writingIn(convId, cmd.folder)) throw new HttpError(409, t().handoffs.folderBusy);
    // Masked whole before it is cut, so that no value's start shows at the cut.
    const values = Object.values(this.settings.handoffs.values(cmd.folder));
    const { now, view } = await this.steadyManifest(cmd.folder, commandFiles(cmd, cmd.folder), async (now) => {
      const changed = manifestChanges(pin.manifest, now);
      const shown = await pinDiff(cmd.folder, pin, changed, values).catch(() => ({ diff: '', files: [], missing: changed }));
      return { changed, ...shown };
    });
    // What Approve sends back: this code, the one this diff shows, and no later one.
    return { ...view, digest: manifestDigest(now) };
  }

  /** Marks the proposed cards of a chat that name a command saved now: saving one of them would replace it. */
  private markNamesakes(conv: Conversation, folder: string, name: string, except: string): void {
    for (const m of conv.messages) {
      let changed = false;
      for (const p of m.parts) {
        if (p.type !== 'command' || p.id === except || p.status !== 'proposed' || p.folder !== folder) continue;
        if (p.proposal.name !== name || p.replaces) continue;
        p.replaces = true;
        changed = true;
      }
      if (changed) this.saveCard(conv, m);
    }
  }

  /**
   * One run of a fixed command (Try it, an outbox item, a schedule), which never throws: refused while
   * another run of it is under way, and not run when its pinned code changed (`changed`). Its secrets
   * renewed in the run are kept; its card in `conv` follows it.
   */
  private async executeCommand(
    conv: Conversation | undefined,
    cmd: FixedCommand,
    source: FixedCommandRun['source'],
    o: { extra?: string; stdin?: string },
  ): Promise<FixedCommandRun> {
    const store = this.settings.handoffs;
    const record = (run: FixedCommandRun) => {
      store.setLastRun(cmd.id, run);
      if (conv) this.updateCommandCards(conv.id, cmd.id, run);
    };
    if (this.commandRuns.has(cmd.id)) return { at: Date.now(), source, status: 'error', reason: t().handoffs.commandRunning };
    // Harness Relay stopping: no fixed command starts, whatever asks (one started now would be killed halfway).
    if (this.closing) return { at: Date.now(), source, status: 'error', reason: t().shuttingDown };
    const abort = new AbortController();
    this.commandRuns.set(cmd.id, { abort, ...(conv ? { convId: conv.id } : {}) });
    let release: (() => void) | undefined;
    try {
      // Not while a run may be writing in its folder: what it would run could change under it. And its
      // folder held while it runs, from the pin's check on, as a team check's commands hold theirs.
      if (conv && this.writingIn(conv.id, cmd.folder)) {
        const run: FixedCommandRun = { at: Date.now(), source, status: 'error', reason: t().handoffs.folderBusy };
        record(run);
        return run;
      }
      const refused = this.writeRefusal(cmd.folder);
      if (refused) {
        const run: FixedCommandRun = { at: Date.now(), source, status: 'error', reason: refused };
        record(run);
        return run;
      }
      if (conv) {
        try {
          release = this.holdFolder(conv, cmd.folder, { startQueue: source !== 'schedule' });
        } catch {
          const run: FixedCommandRun = { at: Date.now(), source, status: 'error', reason: t().handoffs.folderBusy };
          record(run);
          return run;
        }
      }
      const pin = store.pin(cmd.id);
      const changed = pin ? await pinChanges(cmd.folder, pin, commandFiles(cmd, cmd.folder)) : [];
      if (!pin || changed.length) {
        const run: FixedCommandRun = { at: Date.now(), source, status: 'changed', changed: changed.slice(0, 50) };
        record(run);
        if (conv) this.markCommandChanged(conv.id, cmd.id, changed.length ? changed : ['.']);
        return run;
      }
      const running: FixedCommandRun = { at: Date.now(), source, status: 'running' };
      record(running);
      // Its cards follow it as it runs (when it stops, what it printed so far, the hosts refused it); the
      // command's own last run (Settings) only once it ended.
      const onProgress = (p: FixedRunProgress) => {
        if (!conv) return;
        this.updateCommandCards(conv.id, cmd.id, {
          ...running,
          endsAt: p.endsAt,
          ...(p.output ? { output: p.output } : {}),
          ...(p.refusedHosts.length ? { refusedHosts: p.refusedHosts } : {}),
        });
      };
      const { run, written } = await runFixedCommand(
        cmd,
        source,
        {
          values: store.values(cmd.folder),
          ...(o.extra !== undefined ? { extra: o.extra } : {}),
          ...(o.stdin !== undefined ? { stdin: o.stdin } : {}),
          protectedPaths: protectedReads(),
          privateRoots: privateRoots(this.settings.openAgentHome('opencode'), undefined, this.settings.openAgentRoots()),
          signal: abort.signal,
          onProgress,
        },
        this.fixedCommandDeps,
      );
      if (Object.keys(written).length) {
        try {
          store.setSecrets(cmd.folder, written);
        } catch (err) {
          run.reason = t().handoffs.notKept((err as Error).message);
        }
      }
      record(run);
      return run;
    } catch (err) {
      let values: string[] = [];
      try {
        values = Object.values(store.values(cmd.folder));
      } catch {
        /* the credential store failed too: the message, which names no value of ours, as it is */
      }
      const reason = maskValues((err as Error).message, values);
      const run: FixedCommandRun = { at: Date.now(), source, status: 'error', reason };
      record(run);
      return run;
    } finally {
      this.commandRuns.delete(cmd.id);
      release?.();
    }
  }

  /**
   * Holds `folder` (a real path) while the Files panel deletes in it (`deletePath()`), as a command's run
   * holds its folder: no run of this conversation starts, and another's works in a worktree of its own.
   */
  holdForFiles(convId: string, folder: string): () => void {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    return this.holdFolder(conv, folder, { files: true });
  }

  /** What holds a conversation's folder, for what it refuses meanwhile: only the Files panel's deletes, or a command. */
  private heldMessage(convId: string): string {
    return this.filesHolds.get(convId) === this.folderHolds.get(convId) ? t().filesEdit.deleteHolds : t().handoffs.folderHeld;
  }

  /**
   * Holds `folder` for a command of `conv`'s running (`folderHolds`): another conversation's run cannot
   * take it, and this one is busy. Returns the release, which then starts what waits in the queue, but
   * for a schedule's own run (`startQueue: false`), whose message goes next. Throws 409 when another
   * conversation holds the folder.
   */
  private holdFolder(conv: Conversation, folder: string, o: { startQueue?: boolean; files?: boolean } = {}): () => void {
    const count = (map: Map<string, number>, by: number) => {
      const n = (map.get(conv.id) ?? 0) + by;
      if (n > 0) map.set(conv.id, n);
      else map.delete(conv.id);
      return n;
    };
    const held = this.heldFolders.get(conv.id) ?? new Map<string, { holds: number; had: boolean }>();
    const entry = held.get(folder);
    if (entry) entry.holds++;
    else {
      // A lock this conversation had on it already (an action allowed in a read-only run) is left to it.
      const had = this.dirLocks.get(folder) === conv.id;
      this.lockDirs([folder], conv);
      held.set(folder, { holds: 1, had });
      this.heldFolders.set(conv.id, held);
    }
    count(this.folderHolds, 1);
    if (o.files) count(this.filesHolds, 1);
    this.emitStatus(conv.id);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      // This folder is let go once its own holds end.
      const mine = this.heldFolders.get(conv.id);
      const it = mine?.get(folder);
      if (mine && it && --it.holds <= 0) {
        mine.delete(folder);
        if (!mine.size) this.heldFolders.delete(conv.id);
        if (!it.had) this.unlockDirs([folder], conv.id);
      }
      if (o.files) count(this.filesHolds, -1);
      const left = count(this.folderHolds, -1);
      this.emitStatus(conv.id);
      if (left <= 0 && o.startQueue !== false) this.startWhenFree(conv.id);
    };
  }

  /**
   * Why a command may not write in `folder`, which a fixed command's runs, or an interactive command run in
   * the working directory, do whatever the conversation's permission: one that holds Harness Relay or what
   * decides how the agents run, where edit mode is refused too (`relayFolderRefusal()`).
   */
  private writeRefusal(folder: string): string | undefined {
    return relayFolderRefusal({ permission: 'edit', cwd: folder }, agentFolderOptions(this.settings));
  }

  /** The command cards of a conversation for this fixed command show its run. */
  private updateCommandCards(convId: string, commandId: string, run: FixedCommandRun): void {
    const conv = this.store.get(convId);
    if (!conv) return;
    for (const msg of conv.messages) {
      let changed = false;
      for (const p of msg.parts) {
        if (p.type === 'command' && p.commandId === commandId) {
          p.run = run;
          changed = true;
        }
      }
      if (changed) this.saveCard(conv, msg);
    }
  }

  /**
   * Start, on an interactive command's card (docs/architecture.md, "Interactive commands"): the user
   * runs the command themselves, with their rights, outside the agents' sandboxes; its card follows it.
   * Never for a card an automation's run proposed, nor on native Windows. In an empty folder of its own,
   * or in the working directory (`workdir`), whose configuration files the card listed (`seen`): refused
   * when others appeared since, the card then listing them. Again once a run of it ended.
   */
  async startInteractive(
    convId: string,
    messageId: string,
    partId: string,
    o: { workdir?: boolean; seen?: readonly string[] } = {},
  ): Promise<InteractiveSession> {
    const { conv, msg, part } = this.handoffCard(convId, messageId, partId, 'interactive');
    if (part.status === 'dismissed') throw new HttpError(409, t().handoffs.cardDecided);
    // What the card shows is what runs: a line kept before its characters were checked is checked again.
    if (interactiveLine(part.run) !== part.run) throw new HttpError(409, t().handoffs.interactiveHidden);
    const key = interactiveKey(convId, part.id);
    if (this.interactive.has(key)) throw new HttpError(409, t().handoffs.interactiveRunning);
    if (part.blocked === 'automation') throw new HttpError(409, t().handoffs.interactiveAutomation);
    if (part.blocked === 'windows' || this.interactiveDeps.platform === 'win32') throw new HttpError(409, t().handoffs.interactiveWindows);
    if (this.interactive.size >= INTERACTIVE_LIMITS.running)
      throw new HttpError(429, t().handoffs.interactiveTooMany(INTERACTIVE_LIMITS.running));
    let workdir: string | undefined;
    if (o.workdir) {
      if (!existsSync(part.folder)) throw new HttpError(409, t().checksCommandNoFolder(part.folder));
      // Another file, or one of those listed changed since the card listed them (an agent writing a script
      // or a package's program there): listed again, and Start refused until the user has seen it.
      const now = workdirConfigFiles(part.folder);
      const digest = workdirDigest(part.folder, now);
      // More there than it can tell apart (a limit stopped it): never started there.
      if (digest.startsWith('partial:')) throw new HttpError(409, t().handoffs.interactiveTooMuch);
      if (now.some((f) => !(o.seen ?? []).includes(f)) || (part.configDigest !== undefined && digest !== part.configDigest)) {
        part.configFiles = now;
        part.configDigest = digest;
        this.saveCard(conv, msg);
        throw new HttpError(409, t().handoffs.interactiveConfigChanged);
      }
      // Held while it runs there, as a fixed command holds its folder: no run writes where the user's command works.
      if (this.writingIn(convId, part.folder)) throw new HttpError(409, t().handoffs.folderBusy);
      const refused = this.writeRefusal(part.folder);
      if (refused) throw new HttpError(409, refused);
      workdir = part.folder;
    }
    const masks = Object.values(this.settings.handoffs.values(part.folder));
    const release = workdir ? this.holdFolder(conv, workdir) : undefined;
    try {
      const run: InteractiveRun = new InteractiveRun(
        {
          run: part.run,
          ...(workdir ? { workdir } : {}),
          masks,
          onChange: (urgent) => this.interactiveChanged(key, urgent),
          onEnd: () => {
            // Values saved for the folder meanwhile are masked in what is kept, too.
            try {
              run.addMasks(Object.values(this.settings.handoffs.values(part.folder)));
            } catch {
              /* the credential store cannot be read now: the values it had at the start stay masked */
            }
            this.interactiveChanged(key, true);
            this.interactive.delete(key);
            release?.();
          },
        },
        { windows: t().handoffs.interactiveWindows, notStarted: (why) => t().handoffs.interactiveNotStarted(why) },
        this.interactiveDeps,
      );
      this.interactive.set(key, { convId, messageId, partId: part.id, run });
      part.status = 'started';
      part.session = run.view();
      this.saveCard(conv, msg);
      run.start();
      return run.view();
    } catch (err) {
      // Its run never started (onEnd will not come): the folder is let go.
      if (!this.interactive.has(key)) release?.();
      throw err;
    }
  }

  /** An interactive command's card changed: its output (sent a moment later, with what follows), or its state at once. */
  private interactiveChanged(key: string, urgent: boolean): void {
    const entry = this.interactive.get(key);
    if (!entry) return;
    const pending = this.interactiveUpdates.get(key);
    if (pending && !urgent) return;
    clearTimeout(pending);
    this.interactiveUpdates.delete(key);
    const update = () => {
      this.interactiveUpdates.delete(key);
      const conv = this.store.get(entry.convId);
      const msg = conv?.messages.find((m) => m.id === entry.messageId);
      const part = msg?.parts.find(
        (p): p is Extract<MessagePart, { type: 'interactive' }> => p.type === 'interactive' && p.id === entry.partId,
      );
      if (!conv || !msg || !part) return;
      part.session = { ...entry.run.view(), ...(part.session?.sent ? { sent: true } : {}) };
      try {
        this.store.saveMessage(conv.id, msg, !entry.run.running);
      } catch (err) {
        // The database closing as the server stops: the next start says it stopped (`Store`).
        console.warn('[orchestrator] could not save an interactive command card:', (err as Error).message);
      }
      this.hub.emit(conv.id, { type: 'message', message: msg });
    };
    if (urgent) update();
    else this.interactiveUpdates.set(key, setTimeout(update, 200));
  }

  /** The running session of an interactive command's card in this conversation, or 409 when it does not run. */
  private interactiveRun(convId: string, messageId: string, partId: string): InteractiveRun {
    this.handoffCard(convId, messageId, partId, 'interactive');
    const entry = this.interactive.get(interactiveKey(convId, partId));
    if (!entry || !entry.run.running) throw new HttpError(409, t().handoffs.interactiveNotRunning);
    return entry.run;
  }

  /** A line the user typed into a running interactive command: sent as it is; masked wherever it shows when `hidden`. */
  interactiveInput(convId: string, messageId: string, partId: string, text: string, hidden: boolean): void {
    if (Buffer.byteLength(text) > INTERACTIVE_LIMITS.input || /[\u0000\r\n]/.test(text)) throw new HttpError(400, t().invalidField('text'));
    if (!this.interactiveRun(convId, messageId, partId).write(text, hidden)) throw new HttpError(409, t().handoffs.interactiveNotRunning);
  }

  /** The user's answer to a running interactive command's password helper (`line`), or their refusal (none). */
  interactiveAnswer(convId: string, messageId: string, partId: string, askId: string, line: string | undefined): void {
    if (line !== undefined && (Buffer.byteLength(line) > INTERACTIVE_LIMITS.input || /[\u0000\r\n]/.test(line))) {
      throw new HttpError(400, t().invalidField('text'));
    }
    if (!this.interactiveRun(convId, messageId, partId).answer(askId, line)) throw new HttpError(409, t().handoffs.interactiveNoQuestion);
  }

  /** Cancel, on a running interactive command's card. */
  cancelInteractive(convId: string, messageId: string, partId: string): void {
    this.interactiveRun(convId, messageId, partId).stop('cancelled');
  }

  /** Stops the interactive commands running from a conversation's cards (it is being deleted), or all of them (the server stops). */
  stopInteractive(convId?: string): void {
    for (const entry of [...this.interactive.values()]) if (!convId || entry.convId === convId) entry.run.stop('stopped');
  }

  /**
   * Send to the team, on an interactive command's card once its run ended: how it ended and its output,
   * masked (the folder's values again, for those saved since), posted as the user's answer. Once a run.
   */
  async sendInteractive(convId: string, messageId: string, partId: string): Promise<void> {
    const { conv, msg, part } = this.handoffCard(convId, messageId, partId, 'interactive');
    const session = part.session;
    if (!session || this.interactive.has(interactiveKey(convId, part.id)) || session.state === 'running')
      throw new HttpError(409, t().handoffs.interactiveNotEnded);
    if (session.sent) throw new HttpError(409, t().handoffs.cardDecided);
    this.cardAnswerable(convId, msg);
    const values = Object.values(this.settings.handoffs.values(part.folder));
    const output = maskValues(session.output, values);
    part.session = { ...session, output, sent: true };
    this.saveCard(conv, msg);
    await this.answerCard(convId, t().handoffs.interactiveAnswer(maskValues(part.run, values), { ...session, output }));
  }

  /** Don't run, on a proposed interactive command's card: the team is told. */
  async dismissInteractive(convId: string, messageId: string, partId: string): Promise<void> {
    const { conv, msg, part } = this.handoffCard(convId, messageId, partId, 'interactive');
    if (part.status !== 'proposed') throw new HttpError(409, t().handoffs.cardDecided);
    this.cardAnswerable(convId, msg);
    part.status = 'dismissed';
    this.saveCard(conv, msg);
    await this.answerCard(convId, t().handoffs.interactiveDismissed(part.run));
  }

  /** What Send does for an outbox item of a fixed command's run: that run, once, with the item's input on its standard input. */
  private fixedCommandSender(convId: string, onRun?: (run: FixedCommandRun) => void): { send: NonNullable<GatewayTool['send']> } {
    return {
      send: async (args) => {
        const conv = this.store.get(convId);
        const cmd = typeof args.commandId === 'string' ? this.settings.handoffs.command(args.commandId) : undefined;
        if (!conv || !cmd || cmd.folder !== this.handoffFolder(conv)) throw new Error(t().handoffs.commandNotFound);
        const same =
          args.run === cmd.run &&
          isDeepStrictEqual(args.hosts, cmd.hosts) &&
          isDeepStrictEqual(args.secrets, cmd.secrets) &&
          args.cwd === (cmd.cwd ?? '');
        if (!same) throw new Error(t().handoffs.commandChangedSince(cmd.name));
        const run = await this.trackCommand(
          this.executeCommand(conv, cmd, 'outbox', { stdin: typeof args.input === 'string' ? args.input : '' }),
        );
        onRun?.(run);
        const text = t().handoffs.runLine(run);
        if (run.status === 'passed' || run.status === 'news') return text;
        throw new Error(text);
      },
    };
  }

  /**
   * Takes a finished reply's long-term memory blocks out of its text (see `src/shared/memory.ts`) and
   * records them, while long-term memory is on: the reply keeps what they did as a `memory` part.
   */
  private takeMemory(conv: Conversation, msg: ChatMessage, agent: AgentConfig): void {
    if (!this.memory.config.enabled) return;
    const ops: MemoryOp[] = [];
    for (let i = msg.parts.length - 1; i >= 0; i--) {
      const part = msg.parts[i]!;
      if (part.type !== 'text') continue;
      const split = splitMemory(part.text);
      if (!split.ops.length) continue;
      ops.unshift(...split.ops);
      if (split.text) part.text = split.text;
      else msg.parts.splice(i, 1);
    }
    if (!ops.length) return;
    const notes = this.memory.apply(conv, msg, agent, ops.slice(0, MEMORY_LIMITS.perReply));
    if (notes.length) msg.parts.push({ type: 'memory', notes });
  }

  /**
   * Takes the reply's task blocks (messages to other threads, cards, its thread's purpose, a share) out of its text, in a
   * thread of a task group, from its parts at `from` on (those a run of its added), and does what they say
   * (`applyTaskOps()`): the reply keeps what each did as a `task` part, done or not and why. A reply that did not finish
   * (`finished` false: failed or stopped) applies none, each said not applied; nor does a stray, which stays in the text.
   * Returns the shares to do and the blocks not sent or applied (`undone`), which its writer is asked for again or told.
   * Outside a task group, the blocks stay in the text: its agents were never told of them.
   */
  private async takeTask(
    conv: Conversation,
    msg: ChatMessage,
    agent: AgentConfig,
    finished: boolean,
    from = 0,
    provenance?: { permission?: Permission; unattended?: string; refuseApprovals?: boolean },
  ): Promise<{ shares: string[]; undone: TaskUndone[] }> {
    const none = { shares: [], undone: [] };
    const taskGroup = this.store.taskGroupOf(conv.id);
    if (!taskGroup) return none;
    // P1 B1: extract `<ledger category="...">` blocks from finished agent replies; ALWAYS enters `pending` (A6).
    if (finished) {
      const ledgerNow = Date.now();
      let remainingLedgerRoom = Math.max(0, LEDGER_LIMITS.maxEntriesPerProject - this.store.projectLedger(taskGroup.id).length);
      let insertedLedger = 0;
      for (let i = from; i < msg.parts.length; i++) {
        const part = msg.parts[i]!;
        if (part.type !== 'text') continue;
        const lSplit = splitLedgerBlocks(part.text);
        if (!lSplit.ops.length) continue;
        for (const lop of lSplit.ops) {
          if (remainingLedgerRoom <= 0) break;
          this.store.saveProjectLedgerEntry({
            id: `pl_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
            groupId: taskGroup.id,
            category: lop.category,
            text: lop.text,
            state: projectLedgerNeedsReview('agent') ? 'pending' : 'active',
            author: { kind: 'agent', name: agent.name, provider: agent.provider },
            conversationId: conv.id,
            messageId: msg.id,
            createdAt: ledgerNow,
            updatedAt: ledgerNow,
          });
          remainingLedgerRoom--;
          insertedLedger++;
        }
        if (lSplit.text) part.text = lSplit.text;
        else {
          msg.parts.splice(i, 1);
          i--;
        }
      }
      if (insertedLedger > 0) {
        this.hub.emitGlobal({ type: 'board_changed', groupId: taskGroup.id, at: ledgerNow });
      }
    }
    const ops: TaskOp[] = [];
    const splits: { part: Extract<MessagePart, { type: 'text' }>; text: string }[] = [];
    for (let i = from; i < msg.parts.length; i++) {
      const part = msg.parts[i]!;
      if (part.type !== 'text') continue;
      const split = splitTask(part.text);
      if (!split.ops.length) continue;
      ops.push(...split.ops);
      splits.push({ part, text: split.text });
    }
    if (!ops.length) return none;
    // A share is done once the reply's other blocks are (`shareFromReply()`): what changed, said once, however many.
    const shares = finished ? ops.flatMap((op) => (op.kind === 'share' ? [op.text] : [])) : [];
    const known = await this.threadSecrets(conv, agent);
    const done = applyTaskOps(
      this.store,
      conv,
      agent,
      ops,
      Date.now(),
      known,
      msg.id,
      finished,
      provenance,
      this.settings.limits().projectMaxCards,
    );
    // Out of the text once applied: should that throw, they are still there, for the turn's failure to find and tell.
    for (const { part, text } of splits) {
      if (text) part.text = text;
      else msg.parts.splice(msg.parts.indexOf(part), 1);
    }
    if (done?.actions.length) {
      this.addTaskActions(msg, done.groupId, done.name, done.actions);
      if (
        !this.closing &&
        !this.deletingProjects.has(done.groupId) &&
        done.actions.some((a) => (a.kind === 'message' && a.status === 'sent') || (a.kind === 'card' && !a.skipped))
      )
        this.adjustments.activity(done.groupId);
    }
    return { shares, undone: undoneOf(done?.actions ?? []) };
  }

  /**
   * Sender threads whose `expect-reply="yes"` messages were delivered in this turn and have not been answered by
   * a sent `<task-message>` in `msg`: empty when the agent passed (`[PASS]`) or asked the user (`[ASK]`).
   */
  private missingTaskReplies(
    conv: Conversation,
    msg: ChatMessage,
    agent: AgentConfig,
    expecting: readonly { threadId: string; title: string }[],
    mode: TurnInfo['mode'],
  ): { threadId: string; title: string }[] {
    if (!expecting.length) return [];
    const group = this.store.taskGroupOf(conv.id);
    if (!group) return [];
    const text = textOf(msg);
    if (isPass(text) || msg.parts.some((p) => p.type === 'text' && splitAsk(p.text).asks)) return [];
    // In relay mode, handing off to a teammate means the teammate can still send the reply in this run.
    if (mode === 'relay' && parseMentions(text, conv.agents, agent.id).length > 0) return [];
    const threads = this.store.taskThreads(group.id);
    const openSenders = new Set(this.store.openReplyExpectationsFor(group.id).get(conv.id) ?? []);
    const part = msg.parts.find((p) => p.type === 'task');
    const replied = new Set<string>();
    let delegated = false;
    if (part?.type === 'task' && part.groupId === group.id) {
      for (const a of part.actions) {
        if (a.kind !== 'message' || a.status !== 'sent' || !a.to) continue;
        if (a.expectReply || a.replyCycle) delegated = true;
        const target = findThread(threads, a.to);
        if (target) replied.add(target.id);
      }
    }
    // Delegating to another thread with `expect-reply="yes"` (or hitting a cycle hand-back) means this thread is waiting on a sub-reply or user break first.
    if (delegated) return [];
    return expecting.filter(
      (r) => openSenders.has(r.threadId) && !replied.has(r.threadId) && !this.store.hasSendingReply(group.id, conv.id, r.threadId),
    );
  }

  /** The note of a reply's project blocks still not done (`untold`): to the user, and once to its writer at its next turn (`forAgent`). */
  private undoneNotice(conv: Conversation, agent: AgentConfig, untold: readonly TaskUndone[]): MessagePart {
    return {
      type: 'notice',
      text: t().taskUndone(agent.name, untold.length),
      forAgent: undoneNote(untold, {
        shares: sharesWithProject(this.store, conv, agent),
        maxCards: this.settings.limits().projectMaxCards,
      }),
    };
  }

  /** Takes lines off a reply's project card (the card too, when it has none left). */
  private withdrawLines(msg: ChatMessage, lines: readonly TaskPartAction[]): void {
    const i = msg.parts.findIndex((p) => p.type === 'task');
    const card = msg.parts[i];
    if (card?.type !== 'task') return;
    const kept = card.actions.filter((a) => !lines.includes(a));
    const before = card.actions.slice(0, card.againFrom ?? card.actions.length).filter((a) => !lines.includes(a)).length;
    if (!kept.length) msg.parts.splice(i, 1);
    else {
      card.actions = kept;
      if (card.againFrom !== undefined) card.againFrom = before;
    }
  }

  /** Adds what a reply's task blocks did to its project card (made when it has none). */
  private addTaskActions(msg: ChatMessage, groupId: string, name: string, actions: TaskPartAction[]): void {
    const earlier = msg.parts.find((p) => p.type === 'task');
    if (earlier && earlier.type === 'task' && earlier.groupId === groupId) earlier.actions.push(...actions);
    else msg.parts.push({ type: 'task', groupId, name, actions, lang: currentLang() });
  }

  /**
   * A reply's `<task-share>` blocks: its chat's folder shared with the project's (`shareWork()`), said on its card. Returns
   * what became of it, for its writer to hear when it did not reach the project's folder (`isUndone()`).
   */
  private async shareFromReply(
    conv: Conversation,
    msg: ChatMessage,
    agent: AgentConfig,
    shares: string[],
    signal?: AbortSignal,
    provenance?: { permission?: Permission; unattended?: string; refuseApprovals?: boolean },
  ): Promise<Extract<TaskPartAction, { kind: 'share' }> | undefined> {
    if (!shares.length) return undefined;
    const group = this.store.taskGroupOf(conv.id);
    if (!group) return undefined;
    let action: Extract<TaskPartAction, { kind: 'share' }>;
    try {
      action = await this.shareWork(conv.id, shares.join('\n'), agent, {}, signal, provenance);
    } catch (err) {
      console.warn('[orchestrator] could not share a chat with its project:', (err as Error).message);
      action = { kind: 'share', text: shares.join('\n'), status: 'refused', reason: 'failed', detail: (err as Error).message };
    }
    this.addTaskActions(msg, group.id, group.name, [action]);
    return action;
  }

  /**
   * The values this thread knows are secret, blanked wherever its agents write them for the other threads:
   * in its working directories' `.env` files, what its CLI's run is given, and its folder's saved secrets
   * (`projectSecrets.ts`). Each part that cannot be read adds nothing.
   */
  private threadSecrets(conv: Conversation, agent?: AgentConfig): Promise<string[]> {
    let env: NodeJS.ProcessEnv = {};
    try {
      // The user's share: what any of its members' runs is given.
      for (const a of agent ? [agent] : conv.agents) Object.assign(env, this.settings.env(a.provider, a.account));
    } catch {
      // Its account gone: what it was given is not known.
    }
    let saved: string[] = [];
    try {
      saved = Object.values(this.settings.handoffs.values(this.handoffFolder(conv)));
    } catch {
      // The credential store could not be read.
    }
    return knownSecrets({ folders: cwdsOf(conv.settings), env, saved });
  }

  /** The schedule an agent proposed in a reply, while it waits for the user (404: none; 409: dealt with already). */
  proposalOf(convId: string, messageId: string): ScheduleProposal {
    const conv = this.store.get(convId);
    const part = conv?.messages.find((m) => m.id === messageId)?.parts.find((p) => p.type === 'schedule');
    if (!part || part.type !== 'schedule' || !part.proposal.text) throw new HttpError(404, t().proposalNotFound);
    if (part.status) throw new HttpError(409, t().proposalDone);
    return part.proposal;
  }

  /** The card of a proposed schedule says what the user did with it. */
  markProposal(convId: string, messageId: string, status: ScheduleProposalStatus): void {
    const conv = this.store.get(convId);
    const msg = conv?.messages.find((m) => m.id === messageId);
    const part = msg?.parts.find((p) => p.type === 'schedule');
    if (!conv || !msg || !part || part.type !== 'schedule') return;
    part.status = status;
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  /** The card of a long-term memory note in the reply that saved it, as the note now is. */
  private updateMemoryCard(ref: MemoryCardRef, status: MemoryPartNote['status']): void {
    const conv = ref.conversationId ? this.store.get(ref.conversationId) : undefined;
    const msg = conv?.messages.find((m) => m.id === ref.messageId);
    if (!conv || !msg) return;
    let changed = false;
    for (const p of msg.parts) {
      if (p.type !== 'memory') continue;
      for (const n of p.notes) {
        if (n.id === ref.id && n.status !== 'skipped' && n.status !== status) {
          n.status = status;
          changed = true;
        }
      }
    }
    if (!changed) return;
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  /**
   * A reply's steps card while its team waits for the user (`askingReplies`: an agent the pause waits
   * for, the run idle): the message and its steps. 404 for none; 409 once answered or no longer waited for.
   */
  private waitingSteps(convId: string, messageId: string): { conv: Conversation; msg: ChatMessage; part: StepsPart } {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    const msg = conv.messages.find((m) => m.id === messageId);
    const part = msg && stepsOfMessage(msg);
    if (!msg || !part) throw new HttpError(404, t().steps.notFound);
    if (part.answer) throw new HttpError(409, t().steps.answered);
    if (!askingReplies(conv.messages, conv.pause).includes(msg)) throw new HttpError(409, t().steps.notWaiting);
    // Still waited for, while another agent's answered turn runs: its answer would wait in the queue
    // and go to every agent that waits then, so it is taken only once the team is done.
    if (this.isRunning(convId) || this.reviewing.has(convId)) throw new HttpError(409, t().steps.busy);
    return { conv, msg, part };
  }

  /** Save a steps card's change and show it in every browser. */
  private saveSteps(conv: Conversation, msg: ChatMessage): void {
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  /** The user ticks a step of a steps card as they go (or unticks it), while the team waits for them. */
  tickStep(convId: string, messageId: string, index: number, done: boolean): void {
    const { conv, msg, part } = this.waitingSteps(convId, messageId);
    const item = part.items[index];
    if (!item) throw new HttpError(400, t().steps.noStep(index + 1));
    if (Boolean(item.done) === done) return;
    if (done) item.done = true;
    else delete item.done;
    this.saveSteps(conv, msg);
  }

  /**
   * The user's answer to a steps card: the steps they did (`done`, by index; the others are not done),
   * the one they are stuck at, their note. It is posted as their message (`stepsAnswerText`), which the
   * team takes as an answer to the agent that gave the steps: it goes on first, and when other agents
   * wait for the user too, it alone, and the team keeps waiting for theirs. The card keeps the answer
   * and no longer changes; one that could not be posted is as it was.
   */
  async answerSteps(
    convId: string,
    messageId: string,
    answer: { done: number[]; stuckAt?: number; note?: string },
  ): Promise<{ queued: boolean }> {
    // Refused before the card changes when a Stop of theirs came after it (`userAct()`).
    const by = this.userAct(convId);
    const { conv, msg, part } = this.waitingSteps(convId, messageId);
    const { done, stuckAt } = answer;
    const note = answer.note?.trim() ?? '';
    for (const i of [...done, ...(stuckAt !== undefined ? [stuckAt] : [])]) {
      if (!Number.isInteger(i) || !part.items[i]) throw new HttpError(400, t().steps.noStep(i + 1));
    }
    if (note.length > STEPS_LIMITS.noteChars) throw new HttpError(400, t().steps.noteTooLong(STEPS_LIMITS.noteChars));
    const before = part.items.map((item) => ({ ...item }));
    part.items.forEach((item, i) => {
      // The step they are stuck at is not done, whatever its box said.
      if (done.includes(i) && i !== stuckAt) item.done = true;
      else delete item.done;
    });
    part.answer = { at: Date.now(), ...(stuckAt !== undefined ? { stuckAt } : {}), ...(note ? { note } : {}) };
    const agentId = msg.author.kind === 'agent' ? msg.author.agentId : '';
    const isLead = agentId === LEAD_SKILL_AGENT_ID;
    const name = this.agentById(conv, agentId)?.name ?? msg.agentName ?? 'agent';
    const text = stepsAnswerText(
      { agent: isLead ? name : `@${name}`, items: part.items, stuckAt, note, names: conv.agents.map((a) => a.name) },
      t().steps,
    );
    // Answered on the card at once, so that a second click (here or in another browser) finds it so.
    this.saveSteps(conv, msg);
    try {
      return await this.send(convId, text, undefined, false, undefined, { answers: agentId, by });
    } catch (err) {
      part.items = before;
      delete part.answer;
      this.saveSteps(conv, msg);
      throw err;
    }
  }

  /**
   * The user's answer to an interactive `ui` card (`POST .../ui-answer`): validates every submitted value
   * against the original `UiSpec`, saves `answer` onto the part, and posts a readable user message with
   * structured `uiReply` that resumes the asking agent first (holding other parallel askers in `RunPause`).
   */
  async answerUi(convId: string, messageId: string, partId: string, rawValues: unknown): Promise<{ queued: boolean; summary: string }> {
    // Refused before the card changes when a Stop of theirs came after it (`userAct()`).
    const by = this.userAct(convId);
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    const msg = conv.messages.find((m) => m.id === messageId);
    const part = msg?.parts.find((p): p is Extract<MessagePart, { type: 'ui' }> => p.type === 'ui' && p.id === partId && p.asks);
    if (!msg || !part) throw new HttpError(404, t().generativeUi.notFound);
    if (part.answer) throw new HttpError(409, t().generativeUi.answered);
    if (!askingReplies(conv.messages, conv.pause).includes(msg)) throw new HttpError(409, t().generativeUi.notWaiting);
    if (this.isRunning(convId) || this.reviewing.has(convId)) throw new HttpError(409, t().generativeUi.busy);

    const validated = validateUiAnswer(part.spec, rawValues);
    if (!validated.ok) throw new HttpError(400, t().generativeUi.invalidAnswer(validated.error));
    const g = t().generativeUi;
    const summary =
      uiAnswerSummary(part.spec, validated.values, { yes: g.yes, no: g.no, separator: g.separator }) || JSON.stringify(validated.values);
    const agentId = msg.author.kind === 'agent' ? msg.author.agentId : '';

    part.answer = { at: Date.now(), values: validated.values, summary };
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
    try {
      const res = await this.send(convId, summary, undefined, false, undefined, {
        answers: agentId,
        uiReply: { messageId, partId, values: validated.values },
        by,
      });
      return { ...res, summary };
    } catch (err) {
      delete part.answer;
      this.store.saveMessage(conv.id, msg, true);
      this.hub.emit(conv.id, { type: 'message', message: msg });
      throw err;
    }
  }

  /**
   * The user's Send or Discard on an outbox item: sent by its tool, in this server, with the
   * credentials it holds; its card then says what happened, and so does a note in the chat.
   */
  async answerOutbox(convId: string, itemId: string, action: 'send' | 'discard'): Promise<OutboxItem> {
    const conv = this.store.get(convId);
    if (!conv || !this.outbox) throw new HttpError(404, t().conversationNotFound);
    // A fixed command's run is refused while a run writes in its folder, before its item is decided:
    // Send can be clicked again once that is done.
    const pending = action === 'send' ? this.outbox.get(itemId) : undefined;
    if (pending?.tool === FIXED_COMMAND_TOOL && pending.convId === convId && pending.status === 'pending') {
      const cmd = this.settings.handoffs.command(String(this.outbox.argsOf(itemId)?.commandId ?? ''));
      if (cmd && this.writingIn(convId, cmd.folder)) throw new HttpError(409, t().handoffs.folderBusy);
      // A run of it under way (its schedule's): Send can be clicked again once it ends.
      if (cmd && this.commandRuns.has(cmd.id)) throw new HttpError(409, t().handoffs.commandRunning);
      // Its code changed since it was pinned: Send waits (the item stays) until the user approved it, which
      // its card now offers, rather than failing the item and leaving the agent to put it there again. A pin
      // that cannot be read now is left to the run, which fails the item with the reason.
      if (cmd && cmd.folder === this.handoffFolder(conv)) {
        const changed = await this.commandChanges(cmd).catch(() => undefined);
        if (changed?.length) {
          this.markCommandChanged(convId, cmd.id, changed);
          throw new HttpError(409, t().handoffs.approveFirst(cmd.name));
        }
        // Its pin holds (approved elsewhere since, or the code put back): its runs in the outbox no longer wait.
        if (changed) this.markCommandChanged(convId, cmd.id, undefined, 'holds');
      }
    }
    // A fixed command's run, as it went: its note says it ran (never "not sent") and shows its output.
    let ran: { name: string; run: FixedCommandRun } | undefined;
    const item = await this.outbox.answer(convId, itemId, action, (name) =>
      name === FIXED_COMMAND_TOOL
        ? this.fixedCommandSender(convId, (run) => {
            const cmd = this.settings.handoffs.command(String(this.outbox!.argsOf(itemId)?.commandId ?? ''));
            ran = { name: cmd?.name ?? '', run };
          })
        : this.gateway?.tool(name),
    );
    this.updateOutboxCard(
      item,
      ran ? `${runForAgent(ran.name, ran.run, 'outbox')}${outputForAgent(ran.run.output)}` : withLang('en', () => outboxAnswerText(item)),
    );
    this.systemNote(conv, ran ? t().handoffs.outboxRunNote(ran.name, ran.run) : outboxAnswerText(item));
    this.emitStatus(conv.id);
    return item;
  }

  /** The user's answer to an approval request shown in the chat. */
  answerApproval(convId: string, approvalId: string, answer: ApprovalAnswer): void {
    const pending = this.approvals.get(approvalId);
    if (!pending || pending.convId !== convId || pending.done) throw new HttpError(404, t().approvalNotFound);
    if (answer.grantFolder) {
      if (!pending.grantFolder) throw new HttpError(409, t().approvalGrantFolderUnavailable);
      const folder = pending.grantFolder();
      pending.resolve({
        allow: false,
        grantFolder: true,
        note: `The user declined running outside the sandbox and instead added ${folder} to this conversation's allowed folders. Your current turn's sandbox cannot see the new folder yet; do not retry outside the sandbox — briefly tell the user you can now work with ${folder} on the next turn.`,
      });
      return;
    }
    pending.resolve({
      allow: Boolean(answer.allow),
      always: Boolean(answer.always),
      note: answer.note ? String(answer.note).slice(0, 2000) : undefined,
    });
  }

  /**
   * Starts an on-demand plain-language explanation of a pending approval request using the read-only
   * lead member. Never approves or executes the request; idempotent while already explaining or done.
   */
  explainApproval(convId: string, approvalId: string): void {
    const pending = this.approvals.get(approvalId);
    if (!pending || pending.convId !== convId || pending.done) throw new HttpError(404, t().approvalNotFound);
    if (!pending.explain) throw new HttpError(400, t().approvalExplainUnsupported);
    pending.explain();
  }

  /**
   * "Approve for me": how the lead agent's review of one request starts (`approvalReview.ts`). Undefined
   * when there is nothing to review (the user is asked as without it); `skipped` at once for what is never
   * reviewed (pushing and publishing, more access for the turn), which always waits for the user; approved
   * at once for a request the review already approved in this run; else under way, with its verdict to
   * come (approved, flagged, or failed: the user is asked) and a way to stop it once the user answered
   * first. `dirs`: the turn's own working directories (its worktrees, in parallel mode).
   */
  private startReview(
    conv: Conversation,
    run: Run,
    agent: AgentConfig,
    req: ApprovalRequest,
    dirs: string[],
    msg: ChatMessage,
    readRoot?: string,
  ): { first: ApprovalReview; verdict: Promise<ApprovalReview>; stop: () => void } | undefined {
    if (nothingToReview(req)) return undefined;
    const settled = (first: ApprovalReview) => ({ first, verdict: Promise.resolve(first), stop: () => {} });
    const never = neverReviewed(req);
    if (never) return settled({ status: 'skipped', reason: never === 'grant' ? t().approvalReviewGrant : t().approvalReviewPublish });
    const key = reviewKey(req);
    const known = key === undefined ? undefined : run.reviewed?.get(key);
    if (known !== undefined) return settled({ status: 'approved', ...(known ? { reason: known } : {}) });
    const stop = new AbortController();
    const signal = AbortSignal.any([run.abort.signal, stop.signal]);
    const verdict = this.reviewApproval(conv, agent, req, dirs, signal, msg, readRoot).then((v): ApprovalReview => {
      if ('failed' in v) return { status: 'failed', reason: v.failed };
      if (v.approve && key !== undefined) (run.reviewed ??= new Map()).set(key, v.reason);
      return {
        status: v.approve ? 'approved' : 'flagged',
        ...(v.reason ? { reason: v.reason } : {}),
        ...(!v.approve && v.summary ? { summary: v.summary } : {}),
        ...(!v.approve && v.risk ? { risk: v.risk } : {}),
        ...(!v.approve && v.suggestion ? { suggestion: v.suggestion } : {}),
      };
    });
    return { first: { status: 'reviewing' }, verdict, stop: () => stop.abort() };
  }

  /** Reviews running now ("Approve for me"), and those waiting for one to end (`APPROVAL_REVIEW_LIMITS.atOnce`). */
  private reviewsRunning = 0;
  private reviewsWaiting: (() => void)[] = [];

  /** Waits for a review's turn to run; resolves with a way to let the next one go, or rejects once stopped. */
  private reviewSlot(signal: AbortSignal): Promise<() => void> {
    const release = () => {
      this.reviewsRunning--;
      this.reviewsWaiting.shift()?.();
    };
    if (this.reviewsRunning < APPROVAL_REVIEW_LIMITS.atOnce) {
      this.reviewsRunning++;
      return Promise.resolve(release);
    }
    return new Promise((resolve, reject) => {
      const go = () => {
        signal.removeEventListener('abort', gone);
        this.reviewsRunning++;
        resolve(release);
      };
      const gone = () => {
        this.reviewsWaiting = this.reviewsWaiting.filter((w) => w !== go);
        reject(new Error('stopped'));
      };
      if (signal.aborted) return gone();
      signal.addEventListener('abort', gone, { once: true });
      this.reviewsWaiting.push(go);
    });
  }

  private recordDecision(conv: Conversation, target: string | ChatMessage | undefined, trace: DecisionUsage): void {
    if (this.deleting.has(conv.id) || this.store.get(conv.id) !== conv) return;
    const msg = typeof target === 'string' ? conv.messages.find((m) => m.id === target) : target;
    if (!msg || !conv.messages.includes(msg)) return;
    (msg.decisions ??= []).push(trace);
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  /**
   * The lead agent's review of one request: read-only, told to use no tools, in a session of its own,
   * within `APPROVAL_REVIEW_LIMITS.timeoutMs` once it starts (a few at once: `reviewSlot()`). A review that
   * could not be done says why (`failed`). Its session is linked in AgentsView, as lead review's is.
   */
  private async reviewApproval(
    conv: Conversation,
    agent: AgentConfig,
    req: ApprovalRequest,
    dirs: string[],
    signal: AbortSignal,
    msg: ChatMessage,
    readRoot?: string,
  ): Promise<ApprovalVerdict | { failed: string }> {
    const timeout = AbortSignal.timeout(APPROVAL_REVIEW_LIMITS.timeoutMs);
    const both = AbortSignal.any([signal, timeout]);
    // The project the chat is in: its goal is the user's own words, for every chat of it (the lead's openings too). Its
    // folder is named only when the turn's run was given it to read (`readRoot`): not on Windows, nor where it was kept
    // whole, nor on a drive whose rules hold only as spelled.
    const group = this.store.taskGroupOf(conv.id);
    const input = {
      request: req,
      messages: conv.messages,
      agent: { name: agent.name, provider: agent.provider },
      permission: effectiveMemberPermission(conv.settings.permission, agent.permission),
      cwds: dirs,
      ...(group ? { project: { name: group.name, goal: group.task.goal, ...(readRoot ? { root: readRoot } : {}) } } : {}),
    };
    // Fast fail-closed triage runs before taking a slow CLI review slot so ~30ms decisions never queue behind CLI turns.
    const fastVerdict = await decideApproval(this.settings.decisionModel(), input, both, undefined, (trace) =>
      this.recordDecision(conv, msg, trace),
    );
    if (fastVerdict) return fastVerdict;
    if (both.aborted)
      return { failed: timeout.aborted && !signal.aborted ? t().approvalReviewTimeout : t().approvalReviewFailed('stopped') };

    let release: () => void;
    try {
      release = await this.reviewSlot(both);
    } catch {
      return { failed: timeout.aborted && !signal.aborted ? t().approvalReviewTimeout : t().approvalReviewFailed('stopped') };
    }
    const lead = this.settings.leadFor('approve');
    if (this.isPaused(lead.provider)) {
      release();
      return { failed: t().leadPaused(this.pausedLabel(lead.provider)) };
    }
    try {
      let reply = '';
      const leadModel = await this.modelFor(lead.provider, lead.model, lead.account);
      const leadEffort = await this.effortFor(lead.provider, leadModel, lead.effort, lead.account);
      const leadRunner = runnerFor(lead.provider, this.settings.customAcp);
      if (!leadRunner) throw new AgentRunError(t().unknownProvider(lead.provider));
      const result = await leadRunner.run({
        bin: this.settings.bin(lead.provider),
        env: this.settings.env(lead.provider, lead.account),
        backends: this.settings.backendsFor(lead.provider),
        ...this.settings.leadRunNative(lead, 'approve'),
        sandboxTerminal: this.settings.sandboxTerminal(lead.provider),
        prompt: buildApprovalPrompt(input),
        systemPrompt: APPROVAL_REVIEWER_BRIEFING,
        outputSchema: APPROVAL_SCHEMA,
        cwd: dirs[0] ?? conv.settings.cwd,
        permission: 'read-only',
        timeoutMs: this.settings.limits().turnTimeoutMinutes * 60_000,
        model: leadModel,
        effort: leadEffort,
        signal: both,
        onEvent: (e) => {
          if (e.type === 'text') reply += e.text;
          else if (e.type === 'text_end') reply += '\n';
        },
      });
      if (both.aborted) throw new Error('stopped');
      // The lead agent's session belongs to this conversation too.
      if (result.sessionId) this.linkSession(conv, lead.provider, result.sessionId);
      return parseApprovalReply(reply, result.structured);
    } catch (err) {
      if (!signal.aborted) console.warn('[orchestrator] approval review failed:', (err as Error).message);
      if (timeout.aborted && !signal.aborted) return { failed: t().approvalReviewTimeout };
      if (err instanceof NoDecision) return { failed: t().approvalReviewNoDecision };
      return { failed: t().approvalReviewFailed((err as Error).message.trim().slice(0, 300)) };
    } finally {
      release();
    }
  }

  /**
   * Read-only, toolless lead-agent explanation of a pending approval request for non-technical users.
   * Mirrors `reviewApproval()`'s isolation and concurrency slot, and NEVER approves or modifies anything.
   */
  private async runApprovalExplain(
    conv: Conversation,
    agent: AgentConfig,
    req: ApprovalRequest,
    dirs: string[],
    signal: AbortSignal,
    readRoot?: string,
  ): Promise<ApprovalExplainVerdict | { failed: string }> {
    const timeout = AbortSignal.timeout(APPROVAL_REVIEW_LIMITS.timeoutMs);
    const both = AbortSignal.any([signal, timeout]);
    const group = this.store.taskGroupOf(conv.id);
    const input = {
      request: req,
      messages: conv.messages,
      agent: { name: agent.name, provider: agent.provider },
      permission: effectiveMemberPermission(conv.settings.permission, agent.permission),
      cwds: dirs,
      ...(group ? { project: { name: group.name, goal: group.task.goal, ...(readRoot ? { root: readRoot } : {}) } } : {}),
    };
    let release: () => void;
    try {
      release = await this.reviewSlot(both);
    } catch {
      return { failed: timeout.aborted && !signal.aborted ? t().approvalExplainTimeout : t().approvalExplainFailed('stopped') };
    }
    const lead = this.settings.leadFor('approve');
    if (this.isPaused(lead.provider)) {
      release();
      return { failed: t().leadPaused(this.pausedLabel(lead.provider)) };
    }
    const own = questionDir(draftsDir());
    const toolless = isSubModelCli(lead.provider);
    try {
      let reply = '';
      const leadModel = await this.modelFor(lead.provider, lead.model, lead.account);
      const leadEffort = await this.effortFor(lead.provider, leadModel, lead.effort, lead.account);
      const leadRunner = runnerFor(lead.provider, this.settings.customAcp);
      if (!leadRunner) throw new AgentRunError(t().unknownProvider(lead.provider));
      const result = await leadRunner.run({
        bin: this.settings.bin(lead.provider),
        env: this.settings.env(lead.provider, lead.account),
        backends: this.settings.backendsFor(lead.provider),
        ...this.settings.leadRunNative(lead, 'approve'),
        sandboxTerminal: this.settings.sandboxTerminal(lead.provider),
        prompt: buildApprovalExplainPrompt(input),
        systemPrompt: APPROVAL_EXPLAINER_BRIEFING,
        ...(toolless ? { toolless: true } : { outputSchema: APPROVAL_EXPLAIN_SCHEMA }),
        cwd: own.cwd,
        permission: 'read-only',
        timeoutMs: this.settings.limits().turnTimeoutMinutes * 60_000,
        model: leadModel,
        effort: leadEffort,
        signal: both,
        onEvent: (e) => {
          if (e.type === 'text') reply += e.text;
          else if (e.type === 'text_end') reply += '\n';
        },
      });
      if (both.aborted) throw new Error('stopped');
      if (result.sessionId) this.linkSession(conv, lead.provider, result.sessionId);
      return parseApprovalExplainReply(reply, result.structured);
    } catch (err) {
      if (!signal.aborted) console.warn('[orchestrator] approval explain failed:', (err as Error).message);
      if (timeout.aborted && !signal.aborted) return { failed: t().approvalExplainTimeout };
      if (err instanceof NoDecision) return { failed: t().approvalExplainNoReply };
      return { failed: t().approvalExplainFailed((err as Error).message.trim().slice(0, 300)) };
    } finally {
      own.remove();
      release();
    }
  }

  /**
   * Computes a safe blocked-folder grant candidate for an outside-sandbox approval request, applying
   * `mayGrantBlockedFolder()` and full path/protection validation. Called both when creating the card
   * and again when the user clicks "Add folder & stay protected".
   */
  private blockedFolderForGrant(
    conv: Conversation,
    run: Run,
    agent: AgentConfig,
    req: ApprovalRequest,
    unattendedRun: boolean,
  ): string | undefined {
    const effPerm = effectiveMemberPermission(conv.settings.permission, agent.permission);
    const isProjectFolder = Boolean(this.store.taskGroupOf(conv.id)?.task.root);
    const currentCwds = cwdsOf(conv.settings);
    const candidate = resolveBlockedFolderCandidate(
      req.blockedPath,
      currentCwds,
      [DATA_DIR, ...agentProtectedReads(), ...relaySandboxDirs(), copilotPolicyCwdDir(), ...this.settings.signInHomes()],
      (dir) => relayFolderRefusal({ permission: 'edit', cwd: dir }, agentFolderOptions(this.settings)),
    );
    const allowed = mayGrantBlockedFolder({
      outsideSandbox: Boolean(req.outsideSandbox),
      effectivePermission: effPerm,
      unattended: unattendedRun,
      forcedReadOnly: Boolean(run.forcedReadOnly),
      isProjectFolder,
      folderSafe: candidate !== undefined,
      underLimit: currentCwds.length < MAX_CWDS,
    });
    return allowed ? candidate : undefined;
  }

  /**
   * Post a user message (or, with empty text, let the team continue) and start the team's turn.
   *
   * While the team replies (or its run is being set up, or the lead agent's team design waits for
   * confirmation) the message waits in the conversation's queue instead: it is posted before the
   * next turn of an agent it is for, and what no turn took starts another run when this one ends
   * (see `deliverQueued`, `startQueued`). `interrupt` stops the team first and sends it, after the
   * messages waiting, now. While the lead agent reviews the team's replies (lead review), a message
   * always does: the review stops, so it never holds the user up, and the next review reads those
   * replies too.
   */
  async send(
    convId: string,
    rawText: string,
    uploads?: AttachmentUpload[],
    interrupt = false,
    request?: TaskRequest,
    {
      answers,
      followUp,
      openingSource,
      only,
      soleMember,
      uiReply,
      cardAnswer,
      refuseApprovals,
      unattended,
      projectOpening,
      forcedReadOnly,
      skill: oneRequest,
      skills: requests,
      by,
      externalBot,
    }: {
      /**
       * Who sends it, for the user's Stop (`stopGate()`): Harness Relay itself (`'relay'`: a project's planned first
       * message as its tasks let it go), which the Stop holds back, or the user (Start now on the board: `Act`); else the
       * user's act, as their request reached the server (`userAct()`).
       */
      by?: Act | 'relay';
      answers?: string;
      followUp?: string;
      openingSource?: ChatMessage['openingSource'];
      only?: AgentConfig[];
      soleMember?: AgentConfig;
      uiReply?: ChatMessage['uiReply'];
      cardAnswer?: true;
      refuseApprovals?: boolean;
      unattended?: string;
      /** True only for user-approved project plan/adjustment openings (`openPlannedChat()`). */
      projectOpening?: boolean;
      forcedReadOnly?: boolean;
      /** A skill the user picked (`/name`): the message goes to that member alone, now, with no team designed. */
      skill?: SkillRequest;
      /**
       * The skills the user picked: one goes as `skill`; several go to the team, now, each to a member on its CLI:
       * the lead member designs the team for them and says which (`severalSkills()`), also with a team set by hand.
       */
      skills?: SkillRequest[];
      /** True when sent through the External Bot Remote MCP endpoint. */
      externalBot?: boolean;
    } = {},
  ): Promise<{ queued: boolean }> {
    const text = rawText.trim();
    const content = Boolean(text || uploads?.length);
    const found = this.store.get(convId);
    if (!found) throw new HttpError(404, t().conversationNotFound);
    this.syncDiscoveryLead(found);
    // User-approved project plan/adjustment openings (`openPlannedChat()`) are interactive project work unless
    // released by an unattended upstream run; any other `by: 'relay'` call (e.g. `autoExplore`) fails closed as autonomous.
    const isProjectPlanOpening = Boolean(projectOpening && this.store.taskGroupOf(convId));
    const autonomousSend = Boolean(unattended || refuseApprovals || externalBot || (by === 'relay' && !isProjectPlanOpening));
    // Soft budget hierarchy check before any side effect (stopping a run, posting or queuing a message).
    const preBudgetHit = this.checkBudgetHit(found, {
      ...(unattended ? { scheduleSourceId: unattended } : {}),
      autonomous: autonomousSend,
    });
    if (preBudgetHit) {
      const msg = this.handleBudgetExceeded(found, preBudgetHit);
      throw new HttpError(409, msg, BUDGET_EXCEEDED);
    }
    // The user's act, as their request reached the server, for their Stop (`stopGate()`), refused before anything of it
    // is done when a Stop they pressed came after it (`refuseOutdated()`): it stops nothing, then, and asks nothing.
    // External-bot sends never synthesize a human act, so they cannot clear a human's Stop hold.
    let act = by === 'relay' || externalBot ? undefined : (by ?? this.userAct(convId));
    this.refuseOutdated(convId, act);
    // Stop and ask this instead (the tray's Stop and send now): a Stop the user pressed, counted as the chat's Stop is,
    // whether or not anything still goes, once for all the attempts of its request (`countStop()`), so that it calls off
    // what else of theirs is on its way; this request goes on from it, its own. A plain send while the lead member
    // reviews stops the review alone and counts nothing: the browser sends no `interrupt` then (`sendsStop()`).
    if (interrupt) {
      this.countStop(convId, request);
      act = this.userAct(convId, false);
    }
    // A lead-written opening cannot be queued, steered, or taken as the user's answer to a pending decision.
    // A reserved project chat can be retried when it is idle, using its existing opening receipt.
    if (openingSource && this.projectNeedsUser(found)) throw new HttpError(409, t().taskReadDecision);
    if (openingSource && (this.queues(found) || this.reviewing.has(convId) || found.queue?.length)) throw new HttpError(409, t().busy);
    const pinned = followUp !== undefined && followUp !== 'team';
    const eligible = content && !answers && !interrupt && !this.queues(found) && !found.pause && !found.queue?.length;
    // A stale explicit recipient must never turn into a broadcast or be steered into another turn.
    if (pinned && !eligible) throw new HttpError(409, t().followUpUnavailable);
    // A skill is for one member, now (`skillMayStart()`): never queued, steered, taken as an answer, nor sent
    // with another recipient. Checked again once its member is found, which may ask a CLI: the team may have
    // started meanwhile, or a chat with no team got one.
    const skillGate = (memberHas: boolean) =>
      skillMayStart({
        busy: this.queues(found),
        paused: Boolean(found.pause),
        queued: Boolean(found.queue?.length),
        answersOrInterrupts: Boolean(answers) || Boolean(interrupt),
        otherRecipient:
          followUp !== undefined || Boolean(only?.length) || Boolean(soleMember) || Boolean(openingSource) || Boolean(uiReply),
        content,
        memberHas,
      });
    const pickedRequests = requests ?? (oneRequest ? [oneRequest] : []);
    const skillRequest = pickedRequests.length === 1 ? pickedRequests[0] : undefined;
    const several = pickedRequests.length > 1 ? pickedRequests : undefined;
    if (pickedRequests.length && !skillGate(true)) throw new HttpError(409, t().skillUnavailable);
    const picked = skillRequest ? await this.resolveSkill(found, skillRequest) : undefined;
    if (skillRequest && !skillGate(Boolean(picked) && !(picked!.sole && found.agents.length)))
      throw new HttpError(409, t().skillUnavailable);
    const uses = several ? await this.resolveSkills(found, several) : undefined;
    if (several && !skillGate(Boolean(uses))) throw new HttpError(409, t().skillUnavailable);
    let source: FollowUpSource | undefined;
    if (
      eligible &&
      !picked &&
      !uses &&
      !only?.length &&
      !soleMember &&
      followUp !== 'team' &&
      !addressedFollowUp(
        text,
        found.agents.map((a) => a.name),
      )
    ) {
      if (pinned) {
        const at = found.messages.findIndex((m) => m.id === followUp);
        if (at > topicCutoff(found)) source = followUpSource(found.messages[at]!, found.agents, this.leadSkillMember());
        if (!source) throw new HttpError(409, t().followUpUnavailable);
      } else if (!uploads?.length) source = inferFollowUp(text, followUpSources(found, this.leadSkillMember()));
    }
    // An answer to one agent alone (a steps card) is never queued nor steered into running turns: a
    // message taken from the queue answers every agent that waits then.
    if (answers && (this.queues(found) || this.reviewing.has(convId))) throw new HttpError(409, t().steps.busy);
    // While the lead agent reviews, a message stops the review and goes now, and so does what waits when
    // the tray's "Skip the review and send now" sends it.
    const stopsReview = this.reviewing.has(convId) && (content || Boolean(found.queue?.length));
    // Held from before the review is stopped until the run that follows takes the folder itself (or
    // needs none), so that none can take it while the review is being stopped. Taken by another
    // conversation meanwhile, the run that follows works in the team's own worktrees.
    const held = stopsReview ? this.holdFolders(found) : undefined;
    try {
      // An `interrupt` with nothing to send (the next turn took what waited just before this arrived, say) acts as the
      // chat's Stop: already counted above, stops what goes (leaving the chat held when anything went), and starts
      // nothing.
      if (interrupt && !content && !found.queue?.length) {
        if (this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
        if (this.closing) throw new HttpError(503, t().shuttingDown);
        void this.stopActive(convId);
        if (request) this.store.recordTask(request, convId, false);
        return { queued: false };
      }
      // Stop and ask this instead, or a message that stops the review: the user goes on with this message once
      // everything it stopped has wound down, unless they press Stop again meanwhile (`refuseOutdated()`). Nothing was
      // awaited since its act was taken, so an outdated one never comes this far: it stops nothing.
      if (interrupt) await this.interrupt(convId);
      else if (stopsReview) await this.stopReview(convId);
      if (interrupt || stopsReview) {
        // Check deletion and shutdown BEFORE `refuseOutdated()`: deleting the chat clears its Stop count (`stops`),
        // which would otherwise look like an outdated act (409 `STOP_HELD`) instead of 404.
        if (this.deleting.has(convId) || !this.store.get(convId)) throw new HttpError(404, t().conversationNotFound);
        if (this.closing) throw new HttpError(503, t().shuttingDown);
        // A Stop pressed while what it stopped wound down (a second Stop after Stop-and-ask, say) calls this off before
        // it queues or starts anything.
        this.refuseOutdated(convId, act);
      }
      // With nothing left to send once what it stopped wound down (what waited was withdrawn meanwhile, say), an
      // `interrupt` leaves the chat stopped and held instead of starting a Continue run.
      if (interrupt && !content && !found.queue?.length) {
        if (request) this.store.recordTask(request, convId, false);
        return { queued: false };
      }
      if (content && this.queues(found)) {
        // Steering: into the running turns when they can take it (`steerOrQueue`); else, as before, the queue.
        if (found.settings.steer || this.steering.has(convId)) {
          const sent = await this.steerOrQueue(found, text, uploads, request, act, externalBot);
          if (sent) return sent;
        } else {
          this.enqueue(found, text, uploads, { request, act, ...(externalBot ? { externalBot: true } : {}) });
          return { queued: true };
        }
      }
      const conv = this.getIdle(convId);
      if (pendingPlan(conv.messages)) throw new HttpError(409, t().planAwaitingConfirm);
      if (!content && !conv.queue?.length && !conv.messages.some((m) => m.author.kind === 'user')) {
        throw new HttpError(400, t().typeFirst);
      }
      // The user pressed Stop while this was handled (a second one after Stop-and-send, say): refused, for them to do
      // again, as anything of theirs so outdated is (`refuseOutdated()`).
      this.refuseOutdated(conv.id, act);
      // Refuse interactive sends that target only paused members (or when every member of a manual team is paused)
      // so the user keeps their draft and gets a clear explanation instead of spawning a paused CLI.
      if (picked && this.isPaused(picked.agent.provider)) {
        throw new HttpError(409, t().memberPausedTurn(this.pausedLabel(picked.agent.provider)));
      }
      if (source && this.isPaused(source.agent.provider)) {
        throw new HttpError(409, t().memberPausedTurn(this.pausedLabel(source.agent.provider)));
      }
      if (soleMember && this.isPaused(soleMember.provider)) {
        throw new HttpError(409, t().memberPausedTurn(this.pausedLabel(soleMember.provider)));
      }
      if (only?.length && activeSpeakers(only, (p) => this.isPaused(p)).length === 0) {
        throw new HttpError(409, only.length === 1 ? t().memberPausedTurn(this.pausedLabel(only[0]!.provider)) : t().allMembersPaused);
      }
      if (!picked && !uses && !source && !soleMember && !only?.length && conv.agents.length > 0) {
        const mentioned = text ? parseMentions(text, conv.agents) : [];
        if (mentioned.length > 0 || !conv.settings.autoTeam || Boolean(conv.pause)) {
          const targets = mentioned.length ? mentioned : conv.agents;
          if (activeSpeakers(targets, (p) => this.isPaused(p)).length === 0) {
            throw new HttpError(
              409,
              targets.length === 1 ? t().memberPausedTurn(this.pausedLabel(targets[0]!.provider)) : t().allMembersPaused,
            );
          }
        }
      }
      const files = saveAttachments(conv.id, uploads);
      try {
        await this.start(conv, text, {
          files,
          queue: true,
          openingSource,
          request,
          act,
          ...(autonomousSend ? { autonomous: true } : {}),
          ...(unattended ? { unattended } : {}),
          ...(refuseApprovals ? { refuseApprovals: true } : {}),
          ...(forcedReadOnly ? { forcedReadOnly: true } : {}),
          ...(only?.length ? { only } : {}),
          ...(soleMember ? { soleMember } : {}),
          ...(picked ? (picked.sole ? { soleMember: picked.agent } : { only: [picked.agent] }) : {}),
          ...(picked ? { skill: picked.skill } : {}),
          ...(uses ? this.severalSkills(uses) : {}),
          ...(content ? { question: 'new' as const } : {}),
          ...(answers ? { answers } : {}),
          ...(uiReply ? { uiReply } : {}),
          ...(cardAnswer ? { cardAnswer: true } : {}),
          ...(source ? { followUp: source } : {}),
          ...(externalBot ? { externalBot: true } : {}),
        });
      } catch (err) {
        removeAttachments(conv.id, files);
        throw err;
      }
      return { queued: false };
    } finally {
      if (held && !this.runs.get(convId)?.lockRoots) this.unlockDirs(held, convId);
    }
  }

  /**
   * A message sent while the team replies, with steering on: it goes into the running turns the mode
   * allows (`steerInto`), or else waits in the queue as before. One at a time per conversation, in the
   * order they were sent, so that one steered cannot overtake one before it that waits. Undefined when
   * the team stopped meanwhile and nothing holds the conversation: the message starts a run instead.
   */
  private async steerOrQueue(
    conv: Conversation,
    text: string,
    uploads: AttachmentUpload[] | undefined,
    request: TaskRequest | undefined,
    act: Act | undefined,
    externalBot?: boolean,
  ): Promise<{ queued: boolean } | undefined> {
    // The run it was sent into: one the user stops while the message is being sent keeps it in the queue.
    const into = this.runs.get(conv.id);
    const prior = this.steering.get(conv.id);
    let done!: () => void;
    const mine = new Promise<void>((resolve) => (done = resolve));
    const chain = (prior ?? Promise.resolve()).then(() => mine);
    this.steering.set(conv.id, chain);
    try {
      await prior;
      // A Stop of the user's that came while it waited: called off, never steered into a run started since.
      this.refuseOutdated(conv.id, act);
      // A message with files waits for a turn: a running turn takes text only.
      if (!uploads?.length && (await this.steerInto(conv, text, request, externalBot))) return { queued: false };
      // Stopped meanwhile (a steer can wait seconds for its CLI's answer): it waits in the queue, as a
      // message sent with steering off would, rather than starting a run of its own; but the chat's Stop that came while
      // it was on its way, the user's own, refuses it, for them to send again (`enqueue()`, `refuseOutdated()`).
      const stopped = Boolean(into?.abort.signal.aborted) && !this.deleting.has(conv.id) && !this.closing;
      if (!this.queues(conv) && !stopped) return undefined;
      this.enqueue(conv, text, uploads, { request, act, ...(externalBot ? { externalBot: true } : {}) });
      return { queued: true };
    } finally {
      done();
      if (this.steering.get(conv.id) === chain) this.steering.delete(conv.id);
    }
  }

  /**
   * The running turns a message goes into now (steering), by member: in roundtable and relay mode the
   * turn of the member speaking; in parallel mode every turn of the round, when all of them can take it.
   * None (it waits in the queue) when the conversation does not steer, the run is not the team's turns
   * (the lead agent designs or reviews, a fix or a failed check holds the queue, a turn taken again after a usage limit
   * reset answers its own message: `deliverBefore()`), a message waits in the
   * queue already (the chat keeps the order they were sent in), or the message is for other members (in
   * parallel mode, any message that names members).
   */
  private steerTargets(conv: Conversation, run: Run, msg: ChatMessage): [string, TurnSteer][] {
    if (!conv.settings.steer || run.abort.signal.aborted || this.closing || this.deleting.has(conv.id)) return [];
    if (run.designs || run.reviewing || run.scheduledQueueOnly || !takesWaitingMessages(ownMessage(run))) return [];
    if (this.claims.has(conv.id) || this.checking.has(conv.id) || pendingPlan(conv.messages) || conv.pause) return [];
    if (conv.queue?.length || !run.steers?.size) return [];
    const parallel = conv.settings.mode === 'parallel';
    const ids = parallel ? (run.round ?? []) : [...run.active];
    if (!ids.length || (!parallel && ids.length !== 1)) return [];
    const targets: [string, TurnSteer][] = [];
    for (const id of ids) {
      const steer = run.steers.get(id);
      if (!steer) return []; // in parallel mode, all of the round or none
      targets.push([id, steer]);
    }
    const recipients = ids.flatMap((id) => this.agentById(conv, id) ?? []);
    // In parallel mode the round sees the same message: one that names some of its members only is for
    // them, so it waits for the next round rather than going into every turn.
    if (parallel && parseMentions(textOf(msg), conv.agents).length) return [];
    return isFor(msg, recipients, conv.agents) ? targets : [];
  }

  /**
   * Send the user's message into the running turns `steerTargets` names, all at once, and post it in the
   * chat once one of them took it, marked with those members (`steered`), who count it as seen. A turn
   * that ended in between or refused it does not have it: in parallel mode, a member of the round whose
   * turn did not take it gets it with its next turn's messages (it is in the chat, unseen), and when none
   * took it, it waits in the queue (false). Never both, never twice.
   */
  private async steerInto(conv: Conversation, text: string, request?: TaskRequest, externalBot?: boolean): Promise<boolean> {
    const run = this.runs.get(conv.id);
    if (!run) return false;
    const msg: ChatMessage = {
      id: randomUUID(),
      author: { kind: 'user' },
      createdAt: Date.now(),
      parts: [{ type: 'text', text }],
      status: 'done',
      queued: true,
      ...(externalBot ? { externalBot: true } : {}),
    };
    const targets = this.steerTargets(conv, run, msg);
    if (!targets.length) return false;
    const prompt = buildSteerPrompt(conv, msg);
    const took = await Promise.all(targets.map(([, s]) => s.steer(prompt).catch(() => false)));
    const into = targets.filter((_, i) => took[i]);
    if (!into.length) return false;
    msg.steered = into.map(([id]) => id);
    for (const [, s] of into) s.took(msg.id);
    // Deleted meanwhile: nothing to post, and nothing to queue either.
    if (this.deleting.has(conv.id) || this.store.get(conv.id) !== conv) return true;
    conv.messages.push(msg);
    this.store.saveMessage(conv.id, msg, true, request);
    this.hub.emit(conv.id, { type: 'message', message: msg });
    this.nameAfter(conv, msg);
    run.reviewed = undefined;
    // Human steering clears unattended/autonomous provenance and records human presence; external-bot steering does not.
    if (!externalBot) {
      run.refuseApprovals = false;
      run.unattended = undefined;
      run.autonomous = undefined;
      run.projectWake = undefined;
      run.watchedJobWake = undefined;
      this.store.durable.patchCheckpoint(run.durableRunId, { unattendedEnd: null });
      this.noteHumanInteraction(conv);
    }
    return true;
  }

  /**
   * Take a reviewing conversation's directory locks again, on the folders its run wrote in (none in
   * parallel mode, read-only or in the team's own worktrees). None when another conversation took one
   * of them while the lead agent reviewed: the run that follows then works in the team's own worktrees.
   */
  private holdFolders(conv: Conversation): string[] | undefined {
    const ws = this.runs.get(conv.id)?.ws;
    if (!ws?.folders || ws.isolated) return undefined;
    const roots = rootsOf(ws);
    if (this.lockHolder(roots, conv)) return undefined;
    this.lockDirs(roots, conv);
    return roots;
  }

  /** Take back a message that is still waiting in the queue (it is returned, e.g. to edit it). */
  withdraw(convId: string, messageId: string): ChatMessage {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    const index = conv.queue?.findIndex((m) => m.id === messageId) ?? -1;
    if (index < 0) throw new HttpError(404, t().queuedNotFound);
    const [msg] = conv.queue!.splice(index, 1);
    this.saveQueue(conv);
    removeAttachments(conv.id, attachmentsOf(msg!));
    return msg!;
  }

  /** Record human interaction in `conv`, resetting automation idle-hibernation and consecutive failure counters. */
  private noteHumanInteraction(conv: Conversation): void {
    const s = conv.schedule;
    if (!s || (!s.idleRuns && !s.consecutiveFailures)) return;
    const { idleRuns: _ir, consecutiveFailures: _cf, ...rest } = s;
    conv.schedule = rest;
    this.store.saveSchedule(conv);
    this.emitConversation(conv);
  }

  /**
   * Unified conversation brake gate shared across EVERY automation dispatch mode (`commandOnly`,
   * `newChat`, and in-chat): enforces Stop (`conv.heldByStop`), waiting for the user's answer
   * (`conv.pause`), hand-back (`handedBack(conv.messages)` for automatic triggers), idle hibernation
   * (`shouldHibernateIdle()`), and soft budgets (explicit scopes + rolling-24h autonomous safety net).
   * Returns a `ScheduledSend` refusal when blocked, or `undefined` when clear.
   * When `recordBudget` is false (read-only `scheduledHold()` pre-check), nothing is mutated.
   */
  private scheduleBrake(
    conv: Conversation,
    opts: { act?: Act; byUser?: boolean; recordBudget?: boolean; now?: number },
  ): ScheduledSend | undefined {
    const convId = conv.id;
    const act = opts.act;
    // The user's Stop holds the chat for EVERY automation mode (commandOnly, newChat, and in-chat).
    if (this.outdated(convId, act) || !stopGate(conv.heldByStop !== undefined, this.actorOf(convId, act)).starts) {
      return { result: 'held', reason: stopHeldReason(act) };
    }
    // Waiting for the user's answer (`conv.pause` while not replying) holds EVERY automation mode.
    const replying = this.runs.has(convId) || this.claims.has(convId);
    if (conv.pause && !replying) return { result: 'skipped', reason: t().scheduleWaitsForAnswer };
    // A conversation handed back to the user waits for the user: an automatic trigger (`!byUser`)
    // never resumes it (`goes_on_after_hand_back(OriginScheduled) == False`). Budget hand-backs
    // fall through to the budget check below so the caller sees the budget reason (and raises clear it).
    const backReason = handBackReason(conv.messages);
    if (!opts.byUser && backReason && backReason !== 'budget') {
      return { result: 'skipped', reason: t().scheduleHandedBack };
    }
    // Idle hibernation gate (D3): pause automations after repeated unattended runs with no human
    // interaction over the idle threshold. Independent of budgets (`clearBudgetHandBack()` never clears `'idle'`).
    const s = conv.schedule;
    if (!opts.byUser && s) {
      const lastHuman = conv.messages.findLast(byUser);
      const lastHumanAt = Math.max(lastHuman?.createdAt ?? 0, s.updatedAt, conv.createdAt);
      const now = opts.now ?? this.clock();
      if (shouldHibernateIdle({ idleRuns: s.idleRuns ?? 0, lastHumanAt, now })) {
        const reason = t().scheduleIdleHibernated(s.idleRuns ?? 0, SCHEDULE_LIMITS.idleHibernateDays);
        if (opts.recordBudget) {
          const { nextRunAt: _drop, ...rest } = s;
          conv.schedule = { ...rest, enabled: false };
          this.store.saveSchedule(conv);
          this.handBack(conv, 'idle', reason);
          this.emitStatus(conv.id);
          this.emitConversation(conv);
        }
        return { result: 'skipped', reason };
      }
    }
    // Soft budget hierarchy check (always includes source conversation, project, schedule, and
    // the rolling-24h autonomous safety net) before running any command, opening a new chat,
    // or posting a scheduled message.
    const budgetHit = this.checkBudgetHit(conv, { scheduleSourceId: conv.id, autonomous: true, now: opts.now });
    if (budgetHit) {
      const reason = opts.recordBudget ? this.handleBudgetExceeded(conv, budgetHit) : t().budgetReached(budgetHit);
      return { result: 'skipped', reason };
    }
    if (!opts.byUser && backReason) {
      return { result: 'skipped', reason: t().scheduleHandedBack };
    }
    return undefined;
  }

  /**
   * Why the team could not take a scheduled message now (`sendScheduled` would answer busy or
   * skipped), or undefined when it could: asked before an automation that starts when something
   * happens reads again what it holds for the team, so that a team waiting for the user is not the
   * cause of the same mail being downloaded at every check. Nothing is started or changed.
   */
  scheduledHold(convId: string): string | undefined {
    const conv = this.store.get(convId);
    const s = conv?.schedule;
    if (!conv || !s) return undefined;
    if (this.closing) return t().shuttingDown;
    // Shared conversation brakes (Stop, pause, hand-back, soft budget) hold EVERY automation mode.
    const braked = this.scheduleBrake(conv, { byUser: false, recordBudget: false });
    if (braked && 'reason' in braked) return braked.reason;
    if (s.command && s.commandOnly) return undefined;
    if ((conv.agents.length === 0 && !leadOnlySkills(s.skills)) || pendingPlan(conv.messages)) return t().scheduleNoTeam;
    // Another conversation writing in its folders holds nothing up: the team works in a worktree of its own.
    if (s.newChat) return this.newChatHeld(conv)?.reason;
    const replying = this.runs.has(convId) || this.claims.has(convId);
    // With skills it is never queued: held while the team replies or messages wait, as `deliverScheduled()` does.
    if (s.skills?.length && scheduledSkillSend(replying, Boolean(conv.queue?.length), Boolean(conv.pause)) === 'busy') {
      return t().scheduleSkillBusy;
    }
    if (replying && conv.queue?.some((m) => m.scheduled)) return t().scheduleStillQueued;
    if (this.designing.has(convId) && !conv.settings.autoConfirm) return t().scheduleDesigning;
    if (replying && (conv.queue?.length ?? 0) >= MAX_QUEUE) return t().scheduleQueueFull;
    if (replying) return undefined;
    if (this.isBusy(convId)) return t().scheduleConvBusy;
    return undefined;
  }

  /**
   * The conversation's schedule came due (or the user ran it now): send its message to the team as if
   * the user had, marked `scheduled`. While the team replies it waits in the queue like any message.
   * It is held back (`skipped`) when the team cannot take it: no confirmed team, an agent's question
   * waiting for the user's answer (the message would count as the answer), an earlier scheduled
   * message still waiting for the team, or a full queue. An earlier one left waiting while nothing
   * runs (the team was stopped, or the server restarted) is sent now instead, once. The run it starts
   * refuses approval requests unless the schedule asks. A schedule that opens a new conversation each
   * time sends it there (`sendInNewChat`); `at` is the time it came due, which names that conversation.
   * A time not skipped (sent, queued, failed) ends the note of the times skipped before it, also when it
   * wrote nothing in this chat (a new chat each time).
   */
  async sendScheduled(convId: string, at = Date.now(), opts: ScheduledSendOptions = {}): Promise<ScheduledSend> {
    const sent = await this.trySendScheduled(convId, at, opts);
    if (sent.result !== 'skipped' && sent.result !== 'busy' && sent.result !== 'held') this.skipNotes.delete(convId);
    return sent;
  }

  private async trySendScheduled(convId: string, at: number, opts: ScheduledSendOptions): Promise<ScheduledSend> {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    const s = conv.schedule;
    if (!s) throw new HttpError(404, t().scheduleNotFound);
    // Not lost: sent (or counted as missed) when the server is back.
    if (this.closing) return { result: 'busy', reason: t().shuttingDown };
    // The user's Run once now is their act; an automation's time, event or webhook call is not (`stopGate()`).
    const act = opts.byUser ? this.userAct(convId) : undefined;
    // An event (what one of its triggers found, a webhook's call) goes only while the automation it came for, as it is
    // now, takes it (`eventRefusal()`): the test its call and each retry of its signal pass too. One that says not where
    // it came from goes nowhere.
    if (opts.event !== undefined) {
      const refused = opts.from ? eventRefusal(s, opts.from, { retry: false }) : 'gone';
      if (refused) return { result: 'skipped', reason: t().eventRefused(refused) };
    }
    // Enforce all conversation brakes (Stop, pause, hand-back, idle hibernation, soft budget) BEFORE commandOnly,
    // newChat, or in-chat delivery so no mode can bypass the source conversation's brakes.
    const braked = this.scheduleBrake(conv, { act, byUser: opts.byUser, recordBudget: true, now: at });
    if (braked) return braked;
    // Only its fixed command runs, never the team (needs no team, but still respects the brakes above).
    // A webhook's call, whose body only the team would read, is refused before it gets here (`POST /api/hooks/:id`).
    if (s.command && s.commandOnly) return this.runCommandOnly(conv, s);
    // The current team takes it (a schedule never has the lead agent design a team: nobody may be
    // there to confirm it), so there must be one.
    if ((conv.agents.length === 0 && !leadOnlySkills(s.skills)) || pendingPlan(conv.messages)) {
      // Its first team is being designed, or waits for the user: tried again for a while, not lost.
      const coming = conv.agents.length === 0 && (this.designing.has(convId) || Boolean(pendingPlan(conv.messages)));
      return { result: coming ? 'busy' : 'skipped', reason: t().scheduleNoTeam };
    }
    // Skip before running fixed commands, consuming held events, or creating empty newChat threads if every
    // speaker (or the lead for lead-only built-in skills) is currently paused in Settings → Members.
    if (leadOnlySkills(s.skills)) {
      if (this.isPaused(this.settings.lead.provider)) {
        return { result: 'skipped', reason: t().leadPaused(this.pausedLabel(this.settings.lead.provider)) };
      }
    } else if (conv.agents.length > 0 && activeSpeakers(conv.agents, (p) => this.isPaused(p)).length === 0) {
      return { result: 'skipped', reason: t().allMembersPaused };
    }
    // A schedule that tracks a goal: its runs are followed (`TrackedRun`). Only a time the scheduler sends
    // (`retries`) is tried again: not Run now, nor a webhook's call, whose body a retry would not have.
    const tracking = s.goal
      ? { sourceId: convId, due: at, attempt: opts.attempt ?? 0, retries: Boolean(opts.retries) && opts.event === undefined }
      : undefined;
    // A schedule with a fixed command runs it first (`sendWithCommand()`), but for an event that came with the send.
    if (!s.command || opts.event !== undefined) return this.deliverScheduled(conv, s, at, opts, tracking, undefined, act);
    // One send that runs the command at a time (`sendingFound`).
    if (this.sendingFound.has(convId)) return { result: 'busy', reason: t().scheduleConvBusy };
    this.sendingFound.add(convId);
    try {
      return await this.sendWithCommand(conv, s, s.command, at, opts, tracking, act);
    } finally {
      this.sendingFound.delete(convId);
    }
  }

  /**
   * An automation's send whose fixed command runs first (`trySendScheduled()`, one at a time): the team hears of it only
   * when it found something new or failed, with its output as the message's event; when it found nothing, no model runs.
   * It runs only once its message could go now, and what a run found while the team could not take it (busy, or skipped)
   * is kept with the automation for the next try, never run again for it.
   */
  private async sendWithCommand(
    conv: Conversation,
    s: ConversationSchedule,
    command: string,
    at: number,
    opts: { event?: string; eventSource?: EventSource; attempt?: number; retries?: boolean; signalId?: string },
    tracking: TrackedRun | undefined,
    act: Act | undefined,
  ): Promise<ScheduledSend> {
    const convId = conv.id;
    // Held for this automation and this command only (it may run another now), across a restart too.
    const held = this.store.heldScheduleEvent(convId, s.id, command);
    let found = held ? { event: held.event, eventSource: held.eventSource as EventSource } : undefined;
    if (!found) {
      const blocked = s.newChat ? this.newChatHeld(conv) : this.scheduleBlocked(conv);
      if (blocked) return blocked;
      const ran = await this.runScheduledCommand(conv, command);
      if ('result' in ran) {
        // No message of the schedule follows: what waited in the queue while it ran goes now.
        this.startWhenFree(convId);
        return ran;
      }
      found = { event: ran.event, eventSource: 'command' };
      // Kept before it is sent, as every event is recorded: Harness Relay stopping meanwhile loses nothing the command
      // may have recorded as seen. Kept for this automation alone (`HELD_FOR`): one deleted or made again while the
      // command ran keeps nothing of it, and `deliverScheduled()` sends nothing of it (`automationGone()`).
      this.store.holdScheduleEvent(convId, s.id, command, found);
    }
    const sent = await this.deliverScheduled(conv, s, at, opts, tracking, found, act);
    // Not sent (busy, or skipped by a pause or a full queue, or held by the user's Stop, that came while it ran): what it
    // found waits for the next try, the command having perhaps recorded it as seen; else it went (or could not start,
    // which a note says).
    if (sent.result !== 'busy' && sent.result !== 'skipped' && sent.result !== 'held') this.store.dropScheduleEvent(convId, s.id);
    // Its command ran here, and its message went elsewhere (a new chat) or not at all: the queue goes now.
    if (s.newChat || sent.result !== 'sent') this.startWhenFree(convId);
    return sent;
  }

  /**
   * To whom an automation's message with skills goes (`ConversationSchedule.skills`), as its team is now: one skill
   * to its member alone (`only`, `skill`: a direct run); several to the chat's team, which answers in its mode and
   * rounds as it is (no design at a run), each skill told to the member that uses it (in relay mode each of them
   * starts: `skilledToStart()`). A skill saved for a member stays that member's (the user's pick, or the design's:
   * `applyPlan()` gives a new design's names); one saved for a CLI alone (a new automation's, before its design)
   * goes to the member the design named, else the team's first on its CLI (`assignSkills()`), kept with the
   * automation. Failed when a skill's member has left the team, none is on its CLI, or its member no longer has it
   * (the user picks again).
   */
  private async scheduledSkills(conv: Conversation, s: ConversationSchedule): Promise<ScheduledSkills | ScheduledSend> {
    const plan = conv.messages.findLast((m) => m.plan?.forSchedule && m.plan.status === 'ready' && m.plan.confirmedAt)?.plan;
    const uses = (s.skills ?? []).map((u) => {
      if (u.source === 'builtin' && u.agentId === LEAD_SKILL_AGENT_ID) {
        const lead = this.leadSkillMember();
        return lead.name !== u.agentName || lead.provider !== u.provider ? { ...u, agentName: lead.name, provider: lead.provider } : u;
      }
      if (!u.agentId) return assignSkills([u], conv.agents, plan?.skills)[0]!;
      // Its member renamed, or moved to another CLI (`TeamEditor` keeps its id): still that member's, checked on its CLI now.
      const member = conv.agents.find((a) => a.id === u.agentId);
      return member && (member.name !== u.agentName || member.provider !== u.provider)
        ? { ...u, agentName: member.name, provider: member.provider }
        : u;
    });
    const members = uses.map((u) => (u.unused || !u.agentId ? undefined : this.agentById(conv, u.agentId)));
    const pausedMember = members.find((m) => m && this.isPaused(m.provider));
    if (pausedMember) return { result: 'skipped', reason: t().memberPausedTurn(this.pausedLabel(pausedMember.provider)) };
    const offered = await Promise.all(uses.map((u, i) => (members[i] ? this.offers(conv.settings, members[i], u) : false)));
    const lacking = uses.filter((_, i) => !offered[i]).map((u) => `/${u.name}`);
    if (lacking.length) return { result: 'failed', reason: t().scheduleSkillGone(lacking.join(', ')) };
    if (!isDeepStrictEqual(uses, s.skills)) {
      s.skills = uses;
      this.store.saveSchedule(conv);
    }
    if (uses.length === 1) {
      const [u] = uses as [SkillUse];
      return { only: [members[0]!], skill: { name: u.name, source: u.source, agentId: u.agentId!, agentName: u.agentName! } };
    }
    return { skills: uses };
  }

  /**
   * The skills a new automation sends its message with (`POST /api/schedules`), each checked as a pick in New chat
   * is: one makes its member the chat's team of one (`sole`: no team designed for it), or runs on the configured
   * lead member directly for a built-in skill (`direct: true`); several are the lead member's to give, in the team
   * it designs for the automation (`designForSchedule()`). Refused (409) when one is not in the menu now.
   */
  async newScheduleSkills(
    conv: Conversation,
    reqs: readonly SkillRequest[],
  ): Promise<{ skills: SkillUse[]; sole?: AgentConfig; direct?: boolean }> {
    if (reqs.length === 1) {
      const picked = await this.resolveSkill(conv, reqs[0]!);
      if (!picked || (!picked.sole && picked.agent.id !== LEAD_SKILL_AGENT_ID)) throw new HttpError(409, t().skillUnavailable);
      const { agent, sole, skill } = picked;
      return {
        skills: [{ name: skill.name, source: skill.source, provider: agent.provider, agentId: agent.id, agentName: agent.name }],
        ...(sole ? { sole: agent } : {}),
        direct: true,
      };
    }
    const skills = await this.resolveSkills(conv, reqs);
    if (!skills) throw new HttpError(409, t().skillUnavailable);
    return { skills };
  }

  /**
   * The skills an automation of this chat sends its message with (the schedule form's, `PUT …/schedule`): for the
   * team's members (one saved for a CLI, for the member on it that uses it; a built-in skill for the configured
   * lead member), each checked as a pick is (`resolveSkill()`, `resolveSkills()`); with no team yet, the ones saved
   * for a CLI as they were. Refused (400) when one has no member, and (409) when one is not in its member's menu now.
   */
  async scheduleSkills(conv: Conversation, requested: readonly SkillRequest[]): Promise<SkillUse[]> {
    // A skill saved before its member was known (a new automation's several, given in the lead member's design) is
    // for the member that uses it now (`assignSkills()`).
    const plan = conv.messages.findLast((m) => m.plan?.forSchedule && m.plan.status === 'ready' && m.plan.confirmedAt)?.plan;
    const reqs = requested.map((r): SkillRequest => {
      if (r.agentId || !r.provider) return r;
      if (r.source === 'builtin' && r.provider === this.settings.leadFor('doctor').provider) {
        return { name: r.name, source: 'builtin', agentId: LEAD_SKILL_AGENT_ID };
      }
      const [use] = assignSkills([{ name: r.name, source: r.source, provider: r.provider }], conv.agents, plan?.skills);
      return use?.agentId ? { name: r.name, source: r.source, agentId: use.agentId } : r;
    });
    if (reqs.some((r) => !r.agentId)) {
      // With no team yet (its design waits, failed or was stopped), the skills saved for a CLI stay as they were, for
      // the design to give (`applyPlan()`): the automation can still be changed, or switched off. Nothing new.
      const saved = conv.schedule?.skills ?? [];
      const kept = conv.agents.length
        ? []
        : requested.map((r) =>
            saved.find((u) =>
              u.source === 'builtin' && u.agentId === LEAD_SKILL_AGENT_ID
                ? r.source === 'builtin' &&
                  r.name === u.name &&
                  (r.agentId === LEAD_SKILL_AGENT_ID || (!r.agentId && r.provider === u.provider))
                : !u.agentId && u.name === r.name && u.source === r.source && u.provider === r.provider,
            ),
          );
      if (kept.length && kept.every((u): u is SkillUse => Boolean(u))) return kept;
      throw new HttpError(400, t().scheduleSkillsNeedMembers);
    }
    if (reqs.length > 1) {
      const skills = await this.resolveSkills(conv, reqs);
      if (!skills) throw new HttpError(409, t().skillUnavailable);
      return skills;
    }
    const picked = await this.resolveSkill(conv, reqs[0]!);
    if (!picked) throw new HttpError(409, t().skillUnavailable);
    const { agent, skill } = picked;
    return [{ name: skill.name, source: skill.source, provider: agent.provider, agentId: agent.id, agentName: agent.name }];
  }

  /**
   * Why an automation that opens a new chat each time waits now, or undefined: only while the lead member designs the
   * team for its several skills, which its chat would copy as it was before (`newChatSkillSend()`).
   */
  private newChatHeld(conv: Conversation): { result: 'busy'; reason: string } | undefined {
    const several = conv.schedule?.skills?.length ?? 0;
    return newChatSkillSend(several, this.designing.has(conv.id)) === 'busy'
      ? { result: 'busy', reason: t().scheduleDesigning }
      : undefined;
  }

  /**
   * Why a schedule's message could not go to this conversation's team now (its own chat's: a new chat
   * each time can but while its skills' team is designed, `newChatHeld()`), or undefined when it could: the checks `deliverScheduled()` makes, asked
   * before a fixed command runs for it.
   */
  private scheduleBlocked(conv: Conversation): ScheduledSend | undefined {
    const replying = this.runs.has(conv.id) || this.claims.has(conv.id);
    const queues = this.scheduledQueues(conv);
    if (conv.pause && !replying) return { result: 'skipped', reason: t().scheduleWaitsForAnswer };
    if (conv.schedule?.skills?.length && scheduledSkillSend(queues, Boolean(conv.queue?.length), false) === 'busy') {
      return { result: 'busy', reason: t().scheduleSkillBusy };
    }
    if (Boolean(conv.queue?.some((m) => m.scheduled)) && queues) return { result: 'skipped', reason: t().scheduleStillQueued };
    if (this.designing.has(conv.id) && !conv.settings.autoConfirm) return { result: 'busy', reason: t().scheduleDesigning };
    if (queues && (conv.queue?.length ?? 0) >= MAX_QUEUE) return { result: 'skipped', reason: t().scheduleQueueFull };
    if (!queues && this.isBusy(conv.id)) return { result: 'busy', reason: t().scheduleConvBusy };
    return undefined;
  }

  /**
   * Whether an automation's message waits in the queue rather than starting a run: while the team replies (or a run is
   * set up), as any message does. (One the user's Stop holds back never gets here: `trySendScheduled()`.)
   */
  private scheduledQueues(conv: Conversation): boolean {
    return this.runs.has(conv.id) || this.claims.has(conv.id);
  }

  /**
   * Why an automation's message no longer goes, sent for the automation `id` (`ConversationSchedule.id`) its send began
   * with: the chat has no automation now (`gone`), or another one, made again after it was deleted (`remade`); what it
   * found is not the new one's. Asked after each wait of its send and as it is posted (`startScheduledMessage()`).
   */
  private automationGone(convId: string, id: string | undefined): EventRefusal | undefined {
    const now = this.store.get(convId)?.schedule;
    return !now ? 'gone' : now.id !== id ? 'remade' : undefined;
  }

  /** A schedule's message sent (or queued), with what its fixed command found when it has one. */
  private async deliverScheduled(
    conv: Conversation,
    s: ConversationSchedule,
    at: number,
    opts: { event?: string; eventSource?: EventSource; attempt?: number; retries?: boolean; signalId?: string },
    tracking: TrackedRun | undefined,
    found: { event: string; eventSource: EventSource } | undefined,
    act: Act | undefined,
  ): Promise<ScheduledSend> {
    const convId = conv.id;
    const event = found
      ? found
      : opts.event !== undefined
        ? { event: opts.event, ...(opts.eventSource ? { eventSource: opts.eventSource } : {}) }
        : {};
    // Its skills: to whom it goes (checked first: a member may have left, or lost the skill).
    const skilled = s.skills?.length ? await this.scheduledSkills(conv, s) : undefined;
    if (skilled && 'result' in skilled) return skilled;
    // Deleted or made again while its skills were looked up: never sent as the new one's.
    const gone = this.automationGone(convId, s.id);
    if (gone) return { result: 'skipped', reason: t().eventRefused(gone) };
    // Re-check all source conversation brakes after any await (fixed command execution or skill lookup):
    // Stop, pause, hand-back, idle hibernation, or budget could have engaged meanwhile.
    const brakedAfterWait = this.scheduleBrake(conv, { act, byUser: Boolean(act), recordBudget: true, now: at });
    if (brakedAfterWait) return brakedAfterWait;
    // What started it (`DurableRunOrigin`), and the signal that did, on the run it starts (`start()`).
    const started = {
      origin: (opts.event !== undefined
        ? opts.eventSource
          ? 'event'
          : 'webhook'
        : opts.retries
          ? 'schedule'
          : 'manual_schedule') satisfies DurableRunOrigin as DurableRunOrigin,
      ...(opts.signalId ? { signalId: opts.signalId } : {}),
    };
    if (s.newChat) return this.newChatHeld(conv) ?? this.sendInNewChat(conv, s, at, event, started, tracking, skilled);
    const replying = this.runs.has(convId) || this.claims.has(convId);
    // Waits in the queue while the team replies.
    const queues = this.scheduledQueues(conv);
    if (skilled) {
      const go = scheduledSkillSend(queues, Boolean(conv.queue?.length), Boolean(conv.pause));
      if (go === 'skipped') return { result: 'skipped', reason: t().scheduleWaitsForAnswer };
      if (go === 'busy') return { result: 'busy', reason: t().scheduleSkillBusy };
    }
    // A run being set up may be the user's answer: the message then waits for its next turn instead.
    if (conv.pause && !replying) return { result: 'skipped', reason: t().scheduleWaitsForAnswer };
    const waiting = Boolean(conv.queue?.some((m) => m.scheduled));
    if (waiting && queues) return { result: 'skipped', reason: t().scheduleStillQueued };
    // The lead agent designs a team that will wait for the user's confirmation: queued now, the
    // message would go into that question and wait with it. Tried again a little later instead, as
    // for any busy moment.
    if (this.designing.has(convId) && !conv.settings.autoConfirm) return { result: 'busy', reason: t().scheduleDesigning };
    if (queues && (conv.queue?.length ?? 0) >= MAX_QUEUE) return { result: 'skipped', reason: t().scheduleQueueFull };
    try {
      if (queues) {
        this.enqueue(conv, s.text, undefined, { scheduled: true, event, tracked: tracking, ...(act ? { act } : {}) });
        return { result: 'queued' };
      }
      // A settings change or an apply holds the conversation for a moment.
      if (this.isBusy(convId)) return { result: 'busy', reason: t().scheduleConvBusy };
      // Another conversation writing in its folder holds nothing up: the team then works in its own worktree.
      // An earlier scheduled message left waiting goes out now instead; a webhook's body, or what the schedule's
      // fixed command found, still goes, in a message of its own.
      const own = !waiting || opts.event !== undefined || found !== undefined;
      await this.startScheduledMessage(conv, conv.id, s.id, own ? s.text : '', {
        act,
        queue: true,
        scheduledQueueOnly: Boolean(checksHold(conv.messages)),
        keepTeam: true,
        scheduled: own,
        ...(own ? event : {}),
        refuseApprovals: s.approvals !== 'ask',
        ...(tracking ? { tracking } : {}),
        ...started,
        ...skilled,
      });
      return { result: 'sent' };
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) throw err;
      return sendFailure(err, act);
    }
  }

  /**
   * A schedule's fixed command did not run, its code having changed since it was pinned: the chat's note
   * says so with the approval it waits for (a `command-changed` card), and the scheduler adds none. While
   * the chat's latest message is such a note of this command still waiting, no other is written: an hourly
   * automation leaves one note until the user approves, not one an hour.
   */
  private changedNote(conv: Conversation, cmd: FixedCommand, run: FixedCommandRun): ScheduledSend {
    const changed = run.changed?.length ? run.changed : ['.'];
    const waiting = conv.messages.at(-1)?.parts.some((p) => p.type === 'command-changed' && p.commandId === cmd.id && !p.approved);
    if (!waiting)
      this.systemNote(conv, t().handoffs.scheduleChangedNote(cmd.name), [
        { type: 'command-changed', commandId: cmd.id, name: cmd.name, changed: changed.slice(0, 50) },
      ]);
    return { result: 'failed', reason: t().handoffs.runLine(run), noted: true };
  }

  /**
   * A schedule that only runs its fixed command (`commandOnly`): it runs as its time came, whatever the team
   * is doing (a question waiting for the user, a run under way, no team at all), but not while a run
   * writes in its folder (`busy`, tried again). Nothing goes to the team and no model runs: what it found
   * (`FIXED_COMMAND_NEWS`) or how it failed is a note in the chat with its output, its secrets masked.
   */
  private async runCommandOnly(conv: Conversation, s: ConversationSchedule): Promise<ScheduledSend> {
    const cmd = this.settings.handoffs.command(s.command!);
    if (!cmd || cmd.folder !== this.handoffFolder(conv)) return { result: 'failed', reason: t().handoffs.commandNotFound };
    if (this.commandRuns.has(cmd.id)) return { result: 'busy', reason: t().handoffs.commandRunning };
    if (this.writingIn(conv.id, cmd.folder)) return { result: 'busy', reason: t().handoffs.folderBusy };
    const run = await this.trackCommand(this.executeCommand(conv, cmd, 'schedule', {}));
    // Its folder let go: what waits in the queue goes now, when nothing else holds the chat.
    this.startWhenFree(conv.id);
    const now = this.store.get(conv.id) ?? conv;
    if (run.stopped) return { result: 'skipped', reason: t().handoffs.commandStopped(cmd.name) };
    switch (run.status) {
      case 'passed':
        // Reset repeat-failure dedupe on command recovery.
        this.store.saveAlertDedupe(now.id, 'command', undefined);
        // It ended with 0, but the sandbox refused it hosts: what it was to do may not have been done.
        if (refusedHostsToTell(run).length) this.systemNote(now, t().handoffs.scheduleRunNote(cmd.name, run));
        return { result: 'ran' };
      case 'news':
        this.store.saveAlertDedupe(now.id, 'command', undefined);
        this.systemNote(now, t().handoffs.scheduleRunNote(cmd.name, run));
        this.onCommandOnly?.({
          convId: now.id,
          convTitle: now.title,
          status: 'news',
          commandName: cmd.name,
          detail: run.output?.trim().slice(0, 200) || t().handoffs.runLine(run),
        });
        return { result: 'noted' };
      case 'changed': {
        const res = this.changedNote(now, cmd, run);
        this.onCommandOnly?.({
          convId: now.id,
          convTitle: now.title,
          status: 'changed',
          commandName: cmd.name,
          detail: 'reason' in res ? res.reason : undefined,
        });
        return res;
      }
      default: {
        const line = t().handoffs.runLine(run);
        this.systemNote(now, t().handoffs.scheduleRunNote(cmd.name, run));
        let shouldAlert = true;
        if (this.settings.quietRuns) {
          const key = failureKey({ channel: 'command', source: cmd.name, text: line });
          const step = repeatFailureStep(this.store.alertDedupe(now.id, 'command'), key, this.clock());
          this.store.saveAlertDedupe(now.id, 'command', step.next);
          shouldAlert = step.alert;
        }
        if (shouldAlert) {
          this.onCommandOnly?.({
            convId: now.id,
            convTitle: now.title,
            status: 'failed',
            commandName: cmd.name,
            detail: line,
          });
        }
        return { result: 'failed', reason: line, noted: true };
      }
    }
  }

  /**
   * A schedule's fixed command, run as its time came: nothing for the team (`ran`), a reason it could
   * not (`failed`: gone, or its code changed and waits for the user's approval; `busy`: a run of it is
   * under way), or the event its message takes: what it found, or how it failed, with its output masked.
   */
  private async runScheduledCommand(conv: Conversation, id: string): Promise<ScheduledSend | { event: string }> {
    const cmd = this.settings.handoffs.command(id);
    if (!cmd || cmd.folder !== this.handoffFolder(conv)) return { result: 'failed', reason: t().handoffs.commandNotFound };
    if (this.commandRuns.has(cmd.id)) return { result: 'busy', reason: t().handoffs.commandRunning };
    // Its own team (or another chat) writing in the folder: tried again a little later, as for any busy moment.
    if (this.writingIn(conv.id, cmd.folder)) return { result: 'busy', reason: t().handoffs.folderBusy };
    const run = await this.trackCommand(this.executeCommand(conv, cmd, 'schedule', {}));
    // Stopped (Stop, the command removed, the server stopping): this time is skipped, never sent to the team.
    if (run.stopped) return { result: 'skipped', reason: t().handoffs.commandStopped(cmd.name) };
    if (run.status === 'passed') {
      // It ended with 0, but the sandbox refused it hosts: what it was to do may not have been done.
      if (refusedHostsToTell(run).length) this.systemNote(this.store.get(conv.id) ?? conv, t().handoffs.scheduleRunNote(cmd.name, run));
      return { result: 'ran' };
    }
    if (run.status === 'changed') return this.changedNote(conv, cmd, run);
    const what =
      run.status === 'news'
        ? `found something new (exit code ${FIXED_COMMAND_NEWS})`
        : run.status === 'failed'
          ? `failed (exit code ${run.exitCode ?? '?'})${run.reason ? `: ${run.reason.replace(/[.。]$/, '')}` : ''}`
          : `could not run${run.reason ? `: ${run.reason.replace(/[.。]$/, '')}` : ''}`;
    const refused = refusedHostsToTell(run);
    const hosts = refused.length
      ? ` The sandbox refused the hosts it tried to reach, which are not among its hosts: ${refused.join(', ')}.`
      : '';
    return {
      event: `The fixed command "${cmd.name}" (${cmd.run}) ${what}.${hosts}${run.output ? `\n\nIts output, secrets masked:\n${run.output}` : ''}`,
    };
  }

  private async startScheduledMessage(
    conv: Conversation,
    sourceId: string,
    automation: string | undefined,
    text: string,
    options: StartOptions,
  ): Promise<void> {
    // An older queued message already owns its files; only a newly posted one needs copies.
    const files = options.scheduled ? writeAttachments(conv.id, this.store.scheduleFileData(sourceId)) : [];
    try {
      await this.start(conv, text, {
        ...options,
        files,
        // As it is posted, after every wait of its start: still the automation it was sent for (`automationGone()`).
        beforePost: () => {
          const gone = this.automationGone(sourceId, automation);
          if (gone) throw new HttpError(409, t().eventRefused(gone), AUTOMATION_CHANGED);
          options.beforePost?.();
        },
      });
    } catch (err) {
      removeAttachments(conv.id, files);
      throw err;
    }
  }

  /**
   * A chat that explores a suggestion (`Suggestions.explore`): new, named after its topic, with auto team
   * (the lead agent designs the team at once, no confirmation), read-only, in the folder of the chats it came
   * from when it is still there, else the default ones; a note says why it was suggested, then the
   * suggestion's prompt goes as the user's message, marked as the lead agent's (`suggested`: the review of
   * approvals never takes it for the user's words). Explored without asking (`auto`), it runs on "Approve for
   * me" (Edit, the lead agent reviewing what would need the user's approval first, pushing and publishing
   * always asked) in the folder it came from, its team in a worktree of its own (`exploresSuggestion()`: it
   * never takes the folder from the user's own chats, and its changes reach it only once applied); with no
   * folder of its own (one an outside session suggested, or one gone since), or one where edit mode is refused
   * (`relayFolderRefusal()`), read-only with whatever would need the user's approval refused. A second note
   * says which. A chat whose run could not start is removed again. Returns its id.
   */
  async startExploration(s: Suggestion, auto: boolean): Promise<string> {
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    const own = s.cwd && isDirectory(s.cwd) ? { cwd: s.cwd, extraCwds: [] } : undefined;
    const where = { cwd: this.settings.defaultCwd, extraCwds: this.settings.defaultExtraCwds };
    const base = { autoTeam: true, autoConfirm: true, ...own };
    const edits = auto && own !== undefined;
    // Explored without asking (`auto`): NEVER uses Approve-for-me (`approvals: 'auto'`), since nobody is watching;
    // edits stay isolated in the team's own worktree with `approvals: 'deny'` (refusing anything needing approval),
    // and fall back to read-only when there is no editable folder of its own or edit mode is refused there.
    let settings = validateSettings(
      { ...base, ...(edits ? { permission: 'edit' as const, approvals: 'deny' as const } : { permission: 'read-only' as const }) },
      where,
    );
    const readOnly = auto && (!edits || relayFolderRefusal(settings, agentFolderOptions(this.settings)) !== undefined);
    if (readOnly) settings = validateSettings({ ...base, permission: 'read-only', approvals: 'deny' }, where);
    const now = Date.now();
    const chat: Conversation = {
      id: randomUUID(),
      title: s.topic.slice(0, 200),
      createdAt: now,
      updatedAt: now,
      agents: [],
      settings,
      messages: [],
      agentState: {},
      worktrees: {},
    };
    this.store.create(chat);
    try {
      this.systemNote(chat, t().suggestions.chatNote(s.why));
      if (auto) this.systemNote(chat, readOnly ? t().suggestions.autoNoteReadOnly : t().suggestions.autoNote);
      await this.send(chat.id, s.prompt, undefined, false, undefined, {
        openingSource: 'exploration',
        ...(auto ? { by: 'relay' as const, refuseApprovals: true } : {}),
      });
    } catch (err) {
      if (!this.runs.has(chat.id)) this.store.delete(chat.id);
      throw err;
    }
    return chat.id;
  }

  /** Reserves a chat's own directory under `data/worktrees/` so sibling runs can deny it before its first write turn. */
  private ensureWorktreeSlot(convId: string): void {
    mkdirSync(join(DATA_DIR, 'worktrees', convId), { recursive: true, mode: 0o700 });
  }

  /**
   * Moves a conversation family to `groupId` (`null`: Chats). When entering a project with a folder (`root`),
   * prepares every moving chat's worktree and copies its files FIRST so any failure (e.g. 413 copy limit)
   * leaves the database group, prior project metadata, and every chat's settings untouched.
   */
  async moveFamilyToProject(convId: string, groupId: string | null, root?: string): Promise<void> {
    const family = this.store.family(convId);
    this.checkFamilyMove(family);
    if (!root) {
      this.store.moveToGroup(convId, groupId);
      return;
    }
    const moving = family.filter((id) => {
      const s = this.store.get(id)?.settings;
      return Boolean(s && (!sameFolder(s.cwd, root) || s.extraCwds?.length));
    });
    if (moving.some((id) => this.isBusy(id) || this.isRunning(id))) throw new HttpError(409, t().projectBusyMove);
    // Reserve every moving chat for the full async preparation + commit window so no run, settings change,
    // or deletion can interleave between copying files and committing the group move.
    const releases = moving.map((id) => this.reserve(id));
    const prepared: ProjectFolderImport[] = [];
    try {
      for (const id of moving) {
        const conv = this.store.get(id);
        if (conv) prepared.push(await this.prepareProjectImport(conv, root, conv.settings.cwd));
      }
      if (moving.some((id) => this.isRunning(id) || this.deleting.has(id) || !this.store.get(id))) {
        throw new HttpError(409, t().projectBusyMove);
      }
      this.checkFamilyMove(this.store.family(convId), moving);
      for (const id of family) this.ensureWorktreeSlot(id);
      this.store.putProjectFolders(root, prepared, { id: convId, groupId });
    } catch (err) {
      const failures: unknown[] = [];
      for (const p of prepared.reverse()) {
        try {
          await this.finishProjectImport(p, false);
        } catch (failure) {
          failures.push(failure);
        }
      }
      if (failures.length) throw new AggregateError([err, ...failures], 'The project move could not be rolled back completely');
      throw err;
    } finally {
      for (const release of releases) release();
    }
    for (const p of prepared) {
      await this.finishProjectImport(p, true).catch((err: unknown) =>
        console.warn('[project] Could not remove a completed import backup', err),
      );
      this.emitConversation(p.conv);
    }
  }

  /**
   * Puts a chat of a project that has a folder to work in it (docs/architecture.md, "Project folders"): the
   * project's folder becomes its only working directory, where its team never writes: it works
   * in its own worktree of it (`TEAM_WORKTREE`, made before its first turn that writes), which it shares back
   * (`shareWork()`). `copyFrom`: a folder whose work it brings along (a chat moving in: its old folder, whose
   * files git does not ignore are copied, the old folder not changed; a branch: the worktree of the chat it was
   * branched from), copied into that worktree, made now from the project as it is (also for a branch that works
   * in the project's folder already). Returns whether its working directory changed.
   */
  async giveProjectFolder(convId: string, root: string, copyFrom?: string): Promise<boolean> {
    const conv = this.store.get(convId);
    if (!conv) return false;
    this.ensureWorktreeSlot(conv.id);
    const moves = conv.settings.cwd !== root || Boolean(conv.settings.extraCwds?.length);
    const p = await this.prepareProjectImport(conv, root, copyFrom);
    try {
      this.store.putProjectFolders(root, [p]);
    } catch (err) {
      await this.finishProjectImport(p, false);
      throw err;
    }
    await this.finishProjectImport(p, true).catch((err: unknown) =>
      console.warn('[project] Could not remove a completed import backup', err),
    );
    if (moves || p.worktree) this.emitConversation(conv);
    return moves;
  }

  /** The team's own worktree of the project's folder a chat works in, when it has one not to be made again. */
  private projectWorktree(conv: Conversation, root: string): AgentWorktree | undefined {
    return conv.worktrees[TEAM_WORKTREE]?.find((w) => w.root === root && !w.needsReset && existsSync(w.path));
  }

  /** Prepare only this destination, leaving a stale checkout and all unrelated roots intact until commit. */
  private async prepareProjectImport(conv: Conversation, root: string, from?: string): Promise<ProjectFolderImport> {
    const p: ProjectFolderImport = { conv, copied: false };
    if (!from || !existsSync(from) || sameFolder(from, root)) return p;
    let wt = this.projectWorktree(conv, root);
    try {
      if (!wt) {
        p.previous = conv.worktrees[TEAM_WORKTREE]?.find((w) => w.root === root);
        const hash = createHash('sha256').update(root).digest('hex').slice(0, 8);
        let place = this.teamPlace(conv, hash, root);
        if (p.previous || existsSync(place.path)) {
          const suffix = randomUUID();
          place = this.teamPlace(conv, hash + '-' + suffix, root);
          place.branch += '-' + suffix;
        }
        const base = (await projectHead(root, this.snapshotExcludes())).commit;
        wt = p.worktree = { root, ...place, base, needsReset: false };
        await createWorktree(root, wt.path, wt.branch, base, true);
      }
      p.files = await importChatFiles(from, wt.path, [wt.path, root]);
      p.copied = p.files.count > 0;
      return p;
    } catch (err) {
      await this.finishProjectImport(p, false);
      throw err;
    }
  }

  private async finishProjectImport(p: ProjectFolderImport, committed: boolean): Promise<void> {
    if (committed) p.files?.commit();
    else p.files?.rollback();
    const gone = committed ? p.previous : p.worktree;
    if (gone) {
      await removeWorktree(gone.root, gone.path, gone.branch);
      if (basename(dirname(gone.path)).startsWith(`${TEAM_WORKTREE}-`)) rmSync(dirname(gone.path), { recursive: true, force: true });
    }
  }

  /** Each conversation's last notice of each kind its turns gave, and the reply that gave it (`tellOnce()`). */
  private told = new Map<string, Map<string, { text: string; messageId: string }>>();

  /**
   * A notice a turn gives (in `msg`) only when it changed since the conversation's last one of its kind (none: it
   * went), or when the reply that gave that one is gone (a retry, or a message edited and sent again, removed it).
   * `alike`: kinds whose last notice, word for word and still there, counts as this one told.
   */
  private tellOnce(
    conv: Conversation,
    msg: ChatMessage,
    kind: string,
    text: string | undefined,
    notice: (text: string) => void,
    alike: readonly string[] = [],
  ): void {
    let mine = this.told.get(conv.id);
    if (text === undefined) {
      mine?.delete(kind);
      return;
    }
    const there = (told?: { text: string; messageId: string }) => told?.text === text && conv.messages.some((m) => m.id === told.messageId);
    if (there(mine?.get(kind))) return;
    const twin = alike.map((k) => mine?.get(k)).find(there);
    if (!mine) this.told.set(conv.id, (mine = new Map()));
    mine.set(kind, twin ?? { text, messageId: msg.id });
    if (!twin) notice(text);
  }

  /**
   * What a member's run may not read, beyond what every run may not (`agentProtectedReads()`): the other
   * conversations' worktrees (the other chats of a project work in theirs), and in its own project's folder the
   * files whose names say they hold secrets, at any depth (`secretScan()`), at most as many as a run's sandbox is
   * told (`PROTECTED_PATHS.secrets`, `coverAll()`). `whole`: the folders kept from it whole in place of what they
   * hold (not read, or holding paths no sandbox can be told one by one), for the user to be told. `literal`: for a
   * run in Harness Relay's own sandbox, which takes every path as a name (`relaySandboxConfig()`), so that a secret
   * file under a folder whose name a rule would read as a pattern (`[projectId]`) is kept from it alone.
   */
  private async projectDenials(conv: Conversation, literal: boolean): Promise<{ paths: string[]; whole: Unseen }> {
    const own = Object.values(conv.worktrees ?? {})
      .flat()
      .map((w) => w.path);
    const holds = (dir: string, path: string) => path === dir || path.startsWith(dir + sep);
    const worktrees = join(DATA_DIR, 'worktrees');
    const group = this.store.taskGroupOf(conv.id);
    const root = group?.task?.root;
    // Reserve sibling project threads' worktree directories (including other projects sharing the same folder)
    // now so sandboxes deny them even before their first write turn.
    if (group && root) {
      for (const g of this.store.listGroups()) {
        if (!g.task?.root || !sameFolder(g.task.root, root)) continue;
        for (const th of this.store.taskThreads(g.id)) {
          if (th.id !== conv.id) this.ensureWorktreeSlot(th.id);
        }
      }
    }
    let theirs: string[] = [];
    try {
      theirs = readdirSync(worktrees)
        .filter((d) => d !== conv.id)
        .map((d) => join(worktrees, d))
        .filter((d) => !own.some((p) => holds(d, p)));
    } catch {
      // No worktrees yet.
    }
    if (!root) return { paths: theirs, whole: unseen([], { paths: [], folded: [] }) };
    const legacy = Object.values(conv.worktrees ?? {})
      .flat()
      .filter((w) => w.root === root && !isolatedProjectCheckout(root, w.path));
    // Its working directory is the project's folder alone (`giveProjectFolder()`): the walks of it and of old checkouts.
    const scans = await Promise.all([secretScan(root), ...legacy.map((w) => secretScan(w.path, true))]);
    const roots = [root, ...legacy.map((w) => w.path)];
    const fixed = [...theirs, ...projectGitPaths(root), ...legacy.map((w) => join(w.path, '.git'))];
    // One budget for them all, the other chats' folders and the project's git folders counted first: a run's sandbox
    // is told so many paths at most. (At worst the project's folder whole, which the team, in its own worktree, never
    // reads, and the user is told.)
    const max = protectedPathsMax().secrets;
    const used = costOf(root, fixed);
    const cover = await coverAll(
      scans.map((scan, i) => ({ root: resolve(roots[i]!), paths: secretScanPaths(scan), names: literal })),
      {
        paths: Math.max(1, max.paths - used.paths),
        nodes: Math.max(1, max.nodes - used.nodes),
        bytes: Math.max(Buffer.byteLength(root), max.bytes - used.bytes),
      },
    );
    return { paths: [...fixed, ...cover.paths], whole: unseen(scans, cover) };
  }

  /** Includes queued shares. SQLite membership and the project board must outlive every Git update and its result. */
  private sharing = new Set<{ groupId: string; convId: string }>();

  private checkFamilyMove(family: string[], ownReservations: readonly string[] = []): void {
    if ([...this.sharing].some((share) => family.includes(share.convId))) throw new HttpError(409, t().projectSharing);
    if (family.some((id) => this.reserved.has(id) && !ownReservations.includes(id))) throw new HttpError(409, t().projectMovePending);
  }

  /** One share or bringing in at a time in each project's folder (by its root): their git commands and its files. */
  private projectLocks = new Map<string, Promise<unknown>>();

  private inProject<T>(root: string, run: () => Promise<T>): Promise<T> {
    const key = foldCase(realOf(root));
    const before = this.projectLocks.get(key) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(run);
    this.projectLocks.set(key, next);
    const release = () => {
      if (this.projectLocks.get(key) === next) this.projectLocks.delete(key);
    };
    void next.then(release, release);
    return next;
  }

  /**
   * Shares what a chat's team changed in its worktree of the project's folder (docs/architecture.md, "Project
   * folders"): its files recorded on its branch (`commitWorktree()`), the change since the project's snapshot the
   * worktree is based on checked (a file whose name says it holds secrets, a line holding a key in its maker's
   * format or a value the chat knows is secret, unless the user said to share anyway: `force`; then the project's
   * changes since, by `checkPatch()`), applied to the project's folder (with its lock: never while another
   * conversation writes there), which is then recorded; the other chats' changes come back into the worktree
   * (`applyOnto()`), after which it is based on the project as it is, and a project message tells the other
   * chats. `by`: the agent that wrote `<task-share>`, or the user (the board, a reply's Apply). Never applies
   * anything partly.
   */
  async shareWork(
    convId: string,
    summary: string,
    by?: AgentConfig,
    options: boolean | ShareWorkOptions = false,
    signal?: AbortSignal,
    turn?: { permission?: Permission; unattended?: string; refuseApprovals?: boolean },
  ): Promise<Extract<TaskPartAction, { kind: 'share' }>> {
    const opts: ShareWorkOptions = typeof options === 'boolean' ? { force: options } : options;
    const conv = this.store.get(convId);
    const group = this.store.taskGroupOf(convId);
    const root = conv ? projectFolderOf(this.store, conv) : undefined;
    const said = async () => {
      const known = conv ? await this.threadSecrets(conv, by) : [];
      const blanked = redactValues(redactKeyFormats(summary.trim()).text, known).text;
      const result = (r: Omit<Extract<TaskPartAction, { kind: 'share' }>, 'kind' | 'text'>) => ({
        kind: 'share' as const,
        text: blanked,
        ...r,
      });
      return { known, blanked, result };
    };
    if (!conv || !group || !root) return (await said()).result({ status: 'skipped', reason: 'no-folder' });
    if (by && (turn?.permission === 'read-only' || !sharesWithProject(this.store, conv, by))) {
      return (await said()).result({
        status: 'refused',
        reason: 'failed',
        detail: 'Read-only member cannot share changes into the project folder.',
      });
    }
    // Whole: its summary goes to the other tasks as a project message, so one longer, as written, than a message holds
    // shares nothing rather than go cut.
    const written = summary.trim().length;
    if (written > TASK_LIMITS.messageChars) return (await said()).result({ status: 'refused', reason: 'too-long', chars: written });
    if (this.deletingProjects.has(group.id)) throw new HttpError(409, t().projectBeingDeleted);
    // Counted before anything is awaited: from the call on, the project is not removed nor the chat moved under it.
    const share = { groupId: group.id, convId };
    this.sharing.add(share);
    const runShare = async () => {
      const { known, blanked, result } = await said();
      return await this.inProject(root, async () => {
        const current = this.store.taskGroupOf(convId);
        if (current?.id !== group.id || current.task.root !== root) return result({ status: 'skipped', reason: 'no-folder' });
        const done = await this.shareInProject(conv, group, root, blanked, known, result, by, opts, signal, turn);
        if (done.status === 'shared' || done.reason === 'nothing') this.store.setTaskUnshared(convId, false);
        return done;
      });
    };
    const work = runShare();
    if (!signal) this.checkWork.add(work);
    let done: Extract<TaskPartAction, { kind: 'share' }>;
    try {
      done = await work;
    } finally {
      if (!signal) this.checkWork.delete(work);
      this.sharing.delete(share);
    }
    // Once unshared changes are cleared (shared or nothing left), clear any unshared warning on an active
    // task-review note and settle a task-unshared gate so waiting downstream tasks can launch on the fresh files.
    if (done.status === 'shared' || done.reason === 'nothing') {
      this.clearReviewUnshared(conv);
      this.settleHandBack(conv, 'task-unshared');
    }
    return done;
  }

  /** `shareWork()` in the project's folder, its other writers held off. */
  private async shareInProject(
    conv: Conversation,
    group: { id: string },
    root: string,
    blanked: string,
    known: string[],
    result: (r: Omit<Extract<TaskPartAction, { kind: 'share' }>, 'kind' | 'text'>) => Extract<TaskPartAction, { kind: 'share' }>,
    by: AgentConfig | undefined,
    opts: ShareWorkOptions,
    signal?: AbortSignal,
    turn?: { permission?: Permission; unattended?: string; refuseApprovals?: boolean },
  ): Promise<Extract<TaskPartAction, { kind: 'share' }>> {
    const convId = conv.id;
    const byUser = !by;
    // Its team never wrote there (or its work was dropped): nothing of its own to share.
    const wt = this.projectWorktree(conv, root);
    if (!wt) return result({ status: 'skipped', reason: 'nothing' });
    await commitWorktree(root, wt.path, wt.branch, blanked || 'Shared with the project');
    const tip = await worktreeHead(root, wt.branch);
    const changed = await diffFiles(root, wt.base, tip);
    const files = changed.map((f) => f.path);
    if (!changed.length) return result({ status: 'skipped', reason: 'nothing' });
    // Secret scan: only an explicit user override (`force`) bypasses it, never an agent `<task-share>`.
    if (!resolveShareOverrides(byUser, opts, false).force) {
      const found = await secretsInChange(root, wt.base, tip, changed, known);
      if (found.length) return result({ status: 'refused', reason: 'secret', files, detail: found.join('\n') });
    }
    // The project's folder is written: never while something else writes in it (a conversation outside the project,
    // or this one's own write there: an action approved in a read-only turn, a member's parallel result applied).
    const taken = this.dirLocks.get(root) === conv.id ? { title: conv.title } : this.lockHolder([root], conv);
    if (taken) return result({ status: 'refused', reason: 'busy', files, detail: taken.title });
    this.lockDirs([root], conv);
    let card: ChatMessage | undefined;
    try {
      let patch;
      try {
        patch = await checkPatch(root, wt.base, tip);
      } catch (err) {
        if (err instanceof HttpError && err.status === 409)
          return result({ status: 'refused', reason: 'conflict', files, detail: err.message });
        throw err;
      }
      if (!patch) return result({ status: 'skipped', reason: 'nothing' });
      // Pre-share team checks (`share_precheck_result` in `bend/projects.bend`): evaluate configured checks on an
      // isolated candidate merged copy (`rootSnap` + `patch`) BEFORE writing to the project root, bound to the exact
      // candidate version (`<rootTree>:<tip>:<checksDigest>`). Only an explicit user override bound to the latest
      // non-stale `when: 'share'` check card for this exact candidate and check configuration may skip.
      if (hasApplyChecks(conv.settings.checks)) {
        const rootSnap = await snapshot(root, this.snapshotExcludes());
        const checksDigest = createHash('sha256')
          .update(JSON.stringify(conv.settings.checks ?? null))
          .digest('hex')
          .slice(0, 16);
        const shareVersion = `${rootSnap.tree}:${tip}:${checksDigest}`;
        const of = { agentId: TEAM_WORKTREE, name: t().teamName, heads: shareVersion };
        const latest = latestChecks(conv.messages);
        const mine =
          latest?.checks?.when === 'share' &&
          !latest.checks.stale &&
          latest.checks.applyOf?.agentId === TEAM_WORKTREE &&
          latest.checks.applyOf.heads === shareVersion &&
          !latest.checks.applied
            ? latest
            : undefined;
        const eff = resolveShareOverrides(byUser, opts, Boolean(mine));
        if (eff.skipChecks) {
          card = mine;
        } else {
          const ownAbort = signal ? undefined : new AbortController();
          const checkSignal = signal ?? ownAbort!.signal;
          if (ownAbort) {
            this.checking.set(convId, ownAbort);
            this.emitStatus(convId);
          }
          try {
            card = await this.checkBeforeShare(
              conv,
              root,
              rootSnap.commit,
              of,
              patch,
              wt.base,
              tip,
              by,
              checkSignal,
              eff.confirmChecks,
              turn,
            );
          } finally {
            if (ownAbort) {
              this.checking.delete(convId);
              this.emitStatus(convId);
            }
          }
          const outcomes = card.checks!.outcomes;
          const checksPayload = { status: card.checks!.status, version: shareVersion, outcomes };
          if (checkSignal.aborted) {
            return result({
              status: 'refused',
              reason: 'failed',
              files,
              detail: t().stoppedNote,
              checkMessageId: card.id,
              checks: checksPayload,
            });
          }
          const configFiles = [...new Set(outcomes.flatMap((o) => o.configChanged ?? []))];
          const nonConfigBlocking = outcomes.some((o) => blocking(o) && !o.configChanged?.length);
          const decision = sharePreCheckDecision({
            hasChecks: true,
            configChanged: configFiles.length > 0 && !nonConfigBlocking,
            checksBlocking: outcomes.some(blocking),
            byUser,
            versionMatches: Boolean(mine),
            skipChecks: Boolean(opts.skipChecks),
            confirmChecks: eff.confirmChecks,
          });
          if (decision === 'refuse-config') {
            return result({
              status: 'refused',
              reason: 'check-config',
              files,
              detail: configFiles.join(', '),
              checkMessageId: card.id,
              checks: checksPayload,
            });
          }
          if (decision === 'refuse-checks') {
            return result({
              status: 'refused',
              reason: 'checks',
              files,
              detail: summarizeBlockingChecks(outcomes),
              checkMessageId: card.id,
              checks: checksPayload,
            });
          }
        }
      }
      await applyPatch(patch);
    } finally {
      this.unlockDirs([root], conv.id);
    }
    if (card?.checks) {
      this.markChecksStale(conv, card);
      card.checks = { ...card.checks, applied: true };
      this.hub.emit(conv.id, { type: 'message', message: card });
      this.store.saveMessage(conv.id, card, true);
    }
    const head = await projectRebaseHead(root, this.snapshotExcludes(), tip);
    // The others' changes since its worktree's base come back (the worktree as recorded, `tip`, to the project now).
    const back = await applyOnto(root, tip, head.commit, wt.path).catch(() => ({ conflict: '' }));
    if (!back || 'files' in back) await this.rebaseProjectWorktree(conv, wt, head.commit, 'Brought the project in after sharing');
    const shareAt = Date.now();
    const shareRef = head.commit.slice(0, 12);
    this.store.addTaskMessage(
      group.id,
      {
        ...(by
          ? {
              from: { threadId: convId, title: conv.title, name: by.name },
              fromPermission: turn?.permission ?? effectiveMemberPermission(conv.settings.permission, by.permission),
              ...(turn?.unattended ? { fromUnattended: turn.unattended } : {}),
              ...(turn?.refuseApprovals ? { fromRefuseApprovals: true } : {}),
            }
          : {}),
        // Its summary whole, and the files it changed (the first of many, and how many more: all are in the folder).
        text: `${t().projectShared(files.length)}${blanked ? `: ${blanked}` : ''}\n${
          files.length > SHARED_FILES_LISTED
            ? `${files.slice(0, SHARED_FILES_LISTED).join(', ')}${t().projectSharedMore(files.length - SHARED_FILES_LISTED)}`
            : files.join(', ')
        }`,
        // Authoritative delivery version recorded by Harness Relay after applying to the project folder.
        handoff: {
          owner: by ? `${conv.title} (@${by.name})` : conv.title,
          artifact: shareRef,
          artifactVerified: true,
          changedFiles: files.length,
        },
      },
      shareAt,
    );
    this.store.upgradeThreadCardsEvidence(
      group.id,
      convId,
      'system-share',
      {
        ref: shareRef,
        summary: `Shared ${files.length} file${files.length === 1 ? '' : 's'}`,
        verifiedBy: 'share-work',
      },
      shareAt,
    );
    return result({ status: 'shared', files, ...(card ? { checkMessageId: card.id } : {}) });
  }

  /**
   * Team checks of a project chat's candidate share before writing to the project root, posted as a `when: 'share'`
   * card: evaluates protected paths against the patch and runs configured commands inside an isolated check tree
   * (`rootCommit` with `patch` applied on top and installed dependencies linked via `linkDependencies()`), never
   * modifying the project root before checks pass. Commands wait for user confirmation when check/test config files
   * changed in the candidate (`confirm`). Cleans up the check tree in `finally`.
   */
  private async checkBeforeShare(
    conv: Conversation,
    root: string,
    rootCommit: string,
    of: { agentId: string; name: string; heads: string },
    patch: CheckedPatch,
    base: string,
    head: string,
    by: AgentConfig | undefined,
    signal: AbortSignal,
    confirm: boolean,
    turn?: { permission?: Permission; unattended?: string; refuseApprovals?: boolean },
  ): Promise<ChatMessage> {
    const list = conv.settings.checks!;
    const started = Date.now();
    const outcomes: CheckOutcome[] = [];
    const patterns = listPatterns(list);
    if (patterns.length) {
      const status = { A: 'added', M: 'changed', D: 'removed' } as const;
      const findings = patch.files.flatMap((file) =>
        isProtected(file.path, patterns) ? [{ path: file.path, change: status[file.status], ...(by ? { by: by.name } : {}) }] : [],
      );
      outcomes.push({ rule: 'paths', status: findings.length ? 'failed' : 'passed', ...(findings.length ? { findings } : {}) });
    }
    if (list.commitPattern) {
      outcomes.push({ rule: 'commits', status: 'na', reason: t().checksCommitsTeam });
    }
    let appReplies: string[] | undefined;
    if (list.previewApp) {
      const ranIdx = conv.messages.findLastIndex(
        (m) => m.checks && m.checks.when !== 'apply' && m.checks.when !== 'share' && !m.checks.historical,
      );
      const ran = ranIdx >= 0 ? conv.messages[ranIdx]?.checks : undefined;
      const prevIds = ran?.appReplies ?? ran?.replyIds ?? [];
      const recentIds = conv.messages
        .slice(ranIdx + 1)
        .filter((m) => m.author.kind === 'agent' && m.changes?.some((c) => c.files.length))
        .map((m) => m.id);
      appReplies = this.appReplies(conv, [...prevIds, ...recentIds]);
      outcomes.push(this.previewOutcome(conv, appReplies));
    }
    const commands = list.commands ?? [];
    const windows = this.checkCommandDeps.platform === 'win32';
    const msg = this.postChecks(
      conv,
      checksResult(
        [
          ...outcomes,
          ...commands.map((c) =>
            windows
              ? { ...this.commandPending(c), status: 'error' as const, reason: t().checksCommandWindows, notRun: 'platform' as const }
              : this.commandPending(c),
          ),
        ],
        {
          when: 'share',
          applyOf: of,
          ...(appReplies?.length ? { appReplies } : {}),
          checkedAt: started,
          durationMs: Date.now() - started,
        },
      ),
    );
    if (!commands.length || windows) return msg;
    let why: string | undefined;
    const span = new Map<string, { base: string; head: string; files: Set<string> }>([
      [root, { base, head, files: new Set(patch.files.map((f) => f.path)) }],
    ]);
    const gate = confirm ? [] : await this.configChangesIn(conv, span, commands).catch((err: Error) => ((why = err.message), []));
    const unattendedShare = Boolean(turn?.unattended || turn?.refuseApprovals);
    if (gate.length) {
      await this.runResultCommands(conv, msg, commands, { signal, startedAt: started, gate: { files: gate, unattended: unattendedShare } });
      return msg;
    }
    const trees = join(checkTreesDir(), `${conv.id.slice(0, 8)}-${randomUUID().slice(0, 8)}`);
    const path = join(trees, '0');
    let made = false;
    try {
      if (why) throw new Error(why);
      await addCheckTree(root, path, rootCommit);
      made = true;
      await applyPatchIn(path, patch);
      linkDependencies(root, path, this.snapshotExcludes());
      const copies = [{ userCwd: root, cwd: path }];
      // In the sandbox whenever it starts here or the share comes from an unattended turn; with interactive full access and none, as the agents run.
      const effectivePerm = turn?.permission ?? conv.settings.permission;
      const sandboxed = unattendedShare || effectivePerm !== 'full' || (await this.checkCommandDeps.sandboxAvailable()).ok;
      await this.runResultCommands(conv, msg, commands, {
        signal,
        startedAt: started,
        cwds: [path],
        mapCommand: (command) => mapCheckFolder(command, copies),
        as: sandboxed ? 'edit' : 'full',
      });
    } catch (err) {
      why = (err as Error).message;
    } finally {
      this.settleCommands(conv, msg, started, why);
      if (made) await removeWorktree(root, path).catch(() => undefined);
      rmSync(trees, { recursive: true, force: true });
    }
    return msg;
  }

  /**
   * The team's worktree of a project's folder, now holding the project at `head` (with its own work on it): based
   * on it, and recorded on its branch, so that its result and the next turn's changes are its own work alone.
   */
  private async rebaseProjectWorktree(conv: Conversation, wt: AgentWorktree, head: string, message: string): Promise<void> {
    await commitWorktree(wt.root, wt.path, wt.branch, message);
    wt.base = head;
    this.store.saveWorktree(conv.id, TEAM_WORKTREE, wt);
  }

  /**
   * Brings the project's changes since a chat's team worktree's base into it, before a member's turn
   * (`applyOnto()`): then it is based on the project as it is. Returns what its turn is told: the files brought
   * in, or (the team changed the same lines) that they could not be; nothing when nothing changed, or the
   * chat's team has no worktree of the project's folder (it is made from the project as it is).
   */
  private async bringProjectIn(conv: Conversation): Promise<string | undefined> {
    const root = projectFolderOf(this.store, conv);
    if (!root || !this.projectWorktree(conv, root)) return undefined;
    return this.inProject(root, async () => {
      const wt = this.projectWorktree(conv, root);
      if (!wt) return undefined;
      const head = await projectRebaseHead(root, this.snapshotExcludes(), wt.base);
      if (head.tree === (await treeOf(root, wt.base))) return undefined;
      const brought = await applyOnto(root, wt.base, head.commit, wt.path);
      if (!brought) {
        await this.rebaseProjectWorktree(conv, wt, head.commit, 'Brought the project in');
        return undefined;
      }
      if ('files' in brought) {
        await this.rebaseProjectWorktree(conv, wt, head.commit, 'Brought the project in');
        return projectBroughtNote(brought.files.map((f) => f.path));
      }
      return projectConflictNote(brought.conflict);
    });
  }

  /** The lead agent's plans for projects' chats under way, by project: stopped when the user sets one aside. */
  private planning = new Map<string, AbortController>();
  private startingPlans = new Map<string, Promise<string[]>>();
  private deletingProjects = new Set<string>();
  /** The chats whose first message, kept while the tasks they depend on were unfinished, is being sent (`sendOpening()`). */
  private opening = new Set<string>();

  /** Called synchronously before demotion or deletion can clear project state. */
  prepareProjectRemoval(id: string): void {
    if ([...this.sharing].some((share) => share.groupId === id)) throw new HttpError(409, t().projectSharing);
    if (this.adjustments.active(id)) throw new HttpError(409, t().projectPlanStarting);
    this.dropProjectPlan(id);
    this.adjustments.cancel(id);
    this.clearProjectBriefSyntheses(id, { includeRunning: true });
    this.cancelProjectAsks(id);
  }

  /** Group deletion awaits each chat's cleanup. A stale board cannot launch more chats during those waits. */
  async withProjectDeletion(id: string, remove: () => Promise<void>): Promise<void> {
    this.prepareProjectRemoval(id);
    this.deletingProjects.add(id);
    try {
      await remove();
    } finally {
      this.deletingProjects.delete(id);
    }
  }

  /**
   * Has the lead agent plan a project's chats (New project's choice; again on the board's Plan again), in the
   * background: the plan is kept with the project as it is being made (`ProjectPlan`, `planning`), then
   * proposed for the user's review on its board, or, with `auto`, its chats started at once
   * (`startPlannedThreads()`). A failure is kept too, with why. A plan already under way is stopped first.
   */
  /**
   * Whether `groupId` is waiting for the user to answer the lead member's questions in a
   * requirements-clarification (`discovery`) chat before task planning is allowed.
   * Mirrors `project_clarification_blocks_plan` in `bend/projects.bend`.
   */
  projectClarificationPending(groupId: string): boolean {
    const group = this.store.getGroup(groupId);
    if (!group?.task) return false;
    const threads = this.store.taskThreads(groupId);
    const hasExecTasks = threads.some((th) => th.role !== 'discovery');
    const discoveryThreads = threads.filter((th) => th.role === 'discovery');
    const hasDiscovery = discoveryThreads.length > 0;
    const startClarify = group.task.start === 'clarify';
    if (hasExecTasks || (!startClarify && !hasDiscovery)) return false;
    const anyDiscoveryAnswered = discoveryThreads.some((th) => {
      const conv = this.store.get(th.id);
      return conv ? hasUserAnsweredDiscoveryLead(conv.messages) : false;
    });
    return projectClarificationBlocksPlan({ startClarify, hasExecTasks, hasDiscovery, anyDiscoveryAnswered });
  }

  planProject(groupId: string, mode: 'review' | 'auto', request = ''): void {
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    if (this.startingPlans.has(groupId) || this.deletingProjects.has(groupId)) throw new HttpError(409, t().projectPlanStarting);
    const group = this.store.getGroup(groupId);
    if (!group?.task) throw new HttpError(404, t().groupNotFound);
    if (this.projectClarificationPending(groupId)) throw new HttpError(409, t().projectClarificationNeedsAnswer);
    // A project that already has conversations never auto-starts new tasks without user review (`effective_project_start`).
    const effectiveMode: 'review' | 'auto' = mode === 'auto' && this.store.taskThreads(groupId).length > 0 ? 'review' : mode;
    this.planning.get(groupId)?.abort();
    const abort = new AbortController();
    this.planning.set(groupId, abort);
    const version = randomUUID();
    this.store.setTaskPlan(groupId, { state: 'planning', mode: effectiveMode, version, at: Date.now() });
    const mine = () => this.planning.get(groupId) === abort;
    void (async () => {
      try {
        const plan = await this.drafts.project({ groupId, name: group.name, goal: group.task!.goal, request }, abort.signal);
        if (!mine() || !this.store.getGroup(groupId)?.task) return;
        this.store.setTaskPlan(groupId, {
          state: 'proposed',
          mode: effectiveMode,
          version,
          direction: plan.direction,
          ...(plan.assumptions?.length ? { assumptions: plan.assumptions } : {}),
          ...(plan.openQuestions?.length ? { openQuestions: plan.openQuestions } : {}),
          threads: plan.threads,
          at: Date.now(),
        });
        if (effectiveMode === 'auto') await this.startPlannedThreads(groupId, plan.threads, true, version);
      } catch (err) {
        if (!mine() || abort.signal.aborted || !this.store.getGroup(groupId)?.task) return;
        // A start that already reserved chats has its own retryable state and keeps their identities.
        if (!this.store.storedTaskPlan(groupId)?.launch) {
          this.store.setTaskPlan(groupId, { state: 'failed', mode: effectiveMode, version, error: (err as Error).message, at: Date.now() });
        }
      } finally {
        if (mine()) this.planning.delete(groupId);
      }
    })();
  }

  /** Sets a project's plan aside: stops it while it is being made, and forgets it. */
  dropProjectPlan(groupId: string): void {
    if (this.startingPlans.has(groupId) || this.deletingProjects.has(groupId)) throw new HttpError(409, t().projectPlanStarting);
    this.planning.get(groupId)?.abort();
    this.planning.delete(groupId);
    // A delayed dismissal of the already-closed card must leave its completed start receipt intact.
    if (this.store.taskPlan(groupId)) this.store.setTaskPlan(groupId, null);
  }

  /**
   * Starts (or continues an existing) read-only 1-on-1 requirements-clarification chat with the configured lead
   * member inside a project (`start: 'clarify'`, or pivoting from a proposed PlanCard's assumptions and open questions).
   * A project never spawns a duplicate discovery chat when one already exists: re-clarifying from a proposed plan
   * returns the existing discovery chat and, when the plan carries direction/assumptions/open questions, posts a
   * seeded follow-up message there to continue the same conversation.
   */
  async startProjectClarification(groupId: string, options: { fromPlan?: boolean } = {}): Promise<Conversation> {
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    if (this.deletingProjects.has(groupId)) throw new HttpError(409, t().projectPlanStarting);
    const group = this.store.getGroup(groupId);
    if (!group?.task) throw new HttpError(404, t().groupNotFound);
    const existing = this.store.taskThreads(groupId);
    const existingDiscovery = [...existing]
      .reverse()
      .map((th) => (th.role === 'discovery' ? this.store.get(th.id) : undefined))
      .find((conv): conv is Conversation => Boolean(conv && !this.deleting.has(conv.id)));
    const plan = options.fromPlan ? this.store.taskPlan(groupId) : undefined;
    const hasPlanContext = Boolean(plan && (plan.direction || plan.assumptions?.length || plan.openQuestions?.length));
    const action = discoveryClarifyAction({
      hasExistingDiscovery: Boolean(existingDiscovery),
      fromPlan: Boolean(options.fromPlan),
      hasPlanContext,
    });
    if (action !== 'create-new' && existingDiscovery) {
      this.syncDiscoveryLead(existingDiscovery);
      if (action === 'reuse-follow-up' && plan) {
        const targetProvider = existingDiscovery.agents[0]?.provider ?? this.settings.lead.provider;
        if (this.isPaused(targetProvider)) {
          throw new HttpError(409, t().leadPaused(this.pausedLabel(targetProvider)));
        }
        this.cancelBriefSynthesisForConversation(existingDiscovery.id);
        const followUp = buildDiscoveryPlanFollowUpMessage({ plan, lang: currentLang() });
        await this.send(existingDiscovery.id, followUp, undefined, false, undefined, {
          followUp: 'team',
          openingSource: 'project',
        });
      } else if (options.fromPlan) {
        this.cancelBriefSynthesisForConversation(existingDiscovery.id);
      }
      if (options.fromPlan) {
        const hasExecTasks = this.store.taskThreads(groupId).some((th) => th.role !== 'discovery');
        if (!hasExecTasks && !this.startingPlans.has(groupId) && !this.store.storedTaskPlan(groupId)?.launch) {
          this.dropProjectPlan(groupId);
        }
      }
      return this.store.get(existingDiscovery.id) ?? existingDiscovery;
    }
    const used = new Set(existing.map((th) => projectTitleKey(th.title)));
    const baseTitle = t().projectDiscoveryTitle;
    let title = baseTitle;
    for (let n = 2; used.has(projectTitleKey(title)); n++) title = `${baseTitle} ${n}`;
    const lead = this.settings.lead;
    if (this.isPaused(lead.provider)) {
      throw new HttpError(409, t().leadPaused(this.pausedLabel(lead.provider)));
    }
    const member: AgentConfig = {
      id: randomUUID(),
      name: t().leadSkillName,
      provider: lead.provider,
      role: t().projectDiscoveryRole,
      followsLead: true,
      ...(lead.model ? { model: lead.model } : {}),
      ...(lead.effort ? { effort: lead.effort } : {}),
      ...(lead.account ? { account: lead.account } : {}),
    };
    const root = group.task.root;
    const where = root ? { cwd: root, extraCwds: [] } : { cwd: this.settings.defaultCwd, extraCwds: this.settings.defaultExtraCwds };
    const settings = validateSettings(
      {
        mode: 'roundtable',
        rounds: 1,
        maxHops: 8,
        permission: 'read-only',
        autoTeam: false,
        leadReview: false,
      },
      where,
    );
    const now = Date.now();
    const chat: Conversation = {
      id: randomUUID(),
      title,
      createdAt: now,
      updatedAt: now,
      agents: [member],
      settings,
      messages: [],
      agentState: {},
      worktrees: {},
      taskRole: 'discovery',
    };
    this.store.create(chat);
    try {
      this.store.moveToGroup(chat.id, groupId);
      this.store.setTaskPurpose(chat.id, t().projectDiscoveryPurpose, 'user');
      this.store.setTaskRole(chat.id, 'discovery');
      const plan = options.fromPlan ? this.store.taskPlan(groupId) : undefined;
      const opening = buildDiscoveryOpeningMessage({
        name: group.name,
        goal: group.task.goal,
        ...(plan && (plan.direction || plan.assumptions?.length || plan.openQuestions?.length) ? { plan } : {}),
        lang: currentLang(),
      });
      // Mark the auto-seeded opening with `openingSource: 'project'` so Relay-generated text and any
      // lead-authored plan direction/assumptions/openQuestions stay `OriginSuggested{}` (never trusted as user words).
      await this.send(chat.id, opening, undefined, false, undefined, { followUp: 'team', openingSource: 'project' });
      // Opening clarification before execution tasks exist aborts any in-flight plan and clears any stale
      // unreserved plan so the board shows the clarification banner and cannot re-plan/start before the user answers.
      const hasExecTasks = this.store.taskThreads(groupId).some((th) => th.role !== 'discovery');
      if (!hasExecTasks && !this.startingPlans.has(groupId) && !this.store.storedTaskPlan(groupId)?.launch) {
        this.dropProjectPlan(groupId);
      }
    } catch (err) {
      if (!this.runs.has(chat.id)) this.store.delete(chat.id);
      throw err;
    }
    return chat;
  }

  /**
   * Keeps an idle discovery chat's default lead member in sync with `settings.lead`
   * when the user switches the lead member in Settings.
   */
  syncDiscoveryLead(conv: Conversation): boolean {
    if (this.closing || this.deleting.has(conv.id) || this.isBusy(conv.id)) return false;
    const updated = syncedDiscoveryLeadAgent(conv, this.settings.lead);
    if (!updated) return false;
    conv.agents = [updated];
    this.store.saveMeta(conv);
    this.emitConversation(conv);
    return true;
  }

  /** Syncs every idle discovery chat whose default lead member tracks `settings.lead`. */
  syncDiscoveryLeads(): void {
    if (this.closing) return;
    for (const id of this.store.discoveryIds()) {
      const conv = this.store.get(id);
      if (conv) this.syncDiscoveryLead(conv);
    }
  }

  /**
   * Starts (or reuses an already in-flight) read-only background synthesis of a clarification chat's full
   * redacted transcript into a refined project goal and lossless Markdown brief (`project-brief.md`).
   * Persists progress/outcome in `project_brief_syntheses` and sends an inbox + push notification when done
   * or failed so the user can leave the screen and jump straight back into `ProjectBriefDialog`.
   * Never writes the project goal or `project-brief.md`; only the user's explicit save does.
   */
  async startProjectBriefSynthesis(groupId: string, convId: string, options: { force?: boolean } = {}): Promise<ProjectBriefSynthesis> {
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    if (this.deletingProjects.has(groupId)) throw new HttpError(409, t().projectPlanStarting);
    const group = this.store.getGroup(groupId);
    if (!group?.task) throw new HttpError(404, t().groupNotFound);
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    if (this.store.groupOf(convId) !== groupId) throw new HttpError(400, t().projectBriefWrongGroup);
    const force = options.force === true;
    const answered = hasUserAnsweredDiscoveryLead(conv.messages);
    const existing = this.store.briefSynthesis(convId);
    if (
      conv.taskRole === 'discovery' &&
      answered &&
      briefSynthesisStartAction(existing, force) === 'reuse' &&
      this.briefSyntheses.has(convId)
    ) {
      return existing!;
    }
    if (this.isRunning(convId)) throw new HttpError(409, t().busy);
    if (conv.taskRole !== 'discovery') throw new HttpError(400, t().projectBriefNotDiscovery);
    if (!discoveryCanStartSynthesis(true, false, answered)) throw new HttpError(409, t().projectClarificationNeedsAnswer);
    const known = await this.threadSecrets(conv);
    if (group.task.root && !cwdsOf(conv.settings).includes(group.task.root)) {
      known.push(...(await knownSecrets({ folders: [group.task.root], env: {}, saved: [] })));
    }
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    if (this.deletingProjects.has(groupId)) throw new HttpError(409, t().projectPlanStarting);
    const latestGroup = this.store.getGroup(groupId);
    if (!latestGroup?.task) throw new HttpError(404, t().groupNotFound);
    const latestConv = this.store.get(convId);
    if (!latestConv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    if (this.store.groupOf(convId) !== groupId) throw new HttpError(400, t().projectBriefWrongGroup);
    const latestAnswered = hasUserAnsweredDiscoveryLead(latestConv.messages);
    const afterAwait = this.store.briefSynthesis(convId);
    if (
      latestConv.taskRole === 'discovery' &&
      latestAnswered &&
      briefSynthesisStartAction(afterAwait, force) === 'reuse' &&
      this.briefSyntheses.has(convId)
    ) {
      return afterAwait!;
    }
    if (this.isRunning(convId)) throw new HttpError(409, t().busy);
    if (latestConv.taskRole !== 'discovery') throw new HttpError(400, t().projectBriefNotDiscovery);
    if (!discoveryCanStartSynthesis(true, false, latestAnswered)) throw new HttpError(409, t().projectClarificationNeedsAnswer);
    const transcript = clarificationTranscript(latestConv.messages, undefined, known);
    if (!transcript.length) throw new HttpError(400, t().projectBriefEmpty);

    const sourceMessageId = latestCompletedMessageId(latestConv.messages);
    this.briefSyntheses.get(convId)?.abort.abort();
    const controller = new AbortController();
    this.briefSyntheses.set(convId, { groupId, abort: controller });
    const version = randomUUID();
    const synthesis: ProjectBriefSynthesis = {
      version,
      groupId,
      conversationId: convId,
      state: 'synthesizing',
      ...(sourceMessageId ? { sourceMessageId } : {}),
      at: Date.now(),
    };
    this.store.setBriefSynthesis(convId, synthesis);
    this.store.readBriefNotifications(convId);
    this.emitConversation(latestConv);

    const mine = () =>
      !controller.signal.aborted &&
      !this.deleting.has(convId) &&
      !this.deletingProjects.has(groupId) &&
      briefSynthesisCommitAllowed(
        this.briefSyntheses.get(convId)?.abort === controller,
        this.store.briefSynthesis(convId)?.version === version,
        this.store.groupOf(convId) === groupId,
        Boolean(this.store.getGroup(groupId)?.task),
      );

    const job = this.drafts
      .projectBrief({ groupId, conversationId: convId, name: latestGroup.name, goal: latestGroup.task.goal, transcript }, controller.signal)
      .then((draft) => {
        if (!mine()) return;
        const grp = this.store.getGroup(groupId);
        if (!grp?.task) return;
        const ready: ProjectBriefSynthesis = {
          version,
          groupId,
          conversationId: convId,
          state: 'ready',
          draft,
          ...(sourceMessageId ? { sourceMessageId } : {}),
          at: Date.now(),
        };
        this.store.setBriefSynthesis(convId, ready);
        this.store.readBriefNotifications(convId);
        const detail = snippet(draft.summary || draft.goal);
        const kept = this.store.addNotification({
          id: randomUUID(),
          conversationId: convId,
          kind: 'brief',
          ...(detail ? { text: detail } : {}),
          createdAt: Date.now(),
        });
        const updatedConv = this.store.get(convId);
        if (updatedConv) this.emitConversation(updatedConv);
        if (kept) {
          this.onProjectBrief?.({
            groupId,
            groupName: grp.name,
            conversationId: convId,
            version,
            kind: 'brief',
            ...(detail ? { detail } : {}),
          });
        }
      })
      .catch((err: Error) => {
        if (!mine()) return;
        const grp = this.store.getGroup(groupId);
        if (!grp?.task) return;
        const failed: ProjectBriefSynthesis = {
          version,
          groupId,
          conversationId: convId,
          state: 'failed',
          error: err.message,
          ...(sourceMessageId ? { sourceMessageId } : {}),
          at: Date.now(),
        };
        this.store.setBriefSynthesis(convId, failed);
        this.store.readBriefNotifications(convId);
        const detail = snippet(err.message);
        const kept = this.store.addNotification({
          id: randomUUID(),
          conversationId: convId,
          kind: 'briefError',
          ...(detail ? { text: detail } : {}),
          createdAt: Date.now(),
        });
        const updatedConv = this.store.get(convId);
        if (updatedConv) this.emitConversation(updatedConv);
        if (kept) {
          this.onProjectBrief?.({
            groupId,
            groupName: grp.name,
            conversationId: convId,
            version,
            kind: 'briefError',
            ...(detail ? { detail } : {}),
          });
        }
      })
      .finally(() => {
        this.briefSynthesisJobs.delete(job);
        if (this.briefSyntheses.get(convId)?.abort === controller) this.briefSyntheses.delete(convId);
      });
    this.briefSynthesisJobs.add(job);
    return synthesis;
  }

  /** Cancels an in-flight background brief synthesis or discards its stored draft/error for `convId`. */
  cancelProjectBriefSynthesis(groupId: string, convId: string): void {
    const group = this.store.getGroup(groupId);
    if (!group?.task) throw new HttpError(404, t().groupNotFound);
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    if (this.store.groupOf(convId) !== groupId) throw new HttpError(400, t().projectBriefWrongGroup);
    this.cancelBriefSynthesisForConversation(convId);
  }

  /** Stops and clears any stored brief synthesis for a single conversation (e.g. leaving its project). */
  cancelBriefSynthesisForConversation(convId: string): void {
    this.briefSyntheses.get(convId)?.abort.abort();
    this.briefSyntheses.delete(convId);
    this.store.setBriefSynthesis(convId, null);
    this.store.readBriefNotifications(convId);
    const conv = this.store.get(convId);
    if (conv) this.emitConversation(conv);
  }

  /** Clears stored brief syntheses for `groupId` (`includeRunning: true` also aborts in-flight jobs). */
  clearProjectBriefSyntheses(groupId: string, opts: { includeRunning?: boolean } = {}): void {
    if (opts.includeRunning) {
      for (const [convId, entry] of [...this.briefSyntheses.entries()]) {
        if (entry.groupId !== groupId) continue;
        entry.abort.abort();
        this.briefSyntheses.delete(convId);
      }
    }
    const cleared = this.store.clearProjectBriefSyntheses(groupId, opts);
    for (const convId of cleared) {
      this.store.readBriefNotifications(convId);
      const conv = this.store.get(convId);
      if (conv) this.emitConversation(conv);
    }
  }

  /** Waits for all in-flight background brief synthesis jobs to settle (tests & graceful teardown). */
  async briefSynthesesSettled(): Promise<void> {
    await Promise.allSettled([...this.briefSynthesisJobs]);
  }

  /**
   * Changes one chat of a proposed plan as the user wrote it (the board's pencil): only the version the user saw,
   * before any of its chats is reserved (`planEditable()`), checked as `editPlannedThread()` says. The plan gets a
   * new version, so that a Start from a page that still shows the old one is refused rather than starting it.
   */
  editProjectPlan(groupId: string, version: string, index: number, edit: PlannedThreadEdit): void {
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    if (this.startingPlans.has(groupId) || this.deletingProjects.has(groupId)) throw new HttpError(409, t().projectPlanStarting);
    const group = this.store.getGroup(groupId);
    if (!group?.task) throw new HttpError(404, t().groupNotFound);
    const plan = this.store.storedTaskPlan(groupId);
    if (!plan || !planEditable(plan, version)) throw new HttpError(409, t().projectPlanChanged);
    const projectTitles = this.store.taskThreads(groupId).map((thread) => thread.title);
    const liveLimits = this.settings.limits();
    const threads = editPlannedThread(plan.threads ?? [], index, edit, projectTitles, {
      maxThreads: liveLimits.projectPlanMaxThreads,
      maxDepends: liveLimits.projectMaxDependsOn,
    });
    if (typeof threads === 'string') {
      const title = edit.title.replace(/\s+/g, ' ').trim();
      if (threads === 'titleInPlan') throw new HttpError(409, t().projectPlanTitleInPlan(title));
      if (threads === 'titleInProject') throw new HttpError(409, t().projectPlanTitleTaken(title));
      throw new HttpError(400, t().invalidField(threads === 'index' ? 'index' : threads));
    }
    if (!Array.isArray(threads)) throw new HttpError(400, t().projectPlanMentionTooLong(threads.tooLong));
    this.store.setTaskPlan(groupId, { ...plan, threads, version: randomUUID() });
  }

  /** The project a chat is in, for the lead's team design (`PlanConversation.project`); undefined outside one. */
  private projectForLead(conv: Conversation): PlanProject | undefined {
    const group = this.store.taskGroupOf(conv.id);
    if (!group) return undefined;
    const threads = this.store.taskThreads(group.id);
    const purpose = (p: string | undefined) => (p ? { purpose: p } : {});
    return {
      name: group.name,
      goal: group.task.goal,
      self: { title: conv.title, ...purpose(threads.find((th) => th.id === conv.id)?.purpose) },
      others: threads.filter((th) => th.id !== conv.id).map((th) => ({ title: th.title, ...purpose(th.purpose) })),
    };
  }

  /** Reserve one batch for the selected tasks. Recover the same chat IDs and opening-message receipts on retry. */
  async startPlannedThreads(groupId: string, threads: readonly PlannedThread[], suggested: boolean, version?: string): Promise<string[]> {
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    if (this.deletingProjects.has(groupId)) throw new HttpError(409, t().projectPlanChanged);
    const group = this.store.getGroup(groupId);
    if (!group?.task) throw new HttpError(404, t().groupNotFound);
    let prior = this.store.storedTaskPlan(groupId);
    if (!prior?.launch && this.projectClarificationPending(groupId)) {
      throw new HttpError(409, t().projectClarificationNeedsAnswer);
    }
    const priorVersion = prior && (prior.version ?? String(prior.at));
    if (version !== undefined && version !== priorVersion) throw new HttpError(409, t().projectPlanChanged);
    const previous = prior?.threads;
    const same =
      previous?.length === threads.length &&
      threads.every((thread, i) => {
        const old = previous[i]!;
        return (
          thread.title === old.title &&
          thread.purpose === old.purpose &&
          thread.message === old.message &&
          (thread.dependsOn ?? []).join('\n') === (old.dependsOn ?? []).join('\n')
        );
      });
    if (prior?.launch?.complete) {
      if (same) return prior.launch.ids;
      // The original API also accepts a fresh, directly supplied batch without a proposal.
      if (version !== undefined) throw new HttpError(409, t().projectPlanChanged);
      prior = undefined;
    }
    const running = this.startingPlans.get(groupId);
    if (running && same) return running;
    if (running || prior?.state === 'starting') throw new HttpError(409, t().projectPlanStarting);
    if (prior && (prior.state !== 'proposed' || (prior.launch && !same))) throw new HttpError(409, t().projectPlanChanged);

    const cached = prior?.launch ? prior : undefined;
    const plan = cached ?? this.reservePlannedChats(groupId, threads, suggested, prior);
    const starting = { ...plan, state: 'starting' as const, error: undefined };
    if (cached) this.store.setTaskPlan(groupId, starting);
    const launch = starting.launch!;
    const work = Promise.resolve().then(async () => {
      try {
        for (const [index, id] of launch.ids.entries()) {
          await this.openPlannedChat(groupId, id, starting.threads![index]!.message, launch.suggested);
        }
        this.store.setTaskPlan(groupId, { ...starting, launch: { ...launch, complete: true } });
        return launch.ids;
      } catch (err) {
        this.store.setTaskPlan(groupId, { ...starting, state: 'proposed', error: (err as Error).message });
        throw err;
      } finally {
        this.startingPlans.delete(groupId);
        this.adjustments.changedGoal(groupId);
      }
    });
    this.startingPlans.set(groupId, work);
    return work;
  }

  /**
   * Sends a lead-planned chat's first message, or (unless `now`) keeps it while a task it depends on is not finished
   * (`waitsForDepends()`): it is sent once they are (`releaseOpenings()`), or when the user starts it (`openTaskNow()`).
   * `held`: the message it waited with (`sendOpening()`), which the user's own message in the chat makes theirs.
   */
  private async openPlannedChat(
    groupId: string,
    id: string,
    message: string,
    suggested: boolean,
    now = false,
    held = false,
    act?: Act,
    unattended?: { unattended: string; refuseApprovals?: boolean },
  ): Promise<void> {
    const receipt = { scope: 'project-plan', id, digest: id };
    // Deleting or moving a reserved chat is the user's decision. Never recreate it or send outside the project.
    if (!needsPlanOpening(this.store.groupOf(id) === groupId, Boolean(this.store.taskReceipt(receipt)))) return;
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    if (!openingGoes(this.waitsForDepends(groupId, id), now)) {
      this.store.holdTaskOpening(groupId, id, message, suggested, currentLang());
      return;
    }
    const root = this.store.getGroup(groupId)?.task?.root;
    if (root) await this.giveProjectFolder(id, root);
    if (this.store.groupOf(id) !== groupId) return;
    // A chat that waited: the user started it meanwhile by writing in it (also while its folder was being made), so it
    // is theirs, and the plan's first message is never sent into the conversation under way (`sendOpening()` forgets
    // it). One the user applies or starts by hand goes as asked (refused while the chat is busy).
    if (held && this.userWroteIn(id)) return;
    const propagateUnattended = projectOpeningUnattended(Boolean(act), Boolean(unattended));
    await this.send(id, message, undefined, false, receipt, {
      // Mark unattended openings with `openingSource: 'project'` even when `suggested` was false so
      // `byUser(own)` is false, preserving `run.refuseApprovals` and never calling `noteHumanInteraction()`.
      openingSource: suggested || propagateUnattended ? 'project' : undefined,
      followUp: 'team',
      // Harness Relay's own as its tasks let it go; the user's act on their Start now (`act`). Either way it goes only to
      // a chat they never wrote in (above).
      by: act ?? 'relay',
      projectOpening: true,
      ...(propagateUnattended && unattended
        ? { unattended: unattended.unattended, ...(unattended.refuseApprovals ? { refuseApprovals: true } : {}) }
        : {}),
    });
  }

  private plannedChats(groupId: string, threads: readonly PlannedThread[]): Conversation[] {
    // In the project's folder when it has one, its team in its own worktree of it; else the default folders.
    const task = this.store.getGroup(groupId)?.task;
    const root = task?.root;
    const where = root ? { cwd: root, extraCwds: [] } : { cwd: this.settings.defaultCwd, extraCwds: this.settings.defaultExtraCwds };
    const checks = this.settings.checksDefault;
    const base = {
      mode: 'roundtable' as const,
      rounds: 1,
      maxHops: 8,
      autoTeam: true,
      autoConfirm: true,
      ...(task?.leadReview ? { leadReview: true } : {}),
      ...(checks ? { checks: { ...structuredClone(checks), fromDefault: true } } : {}),
    };
    const level = task?.permission ?? 'auto';
    let settings = validateSettings({ ...base, ...levelSettings(level, {}) }, where);
    if (level !== 'read-only' && relayFolderRefusal(settings, agentFolderOptions(this.settings)) !== undefined) {
      settings = validateSettings({ ...base, permission: 'read-only' }, where);
    }
    const now = Date.now();
    return threads.map((thread, index) => ({
      id: randomUUID(),
      title: thread.title,
      // A millisecond apart, the plan's first the oldest: the board and the map list them in the plan's order.
      createdAt: now - (threads.length - 1 - index),
      updatedAt: now,
      agents: [],
      settings: structuredClone(settings),
      messages: [],
      agentState: {},
      worktrees: {},
    }));
  }

  private reservePlannedChats(
    groupId: string,
    threads: readonly PlannedThread[],
    suggested: boolean,
    prior?: StoredProjectPlan,
  ): StoredProjectPlan {
    const now = Date.now();
    const chats = this.plannedChats(groupId, threads);
    const plan: StoredProjectPlan = {
      ...prior,
      version: prior?.version ?? (prior ? String(prior.at) : randomUUID()),
      state: 'starting',
      mode: prior?.mode ?? 'review',
      threads: [...threads],
      at: prior?.at ?? now,
      error: undefined,
      launch: { ids: chats.map((c) => c.id), suggested },
    };
    this.store.createPlanChats(groupId, chats, plan, this.settings.limits().projectMaxDependsOn);
    return plan;
  }

  /**
   * Send the schedule's message in a new conversation: a copy of this one's team, settings (lead review
   * included, as the schedule has it), "always allow" answers and sidebar group (the lead agent does
   * not sort it), named after it and the time it came due, which says where it comes from. Whatever this conversation is doing — replying, waiting
   * for the user's answer, holding messages in its queue — does not matter; while another conversation
   * (this one included) writes in the same folder, the new one's team works in a worktree of its own.
   * A conversation whose run could not start is removed again: nothing was sent in it.
   */
  private async sendInNewChat(
    conv: Conversation,
    s: ConversationSchedule,
    at: number,
    event: ScheduledEvent,
    started: Pick<StartOptions, 'origin' | 'signalId'>,
    tracking?: TrackedRun,
    skilled?: ScheduledSkills,
  ): Promise<ScheduledSend> {
    const id = randomUUID();
    const now = Date.now();
    // Named after the schedule's conversation, or after its message while that one has no name of
    // its own yet (a branch still called "Branch · …").
    const unnamed = isDefaultTitle(conv.title) || (conv.branch && isBranchTitle(conv.title, conv.branch.fromTitle));
    const name = unnamed ? titleFrom(s.text) : conv.title.slice(0, 160);
    const chat: Conversation = {
      id,
      title: `${name} · ${scheduleTime(at, s)}`,
      createdAt: now,
      updatedAt: now,
      agents: structuredClone(conv.agents),
      settings: structuredClone(conv.settings),
      messages: [],
      agentState: {},
      worktrees: {},
      ...(conv.allowRules?.length ? { allowRules: structuredClone(conv.allowRules) } : {}),
    };
    try {
      this.store.create(chat);
      // Where the schedule's conversation shows: its family's group, but never a task group, which only the user
      // puts a chat in, after its warning (a chat a schedule opens is unattended): Other then.
      const groupId = this.store.familyGroupOf(conv.id);
      this.store.moveToGroup(id, groupId && !this.store.getGroup(groupId)?.task ? groupId : null);
      this.systemNote(chat, t().scheduleChatNote(name));
      await this.startScheduledMessage(chat, conv.id, s.id, s.text, {
        // A chat of its own, which no Stop holds.
        act: undefined,
        keepTeam: true,
        scheduled: true,
        scheduleSource: conv.id,
        ...event,
        refuseApprovals: s.approvals !== 'ask',
        ...(tracking ? { tracking } : {}),
        ...started,
        // The same members, as the new chat has them (copies, with the same ids), plus the lead member for built-in skills.
        ...(skilled
          ? { ...skilled, ...(skilled.only ? { only: skilled.only.flatMap((o) => this.agentById(chat, o.id) ?? []) } : {}) }
          : {}),
      });
      return { result: 'sent', chatId: id };
    } catch (err) {
      if (!this.runs.has(id)) this.store.delete(id);
      return sendFailure(err, undefined);
    }
  }

  /**
   * The conversation whose schedule tracks the goal a run works on: the one whose schedule started it
   * (`Run.tracking`, here or in a new chat), and none for a run the user's own message started, also
   * in a chat whose schedule tracks a goal: only the schedule's runs are told the goal, and only their
   * replies report on it (a reply to "how is CI?" switches nothing off).
   */
  private trackingSource(run: Pick<Run, 'tracking'>): Conversation | undefined {
    const source = run.tracking ? this.store.get(run.tracking.sourceId) : undefined;
    return source?.schedule?.goal ? source : undefined;
  }

  /**
   * The tracking schedule's run a run carries on, when it was not started as one: the schedule's message
   * that waited in the queue (its own time's run, `ChatMessage.tracked`); the user's answer to a question
   * such a run asked (`RunPause.tracked`); Continue after its replies (nothing posted, nobody picked). The
   * user is there for the last two, so they are not tried again; a team design carries nothing on.
   */
  private carriedTracking(
    conv: Conversation,
    posted: ChatMessage[],
    opts: StartOptions,
    paused: TrackedRun | undefined,
    planning: boolean,
  ): TrackedRun | undefined {
    if (planning) return undefined;
    const queued = posted.find((m) => m.scheduled && m.tracked)?.tracked;
    if (queued) return queued;
    const again = (r: TrackedRun | undefined) => r && { ...r, due: this.clock(), attempt: 0, retries: false };
    if (paused) return again(paused);
    if (!posted.length && !opts.only) return again(conv.messages.findLast((m) => m.author.kind === 'agent')?.tracked);
    return undefined;
  }

  /**
   * The run a tracking schedule just started (its record, `runId`) has not ended yet: its schedule's run in flight
   * (`DurableRunStore.trackRun()`), which a restart tries again (`recoveryStep()`) and whose failure is tried again
   * (`trackedRunEnded()`). Only a time the scheduler sent with its tries counted (`retries`), of a schedule with a goal.
   */
  private markInFlight(tracking: TrackedRun | undefined, runId: string): void {
    if (!tracking?.retries || !this.store.get(tracking.sourceId)?.schedule?.goal) return;
    this.store.durable.trackRun(runId, tracking);
  }

  /**
   * A reply said where the tracked goal stands: keep the note with the schedule. Once an agent says it
   * is done, the schedule switches off; one that is held up tells the user in the chat (an agent that
   * needs their answer also asks, which notifies them).
   */
  private recordProgress(
    source: Conversation,
    conv: Conversation,
    msg: ChatMessage,
    progress: { status: ProgressStatus; text: string },
  ): void {
    const s = source.schedule;
    if (!s?.goal) return;
    const agent = msg.agentName ?? 'agent';
    s.tracking = withNote(s.tracking, {
      at: this.clock(),
      status: progress.status,
      text: progress.text,
      agent,
      ...(source.id !== conv.id ? { chatId: conv.id } : {}),
    });
    const note =
      progress.status === 'done'
        ? t().trackingDoneNote(agent, progress.text)
        : progress.status === 'blocked'
          ? t().trackingBlockedNote(agent, progress.text)
          : undefined;
    if (progress.status === 'done') {
      s.enabled = false;
      delete s.nextRunAt;
      delete s.tracking.retry;
    }
    this.store.saveSchedule(source);
    this.emitConversation(source);
    if (note) {
      this.systemNote(source, note);
      if (source.id !== conv.id) this.systemNote(conv, note);
    }
  }

  /**
   * A run a tracking schedule started has ended. It is no longer in flight; when every reply in it
   * failed (not when it was stopped), the time it came due is tried again (`retryTracked`).
   */
  private trackedRunEnded(conv: Conversation, run: Run): void {
    const tracked = run.tracking!;
    const source = this.store.get(tracked.sourceId);
    const s = source?.schedule;
    if (!source || !s?.goal || this.deleting.has(source.id)) return;
    // Stopped by the server shutting down: it stays in flight (its record `running`), so the next start tries it again.
    if (this.closing) return;
    // Only the schedule's own run in flight is tried again: switching the schedule off (or giving it another goal)
    // meanwhile takes it out of flight (`PUT …/schedule`: `releaseTracking()`), and so does the user's Stop.
    const flight = this.store.durable.inFlight(run.durableRunId);
    const ours = Boolean(flight && flight.sourceId === tracked.sourceId && flight.due === tracked.due);
    if (!ours || !tracked.retries || run.abort.signal.aborted || s.tracking?.status === 'done') return;
    const replies = conv.messages.slice(tracked.from).filter((m) => m.author.kind === 'agent');
    if (replies.length && replies.every((m) => m.status === 'error')) this.retryTracked(source, tracked.due, tracked.attempt + 1);
  }

  /**
   * Try a tracking schedule's time again (its run failed, or could not start, or a restart cut it off):
   * the `attempt`th retry, after the wait `retryDelayMs` gives it, unless the schedule's next time comes
   * first; with no retry left, a note says so and the schedule waits for its next time. `restarted`:
   * the server stopped during the run, so it is tried at once, before a time that came due while the server was
   * down (which a schedule that skips missed times would otherwise count as missed, the run lost).
   */
  retryTracked(conv: Conversation, due: number, attempt: number, now = this.clock(), restarted = false): void {
    const s = conv.schedule;
    // Reached, paused by health/idle gate, or switched off by the user meanwhile (a one-time schedule is off once it has sent).
    const hb = handBackReason(conv.messages);
    if (!s?.goal || s.tracking?.status === 'done' || hb === 'health' || hb === 'idle' || (!s.enabled && s.repeat.kind !== 'once')) return;
    const when = scheduleTime(due, s);
    const wait = retryDelayMs(attempt);
    const delay = wait === undefined ? undefined : restarted ? 0 : wait;
    const at = delay === undefined ? undefined : now + delay;
    const { retry: _old, ...rest } = s.tracking ?? freshTracking();
    s.tracking = rest;
    if (at === undefined) {
      this.store.saveSchedule(conv);
      this.emitConversation(conv);
      this.systemNote(conv, t().trackingGaveUpNote(when, attempt - 1));
      return;
    }
    // The schedule's own next time comes first: that one is the next try.
    if (!restarted && s.enabled && s.nextRunAt !== undefined && s.nextRunAt <= at) {
      this.store.saveSchedule(conv);
      return;
    }
    // The retry is the schedule's own next time (`retry`, `nextRunAt`), which the scheduler sends with its tries counted.
    s.tracking = { ...rest, retry: { due, attempt, at } };
    s.enabled = true;
    s.nextRunAt = at;
    this.store.saveSchedule(conv);
    this.emitConversation(conv);
    this.systemNote(conv, restarted ? t().trackingRestartNote(when) : t().trackingRetryNote(when, attempt, Math.round(delay! / 60_000)));
  }

  /**
   * Have the lead agent design the team for the conversation's schedule (auto team), for its message,
   * which nobody posts now. Once the team is confirmed (or at once, with `autoConfirm`), it answers
   * nothing now: it gets the message each time the schedule sends it. A schedule with several skills has it
   * designed for them whoever set the team, as a message with several does (the planner is told them: `designFor`),
   * and its confirmed design gives them to the members it names (`applyPlan()`); declined, the team stays and each
   * skill keeps its member. Its runs never design (nobody may be there to confirm it).
   */
  async designForSchedule(convId: string): Promise<void> {
    // The user's act, as their request reached the server (`userAct()`: refused here if a Stop of theirs came after it).
    const act = this.userAct(convId);
    const conv = this.getIdle(convId);
    if (!conv.schedule) throw new HttpError(404, t().scheduleNotFound);
    // Several skills: the lead member designs the team for them, whoever set the team (`skillsDesign`).
    const forSkills = (conv.schedule.skills?.length ?? 0) > 1;
    if (forSkills) this.checkSkillsDesign(conv);
    if (!forSkills && !conv.settings.autoTeam) throw new HttpError(400, t().scheduleNoLead);
    if (pendingPlan(conv.messages)) throw new HttpError(409, t().planAwaitingConfirm);
    // Only for a conversation without a team: one that has a team keeps it (and an agent's question
    // waiting for the user stays as it is).
    if (!forSkills && conv.agents.length > 0) throw new HttpError(409, t().scheduleHasTeam);
    await this.start(conv, '', { act, designSchedule: true, ...(forSkills ? { skillsDesign: true } : {}) });
  }

  /**
   * Whether the lead member may design the team for an automation's several skills now (`designForSchedule()`), as
   * it may for a message's: refused (409) while the team works, a design waits for the user, a member waits for the
   * user's answer, or messages wait. Checked before the automation is saved (`PUT …/schedule`), which then designs.
   */
  checkSkillsDesign(conv: Conversation): void {
    this.getIdle(conv.id);
    if (pendingPlan(conv.messages)) throw new HttpError(409, t().planAwaitingConfirm);
    if (conv.pause || conv.queue?.length) throw new HttpError(409, t().scheduleSkillsDesignLater);
  }

  /**
   * Stop and ask this instead: the chat's Stop of the team (`stopTeam()`: what the ■ Stop stops, held as it holds), then
   * waits until everything it stopped has wound down (the run, team checks, a run being set up and any aborted run a
   * stopped setup registers), so that nothing starts before the message and `send()` sends straight through `start()`.
   * Counted by `send()` (`countStop()`), as the user pressed it.
   */
  private async interrupt(convId: string): Promise<void> {
    await this.stopTeam(convId);
  }

  /**
   * A message (or what waits, sent now) that stops the lead member's review: its run stops, held as a Stop holds it so
   * that its end starts nothing before the message, and is waited for. No Stop the user pressed: nothing is counted, and
   * nothing else of the team's (the review is all that still goes).
   */
  private async stopReview(convId: string): Promise<void> {
    const run = this.runs.get(convId);
    if (!run) return;
    run.abort.abort();
    this.stopHold(convId, 'stop', true);
    await run.done;
  }

  /** A message sent now waits in the queue (anything else that keeps the conversation busy refuses it). */
  private queues(conv: Conversation): boolean {
    if (this.deleting.has(conv.id) || this.closing) return false;
    // A team checks' command run by itself (Check again, Try it) too: what is sent waits for its result.
    return this.runs.has(conv.id) || this.claims.has(conv.id) || this.checking.has(conv.id) || Boolean(pendingPlan(conv.messages));
  }

  private enqueue(
    conv: Conversation,
    text: string,
    uploads: AttachmentUpload[] | undefined,
    {
      scheduled,
      event,
      tracked,
      request,
      job,
      act,
      cardAnswer,
      externalBot,
    }: {
      scheduled?: boolean;
      event?: ScheduledEvent;
      tracked?: TrackedRun;
      request?: TaskRequest;
      job?: { event: string; wake: NonNullable<ChatMessage['job']> };
      /** The user sent it (`Act`); none for anything else (an automation's message, a job's end, a retry). */
      act?: Act;
      cardAnswer?: true;
      externalBot?: true;
    },
  ): void {
    this.refuseOutdated(conv.id, act);
    const queue = (conv.queue ??= []);
    if (queue.length >= MAX_QUEUE) throw new HttpError(409, t().queueFull(MAX_QUEUE));
    const files = scheduled ? writeAttachments(conv.id, this.store.scheduleFileData(conv.id)) : saveAttachments(conv.id, uploads);
    // Marked only when it joins a team's discussion: not a question written while the lead agent
    // designs the team, its design waits for confirmation, or the lead reviews the team's replies.
    // Nor while a run of the review alone starts or goes (Review again): no member answers in it.
    const midReply =
      (this.runs.has(conv.id) || this.claims.has(conv.id)) &&
      !this.designing.has(conv.id) &&
      !this.reviewing.has(conv.id) &&
      !this.reviewOnly.has(conv.id);
    queue.push({
      id: randomUUID(),
      author: { kind: 'user' },
      createdAt: Date.now(),
      parts: [...(text ? [{ type: 'text' as const, text }] : []), ...files],
      status: 'done',
      ...(midReply ? { queued: true } : {}),
      ...(scheduled ? { scheduled: true } : {}),
      ...(scheduled ? event : {}),
      // A background job's end, which Harness Relay sends (`jobEnded()`).
      ...(job ? { event: job.event, eventSource: 'job' as const, job: job.wake } : {}),
      // A tracking schedule's message: the run that sends it is that time's run (`carriedTracking`).
      ...(scheduled && tracked ? { tracked } : {}),
      ...(cardAnswer ? { cardAnswer: true as const } : {}),
      ...(externalBot ? { externalBot: true as const } : {}),
    });
    try {
      this.saveQueue(conv, request);
    } catch (err) {
      queue.pop();
      removeAttachments(conv.id, files);
      throw err;
    }
    // Sent by the user: they go on, and what the Stop left goes ahead of it once the chat is free (behind a team checks'
    // command, say). Anything else (a job's end, a retry, an automation's message, a card's answer a Stop came after)
    // waits on the hold (`stopGate()`).
    this.stopHold(conv.id, this.actorOf(conv.id, act));
  }

  private saveQueue(conv: Conversation, request?: TaskRequest): void {
    this.store.saveQueue(conv, request);
    this.hub.emit(conv.id, { type: 'queue', queue: conv.queue ?? [] });
  }

  /**
   * Post waiting messages, oldest first, and return them: before a turn, those for `recipients` —
   * one that @mentions only other agents waits for them, and the ones behind it wait too, so the
   * chat keeps the order they were sent in; when a run starts, those in `ids` (sent before it),
   * wherever they are — a scheduled message kept back while the user answers stays where it is, and
   * what the user wrote behind it still goes now.
   */
  private deliverQueued(
    conv: Conversation,
    which: { recipients: AgentConfig[]; scheduledOnly?: boolean } | { ids: Set<string> },
  ): ChatMessage[] {
    const queue = conv.queue ?? [];
    const posted: ChatMessage[] = [];
    for (let i = 0; i < queue.length;) {
      const next = queue[i]!;
      if ('ids' in which) {
        if (!which.ids.has(next.id)) {
          i++;
          continue;
        }
      } else {
        if (which.scheduledOnly && !next.scheduled) {
          i++;
          continue;
        }
        if (!isFor(next, which.recipients, conv.agents)) break;
      }
      // Posted before it leaves the saved queue: a crash in between keeps it once, as delivered.
      conv.messages.push(next);
      queue.splice(i, 1);
      this.store.saveMessage(conv.id, next, true);
      this.hub.emit(conv.id, { type: 'message', message: next });
      this.nameAfter(conv, next);
      posted.push(next);
    }
    if (posted.length) this.saveQueue(conv);
    return posted;
  }

  /**
   * Start a run for the messages still waiting, when nothing else is going on and the team may
   * answer (the lead agent's team design is not waiting for confirmation): messages written while the
   * team worked, or a schedule's message that came due while the lead agent reviewed, which the current
   * team answers. Returns whether it starts; a run that fails to start says why in the chat, and its
   * messages keep waiting.
   */
  private startQueued(conv: Conversation, act: Act | undefined, claims?: readonly TimerClaimToken[]): boolean {
    if (!conv.queue?.length || !this.mayStart(conv)) return false;
    const holds = this.userHolds(conv);
    // The user stopped the team: what waits is theirs to send (their next message or Continue takes it along), or goes
    // on a click of theirs that says it goes (Skip, a team confirmed: `act`).
    if (!stopGate(holds.stopped, this.actorOf(conv.id, act)).starts) return false;
    if (holds.designFailed) return false;
    // An agent asked the user something: what was written before the question waits for the answer.
    if (holds.pause) return false;
    // Team checks that did not pass hold what the user wrote meanwhile: they decide (Send, Skip, Fix).
    const scheduledQueueOnly = holds.checks;
    const eligible = scheduledQueueOnly ? conv.queue.filter((m) => m.scheduled) : conv.queue;
    if (!eligible.length) return false;
    // Handed back to the user at one of Relay's limits: what Relay sent by itself (a job's end) waits for them;
    // their own messages, and their automation's, go on, and take it along.
    if (holds.handedBack && eligible.every(relayMade)) return false;
    // Only non-user messages wait: if any of them came from an approval-refusing schedule or an unattended job,
    // fail closed and refuse approvals for the batch (a human message in the batch means they are here).
    const noHuman = eligible.every((m) => !byUser(m));
    const unattended = noHuman && eligible.some((m) => (m.scheduled ? conv.schedule?.approvals !== 'ask' : Boolean(m.job?.unattended)));
    const queuedExternalBot = noHuman && eligible.some((m) => Boolean(m.externalBot));
    this.startInBackground(conv, {
      act,
      queue: true,
      scheduledQueueOnly,
      keepTeam: true,
      refuseApprovals: unattended,
      ...(queuedExternalBot ? { externalBot: true } : {}),
      ...(claims ? { claims } : {}),
    });
    return true;
  }

  /**
   * The team the lead agent designed was confirmed (by the user, or at once): it answers the question
   * the design was for, with the messages waiting. A team designed for the schedule answers its message
   * when the schedule sends it: now only what the user wrote meanwhile. Returns whether a run starts. `act`: the user
   * confirmed it, or set the team by hand (`Act`); none when a run's end starts it, Harness Relay's own.
   */
  startConfirmed(
    conv: Conversation,
    refuseApprovals: boolean,
    act: Act | undefined,
    carry?: {
      unattended?: string;
      autonomous?: boolean;
      projectWake?: boolean;
      watchedJobWake?: boolean;
      externalBot?: boolean;
      forcedReadOnly?: boolean;
      userRequested?: boolean;
    },
  ): boolean {
    const design = conv.messages.findLast((m) => m.plan?.status === 'ready');
    if (design?.plan?.forSchedule) return this.startNext(conv, act);
    if (!stopGate(conv.heldByStop !== undefined, this.actorOf(conv.id, act)).starts) return false;
    if (!this.mayStart(conv)) return false;
    // A plan saved before schema 45 still belongs to the question before it, even if other
    // messages queued while it waited for confirmation.
    const question =
      design?.usageQuestionId ??
      (design && conv.messages.slice(0, conv.messages.indexOf(design)).findLast((m) => m.author.kind === 'user' && !m.queued)?.id);
    this.startInBackground(conv, {
      act,
      queue: true,
      keepTeam: true,
      refuseApprovals,
      usageQuestionId: question,
      ...(carry?.unattended ? { unattended: carry.unattended } : {}),
      ...(carry?.autonomous ? { autonomous: true } : {}),
      ...(carry?.projectWake ? { projectWake: true } : {}),
      ...(carry?.watchedJobWake ? { watchedJobWake: true } : {}),
      ...(carry?.externalBot ? { externalBot: true } : {}),
      ...(carry?.forcedReadOnly ? { forcedReadOnly: true } : {}),
      ...(carry?.userRequested !== undefined ? { userRequested: carry.userRequested } : {}),
    });
    return true;
  }

  /**
   * What holds the chat for the user, so that what Harness Relay would start there by itself waits for them: their Stop
   * (`stopped`, until the user goes on: `Conversation.heldByStop`), an agent's question (`pause`), a team design to confirm
   * (`plan`, which `mayStart()` also refuses) or one that failed, team checks that did not pass (they decide: Send, Skip
   * or Fix), the chat handed back at one of Relay's limits. Every start Harness Relay makes by itself reads them here,
   * wherever the chat comes free (`startWhenFree()`, a run's end): the messages waiting (`startQueued()`, which lets an
   * automation's through failed checks, and the user's own through a hand-back), a turn taken again after a usage limit
   * reset (`makeUpStepOf()`, whose note names what held it: `madeUpHeldBy()`), a job's end (`jobEnded()`); a project's
   * wake reads the Stop (`wakeThread()`).
   */
  private userHolds(conv: Conversation): UserHolds {
    return {
      stopped: conv.heldByStop !== undefined,
      pause: Boolean(conv.pause),
      plan: Boolean(pendingPlan(conv.messages)),
      designFailed: latestDesignSinceReply(conv.messages)?.status === 'failed',
      checks: Boolean(checksHold(conv.messages)),
      handedBack: handedBack(conv.messages),
    };
  }

  /** Something holds the chat for the user (`userHolds()`). */
  private heldForUser(conv: Conversation): boolean {
    return holdsForUser(this.userHolds(conv));
  }

  /** Nothing else is going on, and a team may answer (none is waiting for confirmation). */
  private mayStart(conv: Conversation): boolean {
    if (this.isBusy(conv.id) || this.closing || this.store.get(conv.id) !== conv) return false;
    return !pendingPlan(conv.messages) && (conv.agents.length > 0 || Boolean(conv.settings.autoTeam));
  }

  /** Start a run nobody waits for; one that fails to start says why in the chat. */
  /**
   * Starts a run without waiting for it, saying so in the chat when it cannot start; what it was to take over (a run
   * that handed over to it, `DurableCheckpoint.outcome`) ends as it ended then, unless Harness Relay is stopping (the
   * next start takes the step again). Its start is kept (`starting`) until it is set up or fails, for a timer's handler
   * to wait for before its claim is let go (`handleDurableTimer()`).
   */
  private startInBackground(conv: Conversation, opts: StartOptions, text = ''): void {
    const going = this.start(conv, text, opts)
      .catch((err: unknown) => {
        // Harness Relay stopping: what it was to start is taken again at the next start (a claimed timer, a run that
        // handed over), so the chat says nothing of a failure.
        if (this.closing) return;
        // Not found (deleted meanwhile), held back by the user's Stop, or already handed back at a soft budget cap: no failure to tell.
        const quiet = err instanceof HttpError && (err.status === 404 || err.code === STOP_HELD || err.code === BUDGET_EXCEEDED);
        // RFC-002 F3(b): transient start failures on a system project wake schedule up to 3 durable retries (30s, 2m, 10m).
        const isTransient = !quiet && !(err instanceof HttpError && err.status >= 400 && err.status < 500);
        const attempt = (opts.wakeRetryAttempt ?? 0) + 1;
        if (opts.taskWake && !('byUser' in opts.taskWake) && isTransient && attempt <= TASK_WAKE_RETRY_DELAYS.length) {
          this.requestTaskWake(conv.id, { kind: 'retry', attempt });
        } else if (!quiet) {
          this.systemNote(conv, t().runFailed((err as Error).message));
        }
        if (!this.deleting.has(conv.id)) this.endHandOverOf(conv.id);
        this.emitStatus(conv.id);
      })
      .finally(() => {
        if (this.starting.get(conv.id) === going) this.starting.delete(conv.id);
      });
    this.starting.set(conv.id, going);
  }

  /** The conversation's run that handed over ends as it ended, nothing having taken over (`endHandOver()`). */
  private endHandOverOf(convId: string): void {
    try {
      this.store.durable.endHandOver(convId);
    } catch (err) {
      console.error("[orchestrator] could not save a run's record at its end:", err);
    }
  }

  /**
   * Replace one of the user's messages and run the team again from there: the message and
   * everything after it are deleted. CLI sessions cannot be rewound, so every agent starts a
   * fresh session and is given the remaining history. Files the dropped turns changed stay as they are.
   */
  async resend(convId: string, messageId: string, rawText: string): Promise<void> {
    // The user's act, as their request reached the server (`userAct()`: refused here if a Stop of theirs came after it).
    const act = this.userAct(convId);
    const conv = this.getIdle(convId);
    this.syncDiscoveryLead(conv);
    const text = rawText.trim();
    const target = conv.messages.find((m) => m.id === messageId);
    if (target?.author.kind !== 'user') throw new HttpError(404, t().messageNotFound);
    // The edited message keeps its attached files.
    const files = target.parts.filter((p): p is AttachmentPart => p.type === 'attachment');
    if (!text && !files.length) throw new HttpError(400, t().emptyMessage);
    // A message sent with a skill keeps it while its `/name` stays in the edited text (`skillTyped()`): to its
    // member alone again, checked again as a new pick is (`resolveSkill()`); taken out, it is an ordinary message.
    // Sent with several, those still typed: two or more go as several again, one alone as one (to the member that
    // used it), none as an ordinary message.
    const typed = typedSkills(text, skillsOf(target) ?? []);
    const was = skillOf(target);
    const one =
      was && skillTyped(text, was.name) ? skillRequestOf(was) : typed.length === 1 ? this.againRequest(conv, typed[0]!, true) : undefined;
    const kept = one ? await this.resolveSkill(conv, one) : undefined;
    if (one && !kept) throw new HttpError(409, t().skillUnavailable);
    const uses =
      typed.length > 1
        ? await this.resolveSkills(
            conv,
            typed.map((u) => this.againRequest(conv, u)),
          )
        : undefined;
    if (typed.length > 1 && !uses) throw new HttpError(409, t().skillUnavailable);
    // Checking it may have asked a CLI: still idle (the team may have started meanwhile)?
    if (kept || uses) this.getIdle(convId);
    const sourceId = followUpId(target);
    const original = sourceId && conv.messages.find((m) => m.id === sourceId);
    const source =
      original &&
      !kept &&
      !uses &&
      !addressedFollowUp(
        text,
        conv.agents.map((a) => a.name),
      )
        ? followUpSource(original, conv.agents, this.leadSkillMember())
        : undefined;
    if (kept && this.isPaused(kept.agent.provider)) {
      throw new HttpError(409, t().memberPausedTurn(this.pausedLabel(kept.agent.provider)));
    }
    if (source && this.isPaused(source.agent.provider)) {
      throw new HttpError(409, t().memberPausedTurn(this.pausedLabel(source.agent.provider)));
    }
    if (!kept && !uses && !source && conv.agents.length > 0) {
      const mentioned = text ? parseMentions(text, conv.agents) : [];
      if (mentioned.length > 0 || !conv.settings.autoTeam) {
        const targets = mentioned.length ? mentioned : conv.agents;
        if (activeSpeakers(targets, (p) => this.isPaused(p)).length === 0) {
          throw new HttpError(
            409,
            targets.length === 1 ? t().memberPausedTurn(this.pausedLabel(targets[0]!.provider)) : t().allMembersPaused,
          );
        }
      }
    }
    await this.start(conv, text, {
      act,
      ...(source ? { followUp: source } : {}),
      ...(kept ? { only: [kept.agent], skill: kept.skill } : {}),
      ...(uses ? this.severalSkills(uses) : {}),
      beforePost: () => this.truncateFrom(conv, messageId, files),
      question: 'edited',
      files,
    });
  }

  /**
   * Let an agent answer again: its reply and everything after it are deleted (like editing a
   * message), then that agent speaks again — followed, outside relay mode, by the agents of the
   * same round whose replies were dropped with it.
   */
  async retry(convId: string, messageId: string): Promise<void> {
    // The user's act, as their request reached the server (`userAct()`: refused here if a Stop of theirs came after it).
    const act = this.userAct(convId);
    const conv = this.getIdle(convId);
    this.syncDiscoveryLead(conv);
    const index = conv.messages.findIndex((m) => m.id === messageId);
    const target = conv.messages[index];
    if (target?.author.kind !== 'agent') throw new HttpError(404, t().messageNotFound);
    const agentOf = (m: ChatMessage) => {
      const author = m.author;
      return author.kind === 'agent' ? this.agentById(conv, author.agentId) : undefined;
    };
    const first = agentOf(target);
    if (!first) throw new HttpError(400, t().retryAgentGone(target.agentName ?? 'agent'));
    if (this.isPaused(first.provider)) {
      throw new HttpError(409, t().memberPausedTurn(this.pausedLabel(first.provider)));
    }
    // A reply to a message sent with this member's skill: it answers again alone, with the skill, checked
    // again as a new pick is (`resolveSkill()`), as the run the skill started did (`Run.direct`).
    const asked = skillOf(conv.messages.find((m) => m.id === target.usageQuestionId));
    const skilled = asked?.agentId === first.id ? await this.resolveSkill(conv, skillRequestOf(asked)) : undefined;
    if (asked?.agentId === first.id && !skilled) throw new HttpError(409, t().skillUnavailable);
    // Checking it may have asked a CLI: still idle (the team may have started meanwhile)?
    if (skilled) this.getIdle(convId);
    const again = [first];
    if (conv.settings.mode !== 'relay' && !skilled) {
      for (const m of conv.messages.slice(index + 1)) {
        if (m.author.kind === 'user') break; // a later message started another run
        const a = agentOf(m);
        if (a && !this.isPaused(a.provider) && m.meta?.round === target.meta?.round && !again.some((x) => x.id === a.id)) again.push(a);
      }
    }
    const sourceId = followUpId(conv.messages.find((m) => m.id === target.usageQuestionId));
    const sourceMessage = sourceId && conv.messages.find((m) => m.id === sourceId);
    const source = sourceMessage ? followUpSource(sourceMessage, conv.agents, this.leadSkillMember()) : undefined;
    // A reply of a tracking schedule's run: answered again, it reports on the goal too.
    const tracking = target.tracked && { ...target.tracked, due: this.clock(), attempt: 0, retries: false };
    await this.start(conv, '', {
      act,
      beforePost: () => this.truncateFrom(conv, messageId),
      only: again,
      ...(skilled ? { skill: skilled.skill } : {}),
      ...(source?.agent.id === first.id && !skilled ? { followUp: source } : {}),
      usageQuestionId: target.usageQuestionId,
      ...(tracking ? { tracking } : {}),
    });
  }

  /** The last agent reply in the settled prefix, or a particular reply explicitly chosen in the chat. */
  branchPoint(convId: string, messageId?: string): BranchPoint | null {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    const index = this.branchIndex(conv, messageId);
    if (index < 0) return null;
    const reply = conv.messages[index]!;
    return { id: reply.id, createdAt: reply.createdAt, excerpt: textOf(reply).replace(/\s+/g, ' ').slice(0, 160) };
  }

  private branchIndex(conv: Conversation, messageId?: string): number {
    const open = this.runs.get(conv.id)?.turns;
    const unsettled = conv.messages.findIndex((m) => m.status === 'streaming' || open?.has(m.id));
    if (messageId === undefined) {
      const end = unsettled < 0 ? conv.messages.length : unsettled;
      return conv.messages.findLastIndex((m, i) => i < end && m.author.kind === 'agent');
    }
    const index = conv.messages.findIndex((m) => m.id === messageId);
    if (index < 0) throw new HttpError(404, t().messageNotFound);
    if (conv.messages[index]!.author.kind !== 'agent') throw new HttpError(400, t().branchOnlyReply);
    if (unsettled >= 0 && unsettled <= index) throw new HttpError(409, t().branchStreaming);
    return index;
  }

  /**
   * Branch the conversation from one of its agents' replies: a new conversation with a copy of the
   * messages up to and including that reply (new ids, the files attached to them copied, the commits
   * behind their file changes kept for it), the team, the settings and the "always allow" answers as
   * they are now, and the sidebar group (as the user's choice, so the lead agent does not sort it). It
   * goes on from there on its own: its agents start fresh sessions and are given the copied history on
   * their first turn, and a question the reply asked waits for the user's answer there (`branchPause`).
   * This conversation stays as it is and may go on replying meanwhile; only the turns up to the reply
   * branched from must be over. Files in the working directory are not rewound.
   */
  async branch(convId: string, messageId: string, kind: ConversationBranchKind = 'child'): Promise<Conversation> {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    const index = this.branchIndex(conv, messageId);
    // Deleting this conversation, and shutdown, wait for it: its attached files are being copied.
    const work = this.makeBranch(conv, index, kind);
    const pending = this.branching.get(convId) ?? new Set<Promise<Conversation>>();
    this.branching.set(convId, pending.add(work));
    try {
      return await work;
    } finally {
      pending.delete(work);
      if (!pending.size) this.branching.delete(convId);
    }
  }

  private async makeBranch(conv: Conversation, index: number, kind: ConversationBranchKind): Promise<Conversation> {
    const copied = conv.messages.slice(0, index + 1);
    const messages = copyMessages(copied);
    const worktrees = copiedWorktrees(conv, copied);
    const pause = kind === 'child' ? branchPause(conv, index) : undefined;
    // The branch waits for its own answer: steps and interactive ui cards answered here are answered again there.
    for (const m of askingReplies(messages, pause)) {
      if (stepsOfMessage(m)) delete stepsOfMessage(m)!.answer;
      for (const u of uiPartsOfMessage(m)) if (u.asks) delete u.answer;
    }
    // A branch of the conversation the reply was written in (this one, or one it was copied from).
    const titleOf = (from: string) => this.store.titleOf(from);
    const origin = (): ConversationBranch =>
      kind === 'topic'
        ? { fromId: conv.id, fromTitle: conv.title, afterId: messages[index]!.id, independent: true }
        : branchOrigin(conv, index, messages, titleOf);
    let branch = origin();
    const id = randomUUID();
    let chat: Conversation;
    try {
      await copyAttachments(conv.id, id, copied.flatMap(attachmentsOf));
      await copyShownFiles(conv.id, id, messages);
      // Worked out again in the same step as it is saved, while the copied messages are still here as
      // they were: a conversation it comes from that was deleted meanwhile, which only this
      // conversation waits for, is then known as deleted, with where it came from (`via`).
      if (copied.every((m, i) => conv.messages[i]?.id === m.id)) branch = origin();
      const now = Date.now();
      chat = {
        id,
        title: kind === 'topic' ? t().defaultTitle : t().branchTitle(branch.fromTitle).slice(0, 200),
        createdAt: now,
        updatedAt: now,
        agents: structuredClone(conv.agents),
        settings: structuredClone(conv.settings),
        messages,
        agentState: {},
        worktrees: {},
        ...(conv.allowRules?.length ? { allowRules: structuredClone(conv.allowRules) } : {}),
        ...(pause ? { pause } : {}),
        branch: { ...branch, ...worktrees },
      };
      this.store.create(chat);
    } catch (err) {
      removeAttachments(id);
      throw err;
    }
    this.store.placeBranch(id, kind === 'topic' ? conv.id : id, kind === 'topic');
    if (kind === 'child' && conv.taskRole && this.store.taskGroupOf(id)) {
      this.store.setTaskRole(id, conv.taskRole);
      chat = this.store.get(id) ?? chat;
    }
    // A branch that joined a project with a folder works in it, its team's worktree of it with its source's work:
    // its source's team's worktree when it worked there too, else its source's folder.
    const joined = this.store.taskGroupOf(id)?.task?.root;
    if (joined) {
      const from = conv.settings.cwd === joined ? this.projectWorktree(conv, joined)?.path : conv.settings.cwd;
      await this.giveProjectFolder(id, joined, from).catch((err) =>
        console.warn('[orchestrator] could not give a branch its project folder:', (err as Error).message),
      );
      // Its source's worktree copied: it has to share what its source had not.
      const source = conv.settings.cwd === joined ? this.store.taskUnshared(conv.id) : undefined;
      if (source !== undefined) this.store.setTaskUnshared(id, source);
      chat = this.store.get(id) ?? chat;
    }
    // The diffs of the copied replies stay viewable here, also once the original is deleted.
    const byRoot = new Map<string, string[]>();
    for (const m of messages) {
      for (const c of m.changes ?? []) byRoot.set(c.root, [...(byRoot.get(c.root) ?? []), c.base, c.head]);
    }
    for (const [root, commits] of byRoot) {
      await keepCommits(root, id, commits).catch((err) =>
        console.warn("[orchestrator] could not keep a branch's snapshot refs:", (err as Error).message),
      );
    }
    return chat;
  }

  private getIdle(convId: string): Conversation {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    this.checkAvailable(convId, t().busy);
    if (conv.agents.length === 0 && !conv.settings.autoTeam) throw new HttpError(400, t().noAgents);
    return conv;
  }

  /**
   * Drop a message and everything after it, and make every agent start over. `keep`: attached files
   * that live on in the edited message.
   */
  private truncateFrom(conv: Conversation, messageId: string, keep: AttachmentPart[] = []): void {
    const index = conv.messages.findIndex((m) => m.id === messageId);
    if (index < 0) throw new HttpError(404, t().messageNotFound);
    const dropped = conv.messages.splice(index);
    this.store.deleteMessages(
      conv.id,
      dropped.map((m) => m.id),
    );
    // Abort and drop private side follow-ups attached to truncated replies (DB rows cascaded already).
    const droppedIds = new Set(dropped.map((m) => m.id));
    const abortedByThread = new Map<string, Promise<void>>();
    for (const r of this.sideFollowUpRuns.values()) {
      if (r.convId === conv.id && droppedIds.has(r.messageId)) {
        r.abort.abort();
        abortedByThread.set(r.threadId, r.done);
      }
    }
    if (conv.sideFollowUps?.length) {
      const keptThreads: SideFollowUpThread[] = [];
      for (const th of conv.sideFollowUps) {
        if (droppedIds.has(th.messageId)) {
          const inflight = abortedByThread.get(th.id);
          if (inflight) void inflight.finally(() => removeSideAttachments(conv.id, th.id));
          else removeSideAttachments(conv.id, th.id);
        } else {
          keptThreads.push(th);
        }
      }
      conv.sideFollowUps = keptThreads.length ? keptThreads : undefined;
    }
    // Their background jobs stop, nobody woken: the cards that followed them are gone. A job of theirs that ended
    // already has its end waiting in the queue, which goes too: nothing in the chat speaks of that job any more.
    const droppedJobs = new Set(dropped.flatMap((m) => m.parts.flatMap((p) => (p.type === 'job' ? [p.id] : []))));
    for (const id of droppedJobs) if (this.jobs.get(id)?.convId === conv.id) this.jobs.stop(id, t().jobs.stopped);
    if (conv.queue?.some((m) => m.job && droppedJobs.has(m.job.id))) {
      conv.queue = conv.queue.filter((m) => !(m.job && droppedJobs.has(m.job.id)));
      this.saveQueue(conv);
    }
    // What those replies asked to send goes with them, and the notes they saved are set aside.
    this.outbox?.discardFor(
      conv.id,
      dropped.map((m) => m.id),
    );
    this.memory.dropReplies(
      conv.id,
      dropped.map((m) => m.id),
    );
    const kept = new Set(keep.map((p) => p.id));
    removeAttachments(
      conv.id,
      dropped.flatMap((m) => m.parts.filter((p): p is AttachmentPart => p.type === 'attachment' && !kept.has(p.id))),
    );
    void this.forgetChanges(conv, dropped).catch((err) =>
      console.warn('[orchestrator] snapshot ref cleanup failed:', (err as Error).message),
    );
    for (const agentId of new Set([...Object.keys(conv.agentState), ...conv.agents.map((a) => a.id)])) {
      const was = conv.agentState[agentId];
      // What each CLI's state folder was written with stays recorded: those folders are not emptied here.
      const state: AgentSessionState = {
        provider: was?.provider,
        permission: was?.permission,
        ...(was?.byCli ? { byCli: was.byCli } : {}),
        seen: [],
      };
      conv.agentState[agentId] = state;
      this.store.saveAgentState(conv.id, agentId, state);
    }
    // Parallel worktrees hold the dropped turns' work: start them again from the working directory.
    for (const [agentId, list] of Object.entries(conv.worktrees)) {
      // The team's own stand in for the working directories, whose files a rewind leaves as they are:
      // kept while a reply that changed them is left; rewound past every one, what they hold goes.
      if (agentId === TEAM_WORKTREE && conv.messages.some((m) => madeIn(m, list))) continue;
      for (const w of list) {
        w.needsReset = true;
        this.store.saveWorktree(conv.id, agentId, w);
      }
      // A project's chat: what its team had not shared went with them.
      if (agentId === TEAM_WORKTREE && list.length && projectFolderOf(this.store, conv)) this.store.setTaskUnshared(conv.id, false);
    }
    // Whatever question the team waited on is answered by starting over from here.
    conv.pause = undefined;
    // A branch whose copied messages were dropped: they now end with the last one left, if any, and
    // with nothing left of the conversation it was branched from, it is a branch of the one further up.
    if (conv.branch) {
      const cut = branchAfterCut(conv, new Set(dropped.map((m) => m.id)));
      const moved = cut && cut.fromId !== conv.branch.fromId;
      // Under another conversation now: by its title now, as a branch made there would be.
      const next = moved ? { ...cut, fromTitle: this.store.titleOf(cut.fromId) ?? cut.fromTitle } : cut;
      if (!isDeepStrictEqual(next, conv.branch)) {
        // Still called "Branch · …", it is named after where it comes from now, or with nothing copied
        // left it is a new chat; either way the message that comes next names it.
        if (isBranchTitle(conv.title, conv.branch.fromTitle) && (moved || !next)) {
          conv.title = next ? t().branchTitle(next.fromTitle).slice(0, 200) : t().defaultTitle;
        }
        conv.branch = next;
        this.store.saveMeta(conv);
      }
    }
    this.hub.emit(conv.id, { type: 'snapshot', conversation: forClient(conv), running: false, activeAgentIds: [] });
  }

  /**
   * Whether a run first has the lead agent design the team (auto team): when the conversation has no
   * team yet; for a question of the user's own sent while nothing runs (also with "stop and ask this
   * instead", which stops the team first), unless it answers an agent's question or @mentions members
   * of the current team; and on Continue after a design was stopped. A retry, a schedule, a confirmed
   * team and messages written while the team worked (delivered to its next turns, or answered in a
   * run of their own after it) keep the current team.
   */
  private designs(conv: Conversation, text: string, opts: StartOptions): boolean {
    if (opts.only || opts.followUp) return false;
    // Several skills picked for the message: the lead agent arranges the team for them, whoever set the team.
    if (opts.skillsDesign) return true;
    if (!conv.settings.autoTeam) return false;
    if (opts.designSchedule) return true;
    // Answering or skipping a resumable pause (matching mode, including a built-in skill's lead-member pause in a teamless chat) resumes it.
    if (conv.pause && conv.pause.mode === conv.settings.mode && opts.question !== 'edited') return false;
    if (conv.agents.length === 0) return true;
    if (opts.keepTeam) return false;
    if (opts.question) return parseMentions(text, conv.agents).length === 0;
    return designOwed(conv.messages);
  }

  /**
   * The configured lead member (`settings.lead`) as an agent for Harness Relay's built-in skills:
   * always uses the lead's CLI, account, model and effort, even in a chat whose team has no member on it.
   */
  private leadSkillMember(): AgentConfig {
    const lead = this.settings.leadFor('doctor');
    return {
      id: LEAD_SKILL_AGENT_ID,
      name: t().leadSkillName,
      provider: lead.provider,
      role: t().leadSkillRole,
      ...(lead.model ? { model: lead.model } : {}),
      ...(lead.effort ? { effort: lead.effort } : {}),
      ...(lead.account ? { account: lead.account } : {}),
    };
  }

  /** A member of `conv`, or the configured lead member when `id` is `LEAD_SKILL_AGENT_ID`. */
  private agentById(conv: Pick<Conversation, 'agents'>, id: string): AgentConfig | undefined {
    return id === LEAD_SKILL_AGENT_ID ? this.leadSkillMember() : conv.agents.find((a) => a.id === id);
  }

  /**
   * The lead member alone, for a meeting summary the user asked of it in a chat with no team yet (an
   * auto team's first question): a member on the lead agent's CLI, account, model and effort, named after
   * its CLI as the templates name a member, for `send()`'s `soleMember`. None when the chat has a team,
   * a design waits for confirmation, the chat is busy (the summary waits in the queue), or the lead agent
   * could not run now (its CLI or account unavailable, out of its limits), as a design finds it: the
   * summary then goes as before, to the team the lead agent designs.
   */
  /**
   * Builds the lead member alone synchronously (0ms) for the Decision Model `firstQuestion`
   * fast-path, avoiding `planner.context()`'s multi-second full CLI/account/MCP probe on the
   * HTTP request path.
   */
  private fastLeadMember(conv: Conversation): AgentConfig | undefined {
    if (conv.agents.length || pendingPlan(conv.messages)) return undefined;
    const lead = this.settings.lead;
    if (this.isPaused(lead.provider)) return undefined;
    return {
      id: randomUUID(),
      name: providerLabel(lead.provider, this.settings.customAcp.list()).split(' ')[0]!,
      provider: lead.provider,
      role: t().leadAloneRole,
      ...(lead.model ? { model: lead.model } : {}),
      ...(lead.effort ? { effort: lead.effort } : {}),
      ...(lead.account ? { account: lead.account } : {}),
    };
  }

  async leadAlone(conv: Conversation, { ignoreBusy = false }: { ignoreBusy?: boolean } = {}): Promise<AgentConfig | undefined> {
    if (conv.agents.length || pendingPlan(conv.messages) || (!ignoreBusy && this.isBusy(conv.id))) return undefined;
    const lead = this.settings.lead;
    if (this.isPaused(lead.provider)) return undefined;
    try {
      const ctx = await this.planner.context(conv.settings.cwd, conv.settings.extraCwds, true, conv.settings.permission);
      if (!memberAvailable(ctx, lead, false, conv.settings.permission)) return undefined;
    } catch {
      return undefined;
    }
    return {
      id: randomUUID(),
      name: providerLabel(lead.provider, this.settings.customAcp.list()).split(' ')[0]!,
      provider: lead.provider,
      role: t().leadAloneRole,
      ...(lead.model ? { model: lead.model } : {}),
      ...(lead.effort ? { effort: lead.effort } : {}),
      ...(lead.account ? { account: lead.account } : {}),
    };
  }

  /**
   * What a CLI loads by itself in `cwd` as the account's runs leave it, from the planner's source
   * (`NativeSetupService.known()`: the last answer, the CLI asked only when there is none): undefined when
   * there is no source, the CLI could not be asked, or it did not answer within `SKILL_NATIVE_WAIT_MS` (it
   * goes on, and its answer is kept for the next time).
   */
  private async nativeFor(
    p: Provider,
    cwd: string,
    account: string | undefined,
    addDirs: readonly string[],
  ): Promise<{ probe?: NativeProbe; unknown?: 'late' | 'failed' }> {
    if (!this.planner.native) return {};
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>((done) => (timer = setTimeout(() => done('late'), SKILL_NATIVE_WAIT_MS)));
    try {
      const got = await Promise.race([this.planner.native(p, cwd, account || undefined, addDirs), late]);
      if (got === 'late') return { unknown: 'late' };
      const said = probeCompleteness(got);
      return said === 'late' || said === 'failed' ? { probe: got, unknown: said } : { probe: got };
    } catch {
      return { unknown: 'failed' };
    } finally {
      clearTimeout(timer);
    }
  }

  /** The tool library's skills a member gets, when it can read them (they are read from their SKILL.md). */
  private librarySkills(
    settings: Pick<ConversationSettings, 'permission'>,
    agent: Pick<AgentConfig, 'provider' | 'tools' | 'account' | 'permission'>,
  ): SkillInfo[] {
    const memberPerm = effectiveMemberPermission(settings.permission, agent.permission);
    const { nativeOff, nativeItems } = this.settings.runNative(agent.provider, agent.account, memberPerm);
    return canReadFiles(agent.provider, nativeOff, nativeItems) ? this.settings.tools.forAgent(agent).skills : [];
  }

  /**
   * One member's skills for the `/` menu (`skillGroup()`), in the chat's folders and permission. Without a
   * folder (New chat's, not made yet) no CLI is asked, and none of its own skills is listed.
   * Built-in skills (`builtin: true`) are included only for the lead member.
   */
  private async memberSkills(settings: SkillSettings, agent: AgentConfig, builtin = false): Promise<SkillMenuGroup> {
    const { cwd, extraCwds = [] } = settings;
    const native = cwd
      ? await this.nativeFor(agent.provider, cwd, this.settings.resolveAccount(agent.provider, agent.account), extraCwds)
      : {};
    return skillGroup({
      agentId: agent.id,
      provider: agent.provider,
      name: agent.name,
      ...(builtin ? { doctor: t().doctorDescription } : {}),
      library: this.librarySkills(settings, agent),
      cli: cliSkillOptions(native.probe),
      ...(native.unknown ? { unknown: native.unknown } : {}),
    });
  }

  /** Whether the configured lead member's CLI is currently available to run built-in skills at `permission`. */
  private async leadSkillAvailable(permission: Permission = 'read-only'): Promise<boolean> {
    const doctorLead = this.settings.leadFor('doctor');
    if (this.isPaused(doctorLead.provider)) return false;
    if (!this.hasPlanner) return true;
    try {
      const ctx = await this.planner.context(undefined, undefined, false, permission);
      return ctx.available.includes(doctorLead.provider);
    } catch {
      return false;
    }
  }

  /**
   * The message box's `/` menu: in a chat with a team, the configured lead member's built-in skills first
   * followed by each team member's own skills (library + CLI); in a chat with no team yet (auto team),
   * each CLI the lead agent could choose, the lead agent's first (with built-in skills on the lead's CLI only).
   * Asks no CLI that answered before, not even in the background (`known()`); one never asked is asked once.
   */
  async skillMenu(convId: string): Promise<SkillMenu> {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    if (conv.agents.length) {
      const lead = this.leadSkillMember();
      const active = activeSpeakers(conv.agents, (p) => this.isPaused(p));
      const [leadOk, members] = await Promise.all([
        this.leadSkillAvailable(conv.settings.permission),
        Promise.all(active.map((a) => this.memberSkills(conv.settings, a, false))),
      ]);
      return { groups: [...(leadOk ? [leadSkillGroup(lead.provider, lead.name, t().doctorDescription)] : []), ...members] };
    }
    if (!conv.settings.autoTeam) return { groups: [] };
    return this.teamlessMenu(conv.settings);
  }

  /**
   * New chat's `/` menu, before the chat is made: what a chat with no team yet in these folders and with this
   * permission lists (`teamlessMenu()`), which is what a skill picked there is checked against once the chat
   * is made with it (`resolveSkill()`). Without a folder (one New chat will create) no CLI is asked.
   */
  async newChatSkillMenu(settings: SkillSettings): Promise<SkillMenu> {
    return this.teamlessMenu(settings);
  }

  /**
   * The `/` menu of a chat with no team yet: each CLI the lead agent could choose, the lead agent's first
   * (the only one given Harness Relay's built-in skills), with what the member a skill picked there would
   * get (`newMemberOn()`), named after its CLI.
   */
  private async teamlessMenu(settings: SkillSettings): Promise<SkillMenu> {
    // Which CLIs and accounts the lead agent could choose: no CLI asked what it loads here (that is `known()`'s).
    const ctx = await this.planner.context(undefined, undefined, false, settings.permission);
    const lead = this.settings.leadFor('doctor').provider;
    const order = [...ctx.available].filter((p) => !this.isPaused(p)).sort((a, b) => Number(b === lead) - Number(a === lead));
    const groups = await Promise.all(
      order.map(async (p) => {
        const member = this.newMemberOn(ctx, p);
        const group = await this.memberSkills(settings, member, p === lead);
        const { agentId: _none, ...rest } = group;
        return { ...rest, name: providerLabel(p, this.settings.customAcp.list()) };
      }),
    );
    return { groups };
  }

  /**
   * The member a skill the user picked goes to, and the skill as the message keeps it: for a built-in skill,
   * always the configured lead member (`LEAD_SKILL_AGENT_ID`, leaving `conv.agents` untouched); otherwise one
   * of the chat's members, or in a chat with no team yet a member made for the CLI (`skillMember()`), which
   * becomes the chat's team of one. Refused when the skill is not in that member's menu now.
   */
  private async resolveSkill(
    conv: Conversation,
    req: SkillRequest,
  ): Promise<{ agent: AgentConfig; sole: boolean; skill: SkillInvocation } | undefined> {
    if (req.source === 'builtin') {
      if (!isDoctor(req.name)) return undefined;
      if (req.agentId) {
        if (req.agentId !== LEAD_SKILL_AGENT_ID || (!conv.agents.length && !conv.settings.autoTeam)) return undefined;
      } else if (req.provider && !conv.agents.length && conv.settings.autoTeam) {
        if (req.provider !== this.settings.leadFor('doctor').provider) return undefined;
      } else {
        return undefined;
      }
      if (!(await this.leadSkillAvailable(conv.settings.permission))) return undefined;
      const agent = this.leadSkillMember();
      return { agent, sole: false, skill: { name: DOCTOR_SKILL, source: 'builtin', agentId: agent.id, agentName: agent.name } };
    }
    let agent: AgentConfig | undefined;
    let sole = false;
    if (req.agentId) agent = conv.agents.find((a) => a.id === req.agentId);
    else if (req.provider && !conv.agents.length && conv.settings.autoTeam) {
      if (this.isPaused(req.provider)) return undefined;
      agent = await this.skillMember(req.provider, conv.settings.permission);
      sole = true;
    }
    if (!agent || this.isPaused(agent.provider) || !(await this.offers(conv.settings, agent, req))) return undefined;
    return { agent, sole, skill: { name: req.name, source: req.source, agentId: agent.id, agentName: agent.name } };
  }

  /**
   * One of a message's several skills asked for again (an edit): built-in skills always go to the configured
   * lead member; left `alone` (the only one still typed), for the member that used it; with others, for that
   * member in a team set by hand, else for its CLI (the lead member designs the team again). For its CLI when
   * that member is gone.
   */
  private againRequest(conv: Conversation, u: SkillUse, alone = false): SkillRequest {
    if (u.source === 'builtin') return { name: u.name, source: 'builtin', agentId: LEAD_SKILL_AGENT_ID };
    const member = (alone || !conv.settings.autoTeam) && conv.agents.find((a) => a.id === u.agentId);
    return { name: u.name, source: u.source, ...(member ? { agentId: member.id } : { provider: u.provider }) };
  }

  /** Whether a member has the skill in its `/` menu now (`memberSkills()`), in these settings. */
  private async offers(settings: SkillSettings, agent: AgentConfig, req: Pick<SkillRequest, 'name' | 'source'>): Promise<boolean> {
    if (req.source === 'builtin')
      return isDoctor(req.name) && agent.id === LEAD_SKILL_AGENT_ID && (await this.leadSkillAvailable(settings.permission));
    if (agent.id === LEAD_SKILL_AGENT_ID || this.isPaused(agent.provider)) return false;
    if (req.source === 'library') return this.librarySkills(settings, agent).some((k) => k.name === req.name);
    return (await this.memberSkills(settings, agent, false)).skills.some((k) => k.source === 'cli' && k.name === req.name);
  }

  /**
   * A message's several skills (`SkillUse`), each checked as one pick is (`resolveSkill()`): built-in skills
   * always stay on the configured lead member; one picked for a member of the team is that member's, one picked
   * for a CLI (in a chat with auto team) is for the member the lead member's design gives it. None when one is
   * not in its menu now, two share a name, there are more than `SKILL_MENU_LIMITS.perMessage`, or one is for a
   * CLI in a chat whose team is set by hand.
   */
  async resolveSkills(conv: Pick<Conversation, 'agents' | 'settings'>, reqs: readonly SkillRequest[]): Promise<SkillUse[] | undefined> {
    if (reqs.length > SKILL_MENU_LIMITS.perMessage || new Set(reqs.map((r) => r.name)).size !== reqs.length) return undefined;
    // Each checked at once, not in turn: a CLI's own may take a while to answer (`SKILL_NATIVE_WAIT_MS`).
    const uses = await Promise.all(
      reqs.map(async (req): Promise<SkillUse | undefined> => {
        if (req.source === 'builtin') {
          if (!isDoctor(req.name)) return undefined;
          if (req.agentId) {
            if (req.agentId !== LEAD_SKILL_AGENT_ID || (!conv.agents.length && !conv.settings.autoTeam)) return undefined;
          } else if (req.provider && conv.settings.autoTeam) {
            if (req.provider !== this.settings.leadFor('doctor').provider) return undefined;
          } else {
            return undefined;
          }
          if (!(await this.leadSkillAvailable(conv.settings.permission))) return undefined;
          const lead = this.leadSkillMember();
          return { name: DOCTOR_SKILL, source: 'builtin', provider: lead.provider, agentId: lead.id, agentName: lead.name };
        }
        const member = req.agentId ? conv.agents.find((a) => a.id === req.agentId) : undefined;
        if (!member && req.provider && this.isPaused(req.provider)) return undefined;
        const agent =
          member ??
          (req.provider && !req.agentId && conv.settings.autoTeam
            ? await this.skillMember(req.provider, conv.settings.permission)
            : undefined);
        if (!agent || this.isPaused(agent.provider) || !(await this.offers(conv.settings, agent, req))) return undefined;
        return {
          name: req.name,
          source: req.source,
          provider: agent.provider,
          ...(member ? { agentId: member.id, agentName: member.name } : {}),
        };
      }),
    );
    return uses.every((u): u is SkillUse => Boolean(u)) ? uses : undefined;
  }

  /**
   * How a message with several skills goes (`StartOptions`): always to the team the lead member designs for it, in
   * a chat with auto team and with a team set by hand alike (its design waits for the user's confirmation unless
   * the chat uses one at once; declined, the team set by hand answers, each skill with the member it was picked for).
   */
  private severalSkills(uses: SkillUse[]): Pick<StartOptions, 'skills' | 'skillsDesign'> {
    return { skills: uses, skillsDesign: true };
  }

  /**
   * A message sent with several skills, now that the team that answers it is known (the lead member's design
   * confirmed, or declined and the team kept): who uses each (`assignSkills()`), kept on the message; a note
   * says which no member could use (none on their CLI), once.
   */
  private assignSkillsFor(conv: Conversation, run: Pick<Run, 'usageQuestionId'>): void {
    const asked = conv.messages.find((m) => m.id === run.usageQuestionId);
    const part = asked?.parts.find((p) => p.type === 'text');
    if (!asked || part?.type !== 'text' || !part.skills?.length) return;
    const plan = conv.messages.findLast((m) => m.plan?.status === 'ready' && m.usageQuestionId === asked.id && m.plan.confirmedAt)?.plan;
    const before = part.skills;
    const next = assignSkills(before, conv.agents, plan?.skills);
    if (isDeepStrictEqual(next, before)) return;
    part.skills = next;
    this.store.saveMessage(conv.id, asked, true);
    this.hub.emit(conv.id, { type: 'message', message: asked });
    const unused = next.filter((u, i) => u.unused && !before[i]?.unused);
    if (unused.length) {
      const clis = [...new Set(unused.map((u) => providerLabel(u.provider, this.settings.customAcp.list())))].join(', ');
      this.systemNote(conv, t().skillsUnused(unused.map((u) => `/${u.name}`).join(', '), clis));
    }
  }

  /**
   * The members a run's question's several skills are for (`MessagePart.skills`) that have not answered it yet: each
   * takes part as an @mentioned member does (`schedule()`, `relayStarters()`: in relay mode each starts; with members
   * the message @mentions, it is not left out), so that none given a skill goes without a turn. None in a direct run,
   * or for a question with one skill or none.
   */
  private skilledToStart(conv: Conversation, run: Pick<Run, 'usageQuestionId' | 'direct'>): AgentConfig[] {
    if (run.direct) return [];
    const asked = conv.messages.find((m) => m.id === run.usageQuestionId);
    const uses = skillsOf(asked) ?? [];
    if (!asked || uses.length < 2) return [];
    // A reply stopped or failed is no answer: that member still gets its turn (Continue).
    const answered = new Set(
      conv.messages.flatMap((m) =>
        m.usageQuestionId === asked.id && m.author.kind === 'agent' && m.status === 'done' ? [m.author.agentId] : [],
      ),
    );
    const list = conv.agents.filter((a) => !answered.has(a.id) && uses.some((u) => !u.unused && u.agentId === a.id));
    if (!answered.has(LEAD_SKILL_AGENT_ID) && uses.some((u) => !u.unused && u.agentId === LEAD_SKILL_AGENT_ID)) {
      list.unshift(this.leadSkillMember());
    }
    return list;
  }

  /**
   * The several skills a member uses for the message its run answers (`run.usageQuestionId`), and the key that
   * marks them told (`skill:<message id>`): told once, on the first of its turns that run gives it (not in a
   * later run's fresh session that reads that message again, whose question is another).
   */
  private skillsForTurn(conv: Conversation, run: Pick<Run, 'usageQuestionId' | 'direct'>, agent: AgentConfig, seen: Set<string>) {
    if (run.direct) return undefined;
    const asked = conv.messages.find((m) => m.id === run.usageQuestionId);
    const key = asked && `skill:${asked.id}`;
    if (!key || seen.has(key)) return undefined;
    const uses = (skillsOf(asked) ?? []).filter((u) => u.agentId === agent.id);
    return uses.length ? { uses, key } : undefined;
  }

  /**
   * A member on `p` for a skill picked in a chat with no team yet: the lead agent's model, effort and account
   * when it is the lead agent's CLI, else the account new members of it get and its own defaults. None when the
   * lead agent could not choose that CLI now. Asks no CLI what it loads (the planner's context without a folder).
   */
  private async skillMember(p: Provider, permission?: Permission): Promise<AgentConfig | undefined> {
    let ctx: PlannerContext;
    try {
      ctx = await this.planner.context(undefined, undefined, false, permission);
    } catch {
      return undefined;
    }
    return ctx.available.includes(p) ? this.newMemberOn(ctx, p) : undefined;
  }

  /** The member a chat with no team gets on `p` for a skill (`skillMember()`), as the `/` menu lists it too. */
  private newMemberOn(ctx: Pick<PlannerContext, 'accounts'>, p: Provider): AgentConfig {
    const lead = this.settings.lead;
    const own = p === lead.provider;
    const account = own ? lead.account : ctx.accounts?.[p]?.[0] || undefined;
    return {
      id: randomUUID(),
      name: providerLabel(p, this.settings.customAcp.list()).split(' ')[0]!,
      provider: p,
      role: t().skillAloneRole,
      ...(own && lead.model ? { model: lead.model } : {}),
      ...(own && lead.effort ? { effort: lead.effort } : {}),
      ...(account ? { account } : {}),
    };
  }

  /** What a member's turn is told of the skill the user picked for it (`doctorSection()`, `skillSection()`). */
  private async skillNote(conv: Conversation, agent: AgentConfig, skill: Pick<SkillInvocation, 'name' | 'source'>): Promise<string> {
    if (skill.source === 'builtin') return doctorSection(await this.doctorClis(conv));
    if (skill.source === 'library')
      return skillSection(skill.name, 'library', this.librarySkills(conv.settings, agent).find((k) => k.name === skill.name)?.file);
    return skillSection(skill.name, 'cli');
  }

  /**
   * The doctor's report (`DoctorCli`): each CLI the chat can use, as its members' accounts run it, and every
   * other CLI the lead agent could choose as the member a skill would get there (`newMemberOn()`); what each
   * loads by itself as Harness Relay runs it (the last answer, asked once when there is none: `known()`), and
   * what the tool library gives its members, each with the tools the team editor gave it (all they get).
   */
  private async doctorClis(conv: Conversation): Promise<DoctorCli[]> {
    const { cwd, extraCwds = [] } = conv.settings;
    let ctx: PlannerContext | undefined;
    try {
      ctx = await this.planner.context(undefined, undefined, false, conv.settings.permission);
    } catch {
      ctx = undefined;
    }
    const pairs = new Map<string, { provider: Provider; account: string; members: AgentConfig[] }>();
    for (const a of conv.agents) {
      const account = this.settings.resolveAccount(a.provider, a.account);
      const key = `${a.provider}\0${account}`;
      const pair = pairs.get(key) ?? { provider: a.provider, account, members: [] };
      pair.members.push(a);
      pairs.set(key, pair);
    }
    // Always include the configured doctor lead's own (provider, account) pair even if team members use another account.
    const lead = this.settings.leadFor('doctor');
    const leadAccount = this.settings.resolveAccount(lead.provider, lead.account);
    const leadKey = `${lead.provider}\0${leadAccount}`;
    if (!pairs.has(leadKey) && (!ctx || ctx.available.includes(lead.provider))) {
      pairs.set(leadKey, { provider: lead.provider, account: leadAccount, members: [] });
    }
    for (const p of ctx?.available ?? []) {
      if ([...pairs.values()].some((x) => x.provider === p)) continue;
      const account = this.settings.resolveAccount(p, this.newMemberOn(ctx!, p).account);
      pairs.set(`${p}\0${account}`, { provider: p, account, members: [] });
    }
    return Promise.all(
      [...pairs.values()].map(async ({ provider, account, members }) => {
        const native = await this.nativeFor(provider, cwd, account || undefined, extraCwds);
        const pairPerm = members.length
          ? members.reduce<Permission>((best, m) => {
              const eff = effectiveMemberPermission(conv.settings.permission, m.permission);
              return permissionAbove(eff, best) ? eff : best;
            }, 'read-only')
          : conv.settings.permission;
        const run = this.settings.runNative(provider, account || undefined, pairPerm);
        // The lead member's own agent config, on its own CLI and account: what the lead's runs use instead.
        const leadOwn =
          provider === lead.provider && account === leadAccount && lead.native
            ? this.settings.leadSkillNative(provider, account || undefined, conv.settings.permission)
            : undefined;
        // What the library gives them: each member's own tools, all of it; a CLI with no member here, its defaults.
        const given = (members.length ? members : [{ provider, account: account || undefined }]).map((m) => ({
          tools: this.settings.tools.forAgent(m),
          skills: this.librarySkills(conv.settings, m).map((k) => k.name),
        }));
        const union = <T>(lists: T[][]): T[] => [...new Set(lists.flat())];
        const fileBytes: Record<string, number> = {};
        for (const f of native.probe?.memory.slice(0, 60) ?? []) {
          try {
            const st = statSync(f.path);
            if (st.isFile()) fileBytes[f.path] = st.size;
          } catch {
            /* not there now */
          }
        }
        const problem =
          native.unknown === 'late'
            ? 'it did not answer in time'
            : native.probe?.problems.length
              ? native.probe.problems.map((x) => nativeProblemText(provider, x)).join('; ')
              : native.unknown === 'failed'
                ? 'it could not be asked'
                : undefined;
        return {
          provider,
          account,
          accountLabel: this.settings.accountLabel(provider, account) || (account ? account : 'default'),
          members: members.map((m) => m.name),
          ...(native.probe ? { setup: native.probe } : {}),
          ...(problem ? { problem } : {}),
          nativeOff: run.nativeOff,
          nativeItems: run.nativeItems,
          nativeOn: run.nativeOn,
          ...(leadOwn ? { leadOwn } : {}),
          library: {
            mcpServers: union(given.map((g) => g.tools.mcpServers.map((m) => m.name))),
            skills: union(given.map((g) => g.skills)),
            memoryChars: Math.max(...given.map((g) => g.tools.memory?.length ?? 0)),
            relayGroups: union(given.map((g) => [...g.tools.relayGroups])),
          },
          fileBytes,
        };
      }),
    );
  }

  /** Compact recent chats (first user question + adopted team) for the blank-chat decision gate. */
  private recentTeamExamples(excludeConvId: string, limit = 30): FirstQuestionExample[] {
    const out: FirstQuestionExample[] = [];
    for (const summary of this.store.list(() => false)) {
      if (out.length >= limit) break;
      if (summary.id === excludeConvId) continue;
      const c = this.store.get(summary.id);
      if (!c || !c.agents.length) continue;
      const firstUser = c.messages.find((m) => m.author.kind === 'user' && !m.suggested && textOf(m).trim());
      const hasAgentReply = c.messages.some((m) => m.author.kind === 'agent' && m.status === 'done');
      if (!firstUser || !hasAgentReply) continue;
      const teamSummary =
        c.agents.length === 1
          ? `solo (${c.agents[0]!.name})`
          : `${c.agents.length}-agent ${c.settings.mode} (${c.agents.map((a) => a.name).join(', ')})`;
      out.push({ question: textOf(firstUser), teamSummary });
    }
    return out;
  }

  /** The chat's team becomes `member` alone (the lead member alone, `leadAlone()`), or none again. */
  private setSoleMember(conv: Conversation, member: AgentConfig | undefined): void {
    conv.agents = member ? [member] : [];
    conv.updatedAt = Date.now();
    this.store.saveMeta(conv);
    this.emitConversation(conv);
  }

  /**
   * Name a meeting chat after its summary, once a run answered the summary request (`isMeetingSummaryRequest()`):
   * the user's latest message, or the question the latest reply went on with after the user answered a member
   * (`usageQuestionId`). From the latest reply to it that has a title of its own (`meetingSummaryTitleFrom()`),
   * only while the chat (and so far the meeting) keeps its default title, so never over a title the user gave.
   */
  private nameMeetingChat(conv: Conversation): void {
    const meeting = this.meetings?.get(conv.id);
    if (!meeting || !isDefaultMeetingTitle(conv.title)) return;
    const at = conv.messages.findLastIndex((m) => m.author.kind === 'user');
    if (at < 0) return;
    let replies: ChatMessage[] | undefined;
    if (isMeetingSummaryRequest(textOf(conv.messages[at]!))) replies = conv.messages.slice(at + 1);
    else {
      // An answer to a member that asked the user while summarizing: the replies that went on with the summary.
      const asked = conv.messages.findLast((m) => m.author.kind === 'agent')?.usageQuestionId;
      const request = asked ? conv.messages.findIndex((m) => m.id === asked) : -1;
      if (request >= 0 && conv.messages[request]!.author.kind === 'user' && isMeetingSummaryRequest(textOf(conv.messages[request]!))) {
        replies = conv.messages.slice(request + 1).filter((m) => m.usageQuestionId === asked);
      }
    }
    const title = replies && meetingSummaryTitleFrom(replies);
    if (!title) return;
    conv.title = title;
    if (isDefaultMeetingTitle(meeting.title)) this.meetings?.update(conv.id, { title });
    this.emitConversation(conv);
  }

  /** Start a run that posts `text` (if any) as the user's message; see `StartOptions`. */
  private async start(conv: Conversation, text: string, opts: StartOptions): Promise<void> {
    const { beforePost, files = [] } = opts;
    // The user's Stop holds the chat (`stopGate()`): only the user acting starts a run there; every other start waits
    // for them. A run a restart carries on is no new start: one the user stopped is never carried on (`recoveryStep()`'s
    // `stopped`, from its own record).
    if (!opts.restart) {
      // The user's own act, which a Stop they pressed while it was on its way calls off, held or not.
      this.refuseOutdated(conv.id, opts.act);
      if (!stopGate(conv.heldByStop !== undefined, this.actorOf(conv.id, opts.act)).starts)
        throw new HttpError(409, t().stopHeld, STOP_HELD);
    }
    // Soft budget hierarchy gate (Conversation -> Project -> Schedule, plus autonomous fallback when unconfigured)
    // before any reservation, message post, or durable run.
    const scheduleSources = new Set<string>();
    const directScheduleSource =
      opts.unattended ?? opts.scheduleSource ?? opts.restart?.record.unattended ?? (opts.scheduled ? conv.id : undefined);
    if (directScheduleSource) scheduleSources.add(directScheduleSource);
    const eligibleQueued = opts.queue ? (conv.queue ?? []).filter((m) => (m.scheduled ? !conv.pause : !opts.scheduledQueueOnly)) : [];
    for (const m of eligibleQueued) {
      if (m.scheduled) scheduleSources.add(conv.id);
      if (m.job?.automation) scheduleSources.add(m.job.automation);
    }
    const isWatchedJobMsg = (m: ChatMessage): boolean => m.eventSource === 'job' && !m.job?.automation && !m.job?.unattended;
    const queuedHasNoHuman = eligibleQueued.length > 0 && eligibleQueued.every((m) => !byUser(m));
    const queuedAutomation = queuedHasNoHuman && eligibleQueued.some((m) => m.scheduled || Boolean(m.job?.automation));
    const queuedUnattendedRefusal =
      queuedHasNoHuman && eligibleQueued.some((m) => (m.scheduled && conv.schedule?.approvals !== 'ask') || Boolean(m.job?.unattended));
    const autonomousStart =
      !opts.act &&
      (Boolean(directScheduleSource) ||
        Boolean(opts.refuseApprovals) ||
        Boolean(opts.autonomous) ||
        Boolean(opts.projectWake) ||
        Boolean(opts.watchedJobWake) ||
        Boolean(opts.externalBot) ||
        Boolean(opts.autoFix) ||
        Boolean(opts.jobWake) ||
        Boolean(opts.openingSource === 'exploration') ||
        Boolean(opts.taskWake && !('byUser' in opts.taskWake)) ||
        Boolean(
          opts.restart?.record.autonomous ||
          opts.restart?.record.projectWake ||
          opts.restart?.record.watchedJobWake ||
          opts.restart?.record.externalBot ||
          opts.restart?.record.refuseApprovals ||
          opts.restart?.record.unattended ||
          opts.restart?.record.autoFix,
        ) ||
        (eligibleQueued.length > 0 && eligibleQueued.every(relayMade) && !text.trim() && files.length === 0));
    const interactiveProjectWake =
      !opts.act &&
      !directScheduleSource &&
      !opts.refuseApprovals &&
      !opts.autoFix &&
      !opts.jobWake &&
      opts.openingSource !== 'exploration' &&
      (Boolean(opts.taskWake && !('byUser' in opts.taskWake)) || Boolean(opts.projectWake) || Boolean(opts.restart?.record.projectWake)) &&
      !opts.restart?.record.unattended &&
      !opts.restart?.record.refuseApprovals &&
      !opts.restart?.record.autoFix &&
      eligibleQueued.every((m) => !m.scheduled && m.eventSource !== 'job' && !m.autoFix);
    const watchedJobStart =
      !opts.act &&
      !directScheduleSource &&
      !opts.refuseApprovals &&
      !opts.autoFix &&
      !opts.taskWake &&
      opts.openingSource !== 'exploration' &&
      !opts.restart?.record.unattended &&
      !opts.restart?.record.refuseApprovals &&
      !opts.restart?.record.autoFix &&
      !queuedAutomation &&
      !queuedUnattendedRefusal &&
      ((Boolean(opts.jobWake) && !opts.jobWake!.automation && !opts.jobWake!.unattended) ||
        Boolean(opts.watchedJobWake) ||
        Boolean(opts.restart?.record.watchedJobWake) ||
        (queuedHasNoHuman && eligibleQueued.every(isWatchedJobMsg) && !text.trim() && files.length === 0));
    const budgetHit = scheduleSources.size
      ? [...scheduleSources].map((id) => this.checkBudgetHit(conv, { scheduleSourceId: id, autonomous: autonomousStart })).find(Boolean)
      : this.checkBudgetHit(conv, { autonomous: autonomousStart });
    if (budgetHit) {
      const msg = this.handleBudgetExceeded(conv, budgetHit);
      throw new HttpError(409, msg, BUDGET_EXCEEDED);
    }
    if (!opts.restart && this.syncDiscoveryLead(conv)) {
      const refreshed = conv.agents[0];
      if (refreshed && opts.only) {
        opts = { ...opts, only: opts.only.map((a) => (a.id === refreshed.id ? refreshed : a)) };
      }
      if (refreshed && opts.followUp && opts.followUp.agent.id === refreshed.id) {
        opts = { ...opts, followUp: { ...opts.followUp, agent: refreshed } };
      }
    }
    // The lead member alone, in a chat that still has no team: its team of one from now on.
    let sole = opts.soleMember && !conv.agents.length ? opts.soleMember : undefined;
    let only = opts.followUp ? [opts.followUp.agent] : sole ? [sole] : opts.only;
    const convId = conv.id;
    // A run that designs the team writes nothing (the lead agent is read-only and nobody else
    // speaks), so it locks nothing.
    let planning = !opts.restart && !opts.reviewOnly && (Boolean(opts.checkPlan) || (!sole && this.designs(conv, text, opts)));
    // Reserved until the run is registered, so a settings change or an apply cannot slip in while the
    // workspace (or the optional keep-team gate) is prepared, and a delete waits for it; a message sent
    // meanwhile waits in the queue.
    const release = this.reserve(convId);
    // A carried-on run's record is named by the hold around its start (`holdForCarryOn()`), held all through it.
    const claim = this.claims.claim(convId);
    if (opts.reviewOnly) this.reviewOnly.add(convId);
    // Messages queued from now on were sent after this one: they wait for the first turn. When the
    // user answers an agent's question, scheduled messages stay queued too: the run picks up where
    // the team stopped, so they wait for a turn of an agent they are for, or for a run of their own.
    const ahead = opts.queue
      ? new Set((conv.queue ?? []).filter((m) => (m.scheduled ? !conv.pause : !opts.scheduledQueueOnly)).map((m) => m.id))
      : undefined;
    let lockRoots: string[] | undefined;
    let run: Run | undefined;
    let posted: ChatMessage[] = [];
    let resume: Schedule | undefined;
    let tracking: TrackedRun | undefined;
    let runId: string | undefined;
    // From here on, whatever throws lets go of the claim and the reservation (`finally`), a database write included.
    try {
      if (sole) this.setSoleMember(conv, sole);
      const forcedReadOnly = Boolean(opts.forcedReadOnly || opts.restart?.record.forcedReadOnly);
      const runExternalBot = Boolean(
        opts.externalBot || opts.restart?.record.externalBot || (queuedHasNoHuman && eligibleQueued.some((m) => Boolean(m.externalBot))),
      );
      const fastUnattended = isUnattendedRun({
        autonomous: autonomousStart || runExternalBot,
        unattended: Boolean(directScheduleSource) || (!opts.act && queuedAutomation),
        refuseApprovals:
          Boolean(opts.refuseApprovals) || Boolean(opts.restart?.record.refuseApprovals) || (!opts.act && queuedUnattendedRefusal),
        autoFix: Boolean(opts.autoFix || opts.restart?.record.autoFix),
        projectWake: interactiveProjectWake,
        watchedJobWake: watchedJobStart,
        externalBot: runExternalBot,
      });
      const fastBasePerm = runExternalBot ? this.effectiveExternalBotPerm(conv).permission : conv.settings.permission;
      const fastEditAllowed =
        fastBasePerm !== 'full' ||
        !fastUnattended ||
        relayFolderRefusal({ ...conv.settings, permission: 'edit' }, agentFolderOptions(this.settings)) === undefined;
      const fastCeiling = effectiveTurnPermission(fastBasePerm, fastUnattended, fastEditAllowed, forcedReadOnly);
      const membersRunnableAtFastCeiling = async (members: readonly AgentConfig[]): Promise<boolean> => {
        if (members.some((a) => this.isPaused(a.provider))) return false;
        const needsCheck = members.some(
          (a) => isOpenProvider(a.provider) && effectiveMemberPermission(fastCeiling, a.permission) !== 'full',
        );
        if (!needsCheck) return true;
        if (!this.hasPlanner) return true;
        try {
          const checkCtx = await this.planner.context(undefined, undefined, false, fastCeiling);
          return members.every((a) => memberAvailable(checkCtx, a, false, fastCeiling));
        } catch {
          return false;
        }
      };
      const decCfg = this.settings.decisionModel();
      let preDecision: DecisionUsage | undefined;
      if (decCfg && planning && !opts.checkPlan && !opts.designSchedule && !opts.skillsDesign && conv.agents.length > 0 && text.trim()) {
        const keepDecision = await decideKeepTeam(
          decCfg,
          {
            question: text,
            agents: conv.agents,
            mode: conv.settings.mode,
            recentHistory: historyForLead(conv.messages.slice(-6)),
          },
          undefined,
          undefined,
          (trace) => {
            preDecision = trace;
          },
        );
        if (this.deleting.has(convId) || this.store.get(convId) !== conv) {
          throw new HttpError(404, t().conversationNotFound);
        }
        if (this.closing) throw new HttpError(503, t().shuttingDown);
        if (keepDecision === 'keep' && (await membersRunnableAtFastCeiling(conv.agents))) planning = false;
      } else if (
        decCfg &&
        planning &&
        !opts.checkPlan &&
        !opts.designSchedule &&
        !opts.skillsDesign &&
        !sole &&
        conv.agents.length === 0 &&
        text.trim()
      ) {
        const examples = selectFirstQuestionExamples(text, this.recentTeamExamples(convId));
        const firstDecision = await decideFirstQuestionSolo(decCfg, { question: text, examples }, undefined, undefined, (trace) => {
          preDecision = trace;
        });
        if (this.deleting.has(convId) || this.store.get(convId) !== conv) {
          throw new HttpError(404, t().conversationNotFound);
        }
        if (this.closing) throw new HttpError(503, t().shuttingDown);
        if (firstDecision === 'lead_alone') {
          const fastSole = this.fastLeadMember(conv);
          if (fastSole && (await membersRunnableAtFastCeiling([fastSole]))) {
            sole = fastSole;
            only = [fastSole];
            this.setSoleMember(conv, fastSole);
            planning = false;
          }
        }
      }
      if (planning) this.designing.add(convId);
      // The review alone or a forced read-only run writes nothing: it reads the folders as they are, making no repository.
      const ws = opts.reviewOnly || forcedReadOnly ? await this.readWorkspace(conv) : await this.prepareWorkspace(conv);
      // The repositories the team would write in, taking turns there (not in parallel mode's worktrees).
      const writes = ws.folders && !ws.isolated && !planning && !forcedReadOnly ? rootsOf(ws) : undefined;
      // Its own worktrees still hold work that is not applied: it goes on there, whoever writes in the folders.
      const pending = writes ? await this.teamWorkPending(conv, writes) : false;
      // Deleted meanwhile (the delete may even have finished already), or the server is stopping.
      if (this.deleting.has(convId) || this.store.get(convId) !== conv) {
        throw new HttpError(404, t().conversationNotFound);
      }
      if (this.closing) throw new HttpError(503, t().shuttingDown);
      // A turn taken again that the user called off while this run was set up (the reply's Cancel cancels the claimed
      // timer, `LIVE`): its member takes no turn, and with none left no run starts. Nothing is awaited from here to the
      // run's record, so a Cancel lands before this check or finds the timer fired by `createRun()`.
      let keptTakes: NonNullable<NonNullable<StartOptions['madeUp']>['takes']> | undefined;
      if (opts.madeUp?.takes) {
        const claimed = new Map(
          this.store.durable
            .liveTimers(convId)
            .filter((x) => makeUpTimerStillClaimed(x.status))
            .map((x) => [x.id, x.generation ?? 0]),
        );
        keptTakes = opts.madeUp.takes.filter((x) => claimed.get(x.timerId) === x.generation);
        const still = new Set(keptTakes.map((x) => x.agentId));
        only = only?.filter((a) => still.has(a.id));
        if (!only?.length) throw new HttpError(404, t().messageNotFound);
      }
      /** Why the team moves into its own worktrees now: another conversation is writing in its folders. */
      let teamNote: string | undefined;
      let dropTeamWorktrees = false;
      // Checked and taken at once, with nothing awaited between: no other run can take them meanwhile.
      const decide = (roots: string[], own: boolean) => {
        const taken = own ? undefined : this.lockHolder(roots, conv);
        ws.isolated = own || Boolean(taken);
        ws.team = ws.isolated;
        if (taken) {
          teamNote = t().teamWorktreeNote(taken.title, taken.root);
          // Its worktrees hold nothing of the team's: made again from the folders as they are now, not
          // kept from snapshots the other conversation has written past since.
          for (const w of conv.worktrees[TEAM_WORKTREE] ?? []) {
            if (w.needsReset) continue;
            w.needsReset = true;
            this.store.saveWorktree(conv.id, TEAM_WORKTREE, w);
          }
        }
        if (ws.isolated) return;
        lockRoots = roots;
        this.lockDirs(lockRoots, conv);
        dropTeamWorktrees = Boolean(conv.worktrees[TEAM_WORKTREE]?.length);
      };
      // A chat that explores a suggestion, which may run with no one watching, never takes the folders from the
      // user's own chats: its team works in its own worktree, and what it changes reaches them once applied. A
      // project's chat working in its folder never writes there either: its team works in its own worktree of
      // it, which it shares back (`shareWork()`).
      const ownWorktree = exploresSuggestion(conv) || projectFolderOf(this.store, conv) !== undefined;
      // The review alone writes nothing: it takes no folder, and reads the team's work where it is.
      if (writes && opts.reviewOnly) ws.isolated = ws.team = pending || ownWorktree;
      else if (writes) decide(writes, pending || ownWorktree);
      beforePost?.();
      // A rewind (a resend or a retry) dropped what the team's worktrees held, marking them for a reset:
      // it writes in the folders again, unless another conversation does (or it never writes there, above).
      if (writes && pending && !conv.worktrees[TEAM_WORKTREE]?.some((w) => !w.needsReset && writes.includes(w.root))) {
        decide(writes, ownWorktree);
      }
      // Continue and answers to a waiting member stay with the original question, including after reload.
      const previous = conv.messages.findLast((m) => m.usageQuestionId || (m.author.kind === 'user' && !m.queued));
      const previousQuestion = previous?.usageQuestionId ?? previous?.id;
      // A start whose claim was stopped before it posts leaves what it took in the queue (the tray), so waiting
      // messages are never posted and abandoned behind "Stopped." and stay ready for Stop and send now or the next send.
      if (ahead && !claim.stopped) posted = this.deliverQueued(conv, { ids: ahead });
      const own = this.postUserMessage(
        conv,
        text,
        files,
        opts.scheduled,
        {
          ...(opts.event !== undefined ? { event: opts.event } : {}),
          ...(opts.event !== undefined && opts.eventSource ? { eventSource: opts.eventSource } : {}),
          ...(opts.jobWake ? { job: opts.jobWake } : {}),
        },
        opts.request,
        {
          ...(opts.autoFix ? { autoFix: { attempt: opts.autoFix, of: this.settings.limits().checkAutoFixes } } : {}),
          ...(opts.taskWake ? { taskWake: opts.taskWake } : {}),
          ...(opts.openingSource ? { openingSource: opts.openingSource } : {}),
          ...(opts.uiReply ? { uiReply: opts.uiReply } : {}),
          ...(opts.cardAnswer ? { cardAnswer: true } : {}),
          ...(opts.externalBot ? { externalBot: true } : {}),
        },
        opts.followUp,
        opts.skill,
        opts.skills,
      );
      if (own) posted.push(own);
      else if (opts.request) this.store.recordTask(opts.request, convId, false);
      if (teamNote) this.systemNote(conv, teamNote);
      // A run a restart carries on takes no pause, nor reads one: one the chat has then is for other members, which it
      // waits for beside the run (`RunResume.answersOne`). Its kind is its record's. A start stopped before posting
      // anything leaves `conv.pause` intact too, so a waiting question or `<steps>` card is not lost.
      const paused = opts.restart || (claim.stopped && !posted.length) ? undefined : conv.pause;
      const pausedTracked = paused?.tracked;
      const pausedFollowUp = paused?.followUp;
      const pausedDirect = paused?.direct;
      const resumed = paused && this.takePause(conv, posted, only, planning, opts.answers);
      resume = resumed?.schedule ?? opts.restart?.schedule;
      const restarted = opts.restart?.record;
      const pausedChecks = resumed ? this.pendingPauseChecks(conv) : undefined;
      tracking = opts.tracking ?? this.carriedTracking(conv, posted, opts, pausedTracked, planning);
      // The run's record (`durable_runs`): a new one, which ends whatever the conversation's runs left unsettled, or
      // the one a restart carries on.
      const signalId = opts.signalId;
      // What started it is its record's: a run a restart carries on is what it was (a turn taken again, say).
      const origin = opts.restart ? this.store.durable.getRun(opts.restart.runId)?.origin : (opts.origin ?? originOf(opts));
      // Whether it ends the user's Stop (`stopGate()`): their act, unless they pressed Stop while it was on its way or set
      // up (which stops it below when it was the team's Stop: `claim.stopped`), the hold kept (`actorOf()`).
      const goesOn = !opts.restart && conv.heldByStop !== undefined && this.actorOf(convId, opts.act) === 'user';
      const noHumanPosted = posted.every((m) => !byUser(m));
      const postedAutomation = noHumanPosted ? posted.find((m) => m.scheduled || m.job?.automation) : undefined;
      const schedApprovals = (opts.scheduleSource ? this.store.get(opts.scheduleSource) : conv)?.schedule?.approvals;
      const postedUnattendedRefusal =
        noHumanPosted &&
        posted.some(
          (m) => (m.scheduled && (m === own ? Boolean(opts.refuseApprovals) : schedApprovals !== 'ask')) || Boolean(m.job?.unattended),
        );
      const runUnattended =
        opts.unattended ??
        (postedAutomation ? (postedAutomation.scheduled ? (opts.scheduleSource ?? convId) : postedAutomation.job!.automation!) : undefined);
      const runRefuseApprovals = Boolean((opts.refuseApprovals || postedUnattendedRefusal) && noHumanPosted);
      const runWatchedJobWake =
        !opts.act &&
        noHumanPosted &&
        !runUnattended &&
        !runRefuseApprovals &&
        !opts.autoFix &&
        ((posted.length > 0 && posted.every(isWatchedJobMsg)) || (watchedJobStart && posted.length === 0));
      const builtRun: Run = {
        followUp: opts.followUp?.text.slice(0, 600) ?? ((resume && pausedFollowUp) || restarted?.followUp ? '' : undefined),
        ...(runDirect(Boolean(opts.skill), Boolean(resume), Boolean(pausedDirect)) || restarted?.direct ? { direct: true as const } : {}),
        usageQuestionId:
          opts.usageQuestionId ??
          // A run that posts no message of its own says what it answers (a turn taken again, a run a restart carries
          // on): never the newest one guessed.
          (opts.madeUp
            ? opts.madeUp.question
            : (restarted?.question ?? (resumed || opts.autoFix ? previousQuestion : posted[0]?.id) ?? previousQuestion)),
        abort: new AbortController(),
        active: new Set(),
        turns: new Set(),
        ws,
        lockRoots,
        ...(dropTeamWorktrees ? { dropTeamWorktrees } : {}),
        // Only while nothing the user wrote starts it: when they write, they are here.
        ...(runRefuseApprovals ? { refuseApprovals: true } : {}),
        ...(autonomousStart && noHumanPosted ? { autonomous: true } : {}),
        ...(interactiveProjectWake && noHumanPosted && !runUnattended && !runRefuseApprovals ? { projectWake: true } : {}),
        ...(runWatchedJobWake ? { watchedJobWake: true } : {}),
        ...(forcedReadOnly ? { forcedReadOnly: true } : {}),
        ...(planning ? { designs: true } : {}),
        ...(opts.reviewOnly ? { reviewOnly: opts.reviewOnly } : {}),
        ...(opts.checkPlan ? { checkPlan: opts.checkPlan } : {}),
        ...(planning && opts.designSchedule && conv.schedule ? { designFor: conv.schedule.text } : {}),
        ...(tracking ? { tracking: { ...tracking, from: conv.messages.length } } : {}),
        from: conv.messages.length,
        ...(pausedChecks ? { pausedChecks } : {}),
        // An automation's run: its own messages, a background job's end that one of its runs started, or a turn it put
        // off until a usage limit reset, taken again.
        ...(runUnattended ? { unattended: runUnattended } : {}),
        ...(opts.scheduledQueueOnly ? { scheduledQueueOnly: true } : {}),
        ...(opts.fixChecks ? { fixChecks: opts.fixChecks } : {}),
        ...(opts.autoFix ? { autoFix: opts.autoFix } : {}),
        // Carrying on a run a stop cut off: what it could do and whom it was for, as it was, and one more restart.
        ...(restarted
          ? {
              ...(restarted.refuseApprovals ? { refuseApprovals: true } : {}),
              ...(restarted.unattended ? { unattended: restarted.unattended } : {}),
              ...(restarted.autonomous ? { autonomous: true } : {}),
              ...(restarted.projectWake ? { projectWake: true } : {}),
              ...(restarted.watchedJobWake ? { watchedJobWake: true } : {}),
              ...(restarted.externalBot ? { externalBot: true } : {}),
              ...(restarted.forcedReadOnly ? { forcedReadOnly: true } : {}),
              ...(restarted.scheduledQueueOnly ? { scheduledQueueOnly: true } : {}),
              ...(restarted.fixChecks ? { fixChecks: restarted.fixChecks } : {}),
              ...(restarted.autoFix ? { autoFix: restarted.autoFix } : {}),
              cutOff: new Set(opts.restart!.cutOff),
            }
          : {}),
        durableRunId: opts.restart?.runId ?? '',
        origin: origin!,
        ...(opts.wakeReasons?.length ? { wakeReasons: [...opts.wakeReasons] } : {}),
        userRequested: opts.restart
          ? opts.restart.userRequested
          : Boolean(
              opts.userRequested ||
              opts.request ||
              (opts.taskWake && 'byUser' in opts.taskWake) ||
              opts.wakeReasons?.includes('approved') ||
              !QUIET_ORIGINS.includes(origin!),
            ),
        needAtStart: needsOf({
          running: false,
          waiting: this.isWaiting(conv.id),
          confirmTeam: Boolean(pendingPlan(conv.messages)),
          asking: Boolean(conv.pause),
          blocked: false,
          handedBack: handedBack(conv.messages),
        }),
        replyStart: conv.messages.length,
        ...(runExternalBot ? { externalBot: true } : {}),
        ...(signalId ? { signalId } : {}),
        ...(origin === 'usage_reset' ? { madeUp: true } : {}),
        done: Promise.resolve(),
      };
      const runWakeReasons = wakeReasonsOf({
        origin: origin!,
        causes: opts.wakeReasons,
        cutOff: Boolean(opts.restart),
      });
      if (runWakeReasons.length) builtRun.wakeReasons = runWakeReasons;
      // Precompute the starting turn schedule and initial `resume` checkpoint synchronously so `createRun()`
      // writes the run record, starting checkpoint, unattended provenance, and Stop release in ONE SQLite
      // transaction — closing the SIGKILL window between `createRun()` and `execute()`'s starting checkpoint.
      const initialUnattendedEnd = this.unattendedProvenance(conv, builtRun);
      let initialResume: RunResume | undefined;
      if (!opts.restart && !planning && !opts.reviewOnly && !builtRun.tracking?.retries) {
        this.assignSkillsFor(conv, builtRun);
        const s = this.turnSchedule(conv, posted, builtRun, only, resume);
        builtRun.precomputedSchedule = s;
        initialResume = this.buildResumeCheckpoint(conv, builtRun, s, startPlace(conv.settings.mode, s));
      }
      const inFlightTracking = tracking?.retries && this.store.get(tracking.sourceId)?.schedule?.goal ? tracking : undefined;
      runId =
        opts.restart?.runId ??
        this.store.durable.createRun({
          conversationId: convId,
          origin: origin!,
          ...(runWakeReasons.length ? { wakeReasons: runWakeReasons } : {}),
          phase: planning ? 'planning' : opts.reviewOnly ? 'lead_review' : 'turns',
          // What it designs, for a restart that cuts it off to say what to press (`cutOffKind()`).
          checkpoint: {
            ...(signalId ? { signalId } : {}),
            // Stopped by the user while it was set up (`claims.stop()`): never carried on by a restart either.
            ...(claim.stopped ? { stopped: true as const } : {}),
            ...(initialResume ? { resume: initialResume } : {}),
            ...(initialUnattendedEnd ? { unattendedEnd: initialUnattendedEnd } : {}),
            ...(inFlightTracking ? { tracking: inFlightTracking } : {}),
            userRequested: builtRun.userRequested !== false,
            ...(planning
              ? {
                  design: designOf({
                    checkPlan: Boolean(opts.checkPlan),
                    designSchedule: Boolean(opts.designSchedule),
                    skillsDesign: Boolean(opts.skillsDesign),
                  }),
                }
              : {}),
            lang: currentLang(),
          },
          // The run takes the signal that started it with its record: its end settles it (`endRunRecord()`).
          ...(signalId ? { signalId } : {}),
          ...(opts.claims ? { claims: opts.claims } : {}),
          // The user goes on (`stopGate()`): their act ends the Stop's hold, written with this record, so that the two
          // are never apart.
          ...(goesOn ? { alongside: () => this.store.saveHeldByStop({ ...conv, heldByStop: undefined }) } : {}),
        }).id;
      builtRun.durableRunId = runId;
      run = builtRun;
      if (goesOn) delete conv.heldByStop;
      // Log `turn_made_up` (`step: 'take'`) and clear the reply's retry label as soon as `createRun()` committed.
      if (keptTakes) {
        for (const tk of keptTakes) {
          this.store.durable.appendEvent(conv.id, runId, 'turn_made_up', {
            agent: tk.agentName,
            step: 'take',
            tries: tk.tries,
          });
          const msg = tk.messageId ? conv.messages.find((m) => m.id === tk.messageId) : undefined;
          if (msg) this.clearLimitRetry(conv, msg);
        }
      }
      // For restarted runs (which skipped `createRun()`), still persist unattended provenance.
      if (opts.restart && initialUnattendedEnd) {
        this.store.durable.patchCheckpoint(runId, { unattendedEnd: initialUnattendedEnd });
      }
      this.markInFlight(tracking, runId);
      if (preDecision && run.usageQuestionId) this.recordDecision(conv, run.usageQuestionId, preDecision);
      // Persist human interaction BEFORE registering `run` in `this.runs` so a DB write failure never
      // leaves a ghost run registered in `this.runs` that `execute()` will never run.
      if (posted.some(byUser) && !opts.externalBot) this.noteHumanInteraction(conv);
      this.runs.set(convId, run);
      // Stopped while it was being set up: it ends as a run stopped does, its record and signal with it.
      if (claim.stopped) run.abort.abort();
    } catch (err) {
      if (run && this.runs.get(convId) === run) this.runs.delete(convId);
      // No run after all: its record ends (a carried-on one too), every signal delivered to it given back to whoever
      // started it, which fails it as a run that failed (`abortStart()`), unless the server is stopping (the next start
      // decides).
      if (runId && !this.runs.has(convId) && !this.closing) {
        try {
          this.store.durable.abortStart(runId);
        } catch (abortErr) {
          console.error('[orchestrator] abortStart failed after start error:', (abortErr as Error).message);
        }
      }
      if (lockRoots && !this.runs.has(convId)) this.unlockDirs(lockRoots, convId);
      this.designing.delete(convId);
      this.reviewOnly.delete(convId);
      // The lead member alone answered nothing: the chat has no team again.
      if (sole && !this.runs.has(convId) && conv.agents.length === 1 && conv.agents[0] === sole) this.setSoleMember(conv, undefined);
      throw err;
    } finally {
      // Its claim goes, a Stop that found no run with it.
      this.claims.unclaim(convId, claim);
      release();
      // No run after all: a hand-back that came meanwhile is written now (the run's end would have).
      if (!this.runs.has(convId)) {
        this.takeHandBack(conv, false);
        this.replyTimeoutStep(conv);
      }
    }
    this.emitStatus(conv.id);

    const activeRun = run!;
    const entryPoint: RunEntryPoint = activeRun.externalBot
      ? 'external-bot'
      : activeRun.followUp !== undefined
        ? 'follow-up'
        : activeRun.origin === 'schedule'
          ? 'schedule'
          : activeRun.origin === 'event'
            ? 'event'
            : activeRun.origin === 'webhook'
              ? 'webhook'
              : activeRun.origin === 'project_wake'
                ? 'task-wake'
                : activeRun.origin === 'job'
                  ? 'job-wake'
                  : opts.restart
                    ? 'resume'
                    : 'user';
    let runThrew: string | undefined;
    activeRun.done = (async () => {
      if (activeRun.abort.signal.aborted) return;
      try {
        await this.admission.acquire(convId, entryPoint, this.settings.limits().globalMaxConcurrentRuns, activeRun.abort.signal);
      } catch (err) {
        if (activeRun.abort.signal.aborted) return;
        throw err;
      }
      if (activeRun.abort.signal.aborted) return;
      return this.execute(conv, posted, activeRun, only, resume);
    })()
      .catch((err) => {
        runThrew = (err as Error).message;
        console.error('[orchestrator] run failed:', err);
        this.systemNote(conv, t().runFailed(runThrew));
      })
      .finally(() => {
        try {
          // A review stopped says so on its card; one asked for again and stopped left its card as it was, its button
          // still there.
          if (activeRun.abort.signal.aborted && !activeRun.reviewing && !activeRun.reviewOnly) this.systemNote(conv, t().stoppedNote);
          // A hand-back that came while the team worked: now, before anything that waits may start.
          this.takeHandBack(conv, activeRun.abort.signal.aborted);
          // RFC-002: absolute expect-reply timeout hand-back runs BEFORE store.flush() and endRunRecord().
          this.replyTimeoutStep(conv);
          // RFC-003: deterministic quiet-pass & once-per-failure silence settlement BEFORE store.flush() and runs.delete().
          this.settleRunOutcome(conv, activeRun, runThrew);
          if (activeRun.meetingPromptedSeq !== undefined && activeRun.meetingPromptedSeq >= 0) {
            this.meetings?.markPrompted(conv.id, activeRun.meetingPromptedSeq);
          }
          // A meeting chat that kept its default title is named after its summary, whatever started the run that
          // answered the summary request: the summarize button, the queue, a team designed for it, Continue, a retry.
          if (!activeRun.abort.signal.aborted && !activeRun.designs) this.nameMeetingChat(conv);
          conv.updatedAt = Date.now();
          this.store.flush(conv.id);
          this.store.saveMeta(conv);
          if (this.hasBudgetScope(conv, activeRun.unattended)) this.emitConversation(conv);
        } catch (err) {
          console.error('[orchestrator] could not save the end of a run:', err);
        } finally {
          // Its record's end never keeps the chat held: a database that refuses it leaves the record for the next start.
          try {
            this.endRunRecord(conv, activeRun, runThrew);
          } catch (err) {
            console.error("[orchestrator] could not save a run's record at its end:", err);
          }
          if (activeRun.lockRoots) this.unlockDirs(activeRun.lockRoots, conv.id);
          this.finishing.add(convId);
          this.runs.delete(convId);
          this.admission.release(convId, this.settings.limits().globalMaxConcurrentRuns);
          this.designing.delete(convId);
          this.reviewOnly.delete(convId);
          this.hub.emitGlobal({ type: 'attention_changed', conversationId: convId, at: Date.now() });
          try {
            if (!this.closing && !this.deleting.has(conv.id)) this.syncDiscoveryLead(conv);
            // Checked before anything else starts in the folder (`checkCommandPin()` looks at once).
            for (const id of activeRun.pinChecks ?? []) void this.checkCommandPin(conv.id, id);
            if (activeRun.tracking) this.trackedRunEnded(conv, activeRun);
            // The lead agent tidies the long-term memory now and then, once runs have saved enough notes.
            if (!this.closing) this.memory.maybeTidy();
            // And looks through the chats for topics to suggest, once a day at most, when enough is new.
            if (!this.closing) this.suggestions.maybeLook();
            // What its end starts (`afterRunEnd()`). A stopped run's own next steps (a design's answer, a fix) never start;
            // what waits starts as wherever the chat comes free, which the Stop holds until the user goes on (a message
            // they sent as it wound down).
            const next = run.abort.signal.aborted
              ? this.startNext(conv, undefined)
              : this.afterRunEnd(
                  conv,
                  {
                    ...(run.answerNext
                      ? {
                          answerNext: {
                            refuseApprovals: Boolean(run.refuseApprovals),
                            ...(run.unattended ? { unattended: run.unattended } : {}),
                            ...(this.isAutonomousRun(run) ? { autonomous: true } : {}),
                            ...(run.projectWake && !this.isUnattendedRun(run) ? { projectWake: true } : {}),
                            ...(run.watchedJobWake && !this.isUnattendedRun(run) ? { watchedJobWake: true } : {}),
                            ...(run.externalBot ? { externalBot: true } : {}),
                            ...(run.forcedReadOnly ? { forcedReadOnly: true } : {}),
                            ...(run.userRequested !== undefined ? { userRequested: run.userRequested } : {}),
                          },
                        }
                      : {}),
                    ...(run.autoFixNext ? { autoFixNext: run.autoFixNext } : {}),
                  },
                  this.unattendedProvenance(conv, run),
                );
            if (conv.botSource && this.externalBotListeners.size > 0 && !this.closing && !this.deleting.has(conv.id)) {
              const waitingApproval = this.isWaiting(conv.id);
              const hasPendingPlan = Boolean(pendingPlan(conv.messages));
              const askingUser = Boolean(conv.pause);
              const isHandedBack = handedBack(conv.messages);
              const hasPendingOutbox = conv.messages.some((m) => m.parts.some((p) => p.type === 'outbox' && p.status === 'pending'));
              const needsUser = waitingApproval || hasPendingPlan || askingUser || isHandedBack || hasPendingOutbox;
              const hasContinuation = Boolean(next && (activeRun.answerNext || activeRun.autoFixNext));
              if (
                externalBotRunEndWebhookAllowed({
                  hasContinuation,
                  aborted: activeRun.abort.signal.aborted,
                  waitingApproval,
                  alreadyNotifiedInWait: Boolean(activeRun.notifiedApprovalWait),
                })
              ) {
                const lastAgent = [...conv.messages].reverse().find((m) => m.author.kind === 'agent');
                const isError = Boolean(runThrew || lastAgent?.status === 'error');
                const summaryText =
                  lastAgent?.parts
                    .filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text')
                    .map((p) => p.text)
                    .join('\n')
                    .trim()
                    .slice(0, 600) ||
                  runThrew ||
                  '';
                const status = needsUser ? 'needs_user' : isError ? 'error' : 'done';
                this.emitExternalBotEvent(conv, status, summaryText, needsUser || isError);
              }
            }
            if (!next) {
              // Nothing took over from it: its record ends as it ended.
              if (!this.closing && !this.deleting.has(conv.id)) this.endHandOverOf(conv.id);
              this.emitStatus(conv.id);
            }
            this.trace(conv);
          } finally {
            this.finishing.delete(convId);
          }
        }
      });
  }

  /**
   * What a run's end starts, the live run's or the one a restart takes in its place (`recoverRun()`), in one place: the
   * team the lead agent just designed answers at once, when it needs no confirmation (`answerNext`); a fix of the team
   * checks the run failed (`autoFixNext`); else the messages sent while the team replied that no turn took, or a project
   * chat's messages from the board. When none of these starts, a project's task is done for now: the user's review, or
   * the tasks waiting for it go on (`taskRunEnded()`). Whether something started.
   */
  private afterRunEnd(
    conv: Conversation,
    next: {
      answerNext?: {
        refuseApprovals: boolean;
        unattended?: string;
        autonomous?: boolean;
        projectWake?: boolean;
        watchedJobWake?: boolean;
        externalBot?: boolean;
        forcedReadOnly?: boolean;
        userRequested?: boolean;
      };
      autoFixNext?: NonNullable<Run['autoFixNext']>;
    },
    unattendedFrom?: { unattended: string; refuseApprovals?: boolean },
  ): boolean {
    const started = next.answerNext
      ? this.startConfirmed(conv, next.answerNext.refuseApprovals, undefined, {
          ...(next.answerNext.unattended ? { unattended: next.answerNext.unattended } : {}),
          ...(next.answerNext.autonomous ? { autonomous: true } : {}),
          ...(next.answerNext.projectWake ? { projectWake: true } : {}),
          ...(next.answerNext.watchedJobWake ? { watchedJobWake: true } : {}),
          ...(next.answerNext.externalBot ? { externalBot: true } : {}),
          ...(next.answerNext.forcedReadOnly ? { forcedReadOnly: true } : {}),
          ...(next.answerNext.userRequested !== undefined ? { userRequested: next.answerNext.userRequested } : {}),
        })
      : next.autoFixNext
        ? this.startAutoFix(conv, next.autoFixNext)
        : this.startNext(conv, undefined);
    if (!started) this.taskRunEnded(conv, unattendedFrom);
    return started;
  }

  /**
   * What starts by itself once the chat is free, in one order wherever it comes free (a run's end, a carried-on run's
   * hold let go, a schedule's command or a folder's hold let go, a request's reservation let go (`exclusive()`), the
   * team checks over or skipped, a schedule's team confirmed, a job's end looked at again): the messages that waited
   * first (`startQueued()`, which nothing else calls), then a turn put off until a usage limit reset whose reset came,
   * then a project's messages. Whether something started; a run it starts takes over `claims`.
   */
  private startNext(conv: Conversation, act: Act | undefined, claims?: readonly TimerClaimToken[]): boolean {
    return this.startQueued(conv, act, claims) || this.takeMadeUpTurn(conv) || this.requestTaskWake(conv.id, { kind: 'busy-end' });
  }

  /**
   * The run's record once the run ends (`durable_runs`), and the signal that started it (`durable_signals`). The
   * server stopping leaves it `running`, with the step its end was about to take, for the next start to carry on
   * (`resumeInterrupted()`); one that asked the user is `waiting_user`; else it is over: `aborted` when stopped,
   * `failed` when it threw or every reply failed, else `completed`. Its signal is tried again or settled as
   * `settleRunSignal()` says.
   */
  private endRunRecord(conv: Conversation, run: Run, threw: string | undefined): void {
    if (this.deleting.has(conv.id)) return;
    const durable = this.store.durable;
    const id = run.durableRunId;
    const replies = conv.messages.slice(run.from).filter((m) => m.author.kind === 'agent');
    const failed = Boolean(threw) || (replies.length > 0 && replies.every((m) => m.status === 'error'));
    const unattendedEnd = this.unattendedProvenance(conv, run);
    if (this.closing) {
      // Its work over (a design to answer, checks to fix), it hands that over as it would have: the next start takes it.
      const over = Boolean(run.answerNext || run.autoFixNext);
      durable.patchCheckpoint(id, {
        answerNext: run.answerNext
          ? {
              refuseApprovals: Boolean(run.refuseApprovals),
              ...(run.unattended ? { unattended: run.unattended } : {}),
              ...(this.isAutonomousRun(run) ? { autonomous: true } : {}),
              ...(run.projectWake && !this.isUnattendedRun(run) ? { projectWake: true } : {}),
              ...(run.watchedJobWake && !this.isUnattendedRun(run) ? { watchedJobWake: true } : {}),
              ...(run.externalBot ? { externalBot: true } : {}),
              ...(run.forcedReadOnly ? { forcedReadOnly: true } : {}),
            }
          : null,
        autoFixNext: run.autoFixNext ?? null,
        ...(unattendedEnd ? { unattendedEnd } : {}),
        ...(over ? { outcome: failed ? 'failed' : 'completed' } : {}),
      });
      return;
    }
    const stopped = run.abort.signal.aborted;
    if (run.signalId) this.settleRunSignal(conv, run.signalId, id, { failed, stopped });
    // Automation health gate (A1): update consecutive failure count from actual scheduled run completion
    // (before `trackedRunEnded()` runs, so a tripped health gate cannot be re-enabled by `retryTracked()`).
    if (run.unattended && !stopped && !conv.pause) {
      this.recordScheduleRunHealth(run.unattended, !failed);
    }
    if (conv.pause) durable.transition(id, 'waiting_user', { patch: { resume: null } });
    else if (stopped) durable.transition(id, 'aborted', { detail: { reason: 'stopped' } });
    // Over, and handing what comes next to the run its end starts (`afterRunEnd()`: an answer, a fix, the queue, a
    // turn taken again): its record ends with that run's (`createRun()`), or as soon as nothing starts after all
    // (`endHandOver()`); Harness Relay stopping in between leaves the step for the next start (`recoverRun()`).
    else
      durable.patchCheckpoint(id, {
        resume: null,
        outcome: failed ? 'failed' : 'completed',
        ...(unattendedEnd ? { unattendedEnd } : {}),
        ...(run.answerNext
          ? {
              answerNext: {
                refuseApprovals: Boolean(run.refuseApprovals),
                ...(run.unattended ? { unattended: run.unattended } : {}),
                ...(this.isAutonomousRun(run) ? { autonomous: true } : {}),
                ...(run.projectWake && !this.isUnattendedRun(run) ? { projectWake: true } : {}),
                ...(run.watchedJobWake && !this.isUnattendedRun(run) ? { watchedJobWake: true } : {}),
                ...(run.externalBot ? { externalBot: true } : {}),
                ...(run.forcedReadOnly ? { forcedReadOnly: true } : {}),
                ...(run.userRequested !== undefined ? { userRequested: run.userRequested } : {}),
              },
            }
          : {}),
        ...(run.autoFixNext ? { autoFixNext: run.autoFixNext } : {}),
      });
  }

  /**
   * The signal that started a run, once the run is over (its end, or a start that failed after its record, a carried-on
   * one's included): tried again when the run failed by itself and nothing else carries its work on
   * (`signalFailsWithRun()`: a turn of it put off until a usage limit resets does, `turnsPutOffBy()`, also one put off
   * before a restart carried the run on; a run waiting for the user, or stopped, did not fail), else settled now. One
   * decision wherever a run is over, so that no signal is left with no run, no retry and what it carried.
   */
  private settleRunSignal(conv: Conversation, signalId: string, runId: string, o: { failed: boolean; stopped: boolean }): void {
    const turnPutOff = this.turnsPutOffBy(conv.id, runId);
    if (signalFailsWithRun({ ...o, waitingUser: Boolean(conv.pause), turnPutOff })) this.signalFailed(signalId, { runId });
    else this.store.durable.completeSignal(signalId, runId);
  }

  /**
   * A signal's run failed by itself, or could not start: tried again later while tries are left
   * (`DurableRunStore.failSignal()`, `signal_retry`), else given up; the chat says which, for an automation's signal.
   */
  private signalFailed(signalId: string, by: { runId: string; reason?: never } | { runId?: never; reason: SignalFailReason }): void {
    const sig = this.store.durable.getSignal(signalId);
    // On this clock, as the scheduler's look for timers that are due goes (`durableTimersTick()`).
    const now = this.clock();
    const retryFirstMs = this.eventRetryFirstMs();
    const { disposition, timer } = this.store.durable.failSignal(
      signalId,
      by.reason === undefined ? { runId: by.runId, ts: now, retryFirstMs } : { reason: by.reason, ts: now, retryFirstMs },
    );
    const conv = sig && this.store.get(sig.conversationId);
    if (!conv || sig.kind === 'job_ended' || this.deleting.has(conv.id)) return;
    const minutes = timer && Math.max(1, Math.round((timer.wakeAt - now) / 60_000));
    // The try's own reason: a chat still busy, or a run Harness Relay stopped before it began, is not said to have failed.
    const why = by.reason === 'held' ? 'held' : by.reason === 'restart' ? 'restart' : 'failed';
    if (disposition === 'retry' && minutes)
      this.systemNote(conv, { held: t().signalHeldNote, restart: t().signalRestartNote, failed: t().signalRetryNote }[why](minutes));
    else if (disposition === 'dead_letter') this.systemNote(conv, t().signalGaveUpNote(sig.maxAttempts, why));
  }

  /**
   * A run a restart ends (`recoverRun()`, `settle`): the signal still delivered to it, when no turn of it began, it
   * handed nothing over and it is in the signal's own chat, is tried again as a send that failed is
   * (`signalAtRestart()`, `restart`), never settled with it: nothing acted on it yet. Whether it was.
   */
  private signalAtRestart(rec: DurableRunRecord, handedOver: boolean): boolean {
    const id = rec.checkpoint.signalId;
    const sig = id ? this.store.durable.getSignal(id) : undefined;
    if (!sig || sig.status !== 'delivered' || sig.runId !== rec.id) return false;
    const ownChat = sig.conversationId === rec.conversationId;
    if (signalAtRestart({ began: Boolean(rec.checkpoint.began), handedOver, ownChat }) !== 'retry') return false;
    this.signalFailed(sig.id, { reason: 'restart' });
    return true;
  }

  /** The wait before an automation's event is sent again the first time, as the runtime limits have it now. */
  private eventRetryFirstMs(): number {
    return this.settings.limits().eventRetryMinutes * 60_000;
  }

  /**
   * The tries an automation's event or webhook call gets, the first included (`ServerLimits.eventRetries`), kept with
   * its signal as it arrives (`DurableRunStore.recordSignal()`).
   */
  eventSignalAttempts(): number {
    return eventSignalAttempts(this.settings.limits().eventRetries);
  }

  /**
   * A session the conversation started besides its members' (the lead agent's, the group sorter's):
   * filed under it in AgentsView now, also when it ends after the run (the sorter often does).
   */
  private linkSession(conv: Conversation, provider: Provider, sessionId: string): void {
    if (this.deleting.has(conv.id) || this.store.get(conv.id) !== conv) return;
    try {
      this.traces?.link?.(conv, provider, sessionId);
    } catch (err) {
      console.warn('[orchestrator] could not tell AgentsView:', (err as Error).message);
    }
    this.trace(conv);
  }

  /**
   * Folders snapshots never take in: the CLIs' own homes and every account's, with their sign-ins and
   * transcripts (the open agents' are in Harness Relay's data folder when no agent-home folder is set).
   */
  private snapshotExcludes(): string[] {
    return [...new Set([...(this.settings.agentHome ? [this.settings.agentHome] : [OPEN_HOMES_DIR]), ...this.settings.accountHomes()])];
  }

  /** Send the conversation to AgentsView, unless it is being deleted (a run winding down after the delete). */
  trace(conv: Conversation): void {
    if (this.deleting.has(conv.id) || this.store.get(conv.id) !== conv) return;
    try {
      this.traces?.schedule(conv);
    } catch (err) {
      console.warn('[orchestrator] could not tell AgentsView:', (err as Error).message);
    }
  }

  /** Post the user's message (none for Continue / retry) and name the conversation after it. */
  private postUserMessage(
    conv: Conversation,
    text: string,
    files: AttachmentPart[],
    scheduled = false,
    event: ScheduledEvent = {},
    request?: TaskRequest,
    marks: Pick<ChatMessage, 'autoFix' | 'taskWake' | 'openingSource' | 'uiReply' | 'cardAnswer' | 'externalBot'> = {},
    source?: FollowUpSource,
    skill?: SkillInvocation,
    skills?: SkillUse[],
  ): ChatMessage | undefined {
    let msg: ChatMessage | undefined;
    if (text || files.length) {
      msg = {
        id: randomUUID(),
        author: { kind: 'user' },
        createdAt: Date.now(),
        parts: [
          ...(text || source || skill || skills?.length
            ? [
                {
                  type: 'text' as const,
                  text,
                  ...(source
                    ? {
                        followUp: {
                          replyId: source.id,
                          name: source.agent.name,
                          ...(source.agent.id === LEAD_SKILL_AGENT_ID ? { lead: true as const } : {}),
                        },
                      }
                    : {}),
                  ...(skill ? { skill } : {}),
                  ...(skills?.length ? { skills } : {}),
                },
              ]
            : []),
          ...files,
        ],
        status: 'done',
        ...(scheduled ? { scheduled: true } : {}),
        // What the schedule's webhook, trigger or fixed command found; or a background job's end, which Harness Relay sends.
        ...(scheduled || event.eventSource === 'job' ? event : {}),
        ...(marks.autoFix ? { autoFix: marks.autoFix } : {}),
        ...(marks.taskWake ? { taskWake: marks.taskWake } : {}),
        ...(marks.openingSource ? { suggested: true, openingSource: marks.openingSource } : {}),
        ...(marks.uiReply ? { uiReply: marks.uiReply } : {}),
        ...(marks.cardAnswer ? { cardAnswer: true as const } : {}),
      };
      conv.messages.push(msg);
      try {
        this.store.saveMessage(conv.id, msg, true, request);
      } catch (err) {
        conv.messages.pop();
        throw err;
      }
      this.hub.emit(conv.id, { type: 'message', message: msg });
      // A user message typed directly into a held task supersedes its deferred opening: drop it immediately so
      // `ChatView` clears `.held-opening-bar` over SSE and any upstream `task-unshared` gate settles if unneeded.
      if (!marks.taskWake && !marks.openingSource && !marks.autoFix && !this.opening.has(conv.id)) {
        const groupId = this.store.taskGroupOf(conv.id)?.id;
        if (groupId && !scheduled && event.eventSource !== 'job') {
          this.store.resolveExpectRepliesFrom(groupId, conv.id);
        }
        if (this.store.dropTaskOpening(conv.id)) {
          this.emitConversation(conv);
          if (groupId) this.settleUnneededUnsharedGates(groupId);
        }
      }
      if (!marks.taskWake && !marks.autoFix) {
        const named = this.nameAfter(conv, msg);
        // The first message says what the conversation is about: sort it into one of the user's groups,
        // and name it in a few words when its title is that message's first line.
        if (conv.messages.filter((m) => m.author.kind === 'user' && !m.taskWake && !m.autoFix).length === 1)
          this.grouper.start(conv, questionOf(msg), named);
      }
    }
    conv.updatedAt = Date.now();
    this.store.saveMeta(conv);
    return msg;
  }

  /**
   * A conversation still called "New chat" is named after the first line of the user's message, and
   * so is a branch still called "Branch · <title>": by what the user goes on with there, which tells
   * it from the conversation it came from and from the other branches of it. Returns whether it named it.
   */
  private nameAfter(conv: Conversation, msg: ChatMessage): boolean {
    if (!isDefaultTitle(conv.title) && !(conv.branch && isBranchTitle(conv.title, conv.branch.fromTitle))) return false;
    const line = titleFrom(textOf(msg)) || (attachmentsOf(msg)[0]?.name ?? '');
    if (!line) return false;
    conv.title = titleFrom(line);
    this.emitConversation(conv);
    return true;
  }

  stop(convId: string): void {
    // Counted whether or not anything goes (a run that ended as they pressed it): what of theirs is still on its way is
    // called off, as the browser does with what it is still sending (`countStop()`).
    this.countStop(convId);
    void this.stopActive(convId);
  }

  /**
   * Stops what goes in the chat for the user's Stop: the team's work first (`stopTeam()`), else a fixed command's run
   * its cards follow (`commandRunning()`), so a command that publishes is not stopped halfway by a Stop meant for the
   * team. Called by `stop()` and by an empty `interrupt` with nothing to send.
   */
  private stopActive(convId: string): Promise<void> | undefined {
    const winding = this.stopTeam(convId);
    if (winding) return winding;
    // Else a fixed command's run its cards follow (`commandRunning()`): abort live runs first so a
    // full disk never leaves a publishing command running, then persist the Stop hold.
    const runs = [...this.commandRuns.values()].filter((r) => r.convId === convId);
    for (const r of runs) r.abort.abort();
    if (runs.length) this.stopHold(convId, 'stop');
    return undefined;
  }

  /**
   * Stops what of the team's goes in the chat (`isRunning()`), for the user's Stop: the chat's (`stop()`) and Stop and ask
   * this instead (`interrupt()`) stop the same things. Its run; team checks' commands run by themselves (Check again,
   * Try it, the checks before a reply is applied); a run being set up (`claims`, one a restart carries on too), stopped as
   * soon as it is one. Held for the user first, before anything it stops lets go of the chat (`heldByStop`), the run's
   * record marked as one they stopped in the same write. Returns a promise that settles once everything it stopped has
   * wound down (the run, the checks' reservation, the claims, any background start and any aborted run a stopped setup
   * registers), or undefined when nothing of the team's went.
   */
  private stopTeam(convId: string): Promise<void> | undefined {
    if (!this.isRunning(convId)) return undefined;
    const run = this.runs.get(convId);
    const reserved = this.reserved.get(convId);
    const starting = this.starting.get(convId);
    // Abort live work and claims BEFORE persisting Stop to SQLite so an ENOSPC/EIO write failure
    // never leaves running CLIs alive; `stopHold()` logs and falls back to `durable.markStopped()`.
    run?.abort.abort();
    this.checking.get(convId)?.abort();
    const claims = this.claims.stop(convId);
    this.stopHold(convId, 'stop', true);
    return Promise.all([run?.done, reserved, claims, starting]).then(async () => {
      // A setup stopped before it finished registers its run already aborted (unless it threw): wait for that aborted
      // run to wind down too, never for a fresh run someone else started meanwhile.
      const aborted = this.runs.get(convId);
      if (aborted && aborted !== run && aborted.abort.signal.aborted) await aborted.done;
    });
  }

  /**
   * The user's Stop hold (`Conversation.heldByStop`) after `event` (`stopHoldAfter()`): set by a Stop of theirs that
   * leaves nothing of the team's going (the chat's, a card's while the team does not run, or the one a message of theirs
   * makes: `stop()`, `stopCommand()`, `interrupt()`, `stopReview()`; counted only when they pressed it, `countStop()`), so that the chat
   * waits for them as it does for an answer: everything but their own act waits (`userHolds()`, `stopGate()`). `marks`: it stops the team's run, which the chat's record of it marks as one they
   * stopped in the same write (`Store.saveStop()`), one still being set up too (a run a restart carries on). Ended only by
   * the user acting (a message that waits: `enqueue()`; a run's start ends it with its record: `start()`). Set in memory
   * first, then saved as best it can be: a write that fails (a full disk) is logged, never in the way of a Stop.
   */
  private stopHold(convId: string, event: StopHoldEvent, marks = false): void {
    const conv = this.store.get(convId);
    if (!conv) return;
    const held = stopHoldAfter(conv.heldByStop !== undefined, event);
    if (held === (conv.heldByStop !== undefined) && !marks) return;
    if (held) conv.heldByStop = true;
    else delete conv.heldByStop;
    try {
      this.store.saveStop(conv, marks);
    } catch (err) {
      console.warn("[orchestrator] could not save the user's Stop:", (err as Error).message);
      // Best-effort fallback: if `saveHeldByStop` failed, still try to mark the durable run stopped
      // so a restart does not carry on a run the user explicitly stopped.
      if (marks) {
        try {
          this.store.durable.markStopped(conv.id);
        } catch {
          /* disk/DB unavailable */
        }
      }
    }
  }

  /**
   * The user pressed a Stop in the chat, whether or not anything was going: the chat's (`stop()`), or one sent with a
   * message (Stop and ask this instead, the tray's Stop and send now: `send()`'s `interrupt`, its `request`). Counted
   * (`stops`), so that it outdates what of theirs is still on its way (`Act`), as the browser counts the same presses
   * (`src/web/stopMarks.ts`): decided by what they pressed, never by what goes, and once for all the attempts of one
   * request. Not a card's Stop, which is meant for its command, nor a plain send while the lead member reviews, which
   * stops the review alone. The request's own Stop (Stop and ask this instead) never outdates it; another one that came
   * while it was on its way does, and still does after this one.
   */
  private countStop(convId: string, request?: TaskRequest): void {
    // Nothing for a chat that is gone (a late Stop), whose count is forgotten with it (`deleteConversation()`).
    if (!this.store.get(convId)) return;
    if (request) {
      const key = `${request.scope}\n${request.id}`;
      const counted = this.stopRequests.get(convId) ?? new Set<string>();
      if (counted.has(key)) return;
      counted.add(key);
      if (counted.size > STOP_REQUESTS_KEPT) counted.delete(counted.values().next().value!);
      this.stopRequests.set(convId, counted);
    }
    const before = this.stops.get(convId) ?? 0;
    this.stops.set(convId, before + 1);
    const handled = this.requests.getStore();
    if (handled?.convId === convId && handled.act.stops === before) handled.act = { stops: before + 1 };
  }

  /**
   * Handles a request on conversation `convId` (`fn`): the user's act is taken now, as it reaches the server, before
   * its body is read, so that a Stop they press while the rest of it is on its way (a large upload, say) outdates it.
   * Every write to a conversation goes through it (`app.ts`), so no route can take its act late. Its act is read only
   * while it is handled (`open`): work it started that goes on after it is Harness Relay's (`userAct()`).
   */
  actsFrom<T>(convId: string, fn: () => T): T {
    const request = { convId, act: { stops: this.stops.get(convId) ?? 0 }, open: true };
    const handled = () => void (request.open = false);
    let result: T;
    try {
      result = this.requests.run(request, fn);
    } catch (err) {
      handled();
      throw err;
    }
    if (result instanceof Promise) return result.finally(handled) as T;
    handled();
    return result;
  }

  /**
   * The user acting (`Act`, `stopGate()`), taken first by everything they do, before it changes anything: the act their
   * request on this chat took as it reached the server (`actsFrom()`). Refused (409 `STOP_HELD`) when a Stop of theirs
   * came after it, but its request's own (`refuseOutdated()`), so that nothing of it is done, unless `refuse` is false
   * (what is decided already: a card's answer, a team set by hand). None (Harness Relay's) for work its request started
   * that goes on after it. Called from no request on this chat (a test, another chat's request), one taken now.
   */
  userAct(convId: string, refuse = true): Act | undefined {
    const request = this.requests.getStore();
    if (request?.convId !== convId) return { stops: this.stops.get(convId) ?? 0 };
    if (!request.open) return undefined;
    if (refuse) this.refuseOutdated(convId, request.act);
    return request.act;
  }

  /** Who `act` is for the user's Stop (`stopActorOf()`): the user, by an act no Stop of theirs came after. */
  private actorOf(convId: string, act: Act | undefined): StopActor {
    return stopActorOf(act?.stops, this.stops.get(convId) ?? 0);
  }

  /**
   * An act of the user's that a Stop of theirs came after while it was on its way (`actorOf()`), held or not: what
   * the user did before pressing Stop, which their Stop calls off. Never Harness Relay's (no act).
   */
  private outdated(convId: string, act: Act | undefined): act is Act {
    return act !== undefined && this.actorOf(convId, act) !== 'user';
  }

  /**
   * Refuses an act of the user's that a Stop of theirs came after while it was on its way (`outdated()`): 409
   * `STOP_HELD`, for them to do it again (the message box keeps a message, and never sends it again by itself), nothing
   * of it done. Taken first (`userAct()`), and again wherever an act lands after a wait (`enqueue()`, `start()`, a
   * steer's turn in `steerOrQueue()`, and Run once now's found event in `deliverScheduled()` through `outdated()`), for a
   * Stop pressed meanwhile.
   */
  private refuseOutdated(convId: string, act: Act | undefined): void {
    if (this.outdated(convId, act)) throw new HttpError(409, t().stopOutdated, STOP_HELD);
  }

  /** Whether a fixed command's run of this conversation goes (its folder held): the chat offers Stop. */
  commandRunning(convId: string): boolean {
    for (const r of this.commandRuns.values()) if (r.convId === convId) return true;
    return false;
  }

  /**
   * Whether a message sent now is refused because something holds this conversation's folder (a fixed or
   * interactive command, the Files panel deleting), not queued (`queues()`: a run going or being set up,
   * team checks, a team waiting for confirmation): the composer sends nothing until it ends.
   */
  folderHeld(convId: string): boolean {
    const conv = this.store.get(convId);
    return this.folderHolds.has(convId) && !(conv && this.queues(conv));
  }

  /** Shutting down: stop every run, and refuse new runs, applies and settings changes. */
  stopAll(): void {
    this.closing = true;
    this.unsubscribeLead?.();
    this.unsubscribeLead = undefined;
    for (const r of this.runs.values()) this.stoppedRuns.add(r.durableRunId);
    // A run being set up (one a restart carries on, held) stops before any CLI of its ran: cleanly too.
    for (const id of this.claims.runIds()) this.stoppedRuns.add(id);
    for (const r of this.runs.values()) r.abort.abort();
    for (const c of this.checking.values()) c.abort();
    for (const set of this.revisions.values()) for (const r of set) r.abort.abort();
    for (const r of this.sideFollowUpRuns.values()) r.abort.abort();
    for (const b of this.briefSyntheses.values()) b.abort.abort();
    this.briefSyntheses.clear();
    for (const a of this.projectAsks.values()) a.abort.abort();
    this.projectAsks.clear();
    this.workspaceAskRun?.abort.abort();
    this.workspaceAskRun = undefined;
    this.clearWakeTimers();
    this.grouper.stopAll();
    this.drafts.stopAll();
    this.memory.stopAll();
    this.suggestions.stopAll();
    this.stopInteractive();
    for (const r of this.commandRuns.values()) r.abort.abort();
    for (const entry of this.costProxyRoutes.values()) entry.handle.close();
    this.costProxyRoutes.clear();
    // Background jobs never outlive the server: their cards say so, and nobody is woken. A job's wake that waits in a
    // held conversation's queue keeps its timer (`queue_retry`): looked at again once the server is back.
    this.jobs.stopAll(() => t().jobs.serverStopped);
  }

  emitConversation(conv: Conversation, precomputedBudgetStatuses?: ReturnType<Orchestrator['budgetStatusesFor']>): void {
    const statuses = precomputedBudgetStatuses ?? this.budgetStatusesFor(conv);
    const heldOpening = this.heldOpeningInfo(conv.id);
    const briefSynthesis = this.store.briefSynthesis(conv.id);
    this.hub.emit(conv.id, {
      type: 'conversation',
      title: conv.title,
      agents: conv.agents,
      settings: conv.settings,
      worktrees: conv.worktrees,
      pause: conv.pause,
      schedule: conv.schedule && scheduleForClient(conv.schedule),
      budget: conv.budget,
      ...(statuses.length ? { budgetStatuses: statuses } : {}),
      ...(heldOpening ? { heldOpening } : {}),
      ...(briefSynthesis ? { briefSynthesis } : {}),
    });
  }

  // Workspace ---------------------------------------------------------------

  /** The workspace a run that writes nothing reads (a review alone): the folders' repositories as they are. */
  private async readWorkspace(conv: Conversation): Promise<RunWorkspace> {
    if (conv.settings.permission === 'read-only') return { isolated: false };
    return { folders: await this.foldersNow(conv), isolated: conv.settings.mode === 'parallel' };
  }

  /**
   * Agents that may write need git repositories (created automatically) to track and isolate changes:
   * one for each working directory (two may share one).
   */
  async prepareWorkspace(conv: Conversation): Promise<RunWorkspace> {
    if (conv.settings.permission === 'read-only') return { isolated: false };
    const cwds = cwdsOf(conv.settings);
    // Outermost first: a folder inside another joins the repository made for that one, rather than
    // becoming one of its own, without a commit, inside it (git could not snapshot the outer one).
    const roots = new Map<string, string>();
    for (const cwd of [...cwds].sort((a, b) => realDepth(a) - realDepth(b))) {
      const { root, created } = await ensureRepo(cwd);
      if (created) this.systemNote(conv, t().gitInitNote(root));
      roots.set(cwd, root);
    }
    return { folders: cwds.map((cwd) => ({ cwd, root: roots.get(cwd)! })), isolated: conv.settings.mode === 'parallel' };
  }

  /**
   * Prepares change tracking ahead of the first turn, in the background: each working directory agents
   * may write (not in read-only mode, nor Harness Relay's own folder in edit mode) that is a repository
   * and that Harness Relay has no index of its own of yet gets its first snapshot (`warmUp()`, which
   * hashes and writes every file once), so that the turns' own snapshots hash only what changed. The
   * chat says so meanwhile (`preparing` in its status). A folder that is not a repository yet is made one
   * by its first run, which then takes that snapshot itself (saying so too). Called when the chat is
   * opened and when its folders change.
   */
  warmTracking(conv: Conversation): void {
    if (this.closing || conv.settings.permission === 'read-only') return;
    if (relayFolderRefusal(conv.settings, agentFolderOptions(this.settings))) return;
    const exclude = this.snapshotExcludes();
    const key = (cwd: string) => `${cwd}\0${exclude.join('\0')}`;
    void (async () => {
      for (const cwd of cwdsOf(conv.settings)) {
        if (this.trackedCwds.has(key(cwd))) continue;
        const root = await repoRoot(cwd).catch(() => null);
        if (!root) continue;
        if (wouldWarm(root, exclude)) await this.preparing(conv.id, () => warmUp(root, exclude));
        if (trackingReady(root, exclude)) this.trackedCwds.add(key(cwd));
      }
    })().catch(() => undefined);
  }

  /** Runs `work` with the conversation saying it prepares change tracking (`isPreparing()`). */
  private async preparing<T>(convId: string, work: () => Promise<T>): Promise<T> {
    this.preparingTracking.set(convId, (this.preparingTracking.get(convId) ?? 0) + 1);
    this.emitStatus(convId);
    try {
      return await work();
    } finally {
      const left = (this.preparingTracking.get(convId) ?? 1) - 1;
      if (left > 0) this.preparingTracking.set(convId, left);
      else this.preparingTracking.delete(convId);
      this.emitStatus(convId);
    }
  }

  /** Whether one of the conversation's working directories is being prepared for change tracking (its first snapshot). */
  isPreparing(convId: string): boolean {
    return this.preparingTracking.has(convId);
  }

  /**
   * Lock directories for this conversation's writes, all of them or none. Another conversation's lock
   * on one of them, or on one inside or around it (nested repositories), conflicts.
   */
  private lockDirs(roots: string[], conv: Conversation, why: (title: string, root: string) => string = t().dirLocked): void {
    const taken = this.lockHolder(roots, conv);
    if (taken) throw new HttpError(409, why(taken.title, taken.root));
    for (const root of roots) {
      this.dirLocks.set(root, conv.id);
      this.writeCounts.set(root, (this.writeCounts.get(root) ?? 0) + 1);
    }
  }

  /**
   * Another conversation's lock on one of these directories, or on one inside or around it (nested
   * repositories): its title and the folder it holds, or undefined when there is none. Nothing is changed.
   */
  private lockHolder(roots: string[], conv: Conversation): { title: string; root: string } | undefined {
    const within = (a: string, b: string) => {
      const fa = foldCase(a);
      const fb = foldCase(b);
      return fa === fb || fa.startsWith(fb.endsWith(sep) ? fb : fb + sep);
    };
    for (const root of roots) {
      for (const [held, holder] of this.dirLocks) {
        if (holder !== conv.id && (within(held, root) || within(root, held))) {
          return { title: this.store.get(holder)?.title ?? holder, root: held };
        }
      }
    }
    return undefined;
  }

  /**
   * How often the conversation's working directories (or a folder around or inside one) were locked
   * for writing, as `<this server's id>:<count>`: changed since the last check, someone wrote there.
   * Nothing is started or changed.
   */
  folderWrites(convId: string): string {
    const conv = this.store.get(convId);
    let n = 0;
    if (conv) {
      const within = (a: string, b: string) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
      // The working directory a file source watches: another one of the conversation's is not it.
      const dirs = [conv.settings.cwd].flatMap((d) => {
        try {
          return [realpathSync(d)];
        } catch {
          return [];
        }
      });
      for (const [root, count] of this.writeCounts) if (dirs.some((d) => within(d, root) || within(root, d))) n += count;
    }
    return `${this.writesEpoch}:${n}`;
  }

  /**
   * Whether a run may be writing in the conversation's working directories now: one of its own
   * (replying there, being set up, or a change being made to it, such as a reply applied; not a team
   * working in its own worktrees), or another conversation's that holds a lock on a folder around or
   * inside one of them, whatever this one's mode.
   * Nothing is started or changed: an automation that waits for files there asks, so that what the team
   * writes never starts it again (`Scheduler.check()`).
   */
  folderInUse(convId: string): boolean {
    const conv = this.store.get(convId);
    if (!conv) return false;
    // Its own run writes in the folder in edit mode outside parallel (whose members work in worktrees),
    // unless the team works in its own worktrees, or once it holds the folder's lock (an action allowed in
    // a read-only run); a change being applied does. A run being set up may yet write there.
    const writes = conv.settings.permission !== 'read-only' && conv.settings.mode !== 'parallel';
    const run = this.runs.get(convId);
    if (run?.lockRoots || this.reserved.has(convId)) return true;
    if (writes && (run ? !run.ws.isolated : this.claims.has(convId))) return true;
    // Only the working directory a file source watches: another chat writing in one of the others is not in it.
    return this.lockedFolder(conv, [conv.settings.cwd]);
  }

  /**
   * Whether a run may be writing in `folder` (a real path) now: the conversation's own, as for
   * `folderInUse()`, or any conversation's (its own included) holding a lock on a folder around or
   * inside it (a run writing there, a result being applied, a team check's commands, an action allowed
   * in a read-only run). The Files panel changes a file only when none is, so that each turn's changes
   * stay its own. Nothing is started or changed.
   */
  writingIn(convId: string, folder: string): boolean {
    const conv = this.store.get(convId);
    if (conv) {
      const writes = conv.settings.permission !== 'read-only' && conv.settings.mode !== 'parallel';
      const run = this.runs.get(convId);
      if (run?.lockRoots || this.reserved.has(convId)) return true;
      if (writes && (run ? !run.ws.isolated : this.claims.has(convId))) return true;
    }
    const within = (a: string, b: string) => {
      const fa = foldCase(a);
      const fb = foldCase(b);
      return fa === fb || fa.startsWith(fb.endsWith(sep) ? fb : fb + sep);
    };
    for (const held of this.dirLocks.keys()) if (within(folder, held) || within(held, folder)) return true;
    // A project's folder while a share is applied there, or its changes are brought into a chat's.
    for (const root of this.projectLocks.keys()) if (within(folder, root) || within(root, folder)) return true;
    return false;
  }

  /** Whether another conversation's lock covers one of these working directories of this one (around it or inside it). */
  private lockedFolder(conv: Conversation, folders: string[]): boolean {
    const within = (a: string, b: string) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
    for (const dir of folders) {
      let cwd: string;
      try {
        cwd = realpathSync(dir);
      } catch {
        continue;
      }
      for (const [held, holder] of this.dirLocks) {
        if (holder !== conv.id && (within(cwd, held) || within(held, cwd))) return true;
      }
    }
    return false;
  }

  private unlockDirs(roots: string[], convId: string): void {
    for (const root of roots) if (this.dirLocks.get(root) === convId) this.dirLocks.delete(root);
  }

  /**
   * An approved action in a run that holds no directory lock (read-only, which never locks) writes
   * the shared directories too: take their locks first. Returns why it cannot, when another
   * conversation is writing in one of them (the action is then declined).
   */
  private lockForApproval(conv: Conversation, run: Run): string | undefined {
    // A run that has ended let go of its lock already: taking one now would keep it until a restart.
    if (this.runs.get(conv.id) !== run) return undefined;
    if (run.ws.isolated || run.lockRoots) return undefined;
    // A fixed or interactive command of this conversation (or a Files delete) holds the folder: no action writes there meanwhile.
    if (this.folderHolds.has(conv.id)) return this.heldMessage(conv.id);
    const dirs: string[] = [];
    for (const cwd of cwdsOf(conv.settings)) {
      try {
        dirs.push(realpathSync(cwd));
      } catch {
        /* not there: nothing to lock */
      }
    }
    if (!dirs.length) return undefined;
    try {
      this.lockDirs(dirs, conv);
      run.lockRoots = dirs;
      return undefined;
    } catch (err) {
      return (err as Error).message;
    }
  }

  /**
   * Give every participant its own worktree of each repository (`roots`), starting from a snapshot of
   * it, and remove the worktrees of repositories no working directory is in any more.
   */
  private async prepareWorktrees(conv: Conversation, agents: AgentConfig[], roots: string[]): Promise<void> {
    const bases = new Map<string, string>();
    for (const a of agents) {
      // A folder of its own for each repository (an earlier one, of the agent's id alone, is kept).
      await this.ownWorktrees(conv, a.id, roots, bases, (hash) => ({
        path: join(DATA_DIR, 'worktrees', conv.id, `${a.id}-${hash}`),
        branch: `relay/${conv.id.slice(0, 8)}/${a.id === LEAD_SKILL_AGENT_ID ? LEAD_SKILL_AGENT_ID : a.name}`,
      }));
    }
    this.emitConversation(conv);
  }

  /**
   * The team's own worktrees (`TEAM_WORKTREE`), one of each repository (`roots`), which every member
   * works in: kept while they hold work not applied, else made from new snapshots of the working
   * directories. Each is named as its repository is (inside a folder of its own), so the team's folder
   * goes by the name the user's has.
   */
  private async prepareTeamWorktrees(conv: Conversation, roots: string[]): Promise<void> {
    await this.ownWorktrees(conv, TEAM_WORKTREE, roots, new Map(), (hash, root) => this.teamPlace(conv, hash, root));
    this.emitConversation(conv);
  }

  /** Where the team's own worktree of a repository goes (by its root's short hash), named as the repository is, and its branch. */
  private teamPlace(conv: Conversation, hash: string, root: string): { path: string; branch: string } {
    return {
      path: join(DATA_DIR, 'worktrees', conv.id, `${TEAM_WORKTREE}-${hash}`, basename(root) || 'root'),
      branch: `relay/${conv.id.slice(0, 8)}/${TEAM_WORKTREE}`,
    };
  }

  /**
   * The worktrees `conv.worktrees[id]` should have: one of each repository (`roots`), those of the
   * others removed. One that is there and not marked for a reset is kept; else it is made (again, at
   * the same place and on the same branch) from a snapshot of its repository, the same one for every
   * owner (`bases`), at the place and on the branch `where` names (from the root's short hash).
   */
  private async ownWorktrees(
    conv: Conversation,
    id: string,
    roots: string[],
    bases: Map<string, string>,
    where: (hash: string, root: string) => { path: string; branch: string },
  ): Promise<void> {
    const project = projectFolderOf(this.store, conv);
    const had = conv.worktrees[id] ?? [];
    for (const gone of had.filter((w) => !roots.includes(w.root))) {
      await removeWorktree(gone.root, gone.path, gone.branch).catch(() => {});
      this.store.deleteWorktree(conv.id, id, gone.root);
    }
    const next: AgentWorktree[] = [];
    for (const root of roots) {
      const cur = had.find((w) => w.root === root);
      if (cur && !cur.needsReset && existsSync(cur.path)) {
        next.push(cur);
        continue;
      }
      let base = bases.get(root);
      if (!base) {
        const take = root === project ? projectHead : snapshot;
        base = (await take(root, this.snapshotExcludes())).commit;
        bases.set(root, base);
      }
      const place = cur ?? where(createHash('sha256').update(root).digest('hex').slice(0, 8), root);
      const wt: AgentWorktree = { root, path: place.path, branch: place.branch, base, needsReset: false };
      await createWorktree(root, wt.path, wt.branch, base, root === project);
      next.push(wt);
      this.store.saveWorktree(conv.id, id, wt);
    }
    conv.worktrees[id] = next;
  }

  /**
   * Whether the team's own worktrees of these repositories hold work that is not applied yet: made
   * since their snapshots, and not marked for a reset (applied, or the chat rewound past it). One that
   * cannot be read counts as holding some, so that nothing in it is removed.
   */
  private async teamWorkPending(conv: Conversation, roots: string[]): Promise<boolean> {
    for (const w of conv.worktrees[TEAM_WORKTREE] ?? []) {
      if (w.needsReset || !roots.includes(w.root) || !existsSync(w.path)) continue;
      try {
        if (await worktreeChanged(w.root, w.path, w.branch, w.base)) return true;
      } catch (err) {
        console.warn(`[orchestrator] could not read the team's worktree ${w.path}:`, (err as Error).message);
        return true;
      }
    }
    return false;
  }

  /** Remove the team's own worktrees, with their branches and folders: the team writes in the working directories again. */
  private async dropTeamWorktrees(conv: Conversation): Promise<void> {
    const list = conv.worktrees[TEAM_WORKTREE];
    if (!list) return;
    for (const w of list) {
      await removeWorktree(w.root, w.path, w.branch).catch(() => {});
      // The folder it was named in, its own (`prepareTeamWorktrees`).
      if (basename(dirname(w.path)).startsWith(`${TEAM_WORKTREE}-`)) rmSync(dirname(w.path), { recursive: true, force: true });
      this.store.deleteWorktree(conv.id, TEAM_WORKTREE, w.root);
    }
    delete conv.worktrees[TEAM_WORKTREE];
    this.emitConversation(conv);
  }

  /**
   * Apply everything an agent did in its worktrees to the real working directories (uncommitted), or
   * the team in its own (`agentId` is `TEAM_WORKTREE`, whose next run then writes in the working
   * directories again, unless another conversation does): refused while another conversation writes in
   * one of them (409). Every patch is checked before any is applied, so a conflict in one changes nothing anywhere. With
   * team checks, the result is checked first, on the working directories as they are with it in them
   * (`checkBeforeApply()`): what does not pass is not applied (`held`, the card's id), until the user
   * applies it anyway (`force`: only the result that card checked; another one is checked again) or,
   * when the result changed what the commands read, confirms that and has them run (`confirm`). Stop
   * stops the checks, and nothing is applied then. What was sent meanwhile goes once they are done.
   */
  async applyAgentWork(
    convId: string,
    agentId: string,
    o: { force?: boolean; confirm?: boolean } = {},
  ): Promise<{ files: FileChange[]; held?: string }> {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    const team = agentId === TEAM_WORKTREE;
    // A project's chat puts its team's work into the project's folder by sharing it (`shareWork()`), checked first.
    if (team && projectFolderOf(this.store, conv)) throw new HttpError(409, t().projectApplyShares);
    if (!conv.worktrees[agentId]?.length) throw new HttpError(404, team ? t().noTeamWorktree : t().noWorktree);
    if (conv.worktrees[agentId]!.some((w) => w.needsReset)) throw new HttpError(409, t().resultStale);
    const abort = new AbortController();
    // Reserved at once (before anything is awaited), so the team cannot start writing (and take over
    // these locks) while the patches are checked and applied; what waited meanwhile starts once it is let go, unless
    // the user stopped its checks (`exclusive()`, the Stop's hold: `userHolds()`).
    const work = this.exclusive(convId, t().busyApply, async () => {
      const wts = await this.currentWorktrees(conv, agentId);
      if (!wts.length) throw new HttpError(400, t().nothingToApply);
      const roots = wts.map((w) => w.root);
      this.lockDirs(roots, conv, t().applyLocked);
      try {
        const checked: CheckedPatch[] = [];
        const span = new Map<string, { base: string; head: string; files: Set<string> }>();
        const heads: string[] = [];
        for (const wt of wts) {
          const head = await worktreeHead(wt.root, wt.branch);
          heads.push(head);
          const patch = await checkPatch(wt.root, wt.base, head);
          if (!patch) continue;
          checked.push(patch);
          span.set(wt.root, { base: wt.base, head, files: new Set(patch.files.map((f) => f.path)) });
        }
        if (!checked.length) throw new HttpError(400, t().nothingToApply);
        const name = team ? t().teamName : (this.agentById(conv, agentId)?.name ?? agentId);
        const of = { agentId, name, heads: heads.join(' ') };
        let card: ChatMessage | undefined;
        // Applied anyway, or its commands confirmed: only for the result the latest card held back (this
        // member's, as it was then), whose card then says it was applied (it still did not pass). Any other
        // (a result changed since, another member's card latest) is checked again, from the start.
        const latest = latestChecks(conv.messages);
        const mine =
          latest?.checks?.when === 'apply' && latest.checks.applyOf?.agentId === agentId && latest.checks.applyOf.heads === of.heads
            ? latest
            : undefined;
        const force = Boolean(o.force && mine);
        const confirm = Boolean(o.confirm && mine);
        if (force && !mine!.checks!.applied) card = mine;
        if (!force && hasApplyChecks(conv.settings.checks)) {
          const folders = await this.foldersNow(conv);
          if (conv.settings.checks.commands?.length && this.checkCommandDeps.platform !== 'win32') {
            const extra = [...new Set(folders.map((f) => f.root))].filter((root) => !roots.includes(root));
            this.lockDirs(extra, conv, t().applyLocked);
            roots.push(...extra);
          }
          this.checking.set(convId, abort);
          this.emitStatus(convId);
          try {
            card = await this.checkBeforeApply(conv, folders, of, checked, span, abort.signal, confirm);
          } finally {
            this.checking.delete(convId);
            this.emitStatus(convId);
          }
          if (abort.signal.aborted || card.checks!.outcomes.some(blocking)) return { files: [], held: card.id };
        }
        const resetAll = () => {
          for (const [id, list] of Object.entries(conv.worktrees)) {
            for (const w of list) {
              w.needsReset = true;
              this.store.saveWorktree(conv.id, id, w);
            }
          }
        };
        let applied = 0;
        try {
          for (const patch of checked) {
            await applyPatch(patch);
            applied++;
          }
        } catch (err) {
          // A file changed between the check and the apply: what was applied stays, and the
          // directories have changed, so the worktrees start again from them.
          if (applied) {
            resetAll();
            this.emitConversation(conv);
          }
          throw err;
        }
        const files = checked.flatMap((p) => p.files);
        resetAll();
        // The result that checked what was just applied still says how the folders are.
        this.markChecksStale(conv, card);
        if (card?.checks) {
          card.checks = { ...card.checks, applied: true };
          this.hub.emit(conv.id, { type: 'message', message: card });
          this.store.saveMessage(conv.id, card, true);
        }
        this.systemNote(conv, team ? t().appliedTeamNote(files.length) : t().appliedNote(name, files.length));
        this.emitConversation(conv);
        return { files };
      } finally {
        this.unlockDirs(roots, conv.id);
      }
    });
    this.checkWork.add(work);
    try {
      return await work;
    } finally {
      this.checkWork.delete(work);
    }
  }

  /**
   * Team checks of a member's parallel-mode result before it is applied, posted as a card: the
   * protected paths among the files it changes, and the commands, run in check trees (each repository's
   * working tree as it is now, its result applied on top, the installed dependencies linked in:
   * `linkDependencies()`), never in the working directories, which still hold the code before it. In
   * Harness Relay's sandbox whenever it can start, with full access too: a result not applied yet must not
   * change the user's own dependencies, which the trees link to. Commands held back when the result changed
   * what they read, unless the user confirmed it (`confirm`); none on native Windows (no tree is made).
   * The trees are removed afterwards.
   */
  private async checkBeforeApply(
    conv: Conversation,
    folders: { cwd: string; root: string }[],
    of: { agentId: string; name: string; heads: string },
    checked: CheckedPatch[],
    span: Map<string, { base: string; head: string; files: Set<string> }>,
    signal: AbortSignal,
    confirm: boolean,
  ): Promise<ChatMessage> {
    const list = conv.settings.checks!;
    const started = Date.now();
    const real = (p: string) => {
      try {
        return realpathSync(p);
      } catch {
        return p;
      }
    };
    const outcomes: CheckOutcome[] = [];
    const patterns = listPatterns(list);
    if (patterns.length) {
      const status = { A: 'added', M: 'changed', D: 'removed' } as const;
      const many = folders.length > 1;
      const findings = checked.flatMap((p) =>
        folders
          .filter((f) => f.root === p.root)
          .flatMap((f) =>
            p.files.flatMap((file: FileChange) => {
              const rel = relativeInside(real(f.cwd), join(p.root, ...file.path.split('/')));
              return rel && isProtected(rel, patterns)
                ? [
                    {
                      path: rel,
                      change: status[file.status],
                      // The team's result is every member's: the card says whose it is.
                      ...(of.agentId === TEAM_WORKTREE ? {} : { by: of.name }),
                      ...(many ? { folder: basename(f.cwd) } : {}),
                    },
                  ]
                : [];
            }),
          ),
      );
      outcomes.push({ rule: 'paths', status: findings.length ? 'failed' : 'passed', ...(findings.length ? { findings } : {}) });
    }
    if (list.commitPattern) {
      const reason = of.agentId === TEAM_WORKTREE ? t().checksCommitsTeam : t().checksCommitsParallel;
      outcomes.push({ rule: 'commits', status: 'na', reason });
    }
    // The apps in this result, as the run's own result checked them (in the worktree, not applied yet):
    // this card becomes the latest, so it says so too.
    if (list.previewApp) {
      const ran = conv.messages.findLast(
        (m) => m.checks && m.checks.when !== 'apply' && m.checks.when !== 'share' && !m.checks.historical,
      )?.checks;
      const mine = (ran?.appReplies ?? ran?.replyIds ?? []).filter((id) => {
        const reply = conv.messages.find((m) => m.id === id);
        return of.agentId === TEAM_WORKTREE || (reply?.author.kind === 'agent' && reply.author.agentId === of.agentId);
      });
      outcomes.push(this.previewOutcome(conv, mine));
    }
    const commands = list.commands ?? [];
    const windows = this.checkCommandDeps.platform === 'win32';
    const msg = this.postChecks(
      conv,
      checksResult(
        [
          ...outcomes,
          ...commands.map((c) =>
            windows
              ? { ...this.commandPending(c), status: 'error' as const, reason: t().checksCommandWindows, notRun: 'platform' as const }
              : this.commandPending(c),
          ),
        ],
        { when: 'apply', applyOf: of, checkedAt: started, durationMs: Date.now() - started },
      ),
    );
    if (!commands.length || windows) return msg;
    let why: string | undefined;
    // What the result changes that the commands read: they wait for the user's confirmation.
    const gate = confirm ? [] : await this.configChangesIn(conv, span, commands).catch((err: Error) => ((why = err.message), []));
    if (gate.length) {
      await this.runResultCommands(conv, msg, commands, { signal, startedAt: started, gate: { files: gate, unattended: false } });
      return msg;
    }
    const trees = join(checkTreesDir(), `${conv.id.slice(0, 8)}-${randomUUID().slice(0, 8)}`);
    const made: { root: string; path: string }[] = [];
    try {
      if (why) throw new Error(why);
      const paths = new Map<string, string>();
      for (const root of [...new Set(folders.map((f) => f.root))]) {
        const path = join(trees, String(paths.size));
        await addCheckTree(root, path, (await snapshot(root, this.snapshotExcludes())).commit);
        made.push({ root, path });
        const patch = checked.find((p) => p.root === root);
        if (patch) await applyPatchIn(path, patch);
        linkDependencies(root, path, this.snapshotExcludes());
        paths.set(root, path);
      }
      const cwds = folders.map((f) => worktreeCwd(f.root, f.cwd, paths.get(f.root)!));
      const copies = folders.map((f, i) => ({ userCwd: f.cwd, cwd: cwds[i]! }));
      // In the sandbox whenever it starts here; with full access and none, as the agents run.
      const sandboxed = conv.settings.permission !== 'full' || (await this.checkCommandDeps.sandboxAvailable()).ok;
      await this.runResultCommands(conv, msg, commands, {
        signal,
        startedAt: started,
        cwds,
        mapCommand: (command) => mapCheckFolder(command, copies),
        as: sandboxed ? 'edit' : 'full',
      });
    } catch (err) {
      why = (err as Error).message;
    } finally {
      this.settleCommands(conv, msg, started, why);
      for (const t of made) await removeWorktree(t.root, t.path).catch(() => undefined);
      rmSync(trees, { recursive: true, force: true });
    }
    return msg;
  }

  /**
   * An agent's worktrees of the repositories the conversation's working directories are in now. One
   * of a folder taken off the list stays until the next parallel run removes it, but is neither
   * applied nor shown.
   */
  private async currentWorktrees(conv: Conversation, agentId: string): Promise<AgentWorktree[]> {
    const worktrees = conv.worktrees[agentId] ?? [];
    if (!worktrees.length) return [];
    const roots = new Set(
      await Promise.all(
        cwdsOf(conv.settings).map((cwd) =>
          repoRoot(cwd).catch((err) => {
            if (err instanceof HttpError && err.code === GIT_MISSING) throw err;
            return null;
          }),
        ),
      ),
    );
    return worktrees.filter((w) => roots.has(w.root));
  }

  /** The diffs of several repositories, one after another; with more than one, their paths start with their folders' names. */
  private async diffs(parts: { root: string; base: string; head: string }[]): Promise<string> {
    if (parts.length === 1) return diffText(parts[0]!.root, parts[0]!.base, parts[0]!.head);
    const labels = folderLabels(parts.map((p) => p.root));
    const texts = await Promise.all(parts.map((p) => diffText(p.root, p.base, p.head, labels.get(p.root))));
    return texts.join('');
  }

  async messageDiff(convId: string, messageId: string): Promise<string> {
    const msg = this.store.get(convId)?.messages.find((m) => m.id === messageId);
    if (!msg?.changes?.length) throw new HttpError(404, t().noChanges);
    return this.diffs(msg.changes);
  }

  async agentDiff(convId: string, agentId: string): Promise<string> {
    const conv = this.store.get(convId);
    const wts = conv ? await this.currentWorktrees(conv, agentId) : [];
    if (!wts.length) throw new HttpError(404, agentId === TEAM_WORKTREE ? t().noTeamWorktree : t().noWorktree);
    return this.diffs(
      await Promise.all(wts.map(async (w) => ({ root: w.root, base: w.base, head: await worktreeHead(w.root, w.branch) }))),
    );
  }

  private activity(convId: string, msg: ChatMessage, e: AgentEvent): void {
    switch (e.type) {
      case 'thinking': {
        const last = msg.parts.at(-1);
        if (last?.type === 'thinking') {
          last.text += e.text;
          this.hub.emit(convId, { type: 'delta', messageId: msg.id, partIndex: msg.parts.length - 1, text: e.text });
          break;
        }
        msg.parts.push({ type: 'thinking', text: e.text });
        this.hub.emit(convId, { type: 'message', message: msg });
        break;
      }
      case 'plan': {
        const part = msg.parts.find((p) => p.type === 'plan');
        if (part) part.entries = e.entries;
        else msg.parts.push({ type: 'plan', entries: e.entries });
        this.hub.emit(convId, { type: 'message', message: msg });
        break;
      }
      case 'tool_start': {
        // A CLI that tells the same call again (a subagent's start, then its name) updates it in place.
        const known = msg.parts.find((p) => p.type === 'tool' && p.id === e.id);
        if (known?.type === 'tool') {
          if (e.detail) known.detail = e.detail;
          if (e.agent) known.agent = e.agent;
          if (e.model) known.model = e.model;
          // A call the CLI says only now was a subagent's (Copilot's runtime events come after its call).
          if (e.parentId && !known.parentId && e.parentId !== known.id) known.parentId = e.parentId;
          this.hub.emit(convId, { type: 'message', message: msg });
          break;
        }
        msg.parts.push({
          type: 'tool',
          id: e.id,
          name: e.name,
          detail: e.detail,
          ...(e.kind ? { kind: e.kind } : {}),
          status: 'running',
          ...(e.parentId ? { parentId: e.parentId } : {}),
          ...(e.agent ? { agent: e.agent } : {}),
          ...(e.model ? { model: e.model } : {}),
        });
        this.hub.emit(convId, { type: 'message', message: msg });
        break;
      }
      case 'notice':
        msg.parts.push({ type: 'notice', text: e.text });
        this.hub.emit(convId, { type: 'message', message: msg });
        break;
      case 'tool_end': {
        const part = msg.parts.find((p) => p.type === 'tool' && p.id === e.id);
        if (part?.type === 'tool') {
          part.status = e.ok ? 'done' : 'error';
          if (e.detail) part.detail = e.detail;
          if (e.error) part.error = e.error;
          if (e.output) part.output = e.output;
          this.hub.emit(convId, { type: 'message', message: msg });
        }
        break;
      }
      default:
        return;
    }
    this.store.saveMessage(convId, msg);
  }

  private pinPlanModels(ctx: PlannerContext, agents: AgentConfig[]): AgentConfig[] {
    return agents.map((a) => {
      const model = assignmentModel(ctx, a);
      return model && !a.model ? { ...a, model } : a;
    });
  }

  /** Check each distinct assignment once per design. Failed choices can only be replaced by checked ones. */
  private async checkTeam(
    conv: Conversation,
    run: Run,
    msg: ChatMessage,
    ctx: PlannerContext,
    lead: LeadAgentSettings,
    decision: PlanDecision,
    usage: PlanUsage[],
    replace = true,
    ceilingPermission: Permission = conv.settings.permission,
  ): Promise<PlanDecision> {
    const signal = AbortSignal.any([run.abort.signal, AbortSignal.timeout(60_000)]);
    const failedModels = new Set<string>();
    const checks = new Map<string, Promise<boolean>>();
    let agents = this.pinPlanModels(ctx, decision.agents);
    let replaced = false;
    let failed: AgentConfig[] = [];
    const verify = async (a: AgentConfig): Promise<boolean> => {
      const id = randomUUID();
      const label = `${providerLabel(a.provider, this.settings.customAcp.list())} · ${assignmentModel(ctx, a) || t().planModelDefault}`;
      this.activity(conv.id, msg, { type: 'tool_start', id, name: t().planCheckModel, detail: label });
      const entry: PlanUsage = { kind: 'modelCheck', provider: a.provider, model: assignmentModel(ctx, a) };
      usage.push(entry);
      let ok = false;
      try {
        if (this.isPaused(a.provider)) throw new AgentRunError(t().memberPausedTurn(this.pausedLabel(a.provider)));
        const runner = runnerFor(a.provider, this.settings.customAcp);
        if (!runner) throw new AgentRunError(t().unknownProvider(a.provider));
        const account = this.settings.resolveAccount(a.provider, a.account);
        const modelName = await this.modelFor(a.provider, a.model, account);
        const result = await this.withProviderAbort(a.provider, signal, (probeSignal) =>
          checkModel(runner, {
            bin: this.settings.bin(a.provider),
            env: this.settings.env(a.provider, account),
            backends: this.settings.backendsFor(a.provider),
            permission: effectiveMemberPermission(ceilingPermission, a.permission) === 'full' ? 'full' : 'read-only',
            sandboxTerminal: this.settings.sandboxTerminal(a.provider),
            model: modelName,
            signal: probeSignal,
          }),
        );
        ok = result.ok;
        Object.assign(entry, reportedUsage(result.usage));
      } catch {
        // A failed setup counts like a failed request. Let the other checks settle before fitting again.
      }
      this.activity(conv.id, msg, { type: 'tool_end', id, ok, ...(ok ? {} : { error: t().planModelNoReply }) });
      return ok;
    };
    // A ceiling on both time and retries keeps a broken backend from running through every model.
    for (let attempt = 0; attempt < 3 && !signal.aborted; attempt++) {
      const results = await Promise.all(
        agents.map((a) => {
          const probePerm = effectiveMemberPermission(ceilingPermission, a.permission) === 'full' ? 'full' : 'read-only';
          const key = `${assignmentKey(ctx, a)}\0${probePerm}`;
          let check = checks.get(key);
          if (!check) {
            check = verify(a);
            checks.set(key, check);
          }
          return check;
        }),
      );
      run.abort.signal.throwIfAborted();
      failed = agents.filter((_, i) => !results[i]);
      if (!failed.length) {
        if (!replaced) return { ...decision, agents };
        const kept = decision.source === 'kept';
        const reason = [kept ? '' : decision.reason, t().planAssignmentsAdjusted].filter(Boolean).join(' ');
        return { ...decision, ...(kept ? { source: 'fallback' as const, fallback: {} } : {}), agents, reason };
      }
      for (const a of failed) failedModels.add(assignmentKey(ctx, a));
      if (!replace || attempt === 2 || signal.aborted) break;
      try {
        agents = this.pinPlanModels(
          ctx,
          fitAgents(agents, { ...ctx, staffing: { ...ctx.staffing!, failedModels } }, lead, undefined, false, ceilingPermission),
        );
        replaced = true;
      } catch (err) {
        if (!(err instanceof PlanUnavailableError)) throw err;
        break;
      }
    }
    throw new PlanUnavailableError(
      t().planModelChecksFailed(
        failed
          .map((a) => `@${a.name} (${assignmentModel(ctx, a) ?? providerLabel(a.provider, this.settings.customAcp.list())})`)
          .join(', '),
      ),
    );
  }

  /**
   * Auto team: the lead agent (Settings) chooses the team for the user's question — keeping the
   * current team, using or adapting a template, or designing a new one — shown as a plan card. When
   * planning fails the current team is kept (the general-question template when there is none); when
   * it is stopped, the next question or Continue designs again. The team waits for the user's
   * confirmation, unless the conversation uses it at once (`autoConfirm`: it then answers when this
   * run ends).
   */
  private async designTeam(conv: Conversation, run: Run): Promise<void> {
    const stages: PlanUsage[] = [];
    const lead = this.settings.leadFor('design');
    const msg: ChatMessage = {
      id: randomUUID(),
      author: { kind: 'system' },
      createdAt: Date.now(),
      parts: [],
      status: 'streaming',
      usageQuestionId: run.designFor === undefined ? run.usageQuestionId : undefined,
      plan: { status: 'planning', usage: stages, lead: leadRecord(lead), ...(run.designFor !== undefined ? { forSchedule: true } : {}) },
    };
    conv.messages.push(msg);
    this.hub.emit(conv.id, { type: 'message', message: msg });
    this.store.saveMessage(conv.id, msg, true);

    // The question: everything the user said since the team last spoke or a team was designed (a
    // stopped design leaves its question standing). What was said before is its context.
    const since = questionStart(conv.messages);
    const asked = conv.messages.slice(since).filter((m) => m.author.kind === 'user');
    const fileNames =
      run.designFor !== undefined
        ? (conv.schedule?.attachments ?? []).map(attachmentLabel)
        : asked.flatMap((m) => attachmentsOf(m).map(attachmentLabel));
    // A design for the schedule is for its message, which nobody posted.
    const question =
      (run.designFor ?? asked.map(textOf).filter(Boolean).join('\n\n')) +
      (fileNames.length ? `\n\n(Attached files: ${fileNames.join(', ')})` : '');
    // The skills the user picked when they picked several (or the schedule's): the team needs a member for each.
    const skills = run.designFor !== undefined ? conv.schedule?.skills : asked.flatMap((m) => skillsOf(m) ?? []);
    const current: PlanConversation['current'] = conv.agents.length
      ? { agents: conv.agents, settings: { mode: conv.settings.mode, rounds: conv.settings.rounds, maxHops: conv.settings.maxHops } }
      : undefined;
    const history = historyForLead(conv.messages.slice(0, since));
    const project = this.projectForLead(conv);
    const started = Date.now();
    let ctx: PlannerContext | undefined;
    let reply = '';
    let failure: string | undefined;
    let decision: PlanDecision | undefined;
    let result: RunResult | undefined;
    /** Which member uses each skill, as the lead answered (`skillsForPlan()`). */
    let rawSkills: unknown;
    const unattendedDesign = run.designFor !== undefined || this.isUnattendedRun(run);
    const editAllowed =
      conv.settings.permission !== 'full' ||
      !unattendedDesign ||
      relayFolderRefusal({ ...conv.settings, permission: 'edit' }, agentFolderOptions(this.settings)) === undefined;
    const designPerm = effectiveTurnPermission(conv.settings.permission, unattendedDesign, editAllowed, Boolean(run.forcedReadOnly));
    const discovery = randomUUID();
    this.activity(conv.id, msg, { type: 'tool_start', id: discovery, name: t().planCheckAccounts });
    try {
      const rawCtx = await this.planner.context(conv.settings.cwd, conv.settings.extraCwds, true, designPerm);
      const liveLimits = this.settings.limits();
      ctx = {
        ...rawCtx,
        maxTeamAgents: rawCtx.maxTeamAgents ?? liveLimits.maxTeamAgents,
        maxAutoTeamAgents: rawCtx.maxAutoTeamAgents ?? liveLimits.maxAutoTeamAgents,
      };
      this.activity(conv.id, msg, { type: 'tool_end', id: discovery, ok: true });
      run.abort.signal.throwIfAborted();
      if (this.isPaused(lead.provider)) {
        msg.plan!.leadUnavailable = true;
        throw new Error(t().leadPaused(this.pausedLabel(lead.provider)));
      }
      if (!memberAvailable(ctx, lead, false, 'read-only')) msg.plan!.leadUnavailable = true;
      if (ctx.staffing && !ctx.available.length) throw new PlanUnavailableError(t().planNoAvailableModel(run.designFor !== undefined));
      if (msg.plan!.leadUnavailable) throw new Error(t().planLeadUnavailable);
      const planning: PlanUsage = { kind: 'planning' };
      stages.push(planning);
      const budgets = this.budgetStatusesFor(conv);
      const leadModel = await this.modelFor(lead.provider, lead.model, lead.account);
      const leadEffort = await this.effortFor(lead.provider, leadModel, lead.effort, lead.account);
      const leadRunner = runnerFor(lead.provider, this.settings.customAcp);
      if (!leadRunner) throw new AgentRunError(t().unknownProvider(lead.provider));
      const planCtx = ctx;
      result = await this.withProviderAbort(lead.provider, run.abort.signal, (leadSignal, pauseAbort) =>
        leadRunner
          .run({
            bin: this.settings.bin(lead.provider),
            env: this.settings.env(lead.provider, lead.account),
            backends: this.settings.backendsFor(lead.provider),
            ...this.settings.leadRunNative(lead, 'design'),
            sandboxTerminal: this.settings.sandboxTerminal(lead.provider),
            prompt: buildPlannerPrompt(question, { ...conv.settings, permission: designPerm }, planCtx, {
              history,
              current,
              ...(run.designFor !== undefined ? { schedule: { newChat: Boolean(conv.schedule?.newChat) } } : {}),
              ...(project ? { project } : {}),
              ...(skills?.length ? { skills } : {}),
              ...(budgets.length ? { budgets } : {}),
            }),
            systemPrompt: PLANNER_BRIEFING,
            outputSchema: planSchema(planCtx.available),
            cwd: conv.settings.cwd,
            permission: 'read-only',
            timeoutMs: liveLimits.turnTimeoutMinutes * 60_000,
            stateKey: stateKeys.lead(conv.id),
            model: leadModel,
            effort: leadEffort,
            signal: leadSignal,
            onEvent: (e) => {
              if (e.type === 'text') reply += e.text;
              else if (e.type === 'text_end') reply += '\n';
              else this.activity(conv.id, msg, e);
            },
          })
          .catch((err: unknown) => {
            if (err instanceof AgentRunError) Object.assign(planning, reportedUsage(err.usage));
            if (pauseAbort.signal.aborted && !run.abort.signal.aborted) {
              msg.plan!.leadUnavailable = true;
              throw new AgentRunError(t().leadPaused(this.pausedLabel(lead.provider)));
            }
            if (!run.abort.signal.aborted) msg.plan!.leadUnavailable = true;
            throw err;
          }),
      );
      // The lead agent's session belongs to this conversation too.
      if (result.sessionId) this.linkSession(conv, lead.provider, result.sessionId);
      Object.assign(planning, reportedUsage(result));
      const answer = leadReply(reply, result.structured);
      decision = decidePlan(answer, ctx, lead, current, designPerm);
      rawSkills = answer.skills;
    } catch (err) {
      if (!run.abort.signal.aborted) {
        console.warn('[orchestrator] team design failed:', (err as Error).message);
        failure = (err as Error).message;
        if (ctx && !(err instanceof PlanUnavailableError)) {
          try {
            // What the lead answered: its text, or the structured answer its CLI gave.
            const raw = reply.trim() || (result?.structured !== undefined ? JSON.stringify(result.structured) : '');
            const diagnostic = raw && raw !== failure ? `${failure}\n\n${raw}` : failure;
            decision = fallbackPlan(ctx, lead, diagnostic, current, designPerm);
          } catch (fallbackError) {
            failure = (fallbackError as Error).message;
          }
        }
      }
    }

    const checkOnConfirm = Boolean(ctx?.staffing && designPerm === 'full' && !conv.settings.autoConfirm);
    if (decision && ctx?.staffing && !checkOnConfirm && !run.abort.signal.aborted) {
      try {
        decision = await this.checkTeam(conv, run, msg, ctx, lead, decision, stages, true, designPerm);
      } catch (err) {
        decision = undefined;
        failure = (err as Error).message;
      }
    }
    for (const p of msg.parts) if (p.type === 'tool' && p.status === 'running') p.status = 'error';
    msg.meta = { durationMs: Date.now() - started, ...stages.reduce(addUsage, {}) };
    if (run.abort.signal.aborted) {
      msg.status = 'aborted';
    } else if (!decision) {
      msg.plan = { ...msg.plan!, status: 'failed', reason: failure };
      msg.status = 'done';
    } else {
      // Members who stay on keep their ids, and with them their sessions.
      const proposed = checkOnConfirm && ctx ? this.pinPlanModels(ctx, decision.agents) : decision.agents;
      const agents = keepMemberIds(proposed, conv.agents, !ctx?.staffing);
      // Preserve on-demand tools attached by the lead for this question on staying members (unless explicitly turned off).
      if (decision.attachedTools?.length && ctx?.library?.length) {
        const keyByName = new Map(ctx.library.filter((i) => i.onDemand).map((i) => [i.name, i.key]));
        for (const attached of decision.attachedTools) {
          const key = keyByName.get(attached.name);
          if (!key) continue;
          for (const memberName of attached.members) {
            const agent = agents.find((a) => a.name === memberName);
            if (agent && agent.tools?.[key] !== false) {
              agent.tools = { ...(agent.tools ?? {}), [key]: true };
            }
          }
        }
      }
      const now = Boolean(conv.settings.autoConfirm);
      const hasRecommendedTools = Boolean(decision.recommendedTools?.length);
      const forSchedule = run.designFor !== undefined;
      const autoApplyRecs = shouldAutoApplyPlanRecommendations(now, hasRecommendedTools);
      const awaitingConfirmation = shouldAwaitPlanConfirmation(now);
      const autoProceed = canAutoProceedPlan(now, forSchedule);
      const planSkills = skills?.length ? skillsForPlan(rawSkills, agents, skills) : [];
      msg.plan = {
        ...msg.plan!,
        status: 'ready',
        ...decision,
        agents,
        ...(planSkills.length ? { skills: planSkills } : {}),
        ...(now ? { confirmedAt: Date.now(), autoConfirmed: true } : awaitingConfirmation ? { awaitingConfirmation: true } : {}),
        ...(checkOnConfirm ? { checkOnConfirm: true } : {}),
      };
      msg.status = 'done';
      // Used at once (auto-applying all suggested scenario tools on demand), or kept waiting for confirmation.
      if (now) {
        if (autoApplyRecs && msg.plan.recommendedTools?.length) {
          const recReadyOverrides: Partial<Record<RelayToolGroup, boolean>> = {};
          for (const item of ctx?.recommendations ?? []) {
            if (item.kind === 'relay' && item.connected !== undefined) {
              recReadyOverrides[item.slug as RelayToolGroup] = item.connected;
            }
          }
          try {
            this.applyRecommendedIdsToPlan(
              msg.plan,
              msg.plan.recommendedTools.map((r) => r.id),
              agents,
              this.settings.relayConnectionReady(recReadyOverrides),
              true,
            );
          } catch (err) {
            console.warn('[orchestrator] auto-applying recommended tools failed:', (err as Error).message);
          }
        }
        this.applyPlan(conv, msg.plan);
        if (autoProceed) run.answerNext = true;
      }
    }
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  /**
   * Lead review: the lead agent (Settings) reads what the team said since its last review and tells
   * the user what to look at closely and what to do next, on a card after the replies. It runs
   * read-only, as the last step of the team's run: Stop stops it, and so does a message the user sends
   * meanwhile, which goes at once. A review that fails or is stopped says so on its card; the next one
   * reads these replies again.
   */
  private async reviewReplies(conv: Conversation, run: Run, again?: ChatMessage): Promise<void> {
    // Reviewed again: what came before its card, which reads as it did when the card was made.
    const material = reviewMaterial(again ? conv.messages.slice(0, conv.messages.indexOf(again)) : conv.messages);
    if (!material.replies.length) return;
    const lead = this.settings.leadFor('review');
    const replyIds = material.replies.map((m) => m.id);
    // In parallel mode with write access, what each member changed is in its own worktrees until it is
    // applied: the lead is told where, and may read them, as it may the other working directories.
    // In the team's own worktrees likewise: what it changed is there.
    const worktrees = run.ws.isolated && !run.ws.team ? this.reviewWorktrees(conv, run, material.replies) : [];
    const team = run.ws.team ? this.teamDirs(conv, run.ws.folders ?? []).map((f) => f.cwd) : [];
    const addDirs = [...(conv.settings.extraCwds ?? []), ...worktrees.flatMap((w) => w.dirs), ...team];
    const reviewing: LeadReview = {
      status: 'reviewing',
      lead: leadRecord(lead),
      replyIds,
      ...(material.fromId ? { fromId: material.fromId } : {}),
    };
    // Reviewed again: the same card, reviewing once more in its place, its question's usage kept. What it was
    // comes back when this review is stopped, and what it spent before is added to what this one spends.
    const before = again ? { status: again.status, review: again.review } : undefined;
    const earlier = { durationMs: again?.meta?.durationMs ?? 0, spent: reportedUsage(again?.meta) };
    const msg: ChatMessage = again ?? {
      id: randomUUID(),
      author: { kind: 'system' },
      createdAt: Date.now(),
      parts: [],
      status: 'streaming',
      usageQuestionId: run.usageQuestionId,
      review: reviewing,
    };
    if (again) {
      again.status = 'streaming';
      again.review = reviewing;
      delete again.meta;
    } else conv.messages.push(msg);
    this.hub.emit(conv.id, { type: 'message', message: msg });
    // Reviewed again, the card is saved only once this review ends: a server killed meanwhile finds it as it was.
    if (!again) this.store.saveMessage(conv.id, msg, true);

    this.reviewing.add(conv.id);
    // Stop stops it with the run; switching lead review off stops it alone.
    run.reviewAbort = new AbortController();
    const signal = AbortSignal.any([run.abort.signal, run.reviewAbort.signal]);
    const started = Date.now();
    // What every try took, the ones that failed included (and the card's earlier reviews).
    let spent: ReportedUsage = earlier.spent;
    let review: Pick<LeadReview, 'summary' | 'highlights' | 'nextSteps'> | undefined;
    let failure = '';
    // Tries again on the same model when its connection, the service or a rate limit failed it, as a member's turn
    // does (`recoveryStep()`), within the live limit of retries; never on another model: the lead member's is the
    // user's choice. A reply it could not read is not tried again.
    const retryLimit = this.settings.limits().turnRetries;
    let retries = 0;
    try {
      if (this.isPaused(lead.provider)) {
        throw new AgentRunError(t().leadPaused(this.pausedLabel(lead.provider)));
      }
      for (;;) {
        try {
          let reply = '';
          const reviewModel = await this.modelFor(lead.provider, lead.model, lead.account);
          const reviewEffort = await this.effortFor(lead.provider, reviewModel, lead.effort, lead.account);
          const reviewRunner = runnerFor(lead.provider, this.settings.customAcp);
          if (!reviewRunner) throw new AgentRunError(t().unknownProvider(lead.provider));
          let pausedDuringReview = false;
          const result = await this.withProviderAbort(lead.provider, signal, (reviewSignal, pauseAbort) =>
            reviewRunner
              .run({
                bin: this.settings.bin(lead.provider),
                env: this.settings.env(lead.provider, lead.account),
                backends: this.settings.backendsFor(lead.provider),
                ...this.settings.leadRunNative(lead, 'review'),
                sandboxTerminal: this.settings.sandboxTerminal(lead.provider),
                prompt: buildReviewPrompt(material, conv.agents, conv.settings, worktrees, team),
                systemPrompt: REVIEWER_BRIEFING,
                outputSchema: REVIEW_SCHEMA,
                cwd: conv.settings.cwd,
                ...(addDirs.length ? { addDirs } : {}),
                permission: 'read-only',
                timeoutMs: this.settings.limits().turnTimeoutMinutes * 60_000,
                stateKey: stateKeys.review(conv.id),
                model: reviewModel,
                effort: reviewEffort,
                signal: reviewSignal,
                onEvent: (e) => {
                  if (e.type === 'text') reply += e.text;
                  else if (e.type === 'text_end') reply += '\n';
                },
              })
              .catch((err: unknown) => {
                if (pauseAbort.signal.aborted && !signal.aborted) pausedDuringReview = true;
                throw err;
              }),
          ).catch((err: unknown) => {
            if (pausedDuringReview) throw new AgentRunError(t().leadPaused(this.pausedLabel(lead.provider)));
            throw err;
          });
          spent = addUsage(spent, result);
          this.clearAuthExpired(lead.provider, lead.account ?? '', 'turn_succeeded');
          // The lead agent's session belongs to this conversation too.
          if (result.sessionId) this.linkSession(conv, lead.provider, result.sessionId);
          review = parseReviewReply(reply, material.replies, result.structured);
          break;
        } catch (err) {
          if (err instanceof AgentRunError && err.usage) spent = addUsage(spent, err.usage);
          if (this.isPaused(lead.provider) && !signal.aborted) {
            failure = t().leadPaused(this.pausedLabel(lead.provider));
            break;
          }
          if (signal.aborted || (err instanceof AgentRunError && err.aborted)) break;
          const kind = classifyRunError((err as Error).message, err instanceof AgentRunError ? err.kind : undefined);
          const step = recoveryStep({
            kind,
            aborted: false,
            said: false,
            canContinue: false,
            retries,
            retryLimit,
            switches: 0,
            switchLimit: 0,
            hasFallback: false,
          });
          if (step !== 'retry') {
            if (kind === 'auth') this.reportAuthExpired(conv, lead.provider, lead.account ?? '', (err as Error).message, run.durableRunId);
            console.warn('[orchestrator] lead review failed:', (err as Error).message);
            failure = (err as Error).message.trim().slice(0, 500);
            break;
          }
          retries++;
          console.warn(`[orchestrator] lead review failed (${kind}), trying again (${retries}/${retryLimit}):`, (err as Error).message);
          // Stopped while it waits: its card says so, as for a review stopped under way.
          await waitOrStop(this.retryWaitMs(retries), signal).catch(() => undefined);
          if (signal.aborted) break;
        }
      }
    } finally {
      this.reviewing.delete(conv.id);
    }

    msg.meta = { durationMs: earlier.durationMs + Date.now() - started, ...spent };
    if (signal.aborted && before) {
      // Reviewed again and stopped (Stop, a message sent, lead review switched off, the server stopping): the
      // card is as it was, its reason and its button with it, and what the stopped review spent added to it.
      msg.status = before.status;
      if (before.review) msg.review = before.review;
    } else if (signal.aborted) {
      msg.status = 'aborted';
    } else {
      const read = { replyIds, ...(material.fromId ? { fromId: material.fromId } : {}) };
      msg.review = review
        ? { status: 'ready', lead: leadRecord(lead), ...review, ...read }
        : { status: 'failed', lead: leadRecord(lead), ...read, ...(failure ? { error: failure } : {}) };
      msg.status = 'done';
    }
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  /**
   * The worktrees of the members whose replies a review reads, in parallel mode with write access: for
   * each member, its folder of each working directory, in their order.
   */
  private reviewWorktrees(conv: Conversation, run: Run, replies: ChatMessage[]): { name: string; dirs: string[] }[] {
    const out: { name: string; dirs: string[] }[] = [];
    const members = replies.some((m) => m.author.kind === 'agent' && m.author.agentId === LEAD_SKILL_AGENT_ID)
      ? [this.leadSkillMember(), ...conv.agents]
      : conv.agents;
    for (const agent of members) {
      if (!replies.some((m) => m.author.kind === 'agent' && m.author.agentId === agent.id)) continue;
      const own = conv.worktrees[agent.id] ?? [];
      const dirs = (run.ws.folders ?? []).flatMap((f) => {
        const wt = own.find((w) => w.root === f.root);
        return wt ? [worktreeCwd(f.root, f.cwd, wt.path)] : [];
      });
      if (dirs.length) out.push({ name: agent.name, dirs });
    }
    return out;
  }

  /**
   * Each working directory (`folders`) as the team has it in its own worktrees, with the worktree's
   * path as its repository root: none when one of them has no worktree there (they are made before the
   * first turn of a run that works in them, `prepareTeamWorktrees`), or it is marked for a reset.
   */
  private teamDirs(conv: Conversation, folders: { cwd: string; root: string }[]): { cwd: string; root: string }[] {
    const own = conv.worktrees[TEAM_WORKTREE] ?? [];
    const out: { cwd: string; root: string }[] = [];
    for (const f of folders) {
      const wt = own.find((w) => w.root === f.root && !w.needsReset);
      if (!wt || !existsSync(wt.path)) return [];
      out.push({ cwd: worktreeCwd(f.root, f.cwd, wt.path), root: wt.path });
    }
    return out;
  }

  // Team checks ---------------------------------------------------------------

  /** Where team checks look: the working directories with their repositories, never in the CLIs' homes. */
  private checkFolders(folders: { cwd: string; root: string }[], isolated: boolean, team = false): CheckFolders {
    return { folders, exclude: this.snapshotExcludes(), commits: !isolated, ...(team ? { team } : {}) };
  }

  /** The conversation's working directories now, each with the root of its repository (itself when it is in none). */
  private async foldersNow(conv: Conversation): Promise<{ cwd: string; root: string }[]> {
    return Promise.all(cwdsOf(conv.settings).map(async (cwd) => ({ cwd, root: (await repoRoot(cwd).catch(() => null)) ?? cwd })));
  }

  /**
   * What the members changed in their worktrees so far (parallel mode), as paths in the working
   * directories: what applying their results would bring. A worktree whose result was applied is left
   * out: what it brought is in the working directory, where the checks look anyway.
   */
  private async worktreeChanges(conv: Conversation, folders: { cwd: string; root: string }[]): Promise<WorktreeChange[]> {
    const out: WorktreeChange[] = [];
    const status = { A: 'added', M: 'changed', D: 'removed' } as const;
    for (const agentId of Object.keys(conv.worktrees)) {
      // The team's own are checked where they are (`teamDirs`), when it works there.
      if (agentId === TEAM_WORKTREE) continue;
      const by = this.agentById(conv, agentId)?.name ?? agentId;
      for (const wt of await this.currentWorktrees(conv, agentId)) {
        if (wt.needsReset) continue;
        const files = await diffFiles(wt.root, wt.base, await worktreeHead(wt.root, wt.branch));
        for (const folder of folders.filter((f) => f.root === wt.root)) {
          for (const f of files) {
            const rel = relative(folder.cwd, join(wt.root, f.path));
            if (!rel || isOutsideRel(rel)) continue;
            out.push({ cwd: folder.cwd, path: rel.split(sep).join('/'), change: status[f.status], by });
          }
        }
      }
    }
    return out;
  }

  /**
   * Every rule of the conversation's list, as one that could not be checked (`why`): never a pass. Its
   * commands too, unless the caller posts them itself (`withCommands` false).
   */
  private unchecked(conv: Conversation, why: string, withCommands = true): CheckOutcome[] {
    const list = conv.settings.checks;
    const rules: CheckOutcome['rule'][] = [
      ...(protectedPatterns(list).length ? ['paths' as const] : []),
      ...(list?.commitPattern ? ['commits' as const] : []),
      ...(list?.previewApp ? ['preview' as const] : []),
    ];
    return [
      ...rules.map((rule) => ({ rule, status: 'error' as const, reason: why })),
      ...(withCommands ? (list?.commands ?? []) : []).map((c) => ({
        rule: 'command' as const,
        status: 'error' as const,
        commandId: c.id,
        command: c.run,
        reason: why,
      })),
    ];
  }

  /** A command's outcome before it has run: running, or not run (`status`, why). */
  private commandPending(cmd: CheckCommand, status: 'running' | 'na' = 'running', reason?: string): CheckOutcome {
    return { rule: 'command', status, commandId: cmd.id, command: cmd.run, ...(reason ? { reason } : {}) };
  }

  /** A team checks result's message, changed: shown and saved again. */
  private updateChecks(conv: Conversation, msg: ChatMessage, outcomes: CheckOutcome[], startedAt: number): void {
    msg.checks = { ...msg.checks!, outcomes, status: overallStatus(outcomes), durationMs: Date.now() - startedAt };
    this.hub.emit(conv.id, { type: 'message', message: msg });
    this.store.saveMessage(conv.id, msg, true);
    this.maybeVerifyCardsFromChecks(conv, msg);
  }

  /** Upgrades `done` project cards assigned to `conv` to `verified` when objective team checks pass. */
  private maybeVerifyCardsFromChecks(conv: Conversation, msg: ChatMessage): void {
    const checks = msg.checks;
    if (!checks || checks.status !== 'passed' || !checks.outcomes.some((o) => o.status === 'passed')) return;
    const group = this.store.taskGroupOf(conv.id);
    if (!group) return;
    this.store.upgradeThreadCardsEvidence(group.id, conv.id, 'system-check', {
      checkPassed: true,
      ref: `checks:${msg.id.slice(0, 8)}`,
      summary: 'Team checks passed',
      verifiedBy: 'team-checks',
    });
  }

  /**
   * The files a run changed that the checks' commands read (`checkConfigFiles()`): test and lint
   * configuration, the files a command line names (from the folder it runs in), and `package.json` when
   * its scripts or the test and lint settings in it changed. Compared as full paths (links resolved),
   * shown relative to the first working directory when they are in it.
   */
  private async changedCheckConfig(conv: Conversation, replies: ChatMessage[], commands: CheckCommand[]): Promise<string[]> {
    const span = new Map<string, { base: string; head: string; files: Set<string> }>();
    for (const m of replies) {
      for (const c of m.changes ?? []) {
        if (c.isolated) continue;
        const s = span.get(c.root) ?? { base: c.base, head: c.head, files: new Set<string>() };
        s.head = c.head;
        for (const f of c.files) s.files.add(f.path);
        span.set(c.root, s);
      }
    }
    return this.configChangesIn(conv, span, commands);
  }

  /** `changedCheckConfig()` for the changes base..head of each repository (`span`, files relative to its root). */
  private async configChangesIn(
    conv: Conversation,
    span: Map<string, { base: string; head: string; files: Set<string> }>,
    commands: CheckCommand[],
  ): Promise<string[]> {
    const real = (p: string) => {
      try {
        return realpathSync(p);
      } catch {
        return p;
      }
    };
    const cwds = cwdsOf(conv.settings);
    const first = real(cwds[0]!);
    const named = new Set(commands.flatMap((c) => namedFiles(c.run, real(commandCwd(c, cwds) ?? cwds[0]!))));
    const shown = (abs: string) => relativeInside(first, abs) ?? abs;
    const out: string[] = [];
    for (const [root, s] of span) {
      const paths = [...s.files].map((p) => ({ p, abs: join(real(root), ...p.split('/')) }));
      out.push(
        ...checkConfigFiles(
          paths.map((x) => x.abs),
          named,
        ).map(shown),
      );
      for (const { p, abs } of paths) {
        if (basename(p) !== 'package.json') continue;
        const read = async (commit: string) => {
          try {
            const json = JSON.parse((await fileAt(root, commit, p)) ?? '{}') as Record<string, unknown>;
            return PACKAGE_JSON_KEYS.map((k) => json[k]);
          } catch {
            return ['unreadable'];
          }
        };
        if (!isDeepStrictEqual(await read(s.base), await read(s.head))) out.push(shown(abs));
      }
    }
    return [...new Set(out)];
  }

  /**
   * Where the team checks' commands run, and what they may not reach (`runCheckCommand()`), with the
   * conversation's permission, or the one Team settings is being changed to (Try it).
   */
  private commandPlace(conv: Conversation, signal: AbortSignal, permission: Permission = conv.settings.permission): CheckCommandPlace {
    const unsandboxed = permission === 'full';
    return {
      cwds: cwdsOf(conv.settings),
      unsandboxed,
      protectedPaths: unsandboxed ? [] : protectedReads(),
      privateRoots: unsandboxed ? [] : privateRoots(this.settings.openAgentHome('opencode'), undefined, this.settings.openAgentRoots()),
      signal,
    };
  }

  /**
   * A member's turn's hooks (`turnHooks()`), in a run that may write, on a system that runs commands:
   * where its CLI can run them (`HOOK_PROVIDERS`); on another CLI none, with a note in the reply. They run
   * in the turn's own working directories (its worktrees in parallel mode, the team's when it has them),
   * as the commands do.
   */
  private turnHooksOf(
    conv: Conversation,
    agent: AgentConfig,
    cwds: string[],
    workspace: BriefingWorkspace,
    signal: AbortSignal,
    notice: (text: string) => void,
    permission?: Permission,
  ): TurnHooks | undefined {
    const list = conv.settings.checks?.hooks;
    const memberPerm = permission ?? effectiveMemberPermission(conv.settings.permission, agent.permission);
    if (!list?.length || memberPerm === 'read-only' || this.checkCommandDeps.platform === 'win32') return undefined;
    if (!HOOK_PROVIDERS.includes(agent.provider)) {
      notice(t().hooksUnsupported(providerLabel(agent.provider, this.settings.customAcp.list())));
      return undefined;
    }
    const place = { ...this.commandPlace(conv, signal, memberPerm), cwds };
    const gateway = this.gateway;
    const hooks = workspace.kind !== 'shared' ? list.map((hook) => mapCheckFolder(hook, workspace.folders)) : list;
    return turnHooks(hooks, {
      place,
      agent: agent.name,
      provider: agent.provider,
      notice,
      ...(gateway ? { program: gateway.hookProgram.bind(gateway) } : {}),
      deps: this.checkCommandDeps,
    });
  }

  /**
   * A result's commands still running once they can run no more (an error, Stop): could not run, with
   * why. A card never stays "checking" with nothing left to finish it.
   */
  private settleCommands(conv: Conversation, msg: ChatMessage, startedAt: number, why?: string): void {
    if (!msg.checks?.outcomes.some((o) => o.status === 'running')) return;
    // No error: they were stopped, which says nothing of the team's work.
    const settled = why ? { reason: why } : { reason: t().stoppedNote, notRun: 'stopped' as const };
    const outcomes = msg.checks.outcomes.map((o) => (o.status === 'running' ? { ...o, status: 'error' as const, ...settled } : o));
    this.updateChecks(conv, msg, outcomes, startedAt);
  }

  /**
   * What the commands were last kept from running for (a run changed what they read): the latest result
   * whose commands ran or were held back says, unless the user skipped it. A result in between that ran
   * none (the team stopped to ask, Check again in parallel mode or read-only, the commands stopped)
   * carries it on, so only the user's confirmation (Check again with `confirm`, which runs them) or Skip
   * ends it.
   */
  private heldGate(conv: Conversation): string[] {
    // A card that ran none but shows the gate it carries on counts too: skipping it ends the gate.
    const last = conv.messages.findLast(
      (m) =>
        m.checks &&
        !m.checks.historical &&
        m.checks.outcomes.some((o) => o.rule === 'command' && ((o.status !== 'na' && !o.notRun) || Boolean(o.configChanged?.length))),
    );
    if (!last?.checks || last.checks.skippedAt) return [];
    return [...new Set(last.checks.outcomes.flatMap((o) => o.configChanged ?? []))];
  }

  /**
   * Run a result's commands one after another, its card saying how each went as it goes (`gate`: none
   * is run, as the run changed what they read: could not run, or failed in a run nobody watched). What
   * each command changed in the working directories (not ignored by git) is said with it. Stopped, the
   * commands not run yet say so.
   */
  private async runResultCommands(
    conv: Conversation,
    msg: ChatMessage,
    commands: CheckCommand[],
    o: {
      signal: AbortSignal;
      startedAt: number;
      gate?: { files: string[]; unattended: boolean };
      /** Where they run instead of the working directories (a check tree's), and each command as it runs there. */
      cwds?: string[];
      /** The permission they run with, instead of the conversation's (in the sandbox below full access). */
      as?: Permission;
      mapCommand?: (c: CheckCommand) => CheckCommand;
    },
  ): Promise<void> {
    const set = (outcome: CheckOutcome) => {
      const outcomes = msg.checks!.outcomes.map((x) => (x.rule === 'command' && x.commandId === outcome.commandId ? outcome : x));
      this.updateChecks(conv, msg, outcomes, o.startedAt);
    };
    if (o.gate?.files.length) {
      const files = o.gate.files.join(', ');
      for (const c of commands) {
        set({
          ...this.commandPending(c),
          status: o.gate.unattended ? 'failed' : 'error',
          reason: o.gate.unattended ? t().checksConfigChangedUnattended(files) : t().checksConfigChanged(files),
          configChanged: o.gate.files,
        });
      }
      return;
    }
    const place = { ...this.commandPlace(conv, o.signal, o.as), ...(o.cwds ? { cwds: o.cwds } : {}) };
    const roots = [...new Set(await Promise.all(place.cwds.map(async (cwd) => (await repoRoot(cwd).catch(() => null)) ?? cwd)))];
    const snap = async () => {
      const out = new Map<string, string>();
      for (const root of roots) {
        try {
          out.set(root, (await snapshot(root, this.snapshotExcludes())).commit);
        } catch {
          /* not a repository, or git failed: what it wrote is not said */
        }
      }
      return out;
    };
    const labels = folderLabels(roots);
    for (const c of commands) {
      if (o.signal.aborted) break;
      const before = await snap();
      const outcome = { ...(await runCheckCommand(o.mapCommand ? o.mapCommand(c) : c, place, this.checkCommandDeps)), command: c.run };
      const wrote: string[] = [];
      for (const [root, commit] of await snap()) {
        const was = before.get(root);
        if (!was || was === commit) continue;
        try {
          for (const f of await diffFiles(root, was, commit)) wrote.push(roots.length > 1 ? `${labels.get(root)}/${f.path}` : f.path);
        } catch {
          /* as above */
        }
      }
      set({ ...outcome, ...(wrote.length ? { wroteFiles: wrote.slice(0, 20) } : {}) });
    }
    if (o.signal.aborted) {
      for (const c of commands) {
        const now = msg.checks!.outcomes.find((x) => x.rule === 'command' && x.commandId === c.id);
        if (now?.status === 'running') set({ ...now, status: 'error', reason: t().stoppedNote, notRun: 'stopped' });
      }
    }
  }

  /** Post a team checks result after the team's replies. */
  private postChecks(conv: Conversation, checks: ChecksResult): ChatMessage {
    const msg: ChatMessage = { id: randomUUID(), author: { kind: 'system' }, createdAt: Date.now(), parts: [], status: 'done', checks };
    conv.messages.push(msg);
    this.hub.emit(conv.id, { type: 'message', message: msg });
    this.store.saveMessage(conv.id, msg, true);
    this.maybeVerifyCardsFromChecks(conv, msg);
    return msg;
  }

  /** The current pause's unfinished checks, using the latest baseline after an interrupted recheck. */
  private pendingPauseChecks(conv: Conversation): ChatMessage | undefined {
    const latest = latestChecks(conv.messages);
    const checks = latest?.checks;
    if (!checks || checks.skippedAt) return undefined;
    const question = conv.messages.findLast((m) => m.author.kind === 'agent' && m.asked);
    if (!question || !checks.replyIds?.includes(question.id)) return undefined;
    if (checks.when === 'pause') return latest;
    if (
      checks.when !== 'recheck' ||
      !checks.outcomes.some((o) => o.rule === 'command' && (o.notRun === 'stopped' || o.notRun === 'interrupted'))
    ) {
      return undefined;
    }
    const paused = conv.messages.findLast(
      (m) => m.checks?.when === 'pause' && !m.checks.historical && isDeepStrictEqual(m.checks.replyIds, checks.replyIds),
    );
    return paused && !paused.checks?.skippedAt ? latest : undefined;
  }

  /**
   * Before the first turn of a run that may write (edit or full access), in a conversation with team
   * checks: where its folders stand (`RunCheck.start`). While the latest result has not passed and the
   * user has not gone on without it, the run is checked from where that result's run started, so that
   * what it puts back passes. One that cannot start says so in the run's card.
   */
  private async startChecks(conv: Conversation, run: Run): Promise<void> {
    const list = conv.settings.checks;
    if (!hasChecks(list) || !run.ws.folders?.length) return;
    const previous = run.pausedChecks ?? checksHold(conv.messages);
    let carried = previous ? this.store.checksBaseline<StoredBaseline>(conv.id, previous.id) : undefined;
    // In the team's own worktrees when it works there: what it changes is there, and what another
    // conversation writes in the working directories meanwhile is not the team's.
    const folders = run.ws.team ? this.teamDirs(conv, run.ws.folders) : run.ws.folders;
    // A result that did not pass in the working directories is checked in their copies, from where it began.
    if (carried && run.ws.team && folders.length) {
      carried = baselineIn(
        carried,
        run.ws.folders.map((f, i) => ({ from: f.cwd, to: folders[i]!.cwd })),
      );
    }
    try {
      if (!folders.length) throw new Error(t().noTeamWorktree);
      run.checks = await RunCheck.start(list, this.checkFolders(folders, run.ws.isolated, run.ws.team), this.clock(), carried);
    } catch (err) {
      run.checksError = (err as Error).message;
    }
  }

  /**
   * Once the team has answered, or stopped to ask the user something: check its work and post the
   * result after its replies, when the run changed anything the checks cover (files, protected files,
   * commits); nothing after Stop, nor for a conversation being deleted. One that did not pass in a run
   * nobody watches is the schedule's failure. The run still holds its folders: nothing else writes there
   * while they are checked.
   */
  private async finishChecks(conv: Conversation, run: Run): Promise<void> {
    if ((!run.checks && !run.checksError) || run.abort.signal.aborted || this.closing) return;
    if (this.deleting.has(conv.id) || this.store.get(conv.id) !== conv) return;
    const replies = conv.messages.slice(run.from).filter((m) => m.author.kind === 'agent');
    // In a project folder chat, if this run already ran pre-share team checks (`when: 'share'`) on the worktree's
    // final state (no agent turn or file edits happened afterwards, and previewApp covered every changed reply in
    // this run when enabled), keep that card as the latest check result rather than shadowing it with a `when: 'run'`
    // card that marks commands N/A.
    const projRoot = run.ws.team ? projectFolderOf(this.store, conv) : undefined;
    if (projRoot) {
      const runMsgs = conv.messages.slice(run.from);
      const lastShareIdx = runMsgs.findLastIndex((m) => m.checks?.when === 'share' && !m.checks.historical);
      const lastAgentIdx = runMsgs.findLastIndex((m) => m.author.kind === 'agent');
      if (lastShareIdx > lastAgentIdx) {
        const shareCard = runMsgs[lastShareIdx]!;
        const wt = this.projectWorktree(conv, projRoot);
        const tip = wt ? await worktreeHead(projRoot, wt.branch).catch(() => undefined) : undefined;
        const checkedTip = shareCard.checks?.applyOf?.heads?.split(':')[1];
        const checkedApps = new Set(shareCard.checks?.appReplies ?? []);
        const previewCovered =
          !conv.settings.checks?.previewApp ||
          replies.filter((r) => r.changes?.some((c) => c.files.length)).every((r) => checkedApps.has(r.id));
        if (previewCovered && (shareCard.checks?.applied || (tip && checkedTip && tip === checkedTip))) return;
      }
    }
    const started = Date.now();
    let outcomes: CheckOutcome[];
    let touched = true;
    try {
      if (!run.checks) throw new Error(run.checksError);
      // The team's own worktrees are where its checks look already.
      const worktrees = run.ws.isolated && !run.ws.team ? await this.worktreeChanges(conv, run.ws.folders ?? []) : [];
      ({ outcomes, touched } = await run.checks.finish(worktrees));
    } catch (err) {
      // The commands are posted below when they can run; when the checks could not start, as these.
      outcomes = this.unchecked(conv, (err as Error).message, !run.checks);
    }
    // The app the team built opens in a preview: from the files its turns changed, whatever else could be checked.
    let appReplies: string[] | undefined;
    if (conv.settings.checks?.previewApp) {
      appReplies = this.appReplies(conv, [...(run.pausedChecks?.checks?.replyIds ?? []), ...replies.map((m) => m.id)]);
      outcomes = [...outcomes.filter((o) => o.rule !== 'preview'), this.previewOutcome(conv, appReplies)];
    }
    if (!run.pausedChecks && !touched && !replies.some((m) => m.changes?.some((c) => c.files.length))) return;
    // Commands the latest result was kept from running for stay kept from it until the user confirms
    // or skips it: a later run that did not touch the settings again does not run them unconfirmed.
    const carried = this.heldGate(conv);
    // Commands once the team has finished, in the working directories: not when it stopped to ask the
    // user something, nor in parallel mode, whose results are in the members' worktrees, nor in the
    // team's own: they run when the result is applied.
    const commands = run.checks ? (conv.settings.checks?.commands ?? []) : [];
    // Only the app preview to check, and no turn made an app: nothing to say (unless a failure waits, which this passes).
    if (!commands.length && outcomes.every((o) => o.rule === 'preview' && o.status === 'na') && !checksHold(conv.messages)) return;
    const skipped = conv.pause
      ? t().checksCommandsAtEnd
      : run.ws.team
        ? t().checksCommandsTeam
        : run.ws.isolated
          ? t().checksCommandsParallel
          : undefined;
    let why: string | undefined;
    let changed: string[] = [];
    if (commands.length && !run.ws.isolated) {
      try {
        changed = await this.changedCheckConfig(conv, replies, commands);
      } catch (err) {
        why = (err as Error).message;
      }
    }
    const files = [...new Set([...carried, ...changed])];
    const msg = this.postChecks(
      conv,
      checksResult(
        [
          ...outcomes,
          // The command waits until the team is done, but the confirmation requirement is recorded now.
          ...commands.map((c) => ({
            ...this.commandPending(c, skipped ? 'na' : 'running', skipped),
            ...(conv.pause && files.length ? { configChanged: files } : {}),
          })),
        ],
        {
          when: conv.pause ? 'pause' : 'run',
          replyIds: [...(run.pausedChecks?.checks?.replyIds ?? []), ...replies.map((m) => m.id)],
          checkedAt: started,
          durationMs: Date.now() - started,
          ...(appReplies ? { appReplies } : {}),
          ...(run.autoFix ? { autoFixes: run.autoFix } : {}),
        },
      ),
    );
    if (run.checks) this.store.saveChecksBaseline(conv.id, msg.id, run.checks.baseline);
    if (commands.length && !skipped) {
      const unattendedRun = this.isUnattendedRun(run);
      const editAllowed =
        conv.settings.permission !== 'full' ||
        !unattendedRun ||
        relayFolderRefusal({ ...conv.settings, permission: 'edit' }, agentFolderOptions(this.settings)) === undefined;
      const checkPerm = effectiveTurnPermission(conv.settings.permission, unattendedRun, editAllowed, Boolean(run.forcedReadOnly));
      try {
        if (!why) {
          await this.runResultCommands(conv, msg, commands, {
            signal: run.abort.signal,
            startedAt: started,
            as: checkPerm,
            ...(files.length ? { gate: { files, unattended: unattendedRun } } : {}),
          });
        }
      } catch (err) {
        why = (err as Error).message;
      } finally {
        this.settleCommands(conv, msg, started, why);
      }
    }
    // Not for commands stopped (the server shutting down, say), which say nothing of the team's work.
    if (run.unattended && msg.checks!.outcomes.some(blocking)) this.scheduleChecksFailed(run.unattended, conv, msg.checks!);
    // It goes back to the team by itself, as the card's button would send it (not to ask the user, not
    // in a run nobody watches, not once stopped), until it has been sent back too many times in a row.
    // Past the fixes in a row, or never once Relay handed the chat back (the relay's limit, say): the user decides.
    const result = msg.checks!;
    const before = run.autoFix ?? 0;
    const limit = this.settings.limits().checkAutoFixes;
    const step = autoFixStep({
      on: Boolean(conv.settings.checks?.autoFix),
      needsFix: result.outcomes.some((o) => o.status === 'failed' && needsFix(o)),
      userWaits: this.userWaits(conv),
      paused: Boolean(conv.pause),
      stopped: run.abort.signal.aborted,
      unattended: this.isUnattendedRun(run),
      handedBack: handedBack(conv.messages),
      attempts: before,
      limit,
    });
    if (step === 'fix') {
      const fixer = this.fixer(conv, result, replies);
      if (fixer) {
        run.autoFixNext = {
          messageId: msg.id,
          agentId: fixer.id,
          attempt: before + 1,
          ...(run.externalBot ? { externalBot: true } : {}),
        };
      }
    } else if (step === 'give-up') this.handBack(conv, 'checks', t().checksAutoFixLimit(before));
  }

  /** One of the user's own messages waits in the queue: they are here, and decide what comes next. */
  private userWaits(conv: Conversation): boolean {
    return (conv.queue ?? []).some(byUser);
  }

  /**
   * The replies whose apps the `preview` rule checks: these, after those of a result whose preview
   * failed and still holds the queue, so that a turn touching none of that app's files does not pass it.
   */
  private appReplies(conv: Conversation, replyIds: readonly string[]): string[] {
    const held = checksHold(conv.messages)?.checks;
    const carried = held?.outcomes.some((o) => o.rule === 'preview' && blocking(o)) ? (held.appReplies ?? held.replyIds ?? []) : [];
    return [...new Set([...carried, ...replyIds])];
  }

  /**
   * The `preview` rule's outcome (`CheckList.previewApp`) for these replies: every app their turns
   * made or changed runs as a preview does, as the files are now; nothing to check when none made one.
   */
  private previewOutcome(conv: Conversation, replyIds: readonly string[]): CheckOutcome {
    const lookup = (id: string) => this.store.get(id);
    const findings = new Map<string, CheckFinding>();
    let apps = 0;
    try {
      for (const id of replyIds) {
        const reply = conv.messages.find((m) => m.id === id);
        if (!reply?.changes?.some((c) => c.files.length)) continue;
        const found = appProblems(conv, id, lookup, this.settings);
        apps += found.apps.length;
        for (const folder of found.apps) findings.delete(folder);
        for (const problem of found.problems)
          findings.set(problem.folder, {
            path: problem.shown,
            problem: problem.reason,
            ...(reply.agentName ? { by: reply.agentName } : {}),
          });
      }
    } catch (err) {
      return { rule: 'preview', status: 'error', reason: (err as Error).message };
    }
    if (!apps) return { rule: 'preview', status: 'na', reason: t().checksPreviewNoApp };
    const all = [...findings.values()];
    const max = CHECK_RESULT_LIMITS.findings;
    return {
      rule: 'preview',
      status: all.length ? 'failed' : 'passed',
      ...(all.length ? { findings: all.slice(0, max) } : {}),
      ...(all.length > max ? { more: all.length - max } : {}),
    };
  }

  /**
   * Who fixes a result Relay sends back by itself: the member a failing finding names, else the last one
   * whose turn changed files, else the last to reply.
   */
  private fixer(conv: Conversation, result: ChecksResult, replies: readonly ChatMessage[]): AgentConfig | undefined {
    const named = result.outcomes
      .filter(needsFix)
      .flatMap((o) => o.findings ?? [])
      .map((f) => f.by)
      .find((by) => by && conv.agents.some((a) => a.name === by));
    const byName = named ? conv.agents.find((a) => a.name === named) : undefined;
    if (byName) return byName;
    const reply =
      [...replies].reverse().find((m) => m.author.kind === 'agent' && m.changes?.some((c) => c.files.length)) ??
      [...replies].reverse().find((m) => m.author.kind === 'agent');
    const id = reply?.author.kind === 'agent' ? reply.author.agentId : undefined;
    return conv.agents.find((a) => a.id === id) ?? conv.agents[0];
  }

  private projectNeedsUser(conv: Conversation): boolean {
    const lastReply = conv.messages.findLast((message) => message.author.kind === 'agent');
    return Boolean(conv.pause || pendingPlan(conv.messages) || this.isWaiting(conv.id) || replyBlocksGoal(lastReply));
  }

  /** An explicit start from the board. Recheck what the row showed before posting on the user's behalf. */
  async readTaskMessages(groupId: string, convId: string, request?: TaskRequest): Promise<void> {
    // The user's act, as their request reached the server (`userAct()`: refused here if a Stop of theirs came after it).
    const act = this.userAct(convId);
    const conv = this.getIdle(convId);
    if (this.store.taskGroupOf(convId)?.id !== groupId) throw new HttpError(409, t().taskReadMoved);
    // A lead-planned chat that waits to start starts with its first message, whose turn reads the waiting messages
    // too: never without it (`openTaskNow()`). One the user started by writing in it is theirs: its first message is
    // forgotten (as `releaseOpenings()` would), and its waiting messages read as any task's.
    if (this.store.taskOpenings(groupId).some((o) => o.convId === convId)) {
      if (!this.userWroteIn(convId)) return this.openTaskNow(convId, act);
      this.store.dropTaskOpening(convId);
    }
    if (this.projectNeedsUser(conv)) {
      throw new HttpError(409, t().taskReadDecision);
    }
    if (this.isRunning(convId) || conv.queue?.length) throw new HttpError(409, t().busy);
    if (!this.store.taskWaiting(groupId)[convId]) throw new HttpError(409, t().taskReadEmpty);
    await this.start(conv, t().taskReadMessage, { act, keepTeam: true, request, question: 'new' });
  }

  /**
   * A project's task is settled (docs/architecture.md, "Projects"): its team is not at work, nothing waits in its
   * queue, its latest message is a reply that ended well (not one that failed or the user stopped), and it waits for
   * no decision of the user's (an approval, a question, a team, a pause) nor for a background job's end.
   */
  private taskSettled(conv: Conversation): boolean {
    if (this.isRunning(conv.id) || this.deleting.has(conv.id) || conv.queue?.length) return false;
    const last = conv.messages.findLast((m) => m.author.kind !== 'system');
    if (last?.author.kind !== 'agent' || last.status !== 'done') return false;
    if (stoppedLast(conv.messages) || conv.heldByStop !== undefined || this.projectNeedsUser(conv)) return false;
    return !this.jobs?.running(conv.id).length;
  }

  /**
   * A project's task is finished: settled, and not handed back to the user (in a project whose tasks the user
   * reviews, `task-review` until they approve it). The tasks that depend on it may start (`releaseOpenings()`).
   */
  private taskFinished(conv: Conversation): boolean {
    return taskDone(this.taskSettled(conv), handedBack(conv.messages));
  }

  private projectNeedsUserSummary(s: ThreadRuntimeSummary): boolean {
    return Boolean(s.paused || s.pendingPlan || this.isWaiting(s.id) || s.lastReplyBlocked);
  }

  private taskSettledSummary(s: ThreadRuntimeSummary): boolean {
    if (this.isRunning(s.id) || this.deleting.has(s.id) || s.queued) return false;
    if (s.lastNonSystem?.authorKind !== 'agent' || s.lastNonSystem.status !== 'done') return false;
    if (s.heldByStop || this.projectNeedsUserSummary(s)) return false;
    return !this.jobs?.running(s.id).length;
  }

  private taskFinishedSummary(s: ThreadRuntimeSummary): boolean {
    return taskDone(this.taskSettledSummary(s), s.handedBack);
  }

  /**
   * Populates live runtime fields on a project's `TaskThread[]` (held openings, `waitsFor`, `replyExpectedBy`,
   * `stalled`, `blockingCount`, and `finished` for execution tasks) so `taskBoard()` and `projectTaskProgress()`
   * share one authoritative calculation without hydrating every uncached project chat into `Store.cache`.
   */
  private enrichTaskThreads(groupId: string, threads: TaskThread[]): void {
    const neededIds = new Set<string>();
    for (const thread of threads) {
      neededIds.add(thread.id);
      if (thread.held && thread.dependsOn) for (const on of thread.dependsOn) neededIds.add(on);
    }
    const summaries = this.store.threadRuntimeSummaries([...neededIds]);
    const dependentCounts = new Map<string, number>();
    for (const thread of threads) {
      if (!thread.held) continue;
      // Started by the user writing in it: it waits for nothing (`releaseOpenings()` forgets its first message).
      if (summaries.get(thread.id)?.userWrote) {
        delete thread.held;
        delete thread.openingError;
        continue;
      }
      thread.waitsFor = (thread.dependsOn ?? []).filter((on) => {
        const dep = summaries.get(on);
        return dep !== undefined && !this.taskFinishedSummary(dep);
      });
      for (const on of thread.waitsFor) dependentCounts.set(on, (dependentCounts.get(on) ?? 0) + 1);
    }
    const awaitingReplies = this.store.openReplyExpectationsFor(groupId);
    for (const thread of threads) {
      const summary = summaries.get(thread.id);
      if (summary && thread.role !== 'discovery') {
        thread.finished = this.taskFinishedSummary(summary);
      }
      const blockingCount = dependentCounts.get(thread.id) ?? 0;
      const waitingSenders = awaitingReplies.get(thread.id) ?? [];
      if (waitingSenders.length) thread.replyExpectedBy = waitingSenders;
      if (!blockingCount && !waitingSenders.length) continue;
      if (!summary) continue;
      const last = summary.lastNonSystem;
      const hasAnyAgentReply = summary.hasAnyAgentReply;
      const lastReplyStatus =
        last?.authorKind === 'agent'
          ? last.status
          : last?.authorKind === 'user' && (summary.designFailedSinceReply || hasAnyAgentReply)
            ? 'error'
            : undefined;
      const stopped = Boolean(last?.authorKind === 'agent' && last.status === 'aborted' && !last.interrupted);
      const stalled = taskStallReason({
        hasDependents: blockingCount > 0,
        hasAwaitingReplies: waitingSenders.length > 0,
        held: Boolean(thread.held),
        running: this.isRunning(summary.id),
        queued: summary.queued,
        needsUser: this.projectNeedsUserSummary(summary),
        handedBack: summary.handedBack,
        runningJobs: this.jobs?.running(summary.id).length ?? 0,
        lastReplyStatus,
        stoppedLast: stopped,
        heldByStop: summary.heldByStop,
        hasAnyAgentReply,
      });
      if (stalled) {
        thread.stalled = stalled;
        thread.blockingCount =
          stalled === 'awaiting-reply' ? waitingSenders.length : blockingCount > 0 ? blockingCount : waitingSenders.length;
      }
    }
  }

  /**
   * Execution-task progress (`done / total`, excluding discovery chats) for a project group, used by
   * `GET /api/groups` for the sidebar badge. Undefined when the project has no execution tasks yet.
   */
  projectTaskProgress(groupId: string): { done: number; total: number } | undefined {
    const threads = this.store.taskThreads(groupId);
    const exec = threads.filter((th) => th.role !== 'discovery');
    if (!exec.length) return undefined;
    this.enrichTaskThreads(groupId, threads);
    const unfinishedThreads = this.store.unfinishedCardThreadIds(groupId, new Set(threads.map((th) => th.id)));
    let done = 0;
    for (const th of exec) {
      if (
        taskProgressDone({
          isDiscovery: false,
          held: Boolean(th.held),
          stalled: Boolean(th.stalled),
          finished: Boolean(th.finished),
          hasUnfinishedCards: unfinishedThreads.has(th.id),
        })
      ) {
        done++;
      }
    }
    return { done, total: exec.length };
  }

  /** Attaches live execution-task progress and pending plan state to a project group (`ConversationGroup.task`). */
  groupWithProgress(group: ConversationGroup): ConversationGroup {
    if (!group.task) return group;
    const progress = this.projectTaskProgress(group.id);
    const planState = this.store.taskPlan(group.id)?.state;
    const { progress: _p, planState: _ps, ...restTask } = group.task;
    return {
      ...group,
      task: {
        ...restTask,
        ...(progress ? { progress } : {}),
        ...(planState ? { planState } : {}),
      },
    };
  }

  /** All sidebar groups, with live execution-task progress attached to every project group. */
  listGroups(): ConversationGroup[] {
    return this.store.listGroups().map((g) => this.groupWithProgress(g));
  }

  /** One sidebar group by id, with live execution-task progress attached when it is a project. */
  getGroup(id: string): ConversationGroup | undefined {
    const group = this.store.getGroup(id);
    return group && this.groupWithProgress(group);
  }

  /**
   * The project's board as the browser reads it (`Store.taskBoard()`): a task that waits to start says which of the
   * tasks it depends on are not finished yet (`TaskThread.waitsFor`), so that its row names only those; idle upstream
   * tasks blocking waiting dependents in a stalled state (`error`, `stopped`, `not-started`) are marked with `stalled`
   * and `blockingCount` so the board and For me to handle surface them; each execution task reports `finished`.
   */
  taskBoard(groupId: string): TaskBoard | undefined {
    const board = this.store.taskBoard(groupId);
    if (board) {
      this.enrichTaskThreads(groupId, board.threads);
      if (this.projectClarificationPending(groupId)) board.clarificationPending = true;
    }
    return board;
  }

  /** Lightweight read-only board slice for `attentionDigest()` (zero DB writes, no budget-usage flush). */
  private attentionBoard(groupId: string): Pick<TaskBoard, 'threads' | 'pendingForUser' | 'adjustmentPlan'> | undefined {
    const board = this.store.taskBoardForAttention(groupId);
    if (board) this.enrichTaskThreads(groupId, board.threads);
    return board;
  }

  /**
   * Zero-model, read-only cross-conversation attention digest (RFC-003 B10):
   * `GET /api/groups/:id/task/attention` and `GET /api/attention`.
   * Performs zero LLM calls and zero database writes.
   */
  attentionDigest(scope: AttentionDigest['scope']): AttentionDigest {
    const allConvs = this.store.list(
      (id) => this.isRunning(id),
      (id) => this.isWaiting(id),
      (id) => this.grouper.isSorting(id),
    );
    const boards: { groupId: string; groupName: string; board: Pick<TaskBoard, 'threads' | 'pendingForUser' | 'adjustmentPlan'> }[] = [];
    let conversations: ConversationSummary[];
    let convIds: string[] | undefined;

    if (scope.kind === 'project') {
      const group = this.store.getGroup(scope.groupId);
      const board = this.attentionBoard(scope.groupId);
      if (group && board) boards.push({ groupId: group.id, groupName: group.name, board });
      const threadIds = new Set(board?.threads.map((th) => th.id) ?? []);
      conversations = allConvs.filter((c) => c.groupId === scope.groupId || threadIds.has(c.id));
      convIds = conversations.map((c) => c.id);
    } else {
      conversations = allConvs;
      for (const g of this.store.listGroups()) {
        if (!g.task) continue;
        const board = this.attentionBoard(g.id);
        if (board) boards.push({ groupId: g.id, groupName: g.name, board });
      }
    }

    const replyTimeouts = this.store.timedOutReplyEvents(scope.kind === 'project' ? scope.groupId : undefined);
    const outbox = this.store.pendingOutboxForAttention(convIds);
    const briefs = this.store.unreadBriefsForAttention(
      scope.kind === 'project' ? { groupId: scope.groupId, convIds: convIds ?? [] } : undefined,
    );
    const memoryReview = scope.kind === 'all' ? this.store.pendingMemoryReviewSummary() : undefined;
    const ledgerPending = boards.flatMap(({ groupId, groupName }) =>
      this.store
        .projectLedger(groupId)
        .filter((e) => e.state === 'pending')
        .map((e) => ({
          id: e.id,
          groupId,
          groupName,
          category: e.category,
          text: e.text,
          createdAt: e.createdAt,
          ...(e.conversationId ? { conversationId: e.conversationId } : {}),
        })),
    );
    const titleById = new Map(allConvs.map((c) => [c.id, c.title]));
    const expiredApprovals = this.store.expiredApprovals(convIds).map((e) => ({
      id: e.id,
      conversationId: e.conversationId,
      title: titleById.get(e.conversationId) ?? e.conversationId,
      toolName: e.toolName,
      summary: e.summary,
      expiredAt: e.expiredAt,
    }));

    return buildAttention(
      {
        conversations,
        boards,
        replyTimeouts,
        outbox,
        briefs,
        ledgerPending,
        expiredApprovals,
        ...(memoryReview ? { memoryReview } : {}),
      },
      scope,
      this.clock(),
    );
  }

  /**
   * User-clicked one-click rerun for a restart-expired approval (P1 B11).
   * Dismisses the expired approval record and re-runs the interrupted agent turn cleanly via `retry()`.
   * NEVER auto-executes tools directly and NEVER mutates `allowRules`.
   */
  async rerunExpiredApproval(convId: string, approvalId: string): Promise<void> {
    const rec = this.store.expiredApproval(approvalId);
    if (!rec || rec.conversationId !== convId || rec.dismissedAt !== undefined) {
      throw new HttpError(404, t().messageNotFound);
    }
    this.store.dismissExpiredApproval(approvalId, this.clock());
    await this.retry(convId, rec.messageId);
  }

  /**
   * Starts a persisted, read-only background Ask-the-Project Q&A run via the lead member
   * (`POST /api/groups/:id/task/ask`):
   * - For a fresh question (`threadId` omitted), atomically records a `You → Lead member` row in
   *   `task_messages` (`to_lead = 1`, never delivered to or waking execution tasks) and a linked
   *   `project_ask_threads` record, then returns immediately while the lead answers in the background.
   * - For a follow-up inside an existing `ProjectAskThread` (`threadId` set), appends the follow-up turn
   *   with bounded prior Q&A history and returns immediately while the lead answers in the background.
   * Leaving the project page never cancels the run; the user can open or revisit the answer anytime
   * from Project Messages in the right-hand side panel.
   */
  startProjectAsk(groupId: string, question: string, threadId?: string, attachments?: AttachmentUpload[]): ProjectAskStartResponse {
    const decoded = decodeAttachments(attachments);
    if (!projectAskHasContent(Boolean(question.trim()), decoded.length > 0)) {
      throw new HttpError(400, t().projectAskEmpty);
    }
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    if (this.deletingProjects.has(groupId)) throw new HttpError(409, t().projectPlanStarting);
    const board = this.taskBoard(groupId);
    if (!board) throw new HttpError(409, t().notTaskGroup);
    const lead = this.settings.lead;
    const leadPaused = this.settings.isProviderPaused(lead.provider);
    if (leadPaused) {
      throw new HttpError(409, t().leadPaused(providerLabel(lead.provider, this.settings.customAcp.list())));
    }
    const leadProvider = lead.provider;
    const leadName = providerLabel(lead.provider, this.settings.customAcp.list());

    if (threadId) {
      const existing = this.store.projectAskThread(groupId, threadId);
      const isStreaming = Boolean(existing?.messages.some((m) => m.status === 'streaming'));
      if (!projectAskCanSend(Boolean(existing), existing?.groupId === groupId, isStreaming, leadPaused, false)) {
        if (!existing) throw new HttpError(404, t().projectAskNotFound);
        throw new HttpError(409, t().projectAskBusy);
      }
    }

    // Write isolated attachments before persisting the turn so any disk error leaves no orphan DB row.
    const targetAskId = threadId ?? randomUUID();
    const savedFiles = decoded.length ? writeAttachmentsIn(projectAskAttachmentsDir(groupId, targetAskId), decoded) : [];
    const rollbackFiles = () => {
      if (!savedFiles.length) return;
      if (threadId) removeProjectAskAttachments(groupId, targetAskId, savedFiles);
      else removeProjectAskAttachments(groupId, targetAskId);
    };

    let thread: ProjectAskThread;
    let message: ReturnType<Store['createProjectAsk']>['message'] | undefined;
    let agentMessageId: string;

    try {
      if (threadId) {
        const appended = this.store.appendProjectAskTurn(groupId, threadId, {
          question,
          ...(savedFiles.length ? { attachments: savedFiles } : {}),
          leadProvider,
          leadName,
        });
        if (!appended.ok) {
          rollbackFiles();
          throw new HttpError(
            appended.reason === 'not-found' ? 404 : 409,
            appended.reason === 'not-found' ? t().projectAskNotFound : t().projectAskBusy,
          );
        }
        thread = appended.thread;
        agentMessageId = appended.agentMessageId;
      } else {
        const created = this.store.createProjectAsk(groupId, {
          threadId: targetAskId,
          question,
          ...(savedFiles.length ? { attachments: savedFiles } : {}),
          leadProvider,
          leadName,
        });
        thread = created.thread;
        message = created.message;
        agentMessageId = created.agentMessageId;
      }
    } catch (err) {
      rollbackFiles();
      throw err;
    }

    this.runProjectAskTurn(groupId, thread, agentMessageId, question, message?.id, savedFiles);
    return { thread, ...(message ? { message } : {}) };
  }

  /**
   * Edits an earlier user question in a persisted Ask-the-Project thread, drops its answer and any later turns,
   * keeps any attachments on the edited message, removes dropped turns' attachments from disk, syncs the
   * originating Project Messages row when editing the first question, and starts a fresh background read-only run
   * (`PUT /api/groups/:id/task/asks/:askId/messages/:messageId`).
   */
  editProjectAsk(groupId: string, askId: string, messageId: string, question: string): ProjectAskThread {
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    if (this.deletingProjects.has(groupId)) throw new HttpError(409, t().projectPlanStarting);
    const board = this.taskBoard(groupId);
    if (!board) throw new HttpError(409, t().notTaskGroup);
    const lead = this.settings.lead;
    const leadPaused = this.settings.isProviderPaused(lead.provider);
    if (leadPaused) {
      throw new HttpError(409, t().leadPaused(providerLabel(lead.provider, this.settings.customAcp.list())));
    }
    const existing = this.store.projectAskThread(groupId, askId);
    const isStreaming = Boolean(existing?.messages.some((m) => m.status === 'streaming'));
    const target = existing?.messages.find((m) => m.id === messageId);
    const hasContent = projectAskHasContent(Boolean(question.trim()), Boolean(target?.attachments?.length));
    if (
      !projectAskCanEdit(
        Boolean(existing),
        existing?.groupId === groupId,
        target?.role === 'user',
        isStreaming,
        leadPaused,
        false,
        hasContent,
      )
    ) {
      if (!existing) throw new HttpError(404, t().projectAskNotFound);
      if (isStreaming) throw new HttpError(409, t().projectAskBusy);
      if (target?.role !== 'user') throw new HttpError(404, t().messageNotFound);
      throw new HttpError(400, t().projectAskEmpty);
    }
    const leadProvider = lead.provider;
    const leadName = providerLabel(lead.provider, this.settings.customAcp.list());
    const edited = this.store.editProjectAskTurn(groupId, askId, { messageId, question, leadProvider, leadName });
    if (!edited.ok) {
      if (edited.reason === 'not-found') throw new HttpError(404, t().messageNotFound);
      if (edited.reason === 'empty') throw new HttpError(400, t().projectAskEmpty);
      throw new HttpError(409, t().projectAskBusy);
    }
    if (edited.droppedAttachments.length) removeProjectAskAttachments(groupId, askId, edited.droppedAttachments);
    this.runProjectAskTurn(
      groupId,
      edited.thread,
      edited.agentMessageId,
      question,
      edited.isFirstQuestion ? edited.taskMessageId : undefined,
      edited.keptAttachments,
    );
    return edited.thread;
  }

  /** Removes persisted Ask-the-Project uploaded attachments for a deleted or demoted project. */
  removeProjectAskFiles(groupId: string): void {
    removeProjectAskAttachments(groupId);
  }

  private runProjectAskTurn(
    groupId: string,
    thread: ProjectAskThread,
    agentMessageId: string,
    question: string,
    excludeMessageId: string | undefined,
    attachments: readonly AttachmentPart[] = [],
  ): void {
    const askId = thread.id;
    const controller = new AbortController();
    const runState = { groupId, messageId: agentMessageId, abort: controller, streamingText: '' };
    this.projectAsks.set(askId, runState);
    const lang = currentLang();
    this.emitProjectAsk(groupId, askId, { type: 'thread', thread });

    const mine = () =>
      projectAskCommitAllowed(
        !controller.signal.aborted && this.projectAsks.get(askId)?.abort === controller,
        !this.closing && !this.deletingProjects.has(groupId),
        Boolean(this.store.getGroup(groupId)?.task),
        this.store.projectAskMessageStatus(askId, agentMessageId) === 'streaming',
      );

    let lastEmitAt = 0;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const emitDelta = (text: string) => {
      if (!mine()) return;
      runState.streamingText = text;
      const now = Date.now();
      if (now - lastEmitAt >= 40) {
        lastEmitAt = now;
        clearTimeout(flushTimer);
        flushTimer = undefined;
        this.emitProjectAsk(groupId, askId, { type: 'delta', messageId: agentMessageId, text });
      } else if (!flushTimer) {
        flushTimer = setTimeout(() => {
          flushTimer = undefined;
          if (!mine()) return;
          lastEmitAt = Date.now();
          this.emitProjectAsk(groupId, askId, { type: 'delta', messageId: agentMessageId, text: runState.streamingText });
        }, 40);
      }
    };

    const job = withLang(lang, async () => {
      try {
        const freshBoard = this.taskBoard(groupId);
        if (!freshBoard || !mine()) return;
        const brief = this.store.projectBriefText(groupId);
        const savedSecrets: string[] = [];
        for (const entry of this.settings.handoffs.folders()) {
          if (!entry.secrets.length) continue;
          try {
            for (const val of Object.values(this.settings.handoffs.values(entry.folder))) {
              if (val) savedSecrets.push(val);
            }
          } catch {
            // Keyring locked or unavailable: continue with pattern-based and project-folder redaction.
          }
        }
        const known =
          freshBoard.root || savedSecrets.length
            ? await knownSecrets({ folders: freshBoard.root ? [freshBoard.root] : [], env: {}, saved: savedSecrets })
            : [];
        if (!mine()) return;
        const rawHistory = this.store.projectAskHistory(groupId, askId, agentMessageId);
        const cleanedHistory = sanitizeAskHistory(rawHistory, known);
        const reply = await this.drafts.projectAsk(
          brief ? { ...freshBoard, brief } : freshBoard,
          question,
          cleanedHistory,
          controller.signal,
          known,
          { askId, excludeMessageId, onPartialAnswer: emitDelta, attachments },
        );
        clearTimeout(flushTimer);
        flushTimer = undefined;
        if (!mine()) return;
        const committed = this.store.finishProjectAskMessage(groupId, askId, agentMessageId, {
          status: 'done',
          text: reply.answer,
          suggestedTasks: reply.suggestedTasks,
          suggestedAdjustment: reply.suggestedAdjustment,
          meta: reply.meta,
        });
        if (!committed) return;
        if (this.projectAsks.get(askId)?.abort === controller) this.projectAsks.delete(askId);
        const updated = this.store.projectAskThread(groupId, askId);
        if (updated) this.emitProjectAsk(groupId, askId, { type: 'thread', thread: updated });
      } catch (err) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
        if (!mine()) return;
        const detail = err instanceof Error ? err.message : String(err);
        const committed = this.store.finishProjectAskMessage(groupId, askId, agentMessageId, {
          status: 'error',
          error: detail,
        });
        if (!committed) return;
        if (this.projectAsks.get(askId)?.abort === controller) this.projectAsks.delete(askId);
        const updated = this.store.projectAskThread(groupId, askId);
        if (updated) this.emitProjectAsk(groupId, askId, { type: 'thread', thread: updated });
      }
    }).finally(() => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      this.projectAskJobs.delete(job);
      if (this.projectAsks.get(askId)?.abort === controller) this.projectAsks.delete(askId);
    });
    this.projectAskJobs.add(job);
  }

  /** Subscribes to live Ask-the-Project stream events (text deltas and thread transitions) for one thread. */
  subscribeProjectAsk(groupId: string, askId: string, listener: (ev: ProjectAskStreamEvent) => void, onClose?: () => void): () => void {
    const key = `${groupId}\0${askId}`;
    let set = this.projectAskListeners.get(key);
    if (!set) {
      set = new Set();
      this.projectAskListeners.set(key, set);
    }
    const entry = { onEvent: listener, onClose };
    set.add(entry);
    return () => {
      const current = this.projectAskListeners.get(key);
      if (!current) return;
      current.delete(entry);
      if (current.size === 0) this.projectAskListeners.delete(key);
    };
  }

  private emitProjectAsk(groupId: string, askId: string, ev: ProjectAskStreamEvent): void {
    const set = this.projectAskListeners.get(`${groupId}\0${askId}`);
    if (!set) return;
    for (const entry of [...set]) {
      try {
        entry.onEvent(ev);
      } catch {
        /* isolate subscriber errors */
      }
    }
  }

  /** Reads a persisted Ask-the-Project thread belonging to `groupId`, merging any in-flight live streamed text (`GET /api/groups/:id/task/asks/:askId`). */
  projectAskThread(groupId: string, askId: string): ProjectAskThread {
    if (!this.store.getGroup(groupId)?.task) throw new HttpError(409, t().notTaskGroup);
    const thread = this.store.projectAskThread(groupId, askId);
    if (!thread) throw new HttpError(404, t().projectAskNotFound);
    const active = this.projectAsks.get(askId);
    if (!active || active.groupId !== groupId || !active.streamingText) return thread;
    return {
      ...thread,
      messages: thread.messages.map((m) =>
        m.id === active.messageId && m.status === 'streaming' ? { ...m, text: active.streamingText } : m,
      ),
    };
  }

  /** Stops an in-flight background Ask-the-Project run and returns the updated thread (`POST .../asks/:askId/stop`). */
  stopProjectAsk(groupId: string, askId: string): ProjectAskThread {
    if (!this.store.getGroup(groupId)?.task) throw new HttpError(409, t().notTaskGroup);
    const existing = this.store.projectAskThread(groupId, askId);
    if (!existing) throw new HttpError(404, t().projectAskNotFound);
    const active = this.projectAsks.get(askId);
    const hadActive = Boolean(active && active.groupId === groupId) || existing.messages.some((m) => m.status === 'streaming');
    let partialText: string | undefined;
    if (active && active.groupId === groupId) {
      partialText = active.streamingText || undefined;
      this.projectAsks.delete(askId);
      active.abort.abort();
    }
    const updated = this.store.stopProjectAskThread(groupId, askId, Date.now(), partialText) ?? existing;
    if (hadActive) this.emitProjectAsk(groupId, askId, { type: 'thread', thread: updated });
    return updated;
  }

  /**
   * Deletes one persisted Ask-the-Project thread (`DELETE /api/groups/:id/task/asks/:askId`),
   * aborting any in-flight run, closing SSE subscribers, removing the linked `You → Lead member`
   * project message and disk attachments, and notifying live board subscribers.
   */
  deleteProjectAsk(groupId: string, askId: string): void {
    if (!this.store.getGroup(groupId)?.task) throw new HttpError(409, t().notTaskGroup);
    const existing = this.store.projectAskThread(groupId, askId);
    if (!projectAskDeleteAllowed(Boolean(existing), existing?.groupId === groupId)) {
      throw new HttpError(404, t().projectAskNotFound);
    }
    const active = this.projectAsks.get(askId);
    if (active && active.groupId === groupId) {
      this.projectAsks.delete(askId);
      active.abort.abort();
    }
    const key = `${groupId}\0${askId}`;
    const subs = this.projectAskListeners.get(key);
    if (subs) {
      this.projectAskListeners.delete(key);
      for (const sub of [...subs]) {
        try {
          sub.onClose?.();
        } catch {
          /* isolate subscriber errors */
        }
      }
    }
    this.store.deleteProjectAskThread(groupId, askId);
    this.hub.emitGlobal({ type: 'board_changed', groupId, at: Date.now() });
  }

  /** Cancels all in-flight Ask-the-Project background runs belonging to `groupId` and closes active SSE subscribers. */
  cancelProjectAsks(groupId: string): void {
    for (const [askId, entry] of [...this.projectAsks.entries()]) {
      if (entry.groupId !== groupId) continue;
      this.projectAsks.delete(askId);
      entry.abort.abort();
    }
    const prefix = `${groupId}\0`;
    for (const [key, set] of [...this.projectAskListeners.entries()]) {
      if (!key.startsWith(prefix)) continue;
      this.projectAskListeners.delete(key);
      for (const sub of [...set]) {
        try {
          sub.onClose?.();
        } catch {
          /* isolate subscriber errors */
        }
      }
    }
  }

  /** Waits for all in-flight background Ask-the-Project jobs to settle (tests & graceful teardown). */
  async projectAsksSettled(): Promise<void> {
    await Promise.allSettled([...this.projectAskJobs]);
  }

  private workspaceAskFallbackLead(): { provider: Provider; name: string } {
    const lead = this.settings.lead;
    return { provider: lead.provider, name: providerLabel(lead.provider, this.settings.customAcp.list()) };
  }

  /** Subscribes to live global Ask-the-Lead stream events (text deltas and thread transitions). */
  subscribeWorkspaceAsk(listener: (ev: WorkspaceAskStreamEvent) => void): () => void {
    this.workspaceAskListeners.add(listener);
    return () => {
      this.workspaceAskListeners.delete(listener);
    };
  }

  private emitWorkspaceAsk(ev: WorkspaceAskStreamEvent): void {
    for (const listener of this.workspaceAskListeners) {
      try {
        listener(ev);
      } catch {
        /* isolate subscriber errors */
      }
    }
  }

  /** Reads the persisted global Ask-the-Lead thread, merging any in-flight live streamed text (`GET /api/workspace/ask`). */
  workspaceAskThread(): WorkspaceAskThread {
    const thread = this.store.workspaceAskThread(this.workspaceAskFallbackLead());
    const active = this.workspaceAskRun;
    if (!active?.streamingText) return thread;
    return {
      ...thread,
      messages: thread.messages.map((m) =>
        m.id === active.messageId && m.status === 'streaming' ? { ...m, text: active.streamingText } : m,
      ),
    };
  }

  /**
   * Starts a persisted background global Ask-the-Lead run (`POST /api/workspace/ask`):
   * immediately saves the user's question + streaming lead placeholder and returns the updated thread
   * so closing the side panel, navigating, or reloading never interrupts the run. Streams partial
   * answer deltas live over SSE, and records/announces inbox & push notifications when finished.
   */
  startWorkspaceAsk(
    question: string,
    voice: { mode: 'local' | 'cloud'; ready: boolean } = { mode: 'local', ready: false },
    attachments?: AttachmentUpload[],
  ): WorkspaceAskThread {
    const decoded = decodeAttachments(attachments);
    if (!workspaceAskHasContent(Boolean(question.trim()), decoded.length > 0)) {
      throw new HttpError(400, t().workspaceAskEmpty);
    }
    const lead = this.settings.lead;
    const leadName = providerLabel(lead.provider, this.settings.customAcp.list());
    const leadPaused = this.settings.isProviderPaused(lead.provider);
    const isStreaming = this.store.workspaceAskRunning();
    if (!workspaceAskCanSend(isStreaming, leadPaused, this.closing)) {
      if (this.closing) throw new HttpError(503, t().shuttingDown);
      if (leadPaused) throw new HttpError(409, t().leadPaused(leadName));
      throw new HttpError(409, t().workspaceAskBusy);
    }
    // Write isolated attachments before persisting the turn so any disk error leaves no orphan DB row.
    const savedFiles = decoded.length ? writeAttachmentsIn(workspaceAskAttachmentsDir(), decoded) : [];
    let appended: ReturnType<Store['appendWorkspaceAskTurn']>;
    try {
      appended = this.store.appendWorkspaceAskTurn({
        question,
        ...(savedFiles.length ? { attachments: savedFiles } : {}),
        leadProvider: lead.provider,
        leadName,
      });
    } catch (err) {
      if (savedFiles.length) removeWorkspaceAskAttachments(savedFiles);
      throw err;
    }
    if (!appended.ok) {
      if (savedFiles.length) removeWorkspaceAskAttachments(savedFiles);
      throw new HttpError(409, t().workspaceAskBusy);
    }
    return this.runWorkspaceAskTurn(question, appended.thread, appended.agentMessageId, leadName, voice, savedFiles);
  }

  /**
   * Edits a previous user question in the global Ask-the-Lead thread, drops its answer and any later turns,
   * keeps any attachments on the edited message, removes dropped turns' attachments from disk, and starts a
   * fresh background read-only run (`PUT /api/workspace/ask/messages/:messageId`).
   */
  editWorkspaceAsk(
    messageId: string,
    question: string,
    voice: { mode: 'local' | 'cloud'; ready: boolean } = { mode: 'local', ready: false },
  ): WorkspaceAskThread {
    const lead = this.settings.lead;
    const leadName = providerLabel(lead.provider, this.settings.customAcp.list());
    const leadPaused = this.settings.isProviderPaused(lead.provider);
    const isStreaming = this.store.workspaceAskRunning();
    if (!workspaceAskCanSend(isStreaming, leadPaused, this.closing)) {
      if (this.closing) throw new HttpError(503, t().shuttingDown);
      if (leadPaused) throw new HttpError(409, t().leadPaused(leadName));
      throw new HttpError(409, t().workspaceAskBusy);
    }
    const edited = this.store.editWorkspaceAskTurn({ messageId, question, leadProvider: lead.provider, leadName });
    if (!edited.ok) {
      if (edited.reason === 'notFound') throw new HttpError(404, t().messageNotFound);
      if (edited.reason === 'empty') throw new HttpError(400, t().workspaceAskEmpty);
      throw new HttpError(409, t().workspaceAskBusy);
    }
    if (edited.droppedAttachments.length) removeWorkspaceAskAttachments(edited.droppedAttachments);
    return this.runWorkspaceAskTurn(question, edited.thread, edited.agentMessageId, leadName, voice, edited.keptAttachments);
  }

  private runWorkspaceAskTurn(
    question: string,
    thread: WorkspaceAskThread,
    agentMessageId: string,
    leadName: string,
    voice: { mode: 'local' | 'cloud'; ready: boolean },
    attachments: readonly AttachmentPart[] = [],
  ): WorkspaceAskThread {
    const controller = new AbortController();
    const runState = { messageId: agentMessageId, abort: controller, streamingText: '' };
    this.workspaceAskRun = runState;
    const lang = currentLang();
    this.emitWorkspaceAsk({ type: 'thread', thread });

    const mine = () =>
      workspaceAskCommitAllowed(
        !controller.signal.aborted && this.workspaceAskRun?.abort === controller,
        !this.closing,
        this.store.workspaceAskMessageStatus(agentMessageId) === 'streaming',
      );

    let lastEmitAt = 0;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const emitDelta = (text: string) => {
      if (!mine()) return;
      runState.streamingText = text;
      const now = Date.now();
      if (now - lastEmitAt >= 40) {
        lastEmitAt = now;
        clearTimeout(flushTimer);
        flushTimer = undefined;
        this.emitWorkspaceAsk({ type: 'delta', messageId: agentMessageId, text });
      } else if (!flushTimer) {
        flushTimer = setTimeout(() => {
          flushTimer = undefined;
          if (!mine()) return;
          lastEmitAt = Date.now();
          this.emitWorkspaceAsk({ type: 'delta', messageId: agentMessageId, text: runState.streamingText });
        }, 40);
      }
    };

    const job = withLang(lang, async () => {
      try {
        if (!mine()) return;
        const rawHistory = this.store.workspaceAskHistory(agentMessageId);
        const history = sanitizeWorkspaceAskHistory(rawHistory);
        const reply = await this.askWorkspace(question, history, voice, controller.signal, emitDelta, attachments);
        clearTimeout(flushTimer);
        flushTimer = undefined;
        if (!mine()) return;
        const committed = this.store.finishWorkspaceAskMessage(agentMessageId, {
          status: 'done',
          text: reply.answer,
          routes: reply.routes,
          meta: reply.meta,
        });
        if (!committed) return;
        if (this.workspaceAskRun?.abort === controller) this.workspaceAskRun = undefined;
        this.emitWorkspaceAsk({ type: 'thread', thread: this.workspaceAskThread() });
        const detail = snippet(reply.answer);
        const notificationId = randomUUID();
        this.store.addNotification({
          id: notificationId,
          workspaceAsk: true,
          kind: 'workspaceAsk',
          agent: leadName,
          ...(detail ? { text: detail } : {}),
          createdAt: Date.now(),
        });
        this.onWorkspaceAsk?.({
          notificationId,
          messageId: agentMessageId,
          kind: 'workspaceAsk',
          agent: leadName,
          ...(detail ? { detail } : {}),
        });
      } catch (err) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
        if (!mine()) return;
        const detail = err instanceof Error ? err.message : String(err);
        const committed = this.store.finishWorkspaceAskMessage(agentMessageId, {
          status: 'error',
          error: detail,
        });
        if (!committed) return;
        if (this.workspaceAskRun?.abort === controller) this.workspaceAskRun = undefined;
        this.emitWorkspaceAsk({ type: 'thread', thread: this.workspaceAskThread() });
        const shortErr = snippet(detail);
        const notificationId = randomUUID();
        this.store.addNotification({
          id: notificationId,
          workspaceAsk: true,
          kind: 'workspaceAskError',
          agent: leadName,
          ...(shortErr ? { text: shortErr } : {}),
          createdAt: Date.now(),
        });
        this.onWorkspaceAsk?.({
          notificationId,
          messageId: agentMessageId,
          kind: 'workspaceAskError',
          agent: leadName,
          ...(shortErr ? { detail: shortErr } : {}),
        });
      }
    }).finally(() => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      this.workspaceAskJobs.delete(job);
      if (this.workspaceAskRun?.abort === controller) this.workspaceAskRun = undefined;
    });
    this.workspaceAskJobs.add(job);
    return thread;
  }

  /** Stops an in-flight background global Ask-the-Lead run and returns the updated thread (`POST /api/workspace/ask/stop`). */
  stopWorkspaceAsk(): WorkspaceAskThread {
    let partialText: string | undefined;
    const hadActive = Boolean(this.workspaceAskRun) || this.store.workspaceAskRunning();
    if (this.workspaceAskRun) {
      const active = this.workspaceAskRun;
      partialText = active.streamingText || undefined;
      this.workspaceAskRun = undefined;
      active.abort.abort();
    }
    const thread = this.store.stopWorkspaceAsk(this.workspaceAskFallbackLead(), Date.now(), partialText);
    if (hadActive) this.emitWorkspaceAsk({ type: 'thread', thread });
    return thread;
  }

  /** Clears persisted global Ask-the-Lead history (and its uploaded attachments) unless a run is currently streaming (`DELETE /api/workspace/ask`). */
  clearWorkspaceAsk(): WorkspaceAskThread {
    const res = this.store.clearWorkspaceAsk(this.workspaceAskFallbackLead());
    if (!res.ok) throw new HttpError(409, t().workspaceAskBusy);
    removeWorkspaceAskAttachments();
    this.emitWorkspaceAsk({ type: 'thread', thread: res.thread });
    return res.thread;
  }

  /** Waits for all in-flight background global Ask-the-Lead jobs to settle (tests & graceful teardown). */
  async workspaceAsksSettled(): Promise<void> {
    await Promise.allSettled([...this.workspaceAskJobs]);
  }

  /**
   * Global read-only Q&A against the entire Harness Relay workspace via the lead member
   * (`POST /api/workspace/ask`): synthesizes across conversations, automations, projects,
   * inbox notifications, and setup capabilities without touching disk, mutating state, or
   * waking any conversation, automation, or project task.
   */
  async askWorkspace(
    question: string,
    history: readonly WorkspaceAskHistoryEntry[] = [],
    voice: { mode: 'local' | 'cloud'; ready: boolean } = { mode: 'local', ready: false },
    signal?: AbortSignal,
    onPartialAnswer?: (text: string) => void,
    attachments?: readonly AttachmentPart[],
  ): Promise<WorkspaceAskReply> {
    const conversations = this.store.list(
      (id) => this.isRunning(id),
      (id) => this.isWaiting(id),
      (id) => this.isSorting(id),
    );
    const groups = this.listGroups();
    const notifications = this.store.notifications();

    // Extract distinctive search tokens once (skip raw stop-word-heavy natural-language full-table LIKE scans).
    const tokens = extractQueryTokens(question);
    const lastTurn = history.at(-1);
    const historyTokens = lastTurn ? extractQueryTokens(`${lastTurn.question} ${lastTurn.answer.slice(0, 400)}`) : [];
    const seenHits = new Set<string>();
    const searchHits: ReturnType<Store['search']> = [];
    const addHits = (hits: ReturnType<Store['search']>) => {
      for (const h of hits) {
        if (searchHits.length >= 15 || seenHits.has(h.id)) continue;
        seenHits.add(h.id);
        searchHits.push(h);
      }
    };
    if (tokens.length >= 2) addHits(this.store.search(`${tokens[0]} ${tokens[1]}`, 10));
    if (searchHits.length < 10) {
      for (const tok of tokens.slice(0, 2)) {
        addHits(this.store.search(tok, 8));
        if (searchHits.length >= 15) break;
      }
    }

    // Lightweight batched card-status summaries for top question-matching / active / recent projects (capped at 10),
    // plus focused drill-down details (brief, cards, pending/recent messages) for up to 2 matched projects so
    // follow-up questions like "Tell me details about Project X" get rich context without full board hydration.
    const convsByGroup = new Map<string, typeof conversations>();
    for (const c of conversations) {
      if (!c.groupId) continue;
      const list = convsByGroup.get(c.groupId);
      if (list) list.push(c);
      else convsByGroup.set(c.groupId, [c]);
    }
    const scoredProjects = groups
      .filter((g) => Boolean(g.task))
      .map((g) => {
        const threads = convsByGroup.get(g.id) ?? [];
        const hay = `${g.name} ${g.task?.goal ?? ''}`.toLowerCase();
        const directMatch = tokens.some((tok) => hay.includes(tok)) || threads.some((th) => seenHits.has(th.id));
        const followUpMatch = !directMatch && historyTokens.some((tok) => hay.includes(tok));
        const active = threads.some((th) => th.running || th.waiting || th.confirmTeam || th.asking || th.blocked || th.handedBack);
        const updated = threads.reduce((m, th) => Math.max(m, th.updatedAt), g.task?.since ?? 0);
        return { g, directMatch, followUpMatch, matched: directMatch || followUpMatch, active, updated };
      })
      .sort((a, b) => {
        if (a.directMatch !== b.directMatch) return a.directMatch ? -1 : 1;
        if (a.followUpMatch !== b.followUpMatch) return a.followUpMatch ? -1 : 1;
        if (a.active !== b.active) return a.active ? -1 : 1;
        return b.updated - a.updated;
      });
    const projectGroups = scoredProjects.slice(0, 10).map((x) => x.g);
    const focusedProjectIds = scoredProjects
      .filter((x) => x.directMatch)
      .slice(0, 2)
      .map((x) => x.g.id);
    if (!focusedProjectIds.length) {
      focusedProjectIds.push(
        ...scoredProjects
          .filter((x) => x.followUpMatch)
          .slice(0, 2)
          .map((x) => x.g.id),
      );
    }
    const projectBoards: Record<string, WorkspaceProjectBoardStats> = this.store.workspaceProjectStats(projectGroups.map((g) => g.id));
    const projectDetails = focusedProjectIds.length ? this.store.workspaceProjectDetails(focusedProjectIds) : undefined;

    // Read recent excerpts for at most 12 high-signal conversations (boosting focused project threads)
    // without hydrating cold chats into Store.cache.
    const highlightIds = selectHighlightConversationIds(
      conversations,
      searchHits,
      question,
      12,
      tokens,
      focusedProjectIds.length ? new Set(focusedProjectIds) : undefined,
    );
    const excerpts = highlightIds.length ? this.store.workspaceExcerpts(highlightIds) : {};

    // Collect saved handoff secrets and project folder `.env` secrets so exact secret values are
    // scrubbed from the workspace snapshot, question, follow-up history, and lead model reply.
    const savedSecrets: string[] = [];
    for (const entry of this.settings.handoffs.folders()) {
      if (!entry.secrets.length) continue;
      try {
        for (const val of Object.values(this.settings.handoffs.values(entry.folder))) {
          if (val) savedSecrets.push(val);
        }
      } catch {
        // Keyring locked or unavailable: continue with pattern-based and remaining folder redaction.
      }
    }
    const highlightIdSet = new Set(highlightIds);
    const groupById = new Map(groups.map((g) => [g.id, g]));
    const secretFolders = new Set<string>();
    for (const g of projectGroups) {
      if (g.task?.root) secretFolders.add(g.task.root);
    }
    for (const c of conversations) {
      if (!highlightIdSet.has(c.id) || !c.groupId) continue;
      const root = groupById.get(c.groupId)?.task?.root;
      if (root) secretFolders.add(root);
    }
    const known =
      secretFolders.size || savedSecrets.length ? await knownSecrets({ folders: [...secretFolders], env: {}, saved: savedSecrets }) : [];
    const cleanedHistory = known.length
      ? history.map((h) => ({
          question: redactValues(h.question, known).text,
          answer: redactValues(h.answer, known).text,
          ...(h.attachments?.length ? { attachments: h.attachments } : {}),
        }))
      : history;

    const customList = this.settings.customAcp.list();
    const lead = this.settings.lead;
    const readyApps = this.settings.relayConnectionReady();
    const costOpt = this.settings.costOptimization();
    const setup: WorkspaceSetupSnapshot = {
      lead: `${providerLabel(lead.provider, customList)}${lead.model ? ` (${lead.model})` : ''}`,
      focusReading: this.settings.focusReading,
      longTermMemory: this.memory.config.enabled,
      suggestions: this.suggestions.view().settings.enabled,
      costOptimization: costOpt.costProxy !== 'off' || costOpt.workspaceIndex,
      voiceMode: voice.mode,
      voiceReady: voice.ready,
      connectedApps: Object.entries(readyApps)
        .filter(([, ready]) => Boolean(ready))
        .map(([name]) => name),
      pausedProviders: [
        ...PROVIDERS.filter((p) => this.settings.isProviderPaused(p)),
        ...customList.map((h) => h.provider).filter((p) => this.settings.isProviderPaused(p)),
      ].map((p) => providerLabel(p, customList)),
      customAcpCount: customList.length,
    };

    const reply = await this.drafts.workspaceAsk(
      {
        conversations,
        groups,
        notifications,
        searchHits,
        excerpts,
        projectBoards,
        ...(projectDetails ? { projectDetails } : {}),
        setup,
        question,
        queryTokens: tokens,
        knownSecretValues: known,
      },
      cleanedHistory,
      signal,
      onPartialAnswer,
      attachments,
    );
    return { ...reply, provider: lead.provider };
  }

  /** Pending held opening details for `ChatView`, when this chat waits for dependencies and the user hasn't written yet. */
  heldOpeningInfo(convId: string): Conversation['heldOpening'] | undefined {
    const opening = this.store.taskOpening(convId);
    if (!opening) return undefined;
    if (this.store.groupOf(convId) !== opening.groupId || this.userWroteIn(convId)) return undefined;
    const threads = this.store.taskThreads(opening.groupId);
    const self = threads.find((th) => th.id === convId);
    const waitsFor = (self?.dependsOn ?? [])
      .filter((on) => {
        const dep = this.store.get(on);
        return dep !== undefined && !this.taskFinished(dep);
      })
      .map((on) => threads.find((th) => th.id === on)?.title)
      .filter((title): title is string => Boolean(title));
    return {
      message: opening.message,
      waitsFor,
      ...(opening.lastError ? { error: opening.lastError } : {}),
    };
  }

  /** Whether a task of `groupId` depends on any unfinished task (used by `POST /api/conversations` when deferring start). */
  hasUnfinishedDepends(groupId: string, convId: string): boolean {
    return this.waitsForDepends(groupId, convId);
  }

  /** Discards a pending held opening (`DELETE /api/conversations/:id/task-opening`) without sending it. */
  discardTaskOpening(convId: string): void {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    const groupId = this.store.taskGroupOf(convId)?.id;
    if (!groupId || !this.store.dropTaskOpening(convId)) throw new HttpError(409, t().taskReview.started);
    this.emitConversation(conv);
    this.settleUnneededUnsharedGates(groupId);
  }

  /**
   * Settles any active `task-unshared` hand-back in `groupId` once no held dependent still waits on it (for example
   * after the user clicked Start now, discarded the dependent's opening, changed dependencies, or moved/deleted it).
   */
  settleUnneededUnsharedGates(groupId: string): void {
    if (this.closing || this.deletingProjects.has(groupId)) return;
    const threads = this.store.taskThreads(groupId);
    const needed = new Set<string>();
    for (const th of threads) {
      if (!th.held || this.userWroteIn(th.id)) continue;
      for (const dep of th.dependsOn ?? []) needed.add(dep);
    }
    for (const th of threads) {
      if (needed.has(th.id)) continue;
      const conv = this.store.get(th.id);
      if (!conv || this.isRunning(conv.id)) continue;
      if (handBackReason(conv.messages) !== 'task-unshared') continue;
      this.settleHandBack(conv, 'task-unshared');
      this.wakeThread(conv.id);
    }
  }

  /** Whether the user wrote in a chat themselves: not Relay's wakes, nor a plan's first message, nor a suggestion. */
  private userWroteIn(convId: string): boolean {
    return Boolean(this.store.threadRuntimeSummaries([convId]).get(convId)?.userWrote);
  }

  /** Whether a task of the project depends on one that is not finished (`taskFinished()`): it waits to start. */
  private waitsForDepends(groupId: string, id: string): boolean {
    const depends = this.store.taskThreads(groupId).find((thread) => thread.id === id)?.dependsOn ?? [];
    return depends.some((on) => {
      const dep = this.store.get(on);
      return dep !== undefined && !this.taskFinished(dep);
    });
  }

  /**
   * A project's task whose run ended with nothing else started after it (`start()`), settled (`taskSettled()`): in a
   * project whose tasks the user reviews (`TaskReview` `manual`), Harness Relay hands it back to the user for their
   * review (`task-review`, which the alerts and the board's For me to handle show), its messages to the other tasks
   * held and the tasks that depend on it waiting until they approve it (`approveTask()`); otherwise, the tasks that
   * depend on it and waited for it start (`releaseOpenings()`).
   */
  private taskRunEnded(conv: Conversation, unattendedFrom?: { unattended: string; refuseApprovals?: boolean }): void {
    if (this.store.get(conv.id) !== conv) return;
    const group = this.store.taskGroupOf(conv.id);
    if (!group) return;
    // Persist unattended taint onto every dependent held opening immediately, before checking whether other
    // dependencies still hold it or whether this task enters review/unshared/release, so multi-dependency
    // fan-in and startup `releaseAllOpenings()` never lose unattended provenance.
    if (unattendedFrom) this.store.taintTaskOpeningsDependingOn(group.id, conv.id, unattendedFrom);
    // Not one the user started by writing in it: it waits for nothing (`taskBoard()`).
    const waiting = this.store
      .taskThreads(group.id)
      .filter((thread) => thread.held && thread.dependsOn?.includes(conv.id) && !this.userWroteIn(thread.id)).length;
    const unshared = projectFolderOf(this.store, conv) !== undefined && this.store.taskUnshared(conv.id) === true;
    const step = runEndStep(
      group.task.review,
      this.taskSettled(conv),
      handedBack(conv.messages),
      conv.taskRole === 'discovery',
      unshared && waiting > 0,
    );
    if (step === 'review') {
      const held = this.store.heldTaskMessages(group.id, conv.id);
      // What its replies did not pass on since its last approval, which approving goes on without: said too, wherever the
      // user approves it (its note's `undone`, the board's and For me to handle's rows).
      const undone = outstandingBlocks(conv.messages, group.id);
      this.handBack(conv, 'task-review', t().taskReview.note(held, waiting, undone, unshared), {
        ...(undone ? { undone } : {}),
        ...(unshared ? { unshared: true } : {}),
      });
      // While Relay stops, a note only (the review is asked for all the same); nothing starts (`releaseOpenings()`
      // refuses then, and the next start sends what waited).
    } else if (step === 'unshared') {
      this.handBack(conv, 'task-unshared', t().taskUnshared.note(waiting));
    } else if (step === 'release') this.releaseOpenings(group.id, unattendedFrom ? { unattended: unattendedFrom } : undefined);
    // When every execution task of the project is now idle with unfinished work and no user decision waiting,
    // ask the lead member to review (read-only proposal, gated by cooldown and `shouldTriggerQuiescenceReview()`).
    if (conv.taskRole !== 'discovery') this.maybeCheckProjectQuiescence(group.id);
  }

  /** Triggers a read-only lead adjustment review when an active project settles into full quiescence with unfinished work. */
  private maybeCheckProjectQuiescence(groupId: string): void {
    if (this.closing || this.deletingProjects.has(groupId)) return;
    const threads = this.store.taskThreads(groupId).filter((th) => th.role !== 'discovery');
    const hasExecutionThreads = threads.length > 0;
    if (!hasExecutionThreads) return;
    let allIdle = true;
    let hasUserDecision = this.store.hasPendingUserMessages(groupId) || this.store.hasPendingScheduleProposals(threads);
    let hasPendingWake = false;
    for (const th of threads) {
      const conv = this.store.get(th.id);
      if (th.held && th.openingError) hasUserDecision = true;
      if (this.opening.has(th.id)) allIdle = false;
      if (!conv) continue;
      if (this.isRunning(conv.id) || conv.queue?.length || (this.jobs?.running(conv.id).length ?? 0) > 0) {
        allIdle = false;
      }
      if (this.projectNeedsUser(conv) || handedBack(conv.messages) || stoppedLast(conv.messages) || conv.heldByStop !== undefined) {
        hasUserDecision = true;
      }
      if (this.store.pendingTaskWake(conv.id)) hasPendingWake = true;
    }
    const cards = this.store.taskCards(groupId);
    const hasStallSignal = quiescenceHasSignal({
      hasBlockedCard: cards.some((c) => c.status === 'blocked'),
      hasOpenReplyWait: this.store.openReplyWaitGraph(groupId, false).size > 0,
      hasDoingCard: cards.some((c) => c.status === 'doing'),
      hasCrossThreadMessages: this.store.taskLinks(groupId, threads).length > 0,
    });
    this.adjustments.quiescent(groupId, {
      hasExecutionThreads,
      allIdle,
      hasStallSignal,
      hasUserDecision,
      hasPendingWake,
    });
  }

  /** Clears the `unshared` warning flag (and updates its prose) on an active `task-review` note once shared. */
  private clearReviewUnshared(conv: Conversation): void {
    const note = handBackNote(conv.messages);
    if (!note || handBackOf(note) !== 'task-review') return;
    const group = this.store.taskGroupOf(conv.id);
    const held = group ? this.store.heldTaskMessages(group.id, conv.id) : 0;
    const waiting = group
      ? this.store
          .taskThreads(group.id)
          .filter((thread) => thread.held && thread.dependsOn?.includes(conv.id) && !this.userWroteIn(thread.id)).length
      : 0;
    let changed = false;
    note.parts = note.parts.map((part) => {
      if (part.type === 'text' && part.handBack === 'task-review' && part.unshared) {
        changed = true;
        const { unshared: _, ...rest } = part;
        return { ...rest, text: t().taskReview.note(held, waiting, part.undone ?? 0, false) };
      }
      return part;
    });
    if (!changed) return;
    this.hub.emit(conv.id, { type: 'message', message: note });
    this.store.saveMessage(conv.id, note, true);
    this.emitStatus(conv.id);
  }

  /**
   * The user approves a project task's finished work (its `task-review` hand-back, `POST /api/conversations/:id/task-review`):
   * its note says so, the messages it held for the other tasks go out (those sent to a task by name starting it, as any
   * would, `wakeThread()`), and the tasks that depend on it start once nothing else holds them (`releaseOpenings()`).
   */
  approveTask(convId: string): void {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    const group = this.store.taskGroupOf(convId);
    if (this.isRunning(convId)) throw new HttpError(409, t().busy);
    if (!group || handBackReason(conv.messages) !== 'task-review') throw new HttpError(409, t().taskReview.gone);
    this.approvedNote(conv);
    this.store.upgradeThreadCardsEvidence(group.id, convId, 'user', {
      summary: 'Approved by user',
      verifiedBy: 'user',
    });
    this.goOn(group.id, [convId], convId);
  }

  /**
   * The review note of a task the user approved (or whose project stopped asking): it reads so, and waits no more.
   * Whether it waited.
   */
  private approvedNote(conv: Conversation): boolean {
    const note = handBackNote(conv.messages);
    if (!note || handBackOf(note) !== 'task-review') return false;
    // Approved: what its replies did not pass on before it was reviewed (`outstandingBlocks()`).
    note.parts = [{ type: 'text', text: t().taskReview.approved, approved: true }];
    this.hub.emit(conv.id, { type: 'message', message: note });
    this.store.saveMessage(conv.id, note, true);
    this.emitStatus(conv.id);
    return true;
  }

  /**
   * What waited for the user's review goes on: the messages held (by `from`, else every task's) go out, their replies'
   * project cards no longer saying they wait (`clearHeldTags()`), and every task they were sent to by name takes them
   * up, as do the tasks just approved (`approved`), which other tasks may have sent messages to while they waited
   * (`wakeThread()` refuses a chat handed back); then the tasks that waited for them start (`releaseOpenings()`).
   */
  private goOn(groupId: string, approved: readonly string[], from?: string): void {
    const released = this.store.releaseTaskMessages(groupId, from) > 0;
    if (released) this.armReplyClocksForGroup(groupId);
    for (const thread of this.store.taskThreads(groupId)) {
      if (released && (!from || thread.id === from)) this.clearHeldTags(thread.id);
    }
    // The tasks that waited go first, while the approved ones are finished: a wake below starts a run, after which
    // they would not count as finished (`waitsForDepends()` decides at once, `sendOpening()` sends later).
    this.releaseOpenings(groupId);
    for (const thread of this.store.taskThreads(groupId)) {
      if (approved.includes(thread.id)) this.requestTaskWake(thread.id, { kind: 'approved' });
      else if (released && thread.id !== from) this.requestTaskWake(thread.id, { kind: 'task-message' });
    }
  }

  /** A task's replies whose project cards said a message waited for the user's review: it went out, so they no longer do. */
  private clearHeldTags(convId: string): void {
    const conv = this.store.get(convId);
    if (!conv) return;
    for (const msg of conv.messages) {
      let changed = false;
      for (const part of msg.parts) {
        if (part.type !== 'task') continue;
        for (const action of part.actions) {
          if (action.kind === 'message' && action.held) {
            delete action.held;
            changed = true;
          }
        }
      }
      if (!changed) continue;
      this.hub.emit(conv.id, { type: 'message', message: msg });
      this.store.saveMessage(conv.id, msg, true);
    }
  }

  /**
   * A project's review choice changed (`PUT /api/groups/:id/task` with `review`): when its tasks no longer wait for the
   * user's review (`auto`), every review hand-back is settled as approved and everything held goes on (`goOn()`).
   */
  taskReviewChanged(groupId: string): void {
    const group = this.store.getGroup(groupId);
    if (!group?.task || group.task.review === 'manual') return;
    const approved: string[] = [];
    for (const thread of this.store.taskThreads(groupId)) {
      const conv = this.store.get(thread.id);
      if (conv && !this.isRunning(conv.id) && this.approvedNote(conv)) approved.push(conv.id);
    }
    this.goOn(groupId, approved);
  }

  /**
   * Chats no longer in project `groupId` (moved out, into another project too, or the project made a plain group or
   * deleted): a review they waited for is settled, there being nothing of that project's to go on with
   * (`settleHandBack()`), and their replies' cards no longer say a message waits for it (the store dropped those).
   */
  leftProject(groupId: string, convIds: readonly string[]): void {
    for (const id of convIds) {
      const conv = this.store.get(id);
      if (!conv || this.store.taskGroupOf(id)?.id === groupId) continue;
      this.clearHeldTags(id);
      this.settleHandBack(conv, 'task-review');
      this.settleHandBack(conv, 'task-unshared');
      this.clearBudgetHandBack(conv);
      this.emitConversation(conv);
    }
  }

  /** At startup: the chats whose first message waited, and whose tasks finished meanwhile, start (`releaseOpenings()`). */
  releaseAllOpenings(): void {
    for (const groupId of this.store.taskOpeningGroups()) this.releaseOpenings(groupId, { retryFailed: true });
  }

  /**
   * The lead-planned (or user-deferred) chats of a project whose first message waits for the tasks they depend on
   * (`TaskThread.held`) start once none of those is unfinished (`waitsForDepends()`): finished, approved where the user
   * reviews them, or no longer one they depend on (moved out, deleted, taken off the list). A chat no longer in the
   * project forgets its message. Openings that already failed are skipped on background triggers until retried by the
   * user (`openTaskNow()`) or on startup (`retryFailed: true`).
   */
  releaseOpenings(groupId: string, opts?: { retryFailed?: boolean; unattended?: { unattended: string; refuseApprovals?: boolean } }): void {
    if (this.closing || this.deletingProjects.has(groupId)) return;
    const openings = this.store.taskOpenings(groupId);
    if (openings.length) {
      const ids = new Set(this.store.taskThreads(groupId).map((thread) => thread.id));
      for (const opening of openings) {
        // Gone from the project, or started by the user writing in it: its first message is never sent.
        if (!ids.has(opening.convId) || this.userWroteIn(opening.convId)) this.store.dropTaskOpening(opening.convId);
        else if (
          openingAutoGoes(this.waitsForDepends(groupId, opening.convId), Boolean(opening.lastError), Boolean(opts?.retryFailed), false)
        ) {
          const taint =
            opening.unattended || opening.refuseApprovals || opts?.unattended
              ? {
                  unattended: opening.unattended ?? opts?.unattended?.unattended ?? opening.convId,
                  ...(opening.refuseApprovals || opts?.unattended?.refuseApprovals ? { refuseApprovals: true } : {}),
                }
              : undefined;
          void this.sendOpening(groupId, opening, undefined, taint).catch((err: unknown) =>
            console.warn('[orchestrator] could not start a task that waited:', (err as Error).message),
          );
        }
      }
    }
    this.settleUnneededUnsharedGates(groupId);
  }

  /** The user starts a task that waits for the tasks it depends on, now (`POST /api/conversations/:id/task-opening`). */
  async openTaskNow(convId: string, act?: Act): Promise<void> {
    // The user's act, as their request reached the server (`userAct()`: refused here if a Stop of theirs came after it),
    // unless they acted already (on the board).
    const by = act ?? this.userAct(convId);
    const groupId = this.store.taskGroupOf(convId)?.id;
    const opening = groupId ? this.store.taskOpenings(groupId).find((o) => o.convId === convId) : undefined;
    if (!groupId || !opening) throw new HttpError(409, t().taskReview.started);
    await this.sendOpening(groupId, opening, by);
  }

  /**
   * Sends the first message a chat waited with, once (its receipt keeps it from going twice), and forgets it. `act`: the
   * user's Start now; none when its tasks let it go, Harness Relay's own. On failure, records `last_error` on the
   * opening row so the board and For me to handle surface the error with a retry action instead of silently stalling.
   */
  private async sendOpening(
    groupId: string,
    opening: { convId: string; message: string; suggested: boolean; lang?: Lang },
    act?: Act,
    unattended?: { unattended: string; refuseApprovals?: boolean },
  ): Promise<void> {
    if (this.opening.has(opening.convId)) return;
    this.opening.add(opening.convId);
    try {
      this.store.clearTaskOpeningError(opening.convId);
      // In the language it was planned in, whatever released it (another task's run, the server starting).
      await withLang(opening.lang ?? currentLang(), () =>
        this.openPlannedChat(groupId, opening.convId, opening.message, opening.suggested, true, true, act, unattended),
      );
      this.store.dropTaskOpening(opening.convId);
      const opened = this.store.get(opening.convId);
      if (opened) this.emitConversation(opened);
      this.settleUnneededUnsharedGates(groupId);
    } catch (err) {
      if (!this.closing && !this.deleting.has(opening.convId)) {
        const msg = (err instanceof Error ? err.message : String(err)).trim() || 'Unknown error';
        this.store.recordTaskOpeningError(opening.convId, msg);
        const conv = this.store.get(opening.convId);
        if (conv) this.emitConversation(conv);
      }
      throw err;
    } finally {
      this.opening.delete(opening.convId);
    }
  }

  /**
   * A project's chat whose team is not at work, sent a project message by name (by another chat's member,
   * or by the user from the board: `byUser`), starts a turn for it by itself (docs/architecture.md,
   * "Projects"): Relay's message, marked `taskWake`, the current team
   * answering, the project's messages in each member's turn prompt. Not while anything else holds the chat:
   * a run, a question or a team design waiting for the user, the user's messages in the queue, a run the
   * user stopped last; and at most `TASK_LIMITS.wakes` in a row with no message of the user's between them
   * (one the user sends from the board always starts it): the one past them hands the chat back to the user
   * instead (`handBack()`, `task-wakes`), its messages waiting for them. Nor, but for a message the user sends from the board,
   * while Harness Relay has handed the chat back to the user at one of its limits (`handedBack()`): the team
   * goes on when they say so. Messages to every chat never start one: they wait for each chat's next turn.
   * Whether it started.
   */
  /** Single system entry point for waking a project thread (RFC-002): decides when (`decideTaskWake`), then `wakeThread()` checks gates. */
  requestTaskWake(convId: string, cause: WakeCause): boolean {
    if (this.closing || this.deleting.has(convId)) return false;
    const pending = this.store.pendingTaskWake(convId);
    if (!pending) return false;
    const byUser = Boolean(pending.request);
    const conv = this.store.get(convId);
    // If consecutive autonomous wakes are already exhausted, pass directly to `wakeThread()` so it immediately
    // hands back (`task-wakes`) rather than deferring behind a rolling rate-limit window.
    if (!byUser && conv && wakesInARow(conv.messages) >= TASK_LIMITS.wakes) {
      return this.wakeThread(convId, { reasons: reasonsForCauses([cause]) });
    }
    const now = this.clock();
    const limits = this.settings.limits();
    const batchMs = limits.taskWakeBatchSeconds * 1000;
    const windowMs = limits.taskWakeWindowMinutes * 60_000;
    const perWindow = limits.taskWakesPerWindow;
    const key = `task-wake:${convId}`;
    const existingTimer = this.store.durable.timerByKey(key);
    const d = decideTaskWake({
      now,
      cause,
      byUser,
      batchMs,
      windowMs,
      perWindow,
      recentStarts: this.store.durable.recentWakeStarts(convId, now - windowMs),
      pendingAt: existingTimer?.status === 'pending' ? existingTimer.wakeAt : undefined,
    });
    if (d.do === 'now') {
      return this.wakeThread(convId, {
        reasons: reasonsForCauses([cause]),
        ...(cause.kind === 'retry' ? { retryAttempt: cause.attempt } : {}),
      });
    }
    this.store.durable.coalesceTimer({
      kind: 'task_wake',
      conversationId: convId,
      dedupeKey: key,
      wakeAt: d.wakeAt,
      merge: (prev) => mergeWakePayload(prev, cause, now) as unknown as Record<string, unknown>,
    });
    this.armSoon(key, d.wakeAt);
    return false;
  }

  /** Arm `reply_reminder` and `reply_timeout` durable timers for open `expect-reply` messages in `groupId` (or all groups). */
  armReplyClocksForGroup(groupId?: string, now = this.clock()): void {
    if (this.closing) return;
    const limits = this.settings.limits();
    const remindH = limits.expectReplyReminderHours;
    const timeoutH = limits.expectReplyTimeoutHours;
    if (remindH <= 0 && timeoutH <= 0) return;
    const upgradeAt = this.store.replyClockUpgradeAt(now);
    const open = this.store.openReplyExpectations(groupId);
    for (const exp of open) {
      const originAt = Math.max(exp.createdAt, upgradeAt);
      const timeoutAt = timeoutH > 0 ? originAt + timeoutH * 3_600_000 : undefined;
      const remindAt = remindH > 0 && (!timeoutAt || remindH < timeoutH) ? originAt + remindH * 3_600_000 : undefined;
      if (remindAt !== undefined) {
        const rk = `reply-remind:${exp.groupId}:${exp.seq}`;
        if (!this.store.durable.timerByKey(rk)) {
          this.store.durable.scheduleTimer({
            kind: 'reply_reminder',
            conversationId: exp.from,
            dedupeKey: rk,
            wakeAt: remindAt,
            payload: { groupId: exp.groupId, seq: exp.seq, hours: remindH },
          });
        }
      }
      if (timeoutAt !== undefined) {
        const tk = `reply-timeout:${exp.groupId}:${exp.seq}`;
        if (!this.store.durable.timerByKey(tk)) {
          this.store.durable.scheduleTimer({
            kind: 'reply_timeout',
            conversationId: exp.from,
            dedupeKey: tk,
            wakeAt: timeoutAt,
            payload: { groupId: exp.groupId, seq: exp.seq, hours: timeoutH },
          });
        }
      }
    }
  }

  /** Startup reconciliation: schedule clocks for pre-existing open expectations (never for already timed-out rows). */
  reconcileReplyTimers(now = this.clock()): void {
    this.armReplyClocksForGroup(undefined, now);
  }

  /** Startup reconciliation: hand back senders whose `expect-reply` timed out before a crash (`reply_timeout_handed_at IS NULL`). */
  reconcileReplyTimeouts(now = this.clock()): void {
    if (this.closing) return;
    const seen = new Set<string>();
    for (const item of this.store.pendingReplyTimeouts()) {
      if (seen.has(item.from)) continue;
      seen.add(item.from);
      const conv = this.store.get(item.from);
      if (!conv || this.deleting.has(conv.id)) continue;
      // If a durable run is still `running` for this sender, its recovery or run-end hook handles the hand-back.
      if (this.store.durable.activeRun(conv.id)?.status === 'running' || this.runs.has(conv.id)) continue;
      this.replyTimeoutStep(conv, now);
    }
  }

  /**
   * Idempotent absolute-deadline timeout hand-back for `conv` (RFC-002 §3.3.4):
   * called right after `takeHandBack()` (before `store.flush()` and `endRunRecord()`), and immediately when idle.
   */
  /**
   * Deterministic quiet-pass & once-per-failure settlement (RFC-003 B7):
   * Runs inside the outer `finally` BEFORE `store.flush()` and `runs.delete()`, wrapped in `try/catch`
   * so any unexpected error fails open to notifying normally.
   */
  private settleRunOutcome(conv: Conversation, run: Run, runThrew?: string): void {
    try {
      const slice = conv.messages.slice(run.replyStart);
      const replies = slice.filter((m) => m.author.kind === 'agent');
      if (!replies.length) return;
      const byUser = run.userRequested !== false || Boolean(run.wakeReasons?.includes('approved'));
      const last = replies[replies.length - 1]!;
      const summary = this.store
        .list(
          (id) => id !== conv.id && this.isRunning(id),
          (id) => this.isWaiting(id),
        )
        .find((c) => c.id === conv.id);
      const needNow = summary ? needsOf({ ...summary, running: false }) : undefined;
      const checksFailed = slice.some((m) => m.checks?.status === 'failed');
      const leadReviewWritten = slice.some((m) => m.review?.status === 'ready');
      let refusedApprovals = 0;
      for (const r of replies) {
        for (const p of r.parts) if (p.type === 'approval' && p.status === 'denied') refusedApprovals++;
      }
      const isQuietPass = quietOutcome({
        origin: run.origin,
        byUser,
        stoppedByUser: run.abort.signal.aborted,
        replies: replies.map((r) => {
          const txt = textOf(r).trim();
          return {
            status: r.status,
            textPassed: !txt || isPass(txt),
            quietParts: r.parts.every((p) => QUIET_PARTS.includes(p.type)),
            changedFiles: (r.changes ?? []).reduce((n, ch) => n + ch.files.length, 0),
          };
        }),
        needNow,
        needAtStart: run.needAtStart,
        checksFailed,
        leadReviewWritten,
        refusedApprovals,
        quietRunsOff: !this.settings.quietRuns,
      });

      const dedupeConvId = run.unattended && this.store.get(run.unattended) ? run.unattended : conv.id;
      if (isQuietPass) {
        last.silent = 'quiet-pass';
        this.store.saveMessage(conv.id, last);
        this.store.saveAlertDedupe(dedupeConvId, 'run', undefined);
        if (run.durableRunId) {
          this.store.durable.logEvent(conv.id, run.durableRunId, 'alert_silenced', { reason: 'quiet-pass' });
        }
        return;
      }

      if (this.settings.quietRuns && QUIET_ORIGINS.includes(run.origin) && !byUser) {
        if (last.status === 'error') {
          const key = failureKey({
            channel: 'run',
            source: run.unattended ?? run.origin,
            kind: runThrew ? 'run' : 'reply',
            text: last.error ?? runThrew ?? 'error',
          });
          const step = repeatFailureStep(this.store.alertDedupe(dedupeConvId, 'run'), key, this.clock());
          this.store.saveAlertDedupe(dedupeConvId, 'run', step.next);
          if (!step.alert) {
            last.silent = 'repeat-failure';
            this.store.saveMessage(conv.id, last);
            if (run.durableRunId) {
              this.store.durable.logEvent(conv.id, run.durableRunId, 'alert_silenced', { reason: 'repeat-failure' });
            }
          }
        } else if (last.status === 'done') {
          this.store.saveAlertDedupe(dedupeConvId, 'run', undefined);
        }
      }
    } catch (err) {
      console.error('[orchestrator] settleRunOutcome failed (falling back to notify):', err);
    }
  }

  replyTimeoutStep(conv: Conversation, now = this.clock()): void {
    if (this.deleting.has(conv.id)) return;
    const due = this.store.pendingReplyTimeouts(conv.id);
    if (!due.length) return;
    const limits = this.settings.limits();
    for (const item of due) {
      if (!handedBack(conv.messages)) {
        const hours = Math.max(1, Math.round((item.timedOutAt - item.sentAt) / 3_600_000) || limits.expectReplyTimeoutHours || 1);
        this.handBack(conv, 'task-reply-timeout', t().taskReplyTimeout(item.toTitle || item.to, hours));
        this.emitStatus(conv.id);
      }
      this.store.markReplyTimeoutHanded(item.groupId, item.seq, now);
    }
  }

  wakeThread(
    convId: string,
    opts?: { claims?: readonly TimerClaimToken[]; reasons?: readonly WakeReason[]; retryAttempt?: number; externalBot?: boolean },
  ): boolean {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId) || this.isRunning(convId)) return false;
    const group = this.store.taskGroupOf(convId);
    const pending = this.store.pendingTaskWake(convId);
    if (!group || !pending) return false;
    const byUser = Boolean(pending.request);
    // The user stopped its latest reply, or stopped the chat since (`heldByStop`): its project messages wait for them.
    const stopped = stoppedLast(conv.messages) || conv.heldByStop !== undefined;
    if (this.projectNeedsUser(conv) || conv.queue?.length || conv.agents.length === 0 || !this.mayStart(conv) || stopped) return false;
    if (!byUser && handedBack(conv.messages)) return false;
    // Delegated authority isolation (`wake_permission_allowed` in `bend/projects.bend`):
    // an agent-originated wake must not auto-start a thread whose permission exceeds any unread agent sender's,
    // and an unread agent message sent AFTER the newest unreceipted user board message cannot piggyback on `byUser`.
    const ceiling = wakePermissionCeiling(conv.settings.permission, pending.senderPermissions, byUser, pending.newerAgentPermissions);
    if (!ceiling.allowed) {
      if (!handedBack(conv.messages)) {
        this.handBack(conv, 'task-permission', t().taskWakePermission(ceiling.lowestSender!, conv.settings.permission));
      }
      this.emitStatus(conv.id);
      return false;
    }
    // Wait-for cycle isolation (`wake_reply_cycle_hands_back` in `bend/projects.bend`):
    // an unread `expect-reply` that would have closed a circular wait hands back to the user instead of auto-waking.
    if (wakeReplyCycleBlocked(byUser, pending.replyCycle, pending.newerAgentReplyCycle)) {
      if (!handedBack(conv.messages)) {
        this.handBack(conv, 'task-reply-cycle', t().taskWakeReplyCycle);
      }
      this.emitStatus(conv.id);
      return false;
    }
    const wakeUnattended = pending.unattended ?? (pending.refuseApprovals ? convId : undefined);
    const wakeRefuseApprovals = Boolean(pending.refuseApprovals);
    const budgetHit = this.checkBudgetHit(conv, {
      ...(wakeUnattended ? { scheduleSourceId: wakeUnattended } : {}),
      autonomous: !byUser || Boolean(wakeUnattended),
    });
    if (budgetHit) {
      this.handleBudgetExceeded(conv, budgetHit);
      return false;
    }
    const wakeCap = this.settings.limits().projectTaskWakes;
    const attempt = wakesInARow(conv.messages) + 1;
    // The wakes in a row ran out: Relay hands the chat back (once; the messages wait for the user).
    if (!byUser && attempt > wakeCap) {
      this.handBack(conv, 'task-wakes', t().taskWakeLimit(wakeCap));
      this.emitStatus(conv.id);
      return false;
    }
    this.startInBackground(
      conv,
      {
        // Harness Relay's own start, a message the user sent from the board included: it waits for them after a Stop (above).
        act: undefined,
        keepTeam: true,
        request: pending.request,
        taskWake: byUser && !wakeUnattended ? { byUser: true } : { attempt, of: wakeCap },
        ...(wakeUnattended ? { unattended: wakeUnattended } : {}),
        ...(wakeRefuseApprovals ? { refuseApprovals: true } : {}),
        ...(opts?.externalBot || (!byUser && Boolean(conv.botSource)) ? { externalBot: true } : {}),
        ...(opts?.claims ? { claims: opts.claims } : {}),
        ...(opts?.reasons?.length ? { wakeReasons: opts.reasons } : {}),
        ...(opts?.retryAttempt ? { wakeRetryAttempt: opts.retryAttempt } : {}),
      },
      t().taskWakeMessage(group.name),
    );
    return true;
  }

  /**
   * A reply is done sending (`reply_sending` in `bend/orchestrator.bend`): what its chat sent meanwhile, which no task
   * read (`Store.holdSending()`), goes out together once no other reply of the chat sends (`Store.releaseSending()`), and
   * the chats those messages name take them up (`release_wakes` in `bend/projects.bend`), as do the chats its own
   * messages name when its wake is owed (`wake`).
   */
  private doneSending(conv: Conversation, msg: ChatMessage, sending: SendingHold, wake: boolean): void {
    const named = this.store.releaseSending(sending);
    const group = this.store.taskGroupOf(conv.id);
    if (group) this.armReplyClocksForGroup(group.id);
    if (wake) this.wakeRecipients(conv, msg);
    for (const id of named) if (id !== conv.id) this.requestTaskWake(id, { kind: 'task-message' });
  }

  /** The chats a finished reply sent project messages to by name take them up now (`requestTaskWake()`). */
  private wakeRecipients(conv: Conversation, msg: ChatMessage): void {
    const part = msg.parts.find((p) => p.type === 'task');
    if (part?.type !== 'task' || !part.actions.some((a) => a.kind === 'message' && a.status === 'sent' && a.to)) return;
    for (const thread of this.store.taskThreads(part.groupId)) {
      if (thread.id !== conv.id) this.requestTaskWake(thread.id, { kind: 'task-message' });
    }
  }

  /**
   * The team checks did not pass, and fix themselves (`CheckList.autoFix`): the member is asked as the
   * card's button asks, its message marked as Relay's. Not when the result is no longer the latest, was
   * skipped or passes now, a design waits, or Relay handed the chat back to the user meanwhile (a job's end
   * past its wakes in a row): what waits in the queue starts instead, if the user's.
   */
  private startAutoFix(conv: Conversation, next: NonNullable<Run['autoFixNext']>): boolean {
    const msg = conv.messages.find((m) => m.id === next.messageId);
    const agent = conv.agents.find((a) => a.id === next.agentId);
    if (
      !msg?.checks ||
      !agent ||
      this.isPaused(agent.provider) ||
      !checksFailed(msg.checks) ||
      msg.checks.skippedAt ||
      latestChecks(conv.messages) !== msg ||
      conv.pause ||
      conv.heldByStop !== undefined ||
      this.userWaits(conv) ||
      handedBack(conv.messages) ||
      !this.mayStart(conv)
    )
      return this.startNext(conv, undefined);
    const budgetHit = this.checkBudgetHit(conv, { autonomous: true });
    if (budgetHit) {
      this.handleBudgetExceeded(conv, budgetHit);
      return false;
    }
    this.startInBackground(
      conv,
      {
        // Harness Relay's own start, which the user's Stop holds back (above).
        act: undefined,
        only: [agent],
        keepTeam: true,
        fixChecks: msg.id,
        autoFix: next.attempt,
        ...(next.externalBot ? { externalBot: true } : {}),
        beforePost: () => {
          msg.checks = { ...msg.checks!, fixBy: agent.name, fixAuto: true };
          this.hub.emit(conv.id, { type: 'message', message: msg });
          this.store.saveMessage(conv.id, msg, true);
        },
      },
      t().checksAutoFixMessage(agent.name, next.attempt, this.settings.limits().checkAutoFixes),
    );
    return true;
  }

  /**
   * Team checks did not pass in a run a schedule started that nobody watched: that is how the schedule's
   * time went (`lastResult`, `lastError`). Only its latest time, the one that started this run, here or
   * in the new chat it opened.
   */
  private scheduleChecksFailed(sourceId: string, conv: Conversation, checks: ChecksResult): void {
    const source = this.store.get(sourceId);
    const s = source?.schedule;
    if (!source || !s || this.deleting.has(source.id)) return;
    if ((s.lastResult !== 'sent' && s.lastResult !== 'queued') || (source !== conv && s.lastChatId !== conv.id)) return;
    source.schedule = {
      ...s,
      lastResult: 'failed',
      lastError: checks.status === 'error' ? t().checksScheduleError : t().checksScheduleFailed,
    };
    this.store.saveSchedule(source);
    this.emitConversation(source);
  }

  /**
   * The working directories changed after the latest team checks result (a turn changed files, a result
   * was applied): it says nothing about them as they are now. Not `except`, the result that checked what
   * was just applied.
   */
  private markChecksStale(conv: Conversation, except?: ChatMessage): void {
    const latest = latestChecks(conv.messages);
    if (!latest?.checks || latest.checks.stale || latest === except) return;
    latest.checks = { ...latest.checks, stale: true };
    this.hub.emit(conv.id, { type: 'message', message: latest });
    this.store.saveMessage(conv.id, latest, true);
  }

  /**
   * The check list of the template the lead agent's team comes from, for a conversation that has none
   * yet: once it has one (an empty one too), a new team or template leaves it as it is. Settings' default
   * as it was copied in (`fromDefault`) takes the template's rules in with its own (`mergeDefaultChecks()`);
   * a template without rules leaves it.
   */
  private templateChecks(conv: Conversation, plan: TeamPlan): Pick<ConversationSettings, 'checks'> {
    const copy = conv.settings.checks?.fromDefault ? conv.settings.checks : undefined;
    if (conv.settings.checks !== undefined && !copy) return {};
    const id = plan.presetId ?? plan.basedOn?.id;
    const checks = id ? this.store.listPresets().find((p) => p.id === id)?.settings.checks : undefined;
    if (!checks) return {};
    const { fromDefault: _copied, ...own } = structuredClone(checks);
    if (!copy) return { checks: own };
    return hasRules(own) ? { checks: mergeDefaultChecks(copy, own) } : {};
  }

  /** The conversation's latest team checks result, by its message id: another one cannot be handled. */
  private latestChecksMessage(conv: Conversation, messageId: string): ChatMessage {
    const msg = conv.messages.find((m) => m.id === messageId);
    if (!msg?.checks) throw new HttpError(404, t().checksNotFound);
    if (latestChecks(conv.messages) !== msg) throw new HttpError(409, t().checksNotLatest);
    return msg;
  }

  /**
   * Check the latest result again (its card's "Check again"), from where its run started, with the list
   * and the folders as they are now: a new result after it. Its commands run after it is posted, in
   * the background (Stop stops them; what is sent meanwhile waits, as during a run), holding the
   * folders; as after a run, none in a read-only conversation, in parallel mode or while the team works
   * in its own worktrees (where the rest is checked). A command the run's
   * changes kept from running (`configChanged`) runs only once the user has confirmed (`confirm`). What
   * waits in the queue goes once it is done, if it passes.
   */
  async recheckChecks(convId: string, messageId: string, o: { confirm?: boolean } = {}): Promise<ChatMessage> {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    this.checkAvailable(convId, t().busy);
    const old = this.latestChecksMessage(conv, messageId);
    const list = conv.settings.checks;
    const commands = list?.commands ?? [];
    // The team works in its own worktrees (its result is not applied yet): checked there, its commands when it is.
    const team =
      conv.settings.permission !== 'read-only' &&
      conv.settings.mode !== 'parallel' &&
      Boolean(conv.worktrees[TEAM_WORKTREE]?.some((w) => !w.needsReset));
    const skipped =
      conv.settings.permission === 'read-only'
        ? t().checksCommandsReadOnly
        : conv.settings.mode === 'parallel'
          ? t().checksCommandsParallel
          : team
            ? t().checksCommandsTeam
            : undefined;
    const runs = commands.length > 0 && !skipped;
    // The paths and commits are checked here; the commands after the card is posted.
    const builtIn = list ? { ...list, commands: [] } : undefined;
    const release = this.reserve(convId);
    const abort = new AbortController();
    let roots: string[] = [];
    let next: ChatMessage;
    const started = Date.now();
    try {
      if (runs) {
        roots = [...new Set((await this.foldersNow(conv)).map((f) => f.root))];
        this.lockDirs(roots, conv);
        this.checking.set(convId, abort);
        this.emitStatus(convId);
      }
      const baseline = this.store.checksBaseline<StoredBaseline>(conv.id, old.id);
      const unchecked = (why: string) => this.unchecked({ ...conv, settings: { ...conv.settings, checks: builtIn } }, why);
      let outcomes: CheckOutcome[] = [];
      if (hasChecks(builtIn)) {
        if (!baseline) outcomes = unchecked(t().checksNoBaseline);
        else {
          try {
            const folders = await this.foldersNow(conv);
            const parallel = conv.settings.mode === 'parallel' && conv.settings.permission !== 'read-only';
            const worktrees = parallel ? await this.worktreeChanges(conv, folders) : [];
            const own = team ? this.teamDirs(conv, folders) : [];
            const where = own.length ? own : folders;
            outcomes = await recheckFrom(
              builtIn,
              this.checkFolders(where, parallel || own.length > 0, own.length > 0),
              baseline,
              worktrees,
            );
          } catch (err) {
            outcomes = unchecked((err as Error).message);
          }
        }
      }
      const replyIds = old.checks!.replyIds;
      const appReplies = builtIn?.previewApp ? (old.checks!.appReplies ?? replyIds ?? []) : undefined;
      if (appReplies) outcomes = [...outcomes.filter((x) => x.rule !== 'preview'), this.previewOutcome(conv, appReplies)];
      // Still kept from running by the run's changes, until the user confirms.
      // Not only the card's own: a gate an earlier result carries on holds them back as well.
      const gated = o.confirm ? [] : this.heldGate(conv);
      next = this.postChecks(
        conv,
        checksResult([...outcomes, ...commands.map((c) => this.commandPending(c, runs ? 'running' : 'na', skipped))], {
          when: 'recheck',
          ...(replyIds ? { replyIds } : {}),
          ...(appReplies?.length ? { appReplies } : {}),
          checkedAt: started,
          durationMs: Date.now() - started,
        }),
      );
      if (baseline) this.store.saveChecksBaseline(conv.id, next.id, baseline);
      const posted = next;
      const work = (async () => {
        let why: string | undefined;
        try {
          if (runs) {
            await this.runResultCommands(conv, posted, commands, {
              signal: abort.signal,
              startedAt: started,
              ...(gated.length ? { gate: { files: gated, unattended: false } } : {}),
            });
          }
        } catch (err) {
          why = (err as Error).message;
          console.error('[orchestrator] team checks failed:', err);
        } finally {
          this.settleCommands(conv, posted, started, why);
          if (roots.length) this.unlockDirs(roots, conv.id);
          this.checking.delete(convId);
          release();
          // Passing now (or no longer holding anything): a hand-back for their auto-fixes running out is settled.
          this.settleChecksHandBack(conv);
          this.emitStatus(convId);
          // What waits goes as wherever the chat comes free (never after the user's Stop of the checks, which holds it,
          // nor once the chat is deleted or Harness Relay stops).
          this.startWhenFree(convId);
        }
      })();
      this.checkWork.add(work);
      void work.finally(() => this.checkWork.delete(work));
      if (!runs) await work;
    } catch (err) {
      if (roots.length && this.checking.get(convId) === abort) this.unlockDirs(roots, conv.id);
      if (this.checking.get(convId) === abort) this.checking.delete(convId);
      release();
      this.emitStatus(convId);
      throw err;
    }
    return next;
  }

  /**
   * Run one command of a list being edited (Team settings' "Try it"), on the working directories as they
   * are now, as the checks would with `permission` (the one Team settings is being changed to, else the
   * conversation's: in the sandbox below full access), and say how it went: nothing is posted. Not in
   * read-only, which runs no command. Holds the folders while it runs; Stop stops it, and what is sent
   * meanwhile goes once it is done.
   */
  async tryCheckCommand(convId: string, cmd: CheckCommand, permission?: Permission): Promise<CheckOutcome> {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    const as = permission ?? conv.settings.permission;
    if (as === 'read-only') throw new HttpError(409, t().checksTryReadOnly);
    const abort = new AbortController();
    // What waited meanwhile starts once it is let go, unless the user stopped the command (`exclusive()`, the Stop's
    // hold: `userHolds()`).
    const work = this.exclusive(convId, t().busy, async () => {
      const roots = [...new Set((await this.foldersNow(conv)).map((f) => f.root))];
      this.lockDirs(roots, conv);
      this.checking.set(convId, abort);
      this.emitStatus(convId);
      try {
        // In parallel mode as the checks before applying run: in the sandbox with full access too, when it starts.
        const sandboxFirst = as === 'full' && conv.settings.mode === 'parallel' && (await this.checkCommandDeps.sandboxAvailable()).ok;
        return await runCheckCommand(cmd, this.commandPlace(conv, abort.signal, sandboxFirst ? 'edit' : as), this.checkCommandDeps);
      } finally {
        this.unlockDirs(roots, conv.id);
        this.checking.delete(convId);
        this.emitStatus(convId);
      }
    });
    this.checkWork.add(work);
    try {
      return await work;
    } finally {
      this.checkWork.delete(work);
    }
  }

  /**
   * Go on without the latest result passing (its card's "Skip"): what waits in the queue goes, and agents
   * are not told of it any more. It stays as it was: not a pass.
   */
  skipChecks(convId: string, messageId: string): ChatMessage {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    // The user's act, as their request reached the server (`userAct()`: refused here if a Stop of theirs came after it).
    const act = this.userAct(convId);
    const msg = this.latestChecksMessage(conv, messageId);
    if (!checksFailed(msg.checks!)) throw new HttpError(409, t().checksPassedAlready);
    if (!msg.checks!.skippedAt) {
      msg.checks = { ...msg.checks!, skippedAt: Date.now() };
      this.hub.emit(conv.id, { type: 'message', message: msg });
      this.store.saveMessage(conv.id, msg, true);
    }
    // Going on without them settles their hand-back, if the auto-fixes had run out.
    this.settleChecksHandBack(conv);
    // What waits goes, on the user's word: their act, after their Stop too (`stopGate()`).
    this.startNext(conv, act);
    return msg;
  }

  /**
   * Ask one member to fix the latest result (its card's "Ask … to fix"): a message from the user to it
   * (in the user's language), and a turn of its own, in which it is shown the result, seen or not. The
   * messages waiting stay in the queue until the result passes or the user decides.
   */
  async fixChecks(convId: string, messageId: string, agentId: string): Promise<void> {
    // The user's act, as their request reached the server (`userAct()`: refused here if a Stop of theirs came after it).
    const act = this.userAct(convId);
    const conv = this.getIdle(convId);
    const msg = this.latestChecksMessage(conv, messageId);
    if (!checksFailed(msg.checks!)) throw new HttpError(409, t().checksPassedAlready);
    const agent = conv.agents.find((a) => a.id === agentId);
    if (!agent) throw new HttpError(404, t().invalidField('agentId'));
    if (this.isPaused(agent.provider)) throw new HttpError(409, t().memberPausedTurn(this.pausedLabel(agent.provider)));
    if (pendingPlan(conv.messages)) throw new HttpError(409, t().planAwaitingConfirm);
    await this.start(conv, t().checksFixMessage(agent.name), {
      act,
      only: [agent],
      keepTeam: true,
      fixChecks: msg.id,
      beforePost: () => {
        const { fixAuto: _auto, ...was } = msg.checks!;
        msg.checks = { ...was, fixBy: agent.name };
        this.hub.emit(conv.id, { type: 'message', message: msg });
        this.store.saveMessage(conv.id, msg, true);
      },
    });
  }

  /**
   * Turn lead review on or off (the team design card's box, or Team settings' while the team replies).
   * Any time, also while the team replies: whether the lead agent reviews is decided when the team has
   * answered.
   */
  setLeadReview(convId: string, on: boolean): Conversation {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    if (Boolean(conv.settings.leadReview) !== on) {
      const { leadReview: _was, ...rest } = conv.settings;
      conv.settings = on ? { ...rest, leadReview: true } : rest;
      this.store.saveMeta(conv);
      this.emitConversation(conv);
    }
    // Off while the lead agent reviews: that review stops too (its card says so), and the run ends as
    // usual (what waits for it starts).
    if (!on) this.runs.get(convId)?.reviewAbort?.abort();
    return conv;
  }

  /**
   * Turn steering on or off (Team settings' box), any time, also while the team replies: it is read as
   * each message is sent (`steerOrQueue`).
   */
  setSteer(convId: string, on: boolean): Conversation {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    if (Boolean(conv.settings.steer) !== on) {
      const { steer: _was, ...rest } = conv.settings;
      conv.settings = on ? { ...rest, steer: true } : rest;
      this.store.saveMeta(conv);
      this.emitConversation(conv);
    }
    return conv;
  }

  /** The lead agent's team becomes the conversation's team (members and how they take turns). */
  private applyPlan(conv: Conversation, plan: NonNullable<ChatMessage['plan']>): void {
    if (!plan.agents?.length || !plan.settings) return;
    const keepsManualCaps = plan.source === 'kept' || (plan.source === 'fallback' && !plan.presetId);
    conv.agents = plan.agents.map((a) => {
      const next = { ...a };
      const perm = keepsManualCaps
        ? normalizePlannedMemberPermission(conv.settings.permission, next.permission)
        : normalizeAutoTeamMemberPermission(conv.settings.permission, next.permission);
      if (perm) next.permission = perm;
      else delete next.permission;
      return next;
    });
    this.dropLeftMembers(conv);
    conv.settings = { ...conv.settings, ...plan.settings, ...this.templateChecks(conv, plan) };
    this.store.saveMeta(conv);
    // A team designed for the automation: its skills go to the members this design names (`assignSkills()`), over
    // the ones an earlier design or pick gave them; who uses each is then kept with it (`scheduledSkills()`).
    const sch = conv.schedule;
    if (plan.forSchedule && sch?.skills?.length) {
      const skills = assignSkills(sch.skills, conv.agents, plan.skills);
      if (!isDeepStrictEqual(skills, sch.skills)) {
        sch.skills = skills;
        this.store.saveSchedule(conv);
      }
    }
    this.emitConversation(conv);
  }

  private async checkConfirmedTeam(conv: Conversation, run: Run, msg: ChatMessage): Promise<void> {
    const plan = msg.plan!;
    const started = Date.now();
    const usage: PlanUsage[] = [];
    // A pending plan saved by an older server has only a combined amount up to confirmation.
    plan.usage ??= [{ kind: 'combined', ...reportedUsage(msg.meta) }];
    msg.status = 'streaming';
    this.hub.emit(conv.id, { type: 'message', message: msg });
    this.store.saveMessage(conv.id, msg, true);
    try {
      const unattendedCheck = this.isUnattendedRun(run);
      const editAllowed =
        conv.settings.permission !== 'full' ||
        !unattendedCheck ||
        relayFolderRefusal({ ...conv.settings, permission: 'edit' }, agentFolderOptions(this.settings)) === undefined;
      const checkPerm = effectiveTurnPermission(conv.settings.permission, unattendedCheck, editAllowed, Boolean(run.forcedReadOnly));
      // Check the approved assignments exactly. A newly unavailable one needs a new design.
      const ctx = await this.planner.context(undefined, undefined, true, checkPerm);
      run.abort.signal.throwIfAborted();
      if (!plan.agents!.every((a) => memberAvailable(ctx, a, false, checkPerm))) throw new PlanUnavailableError(t().planCurrentUnavailable);
      const checked = await this.checkTeam(
        conv,
        run,
        msg,
        ctx,
        plan.lead,
        {
          agents: plan.agents!,
          settings: plan.settings!,
          source: plan.source!,
          reason: plan.reason ?? '',
          name: plan.name ?? '',
        },
        usage,
        false,
        checkPerm,
      );
      run.abort.signal.throwIfAborted();
      plan.agents = checked.agents;
      msg.status = 'done';
      delete plan.checkOnConfirm;
      this.applyPlan(conv, plan);
      this.markAnswered(conv, msg, 'confirm');
      run.answerNext = true;
    } catch (err) {
      if (!run.abort.signal.aborted) {
        plan.status = 'failed';
        plan.reason = (err as Error).message;
        delete plan.awaitingConfirmation;
        delete plan.checkOnConfirm;
      }
    } finally {
      msg.status = 'done';
      for (const p of msg.parts) if (p.type === 'tool' && p.status === 'running') p.status = 'error';
      msg.meta ??= {};
      msg.meta.durationMs = (msg.meta.durationMs ?? 0) + Date.now() - started;
      plan.usage.push(...usage);
      Object.assign(msg.meta, plan.usage.reduce(addUsage, {}));
      this.store.saveMessage(conv.id, msg, true);
      this.hub.emit(conv.id, { type: 'message', message: msg });
    }
  }

  /** The user accepts the lead agent's team design: it becomes the team, and answers the question. */
  confirmPlan(
    convId: string,
    messageId: string,
    applyRecommendations?: string[],
    connectionReady?: Partial<Record<RelayToolGroup, boolean>>,
  ): void {
    this.answerPlan(convId, messageId, 'confirm', applyRecommendations, connectionReady);
  }

  /**
   * The user declines the lead agent's team design: the current team stays, and answers the question.
   * Only when there is a team to keep (not for a conversation's first question).
   */
  declinePlan(convId: string, messageId: string): void {
    this.answerPlan(convId, messageId, 'decline');
  }

  private applyRecommendedIdsToPlan(
    plan: NonNullable<ChatMessage['plan']>,
    requestedIds: readonly string[],
    agentsToUpdate: AgentConfig[],
    connectionReady?: Partial<Record<RelayToolGroup, boolean>>,
    autoConfirm = false,
  ): { applied: string[]; needsSignIn: string[]; needsConnection: string[] } {
    const recs = plan.recommendedTools ?? [];
    if (!recs.length) return { applied: [], needsSignIn: [], needsConnection: [] };
    const disabledSet = new Set(this.settings.tools.disabledRecommendations());
    const validIds = [...new Set(requestedIds)].filter((id) => {
      const spec = recommendedToolById(id);
      const onPlan = recs.some((r) => r.id === id && !r.appliedAt);
      return canApplyPlanRecommendation(Boolean(spec), onPlan, disabledSet.has(id), !autoConfirm, autoConfirm);
    });
    if (!validIds.length) return { applied: [], needsSignIn: [], needsConnection: [] };
    const ready = connectionReady ?? this.settings.relayConnectionReady();
    const res = this.settings.tools.applyRecommendations({ itemIds: validIds, mode: 'on-demand' }, ready);
    const now = Date.now();
    const attached = [...(plan.attachedTools ?? [])];
    for (const id of res.applied) {
      const rec = recs.find((r) => r.id === id);
      if (!rec) continue;
      rec.appliedAt = now;
      delete rec.skipped;
      const resolved = this.settings.tools.resolveRecommendedToolKey(id, ready);
      if (!resolved?.usable) continue;
      const attachedMembers: string[] = [];
      for (const memberName of rec.members) {
        const agent = agentsToUpdate.find((a) => a.name.toLowerCase() === memberName.toLowerCase());
        if (!agent) continue;
        agent.tools = { ...(agent.tools ?? {}), [resolved.key]: true };
        attachedMembers.push(agent.name);
      }
      if (attachedMembers.length && !attached.some((a) => a.name === resolved.name)) {
        attached.push({ name: resolved.name, kind: rec.kind, members: attachedMembers });
      }
    }
    if (attached.length) plan.attachedTools = attached;
    return { applied: res.applied, needsSignIn: res.needsSignIn, needsConnection: res.needsConnection };
  }

  /** Apply one or more recommended tools from an already-confirmed (or auto-confirmed) plan card for future turns. */
  applyPlanRecommendations(
    convId: string,
    messageId: string,
    itemIds: string[],
    connectionReady?: Partial<Record<RelayToolGroup, boolean>>,
  ): { applied: string[]; needsSignIn: string[]; needsConnection: string[] } {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    const msg = conv.messages.find((m) => m.id === messageId);
    if (msg?.plan?.status !== 'ready') throw new HttpError(404, t().planNotFound);
    if (!msg.plan.confirmedAt || msg.plan.awaitingConfirmation || msg.plan.declinedAt) {
      throw new HttpError(409, t().planNotFound);
    }
    const result = this.applyRecommendedIdsToPlan(msg.plan, itemIds, conv.agents, connectionReady);
    // Keep plan.agents in sync too when showing the card.
    if (msg.plan.agents) {
      for (const a of conv.agents) {
        const planned = msg.plan.agents.find((p) => p.id === a.id || p.name.toLowerCase() === a.name.toLowerCase());
        if (planned && a.tools) planned.tools = { ...a.tools };
      }
    }
    this.store.saveMeta(conv);
    this.store.saveMessage(conv.id, msg, true);
    this.emitConversation(conv);
    this.hub.emit(conv.id, { type: 'message', message: msg });
    return result;
  }

  /** Dismiss a recommended tool on a plan card (and optionally disable it from future Auto Team recommendations). */
  dismissPlanRecommendation(convId: string, messageId: string, itemId: string, disableGlobally = false): void {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    const msg = conv.messages.find((m) => m.id === messageId);
    if (msg?.plan?.status !== 'ready') throw new HttpError(404, t().planNotFound);
    const rec: PlanRecommendedTool | undefined = msg.plan.recommendedTools?.find((r) => r.id === itemId);
    if (rec && !rec.appliedAt) rec.skipped = true;
    if (disableGlobally && recommendedToolById(itemId)) {
      this.settings.tools.setRecommendationDisabled(itemId, true);
    }
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  private answerPlan(
    convId: string,
    messageId: string,
    answer: 'confirm' | 'decline',
    applyRecommendations?: string[],
    connectionReady?: Partial<Record<RelayToolGroup, boolean>>,
  ): void {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    // The user's act, as their request reached the server (`userAct()`: refused here if a Stop of theirs came after it),
    // before anything else is asked.
    const act = this.userAct(convId);
    const msg = conv.messages.find((m) => m.id === messageId);
    if (msg?.plan?.status !== 'ready') throw new HttpError(404, t().planNotFound);
    if (!msg.plan.awaitingConfirmation) return; // answered already
    if (answer === 'decline' && conv.agents.length === 0) throw new HttpError(400, t().planNoCurrentTeam);
    // Not while something else holds the conversation: the team could not answer now.
    this.checkAvailable(convId, t().busy);
    if (answer === 'confirm' && msg.plan.agents?.length) {
      const paused = firstDisallowedPausedProvider(msg.plan.agents, (p) => this.isPaused(p));
      if (paused) throw new HttpError(409, t().memberPausedAssign(this.pausedLabel(paused)));
    }
    if (msg.plan.recommendedTools?.length) {
      if (answer === 'confirm' && applyRecommendations?.length) {
        this.applyRecommendedIdsToPlan(msg.plan, applyRecommendations, msg.plan.agents ?? [], connectionReady);
      }
      for (const rec of msg.plan.recommendedTools) {
        if (!rec.appliedAt) rec.skipped = true;
      }
    }
    if (answer === 'confirm' && msg.plan.checkOnConfirm) {
      this.startInBackground(conv, { checkPlan: msg, act });
      return;
    }
    if (answer === 'confirm') this.applyPlan(conv, msg.plan);
    this.markAnswered(conv, msg, answer);
    // The team answers the question now, with what the user wrote while it waited for confirmation.
    this.startConfirmed(conv, false, act);
  }

  /**
   * The team was set by hand (the team drawer: `members` when its members were sent, not only its
   * settings). A team set by hand is the user's decision too: it settles a design that was waiting
   * (the team set by hand is the one that answers). The design the team comes from now (that one, or
   * the latest one used) shows the team as the user set it, so its card names the members the
   * conversation has (`planFollowsTeam`). Returns whether a waiting design was settled (the caller
   * then lets the team answer, `startConfirmed`).
   */
  teamSetByHand(conv: Conversation, members: boolean, prevPermission?: Permission): boolean {
    if (members) this.dropLeftMembers(conv);
    if (!members && prevPermission) {
      const pending = pendingPlan(conv.messages);
      if (pending?.plan?.agents?.length) {
        const updated = applyConvPermissionToAgents(prevPermission, conv.settings.permission, pending.plan.agents);
        if (updated !== pending.plan.agents) {
          pending.plan.agents = updated;
          this.store.saveMessage(conv.id, pending, true);
          this.hub.emit(conv.id, { type: 'message', message: pending });
        }
      }
    }
    const waiting = members ? pendingPlan(conv.messages) : undefined;
    const msg = waiting ?? currentPlan(conv.messages);
    if (!msg) return false;
    const changed = planFollowsTeam(msg.plan!, conv);
    if (waiting) {
      this.markAnswered(conv, waiting, 'confirm');
      return true;
    }
    if (changed) {
      this.store.saveMessage(conv.id, msg, true);
      this.hub.emit(conv.id, { type: 'message', message: msg });
    }
    return false;
  }

  private markAnswered(conv: Conversation, msg: ChatMessage, answer: 'confirm' | 'decline'): void {
    delete msg.plan!.awaitingConfirmation;
    delete msg.plan!.checkOnConfirm;
    if (msg.plan!.recommendedTools?.length) {
      for (const rec of msg.plan!.recommendedTools) {
        if (!rec.appliedAt) rec.skipped = true;
      }
    }
    if (answer === 'confirm') msg.plan!.confirmedAt ??= Date.now();
    else msg.plan!.declinedAt = Date.now();
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  /** Save a team the lead agent designed or adapted as a user template. */
  savePlanAsPreset(convId: string, messageId: string, name?: string): TeamPreset {
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    const msg = conv.messages.find((m) => m.id === messageId);
    const plan = msg?.plan;
    if (!msg || plan?.status !== 'ready') throw new HttpError(404, t().planNotFound);
    if (!planSavable(plan) || !plan.agents?.length || !plan.settings) throw new HttpError(400, t().planNotSavable);
    // Saving again returns the template already saved from this plan.
    const saved = plan.savedPresetId && this.store.listPresets().find((p) => p.id === plan.savedPresetId);
    if (saved) return saved;
    const preset: TeamPreset = {
      id: `user-${randomUUID()}`,
      name: (name?.trim() || plan.name || plan.agents.map((a) => a.name).join(' · ')).slice(0, MAX_PRESET_NAME),
      description: plan.description,
      agents: plan.agents.map((a) => ({ ...a, id: randomUUID() })),
      settings: { ...plan.settings, permission: conv.settings.permission },
    };
    this.store.savePreset(preset);
    plan.savedPresetId = preset.id;
    this.store.saveMessage(conv.id, msg, true);
    this.hub.emit(conv.id, { type: 'message', message: msg });
    return preset;
  }

  /**
   * The user asks the lead agent to change the team they are editing in the team drawer (`input`: the
   * request, and the team as it stands in the drawer: the conversation's team or the lead's design
   * waiting for confirmation, maybe edited by hand already). The lead returns the whole team with that
   * change; nothing changes in the conversation, since the drawer shows the team until the user saves
   * it. A new request for the conversation stops one still running; so does `signal` (the drawer was
   * closed, or the user stopped it). A stopped one is still waited for (on delete and shutdown) until
   * its lead process has ended.
   */
  async reviseTeam(
    convId: string,
    input: { request?: unknown; agents?: unknown; settings?: unknown },
    signal?: AbortSignal,
  ): Promise<TeamRevision> {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    const request = typeof input.request === 'string' ? input.request.trim() : '';
    if (!request) throw new HttpError(400, t().reviseEmpty);
    if (request.length > REVISE_REQUEST_MAX) throw new HttpError(400, t().reviseTooLong(REVISE_REQUEST_MAX));
    // A team saved before the team limit was lowered may be larger: the lead may be asked to shrink it
    // (its answer is cut to the limit).
    const draftMax = Math.max(this.settings.limits().maxTeamAgents, conv.agents.length);
    const draft: TeamDraft = { agents: validateAgents(input.agents, draftMax), settings: teamSettings(input.settings, conv.settings) };
    // What the drawer says (maybe not saved yet), for the lead to read; it works in the saved folder.
    const place = draftPlace(input.settings, conv.settings);

    const running = this.revisions.get(convId) ?? new Set();
    for (const r of running) r.abort.abort();
    const abort = new AbortController();
    const stop = () => abort.abort();
    if (signal?.aborted) abort.abort();
    signal?.addEventListener('abort', stop, { once: true });
    const done = this.runRevision(conv, request, draft, place, abort.signal);
    const entry = { abort, done };
    running.add(entry);
    this.revisions.set(convId, running);
    void done
      .catch(() => undefined)
      .finally(() => {
        running.delete(entry);
        if (!running.size && this.revisions.get(convId) === running) this.revisions.delete(convId);
      });
    try {
      return await done;
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }

  private async runRevision(
    conv: Conversation,
    request: string,
    draft: TeamDraft,
    place: Pick<Conversation['settings'], 'permission' | 'cwd' | 'extraCwds'>,
    signal: AbortSignal,
  ): Promise<TeamRevision> {
    const lead = this.settings.leadFor('design');
    if (this.isPaused(lead.provider)) {
      throw new HttpError(409, t().leadPaused(this.pausedLabel(lead.provider)));
    }
    const started = Date.now();
    const stopped = () => new HttpError(409, t().reviseStopped);
    const waiting = pendingPlan(conv.messages)?.plan;
    const scheduleRevision = Boolean(waiting?.forSchedule);
    const reviseEditAllowed =
      place.permission !== 'full' ||
      !scheduleRevision ||
      relayFolderRefusal({ ...conv.settings, ...place, permission: 'edit' }, agentFolderOptions(this.settings)) === undefined;
    const revisePerm = effectiveTurnPermission(place.permission, scheduleRevision, reviseEditAllowed, false);
    let reply = '';
    let result: RunResult;
    let ctx: PlannerContext;
    try {
      // The folder the team will work in: the drawer's, saved or not.
      const rawCtx = await this.planner.context(place.cwd, place.extraCwds, false, revisePerm);
      const liveLimits = this.settings.limits();
      ctx = {
        ...rawCtx,
        maxTeamAgents: rawCtx.maxTeamAgents ?? liveLimits.maxTeamAgents,
        maxAutoTeamAgents: rawCtx.maxAutoTeamAgents ?? liveLimits.maxAutoTeamAgents,
      };
      if (signal.aborted) throw stopped();
      const budgets = this.budgetStatusesFor(conv);
      const leadModel = await this.modelFor(lead.provider, lead.model, lead.account);
      const leadEffort = await this.effortFor(lead.provider, leadModel, lead.effort, lead.account);
      const leadRunner = runnerFor(lead.provider, this.settings.customAcp);
      if (!leadRunner) throw new AgentRunError(t().unknownProvider(lead.provider));
      result = await this.withProviderAbort(lead.provider, signal, (reviseSignal, pauseAbort) =>
        leadRunner
          .run({
            bin: this.settings.bin(lead.provider),
            env: this.settings.env(lead.provider, lead.account),
            backends: this.settings.backendsFor(lead.provider),
            ...this.settings.leadRunNative(lead, 'design'),
            sandboxTerminal: this.settings.sandboxTerminal(lead.provider),
            prompt: buildRevisePrompt(request, draft, { ...place, permission: revisePerm }, ctx, {
              history: historyForLead(conv.messages),
              pending: waiting ? (waiting.forSchedule ? 'schedule' : 'question') : undefined,
              // Shown while it is on, or when the waiting design is for it.
              schedule:
                conv.schedule && (conv.schedule.enabled || waiting?.forSchedule)
                  ? { text: conv.schedule.text, on: conv.schedule.enabled }
                  : undefined,
              // Told only when the drawer names another folder (not the same one spelled another way).
              savedCwd: sameFolder(place.cwd, conv.settings.cwd) ? undefined : conv.settings.cwd,
              ...(budgets.length ? { budgets } : {}),
            }),
            systemPrompt: REVISER_BRIEFING,
            outputSchema: revisionSchema(ctx.available),
            cwd: conv.settings.cwd,
            stateKey: stateKeys.revise(conv.id),
            permission: 'read-only',
            timeoutMs: liveLimits.turnTimeoutMinutes * 60_000,
            model: leadModel,
            effort: leadEffort,
            signal: reviseSignal,
            onEvent: (e) => {
              if (e.type === 'text') reply += e.text;
              else if (e.type === 'text_end') reply += '\n';
            },
          })
          .catch((err: unknown) => {
            if (pauseAbort.signal.aborted && !signal.aborted) {
              throw new HttpError(409, t().leadPaused(this.pausedLabel(lead.provider)));
            }
            throw err;
          }),
      );
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (signal.aborted) throw stopped();
      console.warn('[orchestrator] team revision failed:', (err as Error).message);
      throw new HttpError(503, t().reviseFailed((err as Error).message));
    }
    // The lead agent's session belongs to this conversation too.
    if (result.sessionId) this.linkSession(conv, lead.provider, result.sessionId);
    if (signal.aborted) throw stopped();
    try {
      const revised = decideRevision(leadReply(reply, result.structured), draft, ctx, lead, revisePerm);
      return {
        ...revised,
        meta: {
          durationMs: Date.now() - started,
          costUsd: result.costUsd,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
        },
      };
    } catch (err) {
      throw new HttpError(503, t().reviseFailed((err as Error).message));
    }
  }

  /** Stop keeping the commits of dropped messages that no remaining message links to. */
  private async forgetChanges(conv: Conversation, dropped: ChatMessage[]): Promise<void> {
    const inUse = new Set(conv.messages.flatMap((m) => (m.changes ?? []).flatMap((c) => [c.base, c.head])));
    const byRoot = new Map<string, string[]>();
    for (const m of dropped) {
      for (const c of m.changes ?? []) {
        const commits = [c.base, c.head].filter((commit) => !inUse.has(commit));
        byRoot.set(c.root, [...(byRoot.get(c.root) ?? []), ...commits]);
      }
    }
    for (const [root, commits] of byRoot) await forgetCommits(root, conv.id, commits);
  }

  /** Remove a conversation's worktrees and branches, and the snapshot refs it kept (before deleting it). */
  async cleanupWorktrees(conv: Conversation): Promise<void> {
    const worktrees = Object.values(conv.worktrees).flat();
    for (const wt of worktrees) {
      await removeWorktree(wt.root, wt.path, wt.branch).catch((err) =>
        console.warn('[orchestrator] worktree cleanup failed:', (err as Error).message),
      );
    }
    rmSync(join(DATA_DIR, 'worktrees', conv.id), { recursive: true, force: true });
    removeAttachments(conv.id);
    const cwdRoots = await Promise.all(cwdsOf(conv.settings).map((cwd) => repoRoot(cwd).catch(() => null)));
    const roots = new Set([
      ...worktrees.map((w) => w.root),
      ...conv.messages.flatMap((m) => (m.changes ?? []).map((c) => c.root)),
      ...cwdRoots.filter((r): r is string => Boolean(r)),
    ]);
    for (const root of roots) {
      await dropKeptCommits(root, conv.id).catch((err) =>
        console.warn('[orchestrator] snapshot ref cleanup failed:', (err as Error).message),
      );
    }
  }

  // -------------------------------------------------------------------------

  /**
   * A run: the lead agent's team design (auto team), or the team's turns followed, with lead review,
   * by the lead agent's review of what the team said (`reviewsNow`).
   */
  private async execute(conv: Conversation, posted: ChatMessage[], run: Run, only?: AgentConfig[], resume?: Schedule): Promise<void> {
    if (run.designs) {
      // The lead agent designs the team for the question, and that is all this run does. Once the
      // team is confirmed (or needs no confirmation), a run of its own answers the question.
      if (run.checkPlan) await this.checkConfirmedTeam(conv, run, run.checkPlan);
      else await this.designTeam(conv, run);
      return;
    }
    if (run.reviewOnly) {
      // The user asked for the round's review again, from the card of one that failed or was skipped: the
      // review alone, whatever the pre-filter would say, and whether lead review is on now or not.
      if (run.abort.signal.aborted || this.closing || this.deleting.has(conv.id) || this.store.get(conv.id) !== conv) return;
      // Its card must still end the chat, and nothing wait, by the route's own rule (`mayReviewAgain()`; this run is
      // what the chat is busy with): a message sent while this run was set up goes first, its run's review reading
      // these replies too, and the card stays for later.
      const card = conv.messages.at(-1);
      const may = mayReviewAgain({
        busy: false,
        paused: Boolean(conv.pause),
        queued: Boolean(conv.queue?.length),
        unfinished: unfinishedReview(card?.review),
        last: card?.id === run.reviewOnly,
      });
      if (!card || !may) return;
      if (!hasNewReplies(conv.messages.slice(0, -1))) return;
      run.reviewing = true;
      await this.reviewReplies(conv, run, card);
      return;
    }
    // Reuse the schedule precomputed atomically with `createRun()` when present (skipping a second
    // transaction for `{ starting: true }`), else compute and checkpoint it now (e.g. restarted runs).
    let s: Schedule;
    if (run.precomputedSchedule) {
      s = run.precomputedSchedule;
      delete run.precomputedSchedule;
    } else {
      this.assignSkillsFor(conv, run);
      s = this.turnSchedule(conv, posted, run, only, resume);
      if (!run.cutOff) this.checkpoint(conv, run, s, startPlace(conv.settings.mode, s), { starting: true });
    }
    // Before the checks, which look in the team's own worktrees when it works there.
    if (run.ws.team) await this.prepareTeamWorktrees(conv, rootsOf(run.ws));
    else if (run.dropTeamWorktrees) {
      await this.dropTeamWorktrees(conv).catch((err) =>
        console.warn("[orchestrator] could not remove the team's worktrees:", (err as Error).message),
      );
    }
    await this.startChecks(conv, run);
    this.enterPhase(run, 'turns');
    await this.teamTurns(conv, posted, run, s);
    // The turns are over (or stopped, or waiting for the user's answer): nothing to carry on after a restart, unless
    // the server stopping cut them off.
    if (!this.closing) this.clearCheckpoint(run);
    // Before the review, and while the folders are still locked: the review reads the result too.
    this.enterPhase(run, 'checks');
    await this.finishChecks(conv, run);
    // The team checks did not pass and fix themselves: the run's end starts the fix (`startAutoFix()`).
    if (run.autoFixNext) this.enterPhase(run, 'auto_fix');
    if (!this.reviewsNow(conv, run)) return;
    this.enterPhase(run, 'lead_review');
    const reviewMat = reviewMaterial(conv.messages);
    const reviewTarget = reviewMat.replies.findLast((m) => m.usageQuestionId === run.usageQuestionId) ?? reviewMat.replies.at(-1);
    const reviewSkip = await decideLeadReviewNeeded(
      this.settings.decisionModel(),
      {
        replies: reviewMat.replies.map((m) => {
          const author = m.author;
          return {
            author: author.kind === 'agent' ? (this.agentById(conv, author.agentId)?.name ?? m.agentName ?? author.agentId) : author.kind,
            text: textOf(m),
            changedFiles: (m.changes ?? []).flatMap((c) => c.files.map((f) => f.path)),
          };
        }),
        hasFailedChecks: conv.messages.slice(reviewStart(conv.messages)).some((m) => Boolean(m.checks && m.checks.status !== 'passed')),
      },
      run.abort.signal,
      undefined,
      (trace) => this.recordDecision(conv, reviewTarget, trace),
    );
    // Skipped: a card says so, with a way to have it reviewed all the same (`reviewAgain()`).
    if (reviewSkip === 'skip') return this.skippedReview(conv, run);
    run.reviewing = true;
    // The review writes nothing: other conversations may write in these folders meanwhile.
    if (run.lockRoots) {
      this.unlockDirs(run.lockRoots, conv.id);
      run.lockRoots = undefined;
    }
    await this.reviewReplies(conv, run);
  }

  /** The card of a review the decision model's pre-filter skipped, for the replies the review would have read. */
  private skippedReview(conv: Conversation, run: Run): void {
    if (run.abort.signal.aborted || this.deleting.has(conv.id) || this.store.get(conv.id) !== conv) return;
    const material = reviewMaterial(conv.messages);
    if (!material.replies.length) return;
    const msg: ChatMessage = {
      id: randomUUID(),
      author: { kind: 'system' },
      createdAt: Date.now(),
      parts: [],
      status: 'done',
      usageQuestionId: run.usageQuestionId,
      review: {
        status: 'skipped',
        lead: leadRecord(this.settings.lead),
        replyIds: material.replies.map((m) => m.id),
        ...(material.fromId ? { fromId: material.fromId } : {}),
      },
    };
    conv.messages.push(msg);
    this.hub.emit(conv.id, { type: 'message', message: msg });
    this.store.saveMessage(conv.id, msg, true);
  }

  /**
   * The user asks for the lead review again, from the card of the review that failed or was skipped, which ends
   * the chat: a run of the review alone reads the same replies, and the card turns back to reviewing in its place
   * (`StartOptions.reviewOnly`). Stopped, the card is as it was.
   */
  async reviewAgain(convId: string, messageId: string): Promise<void> {
    // The user's act, as their request reached the server (`userAct()`: refused here if a Stop of theirs came after it).
    const act = this.userAct(convId);
    // The lead member reviews alone: a chat with no team (its lead member's skill answered) may have it too.
    const conv = this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);
    this.checkAvailable(convId, t().busy);
    const target = conv.messages.find((m) => m.id === messageId);
    if (!target?.review) throw new HttpError(404, t().messageNotFound);
    const may = mayReviewAgain({
      busy: this.isBusy(convId),
      paused: Boolean(conv.pause),
      queued: Boolean(conv.queue?.length),
      unfinished: unfinishedReview(target.review),
      last: conv.messages.at(-1) === target,
    });
    if (!may) throw new HttpError(409, t().reviewAgainNotNow);
    // The card turns back to reviewing in place: nothing else of the chat changes, not the members' sessions nor
    // their results waiting to be applied.
    await this.start(conv, '', {
      act,
      reviewOnly: messageId,
      keepTeam: true,
      ...(target.usageQuestionId ? { usageQuestionId: target.usageQuestionId } : {}),
    });
  }

  /**
   * Whether the lead agent reviews the team's replies at the end of this run (lead review): the team
   * answered something new since the last review, and is done for now — not stopped, not waiting for
   * the user's answer to a question, and no message waiting for a run of its own after this one (the
   * review comes after that run, and reads both).
   */
  private reviewsNow(conv: Conversation, run: Run): boolean {
    if (!conv.settings.leadReview || run.abort.signal.aborted || this.closing) return false;
    if (this.deleting.has(conv.id) || this.store.get(conv.id) !== conv) return false;
    if (conv.pause || conv.queue?.length) return false;
    if (this.checkBudgetHit(conv, { scheduleSourceId: run.unattended, autonomous: this.isAutonomousRun(run) })) return false;
    return hasNewReplies(conv.messages);
  }

  /**
   * The team's turns for the user's `posted` messages (none for Continue / retry). Messages sent while
   * it runs are delivered before the next turn of an agent they are for (`deliverQueued`). A reply that
   * asks the user something stops the run there (`pauseFor`); `resume` picks it up once they replied.
   */
  /**
   * Who speaks in the run's turns, and how (`execute()`): from where the run stood (`resume`: after the user's answer, or
   * a restart) or, for a new one, from what it answers (`schedule()`).
   */
  private turnSchedule(conv: Conversation, posted: ChatMessage[], run: Run, only?: AgentConfig[], resume?: Schedule): Schedule {
    const skilled = this.skilledToStart(conv, run);
    if (!resume) return this.schedule(conv, posted, only, skilled);
    // Resumed after the user's answer: in relay mode the handoffs count afresh, and still reach each member given a
    // skill whose turn is to come (`relayHops()`), as at the run's start.
    if (!resume.first.length || conv.settings.mode !== 'relay' || run.direct) return resume;
    return {
      ...resume,
      hopsLeft: relayHops(
        resume.hopsLeft,
        resume.first.map((f) => f.agent),
        skilled,
      ),
    };
  }

  /**
   * The run's phase in its record (`DurableRunStore.setPhase()`) while it goes on: never once it was stopped or Harness
   * Relay is stopping, so that a restart reads what the stop cut off (`cutOffKind()`), not a phase the run went through
   * after it.
   */
  private enterPhase(run: Run, phase: DurableRunPhase): void {
    if (run.abort.signal.aborted || this.closing) return;
    this.store.durable.setPhase(run.durableRunId, phase);
  }

  private async teamTurns(conv: Conversation, posted: ChatMessage[], run: Run, s: Schedule): Promise<void> {
    const { mode, maxHops } = conv.settings;
    const aborted = () => run.abort.signal.aborted;
    const spoke = (m: ChatMessage) => m.status === 'done' && !m.passed;
    const ids = (agents: AgentConfig[]) => agents.map((a) => a.id);
    /** The user's reply answers this agent's question (it is told on this turn only). */
    const answered = (a: AgentConfig) => s.answering.delete(a.id);
    /** After an answer to one of several agents that wait: the team waits again, for them and any that asked now. */
    const waitAgain = (waiting: RunPause, asked: AgentConfig[]) =>
      this.pauseFor(conv, { ...waiting, askers: [...new Set([...waiting.askers, ...ids(asked)])] }, run);

    if (!s.first.length && !s.participants.length) {
      if (conv.agents.length && conv.agents.every((a) => this.isPaused(a.provider))) {
        this.systemNote(conv, t().allMembersPaused);
      } else if (conv.agents.some((a) => this.isPaused(a.provider))) {
        const pausedMentioned = [
          ...new Set(
            posted
              .flatMap((m) => parseMentions(textOf(m), conv.agents))
              .filter((a) => this.isPaused(a.provider))
              .map((a) => `@${a.name}`),
          ),
        ];
        if (pausedMentioned.length) {
          this.systemNote(conv, t().memberPausedSkippedNote(pausedMentioned.join(', ')));
        }
      }
      return;
    }

    if (mode === 'relay') {
      const queue = s.first.filter((q) => memberCanSpeak(this.isPaused(q.agent.provider)));
      let hopsLeft = s.hopsLeft;
      while (queue.length && !aborted()) {
        const budgetHit = this.checkBudgetHit(conv, { scheduleSourceId: run.unattended, autonomous: this.isAutonomousRun(run) });
        if (budgetHit) {
          this.handleBudgetExceeded(conv, budgetHit, run.durableRunId);
          break;
        }
        if (hopsLeft <= 0) {
          // The run's own limit: the team's, or more for the members given a skill (`relayHops()`). The chat
          // waits for the user then (`handBack()`).
          this.handBack(conv, 'relay', t().relayLimit(Math.max(maxHops, s.hopsLeft)));
          break;
        }
        const { agent, handedBy } = queue.shift()!;
        if (!memberCanSpeak(this.isPaused(agent.provider))) continue;
        const relayStand = (active: { agent: AgentConfig; handedBy?: string }[], left: number) => ({
          mode,
          active: active.map((q) => q.agent.id),
          ...(active[0]?.handedBy ? { handedBy: { [active[0].agent.id]: active[0].handedBy } } : {}),
          rest: queue.map((q) => ({ agentId: q.agent.id, ...(q.handedBy ? { handedBy: q.handedBy } : {}) })),
          participants: [],
          round: 1,
          rounds: 1,
          hopsLeft: left,
        });
        // Deliver waiting messages before checkpointing so any mid-run unattended upgrade is persisted on `cp.resume`.
        if (this.deliverBefore(conv, run, [agent])) {
          const upgradedHit = this.checkBudgetHit(conv, { scheduleSourceId: run.unattended, autonomous: this.isAutonomousRun(run) });
          if (upgradedHit) {
            this.handleBudgetExceeded(conv, upgradedHit, run.durableRunId);
            break;
          }
        }
        // Where the relay stands, its handoff for this turn still to make, should Harness Relay stop meanwhile.
        this.checkpoint(conv, run, s, relayStand([{ agent, handedBy }], hopsLeft));
        hopsLeft--;
        const msg = await this.turn(conv, agent, run, { mode, round: 1, rounds: 1, handedBy, hopsLeft, answered: answered(agent) });
        await run.checks?.checkpoint(agent.name);
        if (relayHandsOff(spoke(msg), run.followUp !== undefined, Boolean(run.direct))) {
          for (const next of activeSpeakers(parseMentions(textOf(msg), conv.agents, agent.id), (p) => this.isPaused(p))) {
            if (!queue.some((q) => q.agent.id === next.id)) queue.push({ agent: next, handedBy: agent.name });
          }
        }
        // Its turn over, with the teammates it handed to: a stop now loses neither.
        this.checkpoint(conv, run, s, relayStand([], hopsLeft));
        // A reply that asks the user (a question, steps, a secret) and hands off too: the teammates it
        // named wait with the rest of the queue, and speak once it has had the user's answer.
        if (msg.asked) {
          const rest = queue.map((q) => ({ agentId: q.agent.id, handedBy: q.handedBy }));
          this.pauseFor(conv, { mode, askers: [agent.id], rest, participants: [], round: 1, rounds: 1 }, run);
          return;
        }
      }
      return;
    }

    if (mode === 'parallel' && run.ws.isolated) await this.prepareWorktrees(conv, s.participants, rootsOf(run.ws));

    let prevRoundMsgs: ChatMessage[] = [];
    for (let round = s.round; round <= s.rounds && !aborted(); round++) {
      if (round >= 2 && prevRoundMsgs.length && !conv.queue?.length) {
        const question =
          posted.map(textOf).filter(Boolean).join('\n\n') ||
          textOf(conv.messages.findLast((m) => m.author.kind === 'user') ?? ({ parts: [] } as unknown as ChatMessage));
        const roundTarget = prevRoundMsgs.at(-1);
        const roundDecision = await decideRoundContinue(
          this.settings.decisionModel(),
          {
            question,
            round,
            rounds: s.rounds,
            agents: s.participants,
            lastRoundReplies: prevRoundMsgs.filter(spoke).map((m) => {
              const author = m.author;
              return {
                name: author.kind === 'agent' ? (this.agentById(conv, author.agentId)?.name ?? m.agentName ?? author.agentId) : author.kind,
                text: textOf(m),
              };
            }),
          },
          run.abort.signal,
          undefined,
          (trace) => this.recordDecision(conv, roundTarget, trace),
        );
        if (roundDecision === 'stop') break;
      }
      const speakers = activeSpeakers(round === s.round ? s.first.map((f) => f.agent) : s.participants, (p) => this.isPaused(p));
      const info = (a: AgentConfig): TurnInfo => ({ mode, round, rounds: s.rounds, answered: answered(a) });
      const pause = (askers: AgentConfig[], rest: AgentConfig[]) =>
        this.pauseFor(
          conv,
          {
            mode,
            askers: ids(askers),
            rest: rest.map((a) => ({ agentId: a.id })),
            participants: ids(s.participants),
            round,
            rounds: s.rounds,
          },
          run,
        );
      const msgs: ChatMessage[] = [];
      if (mode === 'parallel') {
        // Nobody speaks this round when the user let the team go on without answering: on to the next. Never in a run
        // that answers one member: a restart that finds that member's turn done ends it there (`restartSchedule()`).
        if (!speakers.length) continue;
        const budgetHit = this.checkBudgetHit(conv, { scheduleSourceId: run.unattended, autonomous: this.isAutonomousRun(run) });
        if (budgetHit) {
          this.handleBudgetExceeded(conv, budgetHit, run.durableRunId);
          return;
        }
        // The round's turns run side by side: they all see what was sent before it starts.
        if (this.deliverBefore(conv, run, speakers)) {
          const upgradedHit = this.checkBudgetHit(conv, { scheduleSourceId: run.unattended, autonomous: this.isAutonomousRun(run) });
          if (upgradedHit) {
            this.handleBudgetExceeded(conv, upgradedHit, run.durableRunId);
            return;
          }
        }
        this.checkpoint(conv, run, s, {
          mode,
          active: ids(speakers),
          rest: [],
          participants: ids(s.participants),
          round,
          rounds: s.rounds,
        });
        // A message steered into the round goes into all of its turns, or into none (`steerTargets`).
        run.round = ids(speakers);
        // Every turn settles before the run can end, even when one of them fails.
        const settled = await Promise.allSettled(speakers.map((a) => this.turn(conv, a, run, info(a))));
        run.round = undefined;
        const failed = settled.find((r) => r.status === 'rejected');
        if (failed) throw failed.reason;
        // Side by side, a change cannot be put down to one of them.
        await run.checks?.checkpoint(undefined);
        msgs.push(...settled.map((r) => (r as PromiseFulfilledResult<ChatMessage>).value));
        // The others answered already; the ones that asked answer again once the user replied.
        const askers = speakers.filter((_, i) => msgs[i]!.asked);
        if (askers.length && !s.waiting) return pause(askers, []);
      } else {
        for (const [i, a] of speakers.entries()) {
          if (aborted()) break;
          if (!memberCanSpeak(this.isPaused(a.provider))) continue;
          const budgetHit = this.checkBudgetHit(conv, { scheduleSourceId: run.unattended, autonomous: this.isAutonomousRun(run) });
          if (budgetHit) {
            this.handleBudgetExceeded(conv, budgetHit, run.durableRunId);
            return;
          }
          // Deliver waiting messages before checkpointing so any mid-run unattended upgrade is persisted on `cp.resume`.
          if (this.deliverBefore(conv, run, [a])) {
            const upgradedHit = this.checkBudgetHit(conv, { scheduleSourceId: run.unattended, autonomous: this.isAutonomousRun(run) });
            if (upgradedHit) {
              this.handleBudgetExceeded(conv, upgradedHit, run.durableRunId);
              return;
            }
          }
          this.checkpoint(conv, run, s, {
            mode,
            active: [a.id],
            rest: speakers.slice(i + 1).map((r) => ({ agentId: r.id })),
            participants: ids(s.participants),
            round,
            rounds: s.rounds,
          });
          const msg = await this.turn(conv, a, run, info(a));
          await run.checks?.checkpoint(a.name);
          msgs.push(msg);
          if (msg.asked && !s.waiting) return pause([a], speakers.slice(i + 1));
        }
      }
      // A run that answers one of several members that wait (`waiting`) never goes past its round, whatever spoke in
      // it: the team waits again, for the others and for any that asked now.
      if (s.waiting)
        return waitAgain(
          s.waiting,
          speakers.filter((_, i) => msgs[i]?.asked),
        );
      if (msgs.length && !msgs.some(spoke)) break; // everyone passed: the discussion has converged
      prevRoundMsgs = msgs;
    }
  }

  /**
   * Post the waiting messages for these speakers before their turn (`deliverQueued`). One the user
   * wrote means they are here: the run asks for approvals again, even if a schedule started it. A run that answers a
   * message of its own takes none: a fix of the team checks, and a turn taken again after a usage limit reset (it
   * answers what its failed reply answered, `StartOptions.madeUp`); what waits goes once it ends (`afterRunEnd()`).
   */
  private deliverBefore(conv: Conversation, run: Run, recipients: AgentConfig[]): boolean {
    if (!takesWaitingMessages(ownMessage(run))) return false;
    const delivered = this.deliverQueued(conv, { recipients, scheduledOnly: run.scheduledQueueOnly });
    let upgraded = false;
    if (delivered.some(byUser)) {
      this.noteHumanInteraction(conv);
      run.refuseApprovals = false;
      run.unattended = undefined;
      run.autonomous = undefined;
      run.projectWake = undefined;
      run.watchedJobWake = undefined;
      // What the lead agent approved before it is reviewed again in its light ("Approve for me").
      run.reviewed = undefined;
      this.store.durable.patchCheckpoint(run.durableRunId, { unattendedEnd: null });
    } else if (this.isAutonomousRun(run) && delivered.length) {
      const automation = delivered.find((m) => m.scheduled || m.job?.automation);
      if (automation && !run.unattended) {
        run.unattended = automation.scheduled ? conv.id : automation.job!.automation!;
        run.watchedJobWake = undefined;
        run.projectWake = undefined;
        upgraded = true;
      }
      if (delivered.some((m) => (m.scheduled && conv.schedule?.approvals !== 'ask') || Boolean(m.job?.unattended))) {
        if (!run.refuseApprovals) upgraded = true;
        run.refuseApprovals = true;
        run.watchedJobWake = undefined;
        run.projectWake = undefined;
      }
      const nextUnattended = this.unattendedProvenance(conv, run);
      if (nextUnattended) this.store.durable.patchCheckpoint(run.durableRunId, { unattendedEnd: nextUnattended });
    }
    // A tracking schedule's message that waited in the queue joins this run: the goal is reported on at the run's end
    // (`trackedRunEnded()`), but the run stays the one it was (the user's, say), carried on after a restart where its
    // turns stood: its schedule does not try it again (`retries`), nor send its message again over it. Kept in the
    // run's record, so that the run carried on after a restart still reports on the goal (`carryOnRun()`).
    if (!run.tracking) {
      const tracked = delivered.find((m) => m.tracked)?.tracked;
      if (tracked) {
        run.tracking = { ...tracked, retries: false, from: conv.messages.length };
        this.store.durable.patchCheckpoint(run.durableRunId, { tracking: { ...tracked, retries: false } });
      }
    }
    return upgraded;
  }

  /**
   * Who speaks in a run the user's `posted` messages (or Continue, or a retry of `only`) start. Each member the
   * question's several skills are for that has not answered it yet (`skilled`, `skilledToStart()`) takes part as an
   * @mentioned one does: with the members a message @mentions (an automation's text may), never left out
   * (`relayStarters()`). In relay mode those start, else the leader; `only` start, every one of them (a retry's one
   * member, the members whose turns put off until a usage limit reset are taken again together). A relay run whose
   * starters include such members, or are `only`, has handoffs enough for each of them to get its turn however few the
   * team's `maxHops` are (`relayHops()`).
   */
  private schedule(conv: Conversation, posted: ChatMessage[], only?: AgentConfig[], skilled: AgentConfig[] = []): Schedule {
    const active = (list: readonly AgentConfig[]) => activeSpeakers(list, (p) => this.isPaused(p));
    const activeOnly = only ? active(only) : undefined;
    const activeSkilled = active(skilled);
    const activeAgents = active(conv.agents);
    const rawMentioned = only ? undefined : mentionsOf(posted, conv.agents);
    const explicitlyTargeted = Boolean(only || rawMentioned?.length);
    const mentioned = activeOnly ?? active(rawMentioned ?? []);
    const extra = !activeOnly ? activeSkilled.filter((a) => !activeAgents.some((m) => m.id === a.id)) : [];
    const pool = extra.length ? [...extra, ...activeAgents] : activeAgents;
    const named = activeOnly ?? (mentioned.length ? relayStarters(pool, mentioned, activeSkilled) : []);
    const participants = explicitlyTargeted ? named : pool;
    const relay = conv.settings.mode === 'relay';
    const first = !relay
      ? participants
      : activeOnly
        ? activeOnly
        : explicitlyTargeted
          ? mentioned.length || activeSkilled.length
            ? relayStarters(pool, mentioned, activeSkilled)
            : []
          : relayStarters(pool, [], activeSkilled);
    return {
      participants,
      round: 1,
      rounds: only ? 1 : conv.settings.rounds,
      first: first.map((agent) => ({ agent })),
      hopsLeft: relay ? relayHops(conv.settings.maxHops, first, activeOnly ?? activeSkilled) : conv.settings.maxHops,
      answering: new Set(),
    };
  }

  /**
   * Where the team's turns stand now (`RunResume`), with what the run may do: written in the run's record before each
   * turn (and after a relay turn, with its handoffs), so that Harness Relay stopping, or a usage limit, cuts nothing off
   * for good. None for a tracking schedule's run its schedule counts on (it tries it again by itself, `retry_tracked`),
   * nor for one that designs the team, nor once the server is stopping (what it stood at then is what carries on).
   */
  private buildResumeCheckpoint(
    _conv: Conversation,
    run: Run,
    s: Schedule,
    at: Pick<RunResume, 'mode' | 'active' | 'rest' | 'handedBy' | 'participants' | 'round' | 'rounds' | 'hopsLeft'>,
  ): RunResume {
    return {
      ...at,
      // Whom the user's answer is for, and whether the chat waits for the others meanwhile: as the schedule has it.
      ...(s.answering.size ? { answering: [...s.answering] } : {}),
      ...(s.waiting ? { answersOne: true as const } : {}),
      ...(run.followUp !== undefined ? { followUp: true } : {}),
      ...(run.direct ? { direct: true } : {}),
      ...(run.refuseApprovals ? { refuseApprovals: true } : {}),
      ...(run.unattended ? { unattended: run.unattended } : {}),
      ...(this.isAutonomousRun(run) ? { autonomous: true } : {}),
      ...(run.projectWake && !this.isUnattendedRun(run) ? { projectWake: true } : {}),
      ...(run.watchedJobWake && !this.isUnattendedRun(run) ? { watchedJobWake: true } : {}),
      ...(run.externalBot ? { externalBot: true } : {}),
      ...(run.forcedReadOnly ? { forcedReadOnly: true } : {}),
      ...(run.scheduledQueueOnly ? { scheduledQueueOnly: true } : {}),
      ...(run.fixChecks ? { fixChecks: run.fixChecks } : {}),
      ...(run.autoFix ? { autoFix: run.autoFix } : {}),
      ...(run.usageQuestionId ? { question: run.usageQuestionId } : {}),
      lang: currentLang(),
      at: Date.now(),
    };
  }

  private checkpoint(
    conv: Conversation,
    run: Run,
    s: Schedule,
    at: Pick<RunResume, 'mode' | 'active' | 'rest' | 'handedBy' | 'participants' | 'round' | 'rounds' | 'hopsLeft'>,
    opts: { starting?: true } = {},
  ): void {
    if (run.tracking?.retries || run.designs || this.closing || this.deleting.has(conv.id)) return;
    this.store.durable.patchCheckpoint(run.durableRunId, {
      // A turn of it begins (not where its turns start, written before it is set up: `startPlace()`): a restart that
      // ends the run settles what started it with it (`signalAtRestart()`).
      ...(opts.starting ? {} : { began: true }),
      resume: this.buildResumeCheckpoint(conv, run, s, at),
    });
  }

  private clearCheckpoint(run: Run): void {
    this.store.durable.patchCheckpoint(run.durableRunId, { resume: null });
  }

  /**
   * Who speaks when a run a stop cut off carries on: the members it cut off first (not one that finished its turn
   * since the record was written, nor one whose turn failed: as without the stop), then those still to speak, in the
   * round it stood at; later rounds with its participants. None when nobody is left. `cutOff`: the members whose turn
   * the stop cut off, each told so on its next turn (never one that had finished it). The members the user's answer is
   * for are told so still, and a run that answers one of several that wait leaves the chat waiting for the others
   * (`RunResume.answersOne`), then waits for them again: it never goes past its round, so none when nobody is left in
   * it (the chat waits for the others). None too for a record in a shape this server cannot read (an older or newer
   * one's).
   */
  private restartSchedule(conv: Conversation, r: RunResume): { schedule: Schedule; cutOff: string[] } | undefined {
    if (!resumeReadable(r)) return undefined;
    const byId = (id: string) => {
      const a = this.agentById(conv, id);
      return a && memberCanSpeak(this.isPaused(a.provider)) ? a : undefined;
    };
    const answered = (id: string) =>
      conv.messages.some((m) => m.author.kind === 'agent' && m.author.agentId === id && m.createdAt >= r.at && m.status !== 'aborted');
    const cutOff = r.active.filter((id) => !answered(id) && byId(id));
    const first = [...cutOff.map((agentId) => ({ agentId, handedBy: r.handedBy?.[agentId] })), ...r.rest].flatMap((f) => {
      const agent = byId(f.agentId);
      return agent ? [{ agent, ...(f.handedBy ? { handedBy: f.handedBy } : {}) }] : [];
    });
    if (!first.length && (r.mode === 'relay' || r.round >= r.rounds || r.answersOne)) return undefined;
    const participants = r.participants.flatMap((id) => byId(id) ?? []);
    return {
      schedule: {
        participants: participants.length ? participants : conv.agents,
        round: r.round,
        rounds: r.rounds,
        first,
        hopsLeft: r.hopsLeft ?? conv.settings.maxHops,
        answering: new Set((r.answering ?? []).filter((id) => byId(id))),
        ...(r.answersOne && conv.pause ? { waiting: conv.pause } : {}),
      },
      cutOff,
    };
  }

  /**
   * At startup, before the scheduler's first look: every run Harness Relay stopping cut off (its record still
   * `running`), whatever started it, goes the way `recoveryStep()` says (`src/shared/durable.ts`, proved in
   * `bend/durable.bend`). A tracking schedule's run is tried again by its schedule; a team taking turns carries on while
   * `restartResumes` allows (counted before it starts, so a stop meanwhile counts too), else a note says to Continue:
   * the members cut off speak again first, in their sessions after a shutdown (no CLI of theirs is left running) and
   * in fresh ones after a crash (one may be), then those still to speak; the step a run's end
   * was about to take is taken; anything else is over. Each is decided before anything is awaited, so that what goes
   * back to its schedule is there before the scheduler's first look (`index.ts` starts it right after calling this);
   * the runs that carry on are then set up all at once, none waiting for another, each conversation held for its run
   * from the start (`holdForCarryOn()`) so that nothing the scheduler finds due (a timer, an automation's time) takes it
   * first.
   */
  async resumeInterrupted(): Promise<void> {
    const carry: (() => Promise<void>)[] = [];
    for (const rec of this.store.durable.interruptedRuns()) {
      const lang = rec.checkpoint.lang === 'en' ? 'en' : 'zh-TW';
      // One record that cannot be decided on (written by a newer server, say) ends there; the others still are.
      try {
        const go = withLang(lang, () => this.recoverRun(rec.id));
        if (go) carry.push(() => withLang(lang, go));
      } catch (err) {
        console.warn('[orchestrator] could not carry on a run Harness Relay stopping cut off:', (err as Error).message);
        try {
          this.store.durable.transition(rec.id, 'aborted', { detail: { reason: 'unreadable' } });
        } catch {
          /* the next start tries again */
        }
      }
    }
    // Each starts on its own, none waiting for another, and lets go of its conversation however it ends: when Harness
    // Relay is stopping (the next start carries it on), or when its start throws.
    await Promise.all(
      carry.map((go) =>
        go().catch((err) =>
          console.warn('[orchestrator] could not carry on a run Harness Relay stopping cut off:', (err as Error).message),
        ),
      ),
    );
    // A first message that waited, whose tasks finished before the stop (or whose send failed), goes now.
    this.releaseAllOpenings();
    // Reconcile open expect-reply clocks and any timed-out waits whose hand-back was interrupted by a crash.
    this.reconcileReplyTimers();
    this.reconcileReplyTimeouts();
    // Reconcile detached background jobs that completed across server restart (P2 B13).
    this.reconcileDetachedBackgroundJobs();
    // And a chat sent project messages by name that Harness Relay stopping kept from waking takes them up.
    this.wakePending();
  }

  private detachedJobPoll?: NodeJS.Timeout;

  private reconcileDetachedBackgroundJobs(): void {
    const running = this.store.runningBackgroundJobs(true);
    if (!running.length) {
      if (this.detachedJobPoll) {
        clearInterval(this.detachedJobPoll);
        this.detachedJobPoll = undefined;
      }
      return;
    }
    const { stillRunning } = reconcileDetachedJobs(running, (rec, outcome) => {
      this.store.updateBackgroundJobStatus(rec.id, outcome.status, outcome.exitCode, outcome.endedAt);
      const conv = this.store.get(rec.conversationId);
      if (conv) {
        const part = conv.messages
          .flatMap((m) => m.parts)
          .find((p): p is Extract<MessagePart, { type: 'job' }> => p.type === 'job' && p.id === rec.id);
        if (part && part.status === 'running') {
          part.status = outcome.status;
          part.endedAt = outcome.endedAt;
          if (outcome.exitCode !== undefined) part.exitCode = outcome.exitCode;
          this.store.flush(conv.id);
          this.emitConversation(conv);
        }
      }
      this.hub.emitGlobal({ type: 'attention_changed', conversationId: rec.conversationId, at: outcome.endedAt });
    });
    if (stillRunning.length && !this.detachedJobPoll && !this.closing) {
      this.detachedJobPoll = setInterval(() => {
        if (this.closing) return;
        this.reconcileDetachedBackgroundJobs();
      }, 10_000);
      this.detachedJobPoll.unref();
    } else if (!stillRunning.length && this.detachedJobPoll) {
      clearInterval(this.detachedJobPoll);
      this.detachedJobPoll = undefined;
    }
  }

  /**
   * At startup: the project chats a project message sent by name waits for take it up (`requestTaskWake()`, with all it
   * refuses: a run, a question or the user's messages waiting, a hand-back, the wakes in a row). Harness Relay stopping
   * keeps a wake from starting, after the reply that sent the messages is done (a reply whose turn asked again).
   */
  wakePending(): void {
    if (this.closing) return;
    for (const { id, from } of this.store.pendingTaskWakeThreads()) {
      // In the language of the reply that sent the newest (its project card says it), as when it woke it itself.
      const written = from ? this.store.get(from)?.messages.findLast((m) => m.parts.some((p) => p.type === 'task')) : undefined;
      const card = written?.parts.find((p) => p.type === 'task');
      const lang = card?.type === 'task' ? card.lang : undefined;
      if (lang) withLang(lang, () => this.requestTaskWake(id, { kind: 'restart' }));
      else this.requestTaskWake(id, { kind: 'restart' });
    }
  }

  /**
   * Decides what becomes of one run a restart cut off (`resumeInterrupted()`), in the language it was asked in; the
   * start of a run that carries on, to await.
   */
  private recoverRun(runId: string): (() => Promise<void>) | undefined {
    if (this.closing) return undefined;
    const durable = this.store.durable;
    const rec = durable.getRun(runId);
    // Replaced meanwhile (a run the user's message or an automation started ends it: `createRun()`), or a live run's.
    if (!rec || rec.status !== 'running') return undefined;
    if (this.runs.get(rec.conversationId)?.durableRunId === runId) return undefined;
    const conv = this.store.get(rec.conversationId);
    if (!conv || this.deleting.has(conv.id)) {
      durable.transition(runId, 'aborted', { detail: { reason: 'gone' } });
      return undefined;
    }
    // P1 B11: if this run was waiting on a human approval that expired across restart, NEVER auto-retry the turn.
    // Surface a readable hand-back card listing tool name + masked summary so the user decides whether to rerun.
    const expired = this.store.expiredApprovals([conv.id]);
    if (expired.length > 0) {
      durable.transition(runId, 'aborted', { detail: { reason: 'expired-approval' } });
      this.handBack(conv, 'expired-approval', t().expiredApprovalHandBack(expired));
      return undefined;
    }
    const cp = rec.checkpoint;
    // A run that was over and handing what came next to the run its end started (`DurableCheckpoint.outcome`): no turn
    // of it is left, and its tracking schedule already had its end (`trackedRunEnded()`).
    const handedOver = cp.outcome;
    const limit = this.settings.limits().restartResumes;
    const restart = !handedOver && cp.resume && cp.resume.mode === conv.settings.mode ? this.restartSchedule(conv, cp.resume) : undefined;
    const next: PendingStep | undefined = cp.answerNext
      ? 'answer'
      : cp.autoFixNext
        ? 'auto_fix'
        : conv.queue?.length
          ? 'drain_queue'
          : undefined;
    const step = durableRecoveryStep({
      // Taken for something else meanwhile (a request about to change it, a command holding its folder): the user
      // moved on, so the run is not carried on, now or at a later start.
      busy: this.runs.has(conv.id) || this.isBusy(conv.id),
      // A member asked the user meanwhile: the answer goes on from there. Not a run answering one of several members that
      // wait, which the chat waits for the others beside (`waitsAtRestart()`).
      waitingUser: waitsAtRestart({
        chatPaused: Boolean(conv.pause),
        answersOne: Boolean(cp.resume?.answersOne),
        turnsLeft: Boolean(restart),
      }),
      // The user stopped it, as its own record says, and Harness Relay stopped before it wound down: nothing of it goes
      // on, whatever the user did since.
      stopped: Boolean(cp.stopped),
      tracked: Boolean(cp.tracking?.retries) && !handedOver,
      turnsLeft: Boolean(restart),
      ...(next ? { next } : {}),
      clean: rec.clean,
      resumes: rec.resumes,
      limit,
    });
    // Ended, no turn of it having begun (Harness Relay stopped while its team was designed): what started it is tried
    // again, never settled with it (`signalAtRestart()`), which the chat says. Handed back to the user at the restart
    // limit, it is settled with the run, as the user decides what comes next.
    const resent = step === 'settle' && this.signalAtRestart(rec, Boolean(handedOver));
    // Over: as it ended, when it was handing over (`replacedRunStatus()`), else cut off.
    const end = (reason: string) => {
      durable.transition(runId, handedOver ?? 'aborted', { detail: { reason, step } });
      this.takeHandBack(conv, false);
      this.replyTimeoutStep(conv);
    };
    const recoveredUnattended =
      cp.unattendedEnd ??
      (cp.resume && isUnattendedRun(cp.resume)
        ? { unattended: cp.resume.unattended ?? conv.id, ...(cp.resume.refuseApprovals ? { refuseApprovals: true } : {}) }
        : cp.answerNext && isUnattendedRun(cp.answerNext)
          ? { unattended: cp.answerNext.unattended ?? conv.id, ...(cp.answerNext.refuseApprovals ? { refuseApprovals: true } : {}) }
          : undefined);
    switch (step) {
      case 'settle':
        end('restart');
        // Cut off in a phase that does not carry on by itself (a team design, the team checks, the lead's review): the
        // chat says so, and what to press, unless the user moved on meanwhile, or what started it is sent again.
        if (!handedOver && !resent && !this.runs.has(conv.id) && !this.isBusy(conv.id) && cutOffNotes(rec.phase)) {
          // The button its note names is the one the automation's settings show now (`ScheduleDrawer`).
          const hasTeam = conv.agents.length > 0 || leadOnlySkills(conv.schedule?.skills);
          const kind = cutOffKind(rec.phase as 'planning' | 'checks' | 'lead_review', rec.checkpoint.design, hasTeam);
          this.systemNote(conv, t().cutOffAtRestart(kind));
        }
        // Its run ended at the stop with nobody left to speak: a project's task is reviewed (or the tasks that wait for
        // it start) now, as at any run's end (`taskRunEnded()`, which a run ending while Relay stops never reached).
        this.taskRunEnded(conv, recoveredUnattended);
        return undefined;
      case 'wait_user':
        durable.transition(runId, 'waiting_user', { patch: { resume: null }, detail: { step } });
        this.takeHandBack(conv, false);
        this.replyTimeoutStep(conv);
        this.taskRunEnded(conv, recoveredUnattended);
        return undefined;
      case 'stopped':
        // Over as a run the user stopped is (`endRunRecord()`): its signal settled with the record, never tried again
        // (a stopped run's never fails: `signalFailsWithRun()`); no turn of it, no step its end was about to take, no
        // retry of its schedule's time. What waits goes as at a stopped run's end: held while the Stop holds the chat,
        // else (the user went on, a message of theirs waiting) now (`startNext()`, `stopGate()`).
        durable.transition(runId, 'aborted', { detail: { reason: 'stopped', step } });
        this.takeHandBack(conv, false);
        this.replyTimeoutStep(conv);
        if (!this.startNext(conv, undefined)) this.taskRunEnded(conv, recoveredUnattended);
        return undefined;
      case 'retry_tracked': {
        durable.transition(runId, 'aborted', { detail: { reason: 'restart', step } });
        const tracked = cp.tracking!;
        const source = this.store.get(tracked.sourceId);
        const s = source?.schedule;
        if (source && s) withLang(s.lang, () => this.retryTracked(source, tracked.due, tracked.attempt + 1, this.clock(), true));
        return undefined;
      }
      case 'hand_back': {
        durable.transition(runId, handedOver ?? 'aborted', { detail: { reason: 'restart_limit', step } });
        // A project's task cut off is not finished: handed back at this limit of Relay's, the tasks that wait for it
        // wait until the user carries it on (`taskFinished()`), not starting from the sweep below.
        const project = this.store.taskGroupOf(conv.id) ? ('relay' as const) : undefined;
        const shown = limit && rec.resumes >= limit ? limit : 0;
        // Its turns, or the step its end was about to take: the note says which, and what to press.
        const note = restart || !next ? t().notResumedAfterRestart(shown) : t().stepNotTakenAfterRestart(next, shown);
        this.systemNote(conv, note, [], project);
        this.takeHandBack(conv, false);
        this.replyTimeoutStep(conv);
        return undefined;
      }
      // The step its end was about to take, as the run's end takes it (`afterRunEnd()`), handed over as there: the record
      // ends with the record of the run it starts (`createRun()`), or as soon as nothing starts after all; Harness Relay
      // stopping again meanwhile leaves the step for the start after.
      case 'answer':
      case 'auto_fix':
      case 'drain_queue': {
        this.takeHandBack(conv, false);
        this.replyTimeoutStep(conv);
        // Counted as a restart the run carried on, in the write that hands it over: a start that never gets past it
        // (a crash each time) ends at the restart limit, handed back (`recoveryStep()`).
        durable.takeRecoveryStep(runId, step);
        const started = this.afterRunEnd(
          conv,
          {
            ...(step === 'answer' ? { answerNext: cp.answerNext! } : {}),
            ...(step === 'auto_fix' ? { autoFixNext: cp.autoFixNext! } : {}),
          },
          recoveredUnattended,
        );
        if (!started && !this.closing) durable.endHandOver(conv.id);
        return undefined;
      }
      case 'resume_session':
      case 'resume_fresh':
        break;
    }
    const budgetHit = this.checkBudgetHit(conv, {
      scheduleSourceId: cp.resume?.unattended,
      autonomous: cp.resume ? isAutonomousBudgetRun(cp.resume) : false,
    });
    if (budgetHit) {
      durable.transition(runId, 'aborted', { detail: { reason: 'budget', scope: budgetHit.scope, metric: budgetHit.metric } });
      this.handleBudgetExceeded(conv, budgetHit, runId);
      return undefined;
    }
    const { schedule, cutOff } = restart!;
    if (step === 'resume_fresh') {
      for (const agentId of cutOff) {
        const state = conv.agentState[agentId];
        if (!state?.sessionId) continue;
        state.sessionId = undefined;
        state.seen = [];
        this.store.saveAgentState(conv.id, agentId, state);
      }
    }
    if (!durable.carryOn(runId, { restart: true, detail: { step } })) return undefined;
    // Who speaks first: those its round still had, else the next round's.
    const speaking = schedule.first.length ? schedule.first.map((f) => f.agent) : schedule.participants;
    this.systemNote(conv, t().resumedAfterRestart(speaking.map((a) => `@${a.name}`)));
    const release = this.holdForCarryOn(conv.id, runId);
    return () => (this.closing ? Promise.resolve() : this.carryOnRun(conv, runId, cp, { schedule, cutOff })).finally(release);
  }

  /**
   * A conversation whose cut-off run carries on is held for it from the moment that is decided until its run takes it
   * (`start()` holds it then): as a run starting, so that nothing else starts there meanwhile (a timer, an automation's
   * time: `isBusy()`), a message the user sends waits in the queue for it, and the user's Stop stops it as it starts
   * (the Stop marks the hold's claim and its start's: `claims`). What lets it go: when no run took it (its start failed,
   * or it had nothing to carry on), what waits starts as wherever the chat comes free (`startWhenFree()`): the messages
   * sent meanwhile, or a project's chat woken; never after the user's Stop, which holds it (`userHolds()`).
   */
  private holdForCarryOn(convId: string, runId: string): () => void {
    const release = this.reserve(convId);
    const claim = this.claims.claim(convId, runId);
    return () => {
      release();
      this.claims.unclaim(convId, claim);
      if (!this.startWhenFree(convId)) this.emitStatus(convId);
    };
  }

  /** Starts the run a restart carries on, in its own record; a failure to start says why. */
  private async carryOnRun(
    conv: Conversation,
    runId: string,
    cp: DurableCheckpoint,
    restart: { schedule: Schedule; cutOff: string[] },
  ): Promise<void> {
    // Replaced meanwhile by a run the user's message started (`createRun()` ended this one).
    const rec = this.store.durable.getRun(runId);
    if (this.closing || this.runs.has(conv.id) || rec?.status !== 'running') return;
    // Stopped by the user while the carry-on held the chat, before its `start()` began: settle as stopped, never start.
    if (rec.checkpoint.stopped || this.claims.isStopped(conv.id)) {
      if (cp.signalId) this.settleRunSignal(conv, cp.signalId, runId, { failed: false, stopped: true });
      this.store.durable.transition(runId, 'aborted', { detail: { reason: 'stopped' } });
      return;
    }
    try {
      await this.start(conv, '', {
        // Not a new start: a run the user stopped never gets here (`recoveryStep()`'s `stopped`).
        act: undefined,
        restart: { runId, record: cp.resume!, ...restart, ...(cp.userRequested !== undefined ? { userRequested: cp.userRequested } : {}) },
        ...(cp.signalId ? { signalId: cp.signalId } : {}),
        // A tracking schedule's message that joined the run (`deliverBefore()`): its goal is still reported on at the
        // end. (One its schedule counts on is never carried on: it is tried again, `retry_tracked`.)
        ...(cp.tracking && !cp.tracking.retries ? { tracking: cp.tracking } : {}),
      });
    } catch (err) {
      // Harness Relay stopping again: the record stays (counted), for the next start.
      if (this.closing) return;
      // A run that failed, which its start gave back its signal for (`abortStart()`), as at any run's end.
      if (cp.signalId) this.settleRunSignal(conv, cp.signalId, runId, { failed: true, stopped: false });
      this.store.durable.transition(runId, 'aborted', { detail: { reason: 'start_failed' } });
      console.warn('[orchestrator] could not carry on a run:', (err as Error).message);
      if (!(err instanceof HttpError && (err.status === 404 || err.code === BUDGET_EXCEEDED))) {
        this.systemNote(conv, t().runFailed((err as Error).message));
      }
    }
  }

  /**
   * A durable timer came due (`Scheduler` claims each once: `claimTimer()`), in the language of what set it:
   *   - `usage_reset`: a member's turn that failed on its plan's usage limit is taken again now it reset;
   *   - `signal_retry`: an automation's event, or a webhook's call, whose run failed is sent again;
   *   - `queue_retry`: a job's end that waits in a held conversation's queue goes, or is looked at again later;
   *   - `pause_reminder`: an automation still waiting for the user's answer says so in its chat, and as a
   *     notification (`onReminder`), once.
   * (`model_cooldown` timers wake nothing: a model passed over is read where turns pick one, `cooling()`.)
   */
  async handleDurableTimer(timer: DurableTimerRecord): Promise<void> {
    // Every timer claimed for this (it, and the turns taken with it): fired with the record of the run it starts
    // (`createRun()`), or once its handler is done; left claimed when Harness Relay stops meanwhile, pending again at
    // the next start (`releaseClaims()`). Each token carries its claim `generation` so a stale callback never fires a
    // rescheduled/reclaimed occurrence (ABA-safe).
    const claims: TimerClaimToken[] = [{ id: timer.id, generation: timer.generation ?? 0 }];
    let started = false;
    try {
      started = await this.actOnTimer(timer, claims);
    } finally {
      this.fireClaimsOnceStarted(timer.conversationId, claims, started);
    }
  }

  /**
   * A timer handler's claims are fired once it is done: once the run it started in the background is set up (its record
   * fired them already) or could not start, when it started one; never while Harness Relay stops (`releaseClaims()`).
   */
  private fireClaimsOnceStarted(convId: string | undefined, claims: readonly TimerClaimToken[], started: boolean): void {
    const fire = () => {
      if (this.closing) return;
      try {
        this.store.durable.fireClaims(claims);
      } catch (err) {
        console.error('[orchestrator] could not save a timer:', err);
      }
    };
    const going = started && convId ? this.starting.get(convId) : undefined;
    if (going) void going.finally(fire);
    else fire();
  }

  /** What a timer that came due does (`handleDurableTimer()`); whether it started a run in the background. */
  private async actOnTimer(timer: DurableTimerRecord, claims: TimerClaimToken[]): Promise<boolean> {
    if (this.closing || !timer.conversationId) return false;
    const conv = this.store.get(timer.conversationId);
    if (!conv || this.deleting.has(conv.id)) return false;
    const run = timer.runId ? this.store.durable.getRun(timer.runId) : undefined;
    const said = timer.payload.lang === 'en' || timer.payload.lang === 'zh-TW' ? timer.payload.lang : undefined;
    const lang = said ?? run?.checkpoint.lang ?? conv.schedule?.lang ?? currentLang();
    return withLang(lang === 'en' ? 'en' : 'zh-TW', async (): Promise<boolean> => {
      switch (timer.kind) {
        case 'usage_reset':
          return this.makeUpTurn(conv, timer, claims);
        case 'signal_retry': {
          // Sent at once, its run set up before this returns: the run's record took its timer over (`deliverSignal()`).
          const signalId = typeof timer.payload.signalId === 'string' ? timer.payload.signalId : undefined;
          if (signalId) await this.retrySignal(conv, signalId);
          return false;
        }
        case 'queue_retry':
          return this.jobWakeDue(conv, typeof timer.payload.tries === 'number' ? timer.payload.tries : 0, claims);
        case 'pause_reminder':
          if (
            pauseReminderSends({
              waitingUser: Boolean(conv.pause),
              automationOn: Boolean(conv.schedule?.enabled),
              reminderOn: this.settings.limits().pauseReminderHours > 0,
            })
          ) {
            this.systemNote(conv, t().pauseReminderNote);
            this.onReminder?.(conv.id);
          }
          return false;
        case 'model_cooldown':
          return false;
        case 'task_wake': {
          const pending = this.store.pendingTaskWake(conv.id);
          if (!pending) return false;
          const now = this.clock();
          const limits = this.settings.limits();
          const windowMs = limits.taskWakeWindowMinutes * 60_000;
          const payload = timer.payload as Partial<TaskWakeTimerPayload>;
          const again = decideTaskWake({
            now,
            cause: { kind: 'task-message' },
            byUser: Boolean(pending.request),
            batchMs: 0,
            windowMs,
            perWindow: limits.taskWakesPerWindow,
            recentStarts: this.store.durable.recentWakeStarts(conv.id, now - windowMs),
          });
          if (again.do !== 'now') {
            // Re-arm BEFORE returning false so this row moves from `claimed` -> `pending` with `generation + 1`
            // and `fireClaims()` never marks the deferred wake as fired.
            const key = timer.dedupeKey ?? `task-wake:${conv.id}`;
            this.store.durable.coalesceTimer({
              kind: 'task_wake',
              conversationId: conv.id,
              dedupeKey: key,
              wakeAt: again.wakeAt,
              merge: (p) => p ?? timer.payload,
            });
            this.armSoon(key, again.wakeAt);
            return false;
          }
          const reasons = Array.isArray(payload.reasons) ? (payload.reasons as WakeReason[]) : undefined;
          const retryAttempt = typeof payload.attempt === 'number' ? payload.attempt : undefined;
          return this.wakeThread(conv.id, { claims, reasons, retryAttempt });
        }
        case 'reply_reminder': {
          const groupId = typeof timer.payload.groupId === 'string' ? timer.payload.groupId : undefined;
          const seq = typeof timer.payload.seq === 'number' ? timer.payload.seq : undefined;
          if (!groupId || seq === undefined) return false;
          const orig = this.store.taskMessageRow(groupId, seq);
          if (
            !orig ||
            orig.expect_reply !== 1 ||
            orig.reply_resolved_at !== null ||
            orig.held !== null ||
            orig.reply_timed_out_at != null
          ) {
            return false;
          }
          const now = this.clock();
          const hours = Math.max(
            1,
            typeof timer.payload.hours === 'number' ? timer.payload.hours : Math.round((now - orig.created_at) / 3_600_000) || 1,
          );
          const posted = this.store.postReplyReminder(groupId, seq, t().taskReplyReminder(orig.from_title ?? '', hours, seq), now);
          if (posted) this.requestTaskWake(posted.to, { kind: 'reply-reminder', seq });
          return false;
        }
        case 'reply_timeout': {
          const groupId = typeof timer.payload.groupId === 'string' ? timer.payload.groupId : undefined;
          const seq = typeof timer.payload.seq === 'number' ? timer.payload.seq : undefined;
          if (!groupId || seq === undefined) return false;
          const now = this.clock();
          if (!this.store.markReplyTimedOut(groupId, seq, now)) return false;
          // One-shot timer: never reschedules. If sender is idle, hand back now; if running, `replyTimeoutStep()` handles it at run end.
          if (!this.runs.has(conv.id) && !this.claims.has(conv.id)) {
            this.replyTimeoutStep(conv, now);
          }
          return false;
        }
        case 'schedule_retry':
          return false;
      }
    });
  }

  /**
   * A member's turn that failed on its plan's usage limit, put off until the limit reset (`putOffForUsageReset()`),
   * comes due (`makeUpStep()`, proved in `bend/durable.bend`): taken now, at the end of the chat, as the run it failed in
   * would have taken it (its approvals and automation), when its reply is still there and the conversation is free,
   * with every other member's put off to this moment to be taken the same way (members of one account that ran out
   * together, `takenAlike()`):
   * a run of origin `usage_reset`, whose own failure on the limit is not put off again, the model passed over for the
   * limit taken again now it reset. Looked at again every `queueRetryMs` while the conversation is held, then given up
   * with a note; dropped without a word when the reply is gone, or its member left or spoke since. (The user's Cancel,
   * or a turn the member took meanwhile, cancelled the timer: it never fires then.)
   */
  private makeUpTurn(conv: Conversation, timer: DurableTimerRecord, claims: TimerClaimToken[]): boolean {
    const durable = this.store.durable;
    if (this.makeUpStepFor(conv, timer) !== 'take') return false;
    const budgetHit = this.checkBudgetHit(conv, {
      scheduleSourceId: typeof timer.payload.unattended === 'string' ? timer.payload.unattended : undefined,
      autonomous: isAutonomousBudgetRun({
        autonomous: timer.payload.autonomous === true,
        unattended: typeof timer.payload.unattended === 'string',
        refuseApprovals: timer.payload.refuseApprovals === true,
        autoFix: typeof timer.payload.autoFix === 'number',
        projectWake: timer.payload.projectWake === true,
        watchedJobWake: timer.payload.watchedJobWake === true,
      }),
    });
    if (budgetHit) {
      const msg = conv.messages.find((m) => m.id === timer.payload.messageId);
      if (msg) this.clearLimitRetry(conv, msg);
      this.handleBudgetExceeded(conv, budgetHit);
      return false;
    }
    // What the failed reply answered (a take needs it still there): the run answers it again.
    const questionOf = (t: DurableTimerRecord) => conv.messages.find((m) => m.id === t.payload.messageId)?.usageQuestionId;
    const now = this.clock();
    const taken = [timer];
    for (const other of durable.liveTimers(conv.id)) {
      // Its reset came: due, or looked at again later (its timer set again for its next look).
      if (other.kind !== 'usage_reset' || limitRetryTime(other) > now || !takenAlike(other, timer, questionOf)) continue;
      const claimed = durable.claimTimer(other.id, now, other.wakeAt);
      if (claimed) claims.push({ id: claimed.id, generation: claimed.generation ?? 0 });
      if (claimed && this.makeUpStepFor(conv, claimed) === 'take') taken.push(claimed);
    }
    for (const t of taken) this.liftUsageCooldowns(t.payload.provider, t.payload.account);
    const { refuseApprovals, unattended, autonomous, projectWake, watchedJobWake, autoFix, forcedReadOnly } = timer.payload;
    const takes = taken.map((t) => {
      const agentId = String(t.payload.agentId);
      const agent = this.agentById(conv, agentId);
      return {
        timerId: t.id,
        generation: t.generation ?? 0,
        agentId,
        agentName: agent?.name ?? agentId,
        messageId: typeof t.payload.messageId === 'string' ? t.payload.messageId : undefined,
        tries: typeof t.payload.tries === 'number' ? t.payload.tries : 0,
      };
    });
    this.startInBackground(conv, {
      // Harness Relay's own start.
      act: undefined,
      only: taken.map((t) => this.agentById(conv, String(t.payload.agentId))!),
      madeUp: { question: questionOf(timer), takes },
      claims: [...claims],
      ...(refuseApprovals === true ? { refuseApprovals: true } : {}),
      ...(typeof unattended === 'string' ? { unattended } : {}),
      ...(autonomous === true ? { autonomous: true } : {}),
      ...(projectWake === true ? { projectWake: true } : {}),
      ...(watchedJobWake === true ? { watchedJobWake: true } : {}),
      ...(typeof autoFix === 'number' ? { autoFix } : {}),
      ...(forcedReadOnly === true ? { forcedReadOnly: true } : {}),
    });
    return true;
  }

  /**
   * A member's turn put off until a usage limit reset whose reset came while the chat was held (looked at again every
   * `queueRetryMs`, for so many tries: `makeUpStepFor()`), taken as soon as what held it lets go (`startNext()`), not at
   * its next look: one taken apart from another (for another message, or another way) never gives up behind it. Only
   * when it could go now: a chat still held is the timer's own look, which alone counts towards giving up. Its timer is
   * claimed as the scheduler claims one (`claimTimer()`, before its next look), its claim taken over by the run it starts
   * (`createRun()`). Whether a run starts.
   */
  private takeMadeUpTurn(conv: Conversation): boolean {
    if (!this.mayStart(conv) || this.heldForUser(conv) || conv.queue?.length) return false;
    const durable = this.store.durable;
    const now = this.clock();
    let claimed: DurableTimerRecord | undefined;
    for (const t of durable.liveTimers(conv.id)) {
      // One claimed already (its handler is under way) is not this one's: `claimTimer()` claims a pending one only.
      if (t.kind === 'usage_reset' && limitRetryTime(t) <= now) claimed = durable.claimTimer(t.id, now, t.wakeAt);
      if (claimed) break;
    }
    if (!claimed) return false;
    const claims: TimerClaimToken[] = [{ id: claimed.id, generation: claimed.generation ?? 0 }];
    let started = false;
    try {
      started = withLang(claimed.payload.lang === 'en' ? 'en' : 'zh-TW', () => this.makeUpTurn(conv, claimed, claims));
    } finally {
      this.fireClaimsOnceStarted(conv.id, claims, started);
    }
    return started;
  }

  /**
   * Whether this run (`runId`) put off a turn of its until a usage limit resets (`usage_reset`), which then owns what is
   * left of it: whatever became of that turn since, the user's Cancel included, which calls it off, never the event
   * that started the run sent again in its place.
   */
  private turnsPutOffBy(convId: string, runId: string): boolean {
    return this.store.durable.putOffBy(convId, runId);
  }

  /**
   * What a member's turn put off until a usage limit reset does at its time (`makeUpStep()`), done but for a take: looked
   * at again later (the same timer set again: no entry of its own in the run log, `DurableRunStore`), its reply still
   * saying when (said again where the chat was read once the timer had been claimed: `Store.load()` reads pending
   * ones); else over (`endMakeUp()`). The step.
   */
  private makeUpStepFor(conv: Conversation, timer: DurableTimerRecord): MakeUpStep {
    const looked = this.makeUpStepOf(conv, timer);
    // While the user's Stop holds the chat, Harness Relay's own tries wait for them, never given up meanwhile.
    const step = looked === 'give_up' && conv.heldByStop !== undefined ? 'later' : looked;
    if (step === 'take') return step;
    if (step !== 'later') {
      this.endMakeUp(conv, timer, step);
      return step;
    }
    const tries = typeof timer.payload.tries === 'number' ? timer.payload.tries : 0;
    // Held by a run of the chat (one under way, starting, or a carried-on one's hold: `claims`), it is taken as soon as
    // that run ends (`takeMadeUpTurn()`), and held by the user's Stop, as soon as they go on: only the looks while
    // something else holds the chat count towards giving up.
    const waits = this.runs.has(conv.id) || this.claims.has(conv.id) || conv.heldByStop !== undefined;
    this.store.durable.scheduleTimer({
      ...timerOf(timer),
      wakeAt: this.clock() + DURABLE_LIMITS.queueRetryMs,
      // A look again, counted or not (`waits`): set and fired without entries of its own in the run log (`looksAgain()`).
      payload: { ...timer.payload, tries: waits ? tries : tries + 1, waits: true },
    });
    const msg = conv.messages.find((m) => m.id === timer.payload.messageId);
    if (msg) this.showLimitRetry(conv, msg, limitRetryTime(timer));
    return step;
  }

  private makeUpStepOf(conv: Conversation, timer: DurableTimerRecord): MakeUpStep {
    const agentId = typeof timer.payload.agentId === 'string' ? timer.payload.agentId : undefined;
    const agent = agentId ? this.agentById(conv, agentId) : undefined;
    const index = conv.messages.findIndex((m) => m.id === timer.payload.messageId);
    return makeUpStep({
      pending: index >= 0,
      member: Boolean(agent && memberCanSpeak(this.isPaused(agent.provider))),
      spokeSince: index >= 0 && conv.messages.slice(index + 1).some((m) => m.author.kind === 'agent' && m.author.agentId === agentId),
      // Something holds the chat (a run, or the user's word: `heldForUser()`), or messages wait: those go first, and a
      // turn taken again takes none of them (`deliverBefore()`), so it waits behind them.
      held: !this.mayStart(conv) || this.heldForUser(conv) || Boolean(conv.queue?.length),
      tries: typeof timer.payload.tries === 'number' ? timer.payload.tries : 0,
      maxTries: DURABLE_LIMITS.queueRetries,
    });
  }

  /** A turn put off until a usage limit reset is over (`step`, logged): its reply no longer says it; given up, with a note. */
  private endMakeUp(conv: Conversation, timer: DurableTimerRecord, step: Exclude<MakeUpStep, 'later'>): void {
    const agentId = typeof timer.payload.agentId === 'string' ? timer.payload.agentId : '';
    const agent = this.agentById(conv, agentId);
    const tries = typeof timer.payload.tries === 'number' ? timer.payload.tries : 0;
    this.store.durable.appendEvent(conv.id, undefined, 'turn_made_up', { agent: agent?.name ?? agentId, step, tries });
    const msg = conv.messages.find((m) => m.id === timer.payload.messageId);
    if (msg) this.clearLimitRetry(conv, msg);
    if (step === 'give_up') this.systemNote(conv, t().limitRetryGaveUp(agent!.name, this.madeUpHeldBy(conv)));
  }

  /**
   * What held a turn put off until a usage limit reset at its last look (`makeUpStepOf()`), for the note that it gave up:
   * the user's word (`heldForUser()`), a run or a request, or messages left waiting with nothing under way to send them
   * (their start failed), which are the user's to send: a turn taken again would send them after it by itself
   * (`startNext()`). Never the user's Stop, which it waits for without giving up (`makeUpStepFor()`).
   */
  private madeUpHeldBy(conv: Conversation): 'busy' | 'user' | 'queue' {
    if (this.heldForUser(conv)) return 'user';
    return this.mayStart(conv) && conv.queue?.length ? 'queue' : 'busy';
  }

  /**
   * The plan's usage limit on this account reset: none of its models is passed over for it any more (`passOver()`, kind
   * `usage-limit`), so a turn taken again then runs on its own model, even when the reset came within `COOLDOWN_MS`.
   */
  private liftUsageCooldowns(provider: unknown, account: unknown): void {
    if (typeof provider !== 'string' || typeof account !== 'string') return;
    const durable = this.store.durable;
    const now = this.clock();
    for (const key of durable.cooldownKeys(now)) {
      let p: unknown, a: unknown;
      try {
        [p, a] = JSON.parse(key) as unknown[];
      } catch {
        continue;
      }
      if (p === provider && a === account && durable.cooldown(key, now)?.kind === 'usage-limit') durable.clearCooldown(key);
    }
  }

  /**
   * A member's turn that ran out of retries and models on its plan's usage limit (`msg`, its failed reply, on `account`):
   * when its CLI says when the limit resets (`usageResetWakeAt()`), the member takes the turn again by itself just
   * after (`makeUpTurn()`): a `usage_reset` timer, one for each member of the conversation (an earlier one went as this
   * turn began, `dropLimitRetry()`), which keeps what the run would have taken it with (its approvals, its automation)
   * and the account whose limit it waits for; the reply says when (`ChatMessage.limitRetryAt`, read back from the timer
   * when the chat is read: `Store.load()`). When, if it is put off.
   */
  private async putOffForUsageReset(
    conv: Conversation,
    agent: AgentConfig,
    account: string,
    msg: ChatMessage,
    run: Run,
  ): Promise<number | undefined> {
    if (!this.planner.usageResetAt) return undefined;
    const resetsAt = await this.planner.usageResetAt(agent.provider, account).catch(() => undefined);
    const wakeAt = usageResetWakeAt({
      kind: 'usage-limit',
      aborted: run.abort.signal.aborted || this.closing,
      madeUp: Boolean(run.madeUp),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      now: this.clock(),
    });
    if (wakeAt === undefined || this.deleting.has(conv.id)) return undefined;
    msg.limitRetryAt = wakeAt;
    this.store.durable.scheduleTimer({
      kind: 'usage_reset',
      conversationId: conv.id,
      dedupeKey: limitRetryKey(conv.id, agent.id),
      wakeAt,
      payload: {
        agentId: agent.id,
        messageId: msg.id,
        // The run it was put off in, which ends with it to carry on (`turnsPutOffBy()`): in the payload, as no run's
        // end or replacement may cancel it (the timer's own run, `TimerOptions.runId`, would be, `settleOthers()`).
        runId: run.durableRunId,
        at: wakeAt,
        lang: currentLang(),
        provider: agent.provider,
        account,
        ...(run.refuseApprovals ? { refuseApprovals: true } : {}),
        ...(run.unattended ? { unattended: run.unattended } : {}),
        ...(this.isAutonomousRun(run) ? { autonomous: true } : {}),
        ...(run.projectWake && !this.isUnattendedRun(run) ? { projectWake: true } : {}),
        ...(run.watchedJobWake && !this.isUnattendedRun(run) ? { watchedJobWake: true } : {}),
        ...(run.autoFix ? { autoFix: run.autoFix } : {}),
        ...(run.forcedReadOnly ? { forcedReadOnly: true } : {}),
      },
    });
    this.store.durable.appendEvent(conv.id, run.durableRunId, 'turn_put_off', { agent: agent.name, wakeAt });
    return wakeAt;
  }

  /**
   * The member takes a turn, or left the team: one of its put off until a usage limit resets is moot, its timer called
   * off and its reply no longer saying it.
   */
  private dropLimitRetry(conv: Conversation, agentId: string): void {
    this.store.durable.cancelTimer(limitRetryKey(conv.id, agentId));
    for (const m of conv.messages) {
      if (m.limitRetryAt !== undefined && m.author.kind === 'agent' && m.author.agentId === agentId) this.clearLimitRetry(conv, m);
    }
  }

  /** The members who left the team: their turns put off until a usage limit resets are moot (`dropLimitRetry()`). */
  private dropLeftMembers(conv: Conversation): void {
    for (const timer of this.store.durable.liveTimers(conv.id)) {
      const agentId = timer.payload.agentId;
      if (timer.kind === 'usage_reset' && typeof agentId === 'string' && !this.agentById(conv, agentId)) this.dropLimitRetry(conv, agentId);
    }
  }

  /** The reply says when its member takes its turn again (`ChatMessage.limitRetryAt`, the timer's own: never saved). */
  private showLimitRetry(conv: Conversation, msg: ChatMessage, at: number): void {
    if (msg.limitRetryAt === at) return;
    msg.limitRetryAt = at;
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  /** The reply no longer waits for its member to take the turn again (`ChatMessage.limitRetryAt`). */
  private clearLimitRetry(conv: Conversation, msg: ChatMessage): void {
    if (msg.limitRetryAt === undefined) return;
    delete msg.limitRetryAt;
    this.hub.emit(conv.id, { type: 'message', message: msg });
  }

  /**
   * The user calls off a member's turn put off until its plan's usage limit resets (the reply's Cancel): its timer is
   * cancelled and the reply no longer says it.
   */
  cancelLimitRetry(convId: string, messageId: string): void {
    const conv = this.store.get(convId);
    if (!conv || this.deleting.has(convId)) throw new HttpError(404, t().conversationNotFound);
    const msg = conv.messages.find((m) => m.id === messageId);
    if (!msg || msg.author.kind !== 'agent') throw new HttpError(404, t().messageNotFound);
    const key = limitRetryKey(conv.id, msg.author.agentId);
    if (this.store.durable.timerByKey(key)?.payload.messageId === messageId) this.store.durable.cancelTimer(key);
    this.clearLimitRetry(conv, msg);
  }

  /**
   * An automation's event, or a webhook's call, whose run failed is sent again, as it came (`signal_retry`): only while
   * the automation, as it is now and on, still takes it (`eventRefusal()`), else it is settled; the run it starts settles
   * it, else it is tried again later or given up.
   */
  private async retrySignal(conv: Conversation, signalId: string): Promise<void> {
    const durable = this.store.durable;
    const sig = durable.getSignal(signalId);
    if (!sig || sig.status !== 'pending') return;
    const event = typeof sig.payload.event === 'string' ? sig.payload.event : undefined;
    const from = signalEventFrom(sig.kind, sig.payload);
    if (event === undefined || !from || eventRefusal(conv.schedule, from, { retry: true })) {
      durable.completeSignal(sig.id);
      return;
    }
    const eventSource = typeof sig.payload.eventSource === 'string' ? (sig.payload.eventSource as EventSource) : undefined;
    let sent: ScheduledSend;
    try {
      sent = await this.sendScheduled(conv.id, this.clock(), {
        event,
        ...(eventSource ? { eventSource } : {}),
        from,
        signalId: sig.id,
      });
    } catch (err) {
      // Not sent: tried again later as a send that failed is, never left without a next try.
      sent = { result: 'failed', reason: (err as Error).message };
    }
    this.settleSent(sig, sent, { held: 'retry', failed: 'retry' });
  }

  /**
   * What becomes of a signal once its message was sent (`sendScheduled()`). A run that took it settles it at its end
   * (`endRunRecord()`); queued, or sent with no run (a command alone), it is settled now. Held (`busy`, `skipped`) or
   * failed to start, it is tried again later (`retry`), or settled now (`settle`): a trigger finds a held event again by
   * itself, and a webhook's caller, told the result, calls again.
   */
  settleSent(before: DurableSignalRecord, sent: ScheduledSend, on: { held: 'settle' | 'retry'; failed: 'settle' | 'retry' }): void {
    const durable = this.store.durable;
    const cur = durable.getSignal(before.id);
    // A run took it during the send (one more try counted): that run's end settles it, or has (tried again already,
    // when it failed at once), whatever the send said.
    if (cur?.status !== 'pending' || cur.attempts !== before.attempts) return;
    // Held back by the user's Stop, a retry waits for them (looked at again on its own timer, not counted, nothing said);
    // a trigger finds its event again, and a webhook's call, refused (409), is called again by its caller: settled.
    if (sent.result === 'held') {
      if (on.held === 'retry') durable.deferSignal(cur.id, this.clock() + signalRetryDelayMs(cur.attempts, this.eventRetryFirstMs()));
      else durable.completeSignal(cur.id);
      return;
    }
    const held = sent.result === 'busy' || sent.result === 'skipped';
    const retry = held ? on.held === 'retry' : sent.result === 'failed' && on.failed === 'retry';
    if (retry) this.signalFailed(cur.id, { reason: held ? 'held' : 'not started' });
    else durable.completeSignal(cur.id);
  }

  /** The models an account of a CLI runs, as its picker lists them; none when they cannot be had. */
  private async catalogOf(p: Provider, account: string): Promise<ProviderModels | undefined> {
    try {
      return await this.planner.models?.(p, account);
    } catch {
      return undefined;
    }
  }

  /**
   * A CLI's accounts a turn may move to and between models on (`movableAccounts()`), the default one first; none when
   * that cannot be told, as any of them might be billed by use: the turn is then only tried again.
   */
  private async accountsOf(p: Provider): Promise<string[]> {
    try {
      if (this.planner.accounts) return await this.planner.accounts(p);
    } catch {
      // Below: none.
    }
    return [];
  }

  /**
   * Where a model runs: the user's own endpoint (Claude Code, Codex, Grok), an open agent's backend, or '' for the CLI's
   * own service. A turn never moves to a model that runs elsewhere (`fallbackChoices()`): its prompt stays where it was.
   */
  private placeOf(p: Provider, model: string | undefined): string {
    if (isEndpointCli(p)) return endpointModel(this.settings.backendsFor(p), model)?.endpoint.id ?? '';
    if (isOpenProvider(p)) return (model && parseBackendModel(model)?.backend) || '';
    return '';
  }

  /**
   * A turn gave up on this model (on this account): the next turns pass it over until `COOLDOWN_MS` from now, moving to
   * another at once rather than failing on it again; also after a restart (a `model_cooldown` timer, `durable_timers`).
   */
  private passOver(p: Provider, a: Assignment, kind: RunErrorKind): void {
    this.store.durable.setCooldown(recoveryKey(p, a), this.clock() + COOLDOWN_MS, kind);
  }

  /** The cooldown of a model (on an account) a turn gave up on, while it lasts (`passOver()`). */
  private cooling(p: Provider, a: Assignment): { until: number; kind: RunErrorKind } | undefined {
    return this.store.durable.cooldown(recoveryKey(p, a), this.clock());
  }

  /**
   * Where a member's turn starts that moved to another account a moment ago (`movedAway`): there, while moves are on,
   * its CLI, own account, model and effort are the same (the user changing them ends it) and that account's model is
   * still passed over; else at home, forgotten.
   */
  private awayFrom(convId: string, agent: AgentConfig, ownAccount: string): Away | undefined {
    const key = JSON.stringify([convId, agent.id]);
    const away = this.movedAway.get(key);
    if (!away) return undefined;
    if (
      away.provider === agent.provider &&
      away.from.account === ownAccount &&
      (away.member.model ?? '') === (agent.model ?? '') &&
      (away.member.effort ?? '') === (agent.effort ?? '') &&
      this.settings.limits().modelSwitches > 0 &&
      this.cooling(away.provider, away.from)
    )
      return away;
    this.movedAway.delete(key);
    return undefined;
  }

  /** The models (on their accounts) still passed over (`passOver()`). */
  private passedOverKeys(): string[] {
    return this.store.durable.cooldownKeys(this.clock());
  }

  /** An agent asked the user something: the run stops here, and the team waits for the answer. */
  private pauseFor(conv: Conversation, pause: RunPause, run: Run): void {
    // A tracking schedule's run asked: the answer's run goes on with the goal (`carriedTracking`).
    if (run.followUp !== undefined) pause.followUp = true;
    if (run.direct) pause.direct = true;
    conv.pause = run.tracking ? { ...pause, tracked: runOf(run.tracking) } : pause;
    this.store.saveMeta(conv);
    // The chat's automation skips its times until the answer: said once, a while later, if nobody answered by then (a
    // `pause_reminder` timer, which the answer calls off: `takePause()`), unless the reminder is off (`pauseReminderHours`).
    const reminderHours = this.settings.limits().pauseReminderHours;
    if (conv.schedule?.enabled && reminderHours > 0) {
      this.store.durable.scheduleTimer({
        kind: 'pause_reminder',
        conversationId: conv.id,
        runId: run.durableRunId,
        dedupeKey: `pause-reminder:${conv.id}`,
        wakeAt: this.clock() + reminderHours * 60 * 60_000,
        payload: { lang: currentLang() },
      });
    }
    this.emitConversation(conv);
    // P2 B12: waiting on a human answer yields the global execution seat immediately.
    this.admission.yieldSeat(conv.id, this.settings.limits().globalMaxConcurrentRuns);
    this.hub.emitGlobal({ type: 'attention_changed', conversationId: conv.id, at: Date.now() });
  }

  /**
   * The user replied while the team waited for an answer: the team picks up where it stopped, and
   * the agents that asked answer first — unless the reply is Continue (nothing posted), which lets
   * the others go on without them. A reply that @mentions anyone else, a retry, a team design or a
   * changed mode starts afresh. Continue with nobody left to speak starts a fresh speaking order
   * but still completes the checks for the work before the pause. Only what the user wrote counts:
   * a scheduled message that waited in the queue is no answer, and its @mentions do not start afresh.
   * In relay mode the handoffs count afresh from `maxHops`: the user stepped in, as a new message does.
   */
  private takePause(
    conv: Conversation,
    posted: ChatMessage[],
    only: AgentConfig[] | undefined,
    planning: boolean,
    /** The user's message answers this agent alone (its steps card). */
    answers?: string,
  ): { schedule?: Schedule } | undefined {
    const pause = conv.pause;
    if (!pause) return undefined;
    conv.pause = undefined;
    this.store.durable.cancelTimers(conv.id, ['pause_reminder']);
    this.store.saveMeta(conv);
    this.emitConversation(conv);
    if (only || planning || pause.mode !== conv.settings.mode) return undefined;
    const replies = posted.filter(byUser);
    if (replies.some((m) => parseMentions(textOf(m), conv.agents).some((a) => !pause.askers.includes(a.id)))) return undefined;
    const byId = (id: string) => {
      const a = this.agentById(conv, id);
      return a && memberCanSpeak(this.isPaused(a.provider)) ? a : undefined;
    };
    const activeFallback = () => activeSpeakers(conv.agents, (p) => this.isPaused(p));
    // An answer to one of several agents that wait (a steps card): it alone goes on, in the round it
    // asked in, and the team keeps waiting for the others.
    const alone = answers && replies.length && pause.mode !== 'relay' && pause.askers.length > 1 ? byId(answers) : undefined;
    if (alone && pause.askers.includes(alone.id)) {
      conv.pause = { ...pause, askers: pause.askers.filter((id) => id !== alone.id) };
      this.store.saveMeta(conv);
      this.emitConversation(conv);
      const participants = pause.participants.flatMap((id) => byId(id) ?? []);
      return {
        schedule: {
          participants: participants.length ? participants : activeFallback(),
          round: pause.round,
          rounds: pause.rounds,
          first: [{ agent: alone }],
          hopsLeft: conv.settings.maxHops,
          answering: new Set([alone.id]),
          waiting: conv.pause,
        },
      };
    }
    const askers = pause.askers.flatMap((id) => byId(id) ?? []);
    const skip = replies.length === 0;
    const rest = pause.rest.flatMap((r) => {
      const agent = byId(r.agentId);
      return agent ? [{ agent, handedBy: r.handedBy }] : [];
    });
    // Skipped, the others go on without the askers; a skill's run (`direct`) has no others: its member goes on,
    // alone, without the answer, rather than the whole team starting afresh (`askersGoOn()`).
    const first = [...(askersGoOn(skip, Boolean(pause.direct)) ? askers.map((agent) => ({ agent })) : []), ...rest];
    if (!first.length && (pause.mode === 'relay' || pause.round >= pause.rounds)) return {};
    const participants = pause.participants.flatMap((id) => byId(id) ?? []);
    return {
      schedule: {
        participants: participants.length ? participants : activeFallback(),
        round: pause.round,
        rounds: pause.rounds,
        first,
        // The user stepped in: the relay's handoffs count afresh, as for a new message.
        hopsLeft: conv.settings.maxHops,
        answering: new Set(skip ? [] : askers.map((a) => a.id)),
      },
    };
  }

  /** One agent turn: build its prompt, run the CLI, stream into a new chat message. */
  private async turn(conv: Conversation, agent: AgentConfig, run: Run, info: TurnInfo): Promise<ChatMessage> {
    info.followUp = run.followUp;
    if (run.direct) info.direct = true;
    // Harness Relay stopping cut its last turn off: it carries on, told so once.
    if (run.cutOff?.delete(agent.id)) info.cutOff = true;
    // A turn of its put off until its plan's usage limit resets is moot now that it takes one (`makeUpTurn()`).
    this.dropLimitRetry(conv, agent.id);
    const agentRunner = runnerFor(agent.provider, this.settings.customAcp);
    if (!agentRunner || !memberCanSpeak(this.isPaused(agent.provider))) {
      const msg: ChatMessage = {
        id: randomUUID(),
        author: { kind: 'agent', agentId: agent.id },
        agentName: agent.name,
        provider: agent.provider,
        parts: [],
        createdAt: this.clock(),
        status: 'error',
        error: !agentRunner ? t().unknownProvider(agent.provider) : t().memberPausedTurn(this.pausedLabel(agent.provider)),
      };
      conv.messages.push(msg);
      this.store.saveMessage(conv.id, msg, true);
      this.hub.emit(conv.id, { type: 'message', message: msg });
      this.emitStatus(conv.id);
      return msg;
    }
    const state: AgentSessionState = (conv.agentState[agent.id] ??= { seen: [] });
    const lastProvider = state.provider;
    // The account it runs as: one that was removed is the default account. A session is kept in its
    // CLI's home, which is the account's, so another CLI or another account starts a new one. Another account
    // of its CLI may take over the turn when this one's model keeps failing (`moveTo`), and the next turns stay
    // there while its own is passed over (`awayFrom()`), in the session they have there.
    const ownAccount = this.settings.resolveAccount(agent.provider, agent.account);
    const away = this.awayFrom(conv.id, agent, ownAccount);
    let account = away?.to.account ?? ownAccount;
    if (state.provider && (state.provider !== agent.provider || (state.account ?? '') !== account)) {
      state.sessionId = undefined;
      state.seen = [];
    }
    state.provider = agent.provider;
    if (account) state.account = account;
    else delete state.account;
    // Claude Code, Codex and Grok run on one of the user's endpoints or on their own service. A session
    // made on another one is not resumed: its context (Claude's signed thinking, Grok's session model)
    // belongs to that backend, and Grok would stay on an endpoint's model when the member's model is
    // the CLI's default. The run's model is the one `attempt` gets from `modelFor`, which for these CLIs
    // asks nothing: worked out here without waiting, so that in parallel mode every member's reply is
    // still added in the team's order.
    if (isEndpointCli(agent.provider)) {
      const model = agent.model?.trim() || this.settings.defaultModel(agent.provider, account) || undefined;
      const backend = endpointModel(this.settings.backendsFor(agent.provider), model)?.endpoint.id;
      if (state.sessionId && (state.backend ?? '') !== (backend ?? '')) {
        state.sessionId = undefined;
        state.seen = [];
      }
      if (backend) state.backend = backend;
      else delete state.backend;
    } else {
      delete state.backend;
    }
    // A member whose CLI's latest run had a lower permission (read-only → edit → full; not recorded
    // counts as read-only) does not resume its session: it starts a fresh one, the chat
    // from Harness Relay's own record, and an open agent's state folder (one per CLI and member) is
    // emptied, so nothing a run with less permission wrote (into its session, or a cache that loads
    // code) is read with more. Kept per CLI: the folder of a CLI the member left keeps what it wrote.
    // The same when an open agent's home moved since that run (Settings → Advanced → Members' work history): its session
    // is in the other home, and the folder in this one may hold what an older run, at any permission,
    // left there. All of it is recorded in the database before the run, never in a file the agent can
    // write, and the flag that the folder must be emptied stays there until it has been.
    // Defense-in-depth for external-bot runs: always re-clamp against the live `maxPermission`
    // ceiling (and protected-folder refusal when lowered to `edit`) so a downgrade while queued,
    // handing off via `answerNext`, or restarting immediately applies to BOTH file permission
    // (`full` -> `edit`/`read-only`, `edit` -> `read-only`) AND Approve-for-me (`auto` -> `edit`/`read-only`).
    const effectiveConvPerm = run.externalBot
      ? this.effectiveExternalBotPerm(conv)
      : { permission: conv.settings.permission, approvals: conv.settings.approvals };
    const basePermission = effectiveMemberPermission(effectiveConvPerm.permission, agent.permission);
    const autonomousBudgetRun = this.isAutonomousRun(run);
    const unattendedRun = this.isUnattendedRun(run);
    const editAllowed =
      basePermission !== 'full' ||
      !unattendedRun ||
      relayFolderRefusal({ ...conv.settings, permission: 'edit' }, agentFolderOptions(this.settings)) === undefined;
    const permission = effectiveTurnPermission(basePermission, unattendedRun, editAllowed, Boolean(run.forcedReadOnly));
    const memberApprovals = effectiveMemberApprovals(permission, effectiveConvPerm.approvals, undefined);
    const isolatedState = isOpenProvider(agent.provider) || isCustomAcpProvider(agent.provider);
    const home = isolatedState ? this.settings.openAgentHome(agent.provider) : undefined;
    // Saved before the record per CLI: the latest run's permission, when it was on this CLI.
    const lastRun = state.byCli
      ? state.byCli[agent.provider]
      : lastProvider === agent.provider && state.permission
        ? { permission: state.permission }
        : undefined;
    // A latest run recorded without its home (before homes were recorded) counts as in another one.
    const moved = home !== undefined && lastRun !== undefined && lastRun.home !== home;
    const raised = permissionAbove(permission, lastRun?.permission ?? 'read-only') || moved;
    if (raised && state.sessionId) {
      state.sessionId = undefined;
      state.seen = [];
    }
    const mustEmpty = isolatedState && (raised || lastRun?.mustEmpty === true);
    const ran = { permission, ...(home ? { home } : {}) };
    state.permission = permission;
    state.byCli = { ...state.byCli, [agent.provider]: { ...ran, ...(mustEmpty ? { mustEmpty: true } : {}) } };
    this.store.saveAgentState(conv.id, agent.id, state);
    /** Why the turn cannot run: the member's state folder could not be emptied. */
    let notEmptied: AgentRunError | undefined;
    if (mustEmpty) {
      try {
        emptyStateFolder(home!, stateKeys.member(conv.id, agent.id));
        state.byCli[agent.provider] = ran;
        this.store.saveAgentState(conv.id, agent.id, state);
      } catch (err) {
        notEmptied = new AgentRunError(
          t().openStateNotEmptied(providerLabel(agent.provider, this.settings.customAcp.list()), (err as Error).message),
        );
      }
    }
    /** The run is told its state is fresh on the first attempt only (a fresh retry runs at the same permission). */
    let emptyState = mustEmpty;

    const scheduleSource = run.unattended ? (run.unattended === conv.id ? conv : this.store.get(run.unattended)) : undefined;
    const msg: ChatMessage = {
      id: randomUUID(),
      author: { kind: 'agent', agentId: agent.id },
      agentName: agent.name,
      provider: agent.provider,
      createdAt: Date.now(),
      parts: [],
      status: 'streaming',
      usageQuestionId: run.usageQuestionId,
      meta: info.mode === 'relay' ? {} : { round: info.round },
      ...(scheduleSource?.schedule?.id ? { scheduleId: scheduleSource.schedule.id } : {}),
      ...(autonomousBudgetRun ? { autonomous: true as const } : {}),
      // A tracking schedule's run: kept with the reply (also one that fails), so a Retry or Continue of it goes on with the goal.
      ...(run.tracking && this.trackingSource(run) ? { tracked: runOf(run.tracking) } : {}),
    };
    conv.messages.push(msg);
    this.store.saveMessage(conv.id, msg, true);
    run.active.add(agent.id);
    run.turns.add(msg.id);
    this.hub.emit(conv.id, { type: 'message', message: msg });
    this.emitStatus(conv.id);

    // Where this agent works (the first working directory, the others beside it), and the state of
    // each repository before its turn (to record what it changed).
    const roots = rootsOf(run.ws);
    /** Its worktree of each repository, in parallel mode (or the team's, which it works in). */
    const wts: AgentWorktree[] = [];
    let cwd = run.ws.folders?.[0]?.cwd ?? conv.settings.cwd;
    let addDirs = run.ws.folders ? run.ws.folders.slice(1).map((f) => f.cwd) : (conv.settings.extraCwds ?? []);
    let workspace: BriefingWorkspace = { kind: 'shared' };
    let before: Map<string, { commit: string; tree?: string }> | undefined;
    let setupError: unknown = notEmptied;
    // A repository whose changes this turn cannot record (git refused it, say: a link in its git folder)
    // is said in the reply, not only in the server's log: the user would see no changes and not know why.
    const unrecorded = (root: string, err: unknown) => {
      console.warn(`[orchestrator] could not record changes in ${root}:`, (err as Error).message);
      const text = t().changesNotRecorded(root, (err as Error).message);
      if (msg.parts.some((p) => p.type === 'notice' && p.text === text)) return;
      msg.parts.push({ type: 'notice', text });
      this.hub.emit(conv.id, { type: 'message', message: msg });
      this.store.saveMessage(conv.id, msg, true);
    };
    // The project's changes since its team's worktree's base, brought into it first (a project's chat), before
    // the turn's starting point is taken: they are the project's, not this member's.
    const brought = run.ws.team
      ? await this.bringProjectIn(conv).catch((err: Error) => {
          console.warn("[orchestrator] could not bring a project's changes into a chat's worktree:", err.message);
          return undefined;
        })
      : undefined;
    try {
      // Settings from before the check (or changed since): edit mode in Harness Relay's own folder.
      const refusal = relayFolderRefusal(conv.settings, agentFolderOptions(this.settings));
      if (refusal) throw new AgentRunError(refusal);
      if (run.ws.isolated) {
        // Its own in parallel mode; the team's, which every member works in, when it has them.
        const own = conv.worktrees[run.ws.team ? TEAM_WORKTREE : agent.id] ?? [];
        for (const root of roots) {
          const wt = own.find((w) => w.root === root);
          if (!wt) throw new AgentRunError(run.ws.team ? t().noTeamWorktree : t().noWorktree);
          wts.push(wt);
        }
        const folders = run.ws.folders!.map((f) => {
          const wt = wts.find((w) => w.root === f.root)!;
          return { cwd: worktreeCwd(f.root, f.cwd, wt.path), userCwd: f.cwd, branch: wt.branch, base: wt.base };
        });
        cwd = folders[0]!.cwd;
        addDirs = folders.slice(1).map((f) => f.cwd);
        // The folder each repository is named by: the first working directory in it.
        const named = (root: string) => run.ws.folders!.find((f) => f.root === root)!.cwd;
        workspace = run.ws.team
          ? { kind: 'team', folders, ...(projectFolderOf(this.store, conv) ? { project: true } : {}) }
          : {
              kind: 'isolated',
              folders,
              teammates: conv.agents.flatMap((a) => {
                if (a.id === agent.id) return [];
                const theirs = roots.map((root) => conv.worktrees[a.id]?.find((w) => w.root === root && !w.needsReset));
                if (!theirs.length || theirs.some((w) => !w)) return [];
                return [{ name: a.name, branch: theirs[0]!.branch, bases: theirs.map((w) => ({ folder: named(w!.root), base: w!.base })) }];
              }),
            };
      }
    } catch (err) {
      setupError = err; // reported as this turn's error below
    }
    try {
      if (run.ws.isolated && !setupError) {
        before = new Map();
        for (const wt of wts) before.set(wt.root, { commit: await worktreeHead(wt.root, wt.branch) });
      } else if (!run.ws.isolated && roots.length && !setupError) {
        // (A turn whose setup failed runs no agent: nothing to record, and a first snapshot of a large
        // folder, which hashes and writes all its files, would only hold its error back.)
        before = new Map();
        // Each repository on its own: one that cannot be snapshotted keeps the others' changes recorded.
        for (const root of roots) {
          try {
            // A first one (no warm-up came before it) hashes and writes every file: the chat says so.
            const first = !trackingReady(root, this.snapshotExcludes());
            before.set(
              root,
              first
                ? await this.preparing(conv.id, () => snapshot(root, this.snapshotExcludes()))
                : await snapshot(root, this.snapshotExcludes()),
            );
          } catch (err) {
            unrecorded(root, err);
          }
        }
      }
    } catch (err) {
      before = undefined;
      console.warn('[orchestrator] could not snapshot before turn:', (err as Error).message);
    }

    let textOpen = false;
    /** The turn's file changes are in `msg.changes` as they are now (a run since may change more). */
    let changesKept = false;
    const recordChanges = async () => {
      if (!before) return;
      const earlier = msg.changes;
      try {
        msg.changes = await this.captureChanges(conv.id, before, run.ws.isolated ? wts : undefined, agent, unrecorded);
        if (msg.changes?.some((c) => !c.isolated && c.files.length)) this.markChecksStale(conv);
        // A project's chat: what its team wrote in its worktree waits to be shared (the board's Share with the project).
        // Not when the reply shared them itself (its share comes first, `shareFromReply()`).
        const sharedNow = msg.parts.some(
          (p) => p.type === 'task' && p.actions.some((a) => a.kind === 'share' && (a.status === 'shared' || a.reason === 'nothing')),
        );
        if (msg.changes?.some((c) => c.isolated && c.files.length) && !sharedNow && projectFolderOf(this.store, conv))
          this.store.setTaskUnshared(conv.id, true);
        // Recorded again (the run that asked for left-out cards changed files too): the first snapshot is not kept.
        for (const c of earlier ?? []) {
          if (c.head !== c.base && msg.changes?.find((n) => n.root === c.root)?.head !== c.head)
            await forgetCommits(c.root, conv.id, [c.head]);
        }
      } catch (err) {
        console.warn('[orchestrator] could not record changes:', (err as Error).message);
      }
      changesKept = true;
    };
    /**
     * The running attempt, none between attempts: its member's session as it found it, what it gives that session, the
     * reply's parts from before it (what the member says in this attempt comes after them), and whether what the member
     * said was saved (`saidNow()`).
     */
    let running:
      | {
          before: Pick<AgentSessionState, 'sessionId' | 'seen'>;
          given: readonly string[];
          partsBefore: ReadonlySet<MessagePart>;
          saidSaved: boolean;
        }
      | undefined;
    /** The session a fresh retry set aside while the member said nothing in the one replacing it, and its account. */
    let kept: (Pick<AgentSessionState, 'sessionId' | 'seen'> & { account: string }) | undefined;
    /** The member said or did something in the running attempt: a part of the reply that was not there as it began. */
    const saidInAttempt = () =>
      Boolean(running && msg.parts.some((p) => p.type !== 'notice' && p.type !== 'memory-recalled' && !running!.partsBefore.has(p)));
    /**
     * What the member's session record holds now (`attemptSession()`, the one decision of it). With `aside`, what the
     * turn would leave of it if it ended now, a crash included: the session a fresh retry set aside (in the account the
     * turn is in now) comes back while the turn has none the member spoke in. Without, the session the turn's next
     * attempt goes on with (a fresh retry's, not the one it set aside).
     */
    const sessionRecord = (aside: boolean) =>
      attemptSession({
        before: running?.before ?? { sessionId: state.sessionId, seen: state.seen },
        sessionId: state.sessionId,
        given: running?.given ?? state.seen,
        steered: running ? steered : [],
        said: saidInAttempt(),
        own: msg.id,
        ...(aside && kept && kept.account === account ? { aside: kept } : {}),
      });
    /** The session record the database holds, as `saveSession()` saved it last (the turn saved it whole as it began). */
    let savedRecord = JSON.stringify([state.sessionId ?? null, state.seen]);
    /**
     * Saves what the turn would leave of its member's session (`sessionRecord(true)`) when it changed, so that a crash
     * leaves what a failure would; with the rest of its state (its account, which matters only with the session it is
     * for). A failed write is tried again at the next change, and never ends the turn.
     */
    const saveSession = () => {
      const now = sessionRecord(true);
      const key = JSON.stringify([now.sessionId ?? null, now.seen]);
      if (key === savedRecord) return;
      try {
        this.store.saveAgentState(conv.id, agent.id, { ...state, sessionId: now.sessionId, seen: now.seen });
        savedRecord = key;
      } catch (err) {
        console.warn("[orchestrator] could not save a member's session:", (err as Error).message);
      }
    };
    /**
     * The member said or did something in the running attempt: what that leaves of its session is saved, once, after the
     * reply that says it (written at once, not at the store's next flush), so a crash never leaves the one without the other.
     */
    const saidNow = () => {
      if (!running || running.saidSaved || !saidInAttempt()) return;
      running.saidSaved = true;
      try {
        this.store.flush(conv.id);
      } catch (err) {
        console.warn('[orchestrator] could not save a reply:', (err as Error).message);
      }
      saveSession();
    };
    /** Every change to the reply in the turn is saved through here, so that what the member says is in its session record too. */
    const saveReply = (whole?: boolean) => {
      this.store.saveMessage(conv.id, msg, whole);
      saidNow();
    };
    /** Approval requests of this turn still waiting for the user (expired when the turn ends). */
    const waiting = new Set<string>();
    /** The turn's cleanup has started: a request that comes now is refused without asking. */
    let turnOver = false;
    /** The project's folder, when this attempt's run was given it to read (`projectReadDirs()`): the review is told so. */
    let readRoot: string | undefined;
    /**
     * The model and effort this turn runs on: the member's own, until its model keeps failing and the turn moves to
     * another (`moveTo`); `ranModel` the one its latest attempt ran (the effective one, the CLI's default named).
     */
    let modelChoice = away ? away.to.model : agent.model;
    let effortChoice = away ? away.effort : agent.effort;
    let ranModel: string | undefined;
    /** Every model (on an account) this turn ran on: never moved back to. */
    const triedAssignments = new Set<string>();
    /** Harness Relay's own notes about trying the turn again or moving it, kept through a fresh attempt. */
    const recoveryNotes: MessagePart[] = [];
    /** Messages the user sent into this attempt's running turn (steering): seen once the turn ends well. */
    let steered: string[] = [];
    /** How the turn ended, for a message its CLI took as it was ending (`took` comes after it then). */
    let outcome: 'done' | 'failed' | undefined;
    /**
     * What the reply's applied project blocks still owe until its turn ends: the wake of the chats its messages name, put
     * off while it is asked to write some again, and the note of those not sent or applied; `from`, the part from which
     * its blocks were not taken yet (a stray stays in the text, never taken twice: parts are only ever added after it, and
     * one taken out before it leaves it past the end, never short). Settled where the turn ends, or in its failure path
     * should it fail in between.
     */
    let owed: { wake: boolean; undone: readonly TaskUndone[]; from: number } | undefined;
    /** The reply's sending, from when its blocks are taken until its wake is settled: done once, however the turn ends. */
    let sending: SendingHold | undefined;
    const took = (messageId: string) => {
      if (!outcome) {
        steered.push(messageId);
        // The session holds it too, once the member said something in the running attempt.
        saveSession();
      } else if (outcome === 'done' && !state.seen.includes(messageId)) {
        state.seen.push(messageId);
        this.store.saveAgentState(conv.id, agent.id, state);
      }
      // A failed turn: its messages are offered again, this one too.
    };
    /** The attempt's inactivity watchdog (`TurnHeartbeat`): every event of the CLI's counts, a tool call holds it. */
    let activeHeartbeat: TurnHeartbeat | undefined;
    /** Generated media (images, audio, video) persisted during this turn (reset on fresh retry), reconciled into `msg.parts` when the turn settles. */
    const generatedMedia: SavedGeneratedMedia[] = [];
    /** Active attempt's working directories and environment, for validating file-backed generated media (`savedPath`). */
    let activeMediaContext: { cwd: string; addDirs?: readonly string[]; env?: NodeJS.ProcessEnv } = {
      cwd,
      addDirs,
    };
    const takeEvent = (e: AgentEvent) => {
      activeHeartbeat?.beat(e.type === 'tool_start' ? { start: e.id } : e.type === 'tool_end' ? { end: e.id } : undefined);
      switch (e.type) {
        case 'session':
          if (state.sessionId !== e.sessionId) {
            state.sessionId = e.sessionId;
            // Kept even if the server dies mid-turn, as a failure now would leave it (`attemptSession()`): one it
            // resumed, under this id; one it began, only once the member says something there.
            saveSession();
          }
          return;
        case 'text': {
          // A subagent's calls that came in since the text began do not close it: it goes on in its part.
          let at = msg.parts.length - 1;
          while (textOpen && at > 0 && msg.parts[at].type === 'tool' && (msg.parts[at] as { parentId?: string }).parentId) at--;
          const last = msg.parts[at];
          if (textOpen && last?.type === 'text') last.text += e.text;
          else {
            msg.parts.push({ type: 'text', text: e.text });
            at = msg.parts.length - 1;
          }
          textOpen = true;
          this.hub.emit(conv.id, { type: 'delta', messageId: msg.id, partIndex: at, text: e.text });
          break;
        }
        case 'text_end':
          textOpen = false;
          return;
        case 'plan':
          // Replacing an existing to-do list does not close a streaming text block.
          if (!msg.parts.some((part) => part.type === 'plan')) textOpen = false;
          this.activity(conv.id, msg, e);
          return;
        case 'thinking':
        case 'notice':
          textOpen = false;
          this.activity(conv.id, msg, e);
          return;
        case 'tool_start':
          // A subagent's call goes inside the call that started it, not between the agent's words.
          if (!e.parentId) textOpen = false;
          this.activity(conv.id, msg, e);
          return;
        case 'tool_end':
          this.activity(conv.id, msg, e);
          return;
        case 'media': {
          const saved = persistGeneratedMedia(e, {
            dir: attachmentsDir(conv.id),
            allowedPathRoots: allowedGeneratedMediaRoots({
              provider: agent.provider,
              cwd: activeMediaContext.cwd,
              addDirs: activeMediaContext.addDirs,
              env: activeMediaContext.env,
              sessionId: state.sessionId,
            }),
            alreadySavedCount: generatedMedia.length,
          });
          if (!saved) return;
          // Always defer Markdown embedding to `finalizeGeneratedMedia()` (run after `[ASK_USER]`,
          // `<steps>`, `<progress>`, and handoff markers are parsed in both normal and aborted paths)
          // so trailing inline media (e.g. Pi `message_end`, streamed Claude `assistant`, or ACP chunks)
          // never hides reply markers or duplicates an embed the agent writes itself.
          generatedMedia.push(saved);
          return;
        }
      }
      saveReply();
    };
    const onEvent = (e: AgentEvent) => {
      takeEvent(e);
      // An event that went into the reply without saving it here (an activity, saved where it is shown).
      saidNow();
    };

    // Ask the user in the chat; the CLI waits until they answer (or the run is stopped). In a run a
    // schedule started, only what the conversation always allows goes through; the rest is refused.
    // With "Approve for me", the lead agent reviews each request first: what it approves goes through
    // (in a schedule's run too), and the user is asked about the rest as before. A CLI that stops
    // waiting for the answer while its turn goes on (`withdrawn`, from its adapter) has its card say so
    // at once: neither the user's answer nor the lead agent's verdict would reach it any more.
    const inheritsConvRules = !run.forcedReadOnly && memberInheritsConvAllowRules(effectiveConvPerm.permission, agent.permission);
    const requestApproval =
      effectiveConvPerm.approvals === 'deny'
        ? undefined
        : async (req: ApprovalRequest, withdrawn?: AbortSignal): Promise<ApprovalAnswer> => {
            // Asked after the turn ended (a request queued behind another one, say): it expired, as
            // the turn's own waiting requests did. No card is shown, and nothing can lock the folder.
            // Withdrawn before it was asked: nobody waits for an answer.
            if (turnOver || withdrawn?.aborted) return { allow: false };
            // Keys come from the command as it will run; `detail` may be tidied up for display.
            // A request nothing tells apart gets no keys: no "always allow" (it would allow every such request).
            // A member capped stricter than the conversation (or a forced read-only turn) neither inherits nor writes conversation-wide allow rules.
            // Commands running outside the sandbox NEVER inherit or persist conversation-wide allow rules.
            const outsideSandbox = Boolean(req.outsideSandbox);
            const keys =
              req.noRule || !inheritsConvRules || outsideSandbox ? [] : approvalKeys(req.kind, req.command ?? req.detail, req.tool);
            const blockedFolder = this.blockedFolderForGrant(conv, run, agent, req, unattendedRun);
            const canExplain = mayExplainApproval({
              isPending: true,
              unattended: unattendedRun,
              hasDetails: !nothingToReview(req),
            });
            const part: Extract<MessagePart, { type: 'approval' }> = {
              type: 'approval',
              id: randomUUID(),
              kind: req.kind,
              tool: req.tool,
              detail: req.detail,
              reason: req.reason,
              ruleLabel: keys.join(', ') || undefined,
              ...(req.kind === 'command' && keys.length && exactLineRule(req.command ?? req.detail ?? '') ? { ruleExact: true } : {}),
              ...(outsideSandbox ? { outsideSandbox: true } : {}),
              ...(blockedFolder ? { blockedFolder } : {}),
              ...(!canExplain ? { noExplain: true } : {}),
              ...(req.readOnlySandbox ? { readOnlySandbox: true } : {}),
              status: 'pending',
            };
            textOpen = false;
            msg.parts.push(part);
            const allowRuleOk = allowRuleApplies(
              effectiveConvPerm.permission,
              agent.permission,
              unattendedRun,
              Boolean(run.forcedReadOnly),
              outsideSandbox,
            );
            if (allowRuleOk && isAllowed(conv.allowRules, req.kind, keys)) {
              const busy = req.noLock ? undefined : this.lockForApproval(conv, run);
              Object.assign(part, busy ? { status: 'denied', note: busy } : { status: 'allowed', always: true, auto: true });
              this.hub.emit(conv.id, { type: 'message', message: msg });
              saveReply(true);
              return busy ? { allow: false, note: busy } : { allow: true };
            }
            // Unattended/autonomous runs NEVER bypass approvals via `conv.allowRules` and NEVER invoke
            // Approve-for-me (`startReview()` / decisionModel / lead agent). When `run.refuseApprovals` is
            // set, refuse immediately; otherwise wait explicitly for the human on the approval card.
            if (run.refuseApprovals) {
              Object.assign(part, { status: 'denied', note: t().scheduleRefused });
              this.hub.emit(conv.id, { type: 'message', message: msg });
              saveReply(true);
              return { allow: false, note: UNATTENDED_REFUSAL };
            }
            const review =
              memberApprovals === 'auto' && !unattendedRun
                ? this.startReview(conv, run, agent, req, [cwd, ...addDirs], msg, readRoot)
                : undefined;
            if (review) part.review = review.first;
            const reviewing = part.review?.status === 'reviewing';
            this.hub.emit(conv.id, { type: 'message', message: msg });
            saveReply(true);

            waiting.add(part.id);
            // On the watchdog of the attempt that asks: an answer never ends a wait on another attempt's.
            const endWait = activeHeartbeat?.waitStarted();
            type Answer = ApprovalAnswer & { expired?: boolean; withdrawn?: boolean };
            let explainStop: AbortController | undefined;
            let grantedFolder: string | undefined;
            let yieldedApprovalSeat = false;
            let answer: Answer;
            try {
              answer = await new Promise<Answer>((resolve) => {
                const onAbort = () => pending.resolve({ allow: false, expired: true });
                const onWithdrawn = () => pending.resolve({ allow: false, withdrawn: true });
                run.abort.signal.addEventListener('abort', onAbort, { once: true });
                withdrawn?.addEventListener('abort', onWithdrawn, { once: true });
                const startExplain = canExplain
                  ? () => {
                      if (pending.done || this.approvals.get(part.id) !== pending) return;
                      if (part.explain?.status === 'explaining' || part.explain?.status === 'done') return;
                      explainStop?.abort();
                      explainStop = new AbortController();
                      const explainSignal = AbortSignal.any([run.abort.signal, explainStop.signal]);
                      part.explain = { status: 'explaining' };
                      this.hub.emit(conv.id, { type: 'message', message: msg });
                      saveReply(true);
                      const lang = currentLang();
                      void withLang(lang, () => this.runApprovalExplain(conv, agent, req, [cwd, ...addDirs], explainSignal, readRoot)).then(
                        (res) => {
                          if (pending.done || this.approvals.get(part.id) !== pending || explainSignal.aborted) return;
                          part.explain =
                            'failed' in res
                              ? { status: 'failed', error: res.failed }
                              : {
                                  status: 'done',
                                  ...(res.summary ? { summary: res.summary } : {}),
                                  ...(res.whyOutside ? { whyOutside: res.whyOutside } : {}),
                                  ...(res.risk ? { risk: res.risk } : {}),
                                  ...(res.suggestion ? { suggestion: res.suggestion } : {}),
                                };
                          this.hub.emit(conv.id, { type: 'message', message: msg });
                          saveReply(true);
                        },
                      );
                    }
                  : undefined;
                const grantFolder = blockedFolder
                  ? () => {
                      // Re-check all safety gates at answer time (state may have changed while waiting).
                      const verified = this.blockedFolderForGrant(conv, run, agent, req, unattendedRun);
                      if (!verified) throw new HttpError(409, t().approvalGrantFolderUnavailable);
                      const nextExtra = [...(conv.settings.extraCwds ?? []), verified];
                      conv.settings = { ...conv.settings, extraCwds: nextExtra };
                      this.store.saveMeta(conv);
                      this.emitConversation(conv);
                      this.warmTracking(conv);
                      grantedFolder = verified;
                      return verified;
                    }
                  : undefined;
                const pending = {
                  convId: conv.id,
                  reviewing,
                  explain: startExplain,
                  grantFolder,
                  /** Answered: a verdict that lands in the same moment changes nothing. */
                  done: false,
                  resolve: (a: Answer) => {
                    if (pending.done) return;
                    pending.done = true;
                    this.approvals.delete(part.id);
                    run.abort.signal.removeEventListener('abort', onAbort);
                    withdrawn?.removeEventListener('abort', onWithdrawn);
                    resolve(a);
                  },
                };
                this.approvals.set(part.id, pending);
                this.emitStatus(conv.id);
                if (run.abort.signal.aborted) onAbort();
                else if (withdrawn?.aborted) onWithdrawn();
                // Approved before it was shown (the same request earlier in the run): it goes through at once.
                else if (part.review?.status === 'approved') pending.resolve({ allow: true });
                else {
                  // P2 B12: waiting on human approval yields the global execution seat immediately.
                  yieldedApprovalSeat = this.admission.yieldSeat(conv.id, this.settings.limits().globalMaxConcurrentRuns);
                  this.hub.emitGlobal({ type: 'attention_changed', conversationId: conv.id, at: Date.now() });
                  if (!reviewing && externalBotNeedsUserEmitAllowed(Boolean(run.notifiedApprovalWait))) {
                    run.notifiedApprovalWait = true;
                    this.emitExternalBotEvent(conv, 'needs_user', `Approval needed: ${part.tool || part.detail || part.kind}`, true);
                  }
                  if (reviewing)
                    void review!.verdict.then((v) => {
                      // Answered meanwhile (by the user, or the run ended): the review is moot.
                      if (pending.done || this.approvals.get(part.id) !== pending) return;
                      part.review = v;
                      if (v.status === 'approved') return pending.resolve({ allow: true });
                      // Now it waits for the user.
                      pending.reviewing = false;
                      this.hub.emit(conv.id, { type: 'message', message: msg });
                      saveReply(true);
                      this.emitStatus(conv.id);
                      if (externalBotNeedsUserEmitAllowed(Boolean(run.notifiedApprovalWait))) {
                        run.notifiedApprovalWait = true;
                        this.emitExternalBotEvent(conv, 'needs_user', `Approval needed: ${part.tool || part.detail || part.kind}`, true);
                      }
                    });
                }
              });
            } finally {
              endWait?.();
            }
            if (yieldedApprovalSeat && !run.abort.signal.aborted && !turnOver) {
              await this.admission
                .reacquire(conv.id, 'resume', this.settings.limits().globalMaxConcurrentRuns, run.abort.signal)
                .catch(() => undefined);
            }
            review?.stop();
            explainStop?.abort();
            // The user answered before the lead agent did.
            if (part.review?.status === 'reviewing') delete part.review;
            if (part.explain?.status === 'explaining') delete part.explain;
            waiting.delete(part.id);
            this.approvals.delete(part.id);
            // Reset per-run approval-wait coalescing ONLY when no other parallel turn on this conversation is still waiting.
            if (![...this.approvals.values()].some((a) => a.convId === conv.id && !a.reviewing)) {
              run.notifiedApprovalWait = false;
            }
            const busy = answer.allow && !req.noLock ? this.lockForApproval(conv, run) : undefined;
            if (busy) answer = { allow: false, note: busy };
            // What the reviewer would have approved, the lock refused: not approved after all.
            if (busy && part.review?.status === 'approved') delete part.review;
            part.status = answer.expired ? 'expired' : answer.withdrawn ? 'withdrawn' : answer.allow ? 'allowed' : 'denied';
            // One the lead agent flagged, or one running outside the sandbox, is allowed this once only:
            // a rule would let every request like it through from now on, unreviewed. A member capped
            // stricter than the conversation never persists conversation-wide allow rules either.
            if (
              answer.allow &&
              mayAddAllowRule({
                userClickedAlways: Boolean(answer.always),
                wasAutoReviewed: part.review?.status === 'approved',
                wasFlagged: part.review?.status === 'flagged',
                isOpaque: keys.length === 0,
                outsideSandbox,
                inheritsConvRules,
              })
            ) {
              part.always = true;
              const rules = conv.allowRules ?? [];
              for (const key of keys) if (!isAllowed(rules, req.kind, [key])) rules.push({ kind: req.kind, key });
              conv.allowRules = rules;
              this.store.saveMeta(conv);
            }
            if (grantedFolder) {
              part.grantedFolder = grantedFolder;
            } else if (!answer.allow && answer.note?.trim()) {
              part.note = answer.note.trim();
            }
            this.hub.emit(conv.id, { type: 'message', message: msg });
            saveReply(true);
            this.emitStatus(conv.id);
            return { allow: answer.allow, note: answer.note?.trim() || part.note };
          };

    // Harness Relay's own tools, in a turn that has them: a CLI's own question about one (its name exactly
    // the gateway's: `mcp__relay__mail_search`, Codex's `relay:mail_search`) is answered yes, with no card,
    // also in a run nobody may be watching. The gateway decides as the call reaches it, by the tool's tier:
    // a read runs, an act is asked about there (with what it will do, as the page or the account says it),
    // a send waits in the outbox. The CLI's own card would show its arguments only, and a scheduled run
    // would refuse even a read. Every other question goes on as before.
    const gatewayNames = this.gateway?.toolNames() ?? [];
    const cliApproval = (relayOn: boolean): RunOptions['requestApproval'] =>
      relayOn
        ? async (req: ApprovalRequest, withdrawn?: AbortSignal): Promise<ApprovalAnswer> =>
            gatewayToolNamed(gatewayNames, req, agent.provider)
              ? { allow: true }
              : requestApproval
                ? requestApproval(req, withdrawn)
                : { allow: false }
        : requestApproval;
    const toOutbox = (o: { tool: string; title: string; preview: OutboxItem['preview']; args: Record<string, unknown> }): OutboxItem => {
      const { item, existing } = this.outbox!.add(
        { convId: conv.id, messageId: msg.id, agentId: agent.id, agentName: agent.name, tool: o.tool, title: o.title, preview: o.preview },
        o.args,
      );
      if (!existing) {
        textOpen = false;
        msg.parts.push({ type: 'outbox', id: item.id, tool: item.tool, title: item.title, preview: item.preview, status: 'pending' });
        this.hub.emit(conv.id, { type: 'message', message: msg });
        saveReply(true);
      }
      return item;
    };

    // A hand-over of the chat's browser (`browser_hand_over`): its card in the reply, which the browser keeps
    // up to date; the conversation waits for the user while it is pending or in their hands. Only where
    // someone may be asked, as approvals are: never in a run nobody watches.
    const turnHandovers = new Map<string, HandoverPart>();
    const handoverCard =
      requestApproval && !run.refuseApprovals
        ? (part: HandoverPart) => {
            textOpen = false;
            msg.parts.push(part);
            this.handovers.set(part.id, conv.id);
            turnHandovers.set(part.id, part);
            // On the watchdog of the attempt that handed the browser over: its end never ends a wait of a later one.
            const endWait = activeHeartbeat?.waitStarted();
            this.hub.emit(conv.id, { type: 'message', message: msg });
            saveReply(true);
            this.emitStatus(conv.id);
            return {
              update: (change: Partial<HandoverPart>) => {
                Object.assign(part, change);
                if (change.deadline === undefined && 'deadline' in change) delete part.deadline;
                if (part.status !== 'pending' && part.status !== 'active') {
                  this.handovers.delete(part.id);
                  turnHandovers.delete(part.id);
                  endWait?.();
                }
                this.hub.emit(conv.id, { type: 'message', message: msg });
                saveReply(true);
                this.emitStatus(conv.id);
              },
            };
          }
        : undefined;

    // The tokens RLM's sub-model spent on this turn's questions (`llm_query()`), over both attempts.
    const subModel: SubModelTokens = { inputTokens: 0, outputTokens: 0 };
    /** The newest of the task's messages this turn's prompt gave (`taskNow()`): taken once the turn ends well. */
    let taskReadSeq: number | undefined;
    let taskViewCommit: { groupId: string; digest: string; view: import('../shared/taskWake').TaskBoardView } | undefined;
    /** Active project threads whose `expect-reply="yes"` messages were delivered in this turn. */
    let taskExpectingReplies: { threadId: string; title: string }[] = [];
    let spent: ReportedUsage = {};
    let compaction: CompactionUsage | undefined;
    // `repair`: the turn's reply left out cards it needs (`handoffGaps()`), and this one more run of the same
    // session asks for them, in the same reply: its prompt alone, nothing of the chat delivered nor seen.
    // `recovery`: an attempt after one that failed (`turn()`'s loop), told it carries on or is sent again.
    const attempt = async (fresh: boolean, repair?: string, recovery?: Pick<TurnInfo, 'carryOn' | 'resent'>): Promise<void> => {
      if (fresh) {
        state.sessionId = undefined;
        state.seen = [];
        msg.parts = [...recoveryNotes];
        for (const item of generatedMedia) {
          try {
            rmSync(join(attachmentsDir(conv.id), item.filename), { force: true });
          } catch {
            /* best effort */
          }
        }
        generatedMedia.length = 0;
        textOpen = false;
        this.hub.emit(conv.id, { type: 'message', message: msg });
      }
      /** Its member's session as the attempt finds it: the one it resumes (none when it begins one), and what it holds. */
      const before = { sessionId: state.sessionId, seen: state.seen };
      /** The reply as the attempt finds it: what the member says in this attempt is what comes after (`saidInAttempt()`). */
      const partsBefore = new Set(msg.parts);
      /** What the attempt gives its session (a repair, nothing more), its session's `seen` once it runs. */
      let given = state.seen;
      let prompt: string;
      let files: AttachmentPart[] = [];
      // A fresh session's summary names attachments (with their paths): the attachments folder is readable then too.
      let namesAttachments = false;
      /** Compacts older `delta` messages into `<carry_over_snapshot>` when a CLI has a hard per-prompt UTF-8 byte cap. */
      let fitPromptForProvider: ((suffix: string) => string) | undefined;
      /** Deferred `history_compacted` detail so one attempt logs at most one event reflecting what is actually sent. */
      let compactedEvent: { agent: string; omitted: number; kept: number; reason?: string } | undefined;
      const isFreshAttempt = !state.sessionId;
      let recalled: ReturnType<LongTermMemory['recall']> = [];
      if (repair !== undefined) prompt = repair;
      else {
        const seen = new Set(state.seen);
        // Everything this agent hasn't been shown yet, including its own earlier replies when starting fresh.
        // Messages still streaming (parallel peers) stay unseen and are delivered next turn.
        // Of the team checks' results, only the latest: one that later checks replaced is not the team's to fix.
        // The one the user asked this member to fix is shown again, also when it was seen.
        const latest = latestChecks(conv.messages)?.id;
        const delta = conv.messages.filter(
          (m) => m.id !== msg.id && isForwardable(m) && (!m.checks || m.id === latest) && (!seen.has(m.id) || m.id === run.fixChecks),
        );
        // Long-term memory's notes that match what was said, once per session (kept in `seen` with the messages).
        recalled = await this.memory.recallAsync(conv, delta, seen);
        // What Harness Relay noted about its last reply (cards left out of it), told once.
        const noted = notesForAgent(conv, agent.id, msg.id, seen);
        // How what it put in the outbox ended (sent, failed, discarded), and the runs the user tried from the
        // cards of the commands it proposed, told once.
        const outcomes = outboxNotes(conv, agent.id, seen);
        const tried = commandRunNotes(conv, agent.id, seen);
        // The working directory's secrets and fixed commands, told when they changed since this session
        // last heard them (kept in `seen` as `handoffs:<digest>`), never in the briefing (`handoffsNow()`).
        const handoffs = this.handoffsNow(conv, seen);
        // This chat's automation, told when it changed since this session last heard it (`schedule:<digest>`).
        const scheduled = this.scheduleNow(conv, seen);
        // Its task group, told when it changed since this session last heard it, and the task's messages
        // for this thread that came since its last turn (`task:` and `task-read:` keys).
        const tasked = taskNow(this.store, conv, seen, agent, this.settings.limits().projectTaskWakes);
        taskReadSeq = tasked?.readSeq;
        taskViewCommit = tasked?.viewCommit;
        taskExpectingReplies = tasked?.expectingReplies ?? [];
        // Its background jobs still running, told each turn: their ends come as messages of their own.
        const jobsRunning = this.jobs.running(conv.id);
        // A skill the user picked for this member, in a message it has not seen: how to use it (the doctor's report
        // too). Only in the run the skill started (`run.direct`): a later run's fresh session that reads that
        // message again among the history is not told to use it again.
        const pickedSkill = run.direct
          ? delta.findLast((m) => m.author.kind === 'user')?.parts.find((p) => p.type === 'text')?.skill
          : undefined;
        // Several skills: the ones this member uses for the message its run answers, told once (`skillsForTurn()`).
        const several = this.skillsForTurn(conv, run, agent, seen);
        const skillNote =
          pickedSkill?.agentId === agent.id
            ? await this.skillNote(conv, agent, pickedSkill)
            : several
              ? (await Promise.all(several.uses.map((u) => this.skillNote(conv, agent, u)))).join('\n\n')
              : undefined;
        // A fresh session's history past `freshHistoryMaxChars`: its newest messages as they are, a summary of the
        // others (Continue-As-New). They all count as seen, as when sent whole: the session carries the summary on.
        const isFresh = !state.sessionId;
        const fresh = compactFreshHistory(conv, delta, {
          fresh: isFresh,
          maxChars: this.settings.limits().freshHistoryMaxChars,
          renderLength: (m) => renderMessage(conv, m).length,
          ...(run.usageQuestionId ? { answering: run.usageQuestionId } : {}),
        });
        if (fresh.omitted) {
          compactedEvent = { agent: agent.name, omitted: fresh.omitted, kept: fresh.kept.length };
        }
        const wakeHeader = formatWakeHeader(
          wakeReasonsOf({ origin: run.origin, causes: run.wakeReasons, cutOff: Boolean(info.cutOff) }),
          tasked?.messageCount ?? 0,
        );
        const turnBase: TurnInfo = {
          ...info,
          ...recovery,
          ...(wakeHeader ? { wakeHeader } : {}),
          notes: [...noted.notes, ...outcomes.notes, ...tried.notes, ...(brought ? [brought] : [])],
          ...(handoffs ? { handoffs: handoffs.text } : {}),
          ...(scheduled ? { schedule: scheduled.text } : {}),
          ...(tasked?.task !== undefined ? { task: tasked.task } : {}),
          ...(tasked?.taskMessages ? { taskMessages: tasked.taskMessages } : {}),
          ...(jobsRunning.length ? { jobs: jobsRunning.map((j) => jobLine(j.part, Date.now())).join('\n') } : {}),
          ...(skillNote ? { skill: skillNote } : {}),
        };
        prompt = buildTurnPrompt(
          conv,
          agent,
          fresh.kept,
          isFresh,
          {
            ...turnBase,
            ...(fresh.snapshot ? { carryOver: fresh.snapshot } : {}),
          },
          recalled,
        );
        // Its attachments, decided apart from how its history was cut down (`compactFreshHistory()`).
        files = fresh.files;
        namesAttachments = fresh.namesAttachments;
        const promptLimit = providerPromptLimit(agent.provider);
        if (promptLimit && delta.length > 1) {
          fitPromptForProvider = (suffix: string) => {
            const full = prompt + suffix;
            const fullBytes = promptByteLength(full, promptLimit.encoding);
            const exceeds = fullBytes > promptLimit.maxBytes;
            if (!shouldCompactForProviderByteLimit(true, exceeds, delta.length > 1)) return full;
            const shell = buildTurnPrompt(conv, agent, [], isFresh, turnBase, recalled);
            const sepBytes = promptLimit.encoding === 'json-utf8' ? 2 : 1;
            // Headroom for outer JSON quotes, `<copied_history>`/`<chat>` wrappers, header length, and answered-cue qualifiers.
            const fixedBytes =
              promptByteLength(shell, promptLimit.encoding) +
              promptContentByteLength(suffix, promptLimit.encoding) +
              (promptLimit.encoding === 'json-utf8' ? 512 : 384);
            const compacted = compactHistoryToBytes(conv, delta, {
              maxBytes: Math.max(0, promptLimit.maxBytes - fixedBytes),
              renderBytes: (m) => promptContentByteLength(renderMessage(conv, m), promptLimit.encoding) + sepBytes,
              snapshotBytes: (s) => promptContentByteLength(s, promptLimit.encoding) + sepBytes,
              fresh: isFresh,
              ...(run.usageQuestionId ? { answering: run.usageQuestionId } : {}),
            });
            if (compacted.omitted <= fresh.omitted) return full;
            const rebuilt =
              buildTurnPrompt(
                conv,
                agent,
                compacted.kept,
                isFresh,
                { ...turnBase, ...(compacted.snapshot ? { carryOver: compacted.snapshot } : {}) },
                recalled,
              ) + suffix;
            // Never accept a compacted prompt that ended up no smaller than the uncompacted one.
            if (promptByteLength(rebuilt, promptLimit.encoding) >= fullBytes) return full;
            files = compacted.files;
            namesAttachments = compacted.namesAttachments;
            compactedEvent = {
              agent: agent.name,
              omitted: compacted.omitted,
              kept: compacted.kept.length,
              reason: 'prompt_byte_limit',
            };
            return rebuilt;
          };
        }
        given = [
          ...state.seen.filter(
            (k) =>
              !(handoffs && k.startsWith(HANDOFFS_SEEN)) &&
              !(scheduled && k.startsWith(SCHEDULE_SEEN)) &&
              !(tasked && (k.startsWith(TASK_SEEN) || k.startsWith(TASK_READ_SEEN))),
          ),
          ...delta.map((m) => m.id).filter((id) => !seen.has(id)),
          ...recalled.map((n) => memorySeenKey(n.id)),
          ...(noted.id ? [`notice:${noted.id}`] : []),
          ...outcomes.ids.map((id) => `outbox:${id}`),
          ...tried.keys,
          ...(handoffs ? [handoffs.key] : []),
          ...(scheduled ? [scheduled.key] : []),
          ...(tasked ? tasked.keys : []),
          ...(several ? [several.key] : []),
        ];
      }
      // Read on every turn, so library changes reach agents at their next turn. Its MCP servers that
      // signed in themselves get an access token each, good for a while yet; one whose sign-in needs
      // renewing is left out, with a note the agent (its briefing) and the user (the reply) see.
      const tools = await this.settings.mcpOAuth.forTurn(this.settings.tools.forAgent(agent));
      /** Said in the reply by an attempt before this one, which failed: not said again (this attempt's own may repeat). */
      const earlier = new Set(msg.parts.flatMap((p) => (p.type === 'notice' ? [p.text] : [])));
      const told = (text: string) => earlier.has(text);
      const leftOut = repair === undefined ? (tools.leftOut ?? []).filter((l) => !told(l.note)) : [];
      if (leftOut.length) {
        for (const l of leftOut) msg.parts.push({ type: 'notice', text: l.note });
        this.hub.emit(conv.id, { type: 'message', message: msg });
        saveReply(true);
      }
      // The team's hooks, for a CLI whose adapter can run them around its calls; a member on another is
      // told about in the reply, as its calls go without them.
      const notice = (text: string) => {
        if (told(text)) return;
        textOpen = false;
        msg.parts.push({ type: 'notice', text });
        this.hub.emit(conv.id, { type: 'message', message: msg });
        saveReply(true);
      };
      // A built-in skill's turn as the lead member (`LEAD_SKILL_AGENT_ID`): its own config, on the CLI and account this
      // attempt runs as (a move to another account included); else the account's own; at this run's permission.
      const { nativeOff, nativeItems, nativeOn } =
        agent.id === LEAD_SKILL_AGENT_ID
          ? this.settings.leadSkillNative(agent.provider, account, permission)
          : this.settings.runNative(agent.provider, account, permission);
      const freshState = emptyState;
      emptyState = false;
      const model = await this.modelFor(agent.provider, modelChoice, account);
      ranModel = model;
      triedAssignments.add(recoveryKey(agent.provider, { account, model }));
      // The member's own limit (or its account's default from Settings → Members), tightened by hierarchical
      // remaining USD budget and any spend from earlier retry attempts in this turn.
      const baseLimits = agentLimitsFor(agent.provider, agent.limits) ?? this.settings.defaultLimits(agent.provider, account);
      let limits = baseLimits;
      if (agent.provider === 'claude') {
        const autonomous = this.isAutonomousRun(run);
        const effUsd = effectiveClaudeBudgetUsd(
          this.budgetEntries(conv, { scheduleSourceId: run.unattended, autonomous }),
          baseLimits?.usd,
          spent.costUsd ?? 0,
        );
        if (effUsd === 0) {
          const hit = this.checkBudgetHit(conv, { scheduleSourceId: run.unattended, autonomous, extra: spent });
          const message = hit ? this.handleBudgetExceeded(conv, hit, run.durableRunId) : t().claudeBudgetReached(baseLimits?.usd ?? 0);
          throw new AgentRunError(message, false);
        }
        if (effUsd !== undefined) limits = { ...(baseLimits ?? {}), usd: effUsd };
      }
      // The other chats' folders in projects, and the project's secret files, kept from it (below full access).
      // (None on Windows, as the runs' other protected paths: no sandbox there reads them.) An open agent runs in
      // Harness Relay's own sandbox, which takes every path as a name: a secret file under `[projectId]` itself.
      const literal = isOpenProvider(agent.provider);
      const denial = permission === 'full' || process.platform === 'win32' ? undefined : await this.projectDenials(conv, literal);
      const sideRoot = sideAttachmentsRoot(conv.id);
      const sideDeny = permission === 'full' || process.platform === 'win32' || !existsSync(sideRoot) ? [] : [sideRoot];
      const denied = [...(denial?.paths ?? []), ...sideDeny];
      // The project's folder, read as part of the project (never written: the team works in its worktree), where the
      // run's sandbox keeps its secret files from it whatever their spelling. The review is told only then.
      const projectRead = projectReadDirs(this.store.taskGroupOf(conv.id)?.task.root, denial?.paths);
      readRoot = projectRead[0];
      // A folder kept from the run whole in place of what it holds (not looked through, or holding secret files no
      // sandbox can be told one by one): the user is told which and why, once while it stays so.
      const secretsWhole = denial?.whole.paths ?? [];
      // The team's protected paths as names, for a CLI whose rules take no pattern: a folder not looked through is
      // protected whole, and matches past what a sandbox is told are left to the patterns and the checks; told too.
      const guarded = await guardOf(conv.settings.checks, [cwd, ...addDirs]);
      const unguarded = guarded.guard?.whole;
      if (repair === undefined) {
        // Told apart for the members whose sandbox takes every path as a name, whose folders kept whole may differ;
        // the same folders, for the same reasons, are told once.
        this.tellOnce(
          conv,
          msg,
          literal ? 'secrets-literal' : 'secrets',
          secretsWhole.length
            ? t().secretsWhole(
                secretsWhole.length,
                shownIn(secretsWhole.slice(0, 3), [projectFolderOf(this.store, conv) ?? cwd]),
                denial!.whole,
              )
            : undefined,
          notice,
          [literal ? 'secrets' : 'secrets-literal'],
        );
        // Only to a member whose CLI takes the guard's names: the others keep to its patterns, their own way (and
        // leave what was told as it was).
        if (guardByName(agent.provider)) {
          this.tellOnce(
            conv,
            msg,
            'guard',
            unguarded?.paths.length
              ? t().guardWhole(unguarded.paths.length, shownIn(unguarded.paths.slice(0, 3), [cwd, ...addDirs]), unguarded)
              : undefined,
            notice,
          );
          this.tellOnce(conv, msg, 'guard-left', guarded.guard?.left ? t().guardLeft(guarded.guard.left) : undefined, notice);
        }
      }
      // Over loopback HTTP for the CLIs that keep its token in memory (`GATEWAY_OVER_HTTP`), else the stdio
      // program; below full access, a CLI whose sandbox holds its MCP servers gets no stdio stand-in
      // (`GATEWAY_SANDBOXED_MCP`), and one with no HTTP way at all none (`GATEWAY_FULL_ACCESS_ONLY`).
      const full = permission === 'full';
      // End gateway calls and hooks when the CLI finishes, fails, times out, or receives Stop.
      const turnEnd = new AbortController();
      // Steering: while the CLI can take a message into this turn, one the user sends may go in
      // (`steerInto`, when the conversation steers: read as each message is sent).
      // (A repair's run goes on with what the turn's own took.)
      if (repair === undefined) steered = [];
      // Never into the run that asks for left-out cards, told to write nothing else: a message the user
      // sends meanwhile (a card's answer too) waits in the queue for the next turn.
      const onSteer =
        STEER_PROVIDERS.includes(agent.provider) && repair === undefined
          ? (steer: SteerTurn | undefined) => {
              if (steer && !turnEnd.signal.aborted) (run.steers ??= new Map()).set(agent.id, { steer, took });
              else run.steers?.delete(agent.id);
            }
          : undefined;
      const turnSignal = AbortSignal.any([run.abort.signal, turnEnd.signal]);
      const hooks = this.turnHooksOf(conv, agent, [cwd, ...addDirs], workspace, turnSignal, notice, permission);
      // The background job tools, with the user's groups, while the tool library has them on and the turn may edit files.
      const jobsOn = permission !== 'read-only' && this.jobsOn(conv, agent);
      const hasMeeting = Boolean(this.meetings?.hasMeeting(conv.id));
      const hasPreview = Boolean(this.previews && (this.previews.hasSession(conv.id) || conversationHasPreviewCandidate(conv)));
      const costOpt = this.settings.costOptimization();
      const indexProtected = denied.length ? [...agentProtectedReads(), ...denied] : agentProtectedReads();
      const hasWorkspaceIndex = workspaceIndexGranted({
        enabled: costOpt.workspaceIndex,
        fileCountMeetsMin: costOpt.workspaceIndex
          ? workspaceHasMinFiles(cwd, costOpt.workspaceIndexMinFiles, indexProtected, costOpt.workspaceIndexMaxFileKb * 1024)
          : false,
        hasGateway: Boolean(this.gateway),
      });
      const meetingDelta =
        hasMeeting && repair === undefined
          ? this.meetings?.forPrompt(conv.id, currentLang(), run.meetingPromptedBy?.get(agent.id))
          : undefined;
      const groups: GatewayGroup[] = [
        ...tools.relayGroups,
        ...(jobsOn ? (['jobs'] as const) : []),
        ...(hasMeeting ? (['meeting'] as const) : []),
        ...(hasPreview ? (['preview'] as const) : []),
        ...(hasWorkspaceIndex ? (['workspace'] as const) : []),
        ...(this.memory.config.enabled ? (['memory'] as const) : []),
      ];
      const relay =
        this.gateway && this.outbox && groups.length && (full || !GATEWAY_FULL_ACCESS_ONLY.includes(agent.provider))
          ? this.gateway.grant(
              {
                convId: conv.id,
                agentId: agent.id,
                agentName: agent.name,
                messageId: msg.id,
                cwd,
                ...(denied.length ? { protectedPaths: denied } : {}),
                permission,
                lang: currentLang(),
                unattended: unattendedRun,
                ...(requestApproval ? { ask: requestApproval } : {}),
                ...(handoverCard ? { handoverCard } : {}),
                toOutbox,
                usage: (u) => {
                  subModel.inputTokens += u.inputTokens;
                  subModel.outputTokens += u.outputTokens;
                  if (u.costUsd) subModel.costUsd = (subModel.costUsd ?? 0) + u.costUsd;
                },
                ...(jobsOn
                  ? {
                      jobs: this.turnJobs(
                        conv,
                        agent,
                        msg,
                        { cwd, addDirs },
                        {
                          unattended: Boolean(run.refuseApprovals) || (unattendedRun && !run.unattended),
                          ...(run.unattended ? { automation: run.unattended } : {}),
                        },
                        () => {
                          textOpen = false;
                        },
                        turnSignal,
                        permission,
                      ),
                    }
                  : {}),
                signal: turnSignal,
              },
              groups,
              { http: GATEWAY_OVER_HTTP.includes(agent.provider), fallback: full || !GATEWAY_SANDBOXED_MCP.includes(agent.provider) },
            )
          : undefined;
      let inputs: ReturnType<typeof projectInputs>;
      const heartbeatMin = this.settings.limits().turnHeartbeatMinutes;
      activeHeartbeat = new TurnHeartbeat({
        heartbeatMs: heartbeatMin * 60_000,
        now: this.clock,
      });
      const pauseAbort = new AbortController();
      const activeTurn = { provider: agent.provider, abort: pauseAbort };
      this.activeTurns.add(activeTurn);
      const attemptSignal = AbortSignal.any([run.abort.signal, activeHeartbeat.signal, pauseAbort.signal]);
      this.store.durable.appendEvent(conv.id, run.durableRunId, 'turn_started', {
        agent: agent.name,
        provider: agent.provider,
        model: model ?? 'default',
        fresh: !state.sessionId,
      });
      // From here on its member's session record is what a failure of it now would leave (`sessionRecord()`), saved as
      // it changes; as it begins, what the turn's record was, as saved (its last attempt's, or the session a fresh retry
      // set aside).
      running = { before, given, partsBefore, saidSaved: false };
      const attemptRoutes: Array<{ handle: ProxyRouteHandle; before: ProxyRouteMetrics }> = [];
      try {
        if (!memberCanSpeak(this.isPaused(agent.provider))) {
          throw new AgentRunError(t().memberPausedTurn(this.pausedLabel(agent.provider)), false);
        }
        // What it gives its session counts once the member says something in it (`attemptSession()`): a failure before
        // then, its CLI started or not, gives the session nothing.
        state.seen = given;
        if (repair === undefined) inputs = projectInputs(this.store, this.store.groupOf(conv.id), `${conv.id}\0${agent.id}`);
        const promptSuffix = (inputs?.prompt ?? '') + (meetingDelta?.block ?? '');
        const turnPrompt = fitPromptForProvider ? fitPromptForProvider(promptSuffix) : prompt + promptSuffix;
        if (compactedEvent) this.store.durable.appendEvent(conv.id, run.durableRunId, 'history_compacted', compactedEvent);
        const heartbeat = activeHeartbeat;
        const effort = await this.effortFor(agent.provider, model, effortChoice, account);
        const attemptEnv = { ...this.settings.env(agent.provider, account) };
        let attemptBackends = this.settings.backendsFor(agent.provider);
        let codexOpenAiBaseUrl: string | undefined;
        const proxyReady = Boolean(costOpt.costProxy !== 'off' && this.costProxy && this.costProxy.listeningPort() !== undefined);
        if (proxyReady && this.costProxy && costOpt.costProxy !== 'off') {
          const proxy = this.costProxy;
          const level = costOpt.costProxy;
          const routeFor = (upstream: string): ProxyRouteHandle => {
            const trackRoute = (handle: ProxyRouteHandle): ProxyRouteHandle => {
              if (!attemptRoutes.some((r) => r.handle === handle)) {
                attemptRoutes.push({ handle, before: handle.metrics() });
              }
              return handle;
            };
            const key = `${conv.id}\0${agent.id}\0${upstream}`;
            const existing = this.costProxyRoutes.get(key);
            if (existing && existing.level === level) {
              // Adopt a Turn 1 (`sessionId === undefined`) route once Turn 2 assigns the session ID,
              // keeping the same BlockPatchStore and prompt-cache prefix intact across Turn 1 -> Turn 2.
              if (existing.sessionId === undefined && state.sessionId !== undefined) {
                existing.sessionId = state.sessionId;
              }
              if (existing.sessionId === state.sessionId) {
                // Refresh LRU position so active routes are not evicted.
                this.costProxyRoutes.delete(key);
                this.costProxyRoutes.set(key, existing);
                return trackRoute(existing.handle);
              }
            }
            if (existing) {
              existing.handle.close();
              this.costProxyRoutes.delete(key);
            }
            // Cap idle cost-proxy routes so BlockPatchStore memory stays bounded on long-lived servers.
            const MAX_COST_PROXY_ROUTES = 32;
            if (this.costProxyRoutes.size >= MAX_COST_PROXY_ROUTES) {
              for (const [oldKey, oldRoute] of this.costProxyRoutes) {
                if (this.costProxyRoutes.size < MAX_COST_PROXY_ROUTES) break;
                const oldConvId = oldKey.slice(0, oldKey.indexOf('\0'));
                if (oldConvId === conv.id || this.runs.has(oldConvId)) continue;
                oldRoute.handle.close();
                this.costProxyRoutes.delete(oldKey);
              }
            }
            const handle = proxy.createRoute(upstream, { level });
            this.costProxyRoutes.set(key, { handle, sessionId: state.sessionId, level });
            return trackRoute(handle);
          };
          const activeEndpoint = endpointModel(attemptBackends, model);
          if (
            proxyRouteEligible({
              proxyReady,
              isCustomEndpoint: Boolean(activeEndpoint),
              isSupportedFirstParty: false,
              isOpenApiBackend: false,
            })
          ) {
            const targetId = activeEndpoint!.endpoint.id;
            attemptBackends = {
              ...attemptBackends,
              endpoints: attemptBackends.endpoints.map((ep) => {
                if (ep.id !== targetId) return ep;
                const upstream = agent.provider === 'claude' ? claudeEndpointUrl(ep.baseUrl) : ep.baseUrl;
                return { ...ep, baseUrl: routeFor(upstream).baseUrl };
              }),
            };
          } else if ((isOpenProvider(agent.provider) || isCustomAcpProvider(agent.provider)) && !activeEndpoint && attemptBackends) {
            const parsedModel = model ? parseBackendModel(model) : undefined;
            const targetApis: ApiBackend[] =
              parsedModel && isApiBackend(parsedModel.backend)
                ? attemptBackends.apis[parsedModel.backend]
                  ? [parsedModel.backend]
                  : []
                : !model
                  ? API_BACKENDS.filter((id) => Boolean(attemptBackends!.apis[id]))
                  : [];
            if (
              proxyRouteEligible({
                proxyReady,
                isCustomEndpoint: false,
                isSupportedFirstParty: false,
                isOpenApiBackend: targetApis.length > 0,
              })
            ) {
              const apiBaseUrls: Partial<Record<ApiBackend, string>> = { ...attemptBackends.apiBaseUrls };
              for (const apiId of targetApis) apiBaseUrls[apiId] = routeFor(API_BACKEND_UPSTREAM[apiId]).baseUrl;
              attemptBackends = { ...attemptBackends, apiBaseUrls };
            }
          } else if (!activeEndpoint) {
            if (agent.provider === 'claude') {
              let claudeSettingsEnv: Record<string, string> = {};
              try {
                const raw = JSON.parse(readFileSync(claudeUserSettings(attemptEnv), 'utf8')) as { env?: unknown };
                if (raw?.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
                  for (const [k, v] of Object.entries(raw.env as Record<string, unknown>)) {
                    if (typeof v === 'string') claudeSettingsEnv[k] = v;
                  }
                }
              } catch {
                claudeSettingsEnv = {};
              }
              const combinedClaudeEnv: Record<string, string | undefined> = { ...claudeSettingsEnv, ...attemptEnv };
              const existingBase = combinedClaudeEnv.ANTHROPIC_BASE_URL?.trim();
              const existingApiUrl = combinedClaudeEnv.ANTHROPIC_API_URL?.trim();
              const isTruthySwitch = (v: string | undefined): boolean => {
                const s = v?.trim().toLowerCase();
                return Boolean(s && s !== '0' && s !== 'false' && s !== 'no' && s !== 'off');
              };
              const claudeCloudSwitch = Object.entries(combinedClaudeEnv).some(
                ([k, v]) => claudeProviderSwitch(process.platform === 'win32' ? k.toUpperCase() : k) && isTruthySwitch(v),
              );
              const isClaudeFirstParty =
                !claudeCloudSwitch &&
                !existingApiUrl &&
                (!existingBase || existingBase.replace(/\/+$/, '') === 'https://api.anthropic.com');
              if (
                proxyRouteEligible({
                  proxyReady,
                  isCustomEndpoint: false,
                  isSupportedFirstParty: isClaudeFirstParty,
                  isOpenApiBackend: false,
                })
              ) {
                attemptEnv.ANTHROPIC_BASE_URL = routeFor('https://api.anthropic.com').baseUrl;
              }
            } else if (agent.provider === 'codex') {
              const isCodexFirstParty = codexFirstPartyOpenAiEligible(attemptEnv);
              if (
                proxyRouteEligible({
                  proxyReady,
                  isCustomEndpoint: false,
                  isSupportedFirstParty: isCodexFirstParty,
                  isOpenApiBackend: false,
                })
              ) {
                codexOpenAiBaseUrl = routeFor(API_BACKEND_UPSTREAM.openai).baseUrl;
              }
            } else if (agent.provider === 'grok') {
              const targets = grokFirstPartyProxyTargets(attemptEnv);
              const isGrokFirstParty = targets.cliChatProxy || targets.xaiApi;
              if (
                proxyRouteEligible({
                  proxyReady,
                  isCustomEndpoint: false,
                  isSupportedFirstParty: isGrokFirstParty,
                  isOpenApiBackend: false,
                })
              ) {
                if (targets.cliChatProxy) attemptEnv.GROK_CLI_CHAT_PROXY_BASE_URL = routeFor(GROK_CLI_CHAT_PROXY_UPSTREAM).baseUrl;
                if (targets.xaiApi) attemptEnv.GROK_XAI_API_BASE_URL = routeFor(GROK_XAI_API_UPSTREAM).baseUrl;
              }
            }
          }
        }
        activeMediaContext = { cwd, addDirs, env: attemptEnv };
        const longTermBriefing = this.memory.forBriefing(conv);
        if (repair === undefined) {
          const injectedMemory = collectTurnRecalledNotes(
            this.memory.config.enabled,
            isFreshAttempt,
            longTermBriefing ? budgetedPinnedNotes(longTermBriefing.pinned) : [],
            recalled,
          );
          const existingIdx = msg.parts.findIndex((p) => p.type === 'memory-recalled');
          const existingPart = existingIdx >= 0 ? (msg.parts[existingIdx] as Extract<MessagePart, { type: 'memory-recalled' }>) : undefined;
          let memoryChanged = false;
          if (agentSaid(msg)) {
            if (injectedMemory.length) {
              if (existingPart) existingPart.notes = mergeRecalledMemoryNotes(existingPart.notes, injectedMemory);
              else msg.parts.push({ type: 'memory-recalled', notes: injectedMemory });
              memoryChanged = true;
            }
          } else if (injectedMemory.length) {
            if (existingPart) existingPart.notes = injectedMemory;
            else msg.parts.push({ type: 'memory-recalled', notes: injectedMemory });
            memoryChanged = true;
          } else if (existingIdx >= 0) {
            msg.parts.splice(existingIdx, 1);
            memoryChanged = true;
          }
          if (memoryChanged) {
            this.hub.emit(conv.id, { type: 'message', message: msg });
            saveReply(true);
          }
        }
        // Any output of the CLI's process (and of what it starts) is a sign of life for the watchdog, events or not.
        const result = await withOutputActivity(
          () => heartbeat.alive(),
          () =>
            agentRunner.run({
              bin: this.settings.bin(agent.provider),
              env: attemptEnv,
              backends: attemptBackends,
              ...(codexOpenAiBaseUrl ? { codexOpenAiBaseUrl } : {}),
              nativeOff,
              nativeItems,
              nativeOn,
              sandboxTerminal: this.settings.sandboxTerminal(agent.provider),
              prompt: turnPrompt,
              systemPrompt: buildBriefing(
                conv,
                agent,
                workspace,
                {
                  ...tools,
                  grantedGroups: relay ? tools.relayGroups : undefined,
                  ...(relay && jobsOn ? { jobs: { sandboxed: !full, perChat: this.jobs.limits.jobsPerChat } } : {}),
                  ...(hasMeeting ? { meeting: true } : {}),
                  ...(relay && hasPreview ? { preview: true } : {}),
                  ...(relay && hasWorkspaceIndex ? { workspaceIndex: true } : {}),
                  longTerm: longTermBriefing,
                  generativeUi: this.settings.generativeUiOn(),
                },
                nativeOff,
                nativeItems,
                Boolean(run.refuseApprovals),
                this.trackingSource(run)?.schedule,
                this.settings.limits().checkAutoFixes,
                { permission, unattended: unattendedRun },
              ),
              sessionId: state.sessionId,
              cwd,
              ...(addDirs.length ? { addDirs } : {}),
              ...guarded,
              ...(hooks ? { hooks } : {}),
              permission,
              timeoutMs: this.settings.limits().turnTimeoutMinutes * 60_000,
              stateKey: stateKeys.member(conv.id, agent.id),
              freshState,
              model,
              effort,
              ...(limits ? { limits } : {}),
              signal: attemptSignal,
              onEvent,
              requestApproval: cliApproval(Boolean(relay)),
              images: [...imageInputs(conv.id, files), ...(inputs?.images ?? [])],
              attachmentsDir: files.length || namesAttachments ? attachmentsDir(conv.id) : undefined,
              mcpServers: relay ? [...tools.mcpServers.filter((s) => !reservedMcpName(s.name)), relay.spec] : tools.mcpServers,
              readDirs: [...tools.skills.map((s) => s.dir), ...(inputs ? [inputs.cwd] : []), ...projectRead],
              ...(denied.length || inputs
                ? {
                    protectedPaths: [
                      ...(isOpenProvider(agent.provider) ? protectedReads : agentProtectedReads)({ projectInputDenials: inputs?.denied }),
                      ...denied,
                    ],
                  }
                : {}),
              ...(onSteer ? { onSteer } : {}),
            }),
        );
        spent = addUsage(spent, result);
        this.clearAuthExpired(agent.provider, account, 'turn_succeeded');
        if (meetingDelta) {
          (run.meetingPromptedBy ??= new Map()).set(agent.id, meetingDelta.maxSeq);
          run.meetingPromptedSeq = Math.max(run.meetingPromptedSeq ?? -1, meetingDelta.maxSeq);
        }
        if (result.sessionId) state.sessionId = result.sessionId;
        // It ended well: its session holds what it was given and what the user steered into it, as the reply.
        state.seen = [...given, ...steered.filter((id) => !given.includes(id))];
        this.store.durable.appendEvent(conv.id, run.durableRunId, 'turn_finished', {
          agent: agent.name,
          provider: agent.provider,
          model: model ?? 'default',
        });
      } catch (err) {
        if (err instanceof AgentRunError && err.usage) spent = addUsage(spent, err.usage);
        // What its session is now (`sessionRecord()`), as was saved while it ran: one it resumed, as it was (the
        // attempt's messages offered again) or, once the member said something in it, with what it was given; one it
        // began, kept with what it was given once the member said something there, else let go, so that the next
        // attempt begins another, cut down as this one was.
        const now = sessionRecord(false);
        state.sessionId = now.sessionId;
        state.seen = now.seen;
        // What its CLI asked and no longer waits for (the CLI is gone): expired now, not when the turn ends.
        for (const id of waiting) this.approvals.get(id)?.resolve({ allow: false, expired: true });
        if (pauseAbort.signal.aborted && !run.abort.signal.aborted) {
          const usage = err instanceof AgentRunError ? err.usage : undefined;
          throw new AgentRunError(t().memberPausedTurn(this.pausedLabel(agent.provider)), false, usage);
        }
        if (activeHeartbeat?.timedOut && !run.abort.signal.aborted) {
          this.store.durable.appendEvent(conv.id, run.durableRunId, 'turn_heartbeat_timeout', {
            agent: agent.name,
            provider: agent.provider,
            heartbeatMin,
          });
          const usage = err instanceof AgentRunError ? err.usage : undefined;
          throw new AgentRunError(t().turnHeartbeatTimeout(heartbeatMin), false, usage, 'connection');
        }
        throw err;
      } finally {
        for (const { handle, before: routeBefore } of attemptRoutes) {
          compaction = mergeCompactionUsage(compaction, diffProxyMetrics(routeBefore, handle.metrics()));
        }
        this.activeTurns.delete(activeTurn);
        activeHeartbeat?.dispose();
        activeHeartbeat = undefined;
        turnEnd.abort();
        run.steers?.delete(agent.id);
        relay?.revoke();
        inputs?.remove();
        running = undefined;
        // What it leaves, ended well or not, is the turn's session record from here on: saved now, a session its CLI
        // told only as it ended too.
        saveSession();
        await hooks?.dispose();
      }
    };

    /** Harness Relay's own note in the reply about trying it again or moving it: kept through a fresh attempt. */
    const recoveryNotice = (text: string) => {
      const part: MessagePart = { type: 'notice', text };
      recoveryNotes.push(part);
      textOpen = false;
      msg.parts.push(part);
      this.hub.emit(conv.id, { type: 'message', message: msg });
      saveReply(true);
    };
    /** One account's models as a move reads them (`fallbackChoices()`); none when they cannot be had. */
    const modelsOf = (catalog: ProviderModels | undefined): AccountModels | undefined =>
      catalog ? { ids: catalog.models.map((m) => m.id), defaultModel: catalog.defaultModel } : undefined;
    /** What ran, its model named when the member left it on the default (`effectiveAssignment()`), and its catalog. */
    const effectiveOf = async (a: Assignment) => {
      const catalog = await this.catalogOf(agent.provider, a.account);
      return { current: effectiveAssignment(a, modelsOf(catalog)), catalog };
    };
    /** Where the turn may move from `current` for a failure of this kind, in order (`fallbackChoices()`). */
    const fallbacksFor = async (kind: RunErrorKind, current: Assignment, catalog: ProviderModels | undefined) =>
      fallbackChoices({
        provider: agent.provider,
        kind,
        current,
        accounts: await this.accountsOf(agent.provider),
        models: (a) => (a === current.account ? modelsOf(catalog) : undefined),
        placeOf: (m) => this.placeOf(agent.provider, m),
        passedOver: new Set([...triedAssignments, ...this.passedOverKeys()]),
      });
    /** The member's own account and model, as the move away from it named them: what its next turns come back to. */
    let ownModel: Assignment | undefined = away?.from;
    /** A retry failed in the session the turn runs in now (a new one, after a move to another account or a fresh one, has none). */
    let sessionRetried = false;
    /**
     * The turn goes on with another model, or the same on another account: a session is kept in the account's home,
     * so another account starts a new one (the chat from Harness Relay's own record). An effort the new
     * model does not take becomes the account's default. Off its own account, the member's next turns start where
     * it went while its own model is passed over (`awayFrom()`), in the session they have there.
     */
    const moveTo = async (from: Assignment, next: Assignment, catalog: ProviderModels | undefined, kind: RunErrorKind) => {
      if (next.account !== account) {
        account = next.account;
        sessionRetried = false;
        state.sessionId = undefined;
        state.seen = [];
        if (account) state.account = account;
        else delete state.account;
        saveSession();
      }
      modelChoice = next.model;
      const nextCatalog = next.account === from.account ? catalog : await this.catalogOf(agent.provider, next.account);
      if (effortChoice && !isEffortAllowed(nextCatalog, next.model, effortChoice, agent.provider)) effortChoice = undefined;
      if (from.account === ownAccount) ownModel ??= from;
      const key = JSON.stringify([conv.id, agent.id]);
      if (next.account === ownAccount || !ownModel) this.movedAway.delete(key);
      else
        this.movedAway.set(key, {
          provider: agent.provider,
          member: { model: agent.model, effort: agent.effort },
          from: ownModel,
          to: next,
          ...(effortChoice ? { effort: effortChoice } : {}),
          kind,
        });
    };
    const named = (a: Assignment, withAccount: boolean) =>
      t().assignment(
        a.model || t().defaultModelLabel,
        withAccount ? this.settings.accountLabel(agent.provider, a.account) || t().defaultAccountLabel : undefined,
      );

    const started = Date.now();
    try {
      if (setupError) throw setupError;
      const limits = this.settings.limits();
      let retries = 0;
      let switches = 0;
      if (limits.modelSwitches > 0) {
        // Moved off its own account a moment ago: it starts where it went, which counts as a move, and says so.
        if (away) {
          switches++;
          recoveryNotice(t().turnPassedOver(t().runErrorKinds[away.kind], named(away.from, true), named(away.to, true)));
        }
        // A model this member's turns gave up on a moment ago (`passedOver`): moved from at once, which counts as a move.
        const { current, catalog } = await effectiveOf({ account, model: await this.modelFor(agent.provider, modelChoice, account) });
        const cooling = this.cooling(agent.provider, current);
        if (cooling && switches < limits.modelSwitches) {
          const choices = await fallbacksFor(cooling.kind, current, catalog);
          if (choices[0]) {
            switches++;
            const withAccount = choices[0].account !== account;
            recoveryNotice(
              t().turnPassedOver(t().runErrorKinds[cooling.kind], named(current, withAccount), named(choices[0], withAccount)),
            );
            await moveTo(current, choices[0], catalog, cooling.kind);
          }
        }
      }
      let fresh = false;
      let recovery: Pick<TurnInfo, 'carryOn' | 'resent'> | undefined;
      for (;;) {
        // Before any retry / switch attempt, re-check hierarchical budget including in-turn spend so retries never bypass soft caps.
        if (retries > 0 || switches > 0 || fresh) {
          const autonomous = this.isAutonomousRun(run);
          const retryHit = this.checkBudgetHit(conv, { scheduleSourceId: run.unattended, autonomous, extra: spent });
          if (retryHit) {
            const msgText = this.handleBudgetExceeded(conv, retryHit, run.durableRunId);
            throw new AgentRunError(msgText, false);
          }
          if (agent.provider === 'claude') {
            const agentUsd = (agentLimitsFor('claude', agent.limits) ?? this.settings.defaultLimits('claude', account))?.usd;
            const effUsd = effectiveClaudeBudgetUsd(
              this.budgetEntries(conv, { scheduleSourceId: run.unattended, autonomous }),
              agentUsd,
              spent.costUsd ?? 0,
            );
            if (effUsd === 0) {
              throw new AgentRunError(t().claudeBudgetReached(agentUsd ?? 0), false);
            }
          }
        }
        // It resumed a session of an earlier turn, with what it had not been given yet (not carrying on in this one).
        const resumed = Boolean(state.sessionId) && !fresh && !recovery?.carryOn;
        try {
          await attempt(fresh, undefined, recovery);
          break;
        } catch (err) {
          if ((err instanceof AgentRunError && err.aborted) || run.abort.signal.aborted || this.isPaused(agent.provider)) throw err;
          const kind = classifyRunError((err as Error).message, err instanceof AgentRunError ? err.kind : undefined);
          const said = agentSaid(msg);
          // A stale or missing CLI session (e.g. the working directory changed): start over in a fresh session, once.
          if (freshSessionRetry(kind, resumed, said, Boolean(kept))) {
            console.warn(`[orchestrator] resume failed for @${agent.name}, retrying fresh:`, (err as Error).message);
            kept = { sessionId: state.sessionId, seen: state.seen, account };
            fresh = true;
            sessionRetried = false;
            recovery = undefined;
            continue;
          }
          fresh = false;
          recovery = undefined;
          // The model's connection, the service or a limit: tried again on the same model, or moved to another
          // (`recoveryStep()`), within the live limits; once the member said something, only where its session goes on.
          const { current, catalog } = await effectiveOf({ account, model: ranModel });
          const stepOf = (hasFallback: boolean) =>
            recoveryStep({
              kind,
              aborted: false,
              said,
              canContinue: Boolean(state.sessionId),
              retries,
              retryLimit: limits.turnRetries,
              switches,
              switchLimit: limits.modelSwitches,
              hasFallback,
            });
          // Where it may move is asked (its CLI's accounts) only when a move is what comes next: not while retries are left.
          let step = stepOf(true);
          const choices =
            step === 'switch' ? (await fallbacksFor(kind, current, catalog)).filter((a) => !said || a.account === account) : [];
          if (step === 'switch' && !choices.length) step = stepOf(false);
          if (step === 'fail') {
            // Passed over for a while once the turn could not get past it: not for a failure of a kind a retry might
            // have helped, while retries were left (the turn failed for another reason: it said something, say).
            if (SWITCHED_KINDS.includes(kind) && (!RETRIED_KINDS.includes(kind) || retries >= limits.turnRetries))
              this.passOver(agent.provider, current, kind);
            if (kind === 'auth') {
              this.reportAuthExpired(conv, agent.provider, account, (err as Error).message, run.durableRunId);
            }
            // Out of retries and models on a plan's usage limit whose reset its CLI told: the turn fails as any other,
            // the rest of the team going on, and this member takes it again by itself once the limit resets (a
            // `usage_reset` timer, kept across restarts), the reply saying when (`limitRetryAt`), once at most. Not in a
            // tracking schedule's run, which its schedule tries again.
            const putOff =
              kind === 'usage-limit' && !run.tracking?.retries ? await this.putOffForUsageReset(conv, agent, account, msg, run) : undefined;
            this.store.durable.appendEvent(conv.id, run.durableRunId, 'turn_failed', {
              agent: agent.name,
              kind,
              ...(putOff ? { retryAt: putOff } : {}),
            });
            throw err;
          }
          const why = t().runErrorKinds[kind];
          console.warn(
            `[orchestrator] @${agent.name}'s turn failed (${kind}), ${step === 'retry' ? 'trying again' : 'moving it'}:`,
            (err as Error).message,
          );
          if (step === 'retry') {
            // The same failure again in the session it resumed: the session may be what fails, so this retry starts a
            // fresh one, once a turn, the old one kept should it fail too (`sessionRecord()`'s set-aside session).
            if (freshSessionRetry(kind, resumed, said, Boolean(kept), sessionRetried)) {
              kept = { sessionId: state.sessionId, seen: state.seen, account };
              fresh = true;
              sessionRetried = false;
            } else if (resumed) sessionRetried = true;
            retries++;
            const wait = this.retryWaitMs(retries);
            this.store.durable.appendEvent(conv.id, run.durableRunId, 'turn_retried', {
              agent: agent.name,
              kind,
              attempt: retries,
              waitMs: wait,
            });
            recoveryNotice(t().turnRetrying(why, Math.round(wait / 1000), retries, limits.turnRetries));
            await waitOrStop(wait, run.abort.signal);
          } else {
            switches++;
            this.passOver(agent.provider, current, kind);
            const next = choices[0]!;
            const withAccount = next.account !== account;
            this.store.durable.appendEvent(conv.id, run.durableRunId, 'turn_switched_model', {
              agent: agent.name,
              kind,
              from: current.model ?? 'default',
              to: next.model ?? 'default',
              accountChanged: withAccount,
            });
            recoveryNotice(t().turnSwitching(why, named(current, withAccount), named(next, withAccount)));
            await moveTo(current, next, catalog, kind);
          }
          // What it said stays: it carries on in its session, which has what it was given, rather than start over.
          // What it said nothing about is sent again in the same session, which it is told may hold it already.
          // (Its session holds what it was given once the member said something in it: `sessionRecord()`.)
          if (said) recovery = { carryOn: kind };
          else if (!fresh && state.sessionId) recovery = { resent: true };
        }
      }
      // Long-term memory's blocks and a proposed schedule, anywhere in the reply, come out first: the
      // ask marker, a steps block and a <progress> block end it.
      this.takeMemory(conv, msg, agent);
      takeSchedule(msg);
      // Its task blocks (messages to other threads, cards, its thread's purpose), in a task group's thread;
      // then its share with the project's folder. A block not sent or applied is asked for again below. Sending from
      // here until its wake is settled: what it sends is read by no task until then (`doneSending()`).
      const turnProvenance = {
        permission,
        ...(unattendedRun ? { unattended: run.unattended ?? conv.id } : {}),
        ...(run.refuseApprovals ? { refuseApprovals: true } : {}),
      };
      sending = this.store.holdSending(conv.id);
      const task = await this.takeTask(conv, msg, agent, true, 0, turnProvenance);
      // From here on, what its blocks owe is settled once, however the turn ends (`owed`).
      owed = { wake: true, undone: task.undone, from: msg.parts.length };
      // When previewApp checks are enabled and this reply shares with the project, record its file changes first
      // so `checkBeforeShare()` evaluates `previewOutcome()` on the reply's new/changed app before sharing.
      if (task.shares.length && conv.settings.checks?.previewApp) await recordChanges();
      const shared = await this.shareFromReply(conv, msg, agent, task.shares, run.abort.signal, turnProvenance);
      // Its blocks not sent or applied: its own, and a share that did not reach the project's folder.
      const first = [...task.undone, ...undoneOf(shared ? [shared] : [])];
      const missingReplies = this.missingTaskReplies(conv, msg, agent, taskExpectingReplies, info.mode);
      const shares = sharesWithProject(this.store, conv, agent);
      owed.undone = first;
      // Its share done, the chats it sent messages to by name take them up: once the blocks it is asked to write again
      // are in too, when it is (below), so that none starts on part of what it was sent.
      const automationHandoff = unattendedRun;
      const asksBlocks = asksAgain({
        stopped: run.abort.signal.aborted,
        session: Boolean(state.sessionId),
        unattended: automationHandoff,
        cardGaps: false,
        undone: first.length > 0 || missingReplies.length > 0,
      });
      // Owed until it starts, never twice: a wake that throws is not tried again.
      owed.wake = !wakesBefore(asksBlocks);
      if (wakesBefore(asksBlocks)) this.doneSending(conv, msg, sending, true);
      // Secrets asked for and fixed commands proposed wait for the user, as a question does: never acted on from a card
      // an unattended run wrote, whichever of the reply's runs wrote it (`handoffCardBlock()`).
      const handoffRun = { automation: automationHandoff };
      const handedOff = this.takeHandoffs(conv, msg, agent, handoffRun);
      // A reply about a tracked goal ends with its <progress> block, before or after an ask marker.
      const tracked = this.trackingSource(run);
      let progress = tracked ? takeProgress(msg) : undefined;
      let asks = takeAsk(msg) || handedOff;
      // Steps for the user to take ask them too, before or after an ask marker (which adds nothing then).
      if (takeSteps(msg)) asks = takeAsk(msg) || true;
      // Declarative native UI (`relay-ui`) and sandboxed canvases (`relay-html`), when enabled in Tool library.
      if (this.settings.generativeUiOn()) {
        if (takeGenerativeUi(msg)) asks = true;
        if (takeAsk(msg)) asks = true;
      }
      if (tracked) progress ??= takeProgress(msg);
      if (tracked && progress) this.recordProgress(tracked, conv, msg, progress);
      // A card the reply needs but left out (a script written for a fixed command with none proposed, a
      // command that runs one and names no secret, a secret its command names that nobody asks for), where
      // someone may answer it, and a project block Harness Relay did not send or apply (a message too long or
      // to no task of the project, a block not taken as one or past those a reply may hold…): asked for once
      // more, in the same reply (`asksAgain()`); what is still missing then, Harness Relay asks for itself or says.
      await recordChanges();
      const worktrees = run.ws.isolated ? wts : undefined;
      let { gaps, scripts } = await this.replyGaps(conv, msg, { worktrees });
      const cardGaps = automationHandoff ? [] : gaps;
      let askedAgain = asksAgain({
        stopped: run.abort.signal.aborted,
        session: Boolean(state.sessionId),
        unattended: automationHandoff,
        cardGaps: cardGaps.length > 0,
        undone: first.length > 0 || missingReplies.length > 0,
      });
      if (askedAgain) {
        const repairHit = this.checkBudgetHit(conv, {
          scheduleSourceId: run.unattended,
          autonomous: this.isAutonomousRun(run),
          extra: spent,
        });
        if (repairHit) {
          this.handleBudgetExceeded(conv, repairHit, run.durableRunId);
          askedAgain = false;
        }
      }
      let repaired = false;
      let undoneAgain: TaskUndone[] = [];
      if (askedAgain) {
        const askingCards: MessagePart | undefined = cardGaps.length
          ? { type: 'notice', text: t().handoffs.askedAgain(agent.name) }
          : undefined;
        textOpen = false;
        if (askingCards) msg.parts.push(askingCards);
        const askingBlocks: Extract<MessagePart, { type: 'notice' }> | undefined = first.length
          ? { type: 'notice', text: t().taskUndoneAsked(agent.name, first.length) }
          : undefined;
        if (askingBlocks) msg.parts.push(askingBlocks);
        const askingReplies: Extract<MessagePart, { type: 'notice' }> | undefined = missingReplies.length
          ? {
              type: 'notice',
              text: t().taskReplyAsked(
                agent.name,
                missingReplies.map((r) => r.title),
              ),
            }
          : undefined;
        if (askingReplies) msg.parts.push(askingReplies);
        // The lines of what that run writes follow the reply's own on its card (`outstandingBlocks()`).
        const card = msg.parts.find((p) => p.type === 'task');
        if (card?.type === 'task') card.againFrom = card.actions.length;
        const from = msg.parts.length;
        // What that run writes is not taken yet, until it is (below).
        owed.from = from;
        const actionsBefore = taskActionCount(msg);
        this.hub.emit(conv.id, { type: 'message', message: msg });
        saveReply(true);
        let failed = false;
        try {
          const maxCards = this.settings.limits().projectMaxCards;
          await attempt(false, replyRepairPrompt(cardGaps, first, { shares, missingReplies, maxCards }));
        } catch (err) {
          // Stopped, or its CLI failed: the reply stands as it was, what that run wrote of the hand-off
          // and steps blocks taken out unacted (as from a reply that failed), what it spent added, and
          // what is still missing filled below.
          failed = true;
          if (!(err instanceof AgentRunError && err.aborted))
            console.warn(`[orchestrator] @${agent.name} gave no missing cards or project blocks:`, (err as Error).message);
        }
        repaired = !failed;
        // Its notes and a schedule it proposed are kept, as from any reply, finished or not.
        this.takeMemory(conv, msg, agent);
        takeSchedule(msg);
        // Only the blocks that run wrote: those of the reply before it were taken, and its strays stay in its text.
        const repairTask = await this.takeTask(conv, msg, agent, !failed, from, turnProvenance);
        owed = {
          wake: wakesAfter(asksBlocks, true, repaired),
          undone: stillUndone(true, repaired, first, repairTask.undone),
          from: msg.parts.length,
        };
        const sharedAgain = repaired
          ? await this.shareFromReply(conv, msg, agent, repairTask.shares, run.abort.signal, turnProvenance)
          : undefined;
        undoneAgain = [...repairTask.undone, ...undoneOf(sharedAgain ? [sharedAgain] : [])];
        owed.undone = stillUndone(true, repaired, first, undoneAgain);
        if (!failed) {
          if (this.takeHandoffs(conv, msg, agent, { ...handoffRun, again: true })) asks = true;
          if (takeAsk(msg)) asks = true;
        } else {
          for (let i = msg.parts.length - 1; i >= from; i--) {
            const part = msg.parts[i]!;
            if (part.type !== 'text') continue;
            const text = splitAsk(withoutStepsTail(splitSteps(withoutHandoffBlocks(part.text, { partial: false })).text)).text;
            if (text === part.text) continue;
            if (text.trim()) part.text = text;
            else msg.parts.splice(i, 1);
          }
        }
        // The pass token alone, once the blocks are out: no script there was meant for a fixed command,
        // reads a secret, or goes without a command that runs it.
        let passedOn = false;
        for (let i = msg.parts.length - 1; i >= from; i--) {
          const part = msg.parts[i]!;
          if (part.type === 'text' && isPass(part.text)) {
            msg.parts.splice(i, 1);
            passedOn = true;
          }
        }
        // Its run changed files (for a block it was asked to write again, or after all): recorded again once the turn ends.
        if (msg.parts.slice(from).some((p) => p.type === 'tool')) changesKept = false;
        ({ gaps } = await this.replyGaps(conv, msg, { worktrees, scripts }));
        // Asked for the cards and passing: no script there was meant for a fixed command.
        if (passedOn && askingCards) gaps = gaps.filter((g) => g.kind === 'secret');
        // The run that asked passed and did nothing else (no text, tool or project block, its lines on the reply's card
        // counted, wherever the card is).
        const passedAlone =
          passedOn && taskActionCount(msg) === actionsBefore && !msg.parts.slice(from).some((p) => p.type === 'text' || p.type === 'tool');
        // No card was missing after all: the note that it was asked goes.
        if (askingCards && passedAlone && !gaps.length) msg.parts.splice(msg.parts.indexOf(askingCards), 1);
        // The tags not taken as blocks were only mentioned, its writer says: no block of its, so their lines go, and the
        // note that it was asked when they were all it was asked about. What else it did not write again stays said.
        if (askingBlocks) {
          const mentions = withdrawnOnPass(first, passedAlone);
          if (mentions.length) this.withdrawLines(msg, mentions);
          if (mentions.length && mentions.length === first.length) msg.parts.splice(msg.parts.indexOf(askingBlocks), 1);
          else if (mentions.length) askingBlocks.text = t().taskUndoneAsked(agent.name, first.length - mentions.length);
        }
        if (askingReplies && passedAlone) {
          msg.parts.splice(msg.parts.indexOf(askingReplies), 1);
          const group = this.store.taskGroupOf(conv.id);
          if (group) {
            for (const r of missingReplies) this.store.resolveExpectReplies(group.id, r.threadId, conv.id);
          }
        }
      }
      // The chats its messages name take them up, once: those it was asked to write again are in by now. A run that
      // asked for cards alone wakes them again for what it sent then. The project blocks still not sent or applied: said
      // to the user, and to their writer at its next turn (`forAgent`). Settled: nothing more is owed.
      const wake = wakesAfter(asksBlocks, askedAgain, repaired);
      const untold = stillUndone(askedAgain, repaired, first, undoneAgain);
      // The wake at most once (owed no more before it starts), what is untold until said.
      owed = { wake: false, undone: untold, from: msg.parts.length };
      this.doneSending(conv, msg, sending, wake);
      if (untold.length) msg.parts.push(this.undoneNotice(conv, agent, untold));
      owed = { wake: false, undone: [], from: msg.parts.length };
      if (this.fillGaps(conv, msg, agent, gaps)) asks = true;
      if (asks) msg.asked = true;
      finalizeGeneratedMedia(msg, generatedMedia, [
        ...new Set([
          ...(activeMediaContext ? [activeMediaContext.cwd, ...(activeMediaContext.addDirs ?? [])] : []),
          ...mediaRoots(conv, msg, (id) => this.store.get(id)),
        ]),
      ]);
      const text = textOf(msg);
      // A reply that only reported on the goal, only asked to send something, only gave steps or only wrote to its
      // task group said something.
      msg.passed =
        isPass(text) ||
        (!text &&
          !msg.parts.some(
            (p) =>
              p.type === 'tool' ||
              p.type === 'progress' ||
              p.type === 'outbox' ||
              p.type === 'memory' ||
              p.type === 'task' ||
              p.type === 'secrets' ||
              p.type === 'command' ||
              p.type === 'steps' ||
              p.type === 'ui' ||
              p.type === 'html-widget' ||
              p.type === 'interactive' ||
              p.type === 'schedule',
          ));
      msg.status = 'done';
      outcome = 'done';
      if (!state.seen.includes(msg.id)) state.seen.push(msg.id);
      // The task's messages this turn was given were taken: they no longer wait for this thread.
      if (taskReadSeq) this.store.markTaskRead(conv.id, taskReadSeq);
      if (taskViewCommit) {
        this.store.saveAgentTaskView(conv.id, agent.id, taskViewCommit.groupId, taskViewCommit.digest, taskViewCommit.view);
      }
    } catch (err) {
      outcome = 'failed';
      const aborted = err instanceof AgentRunError && err.aborted;
      // What the turn leaves of its member's session (`sessionRecord()`, as saved while it ran, so what a crash leaves
      // too; a Stop's and Harness Relay stopping's as well): the session a fresh retry set aside comes back while the turn
      // has none the member spoke in. Whichever session it names holds the turn's own reply, even a failed one, so the
      // reply is not news to it; with none (the next turn starts fresh), the fresh session reads it.
      const leftSession = sessionRecord(true);
      state.sessionId = leftSession.sessionId;
      state.seen = leftSession.seen;
      msg.status = aborted ? 'aborted' : 'error';
      msg.error = aborted ? undefined : (err as Error).message;
      // Harness Relay stopping cut it off, not the user's Stop: the team carries on once it starts again.
      if (aborted && this.closing) msg.interrupted = true;
      // Notes the reply finished writing before it stopped are kept too, and so is a schedule it proposed
      // (its card is the user's to take or leave; its block never shows as text).
      try {
        this.takeMemory(conv, msg, agent);
      } catch (memoryErr) {
        console.warn('[orchestrator] could not record memory notes:', (memoryErr as Error).message);
      }
      takeSchedule(msg);
      // Its task blocks do nothing: taken out, never shown as text, each said not applied on its card, and its writer
      // told at its next turn, its session holding the reply (`stillUndone()`: never asked again). Those it applied
      // before it failed (its turn failing after its blocks were taken) are settled as its turn's end would have: the
      // chats their messages name woken, and those not done told too.
      const left = owed;
      owed = undefined;
      let untold = [...(left?.undone ?? [])];
      try {
        if (sending) this.doneSending(conv, msg, sending, Boolean(left?.wake));
      } catch (wakeErr) {
        console.warn('[orchestrator] could not wake the chats a reply messaged:', (wakeErr as Error).message);
      }
      try {
        const taken = await this.takeTask(conv, msg, agent, false, left?.from ?? 0);
        untold = [...untold, ...stillUndone(false, false, taken.undone, [])];
      } catch (taskErr) {
        console.warn('[orchestrator] could not take task blocks:', (taskErr as Error).message);
      }
      try {
        if (untold.length) msg.parts.push(this.undoneNotice(conv, agent, untold));
      } catch (noteErr) {
        console.warn('[orchestrator] could not say which project blocks were not done:', (noteErr as Error).message);
      }
      // Hand-off and steps blocks are acted on only in a reply that finished: one that failed or was
      // stopped asks nothing, and they are taken out of it, never shown (nor given to teammates) as text.
      for (let i = msg.parts.length - 1; i >= 0; i--) {
        const part = msg.parts[i]!;
        if (part.type !== 'text') continue;
        const text = withoutStepsTail(splitSteps(withoutHandoffBlocks(part.text, { partial: false })).text);
        if (text === part.text) continue;
        if (text.trim()) part.text = text;
        else msg.parts.splice(i, 1);
      }
      finalizeGeneratedMedia(msg, generatedMedia, [
        ...new Set([
          ...(activeMediaContext ? [activeMediaContext.cwd, ...(activeMediaContext.addDirs ?? [])] : []),
          ...mediaRoots(conv, msg, (id) => this.store.get(id)),
        ]),
      ]);
      for (const p of msg.parts) if (p.type === 'tool' && p.status === 'running') p.status = 'error';
    } finally {
      // Never left sending, however the turn ended: what it held goes out (`doneSending()`).
      if (sending && !sending.done) this.doneSending(conv, msg, sending, false);
      msg.meta = {
        ...msg.meta,
        durationMs: Date.now() - started,
        costUsd: spent.costUsd,
        ...withSubModelTokens(spent, subModel),
        ...(compaction ? { compaction } : {}),
      };
      // The CLI is gone: requests it was still waiting on can no longer be answered, nor can new ones.
      turnOver = true;
      for (const id of waiting) this.approvals.get(id)?.resolve({ allow: false, expired: true });
      // A hand-over the browser has not ended yet ends with the turn (the browser hears it from the turn's signal too).
      for (const part of turnHandovers.values()) {
        Object.assign(part, { status: 'expired', ended: 'turn' });
        delete part.deadline;
        this.handovers.delete(part.id);
      }
      turnHandovers.clear();
      // Record file changes even when the turn failed or was stopped: the files changed anyway.
      if (!changesKept) await recordChanges();
      run.active.delete(agent.id);
      run.turns.delete(msg.id);
      conv.updatedAt = Date.now();
      this.hub.emit(conv.id, { type: 'message', message: msg });
      this.emitStatus(conv.id);
      // A failed write must not end the turn early: in parallel mode the run would end while
      // teammates still work.
      try {
        saveReply(true);
        this.store.saveAgentState(conv.id, agent.id, state);
        this.store.saveMeta(conv);
        if (this.hasBudgetScope(conv, run.unattended)) this.emitConversation(conv);
      } catch (err) {
        console.error('[orchestrator] could not save the end of a turn:', err);
      }
      // A run it put in the outbox of a command whose code changed since it was pinned: its card says so
      // once the run ends (its writes over), and offers the approval Send would wait for.
      for (const p of msg.parts)
        if (p.type === 'outbox' && p.status === 'pending' && p.command) (run.pinChecks ??= new Set()).add(p.command.id);
      this.trace(conv);
    }
    return msg;
  }

  /**
   * What a turn changed in each repository (`before`: the state of each before the turn, in the
   * order of the working directories); `wts`: the agent's worktrees, in parallel mode. A repository
   * whose changes cannot be recorded does not keep the others' from being recorded.
   */
  private async captureChanges(
    convId: string,
    before: Map<string, { commit: string; tree?: string }>,
    wts: AgentWorktree[] | undefined,
    agent: AgentConfig,
    failed: (root: string, err: unknown) => void = (root, err) =>
      console.warn(`[orchestrator] could not record changes in ${root}:`, (err as Error).message),
  ): Promise<MessageChanges[] | undefined> {
    const out: MessageChanges[] = [];
    for (const [root, state] of before) {
      try {
        const changes = await this.changesIn(
          convId,
          root,
          state,
          wts?.find((w) => w.root === root),
          agent,
        );
        if (changes) out.push(changes);
      } catch (err) {
        failed(root, err);
      }
    }
    return out.length ? out : undefined;
  }

  /** What a turn changed in one repository: in the agent's worktree of it, or in the working tree. */
  private async changesIn(
    convId: string,
    root: string,
    before: { commit: string; tree?: string },
    wt: AgentWorktree | undefined,
    agent: AgentConfig,
  ): Promise<MessageChanges | undefined> {
    if (wt) {
      // Its worktree's files as they are, whatever the agent did with git there (`commitWorktree()`).
      const head =
        (await commitWorktree(wt.root, wt.path, wt.branch, `@${agent.name} (Harness Relay)`)) ?? (await worktreeHead(wt.root, wt.branch));
      if (head === before.commit) return undefined;
      const files = await diffFiles(wt.root, before.commit, head);
      // The branch moves on a reset; keep this turn's commits so its diff stays viewable.
      await keepCommits(wt.root, convId, [before.commit, head]);
      return { root: wt.root, base: before.commit, head, files, isolated: true, branch: wt.branch };
    }
    const after = await snapshot(root, this.snapshotExcludes());
    if (after.tree === before.tree) return undefined;
    const files = await diffFiles(root, before.commit, after.commit);
    await keepCommits(root, convId, [before.commit, after.commit]);
    return { root, base: before.commit, head: after.commit, files, isolated: false };
  }

  /** Whether a running run is autonomous for rolling-24h budget safety-net & spend attribution (`isAutonomousBudgetRun()`). */
  private isAutonomousRun(
    run: Pick<Run, 'autonomous' | 'unattended' | 'refuseApprovals' | 'autoFix' | 'projectWake' | 'watchedJobWake' | 'externalBot'>,
  ): boolean {
    return isAutonomousBudgetRun(run);
  }

  /**
   * Whether a running run is enforced as unattended (permission clamp below `'full'`, Approve-for-me disabled,
   * `conv.allowRules` ignored, sandboxed hooks/checks, gateway `act` / browser gating, automation handoff blocking,
   * and unattended provenance). Interactive continuations (`projectWake`, `watchedJobWake`, `autoFix`, `externalBot`)
   * without `unattended` or `refuseApprovals` provenance stay budget-bounded via `isAutonomousRun()` while keeping
   * Approve-for-me and human-granted sandboxed `conv.allowRules`.
   */
  private isUnattendedRun(
    run: Pick<Run, 'autonomous' | 'unattended' | 'refuseApprovals' | 'autoFix' | 'projectWake' | 'watchedJobWake' | 'externalBot'>,
  ): boolean {
    return isUnattendedRun(run);
  }

  /**
   * Live effective permission and approval policy for an external-bot run: clamps the conversation's
   * saved permission level against the live `maxPermission` ceiling, propagates `approvals: 'deny'`
   * from either the conversation or the live external-bot settings, and degrades to `'read-only'` if
   * the resulting `'edit'` permission targets a folder refused by `relayFolderRefusal()` (e.g. a task
   * created at `'full'` in `~` whose ceiling was later lowered to `'auto'` or `'edit'`).
   */
  private effectiveExternalBotPerm(conv: Conversation): {
    permission: Permission;
    approvals?: ConversationSettings['approvals'];
  } {
    const botCfg = this.settings.externalBotsSettings();
    const clamped = clampExternalBotPermission(permissionLevel(conv.settings), botCfg.maxPermission);
    const denyApprovals = conv.settings.approvals === 'deny' || botCfg.approvals === 'deny';
    let resolved = levelSettings(clamped, { approvals: denyApprovals ? 'deny' : undefined });
    if (
      resolved.permission === 'edit' &&
      relayFolderRefusal({ ...conv.settings, permission: 'edit' }, agentFolderOptions(this.settings)) !== undefined
    ) {
      resolved = levelSettings('read-only', { approvals: denyApprovals ? 'deny' : undefined });
    }
    return resolved;
  }

  /** Unattended provenance to propagate when an unattended run finishes and releases dependent project openings. */
  private unattendedProvenance(
    conv: Conversation,
    run: Pick<Run, 'autonomous' | 'unattended' | 'refuseApprovals' | 'autoFix' | 'projectWake' | 'watchedJobWake' | 'externalBot'>,
  ): { unattended: string; refuseApprovals?: boolean } | undefined {
    if (!this.isUnattendedRun(run)) return undefined;
    return {
      unattended: run.unattended ?? conv.id,
      ...(run.refuseApprovals ? { refuseApprovals: true } : {}),
    };
  }

  /**
   * Explicit budget scope entries for `conv` in hierarchical order: Conversation -> Project -> Schedule.
   * Always includes `conv.budget` (and for `newChat` runs, the source conversation's and source
   * project's budgets as well, whose usage includes all `newChat` runs spawned by their schedules).
   * When `opts.autonomous` is true, ALSO appends the rolling-24h autonomous safety net entry
   * (`autonomousSafetyNetEntry()`) regardless of whether explicit scopes are configured, so a large
   * explicit cap can NEVER displace or bypass the autonomous safety net.
   */
  private budgetEntries(
    conv: Conversation,
    opts: {
      scheduleSourceId?: string;
      autonomous?: boolean;
      extra?: { costUsd?: number; inputTokens?: number; outputTokens?: number };
      now?: number;
    } = {},
  ): BudgetScopeEntry[] {
    const entries: BudgetScopeEntry[] = [];
    const applyExtra = (u: BudgetUsage) => (opts.extra ? addBudgetUsage(u, opts.extra) : u);
    const source = opts.scheduleSourceId ? (opts.scheduleSourceId === conv.id ? conv : this.store.get(opts.scheduleSourceId)) : undefined;
    if (conv.budget) {
      entries.push({ scope: 'conversation', limit: conv.budget, usage: applyExtra(this.store.conversationUsage(conv.id)) });
    }
    if (source && source.id !== conv.id && source.budget) {
      entries.push({ scope: 'conversation', limit: source.budget, usage: applyExtra(this.store.conversationUsage(source.id)) });
    }
    const group = this.store.taskGroupOf(conv.id);
    if (group?.task?.budget) {
      entries.push({ scope: 'project', limit: group.task.budget, usage: applyExtra(this.store.projectUsage(group.id)) });
    }
    if (source && source.id !== conv.id) {
      const sourceGroup = this.store.taskGroupOf(source.id);
      if (sourceGroup?.task?.budget && sourceGroup.id !== group?.id) {
        entries.push({ scope: 'project', limit: sourceGroup.task.budget, usage: applyExtra(this.store.projectUsage(sourceGroup.id)) });
      }
    }
    if (source?.schedule?.budget && source.schedule.id) {
      entries.push({ scope: 'schedule', limit: source.schedule.budget, usage: applyExtra(this.store.scheduleUsage(source.schedule.id)) });
    }
    if (opts.autonomous) {
      entries.push(this.autonomousSafetyNetEntry(conv, opts));
    }
    return entries;
  }

  /** Rolling-24h autonomous-only safety net scope entry (`AUTONOMOUS_BUDGET_WINDOW_MS`). */
  private autonomousSafetyNetEntry(
    conv: Conversation,
    opts: {
      scheduleSourceId?: string;
      extra?: { costUsd?: number; inputTokens?: number; outputTokens?: number };
      now?: number;
    } = {},
  ): BudgetScopeEntry {
    const applyExtra = (u: BudgetUsage) => (opts.extra ? addBudgetUsage(u, opts.extra) : u);
    const source = opts.scheduleSourceId ? (opts.scheduleSourceId === conv.id ? conv : this.store.get(opts.scheduleSourceId)) : undefined;
    const sinceMs = (opts.now ?? this.clock()) - AUTONOMOUS_BUDGET_WINDOW_MS;
    const fallback = this.autonomousFallbackBudget();
    if (source?.schedule?.id) {
      return {
        scope: 'schedule',
        limit: fallback,
        usage: applyExtra(this.store.autonomousUsage(conv.id, sinceMs, source.schedule.id)),
        safetyNet: true,
      };
    }
    return {
      scope: 'conversation',
      limit: fallback,
      usage: applyExtra(this.store.autonomousUsage(conv.id, sinceMs)),
      safetyNet: true,
    };
  }

  /** Effective rolling-24h safety budget for autonomous runs (always enforced alongside explicit caps). */
  private autonomousFallbackBudget(): BudgetLimit {
    const { autonomousBudgetUsd, autonomousBudgetTokens } = this.settings.limits();
    return {
      maxCostUsd: autonomousBudgetUsd ?? DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd,
      maxTokens: autonomousBudgetTokens ?? DEFAULT_AUTONOMOUS_BUDGET.maxTokens,
      maxUnmeteredTurns: DEFAULT_AUTONOMOUS_BUDGET.maxUnmeteredTurns,
    };
  }

  /** Resolve the owning schedule conversation ID for `conv` (its own schedule, or the schedule that spawned it via `newChat`). */
  private scheduleSourceFor(conv: Conversation): string | undefined {
    if (conv.schedule) return conv.id;
    for (let i = conv.messages.length - 1; i >= 0; i--) {
      const sid = conv.messages[i]?.scheduleId;
      if (sid) return this.store.scheduleSourceByMadeId(sid);
    }
    return undefined;
  }

  /** Whether `conv` currently sits under any configured Conversation / Project / Schedule soft budget (or an active autonomous fallback hand-back). */
  private hasBudgetScope(conv: Conversation, scheduleSourceId?: string): boolean {
    if (handBackReason(conv.messages) === 'budget') return true;
    if (conv.budget || conv.schedule?.budget || this.store.taskGroupOf(conv.id)?.task?.budget) return true;
    const sourceId = scheduleSourceId ?? this.scheduleSourceFor(conv);
    if (!sourceId) return false;
    const source = sourceId === conv.id ? conv : this.store.get(sourceId);
    if (!source) return false;
    return Boolean(source.schedule?.budget || source.budget || this.store.taskGroupOf(source.id)?.task?.budget);
  }

  /** Live budget status across any configured Conversation / Project / Schedule caps (plus active autonomous fallback when hit) for client display. */
  budgetStatusesFor(conv: Conversation): BudgetStatus[] {
    return budgetStatuses(
      this.budgetEntries(conv, {
        scheduleSourceId: this.scheduleSourceFor(conv),
        autonomous: handBackReason(conv.messages) === 'budget',
      }),
    );
  }

  /** Clear `'health'` or `'idle'` hand-backs when the user explicitly re-enables the schedule. */
  clearScheduleOperationalHandBacks(conv: Conversation): void {
    const reason = handBackReason(conv.messages);
    if (reason === 'health' || reason === 'idle') this.settleHandBack(conv, reason);
  }

  /** Hand back the conversation when an automation trips the consecutive-failure health gate (A1). */
  handBackScheduleHealth(conv: Conversation, failures: number): void {
    const message = t().scheduleHealthPaused(failures);
    if (handBackReason(conv.messages) !== 'health') {
      this.handBack(conv, 'health', message);
      this.emitStatus(conv.id);
    }
    this.emitConversation(conv);
  }

  /**
   * Update an automation's consecutive-failure health counter (A1) when its actual team run completes.
   * - Succeeded run resets `consecutiveFailures` to 0.
   * - Failed run (threw or every reply failed) increments `consecutiveFailures` and trips the health gate
   *   at `SCHEDULE_LIMITS.maxConsecutiveFailures`, disabling the schedule and handing the chat back.
   */
  private recordScheduleRunHealth(sourceId: string, succeeded: boolean): void {
    const source = this.store.get(sourceId);
    const s = source?.schedule;
    if (!source || !s || this.deleting.has(source.id)) return;
    const prev = s.consecutiveFailures ?? 0;
    if (succeeded) {
      if (!prev) return;
      const { consecutiveFailures: _cf, ...rest } = s;
      source.schedule = rest;
      this.store.saveSchedule(source);
      this.emitConversation(source);
      return;
    }
    const health = nextScheduleHealth(prev, 'failed');
    const { consecutiveFailures: _cf, nextRunAt: _next, ...rest } = s;
    source.schedule = {
      ...rest,
      enabled: health.tripHealthGate ? false : rest.enabled,
      ...(!health.tripHealthGate && _next !== undefined ? { nextRunAt: _next } : {}),
      consecutiveFailures: health.consecutiveFailures,
    };
    this.store.saveSchedule(source);
    if (health.tripHealthGate) {
      withLang(s.lang, () => this.handBackScheduleHealth(source, health.consecutiveFailures));
    } else {
      this.emitConversation(source);
    }
  }

  /** Clear a `'budget'` hand-back once the user raised or removed the cap so the conversation is under budget again. */
  clearBudgetHandBack(conv: Conversation): void {
    if (handBackReason(conv.messages) !== 'budget') return;
    const scheduleSourceId = this.scheduleSourceFor(conv);
    const lastUser = conv.messages.findLast((m) => m.author.kind === 'user');
    const lastAgent = conv.messages.findLast((m) => m.author.kind === 'agent');
    const autonomous = Boolean(
      conv.schedule ||
      scheduleSourceId ||
      lastAgent?.autonomous ||
      (lastUser && relayMade(lastUser) && lastUser.openingSource !== 'project'),
    );
    if (this.checkBudgetHit(conv, { scheduleSourceId, autonomous })) return;
    this.settleHandBack(conv, 'budget');
  }

  /** Clear `'budget'` hand-backs on any conversations now under the updated autonomous safety budget limits. */
  clearAutonomousBudgetHandBacks(): void {
    for (const summary of this.store.list(() => false)) {
      const conv = this.store.get(summary.id);
      if (!conv || handBackReason(conv.messages) !== 'budget') continue;
      this.clearBudgetHandBack(conv);
      this.emitConversation(conv);
    }
  }

  /** Clear `'budget'` hand-backs and refresh live statuses on a schedule's conversation and any `newChat` conversations it spawned. */
  clearScheduleBudgetHandBacks(conv: Conversation, scheduleId?: string, extraChatId?: string): void {
    this.clearBudgetHandBack(conv);
    const seen = new Set<string>([conv.id]);
    const related: string[] = [];
    if (extraChatId && !seen.has(extraChatId)) {
      seen.add(extraChatId);
      related.push(extraChatId);
    }
    if (conv.schedule?.lastChatId && !seen.has(conv.schedule.lastChatId)) {
      seen.add(conv.schedule.lastChatId);
      related.push(conv.schedule.lastChatId);
    }
    if (scheduleId) {
      for (const id of this.store.conversationsByScheduleId(scheduleId)) {
        if (!seen.has(id)) {
          seen.add(id);
          related.push(id);
        }
      }
    }
    for (const id of related) {
      const ch = this.store.get(id);
      if (!ch) continue;
      this.clearBudgetHandBack(ch);
      this.emitConversation(ch);
    }
  }

  /** Evaluate Conversation -> Project -> Schedule budgets (plus rolling-24h autonomous safety net) before starting or continuing a run, turn, or retry. */
  private checkBudgetHit(
    conv: Conversation,
    opts: {
      scheduleSourceId?: string;
      autonomous?: boolean;
      extra?: { costUsd?: number; inputTokens?: number; outputTokens?: number };
      now?: number;
    } = {},
  ): BudgetCheckHit | undefined {
    return checkBudgetHierarchy(this.budgetEntries(conv, opts));
  }

  /** Hand back the conversation once for `'budget'`, emit status + updated conversation budget statuses, and log `budget_exceeded`. */
  private handleBudgetExceeded(conv: Conversation, hit: BudgetCheckHit, runId?: string): string {
    const message = t().budgetReached(hit);
    if (handBackReason(conv.messages) !== 'budget') {
      this.handBack(conv, 'budget', message);
      this.emitStatus(conv.id);
      this.store.durable.appendEvent(conv.id, runId, 'budget_exceeded', {
        scope: hit.scope,
        metric: hit.metric,
        used: hit.used,
        limit: hit.limit,
      });
      this.emitExternalBotEvent(conv, 'budget_exceeded', message, true);
    }
    this.emitConversation(conv);
    return message;
  }

  private sideFollowUpKey(convId: string, threadId: string): string {
    return `${convId}\0${threadId}`;
  }

  /**
   * Sends a private side follow-up question to the author of one finished agent reply (either about the
   * whole reply or a specific selected passage). Runs strictly read-only with its own isolated CLI state
   * and session, and NEVER writes into `conv.messages` or exposes anything to other team members.
   */
  async sendSideFollowUp(
    convId: string,
    input: {
      messageId: string;
      text: string;
      attachments?: AttachmentUpload[];
      threadId?: string;
      kind?: SideFollowUpKind;
      quote?: string;
      quoteOccurrence?: number;
    },
  ): Promise<{ threadId: string; userMessageId: string; agentMessageId: string }> {
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    const convDeleted = this.deleting.has(convId);
    const conv = convDeleted ? undefined : this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);

    const question = input.text.trim();
    const decoded = decodeAttachments(input.attachments);
    if (decoded.length) checkFolderNames(decoded);
    if (!question && !decoded.length) throw new HttpError(400, t().sideFollowUpEmpty);
    if (question.length > SIDE_FOLLOW_UP_QUESTION_MAX) throw new HttpError(400, t().sideFollowUpTooLong(SIDE_FOLLOW_UP_QUESTION_MAX));

    const existingById = input.threadId ? conv.sideFollowUps?.find((th) => th.id === input.threadId) : undefined;
    if (input.threadId && (!existingById || existingById.messageId !== input.messageId)) {
      throw new HttpError(404, t().sideFollowUpNotFound);
    }

    const kind: SideFollowUpKind = existingById ? existingById.kind : (input.kind ?? 'message');
    const quote = existingById ? existingById.quote : kind === 'selection' ? input.quote?.trim() : undefined;
    const quoteOccurrence = existingById
      ? existingById.quoteOccurrence
      : kind === 'selection'
        ? Number.isSafeInteger(input.quoteOccurrence) && (input.quoteOccurrence ?? 0) >= 0
          ? input.quoteOccurrence
          : 0
        : undefined;
    const validQuote = kind === 'selection' ? isValidSideFollowUpQuote(quote) : true;
    if (kind === 'selection' && !validQuote) throw new HttpError(400, t().sideFollowUpInvalidQuote);

    const existing = existingById ?? findExistingSideFollowUp(conv.sideFollowUps, input.messageId, kind, quote, quoteOccurrence);
    const threadBusy = Boolean(existing && this.sideFollowUpRuns.has(this.sideFollowUpKey(convId, existing.id)));

    const budgetHit = this.checkBudgetHit(conv);
    const at = conv.messages.findIndex((m) => m.id === input.messageId);
    const reply = at >= 0 ? conv.messages[at] : undefined;
    const target = sideFollowUpTarget(conv, input.messageId, this.leadSkillMember());

    const allowed = sideFollowUpMayStart({
      replyExists: Boolean(reply),
      isAgentReply: reply?.author.kind === 'agent',
      isDone: reply?.status === 'done',
      isPassed: Boolean(reply?.passed),
      hasReplyText: Boolean(target?.text),
      afterCutoff: at > topicCutoff(conv),
      memberPresent: Boolean(target?.agent),
      hasQuestion: question.length > 0 || decoded.length > 0,
      isSelection: kind === 'selection',
      hasValidQuote: validQuote,
      threadBusy,
      convDeleted,
      budgetExceeded: Boolean(budgetHit),
    });

    if (budgetHit) throw new HttpError(409, t().budgetReached(budgetHit), BUDGET_EXCEEDED);
    if (threadBusy) throw new HttpError(409, t().sideFollowUpBusy);
    if (!allowed || !reply || !target) throw new HttpError(409, t().sideFollowUpUnavailable);
    if (this.isPaused(target.agent.provider)) {
      throw new HttpError(409, t().memberPausedTurn(this.pausedLabel(target.agent.provider)));
    }

    const now = this.clock();
    const isNew = !existing;
    const thread: SideFollowUpThread = existing ?? {
      id: randomUUID(),
      conversationId: conv.id,
      messageId: reply.id,
      agentId: target.agent.id,
      agentName: target.agent.name,
      provider: target.agent.provider,
      kind,
      ...(kind === 'selection' && quote !== undefined ? { quote, quoteOccurrence: quoteOccurrence ?? 0 } : {}),
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    // Write isolated attachments before persisting the thread/message so any disk error leaves no orphan row.
    const savedFiles = decoded.length ? writeAttachmentsIn(sideAttachmentsDir(conv.id, thread.id), decoded) : [];
    if (isNew) {
      conv.sideFollowUps = [...(conv.sideFollowUps ?? []), thread];
      this.store.saveSideFollowUpThread(thread);
      this.hub.emit(conv.id, { type: 'side_follow_up_thread', thread: { ...thread, messages: [...thread.messages] } });
    } else {
      thread.agentName = target.agent.name;
      thread.provider = target.agent.provider;
      thread.updatedAt = now;
      this.store.saveSideFollowUpThread(thread);
    }

    const userMsg: SideFollowUpMessage = {
      id: randomUUID(),
      threadId: thread.id,
      role: 'user',
      text: question,
      ...(savedFiles.length ? { attachments: savedFiles } : {}),
      createdAt: now,
      status: 'done',
    };
    const agentMsg: SideFollowUpMessage = {
      id: randomUUID(),
      threadId: thread.id,
      role: 'agent',
      text: '',
      createdAt: now + 1,
      status: 'streaming',
    };
    const userSeq = thread.messages.length;
    const agentSeq = userSeq + 1;
    thread.messages.push(userMsg, agentMsg);
    thread.updatedAt = now + 1;
    this.store.saveSideFollowUpMessage(conv.id, userMsg, userSeq);
    this.store.saveSideFollowUpMessage(conv.id, agentMsg, agentSeq);
    this.hub.emit(conv.id, { type: 'side_follow_up_message', threadId: thread.id, message: userMsg });
    this.hub.emit(conv.id, { type: 'side_follow_up_message', threadId: thread.id, message: agentMsg });

    this.startSideFollowUpTurn({ conv, reply, agent: target.agent, thread, userMsg, agentMsg, agentSeq });
    return { threadId: thread.id, userMessageId: userMsg.id, agentMessageId: agentMsg.id };
  }

  /**
   * Edits a user question in a private side follow-up thread and asks again from there: the question
   * and everything after it in that side thread are replaced, its CLI session is reset (sessions cannot
   * be rewound), any kept attachments stay attached, and the new turn runs strictly read-only.
   */
  async resendSideFollowUp(
    convId: string,
    threadId: string,
    sideMessageId: string,
    rawText: string,
  ): Promise<{ threadId: string; userMessageId: string; agentMessageId: string }> {
    if (this.closing) throw new HttpError(503, t().shuttingDown);
    const convDeleted = this.deleting.has(convId);
    const conv = convDeleted ? undefined : this.store.get(convId);
    if (!conv) throw new HttpError(404, t().conversationNotFound);

    const thread = conv.sideFollowUps?.find((th) => th.id === threadId);
    if (!thread) throw new HttpError(404, t().sideFollowUpNotFound);
    const index = thread.messages.findIndex((m) => m.id === sideMessageId);
    const targetMsg = index >= 0 ? thread.messages[index] : undefined;
    if (!targetMsg || targetMsg.role !== 'user') throw new HttpError(404, t().messageNotFound);

    const question = rawText.trim();
    const keptFiles = targetMsg.attachments ?? [];
    if (!question && !keptFiles.length) throw new HttpError(400, t().sideFollowUpEmpty);
    if (question.length > SIDE_FOLLOW_UP_QUESTION_MAX) throw new HttpError(400, t().sideFollowUpTooLong(SIDE_FOLLOW_UP_QUESTION_MAX));

    const threadBusy = this.sideFollowUpRuns.has(this.sideFollowUpKey(convId, thread.id));
    const budgetHit = this.checkBudgetHit(conv);
    const at = conv.messages.findIndex((m) => m.id === thread.messageId);
    const reply = at >= 0 ? conv.messages[at] : undefined;
    const target = sideFollowUpTarget(conv, thread.messageId, this.leadSkillMember());
    const validQuote = thread.kind === 'selection' ? isValidSideFollowUpQuote(thread.quote) : true;

    const allowed = sideFollowUpMayStart({
      replyExists: Boolean(reply),
      isAgentReply: reply?.author.kind === 'agent',
      isDone: reply?.status === 'done',
      isPassed: Boolean(reply?.passed),
      hasReplyText: Boolean(target?.text),
      afterCutoff: at > topicCutoff(conv),
      memberPresent: Boolean(target?.agent),
      hasQuestion: question.length > 0 || keptFiles.length > 0,
      isSelection: thread.kind === 'selection',
      hasValidQuote: validQuote,
      threadBusy,
      convDeleted,
      budgetExceeded: Boolean(budgetHit),
    });

    if (budgetHit) throw new HttpError(409, t().budgetReached(budgetHit), BUDGET_EXCEEDED);
    if (threadBusy) throw new HttpError(409, t().sideFollowUpBusy);
    if (!allowed || !reply || !target) throw new HttpError(409, t().sideFollowUpUnavailable);
    if (this.isPaused(target.agent.provider)) {
      throw new HttpError(409, t().memberPausedTurn(this.pausedLabel(target.agent.provider)));
    }

    const now = this.clock();
    const userMsg: SideFollowUpMessage = {
      id: randomUUID(),
      threadId: thread.id,
      role: 'user',
      text: question,
      ...(keptFiles.length ? { attachments: keptFiles } : {}),
      createdAt: now,
      status: 'done',
    };
    const agentMsg: SideFollowUpMessage = {
      id: randomUUID(),
      threadId: thread.id,
      role: 'agent',
      text: '',
      createdAt: now + 1,
      status: 'streaming',
    };

    const replaced = this.store.replaceSideFollowUpFrom(
      conv.id,
      thread.id,
      index,
      userMsg,
      agentMsg,
      target.agent.name,
      target.agent.provider,
      now + 1,
    );
    if (!replaced) throw new HttpError(404, t().sideFollowUpNotFound);

    const dropped = thread.messages.splice(index);
    thread.messages.push(userMsg, agentMsg);
    thread.agentName = target.agent.name;
    thread.provider = target.agent.provider;
    thread.updatedAt = now + 1;

    const keptIds = new Set(keptFiles.map((f) => f.id));
    const dropFiles = dropped.flatMap((m) => (m.attachments ?? []).filter((f) => !keptIds.has(f.id)));
    if (dropFiles.length) removeSideAttachments(conv.id, thread.id, dropFiles);
    const keptGenerated = new Set<string>();
    for (const m of thread.messages) {
      if (m.role !== 'agent' || !m.text) continue;
      for (const hit of m.text.matchAll(new RegExp(GENERATED_MEDIA_FILE_RE.source, 'g'))) keptGenerated.add(hit[0]);
    }
    const dropGenerated = new Set<string>();
    for (const m of dropped) {
      if (m.role !== 'agent' || !m.text) continue;
      for (const hit of m.text.matchAll(new RegExp(GENERATED_MEDIA_FILE_RE.source, 'g'))) {
        if (!keptGenerated.has(hit[0])) dropGenerated.add(hit[0]);
      }
    }
    if (dropGenerated.size) removeSideGeneratedMedia(conv.id, thread.id, dropGenerated);

    this.hub.emit(conv.id, { type: 'side_follow_up_thread', thread: { ...thread, messages: [...thread.messages] } });
    const preBudgets = this.budgetStatusesFor(conv);
    if (preBudgets.length) this.emitConversation(conv, preBudgets);

    this.startSideFollowUpTurn({ conv, reply, agent: target.agent, thread, userMsg, agentMsg, agentSeq: index + 1 });
    return { threadId: thread.id, userMessageId: userMsg.id, agentMessageId: agentMsg.id };
  }

  private startSideFollowUpTurn(args: {
    conv: Conversation;
    reply: ChatMessage;
    agent: AgentConfig;
    thread: SideFollowUpThread;
    userMsg: SideFollowUpMessage;
    agentMsg: SideFollowUpMessage;
    agentSeq: number;
  }): void {
    const abort = new AbortController();
    const runKey = this.sideFollowUpKey(args.conv.id, args.thread.id);
    const done = this.runSideFollowUpTurn({ ...args, abort })
      .catch(() => undefined)
      .finally(() => {
        if (this.sideFollowUpRuns.get(runKey)?.abort === abort) this.sideFollowUpRuns.delete(runKey);
      });
    this.sideFollowUpRuns.set(runKey, {
      convId: args.conv.id,
      threadId: args.thread.id,
      messageId: args.reply.id,
      provider: args.agent.provider,
      abort,
      done,
    });
  }

  /** Stops an in-flight private side follow-up turn on one thread. */
  stopSideFollowUp(convId: string, threadId: string): boolean {
    const run = this.sideFollowUpRuns.get(this.sideFollowUpKey(convId, threadId));
    if (!run) return false;
    run.abort.abort();
    return true;
  }

  private async runSideFollowUpTurn({
    conv,
    reply,
    agent,
    thread,
    userMsg,
    agentMsg,
    agentSeq,
    abort,
  }: {
    conv: Conversation;
    reply: ChatMessage;
    agent: AgentConfig;
    thread: SideFollowUpThread;
    userMsg: SideFollowUpMessage;
    agentMsg: SideFollowUpMessage;
    agentSeq: number;
    abort: AbortController;
  }): Promise<void> {
    const started = this.clock();
    const threadAlive = () => !this.deleting.has(conv.id) && Boolean(conv.sideFollowUps?.some((th) => th.id === thread.id));
    const sideRunner = runnerFor(agent.provider, this.settings.customAcp);
    if (!sideRunner || !memberCanSpeak(this.isPaused(agent.provider))) {
      agentMsg.status = 'error';
      agentMsg.error = !sideRunner ? t().unknownProvider(agent.provider) : t().memberPausedTurn(this.pausedLabel(agent.provider));
      agentMsg.meta = { durationMs: this.clock() - started };
      thread.updatedAt = this.clock();
      this.store.saveSideFollowUpMessage(conv.id, agentMsg, agentSeq);
      this.hub.emit(conv.id, { type: 'side_follow_up_message', threadId: thread.id, message: { ...agentMsg } });
      return;
    }
    const { permission } = sideFollowUpSettings(conv.settings.permission, agent.permission);
    const account = agent.account ?? '';
    const model = await this.modelFor(agent.provider, agent.model, account);
    const effort = await this.effortFor(agent.provider, model, agent.effort, account);
    const baseLimits = agentLimitsFor(agent.provider, agent.limits) ?? this.settings.defaultLimits(agent.provider, account);
    let limits = baseLimits;
    if (agent.provider === 'claude') {
      const effUsd = effectiveClaudeBudgetUsd(this.budgetEntries(conv), baseLimits?.usd, 0);
      if (effUsd !== undefined && effUsd > 0) limits = { ...(baseLimits ?? {}), usd: effUsd };
    }
    const { nativeOff, nativeItems } =
      agent.id === LEAD_SKILL_AGENT_ID
        ? this.settings.leadSkillNative(agent.provider, account, permission)
        : this.settings.runNative(agent.provider, account, permission);
    const prevSessionId = this.store.getSideFollowUpSession(conv.id, thread.id);
    const systemPrompt = buildSideFollowUpBriefing(agent);
    const denial = process.platform === 'win32' ? undefined : await this.projectDenials(conv, isOpenProvider(agent.provider));
    const siblingSideDirs: string[] = [];
    if (process.platform !== 'win32') {
      const sideRoot = sideAttachmentsRoot(conv.id);
      try {
        for (const entry of readdirSync(sideRoot)) {
          if (entry === thread.id) continue;
          siblingSideDirs.push(join(sideRoot, entry));
        }
      } catch {
        /* no side attachments root on disk yet */
      }
    }
    const protectedPaths = [
      ...(isOpenProvider(agent.provider) ? protectedReads : agentProtectedReads)(),
      ...(denial?.paths ?? []),
      ...siblingSideDirs,
    ];
    const heartbeatMin = this.settings.limits().turnHeartbeatMinutes;
    const timeoutMs = this.settings.limits().turnTimeoutMinutes * 60_000;
    const stateKey = stateKeys.sideFollowUp(conv.id, thread.id);
    const sideDir = sideAttachmentsDir(conv.id, thread.id);
    const generatedMedia: SavedGeneratedMedia[] = [];
    const cleanupGeneratedMedia = () => {
      if (!generatedMedia.length) return;
      removeSideGeneratedMedia(
        conv.id,
        thread.id,
        generatedMedia.map((item) => item.filename),
      );
      generatedMedia.length = 0;
    };

    const invoke = async (sessionId: string | undefined): Promise<RunResult> => {
      const heartbeat = new TurnHeartbeat({ heartbeatMs: heartbeatMin * 60_000, now: this.clock });
      const attemptSignal = AbortSignal.any([abort.signal, heartbeat.signal]);
      const attemptEnv = this.settings.env(agent.provider, account);
      let activeSessionId = sessionId;
      const prompt = buildSideFollowUpPrompt({
        conv,
        reply,
        thread,
        question: userMsg.text,
        attachments: userMsg.attachments,
        currentUserMessageId: userMsg.id,
        fresh: !sessionId,
      });
      const hasSideAttachments = thread.messages.some((m) => (m.attachments?.length ?? 0) > 0);
      const userImages = userMsg.attachments?.length ? sideImageInputs(conv.id, thread.id, userMsg.attachments) : [];
      const onEvent = (e: AgentEvent) => {
        heartbeat.alive();
        if (!threadAlive()) return;
        if (e.type === 'session' && e.sessionId) {
          activeSessionId = e.sessionId;
          this.store.saveSideFollowUpSession(conv.id, thread.id, e.sessionId);
        } else if (e.type === 'text' && e.text) {
          agentMsg.text += e.text;
          this.hub.emit(conv.id, { type: 'side_follow_up_delta', threadId: thread.id, messageId: agentMsg.id, text: e.text });
        } else if (e.type === 'media') {
          const saved = persistGeneratedMedia(e, {
            dir: sideDir,
            allowedPathRoots: allowedGeneratedMediaRoots({
              provider: agent.provider,
              cwd: conv.settings.cwd,
              addDirs: conv.settings.extraCwds,
              env: attemptEnv,
              sessionId: activeSessionId,
            }),
            alreadySavedCount: generatedMedia.length,
          });
          if (saved) generatedMedia.push(saved);
        }
      };
      try {
        return await withOutputActivity(
          () => heartbeat.alive(),
          () =>
            sideRunner.run({
              bin: this.settings.bin(agent.provider),
              env: attemptEnv,
              backends: this.settings.backendsFor(agent.provider),
              nativeOff,
              nativeItems,
              sandboxTerminal: this.settings.sandboxTerminal(agent.provider),
              prompt,
              systemPrompt,
              sessionId,
              cwd: conv.settings.cwd,
              ...(conv.settings.extraCwds?.length ? { addDirs: conv.settings.extraCwds } : {}),
              permission,
              timeoutMs,
              stateKey,
              model,
              effort,
              ...(limits ? { limits } : {}),
              signal: attemptSignal,
              onEvent,
              ...(userImages.length ? { images: userImages } : {}),
              ...(hasSideAttachments ? { attachmentsDir: sideDir } : {}),
              protectedPaths,
            }),
        );
      } finally {
        heartbeat.dispose();
      }
    };

    try {
      let result: RunResult;
      try {
        result = await invoke(prevSessionId);
      } catch (err) {
        // Stale side-thread session: retry once fresh with full side-thread history if nothing streamed yet.
        if (prevSessionId && !abort.signal.aborted && !agentMsg.text && !generatedMedia.length && threadAlive()) {
          cleanupGeneratedMedia();
          this.store.saveSideFollowUpSession(conv.id, thread.id, undefined);
          result = await invoke(undefined);
        } else {
          throw err;
        }
      }
      if (!threadAlive()) {
        cleanupGeneratedMedia();
        return;
      }
      if (result.sessionId) this.store.saveSideFollowUpSession(conv.id, thread.id, result.sessionId);
      agentMsg.text = finalizeGeneratedMediaText(agentMsg.text, generatedMedia, sideFollowUpMediaRoots(conv, thread));
      agentMsg.status = 'done';
      agentMsg.meta = {
        durationMs: this.clock() - started,
        ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}),
        ...(result.inputTokens !== undefined ? { inputTokens: result.inputTokens } : {}),
        ...(result.outputTokens !== undefined ? { outputTokens: result.outputTokens } : {}),
      };
      thread.updatedAt = this.clock();
      this.store.saveSideFollowUpMessage(conv.id, agentMsg, agentSeq);
      this.hub.emit(conv.id, { type: 'side_follow_up_message', threadId: thread.id, message: { ...agentMsg } });
      const doneBudgets = this.budgetStatusesFor(conv);
      if (doneBudgets.length) this.emitConversation(conv, doneBudgets);
    } catch (err) {
      if (!threadAlive()) {
        cleanupGeneratedMedia();
        return;
      }
      agentMsg.text = finalizeGeneratedMediaText(agentMsg.text, generatedMedia, sideFollowUpMediaRoots(conv, thread));
      if (abort.signal.aborted) {
        agentMsg.status = 'aborted';
      } else {
        agentMsg.status = 'error';
        agentMsg.error = err instanceof Error ? err.message : String(err);
      }
      const hasUsage = err instanceof AgentRunError && Boolean(err.usage);
      agentMsg.meta = {
        durationMs: this.clock() - started,
        ...(err instanceof AgentRunError && err.usage
          ? {
              ...(err.usage.costUsd !== undefined ? { costUsd: err.usage.costUsd } : {}),
              ...(err.usage.inputTokens !== undefined ? { inputTokens: err.usage.inputTokens } : {}),
              ...(err.usage.outputTokens !== undefined ? { outputTokens: err.usage.outputTokens } : {}),
            }
          : {}),
      };
      thread.updatedAt = this.clock();
      this.store.saveSideFollowUpMessage(conv.id, agentMsg, agentSeq);
      this.hub.emit(conv.id, { type: 'side_follow_up_message', threadId: thread.id, message: { ...agentMsg } });
      if (hasUsage) {
        const errBudgets = this.budgetStatusesFor(conv);
        if (errBudgets.length) this.emitConversation(conv, errBudgets);
      }
    }
  }

  /** Record a sign-in expiry when no usable fallback account remains, emitting a deduplicated alert. */
  private reportAuthExpired(conv: Conversation, provider: Provider, account: string, detail: string, runId?: string): void {
    const id = this.settings.resolveAccount(provider, account);
    const { action } = this.authAlerts.recordFailure(provider, id, detail, false);
    this.store.durable.appendEvent(conv.id, runId, 'auth_expired', {
      provider,
      account: id || 'default',
      alerted: action === 'alert',
    });
    if (action === 'alert') {
      this.onAuthExpired?.({
        convId: conv.id,
        convTitle: conv.title,
        provider,
        account: id,
        accountLabel: this.settings.accountLabel(provider, id),
        detail: detail.trim().slice(0, 300),
      });
    }
  }

  /** Clear runtime auth-expiry state once an account succeeds a turn or signs in again. */
  clearAuthExpired(provider: Provider, account = '', event: 'turn_succeeded' | 'signed_in' = 'signed_in'): void {
    const id = this.settings.resolveAccount(provider, account);
    if (this.authAlerts.clear(provider, id, event)) {
      this.onAuthRecovered?.({ provider, account: id });
    }
  }

  /**
   * Harness Relay stopped the team at one of its limits (`reason`) and hands the chat back to the user: its note
   * says so (`text`) and is marked with the reason, so that the chat needs the user until a message or a reply
   * comes after it (`handBackNote()`: the sidebar's summary, the alerts, the project's For me to handle), and
   * nothing Relay sends by itself starts the team meanwhile (`relayMade()`): a job's end waits in the queue
   * (`jobEnded()`, `startQueued()`), the team checks are not sent back (`autoFixStep()`, `startAutoFix()`), and
   * a project's wake by another task's member waits (`wakeThread()`). The user's own messages, and their
   * automation's, go on.
   */
  private handBack(
    conv: Conversation,
    reason: HandBackReason,
    text: string,
    more: { undone?: number; unshared?: boolean } = {},
  ): ChatMessage {
    return this.systemNote(conv, text, [], reason, more);
  }

  /** A job's end refused at the wakes in a row while the team works: its card waits for the run's end (`takeHandBack()`). */
  private markHandBackPending(conv: Conversation, job: Job): boolean {
    const msg = conv.messages.find((m) => m.id === job.messageId);
    const part = msg?.parts.find((p): p is JobPart => p.type === 'job' && p.id === job.part.id);
    if (!msg || !part) return false;
    part.handBackPending = true;
    this.saveCard(conv, msg);
    return true;
  }

  /**
   * At a run's end (and when none starts after all, or none is carried on after a restart): the jobs' ends refused at
   * the wakes in a row while the team worked (`handBackPending`) hand the chat back now, unless the user stopped the run
   * or spoke since; kept while Harness Relay stops (`pendingJobHandBack()`).
   */
  private takeHandBack(conv: Conversation, stopped: boolean): void {
    const cards = conv.messages.filter((m) => m.parts.some((p) => p.type === 'job' && p.handBackPending));
    if (!cards.length) return;
    const limit = this.jobs?.limits.jobWakesInARow ?? this.settings.limits().jobWakesInARow;
    const step = pendingJobHandBack({
      closing: this.closing,
      stopped,
      handedBack: handedBack(conv.messages),
      wakes: jobWakesInARow(conv.messages, conv.queue),
      limit,
    });
    if (step === 'keep') return;
    let name = '';
    for (const m of cards) {
      for (const p of m.parts) {
        if (p.type !== 'job' || !p.handBackPending) continue;
        name = p.name;
        delete p.handBackPending;
      }
      this.saveCard(conv, m);
    }
    if (step === 'write') this.handBack(conv, 'job-wakes', t().jobs.wakeLimit(name, limit));
  }

  /**
   * The user settled a hand-back without a message (`reason`'s, when it is the one the chat waits on): its
   * note stays as it reads, without its mark, so the chat no longer waits for them. The team checks' once
   * the latest result no longer holds the queue (skipped, or passing when checked again).
   */
  private settleHandBack(conv: Conversation, reason: HandBackReason): void {
    const note = handBackNote(conv.messages);
    if (!note || handBackOf(note) !== reason) return;
    note.parts = withoutHandBack(note).parts;
    this.hub.emit(conv.id, { type: 'message', message: note });
    this.store.saveMessage(conv.id, note, true);
    this.emitStatus(conv.id);
    // No run follows it (the team checks skipped, or passing when checked again): its run's end is decided now, so
    // a project's task is reviewed (or the tasks that waited for it start) as at any other end (`taskRunEnded()`).
    this.taskRunEnded(conv);
  }

  /** The team checks' hand-back ends once the latest result no longer holds what waits (`checksHold()`). */
  private settleChecksHandBack(conv: Conversation): void {
    if (!checksHold(conv.messages)) this.settleHandBack(conv, 'checks');
  }

  /** A note of Harness Relay's in the chat (`handBack`: one that hands the chat back to the user, `handBack()`). */
  systemNote(
    conv: Conversation,
    text: string,
    more: MessagePart[] = [],
    handBack?: HandBackReason,
    note: { undone?: number; unshared?: boolean } = {},
  ): ChatMessage {
    const msg: ChatMessage = {
      id: randomUUID(),
      author: { kind: 'system' },
      createdAt: Date.now(),
      parts: [
        {
          type: 'text',
          text,
          ...(handBack ? { handBack } : {}),
          ...(note.undone ? { undone: note.undone } : {}),
          ...(note.unshared ? { unshared: true } : {}),
        },
        ...more,
      ],
      status: 'done',
    };
    conv.messages.push(msg);
    this.hub.emit(conv.id, { type: 'message', message: msg });
    this.store.saveMessage(conv.id, msg, true);
    return msg;
  }

  /** Gives a system note already in the chat new text (a schedule's later skipped times added to it). */
  private rewriteNote(conv: Conversation, msg: ChatMessage, text: string): void {
    msg.parts = [{ type: 'text', text }];
    this.hub.emit(conv.id, { type: 'message', message: msg });
    this.store.saveMessage(conv.id, msg, true);
  }

  /**
   * The note of a time the scheduler skipped (`why`, its reason, ends the sentence). While the team cannot
   * take the schedule's message (a run goes on, which may take many turns; it waits for the user's
   * answer, for as long as the user takes), every time that comes due is skipped. One that follows the
   * conversation's latest note of skipped times (`skipNotes`), of the same schedule (`s`, as the scheduler
   * left it then: not saved since) and for the same reason, with nothing written in the chat since, and
   * the time right after the latest it counts (`nextRun()`: none came between them that was not skipped,
   * nor any dropped as missed, while the computer slept, say), is added to that note instead of
   * leaving one of its own.
   */
  noteSkipped(conv: Conversation, s: ConversationSchedule, due: number, why: string): void {
    const prev = this.skipNotes.get(conv.id);
    const last = conv.messages.at(-1);
    if (prev && last?.id === prev.messageId && prev.schedule === s && prev.why === why && nextRun(s, prev.last) === due) {
      prev.count++;
      prev.last = due;
      prev.schedule = conv.schedule;
      this.rewriteNote(conv, last, t().scheduleSkippedNotes(scheduleTime(prev.first, s), scheduleTime(due, s), prev.count, why));
      return;
    }
    const note = this.systemNote(conv, t().scheduleSkippedNote(scheduleTime(due, s), why));
    this.skipNotes.set(conv.id, { messageId: note.id, schedule: conv.schedule, first: due, last: due, count: 1, why });
  }

  private emitStatus(id: string): void {
    this.hub.emit(id, {
      type: 'status',
      running: this.isRunning(id),
      activeAgentIds: this.activeAgentIds(id),
      commandRunning: this.commandRunning(id),
      folderHeld: this.folderHeld(id),
      preparing: this.isPreparing(id),
    });
  }
}

/** Whether a path is a folder now (a suggestion's folder may have been moved or deleted since). */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
