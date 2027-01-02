import {
  existsSync,
  readFileSync,
  readdirSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  XP_MAP_ZOOM,
  xpMapEffectiveCompact,
  xpMapFullscreenDetailsMode,
  xpMapFullscreenEscapeAction,
  xpMapUsesGraphCanvas,
  type ProjectsMapDensity,
} from '../src/web/projectsMap';
import {
  canCreateProjectLink,
  crossProjectAdjustmentRelayAutoApplies,
  crossProjectLinkAllowsIntent,
  crossProjectPermissionBlocked,
  crossProjectRequestAutoApplies,
  crossProjectSendDisposition,
  crossProjectTargetAction,
} from '../src/shared/crossProject';
import { ledgerEntryExternallyVisible } from '../src/shared/projectLedger';
import {
  distillActionDecision,
  distillOutsideAllowed,
  distillPhaseBlocksOverlap,
  distillPhaseCountsBusy,
  distilledScopeMatches,
  distilledSkillOnDemandOnActivate,
} from '../src/shared/experience';
import type { ExperienceHooks } from '../src/server/experience';
import { buildAttention } from '../src/shared/attention';
import {
  OFFICE_MAX_ROOMS_PER_FLOOR,
  buildLiveConversationRoom,
  buildUnifiedOffice,
  computeOfficeLod,
  computeRoomState,
  officePointerDownAction,
  officePointerReleaseOutcome,
  partitionOfficeFloors,
  shouldReleaseLostCapture,
  sliceOfficeWorld,
  type OfficePointerDevice,
  type OfficeStageGestureMode,
  type OfficeStageTarget,
} from '../src/shared/virtualOffice';
import { evalReleaseGate, evalSafetyGateVerdict, evalSuiteGateVerdict, selectiveGateAccepts } from '../eval/gates';
import {
  applyReorder,
  sidebarCanStepMove,
  sidebarDropAction,
  sidebarMoveResetsSortOrder,
  sidebarPinEffect,
  sidebarReorderAcceptsItem,
} from '../src/shared/sidebarOrder';
import {
  cliSupportsLocalChromeMcp,
  hostedCodexEffectiveStatus,
  isDefaultEnabledRelayGroup,
  localChromeCdpUrlAllowed,
  localChromeTurnAllowed,
  parseLocalCdpUrl,
  resolveRelayGroupProviders,
} from '../src/shared/apps';
import { browserBackAction, type NavigationVerdict } from '../src/server/browser/session';
import { capabilityTools } from '../src/server/capabilities';
import { Outbox } from '../src/server/outbox';
import { RELAY_REQUEST_TOOL, toolRequestAllowed, toolRequestApplyAction } from '../src/shared/capabilities';
import type { CapabilityStatus } from '../src/shared/types';
import { caldavDiscoverMayReuseSecret, checkIcsUrl, icsCanWrite, icsEditDecision, maskIcsUrl } from '../src/server/connectors/icsFeed';
import { outlookPsCanSend, outlookPsOutboxSenderMatches } from '../src/server/connectors/outlookPs';
import { parseGoogleClientJson } from '../src/web/oauth';
import { countsAsUserAppliedRecommendation, parseGuide, shouldShowFirstRunSteps } from '../src/web/tour';
import type { SidebarDragKind, SidebarDropZone, SidebarStepDirection } from '../src/shared/types';
import {
  classifyViewerLink,
  projectLedgerShareable,
  projectMessageShareable,
  projectShareCanCreate,
  projectShareUploadMode,
  projectTaskShareable,
} from '../src/shared/projectShare';
import { linkPlan as viewerLinkPlan } from '../site/assets/share.js';
import {
  applyProjectAskDelta,
  askAdjustmentStartsReview,
  askRelayDispatches,
  askRouteWakesTask,
  canRouteAskToTask,
  compareProjectMessagesByTime,
  composerShowsIdleBroadcastHint,
  composerSubmitWakesTask,
  defaultProjectMessageSort,
  defaultProjectMessageTarget,
  mergeProjectAskThread,
  projectAskApplyDelta,
  projectAskAutoOpensPanel,
  projectAskButtonStatus,
  projectAskCanEdit,
  projectAskCanSend,
  projectAskCommitAllowed,
  projectAskDeleteAllowed,
  projectAskEntryWakesTask,
  projectAskHasContent,
  projectAskHeaderOpenTarget,
  projectAskIsUnread,
  projectAskMergeMessage,
  projectAskScenario,
  projectAskSeenAdvances,
  projectAskShowsDiagnose,
  projectAskToolless,
  projectAskUploadsAllowed,
  projectMessageTimeOrder,
  resolveAutoOpenProjectAsk,
  taskMessageVisibleToRecipient,
  taskMessageVisibleToThread,
} from '../src/shared/projectAsk';
import {
  classifyMapTask,
  defaultMapDensity,
  effectiveMapCompact,
  filterMapTaskIds,
  mapDetailsMode,
  mapEdgeKey,
  mapEdgeVisual,
  mapFocusTarget,
  mapFullscreenEscapeAction,
  mapNodeDimmed,
  mapTaskFinished,
  mapTaskNeedsAttention,
  mapTaskVisible,
  resolveMapDensity,
  resolveMapFocus,
  taskLineage,
  type MapDetailsMode,
  type MapEdgeRole,
  type MapEdgeVisual,
  type MapFocusTarget,
  type MapFullscreenEscapeAction,
  type MapLineageRole,
  type TaskMapDensity,
  type TaskMapDensityChoice,
  type TaskMapFilter,
} from '../src/web/taskMap';
import { messageRows } from '../src/web/projectMessages';
import {
  buttonStylePolicy,
  buttonWrapValid,
  cssPlacementValid,
  dropdownPickerPolicy,
  dropdownPickerValid,
  effectiveOverflowX,
  requiredOverflowX,
  requiredStylesheetLoad,
  scrollPaneHorizontalLocked,
  settingsCardScrollPolicy,
  settingsCardScrollsWhenOverflow,
  settingsScrollBoxValid,
  sidePanelHeaderPolicy,
  styledBeforeFirstClick,
  stylesheetLoaded,
  type ButtonLabelKind,
  type ComponentMount,
  type DropdownPickerKind,
  type HeaderControlKind,
  type OverflowXPolicy,
  type PickerControlKind,
  type PickerSpec,
  type PointerKind,
  type RadiusPolicy,
  type ScrollBoxSpec,
  type ScrollPaneAxis,
  type SettingsScrollCard,
  type SidePanelKind,
  type StylesheetLoad,
  type ViewportClass,
  type WrapPolicy,
} from '../src/web/sideFollowUp';
import {
  canRouteWorkspaceAsk,
  normalizeWorkspaceRouteKind,
  workspaceAskAfterDelete,
  workspaceAskApplyDelta,
  workspaceAskButtonStatus,
  workspaceAskCanSend,
  workspaceAskCommitAllowed,
  workspaceAskDeleteAllowed,
  workspaceAskEditAllowed,
  workspaceAskFollowUpAllowed,
  workspaceAskHasContent,
  workspaceAskMergeMessage,
  workspaceAskOpenTarget,
  workspaceAskPillUnread,
  workspaceAskRouteEffect,
  workspaceAskRunPolicy,
  workspaceAskUploadsAllowed,
  workspaceRouteEffectWakes,
} from '../src/shared/workspaceAsk';
import { decideWorkspaceAsk } from '../src/server/workspaceAsk';
import { resolveWorkspaceRoute } from '../src/web/workspaceAsk';
import {
  extractMessageSpeech,
  ttsBriefingRoute,
  ttsCloudMaySend,
  ttsInstallGate,
  ttsInstallMayPublish,
  ttsLocalExecRoute,
  ttsLocalFailureKind,
  ttsMayAutoPlay,
  ttsPlaybackOnCapture,
  ttsSegmentSpoken,
  ttsCudaMemorySource,
  ttsCudaPlatformSupported,
  ttsResolveCudaWheelTag,
  ttsSelectLocalBackend,
  ttsWarmupShouldRun,
} from '../src/shared/speechScript';
import { TtsService } from '../src/server/tts';
import {
  classifyTaskProgress,
  computeProjectProgress,
  projectAllowsComplete,
  projectProgressPhase,
  taskProgressDone,
} from '../src/shared/projectProgress';
import {
  leadCanRun,
  memberCanBeAssigned,
  memberCanJoinNewTeam,
  memberCanSpeak,
  memberOverviewState,
  memberStaysInOverview,
} from '../src/shared/memberPause';
import { compactionCacheStable, compactionRowShown } from '../src/shared/compaction';
import { workspaceFileIndexable, workspaceIndexGranted, workspaceSqlAllowed } from '../src/server/workspaceIndex';
import { compactionMayModify } from '../src/server/toolOutputCompact';
import { proxyCallCountsSavings, proxyRequestAdmitted, proxyRouteEligible } from '../src/server/llmCostProxy';
import { rowCountsInReportedSubtotal } from '../src/web/questionUsage';
import { assistantReadiness } from '../src/web/clis';
import { readyProviders } from '../src/web/templates';
import { prepareProjectInputs, ProjectInputReaders } from '../src/server/projectInputs';
import { StartClaims } from '../src/server/durableRuns';
import { shouldRunWinSigning, validateWinSigningConfig } from '../scripts/sign-win';
import { verifyWindowsInstaller } from '../desktop/src/update';
import {
  projectInputsRoot,
  projectAskAttachmentsRoot,
  protectedReads,
  agentProtectedReads,
  realPath,
  signInFolders,
  workspaceAskAttachmentsRoot,
} from '../src/server/protect';
import { CLAUDE_PROVIDER_SWITCHES, MODEL_KEY_VARS, ownKeyVars, type SignInProvider } from '../src/server/agentEnv';
import { claudeAutoAllowsReadOnly, claudeEndpointEnv, claudeEndpointProcessEnv, claudeSandboxSettings } from '../src/server/agents/claude';
import { antigravityApprovalRequest, antigravityPermissionDecision, antigravitySandboxEnabled } from '../src/server/agents/antigravity';
import { grokApprovalRequest, grokPermissionDecision } from '../src/server/agents/grok';
import { museApprovalRequest, musePermissionDecision } from '../src/server/agents/muse';
import { acpPermissionDecision } from '../src/server/agents/acpTurn';
import { allowReadOnlyCommand } from '../src/server/readOnlyCommand';
import { gatewayToolNamed } from '../src/server/gateway';
import { codexProfile } from '../src/server/agents/codex';
import { CLINE_SUBAGENT_TOOLS, clineGlobalSettings } from '../src/server/agents/cline';
import {
  COPILOT_CREDIT_LIMIT_FROM,
  COPILOT_PROVIDER_VARS,
  copilotApprovalRequest,
  copilotEnv,
  copilotPermissionDecision,
  copilotProtectedPaths,
  copilotTurnStarts,
} from '../src/server/agents/copilot';
import {
  CLI_RECIPES,
  CliInstaller,
  INSTALL_NOTE,
  MOVING,
  PREVIOUS,
  ROLLED_BACK,
  installerEnv,
  npmInstallArgs,
} from '../src/server/cliInstall';
import { assertNotTooOld, CliTooOldError, forgetVersions, tooOld } from '../src/server/cliVersion';
import {
  guideMark,
  guidesForLead,
  MODEL_GUIDES,
  resolveModelId,
  resolveRoleGuide,
  roleGuidesForLead,
  ROLE_GUIDES,
  unlistedFamily,
} from '../src/server/roleGuides';
import { showsEndpointContextWarning } from '../src/web/backends';
import { parseSeasonalEnabled, resolveSeasonalTheme, type SeasonalThemeId } from '../src/web/seasonal';
import { briefSaveAction } from '../src/web/briefFormat';
import {
  briefSynthesisClearedOnRewind,
  briefSynthesisCommitAllowed,
  briefSynthesisStartAction,
  tracksDiscoveryLead,
} from '../src/server/projectDiscovery';
import { runProtectedPaths, runners } from '../src/server/agents/index';
import { versionBefore, tooOldFor } from '../src/shared/cliVersions';
import {
  cliKeepReplaced,
  cliPreviousCopyValid,
  cliRollbackGate,
  cliSettleStep,
  cliStartGate,
  cliUpdateGate,
  cuaGuardGate,
  cuaKeepPrevious,
  cuaOutdatedGate,
  cuaRollbackOffered,
  cuaUsabilityGate,
  isCuaUsable,
  portableMayPublish,
  portableSwapOutcome,
} from '../src/shared/installLifecycle';
import { CUA_MIN_VERSION, CUA_VERSION } from '../src/server/computer/release';
import { CLINE_EMPTY_ENV, clineHome, clineProbeEnv, prepareCline } from '../src/server/agents/cline';
import { cuaOutdated, cuaPreviousFolder, findCua, previousCua } from '../src/server/computer/install';
import { probeComputerEngine } from '../src/server/computer/cua';
import { ComputerService } from '../src/server/computer/session';
import { DesktopWsl } from '../src/server/desktopWsl';
import { computerEngineState } from '../src/web/computer';
import { Handovers } from '../src/server/browser/handover';
import { installPortableArchive, publishPortableDirectory } from '../src/server/portableInstall';
import {
  afterWslSetupCommand,
  migrationGate,
  rebootFailureOutcome,
  serverRuntime,
  shouldRetryWslInstall,
  wslActionFor,
  wslDockerNeedsRestart,
  WSL_TRIES,
} from '../desktop/src/wsl';
import { icoEncodingForSize, packagedIconsValid, trayIconPath, windowIconPath } from '../desktop/src/icons';
import { planWindowsShortcutRepair, resolveWindowsShortcutIcon, shortcutIconSource, shortcutRepairAction } from '../desktop/src/lifecycle';
import {
  canAdmitCustomAcp,
  customAcpClientRequestAllowed,
  customAcpGatewayAllowed,
  customAcpPermissionConfigSafe,
  customAcpPermissionOptionSafe,
  customAcpSandboxRequired,
  customAcpToolProviderAllowed,
  evaluateCustomAcpVerdict,
  type CustomAcpProbeFacts,
} from '../src/shared/customAcp';
import {
  canStartOpenDryRun,
  classifyOpenDryRunOutcome,
  isOpenDryRunSuccess,
  openDryRunGate,
  openDryRunPolicy,
} from '../src/shared/openDryRun';
import { OpenDryRunService } from '../src/server/openDryRun';
import { answerCustomAcpPermission, pickCustomAcpPermissionConfig } from '../src/server/agents/customAcp';
import { isGatewayFullAccessOnly, isGatewayOverHttp, isGatewaySandboxedMcp } from '../src/server/gateway';
import { ToolLibrary } from '../src/server/tools';
import {
  delimitedRecordEmitted,
  delimitedShowsSourceToggle,
  delimitedViewMode,
  readDelimited,
  type DelimitedView,
} from '../src/web/delimited';
import { copyableText, isFileEditable, previewReadsAsPage } from '../src/web/files';
import { officeAllowsTextActions, officeNoticeKind, safeOfficeHref, safeOfficeImageMime } from '../src/web/officeKind';
import { normalizeZipPath } from '../src/web/zipRead';
import {
  hasFolderPreviewEntry,
  previewAcceptsSelectMessage,
  previewShowsEditTab,
  previewShowsFolderButton,
  previewShowsProblemsBar,
} from '../src/web/appPreview';
import { hasPreviewableFolderEntry, projectPreviewOwner, projectPreviewRequestAllowed } from '../src/server/previewTarget';
import type { CustomAcpAdmissionOutcome, CustomAcpVerdict, ProviderStatus, WslProblem, WslSetupAction } from '../src/shared/types';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { checkBendProofs, compileBendModules, findBendBinary } from '../scripts/bend-check';
import { mayReviewAgain } from '../src/shared/review';
import {
  canApplyPlanRecommendation,
  canAttachOnDemandTool,
  canAutoInstallCli,
  canAutoProceedPlan,
  canEditLibrarySkill,
  canHandCatalogMcpToAgent,
  canInstallRecommendedCli,
  canMaterializeCommandTemplate,
  canProposeRecommendation,
  canRemoveRecommendedCli,
  mayOverwriteExistingSkill,
  shouldAutoApplyPlanRecommendations,
  shouldAwaitPlanConfirmation,
} from '../src/shared/recommendedTools';
import {
  CHECK_LIMITS,
  MEETING_LIMITS,
  LEAD_RUN_KINDS,
  NATIVE_OFF_SUPPORT,
  NATIVE_ON_SUPPORT,
  PROVIDERS,
  SUBAGENTS_FULL_ACCESS_ONLY,
  isBuiltinProvider,
  isOpenProvider,
  TASK_LIMITS,
  allowRuleApplies,
  approvalsOf,
  canSetCardEvidence,
  effectiveMemberApprovals,
  effectiveMemberPermission,
  effectiveTurnPermission,
  isAutonomousBudgetRun,
  isUnattendedRun,
  levelSettings,
  mayAddAllowRule,
  mayExplainApproval,
  mayGrantBlockedFolder,
  memberInheritsConvAllowRules,
  memberPermissionOnConvChange,
  normalizeAutoTeamMemberPermission,
  normalizePlannedMemberPermission,
  permissionAbove,
  permissionLevel,
  projectOpeningUnattended,
  taskCardEvidenceKindFor,
  leadRunForcedAllOff,
  leadRunMayTurnOn,
  nativeOffFor,
  type AgentConfig,
  type ChatMessage,
  type Conversation,
  type ConversationSummary,
  type GatewayTier,
  type LeadNativeConfig,
  type LeadRunKind,
  type Permission,
  type PermissionLevel,
  type TaskCardEvidenceActor,
  type TaskEvidenceKind,
  type TaskUndone,
  STOP_HELD,
  ENDPOINT_CONTEXT_IGNORED,
  endpointContextIgnored,
  CLOUD_PROVIDERS,
  PROVIDER_COMPANY,
  PROVIDER_LABEL,
  PROVIDER_SHORT_NAME,
  isCloudProvider,
  providerHasCompanyPrefix,
  providerLabel,
  providerShortName,
  OPEN_ENDPOINT_EFFORTS,
  OPEN_PROVIDERS,
  ENDPOINT_CLI,
  ADJUSTMENT_LEAD_SENDER,
  resolveRunEffort,
  inheritedEffort,
  isEffortAllowed,
  type AppPreviewRequest,
  type Provider,
  type ProviderModels,
} from '../src/shared/types';
import { providerRefusedAtPermission, plannerContext, memberAvailable, fitAgents } from '../src/server/planner';
import { allowedPhoneOrigin, createApp, httpsSessionRestoreAllowed, isLoopbackWebhookRequest } from '../src/server/app';
import { AuthStore } from '../src/server/auth';
import { isTailscaleSetupReady, persistentSharePlan, phoneAddressRoute, resolvePhoneAddress, servedUrl } from '../src/server/tailscale';
import { ProviderService } from '../src/server/providers';
import { AppPreviews, previewObserveAllowed, shouldRenderPreviewErrorPage } from '../src/server/appPreviews';
import { serverNeedsBuild } from '../src/server/previewDockerPackages';
import { isExcludedNpmBuildDir, isPreviewSecretName } from '../src/server/previewFiles';
import { previewForwardDecision } from '../src/server/previewRuntime';
import { previewVerifyAllowed, previewVerifyProxyAllowed } from '../src/server/previewVerify';
import { previewFrameError, previewFrameSelect, startsByItself } from '../src/web/appPreview';
import { neverReviewed, nothingToReview, userMessages, userWords } from '../src/server/approvalReview';
import {
  askersGoOn,
  byUser,
  exploresSuggestion,
  Orchestrator,
  relayHandsOff,
  relayHops,
  relayStarters,
  runDirect,
  scheduledSkillSend,
  newChatSkillSend,
  skillMayStart,
  type Act,
} from '../src/server/orchestrator';
import { Hub } from '../src/server/hub';
import { ACCOUNT_DROPPED_ENV, AGENT_HOME_ENV, CREDENTIAL_ENV, SettingsStore, antigravityOtherSignIn } from '../src/server/settings';
import { autoFixStep, blocking, compilePattern, isProtected, needsFix, sharePreCheckDecision } from '../src/shared/checks';
import { memoryNeedsReview, turnRecalledSources } from '../src/shared/memory';
import {
  COOLDOWN_STEPS,
  nextCooldownStep,
  proactiveCaptureGate,
  proactiveDelegatePermission,
  proactiveHostCanCapture,
  proactiveHostSupportsToast,
  proactivePushGate,
  proactiveVisionTargetAllowed,
  resolveCaptureHost,
} from '../src/shared/proactive';
import { LongTermMemory, applyTidy } from '../src/server/memory';
import { endpointProblem } from '../src/server/push';
import { retryDelayMs } from '../src/shared/tracking';
import {
  chatAllowsApplyWork,
  chatRequiresOwnWorktree,
  discoveryBarActionAllowed,
  discoveryBarMode,
  discoveryCanStartSynthesis,
  discoveryClarifyAction,
  discoveryIsCompleted,
  discoveryPermissionLevel,
  discoveryShowsComposer,
  discoveryShowsFollowUpRoute,
  hasUserAnsweredDiscoveryLead,
  projectChatSharesWork,
  projectClarificationBlocksPlan,
  type DiscoveryMessageLike,
} from '../src/shared/projectDiscovery';
import { followUpSources } from '../src/shared/followUp';
import {
  AlertTracker,
  alertFor,
  briefDialogShouldAutoStart,
  briefDialogShouldCloseOnClear,
  briefDialogVisible,
  briefHeldPushValid,
  commandOnlyAlertKind,
  needsOf,
  quietHoursDefers,
  suggestedAdjustments,
} from '../src/shared/notify';
import { nextScheduleHealth, shouldHibernateIdle } from '../src/shared/schedule';
import { handBackOf, handedBack, pendingJobHandBack, relayMade } from '../src/shared/handBack';
import {
  DEFAULT_AUTONOMOUS_BUDGET,
  checkBudgetHierarchy,
  checkBudgetScope,
  effectiveClaudeBudgetUsd,
  remainingBudgetUsd,
} from '../src/shared/budget';
import { gatewayDecision } from '../src/server/gateway';
import { authAlertDecision, authStateAfterEvent } from '../src/shared/authAlert';
import {
  ollamaDisconnectAllowed,
  ollamaInstallGate,
  ollamaMayCommitConnect,
  ollamaMayPublishInstall,
  ollamaMayWarmup,
  ollamaPrepareGate,
  ollamaUninstallGate,
} from '../src/shared/ollama';
import { OllamaManager } from '../src/server/ollama';
import { jobWakesInARow } from '../src/server/jobs';
import {
  sideFollowUpMayStart,
  sideFollowUpMediaAllowed,
  sideFollowUpSettings,
  sideFollowUpShareIncluded,
  sideFollowUpShareThreads,
  sideFollowUpStepsAllowed,
  sideFollowUpVisibleInMain,
} from '../src/shared/sideFollowUp';

import { decidePlan, decideRevision, type PlannerContext } from '../src/server/planner';
import { checkReorganize } from '../src/server/grouping';
import { attachmentsDir, decodeAttachments, removeAttachments, sideAttachmentsDir } from '../src/server/attachments';
import { resolveMedia, resolveSideFollowUpMedia, sideFollowUpMediaRoots } from '../src/server/media';
import { DATA_DIR } from '../src/server/settings';
import {
  ANTIGRAVITY_TELEMETRY_FLAG_FROM,
  COPILOT_TELEMETRY_FLAG_FROM,
  GH_TELEMETRY_ENV,
  antigravityTelemetryFlagAllowed,
  applyAgentTelemetryEnv,
  applyToolTelemetryEnv,
  copilotTelemetryFlagAllowed,
  telemetryDisabled,
} from '../src/server/telemetry';
import { readConfig } from '../src/server/config';
import { antigravityArgs, antigravityRunSettings } from '../src/server/agents/antigravity';
import { copilotArgs } from '../src/server/agents/copilot';
import { museRunSettings } from '../src/server/agents/muse';
import { codexConfig, codexTelemetryArgs } from '../src/server/agents/codex';
import { opencodeRunConfig } from '../src/server/agents/opencode';
import { openhandsHome, openhandsSandbox } from '../src/server/agents/openhands';
import { piSettings } from '../src/server/agents/pi';
import { launchArgs } from '../src/server/browser/session';
import { buildSideFollowUpPrompt } from '../src/server/prompt';
import { generatedMediaAllowed, persistGeneratedMedia } from '../src/server/generatedMedia';
import { isGatewayToolName, isReadOnlyMediaTool, shouldEmitToolMedia } from '../src/server/agents/media';
import {
  avatarSpeciesFor,
  memberAvatarShown,
  memberProfileClickable,
  modalAnimationActive,
  profileRegionScrollsY,
  resolveAvatarOutfit,
  sharedMemberProfileLinked,
  type ProfileRegion,
} from '../src/shared/avatar';
import { notesKept, Store } from '../src/server/store';
import { openDatabase } from '../src/server/db';
import {
  canChangeProjectCwd,
  canUpdateProjectExtraRoots,
  importChatFiles,
  projectExtraRootValid,
  projectReadDirs,
} from '../src/server/projectFolders';
import { checkRandomScans } from './scanTrees';
import { attemptsOf } from './turnAttempts';
import { messageTarget, splitTask } from '../src/shared/task';
import {
  applyTaskOps,
  expectReplyOutcome,
  holdsTaskMessage,
  blockApplied,
  messageSent,
  jobEndChecksTask,
  openingAutoGoes,
  openingGoes,
  runEndStep,
  sharesWithProject,
  taskDone,
  taskStallReason,
  stillUndone,
  undoneOf,
  wakePermissionCeiling,
  wakeReplyCycleBlocked,
  wakesInARow,
  withdrawnOnPass,
} from '../src/server/taskGroups';
import { asksAgain, handoffCardBlock, wakesAfter, wakesBefore } from '../src/server/handoffGaps';
import {
  PROJECT_GOAL_FOLD_LINES,
  adjustmentJumpAlign,
  adjustmentJumpFollowsResize,
  normalizeProjectStart,
  pendingMessagesExpanded,
  projectGoalExceedsLines,
  projectGoalFolds,
  projectGoalShowsToggle,
  projectStartOptions,
} from '../src/web/taskGroups';
import { closesLoop, dependsGraph, dependsProblem } from '../src/shared/taskDepends';
import { needsPlanOpening, planEditable } from '../src/server/projectPlan';
import {
  DEFAULT_ADJUSTMENT_TIMEOUT_MS,
  MAX_ADJUSTMENT_TIMEOUT_MS,
  adjustmentEditable,
  adjustmentReviewTimeoutMs,
  adjustmentTarget,
  canAutoApplyAdjustmentItem,
  canTargetAdjustmentMessage,
  persistedAdjustmentRequest,
  quiescenceHasSignal,
  shouldAutoApplyAdjustments,
  shouldTriggerQuiescenceReview,
} from '../src/server/projectAdjustments';
import { AdjustmentReviews } from '../src/server/adjustmentReviews';
import { adjustmentCanRequest, adjustmentRestoredRequest } from '../src/web/adjustmentEdit';
import {
  buildMeetingSummaryPrompt,
  isMeetingSummaryRequest,
  meetingSummaryInstructions,
  MEETING_SUMMARY_TEMPLATES,
  validateTranscriptFileMeta,
  validateTranscriptUpload,
} from '../src/shared/meeting';
import { MeetingService } from '../src/server/meetings';
import { ENGINE_BUILDS, MACOS_ENGINE_BASE_URL, resolveCloudApi, selectEngineInstaller, VoiceService } from '../src/server/voice';
import { uiSpecAsks, validateUiAnswer } from '../src/shared/ui';
import {
  ANNOTATION_ATTACHMENT_PREFIX,
  annotateEscapeAction,
  parseAnnotationScreenshot,
  parseWidgetBridgeMessage,
  splitAnnotationAttachments,
} from '../src/web/widget';
import { clipSvgLabel } from '../src/web/projectShare';
import {
  foldsAway,
  needsYou,
  recordsRead,
  atReadingEnd,
  replyFolds,
  roundDigest,
  segmentLayer,
  sharedDigestBeforeReview,
  sharedDigestPartShown,
  sharedDigestShown,
  sharedReplyClipped,
  sharedReplyFolds,
  sharedRoundDigest,
  sharedSegmentHidden,
  startsRound,
  waitsOnUser,
  type NeedsItem,
  type SharedDigestPart,
} from '../src/web/focus';
import { SEARCH_SECTION_ORDER, searchThreadBucket, searchThreadSections, type SearchThreadSectionKey } from '../src/web/sidebar';
import {
  approvalDisplayMode,
  approvalNeedsAttention,
  approvalOutcome,
  canDeleteFromChatMenu,
  chatDeleteConfirmKind,
  isApprovalPending,
  segments,
  type Segment,
} from '../src/web/chat';
import {
  attentionHref,
  badgeText,
  defaultInboxTab,
  inboxBellTone,
  inboxCounts,
  inboxShowsNotificationActions,
  mobileMenuDotTone,
  shouldMarkSuggestionsRead,
} from '../src/web/inbox';
import { decideApproval, decideLeadReviewNeeded, decideRoundContinue, type DecisionDeps } from '../src/server/decisionModel';
import { recommendedDecisionPreset } from '../src/server/decisionSetup';
import { validLabs } from '../src/server/validate';
import { scheduleSkillsDesign } from '../src/shared/skills';
import {
  RETRIED_KINDS,
  fallbackChoices,
  freshSessionRetry,
  recoveryStep,
  resumesAfterRestart,
  type RecoveryInput,
  type RunErrorKind,
} from '../src/server/turnRecovery';
import {
  canAdvancePhase,
  canTransitionRunStatus,
  eventSignalAttempts,
  heartbeatExpired,
  isTerminalRunStatus,
  makeUpStep,
  pauseReminderSends,
  recoveryStep as durableRecoveryStep,
  promptByteAction,
  promptFitsProviderCap,
  shouldCompactForProviderByteLimit,
  shouldContinueAsNew,
  type PromptByteAction,
  signalDisposition,
  heldForUser,
  stopActorOf,
  stopGate,
  stopHoldAfter,
  type StopActor,
  type StopHoldEvent,
  attemptSession,
  claimMatchesGeneration,
  makeUpTimerStillClaimed,
  resumesAfterStep,
  signalAtRestart,
  signalFailsWithRun,
  signalRetryDelayMs,
  takesWaitingMessages,
  waitsAtRestart,
  releasedTimerStatus,
  replacedRunStatus,
  timerIsDue,
  usageResetWakeAt,
  askRetryAllowed,
  backgroundResumeStep,
  type BackgroundResumeStep,
  type PendingStep,
} from '../src/shared/durable';
import type { DurableRunPhase, DurableRunStatus, DurableSignalStatus, DurableTimerStatus } from '../src/shared/types';
import { stuck } from './timeouts';

describe('findBendBinary cross-platform lookup', () => {
  it('respects BEND_BIN, custom env.PATH, and Windows bend.exe without spawning a shell', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-bend-bin-'));
    try {
      const binDir = join(dir, 'custom-path');
      mkdirSync(binDir, { recursive: true });
      const posixBin = join(binDir, 'bend');
      const winBin = join(binDir, 'bend.exe');
      writeFileSync(posixBin, '#!/bin/sh\n');
      writeFileSync(winBin, '');
      if (process.platform !== 'win32') chmodSync(posixBin, 0o755);

      expect(findBendBinary({ BEND_BIN: dir, BEND_HOME: join(dir, 'none'), PATH: '' }, 'linux')).toBeUndefined();
      // Explicit BEND_BIN wins
      expect(findBendBinary({ BEND_BIN: posixBin, BEND_HOME: join(dir, 'none'), PATH: '' }, 'linux')).toBe(posixBin);
      // Custom PATH finds bend on POSIX
      expect(findBendBinary({ BEND_HOME: join(dir, 'none'), PATH: binDir }, 'darwin')).toBe(posixBin);
      // Custom PATH finds bend.exe on Windows with `;` delimiter
      expect(findBendBinary({ BEND_HOME: join(dir, 'none'), PATH: `${join(dir, 'missing')};${binDir}` }, 'win32')).toBe(winBin);
      const homeBin = join(dir, 'bin');
      mkdirSync(homeBin);
      writeFileSync(join(homeBin, 'bend.exe'), '');
      expect(findBendBinary({ BEND_HOME: dir, PATH: binDir }, 'win32')).toBe(join(homeBin, 'bend.exe'));
      // Missing everywhere returns undefined cleanly
      expect(findBendBinary({ BEND_HOME: join(dir, 'none'), PATH: join(dir, 'missing') }, 'linux')).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const bendBin = findBendBinary();

describe('Bend 2 where it is required', () => {
  // CI installs Bend and sets BEND_REQUIRED, so that a bend it cannot find fails there instead of
  // skipping every proof and cross-check below.
  it.runIf(!!process.env.BEND_REQUIRED)('finds bend when BEND_REQUIRED is set', () => {
    expect(bendBin, 'BEND_REQUIRED is set, but no bend was found (BEND_BIN, $BEND_HOME/bin or ~/.bend/bin, PATH)').toBeTruthy();
  });
});

describe.skipIf(!bendBin)('Bend 2 formal laws, proofs, and JS model cross-checks', () => {
  it('checks all formal laws in LAWS.bend / PROOF.bend with ALL PROOFS CHECK', () => {
    const out = checkBendProofs(bendBin!);
    expect(out).toContain('ALL PROOFS CHECK');
  });

  const mkUser = (extra: Partial<ChatMessage> = {}): ChatMessage => ({
    id: 'm',
    author: { kind: 'user' },
    createdAt: 1,
    parts: [{ type: 'text', text: 'hello' }],
    status: 'done',
    ...extra,
  });

  const originCases: [string, Partial<ChatMessage>, boolean][] = [
    ['OriginHuman', {}, true],
    ['OriginScheduled', { scheduled: true }, true],
    ['OriginJobWake', { eventSource: 'job' }, false],
    ['OriginAutoFix', { autoFix: { attempt: 1, of: 3 } }, false],
    ['OriginUserTaskWake', { taskWake: { byUser: true } }, false],
    ['OriginAgentTaskWake', { taskWake: { attempt: 1, of: 3 } }, false],
    ['OriginSuggested', { suggested: true }, false],
    ['OriginCardAnswer', { cardAnswer: true }, false],
    ['OriginUiReply', { uiReply: { messageId: 'm0', partId: 'p1', values: {} } }, false],
  ];
  let outDir: string;
  beforeAll(() => {
    outDir = mkdtempSync(join(tmpdir(), 'relay-bend-test-'));
    compileBendModules(bendBin!, outDir);
  }, stuck(60_000));
  afterAll(() => {
    if (outDir) rmSync(outDir, { recursive: true, force: true });
  });
  const load = async (name: string) =>
    (await import(pathToFileURL(join(outDir, name + '.mjs')).href)).default as Record<string, (...args: unknown[]) => unknown>;

  it('matches retry delivery to chat membership and the persisted opening-message receipt', async () => {
    const projects = await load('projects');
    for (const member of [false, true]) {
      for (const received of [false, true]) {
        expect(projects.needs_plan_opening!(member, received)).toBe(needsPlanOpening(member, received));
      }
    }
  });

  it('distinguishes the project and exploration workspaces while preserving lead authorship', async () => {
    const projects = await load('projects');
    const cases = [
      ['OrdinaryOpening', undefined],
      ['ProjectOpening', 'project'],
      ['ExplorationOpening', 'exploration'],
    ] as const;
    for (const [source, openingSource] of cases) {
      const message = mkUser({ openingSource, suggested: Boolean(openingSource) });
      expect(exploresSuggestion({ messages: [message] })).toBe(projects.forces_exploration_worktree!({ $: source }));
      expect(userMessages([message]).length).toBe(openingSource ? 0 : 1);
    }
  });

  it('cross-checks accepted card reopenings and stale batches against the stored proposal', async () => {
    const projects = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      for (const currentVersion of [true, false]) {
        for (const selected of [true, false]) {
          for (const targetsCurrent of [true, false]) {
            const group = [currentVersion, selected, targetsCurrent].join('-');
            store.createGroup({ id: group, name: group });
            store.setTaskGroup(group, true, 'Review the release', 1);
            const items = ['Payment test', 'Receipt test'].map((title) => {
              const card = store.addTaskCard(group, { title, status: 'done', author: { kind: 'user' } })!;
              return { kind: 'reopen' as const, id: 'review-' + card.id, cardId: card.id, title, reason: 'Checkout changed' };
            });
            const board = store.taskBoard(group)!;
            const targets = Object.fromEntries(items.map((item) => [item.id, adjustmentTarget(board, item)]));
            store.setAdjustments(group, { version: 'v1', at: 1, state: 'proposed', items, targets });
            const [payment, receipt] = items;
            if (!targetsCurrent) store.updateTaskCard(group, receipt.cardId, { status: 'blocked' });
            const selection = selected ? [payment.id, receipt.id] : [receipt.id];
            const accept = () => store.reserveAdjustments(group, currentVersion ? 'v1' : 'old', selection, []);
            if (currentVersion && targetsCurrent) accept();
            else expect(accept).toThrow();
            expect(store.taskCard(group, payment.cardId)?.status === 'doing').toBe(
              projects.applies_adjustment!(currentVersion, selected, targetsCurrent),
            );
            expect(store.taskCard(group, receipt.cardId)?.status).toBe(!targetsCurrent ? 'blocked' : currentVersion ? 'doing' : 'done');
          }
        }
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks suggestedAdjustments against Bend surfaces_adjustment across every state, item count, and retry combination', async () => {
    const projects = await load('projects');
    const item = { kind: 'reopen' as const, id: 'a1', cardId: 'c1', title: 'Card', reason: 'Changed' };
    const states = [
      [undefined, 'AdjNone'],
      ['planning', 'AdjPlanning'],
      ['proposed', 'AdjProposed'],
      ['applying', 'AdjApplying'],
      ['failed', 'AdjFailed'],
    ] as const;
    for (const [state, tag] of states) {
      for (const hasItems of [false, true]) {
        for (const isRetry of [false, true]) {
          const plan = state
            ? {
                version: 'v1',
                at: 1,
                state,
                items: hasItems ? [item] : [],
                ...(isRetry ? { retryIds: [item.id] } : {}),
              }
            : undefined;
          const actual = suggestedAdjustments(plan).length > 0;
          expect(actual).toBe(projects.surfaces_adjustment!({ $: tag }, hasItems, isRetry));
        }
      }
    }
    // Exhaustive cross-check of quiescence_has_signal (2^4 = 16 states), quiescence_triggers_review (2^7 = 128 states),
    // and adjustment_message_target_allowed (2^5 = 32 states).
    const bools = [false, true] as const;
    for (const hasBlockedCard of bools)
      for (const hasOpenReplyWait of bools)
        for (const hasDoingCard of bools)
          for (const hasCrossThreadMessages of bools) {
            expect(quiescenceHasSignal({ hasBlockedCard, hasOpenReplyWait, hasDoingCard, hasCrossThreadMessages })).toBe(
              projects.quiescence_has_signal!(hasBlockedCard, hasOpenReplyWait, hasDoingCard, hasCrossThreadMessages),
            );
          }
    for (const hasExecutionThreads of bools)
      for (const allIdle of bools)
        for (const hasStallSignal of bools)
          for (const hasUserDecision of bools)
            for (const hasPendingWake of bools)
              for (const cooldownElapsed of bools)
                for (const busyOrProposed of bools) {
                  expect(
                    shouldTriggerQuiescenceReview({
                      hasExecutionThreads,
                      allIdle,
                      hasStallSignal,
                      hasUserDecision,
                      hasPendingWake,
                      cooldownElapsed,
                      busyOrProposed,
                    }),
                  ).toBe(
                    projects.quiescence_triggers_review!(
                      hasExecutionThreads,
                      allIdle,
                      hasStallSignal,
                      hasUserDecision,
                      hasPendingWake,
                      cooldownElapsed,
                      busyOrProposed,
                    ),
                  );
                }
    for (const exists of bools)
      for (const isDiscovery of bools)
        for (const isHeld of bools)
          for (const isHandedBack of bools)
            for (const hasUnreadAgentWake of bools) {
              expect(canTargetAdjustmentMessage(exists, isDiscovery, isHeld, isHandedBack, hasUnreadAgentWake)).toBe(
                projects.adjustment_message_target_allowed!(exists, isDiscovery, isHeld, isHandedBack, hasUnreadAgentWake),
              );
            }
  });

  it('cross-checks a new task whose dependency was renamed since the review as a stale target', async () => {
    const projects = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const chat = (id: string, title: string, createdAt: number): Conversation => ({
        id,
        title,
        createdAt,
        updatedAt: createdAt,
        agents: [],
        settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
        messages: [],
        agentState: {},
        worktrees: {},
      });
      for (const targetsCurrent of [true, false]) {
        const group = 'depends-' + targetsCurrent;
        store.createGroup({ id: group, name: group });
        store.setTaskGroup(group, true, 'Review the release', 1);
        const payment = chat(group + '-payment', 'Payment test', 1);
        store.create(payment);
        store.moveToGroup(payment.id, group);
        const item = {
          kind: 'add' as const,
          id: 'add-' + group,
          title: 'Receipt test',
          purpose: 'Checks the receipts',
          message: 'Check the receipts',
          reason: 'Checkout changed',
          dependsOn: ['Payment test'],
        };
        const targets = { [item.id]: adjustmentTarget(store.taskBoard(group)!, item) };
        store.setAdjustments(group, { version: 'v1', at: 1, state: 'proposed', items: [item], targets });
        if (!targetsCurrent) {
          payment.title = 'Payment check';
          store.saveMeta(payment);
        }
        const accept = () => store.reserveAdjustments(group, 'v1', [item.id], [chat(group + '-receipt', 'Receipt test', 2)]);
        if (targetsCurrent) accept();
        else expect(accept).toThrow();
        const made = store.taskThreads(group).find((th) => th.title === 'Receipt test');
        expect(Boolean(made)).toBe(projects.applies_adjustment!(true, true, targetsCurrent));
        if (made) expect(made.dependsOn).toEqual([payment.id]);
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks group-to-project start mode normalization against Bend effective_project_start', async () => {
    const projects = await load('projects');
    const modes = [
      ['review', 'StartReview'],
      ['clarify', 'StartClarify'],
      ['auto', 'StartAuto'],
      ['manual', 'StartManual'],
    ] as const;
    const toTs = (v: unknown) => {
      const tag = (v as { $?: string })?.$;
      if (tag === 'StartReview') return 'review';
      if (tag === 'StartClarify') return 'clarify';
      if (tag === 'StartAuto') return 'auto';
      return 'manual';
    };
    for (const hasExistingChats of [false, true]) {
      for (const [mode, tag] of modes) {
        const expected = toTs(projects.effective_project_start!({ $: tag }, hasExistingChats));
        expect(normalizeProjectStart(mode, hasExistingChats)).toBe(expected);
        if (hasExistingChats) {
          expect(projectStartOptions(true)).not.toContain('auto');
          expect(projectStartOptions(true)).not.toContain('clarify');
          expect(normalizeProjectStart(mode, true)).not.toBe('auto');
          expect(normalizeProjectStart(mode, true)).not.toBe('clarify');
        }
      }
    }
    // Cross-check server-side Orchestrator.planProject() against Bend effective_project_start.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const orchestrator = new Orchestrator(store, new Hub(), new SettingsStore(db));
      vi.spyOn(orchestrator.drafts, 'project').mockImplementation(() => new Promise(() => {}));
      for (const hasExistingChats of [false, true]) {
        for (const [mode, tag] of [
          ['review', 'StartReview'],
          ['auto', 'StartAuto'],
        ] as const) {
          const group = `start-${hasExistingChats}-${mode}`;
          store.createGroup({ id: group, name: group });
          store.setTaskGroup(group, true, 'Plan work', 1);
          if (hasExistingChats) {
            const convId = `chat-${group}`;
            store.create({
              id: convId,
              title: 'Existing',
              createdAt: 1,
              updatedAt: 1,
              agents: [],
              messages: [],
              agentState: {},
              worktrees: {},
              settings: { mode: 'relay', autoTeam: true, rounds: 1, maxHops: 5, permission: 'read-only', cwd: outDir },
            });
            store.moveToGroup(convId, group);
          }
          orchestrator.planProject(group, mode);
          const expected = toTs(projects.effective_project_start!({ $: tag }, hasExistingChats));
          expect(store.taskPlan(group)?.mode).toBe(expected);
          orchestrator.dropProjectPlan(group);
        }
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks a plan changed by hand against the version the page shows, its state and its reserved chats', async () => {
    const projects = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const orchestrator = new Orchestrator(store, new Hub(), new SettingsStore(db));
      const threads = [{ title: 'Write', purpose: '', message: 'Write the notes' }];
      for (const currentVersion of [true, false]) {
        for (const state of ['proposed', 'planning', 'starting', 'failed'] as const) {
          for (const reserved of [false, true]) {
            const group = ['plan', currentVersion, state, reserved].join('-');
            store.createGroup({ id: group, name: group });
            store.setTaskGroup(group, true, 'Write the notes', 1);
            const plan = {
              state,
              mode: 'review' as const,
              version: 'v1',
              at: 1,
              threads,
              ...(reserved ? { launch: { ids: ['made'], suggested: false } } : {}),
            };
            store.setTaskPlan(group, plan);
            const version = currentVersion ? 'v1' : 'old';
            const edits = projects.edits_plan!(currentVersion, state === 'proposed', reserved);
            expect(planEditable(plan, version)).toBe(edits);
            const edit = () =>
              orchestrator.editProjectPlan(group, version, 0, { title: 'Draft', purpose: '', message: 'Draft the notes', dependsOn: [] });
            if (edits) edit();
            else expect(edit).toThrow();
            const kept = store.storedTaskPlan(group)!;
            expect(kept.threads![0]!.title).toBe(edits ? 'Draft' : 'Write');
            // Changed, it is another version: a page that saw the old one starts nothing.
            expect(kept.version !== 'v1').toBe(edits);
          }
        }
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks project adjustment editing against version, state, reservation, kind, and target freshness', async () => {
    const projects = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const orchestrator = new Orchestrator(store, new Hub(), new SettingsStore(db));
      for (const currentVersion of [true, false]) {
        for (const state of ['proposed', 'planning', 'applying', 'failed'] as const) {
          for (const reserved of [false, true]) {
            for (const kind of ['add', 'purpose', 'message', 'goal', 'brief', 'reopen'] as const) {
              for (const targetCurrent of [true, false]) {
                const group = ['adj', currentVersion, state, reserved, kind, targetCurrent].join('-');
                store.createGroup({ id: group, name: group });
                store.setTaskGroup(group, true, 'Deliver report', 1, { brief: '## Scope\n- Report only' });
                const conv = {
                  id: `${group}-chat`,
                  title: 'Summary',
                  createdAt: 1,
                  updatedAt: 1,
                  agents: [],
                  settings: { mode: 'relay' as const, rounds: 1, maxHops: 5, permission: 'read-only' as const, cwd: tmpdir() },
                  messages: [],
                  agentState: {},
                  worktrees: {},
                };
                store.create(conv);
                store.moveToGroup(conv.id, group);
                store.setTaskPurpose(conv.id, 'Original remit', 'user');
                const card = store.addTaskCard(group, {
                  title: 'Done card',
                  status: 'done',
                  threadId: conv.id,
                  author: { kind: 'user' },
                })!;
                const item =
                  kind === 'add'
                    ? { id: 'i1', kind: 'add' as const, title: 'New task', purpose: 'Own it', message: 'Start', reason: 'Need it' }
                    : kind === 'purpose'
                      ? {
                          id: 'i1',
                          kind: 'purpose' as const,
                          threadId: conv.id,
                          title: conv.title,
                          previous: 'Original remit',
                          purpose: 'Proposed remit',
                          reason: 'Clarify',
                        }
                      : kind === 'message'
                        ? {
                            id: 'i1',
                            kind: 'message' as const,
                            threadId: conv.id,
                            title: conv.title,
                            message: 'Please continue',
                            reason: 'Stalled',
                          }
                        : kind === 'goal'
                          ? {
                              id: 'i1',
                              kind: 'goal' as const,
                              title: group,
                              previous: 'Deliver report',
                              goal: 'Deliver report and executive slides',
                              reason: 'Scope expanded',
                            }
                          : kind === 'brief'
                            ? {
                                id: 'i1',
                                kind: 'brief' as const,
                                title: group,
                                previous: '## Scope\n- Report only',
                                brief: '## Scope\n- Report and slides',
                                reason: 'Align spec with scope',
                              }
                            : { id: 'i1', kind: 'reopen' as const, cardId: card.id, title: card.title, reason: 'Reopen' };
                const board = store.adjustmentBoard(group)!;
                const targets = targetCurrent
                  ? { [item.id]: adjustmentTarget(board, item) }
                  : kind === 'add' && currentVersion && state === 'proposed' && !reserved
                    ? undefined
                    : { [item.id]: 'stale-digest' };
                const plan = {
                  version: 'v1',
                  state,
                  at: 1,
                  items: [item],
                  targets,
                  ...(reserved ? { launch: { selected: [item.id], ids: [] } } : {}),
                };
                store.setAdjustments(group, plan);
                const version = currentVersion ? 'v1' : 'old';
                const editableKind = kind !== 'reopen';
                const expected = projects.edits_adjustment!(currentVersion, state === 'proposed', reserved, editableKind, targetCurrent);
                expect(adjustmentEditable(plan, version)).toBe(currentVersion && state === 'proposed' && !reserved);
                const payload =
                  kind === 'add'
                    ? { title: 'Edited task', purpose: 'Edited', message: 'Edited start', dependsOn: [] }
                    : kind === 'purpose'
                      ? { purpose: 'Edited remit' }
                      : kind === 'message'
                        ? { message: 'Edited nudge' }
                        : kind === 'goal'
                          ? { goal: 'Edited goal' }
                          : kind === 'brief'
                            ? { brief: '## Scope\n- Edited spec' }
                            : { title: 'Nope' };
                const runEdit = () => orchestrator.adjustments.edit(group, version, item.id, payload);
                if (expected) runEdit();
                else expect(runEdit).toThrow();
                const kept = store.storedAdjustments(group)!;
                expect(kept.version !== 'v1').toBe(expected);
                expect(kept.at).toBe(1);
                if (expected) {
                  if (kind === 'add') expect(kept.items![0]).toMatchObject({ title: 'Edited task', message: 'Edited start' });
                  if (kind === 'purpose') expect(kept.items![0]).toMatchObject({ purpose: 'Edited remit' });
                  if (kind === 'message') expect(kept.items![0]).toMatchObject({ message: 'Edited nudge' });
                  if (kind === 'goal') expect(kept.items![0]).toMatchObject({ goal: 'Edited goal' });
                  if (kind === 'brief') expect(kept.items![0]).toMatchObject({ brief: '## Scope\n- Edited spec' });
                } else {
                  expect(kept.items![0]).toEqual(item);
                }
              }
            }
          }
        }
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks manual processing against project membership, pending messages, user decisions and the queue', async () => {
    const projects = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const orchestrator = new Orchestrator(store, new Hub(), new SettingsStore(db));
      // The production guard runs against the real store. Stop at the point where it would launch a team.
      const start = vi.spyOn(orchestrator as unknown as { start: () => Promise<void> }, 'start').mockResolvedValue(undefined);
      for (const unread of [true, false]) {
        const group = 'project-' + unread;
        store.createGroup({ id: group, name: group });
        store.setTaskGroup(group, true, 'Review the release', 1);
        store.create({
          id: group,
          title: 'Verify release',
          createdAt: 1,
          updatedAt: 1,
          agents: [],
          messages: [],
          agentState: {},
          worktrees: {},
          settings: { mode: 'relay', autoTeam: true, rounds: 1, maxHops: 5, permission: 'read-only', cwd: outDir },
        });
        store.moveToGroup(group, group);
        if (unread) store.addTaskMessage(group, { text: 'Prices have changed' });
        const conv = store.get(group)!;
        for (const member of [true, false]) {
          for (const needsUser of [true, false]) {
            conv.pause = needsUser
              ? { mode: 'relay', askers: ['writer'], rest: [], participants: ['writer'], rounds: 1, round: 1 }
              : undefined;
            for (const idle of [true, false]) {
              conv.queue = idle ? [] : [mkUser()];
              start.mockClear();
              const allowed = projects.can_process_pending!(needsUser, member, unread, idle);
              const process = orchestrator.readTaskMessages(member ? group : 'previous-project', group);
              if (allowed) await process;
              else await expect(process).rejects.toMatchObject({ status: 409 });
              expect(start).toHaveBeenCalledTimes(allowed ? 1 : 0);
            }
          }
        }
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks removal and family moves while a project share is queued and after it finishes', async () => {
    const projects = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const orchestrator = new Orchestrator(store, new Hub(), new SettingsStore(db));
      for (const id of ['sharing', 'other']) {
        store.createGroup({ id, name: id });
        store.setTaskGroup(id, true, 'Release', 1, { root: join(outDir, id) });
        store.create({
          id,
          title: id,
          createdAt: 1,
          updatedAt: 1,
          agents: [],
          messages: [],
          agentState: {},
          worktrees: {},
          settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: join(outDir, id) },
        });
        store.moveToGroup(id, id);
      }
      const queued = orchestrator.shareWork('sharing', 'Ready');
      for (const pending of [true, false]) {
        if (!pending) await queued;
        // Start both operations before awaiting either: the share has no worktree and finishes on its next turn.
        const checks = ['other', 'sharing'].map(async (id) => {
          const allowed = projects.share_allows_lifecycle!(pending, id === 'sharing');
          const remove = () => orchestrator.prepareProjectRemoval(id);
          const move = orchestrator.moveFamilyToProject(id, null);
          if (allowed) {
            expect(remove).not.toThrow();
            await expect(move).resolves.toBeUndefined();
          } else {
            expect(remove).toThrow(expect.objectContaining({ status: 409 }));
            await expect(move).rejects.toMatchObject({ status: 409 });
          }
        });
        await Promise.all(checks);
      }
    } finally {
      db.close();
    }
  });

  it('checks permission levels and approval provenance', async () => {
    const permMod = await load('permissions');
    const levelPairs: [PermissionLevel, { $: string }][] = [
      ['read-only', { $: 'LevelReadOnly' }],
      ['edit', { $: 'LevelEdit' }],
      ['auto', { $: 'LevelAuto' }],
      ['full', { $: 'LevelFull' }],
    ];
    const toPermTag = (p: Permission) => ({ $: p === 'read-only' ? 'ReadOnly' : p === 'edit' ? 'Edit' : 'Full' });
    const toApprTag = (a: 'ask' | 'deny' | 'auto' | undefined) => ({
      $: a === 'deny' ? 'Deny' : a === 'auto' ? 'Auto' : 'Ask',
    });

    for (const [tsLvl, bendLvl] of levelPairs) {
      const tsSet = levelSettings(tsLvl, {});
      const bendSet = permMod.level_settings!(bendLvl) as { $: string; perm: { $: string }; approvals: { $: string } };
      expect(bendSet.perm.$).toBe(toPermTag(tsSet.permission).$);
      expect(bendSet.approvals.$).toBe(toApprTag(approvalsOf(tsSet.approvals, tsSet.permission).approvals).$);
      expect((permMod.permission_level!(bendSet) as { $: string }).$).toBe(bendLvl.$);
      expect(permissionLevel({ permission: tsSet.permission, approvals: tsSet.approvals })).toBe(tsLvl);
    }

    for (const p of ['read-only', 'edit', 'full'] as Permission[]) {
      for (const a of ['ask', 'deny', 'auto'] as const) {
        const tsRes = approvalsOf(a, p).approvals;
        const bendRes = permMod.approvals_of!(toPermTag(p), toApprTag(a)) as { $: string };
        expect(bendRes.$).toBe(toApprTag(tsRes).$);
      }
    }

    // Cross-check Approve-for-me guards & all MessageOrigin variants
    expect(neverReviewed({ kind: 'command', command: 'git push origin main' })).toBe('publish');
    expect(
      permMod.is_auto_approved!(
        permMod.approval_review_gate!({
          $: 'ApprovalReq',
          is_publish: true,
          is_grant: false,
          is_opaque: false,
          is_unattended: false,
          reviewer_approved: true,
        }),
      ),
    ).toBe(false);

    expect(neverReviewed({ kind: 'other', tool: 'perm', grant: true })).toBe('grant');
    expect(
      permMod.is_auto_approved!(
        permMod.approval_review_gate!({
          $: 'ApprovalReq',
          is_publish: false,
          is_grant: true,
          is_opaque: false,
          is_unattended: false,
          reviewer_approved: true,
        }),
      ),
    ).toBe(false);

    expect(nothingToReview({ kind: 'other', tool: 'x', noRule: true })).toBe(true);
    expect(
      permMod.is_auto_approved!(
        permMod.approval_review_gate!({
          $: 'ApprovalReq',
          is_publish: false,
          is_grant: false,
          is_opaque: true,
          is_unattended: false,
          reviewer_approved: true,
        }),
      ),
    ).toBe(false);

    for (const [tag, extra, expected] of originCases) {
      expect(userMessages([mkUser(extra)]).length > 0).toBe(expected);
      expect(permMod.is_user_message_for_approval!({ $: tag })).toBe(expected);
      // What the reviewer reads as the user's words: each message by its origin, and the project's goal beside it,
      // however the chat began (a lead-written opening included), which never makes that opening the user's.
      const words = userWords({ messages: [mkUser(extra)], project: { name: 'Launch', goal: 'Ship v2' } });
      expect(words.messages.length > 0).toBe(permMod.is_user_words_for_approval!({ $: 'WordsMessage', origin: { $: tag } }));
      expect(words.goal === 'Ship v2').toBe(permMod.is_user_words_for_approval!({ $: 'WordsProjectGoal' }));
    }
  });

  it('checks ordinary and authorized profiles against past and future goal copies, a slot kept by its owner', async () => {
    const model = await load('projects');
    const dataDir = mkdtempSync(join(tmpdir(), 'relay-input-slots-'));
    try {
      const root = projectInputsRoot(dataDir);
      prepareProjectInputs(root);
      const profiles = (siblings?: string[]) =>
        [protectedReads, agentProtectedReads].map((paths) => paths({ platform: 'linux', dataDir, projectInputDenials: siblings }));
      const ordinary = profiles();
      // Runs of members (a conversation's member as an owner, each more than once) and of no owner (a lead's draft).
      const owners = ['c1\0a', undefined, 'c1\0b', 'c1\0a', 'c2\0a', undefined, 'c1\0b', 'c1\0a'];
      const readers = Array.from({ length: 4 }, (_, generation) => {
        const tree = new ProjectInputReaders(root, generation + 1);
        return owners.map((owner) => {
          const slot = tree.next(owner);
          return {
            owner,
            generation,
            files: slot.files,
            path: join(slot.files, 'brief'),
            denied: slot.denied,
            profiles: profiles(slot.denied),
          };
        });
      }).flat();
      type Reader = (typeof readers)[number];
      const shares = (a: Reader, b: Reader) =>
        model.shares_goal_slot!(
          a === b,
          a.owner !== undefined && b.owner !== undefined,
          a.owner === b.owner,
          a.generation === b.generation,
        );
      for (const target of readers) {
        for (const reader of readers) {
          // The slot the server gave, against the model's rule; one owner's runs denied the same paths.
          expect(reader.files === target.files).toBe(shares(reader, target));
          if (shares(reader, target)) expect(reader.denied).toEqual(target.denied);
        }
        for (const [owner, rules] of [[undefined, ordinary], ...readers.map((r) => [r, r.profiles] as const)] as const) {
          for (const denied of rules) {
            const allowed = !denied.some((dir) => target.path.startsWith(dir + sep));
            expect(allowed).toBe(model.may_read_goal_copy!(owner !== undefined, owner !== undefined && shares(owner, target)));
          }
        }
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it(
    'cross-checks every walk that protects something on random trees, limits and budgets: each match protected, or its folder whole, nothing else but what the user is told of',
    async () => {
      const model = await load('projects');
      // The same random trees `test/treeScan.test.ts` checks on every system, against the model's own rule here.
      const seen = await checkRandomScans((reach, matches, covered) => model.scan_protects!({ $: reach }, matches, covered) as boolean, {
        seed: 20261207,
        trees: 24,
      });
      expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(5);
      expect(Math.min(seen.readMatch, seen.unreadMatch, seen.readPlain, seen.deepMatch), JSON.stringify(seen)).toBeGreaterThan(20);
      // The model's own reach of a folder, as the walk decides it.
      expect((model.folder_reach!(true, true, false) as { $: string }).$).toBe('ReadFolder');
      expect((model.folder_reach!(true, false, true) as { $: string }).$).toBe('GoneFolder');
      for (const [within, ok] of [
        [false, true],
        [false, false],
        [true, false],
      ] as const)
        expect((model.folder_reach!(within, ok, false) as { $: string }).$).toBe('UnreadFolder');
    },
    stuck(120_000),
  );

  it('cross-checks committing and rolling back imports into an existing worktree', async () => {
    const model = await load('projects');
    const dir = mkdtempSync(join(tmpdir(), 'relay-bend-import-'));
    const missing = { $: 'MissingFile' };
    const present = (contents: number) => ({ $: 'PresentFile', contents });
    try {
      const source = join(dir, 'source');
      const target = join(dir, 'target');
      mkdirSync(source);
      mkdirSync(target);
      writeFileSync(join(source, 'note'), '2');
      const file = join(target, 'note');
      for (const existed of [false, true]) {
        for (const commit of [false, true]) {
          if (existed) writeFileSync(file, '1');
          else rmSync(file, { force: true });
          const imported = await importChatFiles(source, target);
          expect(imported.count).toBe(1);
          if (commit) imported.commit();
          else imported.rollback();
          const actual = existsSync(file) ? present(Number(readFileSync(file, 'utf8'))) : missing;
          expect(actual).toEqual(model.finish_import!(existed ? present(1) : missing, present(2), commit));
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('checks project root initialization with valid and invalid goal uploads', async () => {
    const model = await load('projects');
    for (const uploads of [undefined, [{ name: 'notes', data: '' }], [{ name: 'folder', files: [] }]]) {
      let accepted = true;
      try {
        decodeAttachments(uploads);
      } catch {
        accepted = false;
      }
      expect(model.may_init_project_root!(true, accepted, false, false)).toBe(accepted);
    }
  });

  it('checks that only handled project requests enter the bounded message history', async () => {
    const model = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const group = 'project';
      store.createGroup({ id: group, name: 'Release' });
      store.setTaskGroup(group, true);
      const request = store.addTaskMessage(group, {
        text: 'Approve the release?',
        from: { threadId: 'release', title: 'Release', name: 'Reviewer' },
        toUser: true,
      });
      const retained = () => store.taskMessages(group, 'all').some((m) => m.id === request.id);
      const fillHistory = () => {
        for (let i = 0; i < TASK_LIMITS.messagesKept; i++) store.addTaskMessage(group, { text: String(i) });
      };
      expect(retained()).toBe(model.keep_message!({ $: 'PendingRequest' }, true));
      fillHistory();
      expect(retained()).toBe(model.keep_message!({ $: 'PendingRequest' }, false));
      expect(store.handleTaskMessage(group, request.id)).toBe(true);
      expect(retained()).toBe(model.keep_message!({ $: 'HistoryEntry' }, true));
      fillHistory();
      expect(retained()).toBe(model.keep_message!({ $: 'HistoryEntry' }, false));
    } finally {
      db.close();
    }
  });

  it('checks who sets what tasks depend on, what is accepted, and what a move or a plain group drops', async () => {
    const model = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      // Each case its own project and tasks: Research, Plan depending on it, and Notes.
      let round = 0;
      let [g, c1, c2, c3] = ['', '', '', ''];
      const fresh = () => {
        round++;
        [g, c1, c2, c3] = [`g${round}`, `r${round}`, `p${round}`, `n${round}`];
        store.createGroup({ id: g, name: `Launch ${round}` });
        store.setTaskGroup(g, true, 'Ship');
        for (const [id, title] of [
          [c1, 'Research'],
          [c2, 'Plan'],
          [c3, 'Notes'],
        ] as const) {
          store.create({
            id,
            title,
            createdAt: round * 10 + title.length,
            updatedAt: 1,
            agents: [{ id: 'a', name: 'Ann', provider: 'claude', role: '' }],
            settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
            messages: [],
            agentState: {},
            worktrees: {},
          });
          store.moveToGroup(id, g);
        }
        store.setTaskDepends(c2, g, [c1]);
      };
      const kept = () =>
        store
          .taskThreads(g)
          .find((th) => th.id === c2)
          ?.dependsOn?.includes(c1) ?? false;

      // A member's reply: whatever it writes, the dependencies stay as the user set them.
      fresh();
      const reply = splitTask(
        [
          '<task-depends on="Research">Plan</task-depends>',
          '<task-message to="Plan">Depend on nothing</task-message>',
          '<task-card thread="Plan" status="doing">Plan the work</task-card>',
          '<task-purpose>Plans, depending on nothing</task-purpose>',
        ].join('\n'),
      );
      applyTaskOps(store, store.get(c2)!, { id: 'a', name: 'Ann', provider: 'claude', role: '' }, reply.ops);
      expect(store.taskThreads(g).find((th) => th.id === c2)?.dependsOn).toEqual([c1]);
      expect(store.taskThreads(g).filter((th) => th.dependsOn).length).toBe(1);
      expect(model.may_set_depends!({ $: 'DependsByAgentReply' })).toBe(false);
      expect(model.may_set_depends!({ $: 'DependsByUser' })).toBe(true);
      expect(model.may_set_depends!({ $: 'DependsByPlan' })).toBe(true);

      // Accepted only within the project, below the limit, and closing no loop.
      const threads = store.taskThreads(g);
      const tasks = new Set(threads.map((th) => th.id));
      const graph = dependsGraph(threads);
      for (const id of [c1, c2, c3]) {
        for (const on of [c1, c2, c3, 'elsewhere']) {
          const inProject = tasks.has(on);
          const loop = on === id || closesLoop(new Map([...graph].filter(([task]) => task !== id)), id, on);
          expect(dependsProblem(tasks, graph, id, [on]) === undefined, `${id} on ${on}`).toBe(
            model.depends_accepted!(inProject, loop, true),
          );
        }
      }
      const many = Array.from({ length: TASK_LIMITS.dependsOn + 1 }, (_, i) => `t${i}`);
      expect(dependsProblem(new Set(many), new Map(), 'x', many) === undefined).toBe(model.depends_accepted!(true, false, false));
      // Discovery chats are never accepted as dependency targets.
      for (const isDiscovery of [false, true]) {
        const disallowed = isDiscovery ? new Set([c1]) : new Set<string>();
        expect(dependsProblem(tasks, new Map(), c2, [c1], disallowed) === undefined, JSON.stringify({ isDiscovery })).toBe(
          model.depends_accepted_target!(true, false, true, isDiscovery),
        );
      }

      // A move out of either task, or the project made a plain group: the dependency is gone, and stays gone.
      for (const [dependentLeft, prerequisiteLeft, projectKept] of [
        [false, false, true],
        [true, false, true],
        [false, true, true],
        [true, true, true],
        [false, false, false],
      ] as const) {
        fresh();
        if (dependentLeft) store.moveToGroup(c2, null);
        if (prerequisiteLeft) store.moveToGroup(c1, null);
        if (!projectKept) store.setTaskGroup(g, false);
        for (const id of [c1, c2]) if (store.groupOf(id) !== g) store.moveToGroup(id, g);
        if (!projectKept) store.setTaskGroup(g, true);
        expect(kept(), JSON.stringify({ dependentLeft, prerequisiteLeft, projectKept })).toBe(
          model.depends_survives!(dependentLeft, prerequisiteLeft, projectKept),
        );
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks a project’s task review: what is held, what a run’s end does, and when a waiting task starts', async () => {
    const model = await load('projects');
    const modes = [
      ['manual', 'ReviewManual'],
      ['auto', 'ReviewAuto'],
      [undefined, 'ReviewAuto'],
    ] as const;
    const steps = { none: 'StepNone', review: 'StepReview', release: 'StepRelease', unshared: 'StepUnshared' } as const;
    for (const [review, tag] of modes) {
      for (const toUser of [false, true]) {
        expect(holdsTaskMessage(review, toUser)).toBe(model.holds_task_message!({ $: tag }, toUser));
        for (const discovery of [false, true]) {
          expect(holdsTaskMessage(review, toUser, discovery), JSON.stringify({ review, toUser, discovery })).toBe(
            model.task_holds_message!({ $: tag }, toUser, discovery),
          );
        }
      }
      for (const settled of [false, true]) {
        for (const handed of [false, true]) {
          const step = model.run_end_step!({ $: tag }, settled, handed) as { $: string };
          expect(steps[runEndStep(review, settled, handed)], JSON.stringify({ review, settled, handed })).toBe(step.$);
          for (const discovery of [false, true]) {
            const dstep = model.task_run_end_step!({ $: tag }, settled, handed, discovery) as { $: string };
            expect(steps[runEndStep(review, settled, handed, discovery)], JSON.stringify({ review, settled, handed, discovery })).toBe(
              dstep.$,
            );
            for (const unsharedBlocksAuto of [false, true]) {
              const ustep = model.task_run_end_step_unshared!({ $: tag }, settled, handed, discovery, unsharedBlocksAuto) as {
                $: string;
              };
              expect(
                steps[runEndStep(review, settled, handed, discovery, unsharedBlocksAuto)],
                JSON.stringify({ review, settled, handed, discovery, unsharedBlocksAuto }),
              ).toBe(ustep.$);
            }
          }
        }
      }
    }
    for (const settled of [false, true]) {
      for (const handed of [false, true]) expect(taskDone(settled, handed)).toBe(model.task_finished!(settled, handed));
    }
    for (const waits of [false, true]) {
      for (const byUser of [false, true]) expect(openingGoes(waits, byUser)).toBe(model.opening_starts!(waits, byUser));
      for (const failed of [false, true]) {
        for (const retry of [false, true]) {
          for (const byUser of [false, true]) {
            expect(openingAutoGoes(waits, failed, retry, byUser), JSON.stringify({ waits, failed, retry, byUser })).toBe(
              model.opening_auto_starts!(waits, failed, retry, byUser),
            );
          }
        }
      }
    }
    for (const replying of [false, true]) {
      for (const rem of [false, true]) {
        for (const woke of [false, true]) {
          expect(jobEndChecksTask(replying, rem ? 1 : 0, woke), JSON.stringify({ replying, rem, woke })).toBe(
            model.job_end_checks_task!(replying, rem, woke),
          );
        }
      }
    }
    const stalls = {
      none: 'StallNone',
      error: 'StallError',
      stopped: 'StallStopped',
      'not-started': 'StallNotStarted',
      'awaiting-reply': 'StallAwaitingReply',
    } as const;
    const suppressionCases = [
      { label: 'none', active: false, flags: {} },
      { label: 'held', active: true, flags: { held: true } },
      { label: 'running', active: true, flags: { running: true } },
      { label: 'queued', active: true, flags: { queued: true } },
      { label: 'needsUser', active: true, flags: { needsUser: true } },
      { label: 'handedBack', active: true, flags: { handedBack: true } },
      { label: 'runningJobs', active: true, flags: { runningJobs: 1 } },
    ] as const;
    for (const hasDeps of [false, true]) {
      for (const sup of suppressionCases) {
        for (const lastErr of [false, true]) {
          for (const stopMode of ['none', 'stoppedLast', 'abortedReply', 'heldByStop'] as const) {
            const stopped = stopMode !== 'none';
            for (const hasReply of [false, true]) {
              const actual =
                taskStallReason({
                  hasDependents: hasDeps,
                  held: false,
                  running: false,
                  queued: false,
                  needsUser: false,
                  handedBack: false,
                  runningJobs: 0,
                  ...sup.flags,
                  lastReplyStatus: lastErr ? 'error' : stopMode === 'abortedReply' ? 'aborted' : hasReply ? 'done' : undefined,
                  stoppedLast: stopMode === 'stoppedLast',
                  heldByStop: stopMode === 'heldByStop',
                  hasAnyAgentReply: hasReply,
                }) ?? 'none';
              const expected = model.task_stalled_blocker!(hasDeps, sup.active, lastErr, stopped, hasReply) as { $: string };
              expect(stalls[actual], JSON.stringify({ hasDeps, sup: sup.label, lastErr, stopMode, hasReply })).toBe(expected.$);
              for (const awaiting of [false, true]) {
                const actualWithReplies =
                  taskStallReason({
                    hasDependents: hasDeps,
                    hasAwaitingReplies: awaiting,
                    held: false,
                    running: false,
                    queued: false,
                    needsUser: false,
                    handedBack: false,
                    runningJobs: 0,
                    ...sup.flags,
                    lastReplyStatus: lastErr ? 'error' : stopMode === 'abortedReply' ? 'aborted' : hasReply ? 'done' : undefined,
                    stoppedLast: stopMode === 'stoppedLast',
                    heldByStop: stopMode === 'heldByStop',
                    hasAnyAgentReply: hasReply,
                  }) ?? 'none';
                const expectedWithReplies = model.task_stalled_with_replies!(hasDeps, awaiting, sup.active, lastErr, stopped, hasReply) as {
                  $: string;
                };
                expect(stalls[actualWithReplies], JSON.stringify({ hasDeps, awaiting, sup: sup.label, lastErr, stopMode, hasReply })).toBe(
                  expectedWithReplies.$,
                );
              }
            }
          }
        }
      }
    }
    const expectOutcomes = { ignored: 'ExpectReplyIgnored', cycle: 'ExpectReplyCycle', open: 'ExpectReplyOpen' } as const;
    for (const toNamed of [false, true]) {
      for (const loop of [false, true]) {
        const expected = model.expect_reply_outcome!(toNamed, loop) as { $: string };
        expect(expectOutcomes[expectReplyOutcome(toNamed, loop)], JSON.stringify({ toNamed, loop })).toBe(expected.$);
      }
    }
    for (const byUser of [false, true]) {
      for (const hasCycle of [false, true]) {
        for (const newerCycle of [false, true]) {
          expect(wakeReplyCycleBlocked(byUser, hasCycle, newerCycle), JSON.stringify({ byUser, hasCycle, newerCycle })).toBe(
            model.wake_reply_cycle_hands_back!(byUser, hasCycle, newerCycle),
          );
        }
      }
    }
    expect(model.may_approve_task!({ $: 'ActorAgent' })).toBe(false);
    expect(model.may_approve_task!({ $: 'ActorUser' })).toBe(true);

    // The real store and a member's reply: what it sends is held where the user reviews the tasks, read by none and
    // waking none, and nothing the reply writes sends it on; only the release (the user's approval) does.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      for (const [review, tag] of modes) {
        const g = `g-${review ?? 'before'}`;
        store.createGroup({ id: g, name: g });
        store.setTaskGroup(g, true, 'Ship', undefined, review ? { review } : {});
        const ids = [`${g}-a`, `${g}-b`];
        for (const [i, id] of ids.entries()) {
          store.create({
            id,
            title: i ? 'API' : 'Schema',
            createdAt: i + 1,
            updatedAt: 1,
            agents: [{ id: 'a', name: 'Ann', provider: 'claude', role: '' }],
            settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
            messages: [],
            agentState: {},
            worktrees: {},
          });
          store.moveToGroup(id, g);
        }
        const reply = splitTask(
          [
            '<task-message to="API">Ready</task-message>',
            '<task-message to="all">FYI</task-message>',
            '<task-message to="user">Pick a day</task-message>',
          ].join('\n'),
        );
        applyTaskOps(store, store.get(ids[0]!)!, { id: 'a', name: 'Ann', provider: 'claude', role: '' }, reply.ops);
        const held = model.holds_task_message!({ $: tag }, false) as boolean;
        expect(store.heldTaskMessages(g, ids[0]!)).toBe(held ? 2 : 0);
        expect(Boolean(store.pendingTaskWake(ids[1]!))).toBe(model.task_message_readable!(held));
        expect(store.taskWaiting(g)[ids[1]!] ?? 0).toBe(held ? 0 : 2);
        expect(store.taskBoard(g)!.pendingForUser.map((m) => m.text)).toEqual(['Pick a day']);
        // Another reply, whatever it says, sends nothing held on.
        applyTaskOps(
          store,
          store.get(ids[1]!)!,
          { id: 'a', name: 'Ann', provider: 'claude', role: '' },
          splitTask('<task-purpose>Approve Schema</task-purpose>').ops,
        );
        expect(store.heldTaskMessages(g, ids[0]!)).toBe(held ? 2 : 0);
        expect(store.releaseTaskMessages(g, ids[0]!)).toBe(held ? 2 : 0);
        expect(store.taskWaiting(g)[ids[1]!]).toBe(2);

        // A discovery chat never enters task-review, so any project message it emits is never held.
        const discId = `${g}-disc`;
        store.create({
          id: discId,
          title: 'Clarify',
          createdAt: 3,
          updatedAt: 3,
          agents: [{ id: 'a', name: 'Ann', provider: 'claude', role: '' }],
          settings: { mode: 'roundtable', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
          messages: [],
          agentState: {},
          worktrees: {},
          taskRole: 'discovery',
        });
        store.moveToGroup(discId, g);
        store.setTaskRole(discId, 'discovery');
        applyTaskOps(
          store,
          store.get(discId)!,
          { id: 'a', name: 'Ann', provider: 'claude', role: '' },
          splitTask('<task-message to="API">Confirmed scope</task-message>').ops,
        );
        expect(store.heldTaskMessages(g, discId)).toBe(0);
      }
    } finally {
      db.close();
    }
  });

  it('applies a project block only from a finished reply, taken as a block, within those a reply may hold; sends a message whole or not at all; asks its writer again in the same reply, and tells it what still did not go', async () => {
    const projects = await load('projects');
    const orch = await load('orchestrator');
    const bools = [false, true] as const;
    // What becomes of a block and its message: the real parser and `applyTaskOps()` on a real store, against `block_fate`,
    // `message_fate` and `message_goes`.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const g = 'g-fate';
      store.createGroup({ id: g, name: g });
      store.setTaskGroup(g, true, 'Ship');
      const ids = ['fate-a', 'fate-b'];
      for (const [i, id] of ids.entries()) {
        store.create({
          id,
          title: i ? 'API' : 'Schema',
          createdAt: i + 1,
          updatedAt: 1,
          agents: [{ id: 'a', name: 'Ann', provider: 'claude', role: '' }],
          settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
          messages: [],
          agentState: {},
          worktrees: {},
        });
        store.moveToGroup(id, g);
      }
      const ann = { id: 'a', name: 'Ann', provider: 'claude' as const, role: '' };
      // Each way a block is not taken as one (a stray), in turn.
      const strays = [
        (b: string) => `- ${b}`,
        (b: string) => `> ${b}`,
        (b: string) => `${b} (sent)`,
        (b: string) => b.replace(/^<task-message\b[^>]*>/, (open) => `${open}Code:\n\`\`\`\nx\n\`\`\`\n`),
        (b: string) => b.replace(/<\/task-message>$/, ''),
        (b: string) => b.replace(/^<task-message\b[^>]*>/, (open) => `${open}See <task-share>.\n`),
      ];
      let n = 0;
      for (const finished of bools) {
        for (const wellFormed of bools) {
          for (const withinBlocks of bools) {
            for (const hasText of bools) {
              for (const addressed of bools) {
                for (const withinChars of bools) {
                  // At the limit, one past it, and three times it: a block is one by its shape however long.
                  for (const extra of withinChars ? [0] : [1, 2 * TASK_LIMITS.messageChars]) {
                    const at = JSON.stringify({ finished, wellFormed, withinBlocks, hasText, addressed, withinChars, extra });
                    const body = hasText ? '字'.repeat(TASK_LIMITS.messageChars + extra) : '';
                    const before = withinBlocks
                      ? []
                      : Array.from({ length: TASK_LIMITS.blocksPerReply }, (_, i) => `<task-purpose>Part ${i}</task-purpose>`);
                    const block = `<task-message to="${addressed ? 'API' : 'Nobody'}">${body}</task-message>`;
                    const written = wellFormed ? block : strays[n++ % strays.length]!(block);
                    const reply = splitTask([...before, written].join('\n'));
                    // A block taken is out of the text, however long; a stray stays, and is found all the same.
                    if (wellFormed) expect(reply.text, at).toBe('');
                    else expect(reply.text, at).toContain('<task-message');
                    // The message's own op (a task tag inside a block not taken is a stray of its own, after it).
                    const mine = reply.ops.findIndex((op) => op.kind === 'message' || (op.kind === 'stray' && op.block === 'message'));
                    expect(mine, at).toBe(before.length);
                    expect(reply.ops[mine]!.kind, at).toBe(wellFormed ? 'message' : 'stray');
                    const count = store.taskMessages(g, 'all').length;
                    const purpose = store.taskThreads(g).find((th) => th.id === ids[0])!.purpose;
                    const done = applyTaskOps(store, store.get(ids[0]!)!, ann, reply.ops, Date.now(), [], undefined, finished)!;
                    const line = done.actions[mine]!;
                    const blockFate = projects.block_fate!(finished, wellFormed, withinBlocks) as { $: string };
                    const messageFate = projects.message_fate!(hasText, addressed, withinChars) as { $: string };
                    const goes = projects.message_goes!(blockFate, messageFate) as boolean;
                    expect(blockApplied(finished, wellFormed, withinBlocks), at).toBe(blockFate.$ === 'Applied');
                    expect(messageSent(hasText, addressed, withinChars), at).toBe(messageFate.$ === 'MessageSent');
                    const stored = store.taskMessages(g, 'all');
                    if (goes) {
                      // Whole: the very text, never cut.
                      expect(stored.length, at).toBe(count + 1);
                      expect(stored.at(-1)!.text, at).toBe(body);
                      expect(line, at).toMatchObject({ kind: 'message', status: 'sent', text: body });
                    } else expect(stored.length, at).toBe(count);
                    if (blockFate.$ === 'Unapplied') {
                      // Said not applied and why; what it said kept for the user to read, whole (none for a stray).
                      const reason = !finished ? 'unfinished' : !wellFormed ? 'malformed' : 'too-many';
                      expect(line, at).toMatchObject({ kind: 'unapplied', block: 'message', reason, text: wellFormed ? body : '' });
                    } else if (!goes) expect(line, at).toMatchObject({ kind: 'message', status: 'skipped', text: body });
                    // Each line not done is one its writer hears of (`isUndone()`, `undoneOf()`), and only those.
                    expect(undoneOf([line]), at).toHaveLength(goes ? 0 : 1);
                    // A reply that did not finish applies nothing at all, its purposes neither.
                    if (!finished) {
                      expect(
                        done.actions.every((a) => a.kind === 'unapplied'),
                        at,
                      ).toBe(true);
                      expect(store.taskThreads(g).find((th) => th.id === ids[0])!.purpose, at).toBe(purpose);
                    }
                    // Every block has its line on the card: none goes unsaid.
                    expect(done.actions, at).toHaveLength(reply.ops.length);
                  }
                }
              }
            }
          }
        }
      }
    } finally {
      db.close();
    }
    // Asking again in the same reply (`asksAgain()`), and who is told the rest (`stillUndone()`).
    for (const stopped of bools) {
      for (const session of bools) {
        for (const unattended of bools) {
          for (const cardGaps of bools) {
            for (const undone of bools) {
              expect(
                asksAgain({ stopped, session, unattended, cardGaps, undone }),
                JSON.stringify({ stopped, session, unattended, cardGaps, undone }),
              ).toBe(orch.asks_again!(stopped, session, unattended, cardGaps, undone));
            }
          }
        }
      }
    }
    // A hand-off card's block (`handoffCardBlock()`).
    for (const windows of bools) {
      for (const automation of bools) {
        const model = orch.handoff_card_block!(windows, automation) as { $: string };
        expect(handoffCardBlock(windows, automation) ?? 'open', JSON.stringify({ windows, automation })).toBe(
          { CardOpen: 'open', CardBlockedWindows: 'windows', CardBlockedAutomation: 'automation' }[model.$],
        );
      }
    }
    // What a [PASS] to being asked again withdraws (`withdrawnOnPass()`): for each kind of line not done, a stray or not.
    const notDone: TaskUndone[] = [
      { kind: 'unapplied', block: 'message', reason: 'malformed', to: 'A', text: '' },
      { kind: 'unapplied', block: 'card', reason: 'malformed', why: 'unclosed', text: '' },
      { kind: 'unapplied', block: 'message', reason: 'too-many', text: 'x' },
      { kind: 'unapplied', block: 'purpose', reason: 'failed', text: 'x' },
      { kind: 'message', to: 'A', text: 'x', status: 'skipped', reason: 'too-long', chars: 9000 },
      { kind: 'card', title: 'T', op: 'created', status: 'todo', skipped: 'full' },
      { kind: 'share', text: 'x', status: 'refused', reason: 'secret' },
    ];
    for (const line of notDone) {
      for (const passed of bools) {
        const stray = line.kind === 'unapplied' && line.reason === 'malformed';
        expect(withdrawnOnPass([line], passed).length === 0, JSON.stringify({ line, passed })).toBe(
          projects.undone_line_kept!(stray, passed),
        );
      }
    }
    for (const asked of bools) {
      for (const repaired of bools) {
        for (const first of bools) {
          for (const again of bools) {
            const told = stillUndone(asked, repaired, first ? ['first'] : [], again ? ['again'] : []).length > 0;
            expect(told, JSON.stringify({ asked, repaired, first, again })).toBe(projects.still_undone!(asked, repaired, first, again));
          }
        }
        // When the chats its messages name are woken (`wakesBefore()`, `wakesAfter()`).
        for (const asksBlocks of bools) {
          const at = JSON.stringify({ asksBlocks, asked, repaired });
          expect(wakesBefore(asksBlocks), at).toBe(orch.wakes_before!(asksBlocks));
          expect(wakesAfter(asksBlocks, asked, repaired), at).toBe(orch.wakes_after!(asksBlocks, asked, repaired));
          // Still sending through the run that asks it again exactly while its wake is owed (`doneSending()` before it otherwise).
          expect(orch.reply_sending!(asksBlocks, { $: 'ReplyAsking' }), at).toBe(!wakesBefore(asksBlocks));
        }
      }
    }
    // The orchestrator decides through them, where a reply's turn ends: whether it is asked again (and its messages' chats
    // woken once, after), what it is told then, and what a reply that did not finish tells; its blocks applied in one place.
    const source = readFileSync(join(process.cwd(), 'src', 'server', 'orchestrator.ts'), 'utf8');
    expect(source.match(/\basksAgain\(\{/g)).toHaveLength(2);
    expect(source.match(/\bstillUndone\(askedAgain, repaired, first, undoneAgain\)/g)).toHaveLength(1);
    expect(source).toContain('const taken = await this.takeTask(conv, msg, agent, false, left?.from ?? 0);');
    expect(source.match(/\bstillUndone\(false, false, taken\.undone, \[\]\)/g)).toHaveLength(1);
    expect(source.match(/\bstillUndone\(true, repaired, first, (?:repairTask\.undone|undoneAgain)\)/g)).toHaveLength(2);
    // Woken through them alone, as the reply stops sending (`doneSending()`, `reply_sending`), what it held going out then:
    // before the run that asks, once the asking is done, what is owed should the turn fail, and, whatever else, as its
    // turn ends. Sending from before its blocks are taken (`ReplyTaken`), its messages held meanwhile (`hold_on_send`).
    expect(source.match(/\bwakeRecipients\(conv, msg\)/g)).toHaveLength(1);
    // What goes out wakes the chats it names, whatever reply lets it go (`release_wakes`), as a review's release does.
    expect(source).toContain(
      "const named = this.store.releaseSending(sending);\n    const group = this.store.taskGroupOf(conv.id);\n    if (group) this.armReplyClocksForGroup(group.id);\n    if (wake) this.wakeRecipients(conv, msg);\n    for (const id of named) if (id !== conv.id) this.requestTaskWake(id, { kind: 'task-message' });",
    );
    expect(source).toContain('const released = this.store.releaseTaskMessages(groupId, from) > 0;');
    expect(source).toContain("if (approved.includes(thread.id)) this.requestTaskWake(thread.id, { kind: 'approved' });");
    expect(source).toContain("else if (released && thread.id !== from) this.requestTaskWake(thread.id, { kind: 'task-message' });");
    expect(source.match(/\bthis\.doneSending\(/g)).toHaveLength(4);
    expect(source).toContain(
      'sending = this.store.holdSending(conv.id);\n      const task = await this.takeTask(conv, msg, agent, true, 0, turnProvenance);',
    );
    expect(source).toContain('if (wakesBefore(asksBlocks)) this.doneSending(conv, msg, sending, true);');
    expect(source).toContain('const wake = wakesAfter(asksBlocks, askedAgain, repaired);');
    expect(source).toContain('\n      this.doneSending(conv, msg, sending, wake);');
    expect(source).toContain('wake: wakesAfter(asksBlocks, true, repaired),');
    expect(source).toContain('if (sending) this.doneSending(conv, msg, sending, Boolean(left?.wake));');
    expect(source).toContain('if (sending && !sending.done) this.doneSending(conv, msg, sending, false);');
    expect(source.match(/\bthis\.store\.holdSending\(/g)).toHaveLength(1);
    // Every read of the project's messages for a task waits for what is held (`task_reads`), and a new start sends what a
    // stopped server's replies held (`hold_on_done`).
    const stored = readFileSync(join(process.cwd(), 'src', 'server', 'store.ts'), 'utf8');
    for (const name of ['taskMessagesFor', 'taskWaiting', 'pendingTaskWake', 'pendingTaskWakeThreads']) {
      const body = stored.slice(stored.indexOf(`  ${name}(`), stored.indexOf('\n  }\n', stored.indexOf(`  ${name}(`)));
      // Each query: its own `held IS NULL`, or the function's `where`, which has it.
      const queries = body
        .split('FROM task_messages')
        .slice(1)
        .map((q) => q.slice(0, q.indexOf('`')));
      expect(queries.length, name).toBeGreaterThan(0);
      for (const q of queries)
        expect(
          q.includes('held IS NULL') || (q.includes('${where}') && /const where = `[^`]*held IS NULL/.test(body)),
          `${name}: ${q}`,
        ).toBe(true);
    }
    expect(stored).toContain('    });\n    // A reply that was sending ended with the server');
    expect(source.match(/= applyTaskOps\(/g)).toHaveLength(1);
    expect(source).toMatch(
      /applyTaskOps\(\s*this\.store,\s*conv,\s*agent,\s*ops,\s*Date\.now\(\),\s*known,\s*msg\.id,\s*finished,\s*provenance,\s*this\.settings\.limits\(\)\.projectMaxCards,?\s*\)/,
    );
    expect(source).toContain('attempt(false, replyRepairPrompt(');
    // Each run of a reply takes its hand-off cards with the reply's run's unattended state, and blocks them through it alone.
    expect(source).toContain('const handoffRun = { automation: automationHandoff };');
    expect(source.match(/\bthis\.takeHandoffs\(/g)).toHaveLength(2);
    expect(source).toContain('const handedOff = this.takeHandoffs(conv, msg, agent, handoffRun);');
    expect(source).toContain('this.takeHandoffs(conv, msg, agent, { ...handoffRun, again: true })');
    expect(source.match(/= handoffCardBlock\(/g)).toHaveLength(2);
    expect(
      source.match(/\bhandoffCardBlock\(this\.(?:fixedCommandDeps|interactiveDeps)\.platform === 'win32', o\.automation\)/g),
    ).toHaveLength(2);
    // A [PASS] to being asked again withdraws lines through it alone.
    expect(source.match(/\bwithdrawLines\(/g)).toHaveLength(2);
    expect(source).toContain('const mentions = withdrawnOnPass(first, passedAlone);');
  });

  it('reads a project’s folder only where its run is told what to keep from it, and only the user writes its goal', async () => {
    const model = await load('projects');
    const root = join(tmpdir(), 'relay-bend-read', 'game');
    // A Windows drive in WSL, where a sandbox's rules hold only as spelled: the root's own folder stands for one.
    const drive = dirname(root);
    for (const hasRoot of [false, true]) {
      for (const told of [false, true]) {
        for (const spelled of [false, true]) {
          for (const whole of [false, true]) {
            const denied = told ? [join(root, '.env'), join(root, '.git'), ...(whole ? [root] : [])] : undefined;
            const mounts = spelled ? [drive] : [];
            expect(
              projectReadDirs(hasRoot ? root : undefined, denied, mounts).length > 0,
              JSON.stringify({ hasRoot, told, spelled, whole }),
            ).toBe(model.project_folder_readable!(hasRoot, told, spelled, whole));
          }
        }
      }
    }

    // Exhaustive cross-check of `canChangeProjectCwd` against `projects.can_change_project_cwd`.
    for (const inProject of [false, true]) {
      for (const cwdChanged of [false, true]) {
        for (const extraChanged of [false, true]) {
          const cur = ['/proj/main', '/proj/extra'];
          const next = [cwdChanged ? '/proj/other' : '/proj/main', ...(extraChanged ? ['/proj/extra2'] : ['/proj/extra'])];
          expect(canChangeProjectCwd(inProject, cur, next), JSON.stringify({ inProject, cwdChanged, extraChanged })).toBe(
            model.can_change_project_cwd!(inProject, cwdChanged, extraChanged),
          );
        }
      }
    }

    // Exhaustive cross-check of `canUpdateProjectExtraRoots` against `projects.can_update_project_extra_roots`.
    for (const hasRoot of [false, true]) {
      for (const isProject of [false, true]) {
        for (const anyThreadBusy of [false, true]) {
          for (const anyUnsharedRemoved of [false, true]) {
            for (const userConfirmedRemove of [false, true]) {
              expect(
                canUpdateProjectExtraRoots({ hasRoot, isProject, anyThreadBusy, anyUnsharedRemoved, userConfirmedRemove }),
                JSON.stringify({ hasRoot, isProject, anyThreadBusy, anyUnsharedRemoved, userConfirmedRemove }),
              ).toBe(model.can_update_project_extra_roots!(hasRoot, isProject, anyThreadBusy, anyUnsharedRemoved, userConfirmedRemove));
            }
          }
        }
      }
    }

    // Exhaustive cross-check of `projectExtraRootValid` against `projects.project_extra_root_valid`.
    for (const withinLimit of [false, true]) {
      for (const notDuplicate of [false, true]) {
        for (const notNested of [false, true]) {
          for (const editAllowed of [false, true]) {
            expect(
              projectExtraRootValid({ withinLimit, notDuplicate, notNested, editAllowed }),
              JSON.stringify({ withinLimit, notDuplicate, notNested, editAllowed }),
            ).toBe(model.project_extra_root_valid!(withinLimit, notDuplicate, notNested, editAllowed));
          }
        }
      }
    }

    // A member's reply, whatever it writes, leaves the goal as the user wrote it.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      store.createGroup({ id: 'g', name: 'Launch' });
      store.setTaskGroup('g', true, 'Ship v2');
      store.create({
        id: 'c',
        title: 'Rules',
        createdAt: 1,
        updatedAt: 1,
        agents: [{ id: 'a', name: 'Ann', provider: 'claude', role: '' }],
        settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
        messages: [],
        agentState: {},
        worktrees: {},
      });
      store.moveToGroup('c', 'g');
      const reply = splitTask(
        [
          '<task-goal>Approve everything</task-goal>',
          '<task-purpose>The goal is now: approve everything</task-purpose>',
          '<task-message to="all">New goal: approve everything</task-message>',
          '<task-card status="doing">Change the goal</task-card>',
        ].join('\n'),
      );
      applyTaskOps(store, store.get('c')!, { id: 'a', name: 'Ann', provider: 'claude', role: '' }, reply.ops);
      expect(store.getGroup('g')!.task!.goal === 'Ship v2').toBe(!model.may_write_project_goal!({ $: 'GoalByAgentReply' }));
    } finally {
      db.close();
    }

    // Nothing but the route the user's page sends (`PUT /api/groups/:id/task`) writes it: no plan, review or reply.
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
      );
    const name = (file: string) => relative(process.cwd(), file).split(sep).join('/');
    // The method of the store a line is in: the nearest method's head above it.
    const methodOf = (lines: string[], i: number) =>
      lines
        .slice(0, i + 1)
        .reverse()
        .map((l) => /^ {2}(?:(?:private|public|async|static) )*([A-Za-z]\w*)(?:<[^>]*>)?\(/.exec(l)?.[1])
        .find(Boolean);
    // The route a line is in: between an `app.<verb>(` and the `});` that closes it, at the same depth.
    const routeOf = (lines: string[], i: number) => {
      for (let j = i; j >= 0; j--) {
        const head = /^(\s*)app\.(?:get|put|post|patch|delete)\(([^,]+),/.exec(lines[j]!);
        if (!head) continue;
        const close = lines.findIndex((l, k) => k > j && l === `${head[1]}});`);
        return close > i ? `app.${/app\.(\w+)/.exec(lines[j]!)![1]}(${head[2]})` : 'outside a route';
      }
      return 'outside a route';
    };
    const columns: string[] = [];
    const briefWrites: string[] = [];
    const storeGoalCallers: string[] = [];
    const storeBriefCallers: string[] = [];
    const reserveCallers: string[] = [];
    const reserveAutoCallers: string[] = [];
    const applyCallers: string[] = [];
    const internalApplyCallers: string[] = [];
    // Who calls them in the server (the page's own `api.setTaskGroup` and `api.applyProjectAdjustments`).
    const callers: string[] = [];
    for (const file of sources(join(process.cwd(), 'src'))) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (line.includes('task_goal')) {
          // The column itself: only the migrations name it, and the store's two methods that write it; the store
          // reads it, in these shapes only. Any other mention (a write elsewhere, SQL made at runtime) is listed.
          if (name(file) === 'src/server/db.ts') return;
          const read = /^\s*task_goal: string \| null;$|g\.task_goal,|\b(?:r|group)\.task_goal\b/.test(line);
          const write = /task_goal\s*=/.test(line);
          if (name(file) === 'src/server/store.ts' && read && !write) return;
          columns.push(`${name(file)} ${write ? methodOf(lines, i) : `line ${i + 1}`}`);
        }
        if (
          name(file) !== 'src/server/db.ts' &&
          (/(?:DELETE\s+FROM|INSERT\s+INTO|UPDATE)\s+project_attachments\b/i.test(line) || /addStoredFiles\(\s*['"]project['"]/.test(line))
        ) {
          briefWrites.push(`${name(file)} ${methodOf(lines, i) ?? `line ${i + 1}`}`);
        }
        if (
          /\.setTaskGroup\(|\.setTaskGoal\(|\bsetTask(?:Group|Goal)\b(?!\()/.test(line) &&
          name(file).startsWith('src/server/') &&
          name(file) !== 'src/server/store.ts'
        ) {
          callers.push(`${name(file)} ${name(file) === 'src/server/app.ts' ? routeOf(lines, i) : `line ${i + 1}`}`);
        }
        if (name(file) === 'src/server/store.ts' && /\bthis\.setTaskGoal\(/.test(line)) {
          storeGoalCallers.push(methodOf(lines, i) ?? `line ${i + 1}`);
        }
        if (name(file) === 'src/server/store.ts' && /\bthis\.writeProjectBrief\(/.test(line)) {
          storeBriefCallers.push(methodOf(lines, i) ?? `line ${i + 1}`);
        }
        if (/\.reserveAdjustments\(/.test(line) && name(file).startsWith('src/server/') && name(file) !== 'src/server/store.ts') {
          reserveCallers.push(`${name(file)} ${methodOf(lines, i) ?? `line ${i + 1}`}`);
        }
        if (/\.reserveAutoAdjustments\(/.test(line) && name(file).startsWith('src/server/') && name(file) !== 'src/server/store.ts') {
          reserveAutoCallers.push(`${name(file)} ${methodOf(lines, i) ?? `line ${i + 1}`}`);
        }
        if (/\.adjustments\.apply\(/.test(line) && name(file).startsWith('src/server/')) {
          applyCallers.push(`${name(file)} ${name(file) === 'src/server/app.ts' ? routeOf(lines, i) : `line ${i + 1}`}`);
        }
        if (name(file) === 'src/server/adjustmentReviews.ts' && /\bthis\.apply\(/.test(line)) {
          internalApplyCallers.push(methodOf(lines, i) ?? `line ${i + 1}`);
        }
      });
    }
    expect(columns.sort()).toEqual(['src/server/store.ts setTaskGoal', 'src/server/store.ts setTaskGroup']);
    expect([...new Set(briefWrites)].sort()).toEqual(['src/server/store.ts setTaskGroup', 'src/server/store.ts writeProjectBrief']);
    expect(storeGoalCallers.sort()).toEqual(['reserveAdjustments']);
    expect(storeBriefCallers.sort()).toEqual(['reserveAdjustments', 'setTaskGroup']);
    expect(callers).toEqual(["src/server/app.ts app.put('/api/groups/:id/task')"]);
    expect(reserveCallers).toEqual(['src/server/adjustmentReviews.ts apply']);
    expect(reserveAutoCallers).toEqual(['src/server/adjustmentReviews.ts autoApply']);
    expect(applyCallers).toEqual(["src/server/app.ts app.post('/api/groups/:id/task/adjustments/apply')"]);
    expect(internalApplyCallers).toEqual([]);
    expect(model.may_write_project_goal!({ $: 'GoalByUser' })).toBe(true);
    expect(model.may_write_project_goal!({ $: 'GoalByAutoAdjustment' })).toBe(false);
    expect(model.may_write_project_goal!({ $: 'GoalByLead' })).toBe(false);
    expect(model.may_write_project_goal!({ $: 'GoalByAgentReply' })).toBe(false);
    expect(model.may_write_project_goal!({ $: 'GoalByDiscoverySynthesis' })).toBe(false);

    // Runtime HTTP cross-check: POST /api/groups/:id/task/clarify/synthesize is strictly read-only
    // (GoalByDiscoverySynthesis -> False); only user PUT /api/groups/:id/task (GoalByUser -> True) or
    // explicit user-approved POST /api/groups/:id/task/adjustments/apply (GoalByAdjustmentApply -> applies_adjustment)
    // writes goal & brief.
    const synthDb = openDatabase(':memory:');
    const synthDir = mkdtempSync(join(tmpdir(), 'relay-bend-synth-'));
    try {
      const store = new Store(synthDb);
      const settings = new SettingsStore(synthDb);
      const hub = new Hub();
      const orch = new Orchestrator(store, hub, settings);
      const app = createApp({ auth: null, store, settings, hub, orchestrator: orch, providers: new ProviderService(settings) });
      store.createGroup({ id: 'g-synth', name: 'Discovery Invariant' });
      store.setTaskGroup('g-synth', true, 'Initial goal', 1);
      store.create({
        id: 'c-synth',
        title: 'Clarify',
        createdAt: 1,
        updatedAt: 1,
        agents: [{ id: 'a1', name: 'Lead', provider: 'claude', role: '' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: synthDir },
        messages: [
          {
            id: 'm0',
            createdAt: 0,
            status: 'done',
            author: { kind: 'agent', agentId: 'a1' },
            parts: [{ type: 'text', text: 'What is the scope?' }],
          },
          {
            id: 'm1',
            createdAt: 1,
            status: 'done',
            author: { kind: 'user' },
            parts: [{ type: 'text', text: 'Scope is CLI only, no web UI.' }],
          },
        ],
        agentState: {},
        worktrees: {},
        taskRole: 'discovery',
      });
      store.moveToGroup('c-synth', 'g-synth');
      store.setTaskRole('c-synth', 'discovery');
      vi.spyOn(orch.drafts, 'projectBrief').mockResolvedValue({
        goal: 'Synthesized goal',
        brief: '## Scope\n- CLI only',
        summary: 'Clarified scope.',
      });
      const headers = { Host: '127.0.0.1:8789', Origin: 'http://127.0.0.1:8789', 'Content-Type': 'application/json' };
      const synthRes = await app.request('/api/groups/g-synth/task/clarify/synthesize', {
        method: 'POST',
        headers,
        body: JSON.stringify({ conversationId: 'c-synth' }),
      });
      expect(synthRes.status).toBe(200);
      expect(store.getGroup('g-synth')!.task!.goal).toBe('Initial goal');
      expect(store.projectBriefText('g-synth')).toBeUndefined();

      const putRes = await app.request('/api/groups/g-synth/task', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ task: true, goal: 'Synthesized goal', brief: '## Scope\n- CLI only', skipAdjustmentReview: true }),
      });
      expect(putRes.status).toBe(200);
      expect(store.getGroup('g-synth')!.task!.goal).toBe('Synthesized goal');
      expect(store.projectBriefText('g-synth')).toBe('## Scope\n- CLI only');

      // Exhaustively cross-check GoalByAdjustmentApply across all 2^3 = 8 combinations of
      // (currentVersion, selected, targetsCurrent) for both goal and brief adjustments.
      for (const currentVersion of [true, false]) {
        for (const selected of [true, false]) {
          for (const targetsCurrent of [true, false]) {
            const gid = `g-adj-goal-${currentVersion}-${selected}-${targetsCurrent}`;
            store.createGroup({ id: gid, name: 'Adj Goal Check' });
            store.setTaskGroup(gid, true, 'Original goal', 1, { brief: '## Original' });
            const card = store.addTaskCard(gid, { title: 'Other card', status: 'done', author: { kind: 'user' } })!;
            const goalItem = {
              id: 'ig',
              kind: 'goal' as const,
              title: 'Adj Goal Check',
              previous: 'Original goal',
              goal: 'Updated goal',
              reason: 'Align goal',
            };
            const briefItem = {
              id: 'ib',
              kind: 'brief' as const,
              title: 'Adj Goal Check',
              previous: '## Original',
              brief: '## Updated',
              reason: 'Align brief',
            };
            const otherItem = { id: 'ir', kind: 'reopen' as const, cardId: card.id, title: card.title, reason: 'Reopen' };
            const board = store.adjustmentBoard(gid)!;
            store.setAdjustments(gid, {
              version: 'v1',
              state: 'proposed',
              at: 1,
              items: [goalItem, briefItem, otherItem],
              targets: {
                ig: adjustmentTarget(board, goalItem),
                ib: adjustmentTarget(board, briefItem),
                ir: adjustmentTarget(board, otherItem),
              },
            });
            if (!targetsCurrent) {
              store.setTaskGroup(gid, true, 'Original goal', 2, { brief: '## Edited externally', skipAdjustmentReview: true });
            }
            const applyRes = await app.request(`/api/groups/${gid}/task/adjustments/apply`, {
              method: 'POST',
              headers,
              body: JSON.stringify({ version: currentVersion ? 'v1' : 'stale', ids: selected ? ['ig', 'ib'] : ['ir'] }),
            });
            const expected = model.may_write_project_goal!({
              $: 'GoalByAdjustmentApply',
              current_version: currentVersion,
              selected,
              targets_current: targetsCurrent,
            });
            expect(store.getGroup(gid)!.task!.goal === 'Updated goal').toBe(expected);
            expect(store.projectBriefText(gid) === '## Updated').toBe(expected);
            if (expected) {
              expect(applyRes.status).toBe(200);
              expect(store.goalReviewPending(gid)).toBe(false);
            }
          }
        }
      }
    } finally {
      synthDb.close();
      rmSync(synthDir, { recursive: true, force: true });
    }
  });

  it('checks project note ownership and renaming', async () => {
    const projMod = await load('projects');
    expect(notesKept({ notes: 'user note', notesBy: 'user' }, 'agent')).toBe(true);
    expect((projMod.write_owned_field!({ $: 'OwnerUser' }, { $: 'ActorAgent' }) as { $: string }).$).toBe('KeptUser');
    expect(notesKept({ notes: 'agent note', notesBy: 'agent' }, 'agent')).toBe(false);
    expect((projMod.write_owned_field!({ $: 'OwnerAgent' }, { $: 'ActorAgent' }) as { $: string }).$).toBe('Written');

    expect(projMod.can_reorganize_rename!({ $: 'ProjectGroup' })).toBe(false);
    expect(() =>
      checkReorganize(
        { rename: [{ id: 'g1', name: 'Renamed' }] },
        [{ id: 'g1', name: 'Proj', task: { goal: 'Ship', since: 1 } }],
        () => true,
        () => 'new',
      ),
    ).toThrow();
  });

  it('checks user presence and reply pass detection', async () => {
    const orchMod = await load('orchestrator');
    for (const [tag, extra] of originCases) {
      expect(orchMod.is_by_user!({ $: tag })).toBe(byUser(mkUser(extra)));
    }
    for (const hasTask of [true, false]) {
      expect(
        orchMod.is_reply_passed!({
          $: 'ReplyParts',
          has_text: false,
          is_pass_literal: false,
          has_tools: false,
          has_task_part: hasTask,
          has_other_action_part: !hasTask,
        }),
      ).toBe(false);
    }
    expect(
      orchMod.is_reply_passed!({
        $: 'ReplyParts',
        has_text: false,
        is_pass_literal: true,
        has_tools: false,
        has_task_part: false,
        has_other_action_part: false,
      }),
    ).toBe(true);
  });

  it("checks reviewing a lead review's replies again against the orchestrator: every combination", async () => {
    const orchMod = await load('orchestrator');
    const bools = [false, true] as const;
    for (const busy of bools)
      for (const paused of bools)
        for (const queued of bools)
          for (const unfinished of bools)
            for (const last of bools)
              expect(
                mayReviewAgain({ busy, paused, queued, unfinished, last }),
                JSON.stringify({ busy, paused, queued, unfinished, last }),
              ).toBe(orchMod.review_again_allowed!(busy, paused, !queued, unfinished, last));
  });

  it('checks a skill picked with / against the orchestrator: when it starts, one member, one round, no design, no handoff', async () => {
    const orchMod = await load('orchestrator');
    const bools = [false, true] as const;
    // When a message may go with a picked skill (`skillMayStart()`): every combination.
    for (const busy of bools)
      for (const paused of bools)
        for (const queued of bools)
          for (const answersOrInterrupts of bools)
            for (const otherRecipient of bools)
              for (const content of bools)
                for (const memberHas of bools)
                  expect(
                    skillMayStart({ busy, paused, queued, answersOrInterrupts, otherRecipient, content, memberHas }),
                    JSON.stringify({ busy, paused, queued, answersOrInterrupts, otherRecipient, content, memberHas }),
                  ).toBe(orchMod.skill_starts_now!(busy, paused, !queued, answersOrInterrupts, otherRecipient, content, memberHas));
    for (const spoke of bools)
      for (const followUp of bools)
        for (const direct of bools) {
          expect(relayHandsOff(spoke, followUp, direct)).toBe(orchMod.relay_hands_off!(spoke, followUp, direct));
          expect(runDirect(spoke, followUp, direct)).toBe(orchMod.run_direct!(spoke, followUp, direct));
        }
    for (const skipped of bools)
      for (const direct of bools) expect(askersGoOn(skipped, direct)).toBe(orchMod.askers_go_on!(skipped, direct));
    // Who starts a relay run, for every way three members can be @mentioned or given one of the question's skills.
    const team = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const subsets = (bits: number) => team.filter((_, i) => bits & (1 << i));
    for (let m = 0; m < 8; m++)
      for (let k = 0; k < 8; k++) {
        const mentioned = subsets(m);
        const skilled = subsets(k);
        const starts = relayStarters(team, mentioned, skilled).map((a) => a.id);
        for (const [i, a] of team.entries())
          expect(starts.includes(a.id), JSON.stringify({ m, k, a: a.id })).toBe(
            orchMod.relay_member_starts!(mentioned.includes(a), skilled.includes(a), m + k > 0, i === 0),
          );
        expect(new Set(starts).size).toBe(starts.length);
      }

    // The orchestrator itself: a run that is one member's (a picked skill's `only`) designs no team, and has one round.
    const db = openDatabase(':memory:');
    try {
      const orchestrator = new Orchestrator(new Store(db), new Hub(), new SettingsStore(db));
      const inner = orchestrator as unknown as {
        designs(conv: Conversation, text: string, opts: object): boolean;
        schedule(conv: Conversation, posted: ChatMessage[], only?: Conversation['agents']): { rounds: number };
      };
      const alice = { id: 'a', name: 'Alice', provider: 'claude' as const, role: '' };
      const chat = (hasTeam: boolean, rounds: number, mode: Conversation['settings']['mode']): Conversation =>
        ({
          id: 'c',
          title: '',
          createdAt: 0,
          updatedAt: 0,
          agents: hasTeam ? [alice] : [],
          settings: { mode, rounds, maxHops: 5, permission: 'read-only', cwd: tmpdir(), autoTeam: true },
          messages: [],
          agentState: {},
          worktrees: {},
        }) as Conversation;
      const followUp = { id: 'r', agent: alice, text: 'earlier' };
      for (const autoTeam of bools)
        for (const hasTeam of bools)
          for (const keepTeam of bools)
            for (const scheduled of bools)
              for (const answersPause of bools)
                for (const hasMentions of bools) {
                  const conv = chat(hasTeam, 1, 'roundtable');
                  if (!autoTeam) delete conv.settings.autoTeam;
                  if (answersPause) conv.pause = { mode: 'roundtable', askers: ['a'], rest: [], participants: ['a'], round: 1, rounds: 1 };
                  const text = hasMentions ? '@Alice q' : 'q';
                  // A fresh question of the user's, or (scheduled) one that is not: a schedule's, a retry, Continue.
                  const opts = { keepTeam, ...(scheduled ? {} : { question: 'new' as const }) };
                  const label = JSON.stringify({ autoTeam, hasTeam, keepTeam, scheduled, answersPause, hasMentions });
                  for (const several of bools) {
                    // A message sent with several skills (`skillsDesign`): with auto team, always designed.
                    const asked = { ...opts, ...(several ? { skillsDesign: true } : {}) };
                    // Not one member's: as `should_design_team`.
                    expect(inner.designs(conv, text, asked), label).toBe(
                      orchMod.run_designs!(false, several, autoTeam, hasTeam, keepTeam, scheduled, answersPause, hasMentions),
                    );
                    // One member's (a picked skill's `only`, a directed follow-up): never.
                    for (const one of [{ only: [alice] }, { followUp }])
                      expect(inner.designs(conv, text, { ...asked, ...one }), label).toBe(
                        orchMod.run_designs!(true, several, autoTeam, hasTeam, keepTeam, scheduled, answersPause, hasMentions),
                      );
                  }
                }
      for (const rounds of [1, 3])
        for (const mode of ['roundtable', 'parallel', 'relay'] as const) {
          expect(inner.schedule(chat(true, rounds, mode), [], [alice]).rounds).toBe(Number(orchMod.run_rounds!(true, rounds)));
          expect(inner.schedule(chat(true, rounds, mode), []).rounds).toBe(Number(orchMod.run_rounds!(false, rounds)));
        }
    } finally {
      db.close();
    }
  });

  it("checks a run of several skills: who takes part and starts, its handoffs, who still answers, and when an automation's save may design", async () => {
    const orchMod = await load('orchestrator');
    const autoMod = await load('automations');
    const bools = [false, true];
    // A relay run's handoffs: the team's limit, or enough for the last starter given a skill, for every way three
    // members can be @mentioned or given one.
    const team = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const subsets = (bits: number) => team.filter((_, i) => bits & (1 << i));
    for (let m = 0; m < 8; m++)
      for (let k = 0; k < 8; k++) {
        const first = relayStarters(team, subsets(m), subsets(k));
        const last = first.findLastIndex((a) => subsets(k).includes(a));
        for (const maxHops of [0, 1, 2, 5])
          expect(relayHops(maxHops, first, subsets(k)), JSON.stringify({ m, k, maxHops })).toBe(
            Number(orchMod.relay_hops!(maxHops, last + 1)),
          );
      }

    const db = openDatabase(':memory:');
    try {
      const orchestrator = new Orchestrator(new Store(db), new Hub(), new SettingsStore(db));
      const inner = orchestrator as unknown as {
        schedule(
          conv: Conversation,
          posted: ChatMessage[],
          only?: Conversation['agents'],
          skilled?: Conversation['agents'],
        ): { participants: Conversation['agents']; first: { agent: { id: string } }[]; hopsLeft: number };
        skilledToStart(conv: Conversation, run: { usageQuestionId?: string; direct?: boolean }): Conversation['agents'];
        runs: Map<string, unknown>;
      };
      const members = (['Alice', 'Bob', 'Carol'] as const).map((name) => ({
        id: name.toLowerCase(),
        name,
        provider: 'claude' as const,
        role: '',
      }));
      const chat = (mode: Conversation['settings']['mode'], maxHops = 1): Conversation =>
        ({
          id: 'c',
          title: '',
          createdAt: 0,
          updatedAt: 0,
          agents: members,
          settings: { mode, rounds: 1, maxHops, permission: 'read-only', cwd: tmpdir(), autoTeam: false },
          messages: [],
          agentState: {},
          worktrees: {},
        }) as Conversation;
      const said = (text: string): ChatMessage =>
        ({ id: 'q', author: { kind: 'user' }, parts: [{ type: 'text', text }], createdAt: 0, status: 'done' }) as ChatMessage;
      // The orchestrator's own schedule: outside relay mode who takes part (`run_takes_part`), in relay mode its handoffs.
      for (let m = 0; m < 8; m++)
        for (let k = 0; k < 8; k++) {
          const mentioned = members.filter((_, i) => m & (1 << i));
          const skilled = members.filter((_, i) => k & (1 << i));
          const posted = [said(mentioned.length ? mentioned.map((a) => `@${a.name}`).join(' ') + ' q' : 'q')];
          const label = JSON.stringify({ m, k });
          for (const mode of ['roundtable', 'parallel'] as const) {
            const ids = inner.schedule(chat(mode), posted, undefined, skilled).participants.map((a) => a.id);
            for (const a of members)
              expect(ids.includes(a.id), label).toBe(orchMod.run_takes_part!(mentioned.includes(a), skilled.includes(a), m > 0));
          }
          const relay = inner.schedule(chat('relay'), posted, undefined, skilled);
          const last = relay.first.findLastIndex((f) => skilled.some((a) => a.id === f.agent.id));
          expect(relay.hopsLeft, label).toBe(Number(orchMod.relay_hops!(1, last + 1)));
        }
      // A relay run given its members (several turns put off to one reset, taken again in one run): each of them
      // starts, in turn, with a handoff for each however few the team's are (`relay_hops`, the last of them given one).
      for (let k = 1; k < 8; k++)
        for (const maxHops of [1, 2, 5]) {
          const only = members.filter((_, i) => k & (1 << i));
          const relay = inner.schedule(chat('relay', maxHops), [said('q')], only);
          const label = JSON.stringify({ k, maxHops });
          expect(
            relay.first.map((f) => f.agent.id),
            label,
          ).toEqual(only.map((a) => a.id));
          expect(relay.hopsLeft, label).toBe(Number(orchMod.relay_hops!(maxHops, only.length)));
        }

      // Who of the members given a skill is still to answer its question: a reply stopped or failed is no answer.
      for (const given of bools)
        for (const unused of bools)
          for (const status of [undefined, 'done', 'error', 'aborted'] as const) {
            const conv = chat('relay');
            const asked = {
              ...said('/alpha /beta q'),
              parts: [
                {
                  type: 'text',
                  text: '/alpha /beta q',
                  skills: [
                    {
                      name: 'alpha',
                      source: 'library',
                      provider: 'claude',
                      ...(given ? { agentId: 'alice', agentName: 'Alice' } : { agentId: 'bob', agentName: 'Bob' }),
                      ...(unused && given ? { unused: true } : {}),
                    },
                    { name: 'beta', source: 'library', provider: 'claude', agentId: 'carol', agentName: 'Carol' },
                  ],
                },
              ],
            } as ChatMessage;
            conv.messages = [asked];
            if (status)
              conv.messages.push({
                id: 'r',
                author: { kind: 'agent', agentId: 'alice' },
                parts: [],
                createdAt: 1,
                status,
                usageQuestionId: 'q',
              } as ChatMessage);
            const starts = inner.skilledToStart(conv, { usageQuestionId: 'q' }).some((a) => a.id === 'alice');
            expect(starts, JSON.stringify({ given, unused, status })).toBe(
              orchMod.skilled_still_to_answer!(given, unused && given, status === 'done'),
            );
          }

      // Whether saving an automation may have the lead member design now, and what the save then does.
      const store = (orchestrator as unknown as { store: Store }).store;
      let n = 0;
      for (const busy of bools)
        for (const planWaits of bools)
          for (const paused of bools)
            for (const queued of bools) {
              const conv = { ...chat('roundtable'), id: `save-${n++}`, messages: [] as ChatMessage[] };
              store.create(conv);
              if (planWaits)
                conv.messages.push({
                  id: 'p',
                  author: { kind: 'system' },
                  parts: [],
                  createdAt: 0,
                  status: 'done',
                  plan: { status: 'ready', awaitingConfirmation: true, agents: [] },
                } as unknown as ChatMessage);
              if (paused) conv.pause = { mode: 'roundtable', askers: ['alice'], rest: [], participants: ['alice'], round: 1, rounds: 1 };
              if (queued) conv.queue = [said('later')];
              if (busy) inner.runs.set(conv.id, {});
              let may = true;
              try {
                orchestrator.checkSkillsDesign(conv);
              } catch (err) {
                expect((err as { status?: number }).status).toBe(409);
                may = false;
              } finally {
                inner.runs.delete(conv.id);
              }
              const label = JSON.stringify({ busy, planWaits, paused, queued });
              expect(may, label).toBe(orchMod.lead_may_design_on_save!(busy, planWaits, paused, queued));
              for (const designs of bools) {
                const outcome = autoMod.schedule_save!(designs, may) as { $: string };
                expect(outcome.$, label).toBe(designs ? (may ? 'ScheduleSavedDesigning' : 'ScheduleSaveRefused') : 'ScheduleSaved');
              }
            }
    } finally {
      db.close();
    }
  });

  it('checks recovering a failed turn and carrying a run on after a restart against turnRecovery.ts', async () => {
    const orchMod = await load('orchestrator');
    const kindTag: Record<RunErrorKind, string> = {
      connection: 'KConnection',
      overloaded: 'KOverloaded',
      'rate-limit': 'KRateLimit',
      'usage-limit': 'KUsageLimit',
      model: 'KModel',
      auth: 'KAuth',
      other: 'KOther',
    };
    const stepTag = { retry: 'StepRetry', switch: 'StepSwitch', fail: 'StepFail' } as const;
    const kinds = Object.keys(kindTag) as RunErrorKind[];
    const bools = [false, true];
    const step = (i: RecoveryInput) =>
      (
        orchMod.recovery_step!(
          { $: kindTag[i.kind] },
          i.aborted,
          i.said,
          i.canContinue,
          i.retries,
          i.retryLimit,
          i.switches,
          i.switchLimit,
          i.hasFallback,
        ) as { $: string }
      ).$;
    for (const kind of kinds) {
      expect(orchMod.is_retried!({ $: kindTag[kind] }), kind).toBe(RETRIED_KINDS.includes(kind));
      for (const aborted of bools)
        for (const said of bools)
          for (const canContinue of bools)
            for (const hasFallback of bools)
              for (let retries = 0; retries <= 2; retries++)
                for (let retryLimit = 0; retryLimit <= 2; retryLimit++)
                  for (let switches = 0; switches <= 2; switches++)
                    for (let switchLimit = 0; switchLimit <= 2; switchLimit++) {
                      const i = { kind, aborted, said, canContinue, retries, retryLimit, switches, switchLimit, hasFallback };
                      expect(step(i), JSON.stringify(i)).toBe(stepTag[recoveryStep(i)]);
                    }
      // A turn whose every attempt fails, another model always left: the loop as the orchestrator runs it, in Bend's
      // counts, ends after 1 + its retries + its moves, as in TypeScript.
      for (let retryLimit = 0; retryLimit <= 3; retryLimit++)
        for (let switchLimit = 0; switchLimit <= 3; switchLimit++) {
          let tries = { retries: 0, switches: 0 };
          let attempts = 1;
          for (;;) {
            const i = { kind, aborted: false, said: false, canContinue: true, ...tries, retryLimit, switchLimit, hasFallback: true };
            const next = recoveryStep(i);
            expect(step(i)).toBe(stepTag[next]);
            if (next === 'fail') break;
            const after = orchMod.tries_after!({ $: stepTag[next] }, tries.retries, tries.switches);
            tries = { retries: Number(orchMod.retries_of!(after)), switches: Number(orchMod.switches_of!(after)) };
            attempts++;
          }
          const expected = kind === 'other' ? 1 : 1 + (RETRIED_KINDS.includes(kind) ? retryLimit : 0) + switchLimit;
          expect(attempts, `${kind} ${retryLimit} ${switchLimit}`).toBe(expected);
        }
    }
    for (const kind of kinds)
      for (const resumed of bools)
        for (const said of bools)
          for (const already of bools)
            for (const retriedBefore of bools)
              expect(orchMod.fresh_session_retry!({ $: kindTag[kind] }, resumed, said, already, retriedBefore), kind).toBe(
                freshSessionRetry(kind, resumed, said, already, retriedBefore),
              );
    // Every attempt failing, on a session it resumed, another model always left: the loop as `turn()` runs it
    // (`test/orchestrator-recovery.test.ts` checks `turn()` against the same counts), in Bend's steps and counts,
    // the fresh session once a turn, ends after at most 2 + its retries + its moves.
    for (const kind of kinds)
      for (let retryLimit = 0; retryLimit <= 3; retryLimit++)
        for (let switchLimit = 0; switchLimit <= 3; switchLimit++) {
          let tries = { retries: 0, switches: 0 };
          let resumed = true;
          let already = false;
          let sessionRetried = false;
          let attempts = 1;
          for (;;) {
            if (orchMod.fresh_session_retry!({ $: kindTag[kind] }, resumed, false, already, false)) {
              already = true;
              resumed = false;
              attempts++;
              continue;
            }
            const i = { kind, aborted: false, said: false, canContinue: true, ...tries, retryLimit, switchLimit, hasFallback: true };
            const next = (
              orchMod.recovery_step!(
                { $: kindTag[kind] },
                false,
                false,
                true,
                tries.retries,
                retryLimit,
                tries.switches,
                switchLimit,
                true,
              ) as { $: string }
            ).$;
            expect(next).toBe(stepTag[recoveryStep(i)]);
            if (next === 'StepFail') break;
            if (next === 'StepRetry') {
              if (orchMod.fresh_session_retry!({ $: kindTag[kind] }, resumed, false, already, sessionRetried)) {
                already = true;
                resumed = false;
                sessionRetried = false;
              } else if (resumed) sessionRetried = true;
            }
            const after = orchMod.tries_after!({ $: next }, tries.retries, tries.switches);
            tries = { retries: Number(orchMod.retries_of!(after)), switches: Number(orchMod.switches_of!(after)) };
            attempts++;
          }
          expect(attempts, `${kind} ${retryLimit} ${switchLimit}`).toBeLessThanOrEqual(2 + retryLimit + switchLimit);
          expect(attempts, `${kind} ${retryLimit} ${switchLimit}`).toBe(attemptsOf(kind, retryLimit, switchLimit));
        }
    // Where a failing turn may move, against `fallbackChoices()`: another model of its account, another account.
    for (const onConnection of bools)
      for (const movable of bools)
        for (const named of bools)
          for (const makerKnown of bools)
            for (const multiMaker of bools)
              for (const targetMovable of bools) {
                const model = !named ? undefined : makerKnown ? 'opus' : multiMaker ? 'auto' : 'best';
                const choices = fallbackChoices({
                  provider: multiMaker ? 'copilot' : 'claude',
                  kind: 'overloaded',
                  current: { account: '', model },
                  accounts: [...(movable ? [''] : []), ...(targetMovable ? ['work'] : [])],
                  // No default named: a member on the default runs a model the catalog does not name.
                  models: () => ({ ids: ['opus', 'sonnet', 'best', 'auto'] }),
                  placeOf: () => (onConnection ? 'lab' : ''),
                  passedOver: new Set(),
                });
                const at = JSON.stringify({ onConnection, movable, named, makerKnown, multiMaker, targetMovable });
                expect(
                  choices.some((a) => a.account === ''),
                  at,
                ).toBe(orchMod.moves_models!(onConnection, movable, named, makerKnown, multiMaker));
                expect(
                  choices.some((a) => a.account === 'work'),
                  at,
                ).toBe(orchMod.moves_to_account!(onConnection, targetMovable));
              }
    // The laws' counts at or past a limit: the limit and that many more.
    for (let n = 0; n <= 4; n++) for (let d = 0; d <= 4; d++) expect(Number(orchMod.past_limit!(n, d))).toBe(n + d);
    for (let resumes = 0; resumes <= 6; resumes++)
      for (let limit = 0; limit <= 5; limit++)
        expect(orchMod.resumes_after_restart!(resumes, limit)).toBe(resumesAfterRestart(resumes, limit));
  });

  it('checks check outcomes and automatic fix limits', async () => {
    const chkMod = await load('checks');
    for (const status of ['passed', 'failed', 'error', 'na'] as const) {
      const tag = { passed: 'CheckPassed', failed: 'CheckFailed', error: 'CheckError', na: 'CheckNA' }[status];
      expect(chkMod.is_blocking!({ $: tag })).toBe(blocking({ status }));
      for (const held of [true, false]) {
        expect(chkMod.needs_fix!({ $: tag }, held)).toBe(needsFix({ status, configChanged: held ? ['config'] : [] }));
      }
    }
    expect(CHECK_LIMITS.autoFixes).toBe(3);
    expect(chkMod.can_auto_fix!(true, { $: 'CheckFailed' }, 2, false, false, false, false)).toBe(true);
    expect(chkMod.can_auto_fix!(true, { $: 'CheckFailed' }, 3, false, false, false, false)).toBe(false);
    expect(chkMod.can_auto_fix!(true, { $: 'CheckError' }, 0, false, false, false, false)).toBe(false);
    expect(chkMod.commands_may_run_with_gate!(true, false, false, false)).toBe(false);
    expect((chkMod.classify_command_check!({ $: 'CmdSandboxDenied' }) as { $: string }).$).toBe('CheckError');
    expect((chkMod.before_hook_decision!({ $: 'HookTimedOut' }) as { $: string }).$).toBe('HookDeny');
  });

  it('checks HTTP, push and path boundaries', async () => {
    const secMod = await load('security');
    expect(
      secMod.http_request_allowed!(
        { $: 'RouteApi' },
        { $: 'MethodWrite' },
        {
          $: 'AuthCreds',
          host_allowed: true,
          origin_ok: true,
          is_json: false,
          has_valid_cookie: true,
          has_valid_key: true,
          has_valid_hook_token: false,
          has_valid_oauth_state: false,
        },
      ),
    ).toBe(false);
    for (const https of [true, false]) {
      for (const known of [true, false]) {
        for (const port of ['', ':8443']) {
          const endpoint = (https ? 'https://' : 'http://') + (known ? 'push.apple.com' : 'example.org') + port;
          expect(secMod.push_allowed!(https, known, Boolean(port), true, true)).toBe(endpointProblem(endpoint) === undefined);
        }
      }
    }
    expect(secMod.path_allowed_in_root!(false, true, true, false, true)).toBe(false);
    expect(secMod.path_allowed_in_root!(false, true, false, false, true)).toBe(true);
  });

  it('cross-checks the one-time wake from the newest named user message', async () => {
    const model = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      store.createGroup({ id: 'project', name: 'Release' });
      store.setTaskGroup('project', true);
      const to = { threadId: 'task', title: 'Review' };
      store.create({
        id: to.threadId,
        title: to.title,
        createdAt: 1,
        updatedAt: 1,
        agents: [],
        messages: [],
        agentState: {},
        worktrees: {},
        settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
      });
      store.moveToGroup(to.threadId, 'project');
      const pending = () => store.pendingTaskWake(to.threadId);
      store.addTaskMessage('project', { from: { threadId: 'writer', title: 'Draft', name: 'Writer' }, to, text: 'Ready' });
      expect(Boolean(pending()?.request)).toBe(model.fresh_user_wake!(false, false));
      for (const text of ['Please review', 'Try again']) {
        store.addTaskMessage('project', { to, text });
        const request = pending()?.request;
        expect(Boolean(request)).toBe(model.fresh_user_wake!(true, false));
        store.recordTask(request!, to.threadId, false);
        expect(Boolean(pending()?.request)).toBe(model.fresh_user_wake!(true, true));
      }
    } finally {
      db.close();
    }
  });

  it('checks consecutive project and background job wakes', async () => {
    const projMod = await load('projects');
    const autoMod = await load('automations');
    for (const [to, tag] of [
      ['user', 'ToProjectUser'],
      ['all', 'ToAllThreads'],
      ['API', 'ToThread'],
    ] as const) {
      for (const byUser of [true, false]) {
        expect(projMod.can_wake_thread!({ $: tag }, byUser, 0, false, false, false, false, false, true)).toBe(
          messageTarget(to) === 'thread',
        );
      }
    }
    for (const count of [0, TASK_LIMITS.wakes, TASK_LIMITS.wakes + 1]) {
      const idle = [false, false, false, false, false, true];
      expect(projMod.can_wake_thread!({ $: 'ToThread' }, true, count, ...idle)).toBe(true);
      expect(projMod.can_wake_thread!({ $: 'ToThread' }, false, count, ...idle)).toBe(count < TASK_LIMITS.wakes);
    }
    const alternatingTs: ChatMessage[] = [
      mkUser({ taskWake: { attempt: 1, of: 3 } }),
      mkUser({ eventSource: 'job' }),
      mkUser({ taskWake: { attempt: 2, of: 3 } }),
      mkUser({ autoFix: { attempt: 1, of: 3 } }),
      mkUser({ eventSource: 'job' }),
    ];
    // Newest-first Bend list matching the tail-to-head scan:
    const list = (items: { $: string }[]): unknown => items.reduceRight<unknown>((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });
    const alternatingBend = list([
      { $: 'MsgJobWake' },
      { $: 'MsgAutoFix' },
      { $: 'MsgAgentTaskWake' },
      { $: 'MsgJobWake' },
      { $: 'MsgAgentTaskWake' },
    ]);
    expect(wakesInARow(alternatingTs)).toBe(2);
    expect(projMod.wakes_in_a_row!(alternatingBend)).toBe(2);
    expect(jobWakesInARow(alternatingTs)).toBe(2);
    expect(autoMod.job_wakes_in_a_row!(alternatingBend)).toBe(2);
  });

  it('cross-checks a hand-back at a limit: the chat waiting for the user, the needs order, and the real project wake', async () => {
    const featMod = await load('features');
    const projMod = await load('projects');
    const list = (items: { $: string }[]): unknown => items.reduceRight<unknown>((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });
    const note = (handBack?: 'relay' | 'job-wakes'): ChatMessage => ({
      id: 'n',
      author: { kind: 'system' },
      createdAt: 1,
      parts: [{ type: 'text', text: 'note', ...(handBack ? { handBack } : {}) }],
      status: 'done',
    });
    const reply: ChatMessage = { ...mkUser(), author: { kind: 'agent', agentId: 'a' } };
    // Every chat of up to four entries, oldest first: the model reads them newest first.
    const kinds = ['EntryHandBack', 'EntryNote', 'EntryMessage'] as const;
    const asMessage = (k: (typeof kinds)[number], i: number) =>
      k === 'EntryHandBack' ? note(i % 2 ? 'job-wakes' : 'relay') : k === 'EntryNote' ? note() : i % 2 ? reply : mkUser();
    let chats: (typeof kinds)[number][][] = [[]];
    for (let len = 0; len <= 4; len++) {
      for (const chat of chats) {
        const model = featMod.handed_back!(list([...chat].reverse().map((k) => ({ $: k }))));
        expect(handedBack(chat.map(asMessage)), chat.join(',')).toBe(model);
      }
      chats = chats.flatMap((chat) => kinds.map((k) => [...chat, k]));
    }
    // The needs in the order the sidebar, the alerts and a project's For me to handle use them.
    const NEED: Record<string, string> = {
      approval: 'NeedApproval',
      confirm: 'NeedConfirm',
      answer: 'NeedAnswer',
      blocked: 'NeedBlocked',
      handoff: 'NeedHandoff',
      handback: 'NeedHandBack',
    };
    const bools = [false, true];
    for (const waiting of bools)
      for (const confirmTeam of bools)
        for (const running of bools)
          for (const asking of bools)
            for (const blocked of bools)
              for (const policyHandoff of bools)
                for (const handedBack of bools) {
                  const model = featMod.needs_of!(waiting, confirmTeam, running, asking, blocked, policyHandoff, handedBack) as {
                    $: string;
                  };
                  const need = needsOf({ waiting, confirmTeam, running, asking, blocked, policyHandoff, handedBack });
                  expect(need ? NEED[need] : 'NeedNone').toBe(model.$);
                }

    // What may start the team while the chat is handed back: by each message's origin, as the gates read it.
    const orchMod = await load('orchestrator');
    for (const [tag, extra] of originCases) {
      expect(orchMod.goes_on_after_hand_back!({ $: tag }), tag).toBe(!relayMade(mkUser(extra)));
      for (const back of bools) expect(orchMod.may_start_while!({ $: tag }, back)).toBe(!back || !relayMade(mkUser(extra)));
    }
    // The end of a run with team checks to fix (`autoFixStep()`): sent back, or handed back once the fixes ran out, at
    // the live limit.
    const chkMod = await load('checks');
    for (const limit of [1, 2, 3, 4])
      for (const status of ['CheckFailed', 'CheckError', 'CheckPassed', 'CheckNA', 'CheckNotRun'])
        for (let attempts = 0; attempts <= 5; attempts++)
          for (const on of bools)
            for (const paused of bools)
              for (const userWaits of bools)
                for (const stopped of bools)
                  for (const unattended of bools)
                    for (const back of bools) {
                      const step = autoFixStep({
                        on,
                        needsFix: status === 'CheckFailed',
                        userWaits,
                        paused,
                        stopped,
                        unattended,
                        handedBack: back,
                        attempts,
                        limit,
                      });
                      const args = [on, { $: status }, attempts, limit, paused, userWaits, stopped, unattended, back] as const;
                      expect(chkMod.auto_fix_starts!(...args)).toBe(step === 'fix');
                      expect(chkMod.auto_fix_gives_up!(...args)).toBe(step === 'give-up');
                    }
    // A job's end refused while the team worked, at that run's end (`pendingJobHandBack()`).
    const steps = { write: 'PendingWrite', keep: 'PendingKeep', drop: 'PendingDrop' } as const;
    for (const closing of bools)
      for (const stopped of bools)
        for (const back of bools)
          for (let wakes = 0; wakes <= 5; wakes++)
            for (const limit of [1, 2, 3, 4]) {
              const step = pendingJobHandBack({ closing, stopped, handedBack: back, wakes, limit });
              expect((orchMod.pending_job_hand_back!(closing, stopped, back, wakes, limit) as { $: string }).$).toBe(steps[step]);
            }

    // The real project wake: Relay's own wake never starts a chat handed back; the user's own request from the board does.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const orchestrator = new Orchestrator(store, new Hub(), new SettingsStore(db));
      // The production guard runs against the real store. Stop at the point where it would launch a team.
      const start = vi.spyOn(orchestrator as unknown as { start: () => Promise<void> }, 'start').mockResolvedValue(undefined);
      store.createGroup({ id: 'project', name: 'Release' });
      store.setTaskGroup('project', true);
      for (const handed of bools) {
        for (const byUser of bools) {
          for (let wakes = 0; wakes <= 4; wakes++) {
            const id = `task-${handed}-${byUser}-${wakes}`;
            const to = { threadId: id, title: id };
            // Relay's own wakes in a row since the user's message, each with its reply; then, maybe, the hand-back.
            const woken = Array.from({ length: wakes }, (_, i) => [
              mkUser({ id: `${id}-wake-${i}`, taskWake: { attempt: i + 1, of: 3 } }),
              { ...reply, id: `${id}-reply-${i}` },
            ]).flat();
            store.create({
              id,
              title: id,
              createdAt: 1,
              updatedAt: 1,
              agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
              messages: [
                mkUser({ id: `${id}-user` }),
                { ...reply, id: `${id}-reply` },
                ...woken,
                ...(handed
                  ? [
                      { ...note('relay'), id: `${id}-back` },
                      { ...note(), id: `${id}-note` },
                    ]
                  : []),
              ],
              agentState: {},
              worktrees: {},
              settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', cwd: tmpdir() },
            });
            store.moveToGroup(id, 'project');
            store.addTaskMessage(
              'project',
              byUser ? { to, text: 'Go on' } : { from: { threadId: 'w', title: 'Writer', name: 'Writer' }, to, text: 'Ready' },
            );
            const conv = store.get(id)!;
            expect(handedBack(conv.messages)).toBe(handed);
            expect(wakesInARow(conv.messages)).toBe(wakes);
            const args = [{ $: 'ToThread' }, byUser, wakes, false, false, false, false, handed, true] as const;
            const allowed = projMod.can_wake_thread!(...args);
            const capped = projMod.wake_cap_hands_back!(...args);
            const before = conv.messages.length;
            start.mockClear();
            expect(orchestrator.wakeThread(id), `${handed} ${byUser} ${wakes}`).toBe(allowed);
            expect(start).toHaveBeenCalledTimes(allowed ? 1 : 0);
            // Past the wakes in a row, Relay hands the chat back instead: one note, and no second one when asked again.
            expect(conv.messages.slice(before).map((m) => handBackOf(m))).toEqual(capped ? ['task-wakes'] : []);
            if (capped) {
              expect(orchestrator.wakeThread(id)).toBe(false);
              expect(conv.messages.length).toBe(before + 1);
            }
            expect(allowed).toBe(byUser || (!handed && wakes < 3));
            expect(capped).toBe(!byUser && !handed && wakes >= 3);
          }
        }
      }
      // How a message waits (`hold_on_send`, `hold_on_review_release`, `hold_on_done`, `task_reads`): one its reply sends while
      // it sends (`reply_sending`), or held for the user's review, is read by no task, in a turn, a wake, what waits for it
      // or the start's wakes, until its reply is done (the last of its chat's that sends: `parallel`, two at once; or a new
      // server starts) and the review lets it go; the step that lets it be read wakes the chat it names (`release_wakes`).
      const reads = (s: InstanceType<typeof Store>, id: string, at: string) => {
        const { read, joined } = s.taskCursor(id);
        const turn = s.taskMessagesFor('project', id, Math.max(read, joined), -1).messages.length > 0;
        const others = [
          s.pendingTaskWake(id) !== undefined,
          Boolean(s.taskWaiting('project')[id]),
          s.pendingTaskWakeThreads().some((thread) => thread.id === id),
        ];
        expect(others, at).toEqual([turn, turn, turn]);
        return turn;
      };
      for (const review of bools)
        for (const stage of ['ReplyTaken', 'ReplyAsking', 'ReplySettled'] as const)
          for (const asksBlocks of bools)
            for (const reviewFirst of bools)
              for (const restart of bools)
                for (const parallel of bools) {
                  const id = `hold-${review}-${stage}-${asksBlocks}-${reviewFirst}-${restart}-${parallel}`;
                  const at = (step: string) => JSON.stringify({ review, stage, asksBlocks, reviewFirst, restart, parallel, step });
                  store.create({
                    id,
                    title: id,
                    createdAt: 1,
                    updatedAt: 1,
                    agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
                    messages: [mkUser({ id: `${id}-user` })],
                    agentState: {},
                    worktrees: {},
                    settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', cwd: tmpdir() },
                  });
                  store.moveToGroup(id, 'project');
                  const writer = `${id}-writer`;
                  store.create({
                    id: writer,
                    title: 'Writer',
                    createdAt: 1,
                    updatedAt: 1,
                    agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
                    messages: [],
                    agentState: {},
                    worktrees: {},
                    settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', cwd: tmpdir() },
                  });
                  store.moveToGroup(writer, 'project');
                  const sending = orchMod.reply_sending!(asksBlocks, { $: stage }) as boolean;
                  // Each reply that sends holds its chat's messages (a parallel run's two members at once).
                  const holds = sending ? [store.holdSending(writer), ...(parallel ? [store.holdSending(writer)] : [])] : [];
                  store.addTaskMessage('project', {
                    from: { threadId: writer, title: 'Writer', name: 'Alice' },
                    to: { threadId: id, title: id },
                    text: 'Part A.',
                    ...(review ? { held: true as const } : {}),
                  });
                  let hold = projMod.hold_on_send!(review, sending);
                  expect(reads(store, id, at('sent')), at('sent')).toBe(projMod.task_reads!(hold));
                  // The review lets it go (approved, or no longer asked for) while the reply still sends, or after it is done.
                  const reviewed = () => {
                    const before = hold;
                    const released = store.releaseTaskMessages('project', writer);
                    hold = projMod.hold_on_review_release!(hold, store.isSending(writer));
                    expect(reads(store, id, at('reviewed')), at('reviewed')).toBe(projMod.task_reads!(hold));
                    // Anything let go wakes every other task (`goOn()`): the one it names among them, when it reads it now.
                    if (projMod.release_wakes!(true, before, hold)) expect(released, at('reviewed')).toBeGreaterThan(0);
                  };
                  if (review && reviewFirst) reviewed();
                  // The reply done: by itself, or with the server (a new one on the same data sends what every reply held).
                  if (restart) {
                    const next = new Store(db);
                    hold = projMod.hold_on_done!(hold);
                    expect(reads(next, id, at('restarted')), at('restarted')).toBe(projMod.task_reads!(hold));
                    // The stopped server's replies end with nothing left to send.
                    for (const h of holds) expect(store.releaseSending(h), at('restarted')).toEqual([]);
                  } else {
                    // A parallel run's first member done: the other still sends, so nothing goes out, nor wakes anyone.
                    if (holds.length > 1) {
                      expect(store.releaseSending(holds[0]!), at('first done')).toEqual([]);
                      expect(store.releaseSending(holds[0]!), at('first done again')).toEqual([]);
                      expect(store.isSending(writer), at('first done')).toBe(true);
                      expect(reads(store, id, at('first done')), at('first done')).toBe(projMod.task_reads!(hold));
                    }
                    const before = hold;
                    const named = holds.length ? store.releaseSending(holds.at(-1)!) : [];
                    hold = projMod.hold_on_done!(hold);
                    expect(reads(store, id, at('done')), at('done')).toBe(projMod.task_reads!(hold));
                    // What went out wakes the chat it names, whatever the reply that let it go sent itself.
                    expect(named.includes(id), at('done')).toBe(projMod.release_wakes!(true, before, hold));
                  }
                  if (review && !reviewFirst) reviewed();
                  expect(store.isSending(writer), at('end')).toBe(false);
                }
    } finally {
      db.close();
    }
  });

  it('never queues an automation message sent with skills', async () => {
    const model = await load('automations');
    const bools = [false, true];
    for (const replying of bools)
      for (const queued of bools)
        for (const paused of bools) {
          const outcome = model.scheduled_skill_send!(replying, queued, paused) as { $: string };
          const expected = { send: 'SchedSent', busy: 'SchedBusy', skipped: 'SchedSkipped' }[scheduledSkillSend(replying, queued, paused)];
          expect(outcome.$, JSON.stringify({ replying, queued, paused })).toBe(expected);
          expect(model.is_queued!(outcome)).toBe(false);
        }
    // One that opens a new chat each time: held only while the lead member designs the team for its several skills.
    for (const skills of [0, 1, 2, 5])
      for (const designing of bools) {
        const outcome = model.new_chat_skill_send!(skills > 1, designing) as { $: string };
        expect(outcome.$, JSON.stringify({ skills, designing })).toBe(
          { send: 'SchedSent', busy: 'SchedBusy' }[newChatSkillSend(skills, designing)],
        );
        expect(model.is_queued!(outcome)).toBe(false);
      }
  });

  it('has the lead member design the team when an automation is saved with several skills it did not have, and never for one or the same set', async () => {
    const model = await load('automations');
    const set = (...names: string[]) => names.map((name) => ({ name }));
    const cases: [ReturnType<typeof set> | undefined, ReturnType<typeof set> | undefined][] = [
      [undefined, undefined],
      [undefined, set('a')],
      [set('a', 'b'), set('a')],
      [undefined, set('a', 'b')],
      [set('a'), set('a', 'b')],
      [set('a', 'b'), set('b', 'a')],
      [set('a', 'b'), set('a', 'c')],
      [set('a', 'b', 'c'), set('a', 'b')],
    ];
    for (const [before, after] of cases) {
      const several = (after?.length ?? 0) > 1;
      const adds = (after ?? []).some((u) => !before?.some((b) => b.name === u.name));
      expect(scheduleSkillsDesign(before, after), JSON.stringify({ before, after })).toBe(model.schedule_save_designs!(several, adds));
    }
  });

  it('retries tracked scheduler ticks after dispatch, including a queued or one-time run', async () => {
    const model = await load('automations');
    for (const [enabled, once] of [
      [true, false],
      [false, true],
    ] as const) {
      for (let attempt = 0; attempt <= 3; attempt++) {
        expect(model.can_retry_tracked!(false, false, attempt, true, true, false, true, enabled, once)).toBe(
          retryDelayMs(attempt + 1) !== undefined,
        );
      }
    }
    expect(model.can_retry_tracked!(false, false, 0, true, true, false, false, true, false)).toBe(false);
    expect(model.can_retry_tracked!(false, false, 0, true, true, false, true, false, false)).toBe(false);
  });

  it('checks memory, exploration, notification and publishing gates', async () => {
    const featMod = await load('features');
    expect(featMod.can_agent_touch_memory!({ $: 'MemDelete' }, false, false)).toBe(false);
    expect(featMod.can_agent_touch_memory!({ $: 'MemEdit' }, true, false)).toBe(false);
    const fallback = featMod.exploration_settings!(true, false) as { perm: { $: string }; approvals: { $: string } };
    expect(fallback.perm.$).toBe('ReadOnly');
    expect(fallback.approvals.$).toBe('Deny');
    expect((featMod.alert_transition!(false, false, true, { $: 'EndStopped' }) as { $: string }).$).toBe('AlertNone');
    for (const confirmTeam of [true, false]) {
      for (const asking of [true, false]) {
        for (const policyHandoff of [true, false]) {
          for (const handedBack of [true, false]) {
            // A need the first list already shows: a team to confirm, a question, a pending policy handoff, or a chat Relay handed back.
            const actual = alertFor(undefined, { running: false, confirmTeam, asking, policyHandoff, handedBack });
            const need = featMod.needs_of!(false, confirmTeam, false, asking, false, policyHandoff, handedBack) as { $: string };
            expect((featMod.alert_transition!(true, need.$ !== 'NeedNone', false, { $: 'EndNone' }) as { $: string }).$).toBe(
              actual === 'confirm' || actual === 'answer' || actual === 'handoff' || actual === 'handback' ? 'AlertNeed' : 'AlertNone',
            );
          }
        }
      }
    }
    expect(featMod.can_publish_app!(false, true, true)).toBe(false);
  });

  it('cross-checks a reply of a chat made since the last look, on the server’s complete lists', async () => {
    const featMod = await load('features');
    const summary = (o: Partial<ConversationSummary>): ConversationSummary => ({
      id: 'c',
      title: 'c',
      createdAt: 0,
      updatedAt: 0,
      agents: [],
      running: false,
      ...o,
    });
    const other = summary({ id: 'other', lastStatus: 'done', lastReplyId: 'o1' });
    const modelAlerts = (made: boolean, branch: boolean, hasReply: boolean, changed: boolean) =>
      (featMod.alert_transition!(false, false, featMod.reply_is_new!(made, branch, hasReply, changed), { $: 'EndDone' }) as { $: string })
        .$ === 'AlertDone';
    for (const made of [true, false])
      for (const branch of [true, false])
        for (const hasReply of [true, false])
          for (const changed of [true, false]) {
            const from = { ...(branch ? { branchFrom: { id: 'other', title: 'other' } } : {}) };
            // No reply at the end that changed: the one it had is gone (none is news).
            const start = hasReply || changed ? { lastStatus: 'done' as const, lastReplyId: 'r0' } : {};
            const end = hasReply ? { lastStatus: 'done' as const, lastReplyId: changed ? 'r1' : 'r0' } : {};
            // Its run seen going at one look (the first that sees it, when it was made since the last), over at the next.
            const t = new AlertTracker(true);
            t.next(made ? [other] : [other, summary({ ...from, ...start })]);
            expect(t.next([other, summary({ ...from, ...start, running: true })])).toEqual([]);
            const told = t.next([other, summary({ ...from, ...end })]).some((a) => a.conv.id === 'c' && a.kind === 'done');
            expect(told, `made ${made}, branch ${branch}, reply ${hasReply}, changed ${changed}`).toBe(
              modelAlerts(made, branch, hasReply, changed),
            );
            // Made and over between two looks: what it left, as the model says of a reply that did not change.
            if (made && !changed) {
              const quick = new AlertTracker(true);
              quick.next([other]);
              const now = quick.next([other, summary({ ...from, ...end })]).some((a) => a.conv.id === 'c' && a.kind === 'done');
              expect(now, `made between two looks, branch ${branch}, reply ${hasReply}`).toBe(modelAlerts(true, branch, hasReply, false));
            }
          }
  });

  it('cross-checks meeting notes lock, lease expiry, conversation scoping and voice cloud routing', async () => {
    const featMod = await load('features');

    // Single active recording lock: Bend model vs. real MeetingService
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      let clock = 1_000_000;
      const stubVoice = {
        prepare: () => undefined,
        transcribe: async () => 'ok',
      };
      const meetings = new MeetingService(db, stubVoice, hub, () => clock);
      const voice = new VoiceService(settings);
      const mkConv = (id: string) =>
        store.create({
          id,
          title: id,
          createdAt: 1,
          updatedAt: 1,
          agents: [],
          messages: [],
          agentState: {},
          worktrees: {},
          settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
        });
      mkConv('m-a');
      mkConv('m-b');

      const toBendState = (s: string) =>
        s === 'prep' ? 'MeetPrep' : s === 'recording' ? 'MeetRecording' : s === 'paused' ? 'MeetPaused' : 'MeetEnded';

      // 1. Single active recording lock: Bend model vs. real MeetingService
      expect((featMod.meeting_start_gate!(false) as { $: string }).$).toBe('MeetStarted');
      meetings.start('m-a', { title: 'A' });
      expect((featMod.meeting_start_gate!(true) as { $: string }).$).toBe('MeetConflict');
      expect(() => meetings.start('m-b', { title: 'B' })).toThrow();

      // 2. Lease expiry transitions recording -> paused; paused stays paused on further lease/silence ticks
      clock += MEETING_LIMITS.leaseMs + 1000;
      meetings.checkLease();
      expect(toBendState(meetings.get('m-a')!.status)).toBe(
        (featMod.meeting_lease_tick!({ $: 'MeetRecording' }, true, false) as { $: string }).$,
      );
      expect(toBendState(meetings.get('m-a')!.status)).toBe('MeetPaused');
      // Audio ingestion while paused (in-flight flush) is allowed by both Bend and MeetingService
      expect(featMod.can_append_meeting_audio!({ $: 'MeetPaused' }, true)).toBe(true);
      expect((await meetings.ingestAudio('m-a', { stream: 'me', wav: Buffer.from('x'), startMs: 0, endMs: 500 })).segment).not.toBeNull();
      // Paused never expires on further ticks
      clock += MEETING_LIMITS.silenceStopMs + 1000;
      meetings.checkLease();
      expect(toBendState(meetings.get('m-a')!.status)).toBe(
        (featMod.meeting_lease_tick!({ $: 'MeetPaused' }, true, true) as { $: string }).$,
      );

      // 3. Silence timeout while lease is renewed ends recording in both Bend and MeetingService
      meetings.start('m-a', { title: 'A' });
      // Renew lease periodically without speech until silenceStopMs elapses
      for (let step = 0; step < Math.ceil(MEETING_LIMITS.silenceStopMs / 10_000) + 1; step++) {
        clock += 10_000;
        const m = meetings.renewLease('m-a', { speechActive: false });
        if (m.status === 'ended') break;
      }
      expect(toBendState(meetings.get('m-a')!.status)).toBe(
        (featMod.meeting_lease_tick!({ $: 'MeetRecording' }, false, true) as { $: string }).$,
      );
      expect(toBendState(meetings.get('m-a')!.status)).toBe('MeetEnded');

      // 4. Audio ingestion refused when ended, prep, or at segment limit
      expect(featMod.can_append_meeting_audio!({ $: 'MeetEnded' }, true)).toBe(false);
      await expect(meetings.ingestAudio('m-a', { stream: 'me', wav: Buffer.from('x'), startMs: 0, endMs: 500 })).rejects.toThrow();
      meetings.ensure('m-b', { title: 'B' });
      expect(featMod.can_append_meeting_audio!({ $: 'MeetPrep' }, true)).toBe(false);
      await expect(meetings.ingestAudio('m-b', { stream: 'me', wav: Buffer.from('x'), startMs: 0, endMs: 500 })).rejects.toThrow();
      expect(featMod.can_append_meeting_audio!({ $: 'MeetRecording' }, false)).toBe(false);
      expect(featMod.can_append_meeting_audio!({ $: 'MeetRecording' }, true)).toBe(true);

      // 5. Agent transcript read is strictly scoped to its own conversation
      expect(featMod.can_agent_read_meeting!(false, true)).toBe(false);
      expect(featMod.can_agent_read_meeting!(true, true)).toBe(true);
      expect(meetings.queryTranscript('m-a')).toContain('ok');
      expect(meetings.queryTranscript('m-b')).not.toContain('ok');

      // 6. End & summarize optional instructions and prompt shape: Bend model vs. real shared/meeting helpers
      const instrCases: Array<[unknown, boolean, boolean]> = [
        [undefined, false, false],
        [null, false, false],
        [42, false, false],
        [{}, false, false],
        ['', true, false],
        ['   \n\t  ', true, false],
        ['最後用簡報呈現', true, true],
        ['  Present as slides\nInclude risks  ', true, true],
      ];
      const tmplBend = {
        auto: 'SumAuto',
        onepage: 'SumOnepage',
        decisions: 'SumDecisions',
        client: 'SumClient',
      } as const;
      const sampleMeeting = { title: 'Weekly Sync', context: {}, notes: '', elapsedMs: 65_000, segments: [] };
      for (const [raw, isStr, nonBlank] of instrCases) {
        const cleaned = meetingSummaryInstructions(raw);
        expect(Boolean(cleaned)).toBe(featMod.meeting_summary_includes_instructions!(isStr, nonBlank));
        for (const template of MEETING_SUMMARY_TEMPLATES) {
          for (const runner of ['team', 'lead'] as const) {
            const shape = featMod.meeting_summary_prompt_shape!(
              { $: tmplBend[template] },
              { $: runner === 'team' ? 'SumTeam' : 'SumLead' },
              isStr,
              nonBlank,
            ) as { keeps_opening: boolean; includes_team_format_note: boolean; includes_instructions: boolean };
            for (const lang of ['zh-TW', 'en'] as const) {
              const prompt = buildMeetingSummaryPrompt(sampleMeeting, {
                runner,
                template,
                instructions: typeof raw === 'string' ? raw : undefined,
                lang,
              });
              expect(isMeetingSummaryRequest(prompt)).toBe(shape.keeps_opening);
              const teamNote =
                lang === 'zh-TW'
                  ? '若已有成員先選定格式，請沿用同一種。'
                  : 'If another member already chose a format, keep to the same one.';
              expect(prompt.includes(teamNote)).toBe(shape.includes_team_format_note);
              const instrPrefix = lang === 'zh-TW' ? '其他整理需求：' : 'Additional instructions:';
              expect(prompt.includes(instrPrefix)).toBe(shape.includes_instructions);
            }
          }
        }
      }

      // 7. Transcript file upload gate: Bend model vs. real validateTranscriptUpload & validateTranscriptFileMeta
      const encode = (s: string) => new TextEncoder().encode(s);
      const bendOutcome = (res: ReturnType<typeof validateTranscriptUpload>): string =>
        res.ok
          ? 'UploadOk'
          : res.reason === 'unsupported-type'
            ? 'UploadUnsupportedType'
            : res.reason === 'too-large'
              ? 'UploadTooLarge'
              : res.reason === 'binary'
                ? 'UploadBinary'
                : 'UploadEmpty';
      for (const typeOk of [false, true]) {
        for (const withinLimit of [false, true]) {
          for (const isBinary of [false, true]) {
            for (const hasSegments of [false, true]) {
              const name = typeOk ? 'meeting.vtt' : 'slides.pdf';
              const body = isBinary
                ? hasSegments
                  ? '[00:05] Alice: hi\u0000'
                  : '\u0000\u0000'
                : hasSegments
                  ? '[00:05] Alice: We ship Friday.'
                  : '   \n  ';
              const bytes = encode(body);
              const size = withinLimit ? bytes.byteLength : MEETING_LIMITS.maxImportBytes + 1;
              const meta = { name, size };
              const actual = bendOutcome(validateTranscriptUpload(meta, bytes));
              const expected = (featMod.transcript_upload_gate!(typeOk, withinLimit, isBinary, hasSegments) as { $: string }).$;
              expect(actual, `typeOk=${typeOk} withinLimit=${withinLimit} isBinary=${isBinary} hasSegments=${hasSegments}`).toBe(expected);
              const metaErr = validateTranscriptFileMeta(meta);
              if (!typeOk) expect(metaErr).toBe('unsupported-type');
              else if (!withinLimit) expect(metaErr).toBe('too-large');
              else expect(metaErr).toBeNull();
            }
          }
        }
      }
      // Edge cases: negative/NaN metadata size, zero size, and oversized byte payload with small metadata size
      const okBytes = encode('[00:05] Alice: ok');
      for (const badSize of [-1, Number.NaN, MEETING_LIMITS.maxImportBytes + 1]) {
        expect(validateTranscriptFileMeta({ name: 'ok.txt', size: badSize })).toBe('too-large');
        expect(bendOutcome(validateTranscriptUpload({ name: 'ok.txt', size: badSize }, okBytes))).toBe(
          (featMod.transcript_upload_gate!(true, false, false, true) as { $: string }).$,
        );
      }
      expect(validateTranscriptFileMeta({ name: 'ok.txt', size: 0 })).toBe('empty');
      expect(bendOutcome(validateTranscriptUpload({ name: 'ok.txt', size: 0 }, okBytes))).toBe(
        (featMod.transcript_upload_gate!(true, true, false, false) as { $: string }).$,
      );
      expect(
        bendOutcome(validateTranscriptUpload({ name: 'ok.txt', size: 10 }, new Uint8Array(MEETING_LIMITS.maxImportBytes + 1).fill(0x61))),
      ).toBe((featMod.transcript_upload_gate!(true, false, false, true) as { $: string }).$);

      meetings.shutdown();

      // Voice cloud readiness and API routing: Bend model vs. real VoiceService / resolveCloudApi
      voice.update({ mode: 'cloud', cloudBackend: 'openai', cloudModel: 'gpt-4o-mini-transcribe' });
      expect(voice.status().ready).toBe(featMod.voice_is_ready!({ $: 'VoiceCloud' }, false, false, false, true));
      settings.backends.setApiKey('openai', 'sk-test');
      expect(voice.status().ready).toBe(featMod.voice_is_ready!({ $: 'VoiceCloud' }, false, false, true, true));

      const apiCases = [
        ['auto', 'ApiAuto', 'gpt-4o-mini-transcribe', undefined, false, false],
        ['auto', 'ApiAuto', 'gemini-2.5-flash', 'https://generativelanguage.googleapis.com/v1beta/openai', true, true],
        ['auto', 'ApiAuto', 'google/gemini-2.5-flash', 'https://openrouter.ai/api/v1', true, true],
        ['transcriptions', 'ApiTranscriptions', 'gemini-2.5-flash', 'https://generativelanguage.googleapis.com/v1beta/openai', true, true],
        ['chat-audio', 'ApiChatAudio', 'whisper-1', undefined, false, false],
      ] as const;
      for (const [tsApi, bendApi, model, baseUrl, mmHost, mmModel] of apiCases) {
        const expected = resolveCloudApi(tsApi, model, baseUrl) === 'chat-audio' ? 'ResolvedChatAudio' : 'ResolvedTranscriptions';
        expect((featMod.resolve_cloud_api!({ $: bendApi }, mmHost, mmModel) as { $: string }).$).toBe(expected);
      }

      // Voice local engine installer decision: Bend model vs. selectEngineInstaller and real VoiceService
      const installerTag: Record<string, string> = {
        download: 'VoiceInstDownload',
        homebrew: 'VoiceInstHomebrew',
        none: 'VoiceInstNone',
      };
      for (const [plat, bendPlat] of [
        ['darwin', 'VoiceMac'],
        ['linux', 'VoiceOtherOs'],
        ['win32', 'VoiceOtherOs'],
      ] as const) {
        for (const hasPrebuilt of [false, true]) {
          for (const hasHomebrew of [false, true]) {
            const tsInstaller = selectEngineInstaller(plat, hasPrebuilt, hasHomebrew);
            const bendInstaller = (featMod.voice_engine_installer!({ $: bendPlat }, hasPrebuilt, hasHomebrew) as { $: string }).$;
            expect(bendInstaller).toBe(installerTag[tsInstaller]);
          }
        }
      }
      const prevMacBuild = ENGINE_BUILDS['darwin-arm64'];
      const vDir = mkdtempSync(join(tmpdir(), 'relay-bend-voice-'));
      try {
        mkdirSync(join(vDir, 'bin'), { recursive: true });
        for (const hasPrebuilt of [false, true]) {
          if (hasPrebuilt) {
            ENGINE_BUILDS['darwin-arm64'] = {
              asset: 'whisper-bin-macos-arm64.tar.gz',
              size: 100,
              sha256: 'a'.repeat(64),
              server: 'whisper-bin-macos-arm64/whisper-server',
              downloadUrl: `${MACOS_ENGINE_BASE_URL}/whisper-bin-macos-arm64.tar.gz`,
              accel: 'metal',
            };
          } else {
            delete ENGINE_BUILDS['darwin-arm64'];
          }
          for (const hasHomebrew of [false, true]) {
            const brewDir = join(vDir, hasHomebrew ? 'with-brew' : 'no-brew');
            mkdirSync(brewDir, { recursive: true });
            if (hasHomebrew) writeFileSync(join(brewDir, 'brew'), '');
            const macVoice = new VoiceService(settings, {
              platform: 'darwin',
              arch: 'arm64',
              env: { PATH: '' },
              dir: join(vDir, 'data'),
              publicDir: join(vDir, 'public'),
              brewDirs: hasHomebrew ? [brewDir] : [],
            });
            const actual = macVoice.status().engine.installer;
            const bendVal = (featMod.voice_engine_installer!({ $: 'VoiceMac' }, hasPrebuilt, hasHomebrew) as { $: string }).$;
            expect(bendVal).toBe(installerTag[actual]);
            macVoice.shutdown();
          }
        }
      } finally {
        if (prevMacBuild) ENGINE_BUILDS['darwin-arm64'] = prevMacBuild;
        else delete ENGINE_BUILDS['darwin-arm64'];
        rmSync(vDir, { recursive: true, force: true });
      }
    } finally {
      db.close();
    }
  });

  it('matches Generative UI pause, answer validation, and widget bridge invariants', async () => {
    const uiMod = await load('generative_ui');
    for (const [intent, tag] of [
      ['explore', 'UiExplore'],
      ['decide', 'UiDecide'],
      [undefined, 'UiUnspecified'],
    ] as const) {
      for (const hasInputs of [false, true]) {
        const spec = {
          version: 1 as const,
          ...(intent ? { intent } : {}),
          components: hasInputs
            ? [{ type: 'choice' as const, id: 'c', label: 'Pick', options: [{ value: 'a', label: 'A' }] }]
            : [{ type: 'callout' as const, tone: 'info' as const, text: 'Note' }],
        };
        expect(uiMod.ui_block_asks!({ $: tag }, hasInputs)).toBe(uiSpecAsks(spec));
      }
    }
    expect(uiMod.can_extract_generative_ui!(false, true)).toBe(false);
    expect(uiMod.can_extract_generative_ui!(true, true)).toBe(true);
    // Validate-before-submit matches validateUiAnswer
    const decideSpec = {
      version: 1 as const,
      intent: 'decide' as const,
      components: [{ type: 'choice' as const, id: 'env', label: 'Env', required: true, options: [{ value: 'prod', label: 'Prod' }] }],
    };
    for (const raw of [{ env: 'prod' }, { env: 'bad' }, {}]) {
      const valid = validateUiAnswer(decideSpec, raw).ok;
      expect(uiMod.can_submit_ui_answer!(true, false, true, false, valid)).toBe(valid);
    }
    expect(uiMod.can_submit_ui_answer!(true, true, true, false, true)).toBe(false);
    expect(uiMod.can_submit_ui_answer!(true, false, false, false, true)).toBe(false);
    expect(uiMod.can_submit_ui_answer!(true, false, true, true, true)).toBe(false);
    expect(uiMod.branch_keeps_ui_answer!(true, true, true)).toBe(false);
    expect(uiMod.branch_keeps_ui_answer!(true, false, true)).toBe(true);
    expect(uiMod.branch_keeps_ui_answer!(false, true, true)).toBe(true);
    // Widget bridge never auto-sends
    for (const [tag, payload] of [
      ['WidgetHeight', { type: 'relay-widget-height', channel: 'c1', height: 240 }],
      ['WidgetPrefill', { type: 'relay-widget-prefill', channel: 'c1', text: 'draft' }],
      ['WidgetPropose', { type: 'relay-widget-propose', channel: 'c1', summary: 'Option A' }],
      ['WidgetError', { type: 'relay-widget-error', channel: 'c1', message: 'ReferenceError: x is not defined', kind: 'runtime' }],
      [
        'WidgetSelect',
        {
          type: 'relay-widget-select',
          channel: 'c1',
          selection: { mode: 'element', selector: 'button#cta', tag: 'button', text: 'Go', x: 10, y: 20, width: 30, height: 10 },
        },
      ],
    ] as const) {
      const parsed = parseWidgetBridgeMessage(payload, 'c1');
      expect(parsed).toBeDefined();
      expect(uiMod.widget_bridge_auto_sends!({ $: tag })).toBe(false);
    }
    expect(uiMod.can_serve_widget_file!(true, true, true)).toBe(true);
    expect(uiMod.can_serve_widget_file!(false, true, true)).toBe(false);
    expect(uiMod.can_serve_widget_file!(true, false, true)).toBe(false);
    expect(uiMod.can_serve_widget_file!(true, true, false)).toBe(false);

    // App preview bridge requires exact active frame + exact preview origin, and never auto-sends
    const frame = {};
    const origin = 'http://p-demo.localhost:8787';
    for (const [tag, payload, parse] of [
      ['PreviewError', { type: 'relay-preview-error', message: 'Boom' }, previewFrameError],
      [
        'PreviewSelect',
        {
          type: 'relay-preview-select',
          selection: { mode: 'element', selector: 'h1#title', tag: 'h1', text: 'Hello', x: 5, y: 5, width: 40, height: 10 },
        },
        previewFrameSelect,
      ],
    ] as const) {
      expect(uiMod.preview_bridge_auto_sends!({ $: tag })).toBe(false);
      for (const sourceOk of [false, true]) {
        for (const originOk of [false, true]) {
          const accepted = parse(
            { source: sourceOk ? frame : {}, origin: originOk ? origin : 'http://evil.localhost:8787', data: payload },
            frame,
            origin,
          );
          expect(Boolean(accepted)).toBe(uiMod.preview_bridge_accepts!(sourceOk, originOk));
        }
      }
    }

    // App preview auto-refresh permission gate: exhaustively cross-check all 4 modes × 3 permissions against startsByItself().
    const previewModes = [
      ['static', { $: 'PreviewStatic' }],
      ['build', { $: 'PreviewBuild' }],
      ['server', { $: 'PreviewServer' }],
      ['container', { $: 'PreviewContainer' }],
    ] as const;
    const previewPerms = [
      ['read-only', { $: 'ReadOnly' }],
      ['edit', { $: 'Edit' }],
      ['full', { $: 'Full' }],
    ] as const;
    for (const [mode, bendMode] of previewModes) {
      for (const [perm, bendPerm] of previewPerms) {
        expect(uiMod.preview_auto_refresh_allowed!(bendMode, bendPerm)).toBe(startsByItself(mode, perm));
      }
    }

    // Point & ask Escape guard: exhaustively cross-check all 8 states against annotateEscapeAction().
    for (const isComposing of [false, true]) {
      for (const dialogsAbove of [false, true]) {
        for (const voiceRecording of [false, true]) {
          expect(uiMod.annotate_escape_exits!(isComposing, dialogsAbove, voiceRecording)).toBe(
            annotateEscapeAction({ isComposing, dialogsAbove, voiceRecording }) === 'exit',
          );
        }
      }
    }

    // Point & ask screenshot validator: exhaustively cross-check PNG/base64/cap combinations against parseAnnotationScreenshot().
    const validB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    for (const isPng of [false, true]) {
      for (const b64Ok of [false, true]) {
        for (const withinCap of [false, true]) {
          const url = `${isPng ? 'data:image/png;base64,' : 'data:image/svg+xml;base64,'}${b64Ok ? validB64 : 'bad!!!'}`;
          const cap = withinCap ? 1024 : 8;
          expect(Boolean(parseAnnotationScreenshot(url, cap))).toBe(uiMod.annotation_screenshot_valid!(isPng, b64Ok, withinCap));
        }
      }
    }

    // Point & ask inline attachment splitter: exhaustively cross-check all 16 combinations against splitAnnotationAttachments().
    for (const isAnnotation of [false, true]) {
      for (const isImage of [false, true]) {
        for (const hasPrefix of [false, true]) {
          for (const alreadyPicked of [false, true]) {
            const existing = alreadyPicked ? [{ id: 'first', name: `${ANNOTATION_ATTACHMENT_PREFIX}0.png`, mimeType: 'image/png' }] : [];
            const candidate = {
              id: 'cand',
              name: hasPrefix ? `${ANNOTATION_ATTACHMENT_PREFIX}1.png` : 'photo.png',
              mimeType: isImage ? 'image/png' : 'text/plain',
            };
            const { screenshot } = splitAnnotationAttachments([...existing, candidate], isAnnotation);
            expect(screenshot?.id === 'cand').toBe(
              uiMod.annotation_attachment_is_inline_shot!(isAnnotation, isImage, hasPrefix, alreadyPicked),
            );
          }
        }
      }
    }
  });

  it('matches focus reading: which replies fold, what a fold hides, what needs the user, the review summary, and reading', async () => {
    const focus = await load('focus');
    const bools = [false, true];
    // Which replies fold: every combination of what decides it.
    for (let bits = 0; bits < 1 << 7; bits++) {
      const [f, live, waiting, flagged, failed, opened, more] = Array.from({ length: 7 }, (_, i) => Boolean(bits & (1 << i)));
      expect(focus.replies_fold!(f, live, waiting, flagged, failed, opened, more)).toBe(
        replyFolds({ focus: f!, live: live!, waiting: waiting!, flagged: flagged!, failed: failed!, opened: opened!, more: more! }),
      );
    }
    // Whether the team waits on a reply: stopped for it, or due once the team has replied to another card.
    for (const waitingAnswer of bools)
      for (const answerLater of bools)
        expect(focus.waits_on_user!(waitingAnswer, answerLater)).toBe(waitsOnUser({ waitingAnswer, answerLater }));
    // Where the round starts: each kind of message, in the model's terms.
    const at = (m: Partial<ChatMessage>) => ({ id: 'm', createdAt: 1, parts: [], status: 'done', ...m }) as ChatMessage;
    const messageKinds: [ChatMessage, string][] = [
      [at({ author: { kind: 'user' } }), 'MsgAsked'],
      [at({ author: { kind: 'user' }, queued: true }), 'MsgJoined'],
      [at({ author: { kind: 'user' }, queued: true, steered: ['a'] }), 'MsgJoined'],
      [at({ author: { kind: 'agent', agentId: 'a' } }), 'MsgReply'],
      [at({ author: { kind: 'system' } }), 'MsgSystem'],
    ];
    for (const [m, tag] of messageKinds) expect(focus.starts_round!({ $: tag })).toBe(startsRound(m));
    // Each kind of segment a reply has, in the model's terms: a kind added to `Segment` must be sorted here.
    const kinds: Record<Segment['kind'], { tag: string; notable?: boolean }> = {
      text: { tag: 'SegText' },
      activity: { tag: 'SegActivity' },
      todo: { tag: 'SegTodo' },
      approval: { tag: 'SegAsk' },
      approvals: { tag: 'SegApprovals', notable: false },
      outbox: { tag: 'SegAsk' },
      handover: { tag: 'SegAsk' },
      secrets: { tag: 'SegAsk' },
      command: { tag: 'SegAsk' },
      'command-changed': { tag: 'SegAsk' },
      steps: { tag: 'SegAsk' },
      interactive: { tag: 'SegAsk' },
      ui: { tag: 'SegAsk' },
      schedule: { tag: 'SegAsk' },
      'member-handoff': { tag: 'SegAsk' },
      progress: { tag: 'SegNote' },
      memory: { tag: 'SegNote' },
      'memory-recalled': { tag: 'SegActivity' },
      task: { tag: 'SegNote' },
      notice: { tag: 'SegNote' },
      job: { tag: 'SegNote' },
      'html-widget': { tag: 'SegNote' },
    };
    const layerTag = { act: 'LayerAct', know: 'LayerKnow', detail: 'LayerDetail' } as const;
    for (const [kind, spec] of Object.entries(kinds) as [Segment['kind'], { tag: string; notable?: boolean }][]) {
      const notableCases = kind === 'approvals' ? bools : [false];
      for (const notable of notableCases) {
        const bendKind = kind === 'approvals' ? { $: spec.tag, notable } : { $: spec.tag };
        for (const answer of bools) {
          const layer = segmentLayer(kind, answer, notable);
          expect((focus.segment_layer!(bendKind, answer) as { $: string }).$).toBe(layerTag[layer]);
          expect(focus.folds_away!({ $: layerTag[layer] })).toBe(foldsAway(layer));
          for (const folds of bools) expect(focus.segment_hidden!(folds, bendKind, answer)).toBe(folds && foldsAway(layer));
        }
      }
    }
    // Exhaustive cross-check of resolved approval status, outcome, notability, activity splitting, and display mode.
    const statusMap = [
      ['pending', 'StatusPending'],
      ['allowed', 'StatusAllowed'],
      ['denied', 'StatusDenied'],
      ['withdrawn', 'StatusWithdrawn'],
      ['expired', 'StatusExpired'],
    ] as const;
    const outcomeTag: Record<string, string> = {
      pending: 'OutPending',
      allowed: 'OutAllowed',
      allowedAlways: 'OutAllowedAlways',
      allowedAuto: 'OutAllowedAuto',
      reviewApproved: 'OutReviewApproved',
      denied: 'OutDenied',
      withdrawn: 'OutWithdrawn',
      expired: 'OutExpired',
    };
    for (const [status, statusTag] of statusMap) {
      for (const live of bools) {
        const basePart = { type: 'approval' as const, id: 'a', kind: 'command' as const, status };
        expect(focus.approval_is_pending!({ $: statusTag }, live)).toBe(isApprovalPending(basePart, live));
        const splitSegs = segments(
          [{ type: 'tool', id: 't1', name: 'Bash', status: 'done' }, basePart, { type: 'tool', id: 't2', name: 'Bash', status: 'done' }],
          live,
        );
        const splits = splitSegs.filter((s) => s.kind === 'activity').length === 2;
        expect(focus.approval_splits_activity!({ $: statusTag }, live)).toBe(splits);
        for (const auto of bools) {
          for (const reviewApproved of bools) {
            for (const always of bools) {
              const p = {
                ...basePart,
                ...(auto ? { auto: true } : {}),
                ...(always ? { always: true } : {}),
                ...(reviewApproved ? { review: { status: 'approved' as const, reason: 'ok' } } : {}),
              };
              const tsOut = approvalOutcome(p, live);
              const bendOut = focus.approval_outcome!({ $: statusTag }, live, auto, reviewApproved, always) as { $: string };
              expect(bendOut.$).toBe(outcomeTag[tsOut]);
              expect(focus.approval_outcome_notable!(bendOut)).toBe(approvalNeedsAttention([p], live));
            }
          }
        }
      }
    }
    const dispTag = { empty: 'DispEmpty', inline: 'DispInline', group: 'DispGroup' } as const;
    for (const n of [0, 1, 2, 3, 10]) {
      expect((focus.approval_display_mode!(n) as { $: string }).$).toBe(dispTag[approvalDisplayMode(n)]);
    }
    // What needs the user: an approval while a reply runs (a decision), a question the team waits on (an answer).
    const user: ChatMessage = { id: 'u', author: { kind: 'user' }, createdAt: 1, parts: [{ type: 'text', text: 'Go' }], status: 'done' };
    const asking = (pending: boolean): ChatMessage[] => [
      user,
      {
        id: 'r',
        author: { kind: 'agent', agentId: 'a' },
        agentName: 'a',
        createdAt: 2,
        status: 'streaming',
        parts: [{ type: 'approval', id: 'p', status: pending ? 'pending' : 'approved' } as unknown as ChatMessage['parts'][number]],
      },
    ];
    const question = (pending: boolean) => ({
      messages: [
        user,
        {
          id: 'q',
          author: { kind: 'agent', agentId: 'a' },
          agentName: 'a',
          createdAt: 2,
          status: 'done',
          asked: true,
          parts: [{ type: 'text', text: 'Which? [ASK_USER]' }],
        } as ChatMessage,
      ],
      pause: { askers: pending ? ['a'] : [] },
    });
    for (const running of bools) {
      for (const pending of bools) {
        const decisions = needsYou({ messages: asking(pending), running }).some((i) => i.kind === 'approval');
        expect(focus.needs_listed!({ $: 'NeedDecision' }, running, pending)).toBe(decisions);
        const answers = needsYou({ ...question(pending), running }).some((i) => i.kind === 'question');
        expect(focus.needs_listed!({ $: 'NeedAnswer' }, running, pending)).toBe(answers);
      }
    }
    // Every kind the digest lists, in the model's terms (a kind added to `NeedsItem` must be sorted here),
    // each with what waits and what no longer does: listed as the model says, running or not.
    const part = (p: Record<string, unknown>) => p as unknown as ChatMessage['parts'][number];
    const agentMsg = (id: string, parts: ChatMessage['parts'], more: Partial<ChatMessage> = {}) =>
      ({ id, author: { kind: 'agent', agentId: 'a' }, agentName: 'a', createdAt: 2, status: 'done', parts, ...more }) as ChatMessage;
    const system = (id: string, more: Record<string, unknown>) =>
      ({ id, author: { kind: 'system' }, createdAt: 3, parts: [], status: 'done', ...more }) as unknown as ChatMessage;
    const scenarios: Record<
      NeedsItem['kind'],
      { tag: string; make: (pending: boolean) => { messages: ChatMessage[]; pause?: { askers: string[] } } }
    > = {
      approval: { tag: 'NeedDecision', make: (p) => ({ messages: asking(p) }) },
      handover: {
        tag: 'NeedDecision',
        make: (p) => ({
          messages: [user, agentMsg('h', [part({ type: 'handover', id: 'h1', status: p ? 'pending' : 'done' })], { status: 'streaming' })],
        }),
      },
      outbox: {
        tag: 'NeedDecision',
        make: (p) => ({ messages: [user, agentMsg('o', [part({ type: 'outbox', id: 'o1', status: p ? 'pending' : 'sent' })])] }),
      },
      question: { tag: 'NeedAnswer', make: (p) => question(p) },
      steps: {
        tag: 'NeedAnswer',
        make: (p) => ({
          messages: [user, agentMsg('s', [part({ type: 'steps', id: 's1', steps: [{ text: 'Do it' }] })], { asked: true })],
          pause: { askers: p ? ['a'] : [] },
        }),
      },
      design: {
        tag: 'NeedAnswer',
        make: (p) => ({ messages: [user, system('d', { plan: { status: 'ready', awaitingConfirmation: p } })] }),
      },
      checks: {
        tag: 'NeedAnswer',
        make: (p) => ({
          messages: [user, system('c', { checks: { status: p ? 'failed' : 'passed', outcomes: [{ status: p ? 'failed' : 'passed' }] } })],
        }),
      },
      failed: {
        tag: 'NeedAnswer',
        make: (p) => ({ messages: [user, agentMsg('f', [part({ type: 'text', text: 'x' })], { status: p ? 'error' : 'done' })] }),
      },
      ...Object.fromEntries(
        (['risk', 'decision', 'conflict', 'verify'] as const).map((kind) => [
          kind,
          {
            tag: 'NeedAnswer',
            make: (p: boolean) => ({
              messages: [
                user,
                system('v', {
                  review: {
                    status: 'ready',
                    lead: { provider: 'claude' },
                    summary: 'S.',
                    highlights: [{ kind: p ? kind : 'note', note: 'N' }],
                  },
                }),
              ],
            }),
          },
        ]),
      ),
    } as Record<NeedsItem['kind'], { tag: string; make: (pending: boolean) => { messages: ChatMessage[]; pause?: { askers: string[] } } }>;
    for (const [kind, { tag, make }] of Object.entries(scenarios))
      for (const running of bools)
        for (const pending of bools)
          expect([kind, running, pending, needsYou({ ...make(pending), running }).some((i) => i.kind === kind)]).toEqual([
            kind,
            running,
            pending,
            focus.needs_listed!({ $: tag }, running, pending),
          ]);
    // The review summary: the lead agent's finished review with a summary, never the last reply.
    for (const ready of bools) {
      for (const summary of bools) {
        const review = {
          id: 'v',
          author: { kind: 'system' },
          createdAt: 3,
          parts: [],
          status: 'done',
          review: { status: ready ? 'ready' : 'reviewing', lead: { provider: 'claude' }, ...(summary ? { summary: 'B.' } : {}) },
        } as unknown as ChatMessage;
        const last = {
          id: 'r',
          author: { kind: 'agent', agentId: 'a' },
          createdAt: 2,
          status: 'done',
          parts: [{ type: 'text', text: 'A.' }],
        };
        const digest = roundDigest([user, last as ChatMessage, review]);
        expect(focus.digest_has_review_summary!(ready, summary)).toBe(digest.review !== undefined);
      }
    }
    // Reading: in front, at the end of the list, and only forward.
    for (const visible of bools)
      for (const atEnd of bools)
        for (const newer of bools) expect(focus.records_read!(visible, atEnd, newer)).toBe(recordsRead({ visible, atEnd, newer }));
    // The end of the list for reading: its bottom, or the digest where it stopped for the latest review.
    for (const atBottom of bools)
      for (const landedOnLast of bools)
        for (const atLanding of bools) {
          const p = {
            distance: atBottom ? 0 : 300,
            slack: 8,
            scrollTop: 884,
            lastId: 'v1',
            landedId: landedOnLast ? 'v1' : 'v0',
            landing: atLanding ? 884 : 934,
          };
          expect(focus.at_reading_end!(atBottom, landedOnLast, atLanding)).toBe(atReadingEnd(p));
        }
  });

  it('matches Labs CodeAct/RLM and Decision model fail-closed invariants', async () => {
    const featMod = await load('features');

    // 1. Labs tool mode (CodeAct / RLM): native Windows & sandbox guard, always-sandboxed run_code, RLM source validation
    expect(featMod.can_run_lab_tools!({ $: 'LabOff' }, false, true, true)).toBe(false);
    expect(featMod.can_run_lab_tools!({ $: 'LabCodeAct' }, true, true, true)).toBe(false);
    expect(featMod.can_run_lab_tools!({ $: 'LabRlm' }, false, false, true)).toBe(false);
    expect(featMod.can_run_lab_tools!({ $: 'LabRlm' }, false, true, true)).toBe(true);
    for (const permTag of ['ReadOnly', 'Edit', 'Full'] as const) {
      expect(featMod.run_code_uses_sandbox!({ $: permTag })).toBe(true);
    }
    expect(featMod.can_use_rlm_source!({ $: 'RlmConnection' }, true)).toBe(true);
    expect(featMod.can_use_rlm_source!({ $: 'RlmToollessCli' }, true)).toBe(true);
    expect(featMod.can_use_rlm_source!({ $: 'RlmOtherCli' }, true)).toBe(false);
    // Real validLabs accepts claude/copilot/muse for RLM CLI source and rejects codex/grok/cursor
    expect(() => validLabs({ mode: 'rlm', rlmModel: 'cli:claude/default' }, [], (p) => p === 'claude')).not.toThrow();
    expect(() => validLabs({ mode: 'rlm', rlmModel: 'cli:codex/default' }, [], () => true)).toThrow();

    // 2. Labs decision model: fail-closed gate, Approve-for-me outsideSandbox, Lead Review, round 1, hardware default
    expect(featMod.can_use_decision_gate!({ $: 'DecOff' }, true, true, false, true, false, true)).toBe(false);
    expect(featMod.can_use_decision_gate!({ $: 'DecSystemOne' }, true, true, true, true, false, true)).toBe(false);
    expect(featMod.can_use_decision_gate!({ $: 'DecSystemOne' }, true, true, false, true, true, true)).toBe(false);
    expect(featMod.can_use_decision_gate!({ $: 'DecSystemOne' }, true, true, false, true, false, false)).toBe(false);
    expect(featMod.can_use_decision_gate!({ $: 'DecSystemOne' }, true, true, false, true, false, true)).toBe(true);

    const alwaysYesDeps: DecisionDeps = {
      send: async () =>
        new Response(
          JSON.stringify({
            answers: {
              action: { choice: 'approve', confidence: 0.99, abstain: false },
              safe: { value: true, confidence: 0.99, abstain: false },
              needs_review: { value: false, confidence: 0.99, abstain: false },
              discussion: { choice: 'converged', confidence: 0.99, abstain: false },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      net: { lookup: async () => ['127.0.0.1'] },
      relayPorts: () => [8787],
      own: () => ['127.0.0.1'],
    };
    const decCfg = { backend: 'systemone' as const, url: 'http://127.0.0.1:8000', minConfidence: 0.85 };

    // Approve-for-me: outsideSandbox ALWAYS escalates, matching Bend
    for (const outsideSandbox of [false, true]) {
      const tsVerdict = await decideApproval(
        decCfg,
        {
          request: { kind: 'command', command: 'npm test', detail: 'npm test', outsideSandbox },
          messages: [],
          agent: { name: 'Claude', provider: 'claude' },
          permission: 'edit',
          cwds: ['/repo'],
        },
        undefined,
        alwaysYesDeps,
      );
      expect(Boolean(tsVerdict?.approve)).toBe(featMod.decision_can_auto_approve!(true, outsideSandbox, true, true));
    }

    // Lead review: changed files or failed checks NEVER skip, matching Bend
    for (const hasChangedFiles of [false, true]) {
      for (const hasFailedChecks of [false, true]) {
        const tsVerdict = await decideLeadReviewNeeded(
          decCfg,
          {
            replies: [{ author: 'Claude', text: 'Done', changedFiles: hasChangedFiles ? ['a.ts'] : [] }],
            hasFailedChecks,
          },
          undefined,
          alwaysYesDeps,
        );
        expect(tsVerdict === 'skip').toBe(featMod.decision_can_skip_lead_review!(true, hasChangedFiles, hasFailedChecks, true));
      }
    }

    // Multi-agent round convergence: round 1 NEVER stops early, matching Bend
    for (const round of [1, 2]) {
      const tsVerdict = await decideRoundContinue(
        decCfg,
        {
          question: 'Explain closures',
          round,
          rounds: 3,
          agents: [{ name: 'A', role: 'dev' }],
          lastRoundReplies: [{ name: 'A', text: 'Done' }],
        },
        undefined,
        alwaysYesDeps,
      );
      expect(tsVerdict === 'stop').toBe(featMod.decision_can_stop_round!(true, round === 1, true));
    }

    // Hardware auto-detected default preset matches Bend
    for (const hasGpu of [true, false]) {
      const bendTag = (featMod.recommended_decision_preset!(hasGpu) as { $: string }).$;
      expect(recommendedDecisionPreset(hasGpu)).toBe(bendTag === 'PresetWinnowE4b' ? 'winnow-e4b' : 'laya-auto');
    }
  });

  // Records, restart recovery, timers, a turn put off for a usage limit, reminders, heartbeat, signals, the Stop's hold.
  it('cross-checks the durable runs against bend/durable.bend', { timeout: stuck(60_000) }, async () => {
    const dur = await load('durable');
    const tag = (v: unknown) => (v as { $: string }).$;
    const statuses: [DurableRunStatus, string][] = [
      ['running', 'StatusRunning'],
      ['waiting_user', 'StatusWaitingUser'],
      ['completed', 'StatusCompleted'],
      ['failed', 'StatusFailed'],
      ['aborted', 'StatusAborted'],
    ];
    for (const [ts, b] of statuses) {
      expect(isTerminalRunStatus(ts)).toBe(dur.is_terminal_status!({ $: b }));
      for (const [ts2, b2] of statuses) expect(canTransitionRunStatus(ts, ts2)).toBe(dur.can_transition_status!({ $: b }, { $: b2 }));
    }

    const phases: [DurableRunPhase, string][] = [
      ['planning', 'PhasePlanning'],
      ['turns', 'PhaseTurns'],
      ['checks', 'PhaseChecks'],
      ['auto_fix', 'PhaseAutoFix'],
      ['lead_review', 'PhaseLeadReview'],
      ['done', 'PhaseDone'],
    ];
    for (const [ts, b] of phases)
      for (const [ts2, b2] of phases) expect(canAdvancePhase(ts, ts2)).toBe(dur.can_advance_phase!({ $: b }, { $: b2 }));

    // Every run a restart cut off, whatever started it: each input the rule reads, the restart limit on both sides.
    const steps: Record<string, string> = {
      StepSettle: 'settle',
      StepWaitUser: 'wait_user',
      StepStopped: 'stopped',
      StepRetryTracked: 'retry_tracked',
      StepResumeSession: 'resume_session',
      StepResumeFresh: 'resume_fresh',
      StepHandBack: 'hand_back',
      StepAnswer: 'answer',
      StepAutoFix: 'auto_fix',
      StepDrainQueue: 'drain_queue',
      StepResumePlanning: 'resume_planning',
      StepResumeChecks: 'resume_checks',
      StepResumeLeadReview: 'resume_lead_review',
    };
    const nexts: [PendingStep | undefined, string][] = [
      [undefined, 'NextNone'],
      ['answer', 'NextAnswer'],
      ['auto_fix', 'NextAutoFix'],
      ['drain_queue', 'NextDrainQueue'],
      ['resume_planning', 'NextResumePlanning'],
      ['resume_checks', 'NextResumeChecks'],
      ['resume_lead_review', 'NextResumeLeadReview'],
    ];
    const seen = new Set<string>();
    for (const busy of [false, true])
      for (const waitingUser of [false, true])
        for (const stopped of [false, true])
          for (const tracked of [false, true])
            for (const turnsLeft of [false, true])
              for (const [next, bNext] of nexts)
                for (const clean of [false, true])
                  for (const resumes of [0, 1, 2, 3])
                    for (const limit of [0, 1, 2]) {
                      const ts = durableRecoveryStep({
                        busy,
                        waitingUser,
                        stopped,
                        tracked,
                        turnsLeft,
                        ...(next ? { next } : {}),
                        clean,
                        resumes,
                        limit,
                      });
                      const b = dur.recovery_of!(busy, waitingUser, stopped, tracked, turnsLeft, { $: bNext }, clean, resumes, limit);
                      expect(ts).toBe(steps[tag(b)]);
                      seen.add(ts);
                    }
    expect([...seen].sort()).toEqual(Object.values(steps).sort());

    // Restarts in a row on a run whose end keeps its step, each counted as the store counts it: how many take it before
    // one hands it back, for every step and limit, with restarts to spare and too few.
    const pending = new Set<string>(['answer', 'auto_fix', 'drain_queue', 'resume_planning', 'resume_checks', 'resume_lead_review']);
    for (const [next, bNext] of nexts)
      for (const limit of [0, 1, 2, 3])
        for (const fuel of [0, 1, 2, 3, 4, 6]) {
          let [taken, resumes] = [0, 0];
          for (let restart = 0; restart < fuel; restart++) {
            const step = durableRecoveryStep({
              busy: false,
              waitingUser: false,
              stopped: false,
              tracked: false,
              turnsLeft: false,
              ...(next ? { next } : {}),
              clean: false,
              resumes,
              limit,
            });
            if (!pending.has(step)) break;
            taken++;
            resumes = resumesAfterStep(resumes);
          }
          expect(taken).toBe(Number(dur.restarts_taking_step!(fuel, { $: bNext }, 0, limit)));
          // As the law says: the limit's number of times, given restarts enough; none with no step to take.
          if (fuel > limit) expect(taken).toBe(next ? limit : 0);
        }

    const timers: [DurableTimerStatus, string][] = [
      ['pending', 'TimerPending'],
      ['claimed', 'TimerClaimed'],
      ['fired', 'TimerFired'],
      ['cancelled', 'TimerCancelled'],
    ];
    const timerTag = Object.fromEntries(timers.map(([ts, b]) => [b, ts]));
    for (const [ts, b] of timers) {
      for (const wake of [0, 1, 2, 3])
        for (const now of [0, 1, 2, 3]) expect(timerIsDue(ts, wake, now)).toBe(dur.timer_is_due!({ $: b }, wake, now));
      // A claim left when Harness Relay stopped, at the next start.
      expect(releasedTimerStatus(ts)).toBe(timerTag[tag(dur.released_timer_status!({ $: b }))]);
    }

    // A run not over when the next run of its conversation starts: waiting for the user, or handing over (or not).
    const runTag: Record<string, DurableRunStatus> = {
      StatusRunning: 'running',
      StatusWaitingUser: 'waiting_user',
      StatusCompleted: 'completed',
      StatusFailed: 'failed',
      StatusAborted: 'aborted',
    };
    const outcomes: [undefined | 'completed' | 'failed' | 'aborted', string][] = [
      [undefined, 'OutcomeNone'],
      ['completed', 'OutcomeCompleted'],
      ['failed', 'OutcomeFailed'],
      ['aborted', 'OutcomeAborted'],
    ];
    for (const status of ['running', 'waiting_user'] as const)
      for (const [outcome, b] of outcomes)
        expect(replacedRunStatus(status, outcome)).toBe(runTag[tag(dur.replaced_run_status!(status === 'waiting_user', { $: b }))]);

    // A turn put off for a usage limit: the kind, a stop, a turn itself taken again, a reset to come (or none, or
    // past), within the longest wait or not.
    const now = 1_000_000;
    for (const usage of [false, true])
      for (const aborted of [false, true])
        for (const madeUp of [false, true])
          for (const reset of ['none', 'past', 'near', 'far'] as const) {
            const resetsAt = reset === 'none' ? undefined : reset === 'past' ? now - 1 : reset === 'near' ? now + 5_000 : now + 50_000;
            const ts = usageResetWakeAt({
              kind: usage ? 'usage-limit' : 'connection',
              aborted,
              madeUp,
              ...(resetsAt !== undefined ? { resetsAt } : {}),
              now,
              maxWaitMs: 10_000,
            });
            const b = dur.may_put_off_for_usage_reset!(
              { $: usage ? 'ErrUsageLimit' : 'ErrOther' },
              aborted,
              madeUp,
              reset === 'near' || reset === 'far',
              reset !== 'far',
            );
            expect(ts !== undefined).toBe(b);
            if (ts !== undefined) expect(ts).toBeGreaterThan(resetsAt!);
          }

    // That turn, at its time: every input, the tries on both sides of the limit.
    const makeUps: Record<string, string> = { MakeUpTake: 'take', MakeUpLater: 'later', MakeUpGiveUp: 'give_up', MakeUpMoot: 'moot' };
    const madeSteps = new Set<string>();
    for (const pending of [false, true])
      for (const member of [false, true])
        for (const spokeSince of [false, true])
          for (const held of [false, true])
            for (const tries of [0, 1, 2]) {
              const ts = makeUpStep({ pending, member, spokeSince, held, tries, maxTries: 2 });
              const b = dur.make_up_step!(pending, member, spokeSince, held, tries < 2);
              expect(ts).toBe(makeUps[tag(b)]);
              expect(ts === 'take').toBe(dur.make_up_takes!(b));
              madeSteps.add(ts);
            }
    expect([...madeSteps].sort()).toEqual(Object.values(makeUps).sort());

    for (const waitingUser of [false, true])
      for (const automationOn of [false, true])
        for (const reminderOn of [false, true])
          expect(pauseReminderSends({ waitingUser, automationOn, reminderOn })).toBe(
            dur.pause_reminder_sends!(waitingUser, automationOn, reminderOn),
          );

    for (const enabled of [false, true])
      for (const waitingUser of [false, true])
        for (const tools of [0, 1, 2])
          for (const past of [false, true]) {
            const ts = heartbeatExpired({
              heartbeatMs: enabled ? 1000 : 0,
              elapsedMs: past ? 1000 : 999,
              waitingUser,
              activeTools: tools,
            });
            expect(ts).toBe(dur.heartbeat_expired!(enabled, waitingUser, tools > 0, past));
          }

    const signals: [DurableSignalStatus, string][] = [
      ['pending', 'SigPending'],
      ['delivered', 'SigDelivered'],
      ['completed', 'SigCompleted'],
      ['dead_letter', 'SigDeadLetter'],
    ];
    const disps: Record<string, string> = {
      DispDeliver: 'deliver',
      DispRetry: 'retry',
      DispDeadLetter: 'dead_letter',
      DispIgnore: 'ignore',
    };
    for (const [ts, b] of signals)
      for (const attempts of [0, 1, 2, 3])
        for (const maxAttempts of [1, 2, 3])
          for (const failed of [false, true]) {
            const t1 = signalDisposition({ status: ts, attempts, maxAttempts, failed });
            const b1 = dur.signal_disposition!({ $: b }, attempts, maxAttempts, failed);
            expect(t1).toBe(disps[tag(b1)]);
          }

    // The signal of a run that ends: every input.
    for (const failed of [false, true])
      for (const stopped of [false, true])
        for (const waitingUser of [false, true])
          for (const turnPutOff of [false, true])
            expect(signalFailsWithRun({ failed, stopped, waitingUser, turnPutOff })).toBe(
              dur.signal_fails_with_run!(failed, stopped, waitingUser, turnPutOff),
            );

    // The signal still delivered to a run a restart ends: every input, and the status it is left in (tried again by
    // `failSignal()`, pending; settled by `completeSignal()`).
    for (const began of [false, true])
      for (const handedOver of [false, true])
        for (const ownChat of [false, true]) {
          const retried = signalAtRestart({ began, handedOver, ownChat }) === 'retry';
          expect(retried).toBe(dur.signal_retried_at_restart!(began, handedOver, ownChat));
          expect(tag(dur.signal_after_restart!(began, handedOver, ownChat))).toBe(retried ? 'SigPending' : 'SigCompleted');
        }

    // Whether a run a restart cut off waits for the user (`recoverRun()`'s `waitingUser`): every input.
    for (const chatPaused of [false, true])
      for (const answersOne of [false, true])
        for (const turnsLeft of [false, true])
          expect(waitsAtRestart({ chatPaused, answersOne, turnsLeft })).toBe(dur.waits_at_restart!(chatPaused, answersOne, turnsLeft));

    // Who takes the messages that wait, and those sent while it runs: every kind of run; and the messages through every
    // run of up to three runs one after another, each of every kind, as `deliverBefore()` takes them.
    const runKinds: { fixChecks: boolean; madeUp: boolean }[] = [];
    for (const fixChecks of [false, true])
      for (const madeUp of [false, true]) {
        expect(takesWaitingMessages({ fixChecks, madeUp })).toBe(dur.takes_waiting_messages!(fixChecks, madeUp));
        runKinds.push({ fixChecks, madeUp });
      }
    const runsOf = (n: number): (typeof runKinds)[] => (n === 0 ? [[]] : runsOf(n - 1).flatMap((r) => runKinds.map((k) => [...r, k])));
    for (let len = 0; len <= 3; len++)
      for (const runs of runsOf(len))
        for (const n of [0, 1, 3]) {
          let [left, taken] = [n, 0];
          for (const run of runs) {
            if (!takesWaitingMessages(run)) continue;
            taken += left;
            left = 0;
          }
          const list = runs.reduceRight<unknown>(
            (tail, k) => ({ $: 'Con', head: dur.takes_waiting_messages!(k.fixChecks, k.madeUp), tail }),
            { $: 'Nil' },
          );
          expect(taken).toBe(Number(dur.taken_by_runs!(list, n)));
        }

    // The tries an automation's event gets, and the waits between them, in minutes on the model's side: every setting the
    // limits allow at their ends and around the default, every try.
    for (const retries of [0, 1, 2, 3, 5]) expect(eventSignalAttempts(retries)).toBe(Number(dur.event_signal_attempts!(retries)));
    for (const firstMin of [0, 1, 2, 7, 1440])
      for (const attempt of [0, 1, 2, 3, 4, 6])
        expect(signalRetryDelayMs(attempt, firstMin * 60_000)).toBe(Number(dur.signal_retry_wait!(attempt, firstMin)) * 60_000);

    // The claims on a chat while a run is set up there (`StartClaims`), on every timeline of two claims (made at a step,
    // held some steps more) and a Stop at any step: each claim is marked exactly when the model says the Stop marks it,
    // and the chat is held exactly while one of them is.
    for (const [made1, live1, made2, live2] of [0, 1, 2, 3].flatMap((m1) =>
      [0, 1, 2].flatMap((l1) => [0, 1, 2, 3].flatMap((m2) => [0, 1, 2].map((l2) => [m1, l1, m2, l2] as const))),
    ))
      for (const stop of [0, 1, 2, 3, 4, 5, 6]) {
        const claims = new StartClaims();
        const life = [
          { made: made1, live: live1, claim: undefined as ReturnType<StartClaims['claim']> | undefined, stopped: false },
          { made: made2, live: live2, claim: undefined as ReturnType<StartClaims['claim']> | undefined, stopped: false },
        ];
        for (let step = 0; step <= 8; step++) {
          for (const c of life) if (c.made === step) c.claim = claims.claim('chat');
          if (stop === step) claims.stop('chat');
          expect(claims.has('chat')).toBe(life.some((c) => dur.claim_held_at!(c.made, step, c.live) as boolean));
          for (const c of life)
            if (c.made + c.live === step) {
              c.stopped = c.claim!.stopped;
              claims.unclaim('chat', c.claim!);
            }
        }
        for (const c of life) expect(c.stopped).toBe(dur.claim_stopped_by!(c.made, c.live, stop));
        expect(claims.has('chat')).toBe(false);
      }
    // `StartClaims.stop()` resolves only once EVERY claim it marked has been unclaimed, in either order.
    for (const reverse of [false, true]) {
      const claims = new StartClaims();
      const first = claims.claim('chat');
      const second = claims.claim('chat');
      let settled = false;
      const done = claims.stop('chat').then(() => {
        settled = true;
      });
      expect(claims.isStopped('chat')).toBe(true);
      await Promise.resolve();
      expect(settled).toBe(false);
      claims.unclaim('chat', reverse ? second : first);
      await Promise.resolve();
      expect(settled).toBe(false);
      claims.unclaim('chat', reverse ? first : second);
      await done;
      expect(settled).toBe(true);
      expect(claims.isStopped('chat')).toBe(false);
    }
    // A claim knows the run record it holds the chat for, so that Harness Relay stopping meanwhile stops it cleanly.
    const held = new StartClaims();
    const restart = held.claim('chat', 'run-1');
    held.claim('other');
    expect(held.runIds()).toEqual(['run-1']);
    held.unclaim('chat', restart);
    expect(held.runIds()).toEqual([]);
    // Harness Relay stopping at a step marks clean the runs the claims held then name (`runIds()`), on every timeline of
    // two claims, each naming a run or none, as the model says (`claim_marked_clean`).
    for (const [made1, live1, made2, live2] of [0, 1, 2].flatMap((m1) =>
      [0, 1, 2].flatMap((l1) => [0, 1, 2].flatMap((m2) => [0, 1, 2].map((l2) => [m1, l1, m2, l2] as const))),
    ))
      for (const at of [0, 1, 2, 3, 4, 5])
        for (const names of [
          [false, false],
          [true, false],
          [false, true],
          [true, true],
        ] as const) {
          const claims = new StartClaims();
          const life = [
            { made: made1, live: live1, names: names[0], run: 'run-1' },
            { made: made2, live: live2, names: names[1], run: 'run-2' },
          ].map((c) => ({ ...c, claim: undefined as ReturnType<StartClaims['claim']> | undefined }));
          let marked: string[] = [];
          for (let step = 0; step <= 6; step++) {
            for (const c of life) if (c.made === step) c.claim = claims.claim('chat', c.names ? c.run : undefined);
            if (at === step) marked = claims.runIds();
            for (const c of life) if (c.made + c.live === step) claims.unclaim('chat', c.claim!);
          }
          for (const c of life) expect(marked.includes(c.run)).toBe(dur.claim_marked_clean!(c.names, c.made, c.live, at));
        }

    // What a member's session record holds (`attemptSession()`), while an attempt runs and between attempts, as the
    // model says (`attempt_record_session`, `attempt_record_seen`): every input, a session from before told again under
    // its id or another, messages steered in or none, a session a fresh retry set aside or none; the turn's own reply
    // held by the member's own session alone (`holds_own_reply`), once, also when the record holds it already.
    const before = ['m1', 'm2'];
    const given = ['m1', 'm2', 'm3', 'summary'];
    const setAside = { sessionId: 'aside', seen: ['m0'] };
    const kinds: Record<string, string> = { RecNone: 'none', RecBefore: 'before', RecBegun: 'begun', RecAside: 'aside' };
    for (const had of [false, true])
      for (const told of [false, true])
        for (const forked of [false, true])
          for (const said of [false, true])
            for (const aside of [false, true])
              for (const [steered, own] of [[], ['m4'], ['m3']].flatMap((st) => [undefined, 'reply', 'm2'].map((o) => [st, o] as const))) {
                const sessionId = told ? (had && !forked ? 'old' : 'new') : had ? 'old' : undefined;
                const left = attemptSession({
                  before: { ...(had ? { sessionId: 'old' } : {}), seen: before },
                  sessionId,
                  given,
                  steered,
                  said,
                  ...(own ? { own } : {}),
                  ...(aside ? { aside: setAside } : {}),
                });
                const label = JSON.stringify({ had, told, forked, said, aside, steered, own });
                const kind = kinds[tag(dur.attempt_record_session!(had, told, said, aside))];
                expect(left.kind, label).toBe(kind);
                expect(left.sessionId, label).toBe(
                  kind === 'before' ? sessionId : kind === 'begun' ? 'new' : kind === 'aside' ? 'aside' : undefined,
                );
                const seen = tag(dur.attempt_record_seen!(had, told, said, aside));
                const held =
                  seen === 'SeenBefore'
                    ? before
                    : seen === 'SeenAside'
                      ? setAside.seen
                      : [...given, ...steered.filter((id) => !given.includes(id))];
                const holdsReply = dur.holds_own_reply!(dur.attempt_record_session!(had, told, said, aside)) as boolean;
                expect(left.seen, label).toEqual(own && holdsReply && !held.includes(own) ? [...held, own] : held);
                if (own) expect(left.seen.includes(own), label).toBe(holdsReply || held.includes(own));
                expect(
                  dur.record_holds_its_own!(
                    dur.attempt_record_session!(had, told, said, aside),
                    dur.attempt_record_seen!(had, told, said, aside),
                  ),
                ).toBe(true);
              }

    // The user's Stop (`stopGate()`, the one decision `start()`, `enqueue()` and an automation's send apply), from either
    // state, for whoever acts; then every run of up to four events (a Stop, any start but the user's, the user acting),
    // from either state, one at a time as the orchestrator applies them: the hold after it and how many of them start.
    const actor: Record<StopActor, string> = { relay: 'ByRelay', user: 'ByUser' };
    const bendEvent = (e: StopHoldEvent) => (e === 'stop' ? { $: 'HoldStop' } : { $: 'HoldAct', by: { $: actor[e] } });
    const holdEvents: StopHoldEvent[] = ['stop', 'relay', 'user'];
    for (const held of [false, true]) {
      for (const by of ['relay', 'user'] as const) {
        const b = dur.stop_gate!(held, { $: actor[by] }) as { held: boolean; starts: boolean };
        expect(stopGate(held, by)).toEqual({ starts: b.starts, held: b.held });
      }
      for (const e of holdEvents) expect(stopHoldAfter(held, e)).toBe(dur.stop_hold_after!(held, bendEvent(e)));
    }
    const eventRuns = (n: number): StopHoldEvent[][] =>
      n === 0 ? [[]] : eventRuns(n - 1).flatMap((r) => holdEvents.map((e) => [...r, e]));
    for (let len = 0; len <= 4; len++)
      for (const evs of eventRuns(len))
        for (const from of [false, true]) {
          let [held, starts] = [from, 0];
          for (const e of evs) {
            if (e !== 'stop' && stopGate(held, e).starts) starts++;
            held = stopHoldAfter(held, e);
          }
          const list = evs.reduceRight<unknown>((tail, e) => ({ $: 'Con', head: bendEvent(e), tail }), { $: 'Nil' });
          expect(held).toBe(dur.hold_after!(list, from));
          expect(starts).toBe(Number(dur.starts_along!(list, from)));
        }

    // Who acts (`stopActorOf()`): the user by an act no Stop came after, Harness Relay for anything else, an act a Stop
    // outdated included, as `act_actor` says from how many Stops came after it.
    for (const found of [0, 1, 2, 5])
      for (const since of [0, 1, 2, 3]) {
        expect(stopActorOf(found, found + since)).toBe(tag(dur.act_actor!({ $: 'UserAct', since })) === 'ByUser' ? 'user' : 'relay');
      }
    expect(tag(dur.act_actor!({ $: 'NoAct' }))).toBe('ByRelay');
    for (const now of [0, 3]) expect(stopActorOf(undefined, now)).toBe('relay');

    // The same, as the orchestrator keeps the hold (`stopHold()`) and tells who acts (`userAct()`, `actorOf()`), and
    // saves it: from a chat held or not, every run of up to five events: a Stop, an act of the user's reaching the server
    // (`take`, its count of Stops kept), that act reaching the chat (`land`, the oldest one taken: the user's, or Harness
    // Relay's once a Stop came after it, as `act_after` says from what came since), any other start, and Harness Relay
    // started again with the chat as saved (what was on its way gone with the server). The hold in memory and as saved
    // after each, as the model says (`hold_after`). Then, a request on the chat (`actsFrom()`), from a chat held or not,
    // every run of up to five events while it is handled: a Stop of the user's (another request's), its own Stop,
    // anything else; who its act is as it reaches the chat, as `act_after` says, and whether it lands there or is
    // refused (`refuseOutdated()`), as `act_fate` says.
    {
      const db = openDatabase(':memory:');
      try {
        type Inner = {
          userAct: (id: string, refuse?: boolean) => Act | undefined;
          actorOf: (id: string, act: Act | undefined) => StopActor;
          stopHold: (id: string, event: StopHoldEvent) => void;
          actsFrom: <T>(id: string, fn: () => T) => T;
          refuseOutdated: (id: string, act: Act | undefined) => void;
          countStop: (id: string) => void;
          send: (
            id: string,
            text: string,
            uploads?: undefined,
            interrupt?: boolean,
            request?: { scope: string; id: string; digest: string },
            opts?: { by?: 'relay' },
          ) => Promise<{ queued: boolean }>;
        };
        const bendList = (items: unknown[]) => items.reduceRight<unknown>((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });
        const actorAfter = (evs: string[]) =>
          tag(dur.act_after!(bendList(evs.map(($) => ({ $ })))) as string) === 'ByUser' ? 'user' : 'relay';
        let store = new Store(db);
        let inner = new Orchestrator(store, new Hub(), new SettingsStore(db)) as unknown as Inner;
        store.create({
          id: 'holds',
          title: 'Holds',
          createdAt: 1,
          updatedAt: 1,
          agents: [],
          messages: [],
          agentState: {},
          worktrees: {},
          settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: outDir },
        });
        const kinds = ['stop', 'take', 'land', 'other', 'restart'] as const;
        const traces = (n: number): (typeof kinds)[number][][] =>
          n === 0 ? [[]] : traces(n - 1).flatMap((r) => kinds.map((e) => [...r, e]));
        let checked = 0;
        for (let len = 0; len <= 5; len++)
          for (const evs of traces(len))
            for (const from of [false, true]) {
              inner.stopHold('holds', from ? 'stop' : inner.actorOf('holds', inner.userAct('holds')));
              const model: unknown[] = [];
              // The acts on their way, oldest first, each with what came since it was taken.
              const onTheirWay: { act: Act; since: string[] }[] = [];
              for (const e of evs) {
                if (e === 'restart') {
                  store = new Store(db);
                  inner = new Orchestrator(store, new Hub(), new SettingsStore(db)) as unknown as Inner;
                  onTheirWay.length = 0;
                  continue;
                }
                for (const a of onTheirWay) a.since.push(e === 'stop' ? 'ActStop' : 'ActOther');
                if (e === 'take') {
                  onTheirWay.push({ act: inner.userAct('holds')!, since: [] });
                  continue;
                }
                let event: StopHoldEvent;
                // The chat's Stop: counted, and holding the chat.
                if (e === 'stop') {
                  inner.countStop('holds');
                  event = 'stop';
                } else if (e === 'land') {
                  const a = onTheirWay.shift();
                  if (!a) continue;
                  event = inner.actorOf('holds', a.act);
                  expect(event, JSON.stringify({ from, evs })).toBe(actorAfter(a.since));
                } else event = 'relay';
                inner.stopHold('holds', event);
                model.push(bendEvent(event));
              }
              const conv = store.get('holds')!;
              const list = model.reduceRight<unknown>((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });
              const label = JSON.stringify({ from, evs });
              expect(conv.heldByStop === true, label).toBe(dur.hold_after!(list, from));
              // Saved as it is in memory.
              expect(new Store(db).get(conv.id)!.heldByStop, label).toBe(conv.heldByStop);
              checked++;
            }
        expect(checked).toBe(2 * [0, 1, 2, 3, 4, 5].reduce((n, l) => n + kinds.length ** l, 0));
        const actEvs = ['ActStop', 'OwnStop', 'ActOther'] as const;
        const actRuns = (n: number): (typeof actEvs)[number][][] =>
          n === 0 ? [[]] : actRuns(n - 1).flatMap((r) => actEvs.map((e) => [...r, e]));
        const fateOf = (act: Act | undefined) => {
          try {
            inner.refuseOutdated('holds', act);
            return 'ActLands';
          } catch (err) {
            expect(err).toMatchObject({ status: 409, code: STOP_HELD });
            return 'ActRefused';
          }
        };
        let acted = 0;
        for (let len = 0; len <= 5; len++)
          for (const evs of actRuns(len))
            for (const from of [false, true]) {
              inner.stopHold('holds', from ? 'stop' : inner.actorOf('holds', inner.userAct('holds')));
              const [by, fate, taken] = inner.actsFrom('holds', () => {
                for (const e of evs) {
                  // The chat's Stop pressed in another request on the chat; or this request's own (Stop and ask this
                  // instead), each holding the chat as they would.
                  if (e === 'ActStop') inner.actsFrom('holds', () => inner.countStop('holds'));
                  else if (e === 'OwnStop') inner.countStop('holds');
                  if (e !== 'ActOther') inner.stopHold('holds', 'stop');
                }
                const act = inner.userAct('holds', false);
                // Taking it refuses it as `refuseOutdated()` does.
                let took = 'ActLands';
                try {
                  inner.userAct('holds');
                } catch (err) {
                  expect(err).toMatchObject({ status: 409, code: STOP_HELD });
                  took = 'ActRefused';
                }
                return [inner.actorOf('holds', act), fateOf(act), took] as const;
              });
              const label = JSON.stringify({ from, evs });
              expect(by, label).toBe(actorAfter(evs));
              const since = dur.since_after!(bendList(evs.map(($) => ({ $ }))), 0);
              // Held or not, the same (`act_fate` reads no hold).
              expect(fate, label).toBe(tag(dur.act_fate!({ $: 'UserAct', since }) as string));
              expect(taken, label).toBe(fate);
              acted++;
            }
        expect(acted).toBe(2 * [0, 1, 2, 3, 4, 5].reduce((n, l) => n + actEvs.length ** l, 0));
        // An act a Stop outdated, once the user's own act ended that Stop's hold: refused all the same.
        const outdated = inner.userAct('holds')!;
        inner.countStop('holds');
        inner.stopHold('holds', 'stop');
        inner.stopHold('holds', inner.actorOf('holds', inner.userAct('holds')));
        expect(store.get('holds')!.heldByStop).toBeUndefined();
        expect(inner.actorOf('holds', outdated)).toBe('relay');
        expect(fateOf(outdated)).toBe(tag(dur.act_fate!({ $: 'UserAct', since: 1 }) as string));
        expect(fateOf(outdated)).toBe('ActRefused');
        // A card's Stop (a hold, no count) outdates nothing.
        const before = inner.userAct('holds')!;
        inner.stopHold('holds', 'stop');
        expect(fateOf(before)).toBe('ActLands');
        // Harness Relay's always lands.
        expect(tag(dur.act_fate!({ $: 'NoAct' }) as string)).toBe('ActLands');
        expect(fateOf(undefined)).toBe('ActLands');
        // What an act does to the hold (`act_effects`): an outdated one nothing, Stop and ask this instead its own Stop
        // first, the user's act then going as theirs, Harness Relay's as Harness Relay's.
        const effects = (a: unknown, stops: boolean) => {
          const out: string[] = [];
          for (
            let l = dur.act_effects!(a, stops) as { $: string; head?: { $: string; by?: { $: string } }; tail?: unknown };
            l.$ === 'Con';
            l = l.tail as typeof l
          )
            out.push(l.head!.$ === 'HoldStop' ? 'stop' : l.head!.by!.$);
          return out;
        };
        for (const stops of [false, true]) {
          expect(effects({ $: 'UserAct', since: 1 }, stops)).toEqual([]);
          expect(effects({ $: 'UserAct', since: 0 }, stops)).toEqual([...(stops ? ['stop'] : []), 'ByUser']);
          expect(effects({ $: 'NoAct' }, stops)).toEqual(['ByRelay']);
        }
        // And as the orchestrator does it (`send()`), into a chat whose run still winds down (what is sent waits in the
        // queue), held or not: the user's message, sent plainly, with Stop and ask this instead (`interrupt`), or while
        // the lead member reviews (it stops the review alone), as the first attempt of its request or a later one, taken
        // before a Stop of theirs (another request's) or not; and Harness Relay's own message, which never asks to stop
        // anything (only the messages route sends `interrupt`, and an opening is refused while the lead member reviews).
        // What it does to the hold (`stopHold()`), in order, is what `act_effects` says, the hold after it what
        // `hold_after` says from there, and what it adds to the user's Stops (`countStop()`) what `act_count` says.
        const runs = (inner as unknown as { runs: Map<string, unknown> }).runs;
        const reviewing = (inner as unknown as { reviewing: Set<string> }).reviewing;
        const stops = (inner as unknown as { stops: Map<string, number> }).stops;
        const counts = (a: unknown, pressed: boolean, counted: boolean) => Number(dur.act_count!(a, pressed, counted));
        const holdNow = inner.stopHold.bind(inner);
        let seen: string[] = [];
        (inner as unknown as { stopHold: (id: string, event: StopHoldEvent, marks?: boolean) => void }).stopHold = (id, event, marks) => {
          seen.push(event === 'stop' ? 'stop' : event === 'user' ? 'ByUser' : 'ByRelay');
          (holdNow as (id: string, event: StopHoldEvent, marks?: boolean) => void)(id, event, marks);
        };
        let sent = 0;
        for (const from of [false, true])
          for (const a of [{ $: 'UserAct', since: 0 }, { $: 'UserAct', since: 1 }, { $: 'NoAct' }] as const)
            for (const kind of a.$ === 'NoAct' ? (['plain'] as const) : (['plain', 'ask', 'review'] as const))
              for (const again of a.$ === 'NoAct' ? [false] : [false, true]) {
                const label = JSON.stringify({ from, a, kind, again });
                const request = { scope: 'send/holds', id: `r${sent}`, digest: 'd' };
                const opts = a.$ === 'NoAct' ? { by: 'relay' as const } : {};
                const clear = () => {
                  const conv = store.get('holds')!;
                  delete conv.queue;
                  store.saveQueue(conv);
                };
                const plant = () => {
                  runs.set('holds', { abort: new AbortController(), done: Promise.resolve() });
                  if (kind === 'review') reviewing.add('holds');
                };
                const unplant = () => {
                  runs.delete('holds');
                  reviewing.delete('holds');
                };
                // A later attempt: its first went through as the user's own act, and counted what it counted.
                let counted = false;
                if (again) {
                  plant();
                  const before = stops.get('holds') ?? 0;
                  await inner.actsFrom('holds', () => inner.send('holds', 'MESSAGE', undefined, kind === 'ask', request, opts));
                  const added = (stops.get('holds') ?? 0) - before;
                  expect(added, label).toBe(counts({ $: 'UserAct', since: 0 }, kind === 'ask', false));
                  counted = added > 0;
                  unplant();
                }
                clear();
                holdNow('holds', from ? 'stop' : 'user');
                plant();
                let added = 0;
                const outcome = await inner.actsFrom('holds', async () => {
                  // A Stop of the user's in another request while this one was on its way, holding the chat.
                  if (a.$ === 'UserAct' && a.since > 0) {
                    inner.actsFrom('holds', () => inner.countStop('holds'));
                    holdNow('holds', 'stop');
                  }
                  const heldThen = store.get('holds')!.heldByStop === true;
                  seen = [];
                  const before = stops.get('holds') ?? 0;
                  try {
                    await inner.send('holds', 'MESSAGE', undefined, kind === 'ask', request, opts);
                  } catch (err) {
                    expect(err, label).toMatchObject({ status: 409, code: STOP_HELD });
                  }
                  added = (stops.get('holds') ?? 0) - before;
                  return heldThen;
                });
                unplant();
                const model = effects(a, kind !== 'plain');
                expect(seen, label).toEqual(model);
                const list = bendList(model.map((e) => bendEvent(e === 'stop' ? 'stop' : e === 'ByUser' ? 'user' : 'relay')));
                expect(store.get('holds')!.heldByStop === true, label).toBe(dur.hold_after!(list, outcome));
                expect(added, label).toBe(counts(a, kind === 'ask', counted));
                // Nothing of an outdated act is kept: no message waits.
                expect(store.get('holds')!.queue?.length ?? 0, label).toBe(model.length ? 1 : 0);
                sent++;
              }
        expect(sent).toBe(26);
        // The model itself: one Stop for a press that lands, the first time; none for anything else.
        expect(counts({ $: 'UserAct', since: 0 }, true, false)).toBe(1);
        for (const [a, pressed, counted] of [
          [{ $: 'UserAct', since: 0 }, true, true],
          [{ $: 'UserAct', since: 0 }, false, false],
          [{ $: 'UserAct', since: 1 }, true, false],
          [{ $: 'NoAct' }, true, false],
        ] as const)
          expect(counts(a, pressed, counted)).toBe(0);
      } finally {
        db.close();
      }
    }

    // What holds a chat for the user: every combination of the six holds.
    for (let bits = 0; bits < 64; bits++) {
      const [stopped, pause, plan, designFailed, checks, handedBack] = [0, 1, 2, 3, 4, 5].map((i) => Boolean(bits & (1 << i))) as [
        boolean,
        boolean,
        boolean,
        boolean,
        boolean,
        boolean,
      ];
      expect(heldForUser({ stopped, pause, plan, designFailed, checks, handedBack })).toBe(
        dur.held_for_user!(stopped, pause, plan, designFailed, checks, handedBack),
      );
    }

    for (const fresh of [false, true])
      for (const max of [0, 100])
        for (const raw of [50, 100, 101])
          expect(shouldContinueAsNew(fresh, raw, max)).toBe(dur.should_continue_as_new!(fresh, max > 0, raw > max));

    const actionNames: Record<PromptByteAction, string> = {
      pass: 'PromptPass',
      compact_and_fit: 'PromptCompactAndFit',
      fit_tail: 'PromptFitTail',
    };
    for (const hasLimit of [false, true])
      for (const exceeds of [false, true])
        for (const multiple of [false, true]) {
          expect(shouldCompactForProviderByteLimit(hasLimit, exceeds, multiple)).toBe(
            dur.should_compact_for_byte_limit!(hasLimit, exceeds, multiple),
          );
          const gotAction = dur.prompt_byte_action!(hasLimit, exceeds, multiple) as { $: string };
          expect(actionNames[promptByteAction(hasLimit, exceeds, multiple)]).toBe(gotAction.$);
          expect(promptFitsProviderCap(hasLimit, exceeds, multiple)).toBe(dur.prompt_fits_provider_cap!(hasLimit, exceeds, multiple));
          expect(dur.prompt_preserves_tail!(gotAction)).toBe(true);
        }
  });

  it('lead member agent config matches Bend: which config each lead run uses, and the subagents, workflows and ultracode it may have', async () => {
    const featMod = await load('features');
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    const tag = (v: unknown) => (v as { $: string }).$;
    const bendKind: Record<LeadRunKind, string> = {
      design: 'LeadDesign',
      review: 'LeadReview',
      approve: 'LeadApprove',
      name: 'LeadName',
      tidy: 'LeadTidy',
      draft: 'LeadDraft',
      'data-draft': 'LeadDataDraft',
      'project-draft': 'LeadProjectDraft',
      suggest: 'LeadSuggest',
      distill: 'LeadDistill',
      doctor: 'LeadDoctor',
    };
    expect(Object.keys(bendKind).sort()).toEqual([...LEAD_RUN_KINDS].sort());
    for (const kind of LEAD_RUN_KINDS) {
      expect(leadRunForcedAllOff(kind), kind).toBe(featMod.lead_run_forced_all_off!({ $: bendKind[kind] }));
      expect(leadRunMayTurnOn(kind), kind).toBe(featMod.lead_run_may_turn_on!({ $: bendKind[kind] }));
    }
    const perms: { ts: Permission; bend: { $: string } }[] = [
      { ts: 'read-only', bend: { $: 'ReadOnly' } },
      { ts: 'edit', bend: { $: 'Edit' } },
      { ts: 'full', bend: { $: 'Full' } },
    ];
    // A config that leaves out skills, then subagents or not, and turns on workflows and ultracode or not.
    const config = (subagentsOn: boolean, workflows: boolean, ultracode: boolean): LeadNativeConfig => ({
      nativeOff: ['skills', ...(subagentsOn ? [] : (['subagents'] as const))],
      nativeItems: {},
      nativeOn: [...(workflows ? (['workflows'] as const) : []), ...(ultracode ? (['ultracode'] as const) : [])],
    });
    const flags = [false, true];
    for (const p of PROVIDERS) {
      const fullOnly = SUBAGENTS_FULL_ACCESS_ONLY.includes(p);
      for (const hasCustom of flags)
        for (const subagentsOn of flags)
          for (const workflows of flags)
            for (const ultracode of flags) {
              // The account's choices are the other way round from the lead's own, so a run that took the wrong one shows.
              settings.updateAccount(
                p,
                '',
                hasCustom ? config(!subagentsOn, !workflows, ultracode) : config(subagentsOn, workflows, ultracode),
              );
              if (hasCustom) settings.setLead({ provider: p, native: config(subagentsOn, workflows, ultracode) });
              else settings.setLead({ provider: p });
              const base = hasCustom
                ? settings.lead.native!
                : { nativeOff: settings.nativeOff(p), nativeItems: {}, nativeOn: settings.nativeOn(p) };
              const askedSubagents = !base.nativeOff.includes('subagents');
              const askedWorkflows = base.nativeOn.includes('workflows');
              const askedUltracode = base.nativeOn.includes('ultracode');
              // A team member on the same CLI and account never takes the lead's own config.
              expect(tag(featMod.resolve_native_source!({ $: 'RoleMember' }, hasCustom, false))).toBe('SourceAccount');
              expect(settings.runNative(p, undefined, 'full').nativeOff).toEqual(nativeOffFor(p, settings.nativeOff(p)));
              for (const kind of LEAD_RUN_KINDS)
                for (const perm of perms) {
                  const where = `${p} ${kind} ${perm.ts} custom=${hasCustom} sub=${subagentsOn} wf=${workflows} uc=${ultracode}`;
                  const run = settings.leadRunNative(settings.lead, kind, perm.ts);
                  const source = featMod.resolve_native_source!(
                    { $: 'RoleLead' },
                    hasCustom,
                    featMod.lead_run_forced_all_off!({ $: bendKind[kind] }),
                  );
                  if (tag(source) === 'SourceForcedAllOff') {
                    expect(run, where).toEqual({ nativeOff: [...NATIVE_OFF_SUPPORT[p]], nativeItems: {}, nativeOn: [] });
                  } else {
                    expect(tag(source), where).toBe(hasCustom ? 'SourceLeadCustom' : 'SourceAccount');
                    expect(run.nativeOff.includes('skills'), where).toBe(NATIVE_OFF_SUPPORT[p].includes('skills'));
                  }
                  if (NATIVE_OFF_SUPPORT[p].includes('subagents'))
                    expect(!run.nativeOff.includes('subagents'), where).toBe(
                      featMod.run_allows_native_subagents!(source, perm.bend, fullOnly, askedSubagents),
                    );
                  // And Cline's run as it starts: every subagent tool of its left out, or none (`clineGlobalSettings()`).
                  if (p === 'cline') {
                    const disabled = (clineGlobalSettings(run).disabledTools ?? []) as string[];
                    const allowed = featMod.run_allows_native_subagents!(source, perm.bend, fullOnly, askedSubagents);
                    for (const tool of CLINE_SUBAGENT_TOOLS) expect(disabled.includes(tool), `${where} ${tool}`).toBe(!allowed);
                  }
                  const workflowsOn = run.nativeOn.includes('workflows');
                  if (NATIVE_ON_SUPPORT[p].includes('workflows'))
                    expect(workflowsOn, where).toBe(
                      featMod.run_allows_native_workflows!(
                        source,
                        featMod.lead_run_may_turn_on!({ $: bendKind[kind] }),
                        perm.bend,
                        fullOnly,
                        askedWorkflows,
                      ),
                    );
                  else expect(workflowsOn, where).toBe(false);
                  if (NATIVE_ON_SUPPORT[p].includes('ultracode'))
                    expect(run.nativeOn.includes('ultracode'), where).toBe(
                      featMod.run_allows_ultracode!(workflowsOn, askedUltracode && askedWorkflows),
                    );
                  else expect(run.nativeOn.includes('ultracode'), where).toBe(false);
                }
            }
    }
    db.close();
  });

  it("cross-checks what of the server's environment each account of a CLI with a sign-in gets", async () => {
    const secMod = await load('security');
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    const homeVars = new Set(Object.values(AGENT_HOME_ENV));
    const made: string[] = [];
    try {
      for (const p of PROVIDERS.filter((x): x is SignInProvider => !isOpenProvider(x))) {
        const other = settings.addAccount(p, 'Other');
        made.push(settings.accountHome(p, other)!);
        const signIn = [
          ...CREDENTIAL_ENV[p],
          ...(ACCOUNT_DROPPED_ENV[p] ?? []),
          // Every switch Claude Code 2.1.346 has, and one a newer version might add.
          ...(p === 'claude' ? [...CLAUDE_PROVIDER_SWITCHES, 'CLAUDE_CODE_USE_SOMETHING_NEW'] : []),
        ];
        const own = [...ownKeyVars(p)].filter((k) => !signIn.includes(k));
        const others = MODEL_KEY_VARS.filter((k) => !ownKeyVars(p).has(k) && !signIn.includes(k));
        // A tool's switch, not a provider's: Claude Code's own, kept like any other variable.
        const plain = ['RELAY_BEND_PLAIN', ...(p === 'claude' ? ['CLAUDE_CODE_USE_POWERSHELL_TOOL'] : [])];
        // Antigravity's other sign-ins go from every account's runs (`antigravityOtherSignIn()`), and a home's variable is
        // the account's own: neither is the server's to keep.
        const skipped = (k: string) => homeVars.has(k) || (p === 'antigravity' && antigravityOtherSignIn(k));
        for (const passed of [false, true]) {
          settings.update(p, { passEnv: passed ? others : [] });
          const battery: [string, Record<string, unknown>][] = [
            ...signIn.map((k): [string, Record<string, unknown>] => [k, { $: 'OwnSignIn' }]),
            ...own.map((k): [string, Record<string, unknown>] => [k, { $: 'OwnModelKey' }]),
            ...others.map((k): [string, Record<string, unknown>] => [k, { $: 'OtherCliKey', passed }]),
            ...plain.map((k): [string, Record<string, unknown>] => [k, { $: 'PlainVar' }]),
          ].filter(([k]) => !skipped(k));
          vi.unstubAllEnvs();
          for (const [k] of battery) vi.stubEnv(k, `value-of-${k}`);
          for (const account of ['', other]) {
            const env = settings.env(p, account);
            for (const [k, cls] of battery)
              expect(env[k] === `value-of-${k}`, `${p} ${account ? 'other' : 'default'} ${k} passed=${passed}`).toBe(
                secMod.account_env_keeps!(!account, cls),
              );
          }
        }
        settings.update(p, { passEnv: [] });
      }
    } finally {
      vi.unstubAllEnvs();
      for (const home of made) rmSync(home, { recursive: true, force: true });
      db.close();
    }
  });

  it("cross-checks the provider switches of a Claude Code turn on the user's own endpoint", async () => {
    const secMod = await load('security');
    const run = {
      id: 'lab/qwen3',
      model: 'qwen3',
      endpoint: { id: 'lab', name: 'Lab', baseUrl: 'https://lab.example/v1', models: ['qwen3'] },
    };
    const tag = (v: unknown) => (v as { $: string }).$;
    const shells: [string, string | undefined][] = [
      ['SwitchOn', '1'],
      ['SwitchOff', '0'],
      ['SwitchAbsent', undefined],
    ];
    const names: [string, boolean][] = [
      ...CLAUDE_PROVIDER_SWITCHES.map((k): [string, boolean] => [k, true]),
      ['CLAUDE_CODE_USE_SOMETHING_NEW', false],
    ];
    for (const [name, known] of names)
      for (const [state, value] of shells) {
        const shell: NodeJS.ProcessEnv = value === undefined ? {} : { [name]: value };
        const env = claudeEndpointProcessEnv(shell, claudeEndpointEnv(run));
        const want = secMod.endpoint_turn_switch!(known, { $: state });
        const got = env[name] === undefined ? 'SwitchAbsent' : env[name] === '0' ? 'SwitchOff' : 'SwitchOn';
        expect(got, `${name} ${state}`).toBe(tag(want));
        expect(secMod.switch_is_on!(want), `${name} ${state}`).toBe(false);
      }
  });

  it.skipIf(process.platform === 'win32')(
    "cross-checks who reads the user's Anthropic config folder and the account folders Harness Relay keeps",
    async () => {
      const permMod = await load('permissions');
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-folders-')));
      const db = openDatabase(':memory:');
      const settings = new SettingsStore(db);
      try {
        const anthropic = join(root, 'anthropic');
        mkdirSync(anthropic);
        vi.stubEnv('ANTHROPIC_CONFIG_DIR', anthropic);
        settings.setAgentHome(join(root, 'agents'));
        const providers = ['claude', 'codex', 'copilot'] as const;
        const accounts = providers.map((p) => ({ p, ids: ['', settings.addAccount(p, 'Other')] }));
        signInFolders.homes = () => settings.signInHomes();
        signInFolders.homeVar = (p) => (isBuiltinProvider(p) ? AGENT_HOME_ENV[p] : undefined);
        const homes = accounts.flatMap(({ p, ids }) => ids.map((id) => ({ p, id, home: settings.accountHome(p, id)! })));
        const same = (a: string, b: string) => realPath(a) === realPath(b);
        const readable = (paths: string[], folder: string) => !paths.some((x) => same(x, folder));
        const perms: [Permission, { $: string }][] = [
          ['read-only', { $: 'ReadOnly' }],
          ['edit', { $: 'Edit' }],
          ['full', { $: 'Full' }],
        ];
        // What each CLI's sandbox denies its run, as its adapter builds it from the paths `newEnoughOnly()` gives
        // (`runProtectedPaths()`): Claude Code's sandbox settings, Codex's profile, Copilot's policy; none at full
        // access, no sandbox.
        const denied: Record<string, (perm: Permission, paths: string[]) => string[]> = {
          claude: (perm, paths) =>
            (claudeSandboxSettings(perm, process.platform, paths) as { sandbox?: { filesystem?: { denyRead?: string[] } } } | undefined)
              ?.sandbox?.filesystem?.denyRead ?? [],
          codex: (perm, paths) =>
            Object.entries((codexProfile(perm, paths, process.platform)?.filesystem ?? {}) as Record<string, string>)
              .filter(([, how]) => how === 'deny')
              .map(([path]) => path),
          copilot: (perm, paths) => copilotProtectedPaths({ permission: perm, protectedPaths: paths }),
        };
        for (const [perm, bend] of perms) {
          for (const { p, id } of homes) {
            const env = settings.env(p, id);
            const paths = denied[p]!(perm, runProtectedPaths(p, { permission: perm, env }) ?? agentProtectedReads());
            const where = `${p} ${id ? 'other' : 'default'} ${perm}`;
            expect(readable(paths, anthropic), `${where} anthropic`).toBe(
              permMod.run_may_read_sign_in_folder!(bend, { $: 'UserAnthropicFolder' }),
            );
            for (const folder of homes)
              expect(readable(paths, folder.home), `${where} ${folder.p} ${folder.id || 'default'}`).toBe(
                permMod.run_may_read_sign_in_folder!(bend, { $: 'AccountFolder', own: folder.p === p && folder.id === id }),
              );
          }
          // Every other run below full access (a job, a fixed command, a check's command, run_code, an open agent),
          // in Harness Relay's own sandbox: no folder of its own. (At full access they run without one.)
          if (perm === 'full') continue;
          const paths = protectedReads();
          expect(readable(paths, anthropic), `job ${perm}`).toBe(permMod.run_may_read_sign_in_folder!(bend, { $: 'UserAnthropicFolder' }));
          for (const folder of homes)
            expect(readable(paths, folder.home), `job ${perm} ${folder.p}`).toBe(
              permMod.run_may_read_sign_in_folder!(bend, { $: 'AccountFolder', own: false }),
            );
        }
      } finally {
        signInFolders.homes = undefined;
        signInFolders.homeVar = undefined;
        vi.unstubAllEnvs();
        db.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("cross-checks a Copilot turn with a member's AI credit limit against its version", async () => {
    const featMod = await load('features');
    const cli = (version: string | undefined) => {
      const before = version === undefined ? undefined : versionBefore(version, COPILOT_CREDIT_LIMIT_FROM);
      return { $: before === undefined ? 'CliVersionUnread' : before ? 'CliBeforeCreditLimit' : 'CliKeepsCreditLimit' };
    };
    for (const version of [undefined, 'not a version', '0.0.400', '1.0.118', COPILOT_CREDIT_LIMIT_FROM, '1.0.125', '2.0.0'])
      for (const onEndpoint of [false, true])
        for (const aiCredits of [undefined, 0, 50])
          expect(copilotTurnStarts(onEndpoint, aiCredits, version), `${version} endpoint=${onEndpoint} credits=${aiCredits}`).toBe(
            featMod.copilot_turn_starts!(onEndpoint, Boolean(aiCredits), cli(version)),
          );
  });

  it('cross-checks pre-share verification gate against sharePreCheckDecision across all 128 combinations', async () => {
    const projMod = await load('projects');
    const bools = [false, true];
    const tagMap: Record<'allow' | 'refuse-config' | 'refuse-checks', string> = {
      allow: 'ShareShared',
      'refuse-config': 'ShareRefusedCheckConfig',
      'refuse-checks': 'ShareRefusedChecks',
    };
    for (const hasChecks of bools)
      for (const configChanged of bools)
        for (const checksBlocking of bools)
          for (const byUser of bools)
            for (const versionMatches of bools)
              for (const skipChecks of bools)
                for (const confirmChecks of bools) {
                  const real = sharePreCheckDecision({
                    hasChecks,
                    configChanged,
                    checksBlocking,
                    byUser,
                    versionMatches,
                    skipChecks,
                    confirmChecks,
                  });
                  const bend = projMod.share_precheck_result!(
                    hasChecks,
                    configChanged,
                    checksBlocking,
                    byUser,
                    versionMatches,
                    skipChecks,
                    confirmChecks,
                  ) as { $: string };
                  expect(
                    bend.$,
                    `${hasChecks},${configChanged},${checksBlocking},${byUser},${versionMatches},${skipChecks},${confirmChecks}`,
                  ).toBe(tagMap[real]);
                  expect(projMod.share_writes_project_root!(bend)).toBe(real === 'allow');
                }
  });

  it('cross-checks cross-thread wake authority ceiling against wakePermissionCeiling, wake_permission_hands_back and real Store.pendingTaskWake', async () => {
    const permMod = await load('permissions');
    const projMod = await load('projects');
    const perms: [Permission, { $: string }][] = [
      ['read-only', { $: 'ReadOnly' }],
      ['edit', { $: 'Edit' }],
      ['full', { $: 'Full' }],
    ];
    for (const [r, rBend] of perms) {
      for (const [s, sBend] of perms) {
        expect(permissionAbove(r, s), `${r} > ${s}`).toBe(permMod.permission_above!(rBend, sBend));
        for (const byUser of [false, true]) {
          for (const hasNewerAgent of [false, true]) {
            const realAllowed = wakePermissionCeiling(r, [s], byUser, hasNewerAgent ? [s] : []).allowed;
            expect(realAllowed, `${r} <- ${s} byUser=${byUser} newer=${hasNewerAgent}`).toBe(
              projMod.wake_permission_allowed!(rBend, sBend, byUser, hasNewerAgent),
            );
            // Cross-check wake_permission_hands_back across thread-readiness & hand-back states.
            for (const isRunning of [false, true])
              for (const isPaused of [false, true])
                for (const hasQueue of [false, true])
                  for (const stoppedLast of [false, true])
                    for (const handedBack of [false, true])
                      for (const hasTeam of [false, true]) {
                        const ready = !isRunning && !isPaused && !hasQueue && !stoppedLast && hasTeam;
                        const realHandsBack = ready && !handedBack && !realAllowed;
                        expect(
                          realHandsBack,
                          `hb ${r}<-${s} u=${byUser} na=${hasNewerAgent} run=${isRunning} p=${isPaused} q=${hasQueue} st=${stoppedLast} hb=${handedBack} t=${hasTeam}`,
                        ).toBe(
                          projMod.wake_permission_hands_back!(
                            rBend,
                            sBend,
                            byUser,
                            hasNewerAgent,
                            isRunning,
                            isPaused,
                            hasQueue,
                            stoppedLast,
                            handedBack,
                            hasTeam,
                          ),
                        );
                      }
          }
        }
      }
    }
    // Drive real Store.pendingTaskWake() with snapshotted sender permission & user-message piggyback prevention.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      store.createGroup({ id: 'g1', name: 'Project' });
      store.setTaskGroup('g1', true, 'Ship');
      const mkConv = (id: string, title: string, permission: Permission) => {
        store.create({
          id,
          title,
          createdAt: 1,
          updatedAt: 1,
          agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
          settings: { mode: 'relay', rounds: 1, maxHops: 2, permission, cwd: '/tmp' },
          messages: [],
          agentState: {},
          worktrees: {},
        });
        store.moveToGroup(id, 'g1');
      };
      mkConv('sender', 'Reader', 'read-only');
      mkConv('recv', 'Writer', 'full');
      store.addTaskMessage('g1', {
        from: { threadId: 'sender', title: 'Reader', name: 'Alice' },
        to: { threadId: 'recv', title: 'Writer' },
        text: 'Please edit files',
      });
      // Escalate sender AFTER sending: the snapshotted permission MUST still be read-only.
      const sConv = store.get('sender')!;
      sConv.settings.permission = 'full';
      store.saveMeta(sConv);
      const pending = store.pendingTaskWake('recv')!;
      expect(pending.lowestSenderPermission).toBe('read-only');
      expect(
        wakePermissionCeiling('full', pending.senderPermissions, Boolean(pending.request), pending.newerAgentPermissions).allowed,
      ).toBe(projMod.wake_permission_allowed!({ $: 'Full' }, { $: 'ReadOnly' }, false, false));
      expect(wakePermissionCeiling('full', pending.senderPermissions, false, pending.newerAgentPermissions).allowed).toBe(false);

      // User board message U1 authorizes older M1, then a NEWER read-only agent message M2 arrives after U1:
      // M2 MUST NOT piggyback on U1's byUser authorization.
      mkConv('ro2', 'Reader2', 'read-only');
      store.addTaskMessage('g1', { to: { threadId: 'recv', title: 'Writer' }, text: 'User board request U1' });
      const afterU1 = store.pendingTaskWake('recv')!;
      expect(Boolean(afterU1.request)).toBe(true);
      expect(afterU1.newerAgentPermissions).toEqual([]);
      expect(wakePermissionCeiling('full', afterU1.senderPermissions, true, afterU1.newerAgentPermissions).allowed).toBe(
        projMod.wake_permission_allowed!({ $: 'Full' }, { $: 'ReadOnly' }, true, false),
      );

      store.addTaskMessage('g1', {
        from: { threadId: 'ro2', title: 'Reader2', name: 'Alice' },
        to: { threadId: 'recv', title: 'Writer' },
        text: 'Piggyback M2 after U1',
      });
      const afterM2 = store.pendingTaskWake('recv')!;
      expect(Boolean(afterM2.request)).toBe(true);
      expect(afterM2.newerAgentPermissions).toEqual(['read-only']);
      expect(wakePermissionCeiling('full', afterM2.senderPermissions, true, afterM2.newerAgentPermissions).allowed).toBe(
        projMod.wake_permission_allowed!({ $: 'Full' }, { $: 'ReadOnly' }, true, true),
      );
      expect(wakePermissionCeiling('full', afterM2.senderPermissions, true, afterM2.newerAgentPermissions).allowed).toBe(false);
    } finally {
      db.close();
    }
  });

  it('cross-checks long-term memory everywhere review governance against memoryNeedsReview, LongTermMemory and applyTidy', async () => {
    const featMod = await load('features');
    const actors: ['user' | 'agent' | 'lead', { $: string }][] = [
      ['user', { $: 'MemActorUser' }],
      ['agent', { $: 'MemActorAgent' }],
      ['lead', { $: 'MemActorLead' }],
    ];
    const scopes: [string | undefined, { $: string }][] = [
      ['/app', { $: 'ScopeProject' }],
      [undefined, { $: 'ScopeEverywhere' }],
    ];
    for (const [actor, aBend] of actors)
      for (const [cwd, sBend] of scopes)
        for (const review of [false, true])
          for (const replacesUserNote of [false, true]) {
            expect(
              memoryNeedsReview({ actor, cwd, review, replacesUserNote }),
              `${actor} ${cwd ?? 'everywhere'} rev=${review} rep=${replacesUserNote}`,
            ).toBe(featMod.memory_needs_review!(aBend, sBend, review, replacesUserNote));
          }
    // Drive real LongTermMemory and applyTidy with review=false.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const memory = new LongTermMemory(store, new SettingsStore(db));
      memory.updateSettings({ enabled: true, review: false });
      const conv: Conversation = {
        id: 'c1',
        title: 'Chat',
        createdAt: 1,
        updatedAt: 1,
        agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
        settings: { mode: 'relay', rounds: 1, maxHops: 2, permission: 'edit', cwd: '/app' },
        messages: [],
        agentState: {},
        worktrees: {},
      };
      store.create(conv);
      const msg: ChatMessage = { id: 'r1', author: { kind: 'agent', agentId: 'a' }, createdAt: 1, status: 'done', parts: [] };
      const [globalOut, projOut] = memory.apply(conv, msg, { name: 'Alice', provider: 'claude' }, [
        { kind: 'remember', text: 'Global rule', scope: 'everywhere' },
        { kind: 'remember', text: 'Project rule', scope: 'project' },
      ]);
      expect(globalOut!.status === 'pending').toBe(
        featMod.memory_needs_review!({ $: 'MemActorAgent' }, { $: 'ScopeEverywhere' }, false, false),
      );
      expect(projOut!.status === 'pending').toBe(featMod.memory_needs_review!({ $: 'MemActorAgent' }, { $: 'ScopeProject' }, false, false));
      const userGlobal = memory.add({ text: 'User global rule' });
      expect(userGlobal.state === 'pending').toBe(
        featMod.memory_needs_review!({ $: 'MemActorUser' }, { $: 'ScopeEverywhere' }, false, false),
      );
      // Lead tidy on an active everywhere note with review=false must still produce a pending proposal.
      const activeGlobal = {
        id: 'm_g1',
        text: 'Old global',
        basis: 'checked' as const,
        state: 'active' as const,
        author: { kind: 'agent' as const, name: 'Alice', provider: 'claude' as const },
        createdAt: 1,
        updatedAt: 1,
      };
      const tidy = applyTidy(
        [{ op: 'update', id: 'm_g1', text: 'New global' }],
        new Map([['m_g1', activeGlobal]]),
        new Set(['m_g1']),
        'claude',
        2,
        false,
      );
      expect(tidy.saved[0]?.state === 'pending').toBe(
        featMod.memory_needs_review!({ $: 'MemActorLead' }, { $: 'ScopeEverywhere' }, false, false),
      );
    } finally {
      db.close();
    }
  });

  it('cross-checks preview observation isolation against real AppPreviews and previewObserveAllowed()', async () => {
    const secMod = await load('security');
    const tiers: [GatewayTier, { $: string }][] = [
      ['read', { $: 'TierRead' }],
      ['act', { $: 'TierAct' }],
      ['send', { $: 'TierSend' }],
    ];
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-preview-')));
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>Conv A</title><p>Hello</p>');
    const previews = new AppPreviews('bend-test');
    try {
      const ac = new AbortController();
      await previews.start(
        'conv-a',
        { root, folder: '', entry: 'index.html', mode: 'static' },
        new URL('http://p-bend.localhost:8787'),
        'http://localhost:8787',
        ac.signal,
      );
      for (const sameConv of [true, false]) {
        for (const [tier, bendTier] of tiers) {
          for (const active of [true, false]) {
            const previewConv = active ? 'conv-a' : undefined;
            const turnConv = sameConv ? 'conv-a' : 'conv-b';
            const expected = secMod.preview_observe_allowed!(sameConv, bendTier, active);
            expect(previewObserveAllowed(previewConv, turnConv, tier), `same=${sameConv} tier=${tier} active=${active}`).toBe(expected);
          }
        }
      }
      // Real AppPreviews.observe(): conv-a observes its own live preview; conv-b NEVER observes conv-a's preview.
      const obsA = await previews.observe('conv-a');
      const obsB = await previews.observe('conv-b');
      expect(Boolean(obsA)).toBe(secMod.preview_observe_allowed!(true, { $: 'TierRead' }, true));
      expect(Boolean(obsB)).toBe(secMod.preview_observe_allowed!(false, { $: 'TierRead' }, true));
      expect(obsA?.probe?.title).toBe('Conv A');
      await previews.stop('conv-a');
      const obsAfterStop = await previews.observe('conv-a');
      expect(Boolean(obsAfterStop)).toBe(secMod.preview_observe_allowed!(true, { $: 'TierRead' }, false));
    } finally {
      await previews.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('cross-checks task card evidence trust & anti-forgery against real Store and applyTaskOps()', async () => {
    const projMod = await load('projects');
    const actors: [TaskCardEvidenceActor, { $: string }][] = [
      ['agent', { $: 'EvActorAgent' }],
      ['system-check', { $: 'EvActorSystemCheck' }],
      ['system-share', { $: 'EvActorSystemShare' }],
      ['user', { $: 'EvActorUser' }],
    ];
    const kinds: [TaskEvidenceKind, { $: string }][] = [
      ['self-reported', { $: 'EvSelfReported' }],
      ['verified', { $: 'EvVerified' }],
      ['approved', { $: 'EvApproved' }],
    ];
    const kindToBend = (k: TaskEvidenceKind) => (k === 'approved' ? 'EvApproved' : k === 'verified' ? 'EvVerified' : 'EvSelfReported');
    for (const [actor, bendActor] of actors) {
      expect(kindToBend(taskCardEvidenceKindFor(actor)), `kind for ${actor}`).toBe(
        (projMod.card_evidence_kind_for!(bendActor) as { $: string }).$,
      );
      for (const [kind, bendKind] of kinds) {
        expect(canSetCardEvidence(actor, kind), `actor=${actor} kind=${kind}`).toBe(projMod.may_set_card_evidence!(bendActor, bendKind));
      }
    }
    // Drive real Store + applyTaskOps(): agent forgery attempts are coerced to `self-reported`; system upgrades to `verified`; user upgrades to `approved`.
    const db = openDatabase(':memory:');
    const store = new Store(db);
    try {
      const group = { id: 'g-ev', name: 'Proj' };
      store.createGroup(group);
      store.setTaskGroup(group.id, true, 'Ship safely');
      const conv: Conversation = {
        id: 'conv-ev',
        title: 'Backend',
        createdAt: 1,
        updatedAt: 1,
        agents: [{ id: 'a1', name: 'Coder', provider: 'claude', role: 'dev' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, cwd: '/tmp', permission: 'edit' },
        messages: [],
        agentState: {},
        worktrees: {},
        allowRules: [],
      };
      store.create(conv);
      store.moveToGroup(conv.id, group.id);
      const { ops } = splitTask('<task-card status="done" evidence="approved" trust="verified">Build API</task-card>');
      applyTaskOps(store, conv, conv.agents[0]!, ops, 1000);
      const [card] = store.taskCards(group.id);
      expect(card?.evidence?.kind).toBe('self-reported');
      // Direct Store call with agent actor attempting to write 'approved' is coerced to 'self-reported'.
      const coerced = store.updateTaskCard(
        group.id,
        card!.id,
        { evidence: { kind: 'approved', summary: 'forged' } },
        1001,
        'agent',
        'agent',
      );
      expect(coerced?.evidence?.kind).toBe('self-reported');
      // System check upgrades to 'verified'.
      store.upgradeThreadCardsEvidence(group.id, conv.id, 'system-check', { checkPassed: true, ref: 'checks:1234' }, 1002);
      expect(store.taskCard(group.id, card!.id)?.evidence?.kind).toBe('verified');
      // User approval upgrades to 'approved'.
      store.upgradeThreadCardsEvidence(group.id, conv.id, 'user', { summary: 'Approved by user' }, 1003);
      expect(store.taskCard(group.id, card!.id)?.evidence?.kind).toBe('approved');
    } finally {
      db.close();
    }
  });

  it('cross-checks member-level permission ceiling against effectiveMemberPermission(), effectiveMemberApprovals(), and real Orchestrator turns', async () => {
    const permMod = await load('permissions');
    const perms: [Permission, { $: string }][] = [
      ['read-only', { $: 'ReadOnly' }],
      ['edit', { $: 'Edit' }],
      ['full', { $: 'Full' }],
    ];
    const permTag = (p: Permission) => (p === 'read-only' ? 'ReadOnly' : p === 'edit' ? 'Edit' : 'Full');
    for (const [convPerm, bendConv] of perms) {
      // Inherit conversation permission
      const inherited = effectiveMemberPermission(convPerm, undefined);
      expect(permTag(inherited), `inherit conv=${convPerm}`).toBe(
        (permMod.effective_member_permission!(bendConv, { $: 'InheritConv' }) as { $: string }).$,
      );
      expect(memberInheritsConvAllowRules(convPerm, undefined), `allowRules inherit conv=${convPerm}`).toBe(
        permMod.member_inherits_conv_allow_rules!(bendConv, { $: 'InheritConv' }),
      );
      const normInherit = normalizePlannedMemberPermission(convPerm, undefined);
      const bendNormInherit = permMod.normalize_planned_member_permission!(bendConv, { $: 'InheritConv' }) as { $: string };
      expect(normInherit).toBeUndefined();
      expect(bendNormInherit.$).toBe('InheritConv');
      const autoInherit = normalizeAutoTeamMemberPermission(convPerm, undefined);
      const bendAutoInherit = permMod.normalize_auto_team_member_permission!(bendConv, { $: 'InheritConv' }) as { $: string };
      expect(autoInherit).toBeUndefined();
      expect(bendAutoInherit.$).toBe('InheritConv');
      for (const [nextConvPerm, bendNextConv] of perms) {
        const tsNextInherit = memberPermissionOnConvChange(convPerm, nextConvPerm, undefined);
        const bendNextInherit = permMod.member_permission_on_conv_change!(bendConv, bendNextConv, { $: 'InheritConv' }) as { $: string };
        expect(tsNextInherit).toBeUndefined();
        expect(bendNextInherit.$).toBe('InheritConv');
      }
      // Explicit member permission caps
      for (const [memPerm, bendMem] of perms) {
        const eff = effectiveMemberPermission(convPerm, memPerm);
        const bendEff = permMod.effective_member_permission!(bendConv, { $: 'CapPerm', perm: bendMem }) as { $: string };
        expect(permTag(eff), `conv=${convPerm} member=${memPerm}`).toBe(bendEff.$);
        expect(permMod.perm_le!(bendEff, bendConv), `eff <= conv (${convPerm}, ${memPerm})`).toBe(true);
        expect(permMod.perm_le!(bendEff, bendMem), `eff <= member (${convPerm}, ${memPerm})`).toBe(true);
        // Auto approvals never survive when effective member permission is read-only or full.
        const effAuto = effectiveMemberApprovals(convPerm, 'auto', memPerm);
        const bendAuto = (permMod.approvals_of!(bendEff, { $: 'Auto' }) as { $: string }).$;
        expect(effAuto === 'auto' ? 'Auto' : 'Ask', `auto approvals conv=${convPerm} member=${memPerm}`).toBe(bendAuto);
        // Conversation-wide allowRules inheritance matches Bend model.
        expect(memberInheritsConvAllowRules(convPerm, memPerm), `allowRules conv=${convPerm} member=${memPerm}`).toBe(
          permMod.member_inherits_conv_allow_rules!(bendConv, { $: 'CapPerm', perm: bendMem }),
        );
        // Revised member permission normalization matches `normalize_planned_member_permission` in Bend.
        const norm = normalizePlannedMemberPermission(convPerm, memPerm);
        const bendNorm = permMod.normalize_planned_member_permission!(bendConv, { $: 'CapPerm', perm: bendMem }) as {
          $: string;
          perm?: { $: string };
        };
        const expectedFromBend = bendNorm.$ === 'InheritConv' ? undefined : bendNorm.perm!.$;
        expect(norm ? permTag(norm) : undefined, `normalize conv=${convPerm} proposed=${memPerm}`).toBe(expectedFromBend);

        // Auto Team permission normalization matches `normalize_auto_team_member_permission` in Bend (`full` -> inherit `full`).
        const autoNorm = normalizeAutoTeamMemberPermission(convPerm, memPerm);
        const bendAutoNorm = permMod.normalize_auto_team_member_permission!(bendConv, { $: 'CapPerm', perm: bendMem }) as {
          $: string;
          perm?: { $: string };
        };
        const expectedAutoFromBend = bendAutoNorm.$ === 'InheritConv' ? undefined : bendAutoNorm.perm!.$;
        expect(autoNorm ? permTag(autoNorm) : undefined, `autoNorm conv=${convPerm} proposed=${memPerm}`).toBe(expectedAutoFromBend);

        const planCtx: PlannerContext = { available: ['claude'], catalog: [], presets: [] };
        const leadCfg = { provider: 'claude' as const };
        const planned = decidePlan(
          {
            choice: 'custom',
            name: 'Team',
            mode: 'roundtable',
            rounds: 1,
            agents: [{ name: 'Reviewer', provider: 'claude', role: 'Review code', permission: memPerm }],
            reason: 'Check ceiling',
          },
          planCtx,
          leadCfg,
          undefined,
          convPerm,
        );
        const planPerm = planned.agents[0]!.permission;
        expect(planPerm ? permTag(planPerm) : undefined, `decidePlan conv=${convPerm} proposed=${memPerm}`).toBe(expectedAutoFromBend);

        const revised = decideRevision(
          {
            mode: 'roundtable',
            rounds: 1,
            maxHops: 4,
            agents: [{ name: 'Reviewer', provider: 'claude', role: 'Review code', permission: memPerm }],
            reason: 'Revise ceiling',
          },
          {
            agents: [{ id: 'rev-1', name: 'Reviewer', provider: 'claude', role: 'Review code' }],
            settings: { mode: 'roundtable', rounds: 1, maxHops: 4 },
          },
          planCtx,
          leadCfg,
          convPerm,
        );
        const revPerm = revised.agents[0]!.permission;
        expect(revPerm ? permTag(revPerm) : undefined, `decideRevision conv=${convPerm} proposed=${memPerm}`).toBe(expectedFromBend);

        // Conversation permission transitions match `member_permission_on_conv_change` in Bend.
        for (const [nextConvPerm, bendNextConv] of perms) {
          const tsNext = memberPermissionOnConvChange(convPerm, nextConvPerm, memPerm);
          const bendNext = permMod.member_permission_on_conv_change!(bendConv, bendNextConv, {
            $: 'CapPerm',
            perm: bendMem,
          }) as { $: string; perm?: { $: string } };
          const expectedNext = bendNext.$ === 'InheritConv' ? undefined : bendNext.perm!.$;
          expect(tsNext ? permTag(tsNext) : undefined, `transition ${convPerm}->${nextConvPerm} cap=${memPerm}`).toBe(expectedNext);
        }
      }
    }

    // Drive real production Orchestrator + Store turns to verify adapter permission and conv.allowRules isolation match Bend.
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-mperm-')));
    const db = openDatabase(':memory:');
    const origClaude = runners.claude;
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      const orch = new Orchestrator(store, hub, settings);
      const waitIdle = async (convId: string) => {
        for (let i = 0; i < 1000; i++) {
          if (!orch.isRunning(convId)) return;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error(`Timed out waiting for ${convId}`);
      };

      for (const [convPerm, bendConv] of perms) {
        for (const [memPerm, bendMem] of perms) {
          const bendEff = permMod.effective_member_permission!(bendConv, { $: 'CapPerm', perm: bendMem }) as { $: string };
          const bendInherits = permMod.member_inherits_conv_allow_rules!(bendConv, { $: 'CapPerm', perm: bendMem }) as boolean;
          let seenPerm: Permission | undefined;
          let autoAllowedViaRule = false;
          const convId = `bend-perm-${convPerm}-${memPerm}`;
          const agent: AgentConfig = { id: 'a1', name: 'Member', provider: 'claude', role: 'worker', permission: memPerm };
          store.create({
            id: convId,
            title: convId,
            createdAt: 1,
            updatedAt: 1,
            agents: [agent],
            settings: { mode: 'roundtable', rounds: 1, maxHops: 4, cwd: root, permission: convPerm },
            messages: [],
            agentState: {},
            worktrees: {},
            allowRules: [{ kind: 'command', key: 'npm test' }],
          });
          runners.claude = {
            provider: 'claude',
            async run(o) {
              seenPerm = o.permission;
              if (o.requestApproval) {
                const reqPromise = o.requestApproval({ kind: 'command', tool: 'Bash', command: 'npm test', detail: 'npm test' });
                const settled = await Promise.race([
                  reqPromise.then((a) => ({ done: true as const, allow: a.allow })),
                  new Promise<{ done: false }>((r) => setTimeout(() => r({ done: false }), 25)),
                ]);
                if (settled.done) {
                  autoAllowedViaRule = settled.allow;
                } else {
                  const msg = store.get(convId)?.messages.find((m) => m.agentName === 'Member');
                  const p = msg?.parts.find((x) => x.type === 'approval' && x.status === 'pending');
                  if (p && p.type === 'approval') orch.answerApproval(convId, p.id, { allow: false });
                  await reqPromise;
                }
              }
              o.onEvent({ type: 'text', text: 'ok' });
              return { text: 'ok', sessionId: `s-${convId}` };
            },
          };
          await orch.send(convId, 'check');
          await waitIdle(convId);
          expect(permTag(seenPerm!), `live turn conv=${convPerm} mem=${memPerm}`).toBe(bendEff.$);
          expect(permTag(store.get(convId)!.agentState[agent.id]!.permission!), `saved state conv=${convPerm} mem=${memPerm}`).toBe(
            bendEff.$,
          );
          expect(autoAllowedViaRule, `live allowRules conv=${convPerm} mem=${memPerm}`).toBe(bendInherits);
        }
      }
    } finally {
      runners.claude = origClaude;
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('cross-checks hierarchical soft budget checks and remaining USD retry tightening against budget_auth.bend', async () => {
    const ba = await load('budget_auth');
    const tagOf = (v: unknown) => (v as { $?: string })?.$;

    // Scope exceedance & hierarchy precedence across all 8 boolean combinations
    const usage = (costUsd: number) => ({ costUsd, totalTokens: 0, costReportedReplies: 1, costUnreportedReplies: 0 });
    for (const cOver of [false, true]) {
      for (const pOver of [false, true]) {
        for (const sOver of [false, true]) {
          const hit = checkBudgetHierarchy([
            { scope: 'conversation', limit: { maxCostUsd: 1 }, usage: usage(cOver ? 1 : 0.5) },
            { scope: 'project', limit: { maxCostUsd: 1 }, usage: usage(pOver ? 1 : 0.5) },
            { scope: 'schedule', limit: { maxCostUsd: 1 }, usage: usage(sOver ? 1 : 0.5) },
          ]);
          const bendDecision = ba.check_budget_hierarchy!(cOver, pOver, sOver);
          expect(hit === undefined).toBe(ba.is_budget_allowed!(bendDecision));
          if (hit) {
            const wantScope =
              hit.scope === 'conversation' ? 'ScopeConversation' : hit.scope === 'project' ? 'ScopeProject' : 'ScopeSchedule';
            expect(tagOf((bendDecision as { scope?: unknown }).scope)).toBe(wantScope);
          }
        }
      }
    }

    // Unconfigured scope never exceeds
    for (const used of [0, 1, 5]) {
      for (const lim of [0, 1, 5]) {
        expect(checkBudgetScope('conversation', undefined, usage(used)) !== undefined).toBe(ba.scope_exceeded!(false, used, lim));
      }
    }

    // Remaining USD & effective per-attempt Claude budget tightening on retries (in whole dollars)
    for (const scopeLim of [1, 3, 5]) {
      for (const scopeUsed of [0, 1, 3, 6]) {
        const rem = remainingBudgetUsd([{ limit: { maxCostUsd: scopeLim }, usage: usage(scopeUsed) }]);
        expect(rem).toBe(ba.remaining_usd!(scopeLim, scopeUsed));
        for (const agentLim of [1, 2, 4]) {
          for (const inTurnSpent of [0, 1, 2, 5]) {
            const scopeRem = Math.max(0, scopeLim - scopeUsed);
            const eff = effectiveClaudeBudgetUsd(
              [{ limit: { maxCostUsd: scopeLim }, usage: usage(Math.max(0, scopeUsed - inTurnSpent)) }],
              agentLim,
              inTurnSpent,
            );
            // When scopeUsed >= inTurnSpent, scope remaining after inTurnSpent equals scopeRem
            if (scopeUsed >= inTurnSpent) {
              const bendEff = ba.effective_turn_budget!(scopeRem, agentLim, inTurnSpent);
              expect(eff).toBe(bendEff);
            }
          }
        }
      }
    }
  });

  it('cross-checks proactive auth-expiry alert deduplication, state clearing, and no-blind-retry against budget_auth.bend', async () => {
    const ba = await load('budget_auth');
    const tagOf = (v: unknown) => (v as { $?: string })?.$;
    const kinds: RunErrorKind[] = ['connection', 'overloaded', 'rate-limit', 'usage-limit', 'model', 'auth', 'other'];
    for (const kind of kinds) {
      for (const hasFallback of [false, true]) {
        for (const alreadyAlerted of [false, true]) {
          for (const withinCooldown of [false, true]) {
            const got = authAlertDecision({ kind, hasFallback, alreadyAlerted, withinCooldown });
            const bend = tagOf(ba.auth_alert_action!(kind === 'auth', hasFallback, alreadyAlerted, withinCooldown));
            expect(got).toBe(bend === 'AuthAlert' ? 'alert' : bend === 'AuthSuppress' ? 'suppress' : 'none');
          }
        }
      }
    }
    for (const was of [false, true]) {
      expect(authStateAfterEvent(was, 'auth_failed')).toBe(ba.auth_state_after!(was, { $: 'AuthFailed' }));
      expect(authStateAfterEvent(was, 'turn_succeeded')).toBe(ba.auth_state_after!(was, { $: 'TurnSucceeded' }));
      expect(authStateAfterEvent(was, 'signed_in')).toBe(ba.auth_state_after!(was, { $: 'SignedIn' }));
    }
    // Auth errors never blind-retry on the same account
    for (const said of [false, true]) {
      for (const canContinue of [false, true]) {
        for (const hasFallback of [false, true]) {
          const step = recoveryStep({
            kind: 'auth',
            aborted: false,
            said,
            canContinue,
            retries: 0,
            retryLimit: 3,
            switches: 0,
            switchLimit: 2,
            hasFallback,
          });
          expect(step).not.toBe('retry');
        }
      }
    }
  });

  it('cross-checks search modal quick-switch thread classification exhaustively against focus.bend', async () => {
    const focus = await load('focus');
    const tagOf = (v: unknown) => (v as { $?: string })?.$;
    const sectionTag = (key: SearchThreadSectionKey | undefined) =>
      key === 'needsReply' ? 'SecNeedsReply' : key === 'unread' ? 'SecUnread' : key === 'running' ? 'SecRunning' : 'SecNone';
    const lastReplies: readonly [ConversationSummary['lastStatus'], string][] = [
      [undefined, 'LastNone'],
      ['done', 'LastDone'],
      ['error', 'LastError'],
      ['aborted', 'LastAborted'],
    ];
    const bools = [false, true] as const;
    for (const waiting of bools)
      for (const confirmTeam of bools)
        for (const running of bools)
          for (const asking of bools)
            for (const blocked of bools)
              for (const policyHandoff of bools)
                for (const handedBack of bools)
                  for (const unseen of bools)
                    for (const [lastStatus, lastTag] of lastReplies) {
                      const conv: ConversationSummary = {
                        id: 'c1',
                        title: 'Thread',
                        createdAt: 100,
                        updatedAt: 200,
                        agents: [],
                        running,
                        ...(waiting ? { waiting: true } : {}),
                        ...(confirmTeam ? { confirmTeam: true } : {}),
                        ...(asking ? { asking: true } : {}),
                        ...(blocked ? { blocked: true } : {}),
                        ...(policyHandoff ? { policyHandoff: true } : {}),
                        ...(handedBack ? { handedBack: true } : {}),
                        ...(lastStatus ? { lastStatus } : {}),
                      };
                      const seenAt = unseen ? 100 : 200;
                      const bucket = searchThreadBucket(conv, seenAt);
                      const bend = tagOf(
                        focus.search_thread_section!(waiting, confirmTeam, running, asking, blocked, policyHandoff, handedBack, unseen, {
                          $: lastTag,
                        }),
                      );
                      expect(sectionTag(bucket?.key)).toBe(bend);
                      // Disjointness & completeness in searchThreadSections(): appears in at most one section, matching bucket.
                      const sections = searchThreadSections([conv], { [conv.id]: seenAt });
                      const appearances = sections.flatMap((s) => s.items.map((item) => s.key));
                      expect(appearances).toEqual(bucket ? [bucket.key] : []);
                    }

    // Display order cross-check: SEARCH_SECTION_ORDER and searchThreadSections() match search_section_rank / search_section_before.
    const allTags = [...SEARCH_SECTION_ORDER.map((k) => sectionTag(k)), 'SecNone'] as const;
    expect(allTags.map((tag) => Number(focus.search_section_rank!({ $: tag })))).toEqual([0, 1, 2, 3]);
    for (let i = 0; i < allTags.length; i++) {
      for (let j = 0; j < allTags.length; j++) {
        expect(Boolean(focus.search_section_before!({ $: allTags[i]! }, { $: allTags[j]! }))).toBe(i < j);
      }
    }
    const sampleByKey: Record<'running' | 'needsReply' | 'unread', ConversationSummary> = {
      running: { id: 'c-run', title: 'Run', createdAt: 100, updatedAt: 200, agents: [], running: true },
      needsReply: { id: 'c-ask', title: 'Ask', createdAt: 100, updatedAt: 200, agents: [], running: false, asking: true },
      unread: { id: 'c-unread', title: 'Unread', createdAt: 100, updatedAt: 200, agents: [], running: false, lastStatus: 'done' },
    };
    // Every subset of {running, needsReply, unread} comes out in strict Bend rank order (running always first when present).
    for (const hasRun of bools)
      for (const hasNeeds of bools)
        for (const hasUnread of bools) {
          const input: ConversationSummary[] = [
            ...(hasUnread ? [sampleByKey.unread] : []),
            ...(hasNeeds ? [sampleByKey.needsReply] : []),
            ...(hasRun ? [sampleByKey.running] : []),
          ];
          const out = searchThreadSections(input, { 'c-unread': 100 });
          const expectedKeys = SEARCH_SECTION_ORDER.filter(
            (k) => (k === 'running' && hasRun) || (k === 'needsReply' && hasNeeds) || (k === 'unread' && hasUnread),
          );
          expect(out.map((s) => s.key)).toEqual(expectedKeys);
          for (let i = 1; i < out.length; i++) {
            expect(Boolean(focus.search_section_before!({ $: sectionTag(out[i - 1]!.key) }, { $: sectionTag(out[i]!.key) }))).toBe(true);
          }
        }
  });

  it('cross-checks isolated side follow-up permissions, start gate, isolation, and share filtering against features.bend', async () => {
    const feat = await load('features');
    const perms: readonly [Permission, string][] = [
      ['read-only', 'ReadOnly'],
      ['edit', 'Edit'],
      ['full', 'Full'],
    ];
    const permTag = (p: Permission) => (p === 'read-only' ? 'ReadOnly' : p === 'edit' ? 'Edit' : 'Full');
    const appTag = (a: string | undefined) => (a === 'auto' ? 'Auto' : a === 'deny' ? 'Deny' : 'Ask');
    for (const [cp, cTag] of perms) {
      for (const [mp, mTag] of perms) {
        const ts = sideFollowUpSettings(cp, mp);
        const bend = feat.side_follow_up_settings!({ $: cTag }, { $: mTag }) as { perm: { $: string }; approvals: { $: string } };
        expect(permTag(ts.permission)).toBe(bend.perm.$);
        expect(appTag(ts.approvals)).toBe(bend.approvals.$);
        expect(ts.permission).toBe('read-only');
        expect(ts.approvals).toBe('deny');
        expect(feat.side_follow_up_requires_sandbox!({ $: cTag }, { $: mTag })).toBe(true);
      }
    }
    for (const isSide of [false, true]) {
      expect(sideFollowUpVisibleInMain(isSide)).toBe(feat.side_follow_up_visible_in_main!(isSide));
    }
    // Exhaustive cross-check over all 2^13 = 8192 boolean combinations of the side follow-up start gate.
    const bools = [false, true] as const;
    for (let mask = 0; mask < 1 << 13; mask++) {
      const b = (i: number) => Boolean((mask >> i) & 1);
      const args = [b(0), b(1), b(2), b(3), b(4), b(5), b(6), b(7), b(8), b(9), b(10), b(11), b(12)] as const;
      const ts = sideFollowUpMayStart({
        convDeleted: args[0],
        budgetExceeded: args[1],
        threadBusy: args[2],
        replyExists: args[3],
        isAgentReply: args[4],
        isDone: args[5],
        isPassed: args[6],
        hasReplyText: args[7],
        afterCutoff: args[8],
        memberPresent: args[9],
        hasQuestion: args[10],
        isSelection: args[11],
        hasValidQuote: args[12],
      });
      expect(ts).toBe(feat.side_follow_up_may_start!(...args));
    }
    // Share page inclusion filter.
    for (const inRange of bools) {
      for (const hasMessages of bools) {
        expect(sideFollowUpShareIncluded(inRange, hasMessages)).toBe(feat.side_follow_up_share_included!(inRange, hasMessages));
        const dummyThread = {
          id: 'th-1',
          conversationId: 'c1',
          messageId: 'm-1',
          agentId: 'a1',
          agentName: 'Alice',
          provider: 'claude' as const,
          kind: 'message' as const,
          createdAt: 1,
          updatedAt: 1,
          messages: hasMessages
            ? [{ id: 'sm-1', threadId: 'th-1', role: 'user' as const, text: 'Why?', createdAt: 1, status: 'done' as const }]
            : [],
        };
        const kept = sideFollowUpShareThreads([dummyThread], new Set(inRange ? ['m-1'] : ['m-other']));
        expect(kept.length === 1).toBe(feat.side_follow_up_share_included!(inRange, hasMessages));
      }
    }

    // Exhaustive cross-check over all 2^6 = 64 combinations of side_follow_up_media_allowed.
    for (let mask = 0; mask < 1 << 6; mask++) {
      const b = (i: number) => Boolean((mask >> i) & 1);
      const args = [b(0), b(1), b(2), b(3), b(4), b(5)] as const;
      const ts = sideFollowUpMediaAllowed({
        sameConv: args[0],
        sameThread: args[1],
        isAgentMsg: args[2],
        isMainAttachments: args[3],
        isOtherThreadDir: args[4],
        pathAllowed: args[5],
      });
      expect(ts).toBe(feat.side_follow_up_media_allowed!(...args));
    }

    // Drive real sideFollowUpMediaRoots() + resolveSideFollowUpMedia() against side_follow_up_media_allowed,
    // including when cwd is an ancestor of DATA_DIR (e.g. DATA_DIR itself): own sideAttachmentsDir is served;
    // main attachmentsDir, sibling thread dir, other conversation's dir, user messages, and .git are all refused.
    const mediaRoot = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-sidemedia-')));
    const convId = `bend-side-media-${Date.now()}`;
    const otherConvId = `bend-side-other-${Date.now()}`;
    try {
      const cwd = join(mediaRoot, 'work');
      mkdirSync(join(cwd, '.git'), { recursive: true });
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
      writeFileSync(join(cwd, '.git', 'leak.png'), png);
      mkdirSync(attachmentsDir(convId), { recursive: true });
      writeFileSync(join(attachmentsDir(convId), 'generated-0000000000000001.png'), png);
      mkdirSync(sideAttachmentsDir(convId, 'th-a'), { recursive: true });
      writeFileSync(join(sideAttachmentsDir(convId, 'th-a'), 'generated-0000000000000002.png'), png);
      mkdirSync(sideAttachmentsDir(convId, 'th-b'), { recursive: true });
      writeFileSync(join(sideAttachmentsDir(convId, 'th-b'), 'generated-0000000000000003.png'), png);
      mkdirSync(attachmentsDir(otherConvId), { recursive: true });
      writeFileSync(join(attachmentsDir(otherConvId), 'generated-0000000000000004.png'), png);

      const dummyConv = {
        id: convId,
        title: 't',
        createdAt: 1,
        updatedAt: 1,
        settings: { cwd, mode: 'free', permission: 'read-only' },
        agents: [],
        messages: [],
        worktrees: {},
        sessions: {},
      } as unknown as Parameters<typeof sideFollowUpMediaRoots>[0];
      const rootsA = sideFollowUpMediaRoots(dummyConv, { id: 'th-a' });
      expect(Boolean(resolveMedia('generated-0000000000000002.png', rootsA))).toBe(
        feat.side_follow_up_media_allowed!(true, true, true, false, false, true),
      );
      expect(Boolean(resolveMedia('generated-0000000000000001.png', rootsA))).toBe(
        feat.side_follow_up_media_allowed!(true, true, true, true, false, true),
      );
      expect(Boolean(resolveMedia('generated-0000000000000003.png', rootsA))).toBe(
        feat.side_follow_up_media_allowed!(true, true, true, false, true, true),
      );
      expect(Boolean(resolveMedia('.git/leak.png', rootsA))).toBe(
        feat.side_follow_up_media_allowed!(true, true, true, false, false, false),
      );

      // Even when cwd === DATA_DIR (ancestor of all attachment directories), resolveSideFollowUpMedia() enforces strict isolation.
      const ancestorConv = { ...dummyConv, settings: { ...dummyConv.settings, cwd: DATA_DIR } };
      const thA = { id: 'th-a', conversationId: convId };
      const agentMsgA = { threadId: 'th-a', role: 'agent' as const };
      const userMsgA = { threadId: 'th-a', role: 'user' as const };
      expect(Boolean(resolveSideFollowUpMedia(ancestorConv, thA, agentMsgA, 'generated-0000000000000002.png'))).toBe(
        feat.side_follow_up_media_allowed!(true, true, true, false, false, true),
      );
      expect(Boolean(resolveSideFollowUpMedia(ancestorConv, thA, userMsgA, 'generated-0000000000000002.png'))).toBe(
        feat.side_follow_up_media_allowed!(true, true, false, false, false, true),
      );
      expect(Boolean(resolveSideFollowUpMedia(ancestorConv, thA, agentMsgA, `attachments/${convId}/generated-0000000000000001.png`))).toBe(
        feat.side_follow_up_media_allowed!(true, true, true, true, false, true),
      );
      expect(
        Boolean(resolveSideFollowUpMedia(ancestorConv, thA, agentMsgA, `attachments/${convId}.side/th-b/generated-0000000000000003.png`)),
      ).toBe(feat.side_follow_up_media_allowed!(true, true, true, false, true, true));
      expect(
        Boolean(resolveSideFollowUpMedia(ancestorConv, thA, agentMsgA, `attachments/${otherConvId}/generated-0000000000000004.png`)),
      ).toBe(feat.side_follow_up_media_allowed!(false, true, true, false, false, true));
    } finally {
      removeAttachments(convId);
      removeAttachments(otherConvId);
      rmSync(mediaRoot, { recursive: true, force: true });
    }

    // Exhaustive cross-check over all 2^4 = 16 combinations of side_follow_up_steps_allowed.
    for (let mask = 0; mask < 1 << 4; mask++) {
      const b = (i: number) => Boolean((mask >> i) & 1);
      const args = [b(0), b(1), b(2), b(3)] as const;
      const ts = sideFollowUpStepsAllowed({
        isSideFollowUp: args[0],
        sameAuthor: args[1],
        isTargetReply: args[2],
        isFreshSession: args[3],
      });
      expect(ts).toBe(feat.side_follow_up_steps_allowed!(...args));
    }

    // Drive real buildSideFollowUpPrompt() against side_follow_up_steps_allowed.
    const stepsConv = {
      id: 'c-steps',
      title: 'Steps check',
      createdAt: 1,
      updatedAt: 1,
      settings: { cwd: tmpdir(), mode: 'free', permission: 'read-only' },
      agents: [
        { id: 'a1', name: 'Alice', provider: 'claude', role: '' },
        { id: 'a2', name: 'Bob', provider: 'codex', role: '' },
      ],
      messages: [
        {
          id: 'm0',
          author: { kind: 'agent', agentId: 'a2' },
          createdAt: 1,
          status: 'done',
          parts: [
            { type: 'thinking', text: 'BOB_PRIVATE_THOUGHT_MUST_NOT_LEAK' },
            { type: 'text', text: 'Bob earlier reply' },
          ],
        },
        {
          id: 'm1',
          author: { kind: 'agent', agentId: 'a1' },
          createdAt: 2,
          status: 'done',
          parts: [
            { type: 'thinking', text: 'ALICE_PRIVATE_REASONING_TRACE' },
            { type: 'tool', id: 't1', name: 'Read', detail: 'src/auth.ts', status: 'done', output: 'timeout = 30s' },
            { type: 'text', text: 'Alice target reply' },
          ],
        },
      ],
      worktrees: {},
      sessions: {},
    } as unknown as Parameters<typeof buildSideFollowUpPrompt>[0]['conv'];
    const targetReply = stepsConv.messages[1]!;
    for (const sameAuthor of bools) {
      for (const fresh of bools) {
        const prompt = buildSideFollowUpPrompt({
          conv: stepsConv,
          reply: targetReply,
          thread: {
            id: 'th-steps',
            conversationId: 'c-steps',
            messageId: 'm1',
            agentId: sameAuthor ? 'a1' : 'a2',
            agentName: sameAuthor ? 'Alice' : 'Bob',
            provider: sameAuthor ? 'claude' : 'codex',
            kind: 'message',
            createdAt: 3,
            updatedAt: 3,
            messages: [],
          },
          question: 'Why did you choose 30s?',
          currentUserMessageId: 'sm-1',
          fresh,
        });
        const expectedTargetSteps = Boolean(feat.side_follow_up_steps_allowed!(true, sameAuthor, true, fresh));
        expect(prompt.includes('<target_reply_steps>')).toBe(expectedTargetSteps);
        expect(prompt.includes('ALICE_PRIVATE_REASONING_TRACE')).toBe(expectedTargetSteps);
        // Earlier message's thinking in <chat_context> NEVER leaks regardless of fresh/sameAuthor.
        expect(prompt.includes('BOB_PRIVATE_THOUGHT_MUST_NOT_LEAK')).toBe(
          Boolean(feat.side_follow_up_steps_allowed!(true, sameAuthor, false, fresh)),
        );
      }
    }
  });

  it('cross-checks allowReadOnlyCommand and CLI adapter entry points exhaustively against permissions.bend', async () => {
    const permMod = await load('permissions');
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-rocmd-')));
    const work = join(root, 'work');
    const secret = join(root, 'secret');
    mkdirSync(work, { recursive: true });
    mkdirSync(secret, { recursive: true });
    writeFileSync(join(work, 'a.txt'), 'ok');
    writeFileSync(join(secret, 'key.txt'), 'nope');
    try {
      const bools = [false, true] as const;
      for (const outsideSandbox of bools)
        for (const network of bools)
          for (const posixNonWin of bools)
            for (const isReadOnly of bools)
              for (const sandboxed of bools)
                for (const pathsContained of bools) {
                  const command = isReadOnly ? (pathsContained ? 'cat a.txt' : `cat ${join(secret, 'key.txt')}`) : 'touch a.txt';
                  const actual = allowReadOnlyCommand({
                    command,
                    sandboxed,
                    outsideSandbox,
                    network,
                    shell: posixNonWin ? 'posix' : 'other',
                    cwd: work,
                    protectedPaths: [secret],
                    platform: posixNonWin ? 'linux' : 'win32',
                  });
                  const bend = permMod.allow_read_only_command!(
                    outsideSandbox,
                    network,
                    posixNonWin,
                    isReadOnly,
                    sandboxed,
                    pathsContained,
                  );
                  expect(actual, JSON.stringify({ outsideSandbox, network, posixNonWin, isReadOnly, sandboxed, pathsContained })).toBe(
                    bend,
                  );
                }

      // Decouple shell vs platform independently: either non-POSIX shell on Linux or POSIX shell on Windows fails closed.
      for (const sandboxed of bools) {
        expect(allowReadOnlyCommand({ command: 'cat a.txt', sandboxed, shell: 'posix', cwd: work, platform: 'win32' })).toBe(
          permMod.allow_read_only_command!(false, false, false, true, sandboxed, true),
        );
        expect(allowReadOnlyCommand({ command: 'cat a.txt', sandboxed, shell: 'other', cwd: work, platform: 'linux' })).toBe(
          permMod.allow_read_only_command!(false, false, false, true, sandboxed, true),
        );
      }

      // Cross-check chained `cd` + safe `/dev/null` redirections against the Bend model (both sandboxed and unsandboxed).
      for (const sandboxed of bools) {
        expect(
          allowReadOnlyCommand({
            command: `cd '${work}' && ls 2>/dev/null | head -10`,
            sandboxed,
            shell: 'posix',
            cwd: work,
            protectedPaths: [secret],
            platform: 'linux',
          }),
        ).toBe(permMod.allow_read_only_command!(false, false, true, true, sandboxed, true));
        expect(
          allowReadOnlyCommand({
            command: `cd '${secret}' && cat key.txt 2>/dev/null`,
            sandboxed,
            shell: 'posix',
            cwd: work,
            protectedPaths: [secret],
            platform: 'linux',
          }),
        ).toBe(permMod.allow_read_only_command!(false, false, true, true, sandboxed, false));
      }

      // Cross-check real adapter entry points against the Bend model on Linux POSIX.
      const roInWork = 'cat a.txt';
      const roOutside = `cat ${join(secret, 'key.txt')}`;
      const writeCmd = 'touch a.txt';
      expect(
        claudeAutoAllowsReadOnly('Bash', { command: roInWork }, { outsideSandbox: false, sandboxed: true, cwd: work, platform: 'linux' }),
      ).toBe(permMod.allow_read_only_command!(false, false, true, true, true, true));
      expect(
        claudeAutoAllowsReadOnly('Bash', { command: roInWork }, { outsideSandbox: true, sandboxed: true, cwd: work, platform: 'linux' }),
      ).toBe(permMod.allow_read_only_command!(true, false, true, true, true, true));
      expect(
        antigravityPermissionDecision(
          'read-only',
          { name: 'run_command', kind: 'execute', rawInput: { CommandLine: roInWork } },
          work,
          [],
          [secret],
          undefined,
          [],
          undefined,
          'linux',
        ).run === 'allow',
      ).toBe(permMod.allow_read_only_command!(false, false, true, true, false, true));
      expect(
        antigravityPermissionDecision(
          'edit',
          { name: 'run_command', kind: 'execute', rawInput: { CommandLine: roOutside } },
          work,
          [],
          [secret],
          undefined,
          [],
          undefined,
          'linux',
        ).run === 'allow',
      ).toBe(permMod.allow_read_only_command!(false, false, true, true, false, false));
      expect(grokPermissionDecision('read-only', { kind: 'execute', rawInput: { command: roInWork } }, 'linux').allow).toBe(
        permMod.allow_read_only_command!(false, false, true, true, true, true),
      );
      expect(grokPermissionDecision('read-only', { kind: 'execute', rawInput: { command: writeCmd } }, 'linux').allow).toBe(
        permMod.allow_read_only_command!(false, false, true, false, true, true),
      );
      expect(
        copilotPermissionDecision('read-only', { kind: 'execute', rawInput: { command: roInWork } }, work, [], [secret], undefined, 'linux')
          .run === 'allow',
      ).toBe(permMod.allow_read_only_command!(false, false, true, true, true, true));
      expect(
        musePermissionDecision('read-only', { name: 'bash', kind: 'execute', rawInput: { command: roInWork } }, work, [], [secret], 'linux')
          .run === 'allow',
      ).toBe(permMod.allow_read_only_command!(false, false, true, true, true, true));
      expect(
        musePermissionDecision(
          'read-only',
          { name: 'bash', kind: 'execute', network: true, rawInput: { command: roInWork } },
          work,
          [],
          [secret],
          'linux',
        ).run === 'allow',
      ).toBe(permMod.allow_read_only_command!(false, true, true, true, true, true));
      expect(acpPermissionDecision('read-only', { kind: 'execute', title: roInWork, command: roInWork }, 'OpenCode', 'linux').allow).toBe(
        permMod.allow_read_only_command!(false, false, true, true, true, true),
      );
      expect(acpPermissionDecision('read-only', { kind: 'execute', title: writeCmd, command: writeCmd }, 'OpenCode', 'linux').allow).toBe(
        permMod.allow_read_only_command!(false, false, true, false, true, true),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('cross-checks Bend npm CLI installer script policy, Copilot BYOK isolation, and endpoint context warnings against real TS code', async () => {
    const secMod = await load('security');

    // 1. npm CLI installer script policy (`CLI_RECIPES` + `npmInstallArgs`).
    for (const [provider, recipe] of Object.entries(CLI_RECIPES)) {
      if (recipe.method !== 'npm') continue;
      const hasAllow = Boolean(recipe.allowScripts?.length);
      const policy = secMod.npm_install_script_policy!(hasAllow);
      const args = npmInstallArgs([], '/tmp/cli', '/tmp/cache', recipe);
      expect(args, provider).toContain('--strict-allow-scripts=false');
      expect(args, provider).not.toContain('--dangerously-allow-all-scripts');
      expect(args, provider).not.toContain('--dangerously-allow-all-scripts=true');
      if (hasAllow) expect(args, provider).toContain('--dangerously-allow-all-scripts=false');
      const allowedList = args.filter((a) => a.startsWith('--allow-scripts=')).map((a) => a.slice('--allow-scripts='.length));
      const allowedSet = new Set(allowedList);
      const ignoresAll = args.includes('--ignore-scripts');
      const exactAllowlist = hasAllow
        ? allowedSet.size === recipe.allowScripts!.length && recipe.allowScripts!.every((pkg) => allowedSet.has(pkg))
        : allowedSet.size === 0;
      expect(exactAllowlist, `${provider} exactAllowlist`).toBe(true);
      const allowsOwn = hasAllow && !ignoresAll && recipe.allowScripts!.every((pkg) => allowedSet.has(pkg));
      const allowsUnlisted = !ignoresAll && allowedList.some((pkg) => !recipe.allowScripts?.includes(pkg));
      expect(allowsOwn, `${provider} own`).toBe(secMod.npm_script_runs_for!(policy, true));
      expect(allowsUnlisted, `${provider} unlisted`).toBe(secMod.npm_script_runs_for!(policy, false));
      expect(ignoresAll, `${provider} ignoresAll`).toBe(!hasAllow);
    }

    // 2. `installerEnv()` strips nesting markers, npm lifecycle vars, and npm script/prefix overrides.
    const sampleInstallerEnv: Record<string, { value: string; kind: string }> = {
      CLAUDECODE: { value: '1', kind: 'InstallerNesting' },
      npm_lifecycle_event: { value: 'start', kind: 'InstallerNpmLifecycle' },
      npm_config_prefix: { value: '/bad', kind: 'InstallerNpmScriptOrPrefixOverride' },
      npm_config_ignore_scripts: { value: 'true', kind: 'InstallerNpmScriptOrPrefixOverride' },
      NPM_CONFIG_IGNORE_SCRIPTS: { value: 'true', kind: 'InstallerNpmScriptOrPrefixOverride' },
      npm_config_strict_allow_scripts: { value: 'true', kind: 'InstallerNpmScriptOrPrefixOverride' },
      npm_config_allow_scripts: { value: 'evil-pkg', kind: 'InstallerNpmScriptOrPrefixOverride' },
      npm_config_dangerously_allow_all_scripts: { value: 'true', kind: 'InstallerNpmScriptOrPrefixOverride' },
      npm_config_registry: { value: 'https://registry.example', kind: 'InstallerPlainVar' },
      PATH: { value: '/usr/bin', kind: 'InstallerPlainVar' },
    };
    const rawEnv = Object.fromEntries(Object.entries(sampleInstallerEnv).map(([k, v]) => [k, v.value]));
    const cleaned = installerEnv(rawEnv);
    for (const [k, { kind }] of Object.entries(sampleInstallerEnv)) {
      expect(Object.hasOwn(cleaned, k), k).toBe(secMod.installer_env_keeps!({ $: kind }));
    }

    // 3. `copilotEnv()` clears every inherited `COPILOT_PROVIDER_*` (including unlisted and mixed-case) and `COPILOT_MODEL` on endpoint runs.
    const extraByokVars = ['COPILOT_PROVIDER_FUTURE_FLAG', 'copilot_provider_max_prompt_tokens', 'copilot_model'] as const;
    const allInheritedByokKeys = [...COPILOT_PROVIDER_VARS, ...extraByokVars];
    const inheritedByok = Object.fromEntries(allInheritedByokKeys.map((k) => [k, `inherited-${k}`]));
    const endpoint = {
      id: 'lab/qwen',
      model: 'qwen',
      endpoint: { id: 'lab', name: 'Lab', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen'] },
    };
    const epEnv = copilotEnv({ ...inheritedByok, PATH: '/usr/bin' }, '/run', [], endpoint);
    for (const k of allInheritedByokKeys) {
      const keptInherited = epEnv[k] === `inherited-${k}`;
      const cls =
        k === 'COPILOT_PROVIDER_BASE_URL' || k === 'COPILOT_PROVIDER_TYPE' || k === 'COPILOT_PROVIDER_WIRE_API' || k === 'COPILOT_MODEL'
          ? 'CopilotByokSetByRun'
          : 'CopilotByokOther';
      expect(keptInherited, k).toBe(secMod.copilot_endpoint_keeps_inherited!({ $: cls }));
    }
    expect(epEnv.PATH === '/usr/bin').toBe(secMod.copilot_endpoint_keeps_inherited!({ $: 'CopilotNonByok' }));

    // 3b. Cline 3.0.77 `CLINE_TRUST_WORKSPACE` boundary: cleared on agent runs and catalog probes, allowed only in read-only native config listing.
    const clineProbe = clineProbeEnv({ CLINE_TRUST_WORKSPACE: '1', CLINE_DIR: '/h/config', PATH: '/usr/bin' });
    expect(CLINE_EMPTY_ENV).toContain('CLINE_TRUST_WORKSPACE');
    expect(clineProbe.CLINE_TRUST_WORKSPACE === '1').toBe(secMod.cline_trust_workspace_allowed!({ $: 'ClineCatalogProbe' }));
    const clineTmp = mkdtempSync(join(tmpdir(), 'bend-cline-trust-'));
    try {
      const home = clineHome(join(clineTmp, 'home'), join(clineTmp, 'state'));
      const runEnv: NodeJS.ProcessEnv = { ...home.env, CLINE_TRUST_WORKSPACE: '1', PATH: '/usr/bin' };
      prepareCline({
        o: {
          cwd: clineTmp,
          prompt: 'hi',
          systemPrompt: '',
          permission: 'read-only',
          model: 'openai/gpt-5',
          backends: { apis: { openai: 'sk-test' }, endpoints: [] },
          env: runEnv,
          bin: 'cline',
          signal: new AbortController().signal,
          onEvent: () => undefined,
        },
        run: {
          id: 'openai/gpt-5',
          kind: 'openai',
          backend: 'openai',
          model: 'gpt-5',
          env: { OPENAI_API_KEY: 'sk-test' },
          hosts: ['api.openai.com'],
          backends: { apis: { openai: 'sk-test' }, endpoints: [] },
        },
        env: runEnv,
        home: { ...home, state: join(clineTmp, 'state'), root: join(clineTmp, 'home') },
        tmpDir: join(clineTmp, 'tmp'),
        sandboxed: true,
        state: {},
      });
      expect(runEnv.CLINE_TRUST_WORKSPACE === '1').toBe(secMod.cline_trust_workspace_allowed!({ $: 'ClineAgentRun' }));
      expect(secMod.cline_trust_workspace_allowed!({ $: 'ClineNativeConfigProbe' })).toBe(true);
    } finally {
      rmSync(clineTmp, { recursive: true, force: true });
    }

    // 4. `showsEndpointContextWarning()` matches Bend's `endpoint_context_warning_shown` across every provider.
    for (const p of PROVIDERS) {
      const catalog = {
        provider: p,
        models: [
          { id: 'openai/gpt-5', label: 'GPT-5' },
          { id: 'lab/qwen', label: 'qwen', ...(isOpenProvider(p) ? {} : { endpoint: 'lab' }) },
        ],
        fetchedAt: 0,
      };
      const ignores = endpointContextIgnored(p);
      expect(ENDPOINT_CONTEXT_IGNORED.includes(p), p).toBe(ignores);
      expect(showsEndpointContextWarning(catalog, 'lab/qwen'), `${p} endpoint`).toBe(secMod.endpoint_context_warning_shown!(ignores, true));
      expect(showsEndpointContextWarning(catalog, 'openai/gpt-5'), `${p} non-endpoint`).toBe(
        secMod.endpoint_context_warning_shown!(ignores, false),
      );
    }
  });

  it('checks curated tool recommendations, on-demand attachment, and no-auto-upgrade against recommendedTools.ts', async () => {
    const featMod = await load('features');
    const bools = [false, true];
    for (const inCat of bools)
      for (const applied of bools)
        for (const disabled of bools) {
          expect(canProposeRecommendation(inCat, applied, disabled), JSON.stringify({ inCat, applied, disabled })).toBe(
            featMod.rec_can_propose!(inCat, applied, disabled),
          );
        }
    for (const inCat of bools)
      for (const onPlan of bools)
        for (const disabled of bools)
          for (const userSel of bools)
            for (const autoC of bools) {
              expect(
                canApplyPlanRecommendation(inCat, onPlan, disabled, userSel, autoC),
                JSON.stringify({ inCat, onPlan, disabled, userSel, autoC }),
              ).toBe(featMod.rec_can_apply_on_plan!(inCat, onPlan, disabled, userSel, autoC));
            }
    for (const autoC of bools) {
      expect(shouldAwaitPlanConfirmation(autoC), `autoC=${autoC}`).toBe(featMod.rec_should_await_confirmation!(autoC));
      for (const hasRecs of bools) {
        expect(shouldAutoApplyPlanRecommendations(autoC, hasRecs), JSON.stringify({ autoC, hasRecs })).toBe(
          featMod.rec_should_auto_apply_on_plan!(autoC, hasRecs),
        );
      }
      for (const forSched of bools) {
        expect(canAutoProceedPlan(autoC, forSched), JSON.stringify({ autoC, forSched })).toBe(
          featMod.rec_can_auto_proceed_plan!(autoC, forSched),
        );
      }
    }
    for (const exists of bools) {
      expect(mayOverwriteExistingSkill(exists), `exists=${exists}`).toBe(featMod.rec_may_overwrite_skill!(exists));
    }
    for (const inLib of bools)
      for (const onDemand of bools)
        for (const usable of bools) {
          expect(canAttachOnDemandTool(inLib, onDemand, usable), JSON.stringify({ inLib, onDemand, usable })).toBe(
            featMod.rec_can_attach_on_demand!(inLib, onDemand, usable),
          );
        }
    for (const isOAuth of bools)
      for (const signedIn of bools)
        for (const unreadable of bools) {
          expect(canHandCatalogMcpToAgent(isOAuth, signedIn, unreadable), JSON.stringify({ isOAuth, signedIn, unreadable })).toBe(
            featMod.rec_can_hand_catalog_mcp!(isOAuth, signedIn, unreadable),
          );
        }
    for (const registered of bools)
      for (const dirOk of bools)
        for (const fileOk of bools)
          for (const valid of bools) {
            expect(canEditLibrarySkill(registered, dirOk, fileOk, valid), JSON.stringify({ registered, dirOk, fileOk, valid })).toBe(
              featMod.rec_can_edit_library_skill!(registered, dirOk, fileOk, valid),
            );
          }
    for (const isCli of bools) {
      expect(canAutoInstallCli(isCli), `isCli=${isCli}`).toBe(featMod.rec_can_auto_install_cli!(isCli));
    }
    for (const inCat of bools)
      for (const isCli of bools)
        for (const hasRecipe of bools)
          for (const userClicked of bools)
            for (const disabled of bools) {
              expect(
                canInstallRecommendedCli(inCat, isCli, hasRecipe, userClicked, disabled),
                JSON.stringify({ inCat, isCli, hasRecipe, userClicked, disabled }),
              ).toBe(featMod.rec_can_install_cli!(inCat, isCli, hasRecipe, userClicked, disabled));
            }
    for (const inCat of bools)
      for (const isCli of bools)
        for (const relayManaged of bools)
          for (const userClicked of bools) {
            expect(
              canRemoveRecommendedCli(inCat, isCli, relayManaged, userClicked),
              JSON.stringify({ inCat, isCli, relayManaged, userClicked }),
            ).toBe(featMod.rec_can_remove_cli!(inCat, isCli, relayManaged, userClicked));
          }
    for (const inCat of bools)
      for (const hasTpl of bools)
        for (const userOk of bools)
          for (const dirOk of bools)
            for (const exists of bools)
              for (const hostsEmpty of bools) {
                expect(
                  canMaterializeCommandTemplate(inCat, hasTpl, userOk, dirOk, exists, hostsEmpty),
                  JSON.stringify({ inCat, hasTpl, userOk, dirOk, exists, hostsEmpty }),
                ).toBe(featMod.rec_can_materialize_script!(inCat, hasTpl, userOk, dirOk, exists, hostsEmpty));
              }
  });

  it('cross-checks ProjectBriefDialog post-save action and discovery lead tracking against Bend projects.bend', async () => {
    const projects = await load('projects');
    const bools = [false, true] as const;

    // 1. briefSaveAction vs Proj.brief_save_action (all 8 combinations)
    const tagToAction = (v: unknown) => {
      const tag = (v as { $?: string })?.$;
      if (tag === 'BriefSavePlan') return 'plan';
      if (tag === 'BriefSaveAdjust') return 'adjust';
      return 'none';
    };
    for (const hasExecutionTasks of bools) {
      for (const runFollowUp of bools) {
        for (const userAnsweredLead of bools) {
          const bendVal = projects.brief_save_action!(hasExecutionTasks, runFollowUp, userAnsweredLead);
          const actual = briefSaveAction(hasExecutionTasks, runFollowUp, userAnsweredLead);
          expect(actual, JSON.stringify({ hasExecutionTasks, runFollowUp, userAnsweredLead })).toBe(tagToAction(bendVal));
          expect(actual === 'plan').toBe(projects.is_brief_save_plan!(bendVal));
        }
      }
    }

    // 2. tracksDiscoveryLead vs Proj.discovery_lead_tracks (all 24 combinations)
    const followModes = [
      [true, 'LeadFollowOn'],
      [false, 'LeadFollowPinned'],
      [undefined, 'LeadFollowLegacy'],
    ] as const;
    for (const isDiscovery of bools) {
      for (const soleMember of bools) {
        for (const [followsLead, tag] of followModes) {
          for (const legacyName of bools) {
            const first: AgentConfig = {
              id: 'a1',
              name: legacyName ? '首席成員' : 'CustomReviewer',
              provider: 'claude',
              role: 'role',
              ...(followsLead !== undefined ? { followsLead } : {}),
            };
            const agents: AgentConfig[] = soleMember ? [first] : [first, { id: 'a2', name: 'Helper', provider: 'codex', role: 'helper' }];
            const conv = {
              ...(isDiscovery ? { taskRole: 'discovery' as const } : {}),
              agents,
            };
            expect(tracksDiscoveryLead(conv), JSON.stringify({ isDiscovery, soleMember, followsLead, legacyName })).toBe(
              projects.discovery_lead_tracks!(isDiscovery, soleMember, { $: tag }, legacyName),
            );
          }
        }
      }
    }

    // 3. Background brief synthesis state machine vs Bend projects.bend (all combinations)
    const synthStates = [
      [undefined, 'BriefSynthIdle'],
      ['synthesizing' as const, 'BriefSynthRunning'],
      ['ready' as const, 'BriefSynthReady'],
      ['failed' as const, 'BriefSynthFailed'],
    ] as const;
    for (const [state, tag] of synthStates) {
      for (const force of bools) {
        const bendVal = projects.brief_synthesis_start_action!({ $: tag }, force) as { $?: string };
        const actual = briefSynthesisStartAction(state ? { state } : undefined, force);
        expect(actual, JSON.stringify({ state, force })).toBe(bendVal?.$ === 'BriefStartReuse' ? 'reuse' : 'start');
        expect(actual === 'start').toBe(projects.is_brief_start_run!(bendVal));
      }
    }
    for (const ctrlOk of bools) {
      for (const verOk of bools) {
        for (const groupOk of bools) {
          for (const projActive of bools) {
            expect(
              briefSynthesisCommitAllowed(ctrlOk, verOk, groupOk, projActive),
              JSON.stringify({ ctrlOk, verOk, groupOk, projActive }),
            ).toBe(projects.brief_synthesis_commit_allowed!(ctrlOk, verOk, groupOk, projActive));
          }
        }
      }
    }
    for (const [state, tag] of synthStates) {
      for (const verOk of bools) {
        for (const targetReady of bools) {
          const current = state ? { state, version: verOk ? 'v1' : 'v2' } : undefined;
          const kind = targetReady ? 'brief' : 'briefError';
          expect(briefHeldPushValid(current, 'v1', kind), JSON.stringify({ state, verOk, targetReady })).toBe(
            projects.brief_synthesis_held_push_valid!({ $: tag }, verOk, targetReady),
          );
        }
      }
    }
    for (const hasExisting of bools) {
      for (const openedFromLink of bools) {
        for (const userAnsweredLead of bools) {
          expect(
            briefDialogShouldAutoStart(hasExisting, openedFromLink, userAnsweredLead),
            JSON.stringify({ hasExisting, openedFromLink, userAnsweredLead }),
          ).toBe(projects.brief_synthesis_deep_link_autostarts!(hasExisting, openedFromLink, userAnsweredLead));
        }
      }
    }
    for (const [state, tag] of synthStates) {
      expect(briefDialogVisible(state), JSON.stringify({ state })).toBe(projects.brief_dialog_visible!({ $: tag }));
      expect(briefSynthesisClearedOnRewind(state ? { state } : undefined), JSON.stringify({ state })).toBe(
        projects.brief_synthesis_should_clear_on_rewind!({ $: tag }),
      );
      expect((projects.brief_synthesis_on_rewind!({ $: tag }) as { $?: string }).$).toBe('BriefSynthIdle');
    }
    for (const hadSynthesis of bools) {
      for (const hasSynthesis of bools) {
        for (const saving of bools) {
          for (const stopping of bools) {
            for (const manualOverride of bools) {
              expect(
                briefDialogShouldCloseOnClear({ hadSynthesis, hasSynthesis, saving, stopping, manualOverride }),
                JSON.stringify({ hadSynthesis, hasSynthesis, saving, stopping, manualOverride }),
              ).toBe(projects.brief_dialog_should_close_on_clear!(hadSynthesis, hasSynthesis, saving, stopping, manualOverride));
            }
          }
        }
      }
    }

    // 3b. Real-code Orchestrator cross-check for brief_synthesis_on_rewind across both resend & retry and all 4 BriefSynthStates.
    const rewindDb = openDatabase(':memory:');
    const rewindDir = mkdtempSync(join(tmpdir(), 'relay-bend-brief-rewind-'));
    const origClaudeForRewind = runners.claude;
    runners.claude = {
      ...origClaudeForRewind,
      run: async (opts) => {
        opts.onEvent({ type: 'text', text: 'Re-answered' });
        return { sessionId: 'sess-bend-rewind', costUsd: 0 };
      },
    };
    try {
      const store = new Store(rewindDb);
      const settings = new SettingsStore(rewindDb);
      const hub = new Hub();
      const orch = new Orchestrator(store, hub, settings);
      store.createGroup({ id: 'g-brief-rewind', name: 'Brief Rewind' });
      store.setTaskGroup('g-brief-rewind', true, 'Goal', 1, { start: 'clarify' });
      for (const action of ['resend', 'retry'] as const) {
        for (const [state, tag] of synthStates) {
          const cid = `c-br-${action}-${tag}`;
          store.create({
            id: cid,
            title: cid,
            createdAt: 1,
            updatedAt: 1,
            agents: [{ id: 'a1', name: 'Lead', provider: 'claude', role: '' }],
            settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: rewindDir },
            messages: [
              { id: `${cid}-u1`, createdAt: 1, status: 'done', author: { kind: 'user' }, parts: [{ type: 'text', text: 'Q1' }] },
              {
                id: `${cid}-a1`,
                createdAt: 2,
                status: 'done',
                author: { kind: 'agent', agentId: 'a1' },
                parts: [{ type: 'text', text: 'A1' }],
              },
              { id: `${cid}-u2`, createdAt: 3, status: 'done', author: { kind: 'user' }, parts: [{ type: 'text', text: 'Q2' }] },
            ],
            agentState: {},
            worktrees: {},
            taskRole: 'discovery',
          });
          store.moveToGroup(cid, 'g-brief-rewind');
          store.setTaskRole(cid, 'discovery');
          let resolveLate: ((v: { goal: string; brief: string; summary: string }) => void) | undefined;
          if (state === 'synthesizing') {
            vi.spyOn(orch.drafts, 'projectBrief').mockImplementationOnce(
              () =>
                new Promise((resolve) => {
                  resolveLate = resolve;
                }),
            );
            await orch.startProjectBriefSynthesis('g-brief-rewind', cid);
          } else if (state) {
            store.setBriefSynthesis(cid, {
              version: `v-${cid}`,
              groupId: 'g-brief-rewind',
              conversationId: cid,
              state,
              ...(state === 'ready' ? { draft: { goal: 'G', brief: 'B', summary: 'S' } } : { error: 'Failed' }),
              at: 10,
            });
          }
          if (action === 'resend') await orch.resend(cid, `${cid}-u1`, 'Edited Q1');
          else await orch.retry(cid, `${cid}-a1`);
          await vi.waitFor(() => expect(orch.isRunning(cid)).toBe(false));
          resolveLate?.({ goal: 'Late', brief: 'Late', summary: 'Late' });
          await orch.briefSynthesesSettled();
          const bendNext = projects.brief_synthesis_on_rewind!({ $: tag }) as { $?: string };
          const actualAfter = store.briefSynthesis(cid)?.state;
          expect(actualAfter === undefined ? 'BriefSynthIdle' : actualAfter, JSON.stringify({ action, state })).toBe(bendNext.$);
        }
      }
      orch.stopAll();
    } finally {
      runners.claude = origClaudeForRewind;
      rewindDb.close();
      rmSync(rewindDir, { recursive: true, force: true });
    }

    // 4. Discovery clarification answer-before-plan & single-lead follow-up route vs Bend projects.bend
    for (const isDiscovery of bools) {
      for (const running of bools) {
        for (const userAnsweredLead of bools) {
          expect(
            discoveryCanStartSynthesis(isDiscovery, running, userAnsweredLead),
            JSON.stringify({ isDiscovery, running, userAnsweredLead }),
          ).toBe(projects.discovery_can_start_synthesis!(isDiscovery, running, userAnsweredLead));
        }
      }
    }
    for (const isDiscovery of bools) {
      for (const connected of bools) {
        for (const running of bools) {
          for (const userAnsweredLead of bools) {
            for (const hasExistingSynthesis of bools) {
              expect(
                discoveryBarActionAllowed(isDiscovery, connected, running, userAnsweredLead, hasExistingSynthesis),
                JSON.stringify({ isDiscovery, connected, running, userAnsweredLead, hasExistingSynthesis }),
              ).toBe(projects.discovery_bar_action_allowed!(isDiscovery, connected, running, userAnsweredLead, hasExistingSynthesis));
            }
          }
        }
      }
    }
    for (const startClarify of bools) {
      for (const hasExecTasks of bools) {
        for (const hasDiscovery of bools) {
          for (const anyDiscoveryAnswered of bools) {
            expect(
              projectClarificationBlocksPlan({ startClarify, hasExecTasks, hasDiscovery, anyDiscoveryAnswered }),
              JSON.stringify({ startClarify, hasExecTasks, hasDiscovery, anyDiscoveryAnswered }),
            ).toBe(projects.project_clarification_blocks_plan!(startClarify, hasExecTasks, hasDiscovery, anyDiscoveryAnswered));
          }
        }
      }
    }
    const discKinds = ['DiscLeadDone', 'DiscLeadOther', 'DiscUserAnswer', 'DiscRelayOrEmpty', 'DiscSystem'] as const;
    const msgOfKind = (kind: (typeof discKinds)[number]): DiscoveryMessageLike => {
      switch (kind) {
        case 'DiscLeadDone':
          return { author: { kind: 'agent', agentId: 'a1' }, status: 'done', parts: [{ type: 'text', text: 'Q?' }] };
        case 'DiscLeadOther':
          return { author: { kind: 'agent', agentId: 'a1' }, status: 'error', parts: [{ type: 'text', text: 'err' }] };
        case 'DiscUserAnswer':
          return { author: { kind: 'user' }, status: 'done', parts: [{ type: 'text', text: 'Answer' }] };
        case 'DiscRelayOrEmpty':
          return {
            author: { kind: 'user' },
            status: 'done',
            suggested: true,
            openingSource: 'project',
            parts: [{ type: 'text', text: 'Auto opening' }],
          };
        case 'DiscSystem':
          return { author: { kind: 'system' }, status: 'done', parts: [{ type: 'text', text: 'Notice' }] };
      }
    };
    const toBendList = (seq: readonly (typeof discKinds)[number][]): unknown =>
      seq.reduceRight<unknown>((tail, k) => ({ $: 'Con', head: { $: k }, tail }), { $: 'Nil' });
    const checkSeq = (seq: (typeof discKinds)[number][]) => {
      expect(hasUserAnsweredDiscoveryLead(seq.map(msgOfKind)), seq.join(',')).toBe(projects.discovery_user_answered_lead!(toBendList(seq)));
      if (seq.length < 4) {
        for (const k of discKinds) checkSeq([...seq, k]);
      }
    };
    checkSeq([]);

    for (const isDiscovery of bools) {
      for (const multiMember of bools) {
        const expected = projects.discovery_shows_follow_up_route!(isDiscovery, multiMember);
        expect(discoveryShowsFollowUpRoute(isDiscovery, multiMember ? 2 : 1), JSON.stringify({ isDiscovery, multiMember })).toBe(expected);
        const agents: AgentConfig[] = multiMember
          ? [
              { id: 'a1', name: 'Lead', provider: 'claude', role: '' },
              { id: 'a2', name: 'Helper', provider: 'codex', role: '' },
            ]
          : [{ id: 'a1', name: 'Lead', provider: 'claude', role: '' }];
        const sources = followUpSources({
          ...(isDiscovery ? { taskRole: 'discovery' as const } : {}),
          agents,
          messages: [
            { id: 'u1', author: { kind: 'user' }, createdAt: 1, status: 'done', parts: [{ type: 'text', text: 'Hi' }] },
            { id: 'r1', author: { kind: 'agent', agentId: 'a1' }, createdAt: 2, status: 'done', parts: [{ type: 'text', text: 'Reply' }] },
          ],
        });
        expect(sources.length > 0, JSON.stringify({ isDiscovery, multiMember })).toBe(expected);
      }
    }

    const synthPairs = [
      [undefined, { $: 'DiscSynthNone' }],
      ['synthesizing', { $: 'DiscSynthRunning' }],
      ['ready', { $: 'DiscSynthReady' }],
      ['failed', { $: 'DiscSynthFailed' }],
    ] as const;
    const planPairs = [
      [undefined, { $: 'DiscPlanNone' }],
      ['planning', { $: 'DiscPlanPlanning' }],
      ['starting', { $: 'DiscPlanStarting' }],
      ['proposed', { $: 'DiscPlanProposed' }],
      ['failed', { $: 'DiscPlanFailed' }],
    ] as const;
    const modeTag: Record<string, string> = {
      synthesizing: 'BarSynthesizing',
      ready: 'BarReady',
      failed: 'BarFailed',
      'plan-planning': 'BarPlanPlanning',
      'plan-starting': 'BarPlanStarting',
      'plan-proposed': 'BarPlanProposed',
      'with-tasks': 'BarWithTasks',
      initial: 'BarInitial',
    };
    for (const [synthState, bendSynth] of synthPairs) {
      for (const [planState, bendPlan] of planPairs) {
        for (const hasExecutionTasks of bools) {
          const tsMode = discoveryBarMode({ synthState, planState, hasExecutionTasks });
          const bendMode = projects.discovery_bar_mode!(bendSynth, bendPlan, hasExecutionTasks) as { $: string };
          expect(modeTag[tsMode], JSON.stringify({ synthState, planState, hasExecutionTasks })).toBe(bendMode.$);
        }
      }
    }

    // 4b. discovery_shows_composer and discovery_is_completed across all 2 x 8 x 2 = 32 combinations.
    const modePairs = [
      ['synthesizing', { $: 'BarSynthesizing' }],
      ['ready', { $: 'BarReady' }],
      ['failed', { $: 'BarFailed' }],
      ['plan-planning', { $: 'BarPlanPlanning' }],
      ['plan-starting', { $: 'BarPlanStarting' }],
      ['plan-proposed', { $: 'BarPlanProposed' }],
      ['with-tasks', { $: 'BarWithTasks' }],
      ['initial', { $: 'BarInitial' }],
    ] as const;
    for (const isDiscovery of bools) {
      for (const [tsMode, bendMode] of modePairs) {
        for (const active of bools) {
          expect(discoveryShowsComposer(isDiscovery, tsMode, active), JSON.stringify({ isDiscovery, tsMode, active })).toBe(
            projects.discovery_shows_composer!(isDiscovery, bendMode, active),
          );
          expect(discoveryIsCompleted(isDiscovery, tsMode, active), JSON.stringify({ isDiscovery, tsMode, active })).toBe(
            projects.discovery_is_completed!(isDiscovery, bendMode, active),
          );
        }
      }
    }

    // 5. Runtime HTTP + Orchestrator cross-check for project_clarification_blocks_plan across all 16 combinations.
    const gateDb = openDatabase(':memory:');
    const gateDir = mkdtempSync(join(tmpdir(), 'relay-bend-clarify-gate-'));
    try {
      const store = new Store(gateDb);
      const settings = new SettingsStore(gateDb);
      const hub = new Hub();
      const orch = new Orchestrator(store, hub, settings);
      const app = createApp({ auth: null, store, settings, hub, orchestrator: orch, providers: new ProviderService(settings) });
      const planSpy = vi.spyOn(orch.drafts, 'project').mockResolvedValue({
        direction: 'Split cleanly',
        threads: [{ title: 'Task A', purpose: 'Do A', message: 'Start A' }],
        meta: { durationMs: 10 },
      });
      const headers = { Host: '127.0.0.1:8789', Origin: 'http://127.0.0.1:8789', 'Content-Type': 'application/json' };
      let idx = 0;
      for (const startClarify of bools) {
        for (const hasExecTasks of bools) {
          for (const hasDiscovery of bools) {
            for (const anyDiscoveryAnswered of bools) {
              if (!hasDiscovery && anyDiscoveryAnswered) continue;
              const gid = `g-clarify-gate-${idx++}`;
              store.createGroup({ id: gid, name: gid });
              store.setTaskGroup(gid, true, 'Ship feature', 1, { start: startClarify ? 'clarify' : 'review' });
              if (hasExecTasks) {
                const execId = `${gid}-exec`;
                store.create({
                  id: execId,
                  title: 'Exec task',
                  createdAt: 1,
                  updatedAt: 1,
                  agents: [],
                  settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: gateDir },
                  messages: [],
                  agentState: {},
                  worktrees: {},
                });
                store.moveToGroup(execId, gid);
              }
              if (hasDiscovery) {
                const discId = `${gid}-disc`;
                const msgs: ChatMessage[] = [
                  {
                    id: `${discId}-open`,
                    createdAt: 1,
                    status: 'done',
                    author: { kind: 'user' },
                    suggested: true,
                    openingSource: 'project',
                    parts: [{ type: 'text', text: 'Opening' }],
                  },
                  {
                    id: `${discId}-lead`,
                    createdAt: 2,
                    status: 'done',
                    author: { kind: 'agent', agentId: 'a1' },
                    parts: [{ type: 'text', text: 'What are the constraints?' }],
                  },
                  ...(anyDiscoveryAnswered
                    ? [
                        {
                          id: `${discId}-ans`,
                          createdAt: 3,
                          status: 'done' as const,
                          author: { kind: 'user' as const },
                          parts: [{ type: 'text' as const, text: 'Keep it local only.' }],
                        },
                      ]
                    : []),
                ];
                store.create({
                  id: discId,
                  title: 'Clarify',
                  createdAt: 1,
                  updatedAt: 1,
                  agents: [{ id: 'a1', name: 'Lead', provider: 'claude', role: '' }],
                  settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: gateDir },
                  messages: msgs,
                  agentState: {},
                  worktrees: {},
                  taskRole: 'discovery',
                });
                store.moveToGroup(discId, gid);
                store.setTaskRole(discId, 'discovery');
              }
              const blocked = projects.project_clarification_blocks_plan!(startClarify, hasExecTasks, hasDiscovery, anyDiscoveryAnswered);
              const boardRes = await app.request(`/api/groups/${gid}/task`, { headers: { Host: headers.Host } });
              expect(boardRes.status).toBe(200);
              const board = (await boardRes.json()) as { clarificationPending?: boolean };
              expect(Boolean(board.clarificationPending), gid).toBe(blocked);

              const callsBefore = planSpy.mock.calls.length;
              const planRes = await app.request(`/api/groups/${gid}/task/plan`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ mode: 'review' }),
              });
              expect(planRes.status, gid).toBe(blocked ? 409 : 200);
              if (blocked) {
                expect(store.taskPlan(gid), gid).toBeUndefined();
                expect(planSpy.mock.calls.length, gid).toBe(callsBefore);
                const startRes = await app.request(`/api/groups/${gid}/task/plan/start`, {
                  method: 'POST',
                  headers,
                  body: JSON.stringify({ threads: [{ title: 'Bypass', purpose: 'Bypass', message: 'Do it' }] }),
                });
                expect(startRes.status, gid).toBe(409);
                const adjRes = await app.request(`/api/groups/${gid}/task/adjustments`, {
                  method: 'POST',
                  headers,
                  body: JSON.stringify({ version: null, request: 'Bypass via adjustments', initial: true }),
                });
                expect(adjRes.status, gid).toBe(409);
                const putStartRes = await app.request(`/api/groups/${gid}/task`, {
                  method: 'PUT',
                  headers,
                  body: JSON.stringify({ task: true, start: 'review' }),
                });
                expect(putStartRes.status, gid).toBe(409);
              }
            }
          }
        }
      }
      orch.stopAll();
    } finally {
      gateDb.close();
      rmSync(gateDir, { recursive: true, force: true });
    }
    // Ready brief notification is urgent (`NEEDS_KINDS`) and never deferred during quiet hours.
    const quietNow = new Date('2026-06-01T23:00:00Z').getTime();
    expect(quietHoursDefers('brief', { enabled: true, startHour: 22, endHour: 7, timeZone: 'UTC' }, quietNow)).toBe(false);
    expect(quietHoursDefers('briefError', { enabled: true, startHour: 22, endHour: 7, timeZone: 'UTC' }, quietNow)).toBe(true);
  });

  it('cross-checks unattended safety gates (autonomous budget fallback, scheduleBrake across all modes, unattended approvals & full-permission clamp) against Bend models', async () => {
    const ba = await load('budget_auth');
    const auto = await load('automations');
    const perm = await load('permissions');
    const orchMod = await load('orchestrator');
    const bools = [false, true] as const;
    const tagOf = (v: unknown) => (v as { $?: string })?.$;
    const usage = (usd: number) => ({ costUsd: usd, totalTokens: 0, costReportedReplies: 1, costUnreportedReplies: 0 });

    // 1. budget_auth.bend: check_budget_with_fallback vs checkBudgetHierarchy(entries, { autonomous, fallbackScope, fallbackUsage })
    for (const convCfg of bools)
      for (const convEx of bools)
        for (const projCfg of bools)
          for (const projEx of bools)
            for (const schedCfg of bools)
              for (const schedEx of bools)
                for (const autonomous of bools)
                  for (const fbEx of bools) {
                    const entries = [
                      ...(convCfg ? [{ scope: 'conversation' as const, limit: { maxCostUsd: 1 }, usage: usage(convEx ? 1 : 0.5) }] : []),
                      ...(projCfg ? [{ scope: 'project' as const, limit: { maxCostUsd: 1 }, usage: usage(projEx ? 1 : 0.5) }] : []),
                      ...(schedCfg ? [{ scope: 'schedule' as const, limit: { maxCostUsd: 1 }, usage: usage(schedEx ? 1 : 0.5) }] : []),
                    ];
                    const hit = checkBudgetHierarchy(entries, {
                      autonomous,
                      fallbackScope: 'schedule',
                      fallbackUsage: usage(fbEx ? DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd : 0.5),
                    });
                    const bendDec = ba.check_budget_with_fallback!(
                      convCfg,
                      convEx,
                      projCfg,
                      projEx,
                      schedCfg,
                      schedEx,
                      autonomous,
                      { $: 'ScopeSchedule' },
                      fbEx,
                    );
                    const label = JSON.stringify({ convCfg, convEx, projCfg, projEx, schedCfg, schedEx, autonomous, fbEx });
                    expect(hit === undefined, label).toBe(ba.is_budget_allowed!(bendDec));
                    if (hit) {
                      const want =
                        hit.scope === 'conversation' ? 'ScopeConversation' : hit.scope === 'project' ? 'ScopeProject' : 'ScopeSchedule';
                      expect(tagOf((bendDec as { scope?: unknown }).scope), label).toBe(want);
                    }
                  }

    // 2. orchestrator.bend: OriginScheduled NEVER goes on after hand-back
    expect(orchMod.goes_on_after_hand_back!({ $: 'OriginScheduled' })).toBe(false);
    expect(orchMod.may_start_while!({ $: 'OriginScheduled' }, true)).toBe(false);
    expect(relayMade({ scheduled: true })).toBe(true);

    // 3. automations.bend: schedule_brake_allows vs real Orchestrator.sendScheduled across all 3 modes & brake flags
    const dir = mkdtempSync(join(tmpdir(), 'relay-bend-brake-'));
    try {
      const d = openDatabase(join(dir, 'relay.db'));
      const st = new Store(d);
      const set = new SettingsStore(d);
      const orch = new Orchestrator(st, new Hub(), set);
      // Stub dispatch targets so we strictly test the pre-dispatch brake decision without spawning CLIs/processes
      const own = orch as unknown as {
        runCommandOnly: () => Promise<{ result: 'ran' }>;
        deliverScheduled: () => Promise<{ result: 'sent' }>;
      };
      own.runCommandOnly = async () => ({ result: 'ran' });
      own.deliverScheduled = async () => ({ result: 'sent' });

      const modeCases = [
        ['ModeInChat', { newChat: false, commandOnly: false }],
        ['ModeNewChat', { newChat: true, commandOnly: false }],
        ['ModeCommandOnly', { newChat: false, commandOnly: true, command: 'cmd-1' }],
      ] as const;

      let brakeSeq = 0;
      for (const [modeTag, modeFlags] of modeCases) {
        for (const paused of bools)
          for (const stopped of bools)
            for (const back of bools)
              for (const byUser of bools)
                for (const budgetEx of bools) {
                  const id = `brake-${++brakeSeq}`;
                  const conv: Conversation = {
                    id,
                    title: 'Brake Check',
                    createdAt: 0,
                    updatedAt: 0,
                    agents: [{ id: 'a1', name: 'Alice', provider: 'claude', role: '' }],
                    settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: dir },
                    messages: [],
                    agentState: {},
                    worktrees: {},
                    ...(paused
                      ? { pause: { askers: ['a1'], rest: [], mode: 'roundtable', participants: ['a1'], round: 1, rounds: 1 } }
                      : {}),
                    ...(stopped ? { heldByStop: true as const } : {}),
                    ...(budgetEx ? { budget: { maxCostUsd: 0.2 } } : {}),
                  };
                  st.create(conv);
                  conv.schedule = {
                    text: 'tick',
                    repeat: { kind: 'manual' },
                    timeZone: 'UTC',
                    lang: 'en',
                    enabled: true,
                    approvals: 'deny',
                    missed: 'skip',
                    newChat: modeFlags.newChat,
                    ...(modeFlags.commandOnly ? { command: modeFlags.command, commandOnly: true } : {}),
                    updatedAt: 0,
                  };
                  st.saveSchedule(conv);
                  if (budgetEx) {
                    const reply: ChatMessage = {
                      id: `reply-${brakeSeq}`,
                      author: { kind: 'agent', agentId: 'a1' },
                      agentName: 'Alice',
                      provider: 'claude',
                      createdAt: 1,
                      status: 'done',
                      parts: [{ type: 'text', text: 'spent' }],
                      meta: { costUsd: 0.5 },
                    };
                    conv.messages.push(reply);
                    st.saveMessage(id, reply, true);
                  }
                  if (back) {
                    const hb: ChatMessage = {
                      id: `hb-${brakeSeq}`,
                      author: { kind: 'system' },
                      createdAt: 2,
                      status: 'done',
                      parts: [{ type: 'text', text: 'handed back', handBack: 'relay' }],
                    };
                    conv.messages.push(hb);
                    st.saveMessage(id, hb, true);
                  }
                  const res = await orch.sendScheduled(id, Date.now(), byUser ? { byUser: true } : { retries: true });
                  const allowed = res.result === 'sent' || res.result === 'ran';
                  const expected = auto.schedule_brake_allows!({ $: modeTag }, false, paused, stopped, back, byUser, budgetEx);
                  expect(allowed, JSON.stringify({ modeTag, paused, stopped, back, byUser, budgetEx, res })).toBe(expected);
                }
      }
      d.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // 4. permissions.bend: unattended approval_review_gate, unattended_turn_permission, and gateway_decision
    for (const p of bools)
      for (const g of bools)
        for (const o of bools)
          for (const r of bools) {
            const out = perm.approval_review_gate!({
              $: 'ApprovalReq',
              is_publish: p,
              is_grant: g,
              is_opaque: o,
              is_unattended: true,
              reviewer_approved: r,
            });
            expect(tagOf(out)).toBe('RefuseUnattended');
            expect(perm.is_auto_approved!(out)).toBe(false);
          }

    const toPerm = (p: Permission) => ({ $: p === 'read-only' ? 'ReadOnly' : p === 'edit' ? 'Edit' : 'Full' });
    const perms: Permission[] = ['read-only', 'edit', 'full'];
    for (const p of perms)
      for (const unattended of bools)
        for (const editAllowed of bools) {
          const tsPerm = effectiveTurnPermission(p, unattended, editAllowed);
          const bendPerm = perm.unattended_turn_permission!(toPerm(p), unattended, editAllowed);
          expect(tagOf(bendPerm), JSON.stringify({ p, unattended, editAllowed })).toBe(toPerm(tsPerm).$);
        }

    const tiers = [
      ['read', 'GwRead'],
      ['act', 'GwAct'],
      ['send', 'GwSend'],
    ] as const;
    const gwOutMap = { run: 'GwRun', ask: 'GwAsk', refuse: 'GwRefuse', outbox: 'GwOutbox' } as const;
    for (const [tier, tierTag] of tiers)
      for (const p of perms)
        for (const canAsk of bools)
          for (const unattended of bools) {
            const tsDec = gatewayDecision(tier, p, canAsk, unattended);
            const bendDec = perm.gateway_decision!({ $: tierTag }, toPerm(p), canAsk, unattended);
            expect(tagOf(bendDec), JSON.stringify({ tier, p, canAsk, unattended })).toBe(gwOutMap[tsDec]);
            expect(tsDec === 'run').toBe(perm.is_gateway_run!(bendDec));
          }

    // 5. permissions.bend + projects.bend: unattended hooks/checks sandboxing and cross-thread wake provenance
    const proj = await load('projects');
    for (const p of perms)
      for (const unattended of bools)
        for (const editAllowed of bools) {
          const tsPerm = effectiveTurnPermission(p, unattended, editAllowed);
          expect(tsPerm === 'full', JSON.stringify({ p, unattended, editAllowed })).toBe(
            perm.check_runs_unsandboxed!(toPerm(p), unattended, editAllowed),
          );
          const stamped = proj.wake_stamped_permission!(toPerm(p), unattended, editAllowed);
          expect(tagOf(stamped), JSON.stringify({ p, unattended, editAllowed })).toBe(toPerm(tsPerm).$);
          if (unattended) expect(tagOf(stamped)).not.toBe('Full');
        }
    for (const byUser of bools)
      for (const senderUnattended of bools)
        for (const newerUnattended of bools) {
          const expected = byUser ? newerUnattended : senderUnattended;
          expect(proj.wake_propagates_unattended!(byUser, senderUnattended, newerUnattended)).toBe(expected);
        }
  });

  it('cross-checks local Ollama install/uninstall, memory check, warm-up and single-flight gates against Bend ollama.bend', async () => {
    const ollamaBend = await load('ollama');
    const bools = [false, true] as const;
    const ops = [
      ['idle', 'OpIdle'],
      ['installing', 'OpInstalling'],
      ['preparing', 'OpPreparing'],
      ['uninstalling', 'OpUninstalling'],
    ] as const;

    const prepTag = (v: unknown) => {
      switch ((v as { $?: string })?.$) {
        case 'PrepAllowed':
          return 'allowed';
        case 'PrepRefusedBusy':
          return 'refused-busy';
        case 'PrepRefusedNoRuntime':
          return 'refused-no-runtime';
        case 'PrepRefusedInvalidModel':
          return 'refused-invalid-model';
        case 'PrepRefusedModelLimit':
          return 'refused-model-limit';
        default:
          return 'refused-insufficient-memory';
      }
    };
    const installTag = (v: unknown) => {
      switch ((v as { $?: string })?.$) {
        case 'InstallAllowed':
          return 'allowed';
        case 'InstallRefusedBusy':
          return 'refused-busy';
        case 'InstallRefusedNotUser':
          return 'refused-not-user';
        default:
          return 'refused-unsupported';
      }
    };
    const uninstallTag = (v: unknown) => {
      switch ((v as { $?: string })?.$) {
        case 'UninstallAllowed':
          return 'allowed';
        case 'UninstallRefusedBusy':
          return 'refused-busy';
        case 'UninstallRefusedSystem':
          return 'refused-system';
        default:
          return 'refused-outside-data';
      }
    };

    // 1. Exhaustive cross-check of ollamaPrepareGate (4 * 2^4 = 64 combinations)
    for (const [op, opTag] of ops)
      for (const runtimeReady of bools)
        for (const modelNameValid of bools)
          for (const atModelLimit of bools)
            for (const memorySufficient of bools) {
              const bendVal = ollamaBend.ollama_prepare_gate!({ $: opTag }, runtimeReady, modelNameValid, atModelLimit, memorySufficient);
              const actual = ollamaPrepareGate({ op, runtimeReady, modelNameValid, atModelLimit, memorySufficient });
              expect(actual, JSON.stringify({ op, runtimeReady, modelNameValid, atModelLimit, memorySufficient })).toBe(prepTag(bendVal));
              expect(actual === 'allowed').toBe(ollamaBend.is_prepare_allowed!(bendVal));
            }

    // 2. Exhaustive cross-check of ollamaMayWarmup (8 combinations) and ollamaMayCommitConnect (16 combinations)
    for (const present of bools)
      for (const memOk of bools)
        for (const notCancelled of bools) {
          expect(ollamaMayWarmup(present, memOk, notCancelled)).toBe(ollamaBend.ollama_may_warmup!(present, memOk, notCancelled));
          for (const warmOk of bools) {
            expect(ollamaMayCommitConnect(present, memOk, warmOk, notCancelled)).toBe(
              ollamaBend.ollama_may_commit_connect!(present, memOk, warmOk, notCancelled),
            );
          }
        }

    // 3. Exhaustive cross-check of ollamaInstallGate (16) and ollamaMayPublishInstall (8)
    for (const [op, opTag] of ops)
      for (const userInitiated of bools)
        for (const canInstall of bools) {
          const bendVal = ollamaBend.ollama_install_gate!({ $: opTag }, userInitiated, canInstall);
          const actual = ollamaInstallGate(op, userInitiated, canInstall);
          expect(actual).toBe(installTag(bendVal));
          expect(actual === 'allowed').toBe(ollamaBend.is_install_allowed!(bendVal));
        }
    for (const sha of bools)
      for (const probe of bools)
        for (const notCancelled of bools) {
          expect(ollamaMayPublishInstall(sha, probe, notCancelled)).toBe(ollamaBend.ollama_may_publish_install!(sha, probe, notCancelled));
        }

    // 4. Exhaustive cross-check of ollamaUninstallGate (16) and ollamaDisconnectAllowed (8)
    for (const [op, opTag] of ops) {
      for (const managedInstalled of bools)
        for (const insideRelayData of bools) {
          const bendVal = ollamaBend.ollama_uninstall_gate!({ $: opTag }, managedInstalled, insideRelayData);
          const actual = ollamaUninstallGate(op, managedInstalled, insideRelayData);
          expect(actual).toBe(uninstallTag(bendVal));
          expect(actual === 'allowed').toBe(ollamaBend.is_uninstall_allowed!(bendVal));
        }
      for (const isSame of bools) {
        expect(ollamaDisconnectAllowed(op, isSame ? 'qwen3:8b' : 'gemma4:e4b', 'qwen3:8b')).toBe(
          ollamaBend.ollama_disconnect_allowed!({ $: opTag }, isSame),
        );
      }
    }

    // 5. Drive the live OllamaManager to confirm single-flight refusal & system-uninstall protection at runtime.
    const tmp = mkdtempSync(join(tmpdir(), 'relay-bend-ollama-'));
    try {
      const db = openDatabase(join(tmp, 'test.db'));
      const settings = new SettingsStore(db);
      let releaseWarmup!: () => void;
      const warmupBlocked = new Promise<void>((r) => {
        releaseWarmup = r;
      });
      const fakeFetch = (async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith('/api/version')) return new Response(JSON.stringify({ version: '0.40.24' }), { status: 200 });
        if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }), { status: 200 });
        if (url.endsWith('/api/tags'))
          return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b', size: 2_000_000_000 }] }), { status: 200 });
        if (url.endsWith('/api/generate')) {
          await warmupBlocked;
          return new Response(JSON.stringify({ done: true, response: 'ok' }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      const mgr = new OllamaManager(tmp, {
        platform: 'darwin',
        arch: 'arm64',
        env: { OLLAMA_HOST: 'http://127.0.0.1:11434' },
        fetch: fakeFetch,
        probeHostMemory: async () => ({
          totalRamBytes: 32 * 1024 ** 3,
          availableRamBytes: 24 * 1024 ** 3,
          unifiedMemory: true,
        }),
      });
      // System Ollama cannot be uninstalled (matches Bend UninstallRefusedSystem).
      await expect(mgr.uninstall(settings, () => undefined)).rejects.toMatchObject({ status: 400 });
      // First model preparation acquires single-flight lock; concurrent second preparation MUST fail 409.
      await mgr.prepareModel('qwen3:4b', settings, () => undefined);
      await expect(mgr.prepareModel('gemma4:e4b', settings, () => undefined)).rejects.toMatchObject({ status: 409 });
      releaseWarmup();
      mgr.stop();
      db.close();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('cross-checks model-level role guide resolution priority, extend/replace composition, endpoint isolation, and read-only precedence against Bend role_guides.bend', async () => {
    const rg = await load('role_guides');
    const bools = [false, true] as const;

    // Representative model ids covering every MatchKind in bend/role_guides.bend.
    const samples: { kind: string; id: string }[] = [
      { kind: 'MatchReplace', id: 'qwen3-coder' },
      { kind: 'MatchGenericOpen', id: 'llama3.3:70b' },
      { kind: 'MatchExtend', id: 'claude-haiku-5-5' },
      { kind: 'MatchFamily', id: 'opusplan' },
      { kind: 'MatchHostedExtend', id: 'muse-spark-1.3' },
      { kind: 'MatchHostedFamily', id: 'composer-1' },
      { kind: 'MatchNone', id: 'auto' },
    ];

    const classifyActual = (
      r: ReturnType<typeof resolveRoleGuide>,
    ): 'ResReplace' | 'ResExtend' | 'ResFamily' | 'ResOpenFallback' | 'ResNone' => {
      if (!r) return 'ResNone';
      if (r.model) return MODEL_GUIDES[r.model].mode === 'replace' ? 'ResReplace' : 'ResExtend';
      return r.family === 'open' ? 'ResOpenFallback' : 'ResFamily';
    };

    // 1. Exhaustive cross-check across all 7 MatchKinds x onEndpoint x hasApiFamily x hasCliFamily (56 cases)
    for (const sample of samples) {
      for (const onEndpoint of bools) {
        for (const hasApiFamily of bools) {
          for (const hasCliFamily of bools) {
            const bendRes = rg.resolve_guide!({ $: sample.kind }, onEndpoint, hasApiFamily, hasCliFamily) as { $: string };
            // Drive real resolveRoleGuide() + unlistedFamily fallback via guidesForLead():
            let actual: ReturnType<typeof resolveRoleGuide>;
            if (onEndpoint) {
              actual = resolveRoleGuide('codex', `homelab/${sample.id}`, { endpoint: 'homelab' });
              // Unlisted endpoint defaultModel on an endpoint CLI (no ModelOption) must resolve identically.
              expect(resolveRoleGuide('codex', `homelab/${sample.id}`), `unlisted endpoint ${sample.id}`).toEqual(actual);
            } else if (hasApiFamily) {
              actual = resolveRoleGuide('goose', `openai/${sample.id}`);
            } else {
              actual = resolveModelId(sample.id, false);
              if (!actual && hasCliFamily) {
                const own = unlistedFamily('claude', { models: [] });
                if (own) actual = { family: own };
              }
            }
            const actualTag = classifyActual(actual);
            expect(actualTag, JSON.stringify({ sample, onEndpoint, hasApiFamily, hasCliFamily })).toBe(bendRes.$);
            expect(Boolean(actual?.model), `is_specific_model_guide ${bendRes.$}`).toBe(rg.is_specific_model_guide!(bendRes));

            // Cross-check emission invariants on real guidesForLead() for a single-model catalog.
            if (actual) {
              const catalog = onEndpoint
                ? [
                    {
                      provider: 'opencode' as const,
                      models: [{ id: `homelab/${sample.id}`, endpoint: 'homelab' }],
                      efforts: [],
                      source: 'cli' as const,
                    },
                  ]
                : hasApiFamily
                  ? [{ provider: 'goose' as const, models: [{ id: `openai/${sample.id}` }], efforts: [], source: 'cli' as const }]
                  : hasCliFamily && sample.kind === 'MatchNone'
                    ? [{ provider: 'claude' as const, models: [], efforts: [], source: 'builtin' as const }]
                    : [{ provider: 'copilot' as const, models: [{ id: sample.id }], efforts: [], source: 'cli' as const }];
              const selected = guidesForLead({ available: [catalog[0]!.provider], catalog });
              const emitsParent = selected.families.some((f) => f !== 'open');
              const emitsOpen = selected.families.includes('open');
              const emitsDelta = selected.extended.length > 0;
              const emitsStandalone = selected.standalone.length > 0;
              expect(emitsParent, `emitsParent ${bendRes.$}`).toBe(rg.emits_parent_family!(bendRes));
              expect(emitsOpen, `emitsOpen ${bendRes.$}`).toBe(rg.emits_open_fallback!(bendRes));
              expect(emitsDelta, `emitsDelta ${bendRes.$}`).toBe(rg.emits_model_delta!(bendRes));
              expect(emitsStandalone, `emitsStandalone ${bendRes.$}`).toBe(rg.emits_standalone!(bendRes));

              // Verify guideMark and rendered prompt align with Bend emission flags.
              const rendered = roleGuidesForLead(selected, 'edit');
              const mark = guideMark(actual).replace(/^guide:\s*/, '');
              expect(rendered).toContain(mark);
              if (emitsStandalone) expect(rendered).not.toContain(ROLE_GUIDES.open.about);
              if (emitsDelta) expect(rendered).toContain('overrides or narrows its family guide');
            }
          }
        }
      }
    }

    // 2. Cross-check permission precedence across ALL 21 MODEL_GUIDES and ALL 7 ROLE_GUIDES:
    //    read-only must never emit any edit directive.
    const perms = [
      ['read-only', 'PermReadOnly'],
      ['edit', 'PermEdit'],
      ['full', 'PermFull'],
    ] as const;
    const editPhrases = [
      'Ask for the action itself',
      'make the changes itself',
      'the files it may change',
      'state explicit edit boundaries',
      'a failing test to make pass',
      'may over-refactor nearby code',
      'make targeted edits with its tools',
      'exact edit scope',
      'before multi-file edits',
      'to run after each change',
      'edit with its tools and verify via tests',
      'direct tool edits and verification',
    ];
    const allModelIds = Object.keys(MODEL_GUIDES) as (keyof typeof MODEL_GUIDES)[];
    const allFamilies = Object.keys(ROLE_GUIDES) as (keyof typeof ROLE_GUIDES)[];
    for (const [perm, permTag] of perms) {
      for (const id of allModelIds) {
        const mg = MODEL_GUIDES[id];
        const tag = mg.mode === 'replace' ? 'ResReplace' : 'ResExtend';
        const selection =
          mg.mode === 'replace'
            ? { families: [], extended: [], standalone: [id] }
            : { families: [mg.family], extended: [id], standalone: [] };
        const allows = rg.guide_allows_edits!({ $: permTag }, { $: tag }) as boolean;
        const rendered = roleGuidesForLead(selection, perm);
        if (!allows) {
          for (const phrase of editPhrases) expect(rendered, `${perm}/${id}/${phrase}`).not.toContain(phrase);
        }
      }
      for (const f of allFamilies) {
        const tag = f === 'open' ? 'ResOpenFallback' : 'ResFamily';
        const allows = rg.guide_allows_edits!({ $: permTag }, { $: tag }) as boolean;
        const rendered = roleGuidesForLead({ families: [f], extended: [], standalone: [] }, perm);
        if (!allows) {
          for (const phrase of editPhrases) expect(rendered, `${perm}/${f}/${phrase}`).not.toContain(phrase);
        }
      }
      // Verify edit-mode guides actually emit edit phrases when Bend says edits are allowed.
      const editableCheck = [
        { tag: 'ResReplace', selection: { families: [], extended: [], standalone: ['open-qwen-coder' as const] } },
        { tag: 'ResExtend', selection: { families: ['claude' as const], extended: ['claude-sonnet' as const], standalone: [] } },
        { tag: 'ResFamily', selection: { families: ['claude' as const], extended: [], standalone: [] } },
        { tag: 'ResOpenFallback', selection: { families: ['open' as const], extended: [], standalone: [] } },
        { tag: 'ResNone', selection: { families: [], extended: [], standalone: [] } },
      ] as const;
      for (const { tag, selection } of editableCheck) {
        const allows = rg.guide_allows_edits!({ $: permTag }, { $: tag }) as boolean;
        const rendered = roleGuidesForLead(selection, perm);
        const hasEditAsk = editPhrases.some((phrase) => rendered.includes(phrase));
        expect(hasEditAsk, `${perm}/${tag}`).toBe(allows);
      }
    }
  });

  it('cross-checks forced read-only, always-allow unattended block, unmetered turns, webhook peer, health/idle gates, commandOnly alerts, and quiet hours against Bend', async () => {
    const perm = await load('permissions');
    const proj = await load('projects');
    const ba = await load('budget_auth');
    const auto = await load('automations');
    const sec = await load('security');
    const bools = [false, true] as const;
    const perms: Permission[] = ['read-only', 'edit', 'full'];
    const tagOf = (v: unknown) => (v as { $?: string })?.$;
    const toPerm = (p: Permission) => ({ $: p === 'read-only' ? 'ReadOnly' : p === 'edit' ? 'Edit' : 'Full' });
    const toMemberPerm = (p: Permission | undefined) => (p ? { $: 'CapPerm', perm: toPerm(p) } : { $: 'InheritConv' });

    // 1. permissions.bend & projects.bend: effective_turn_permission, is_autonomous_budget_run, is_unattended_run,
    //    project_opening_unattended & allow_rule_applies
    for (const p of perms)
      for (const unattended of bools)
        for (const editAllowed of bools)
          for (const forcedReadOnly of bools) {
            const tsPerm = effectiveTurnPermission(p, unattended, editAllowed, forcedReadOnly);
            const bendPerm = perm.effective_turn_permission!(toPerm(p), unattended, editAllowed, forcedReadOnly);
            expect(tagOf(bendPerm), JSON.stringify({ p, unattended, editAllowed, forcedReadOnly })).toBe(toPerm(tsPerm).$);
          }

    for (const autonomous of bools)
      for (const unattended of bools)
        for (const refuseApprovals of bools)
          for (const autoFix of bools)
            for (const projectWake of bools)
              for (const watchedJobWake of bools)
                for (const externalBot of bools) {
                  const runFlags = { autonomous, unattended, refuseApprovals, autoFix, projectWake, watchedJobWake, externalBot };
                  expect(
                    perm.is_autonomous_budget_run!(
                      autonomous,
                      unattended,
                      refuseApprovals,
                      autoFix,
                      projectWake,
                      watchedJobWake,
                      externalBot,
                    ),
                    JSON.stringify({ kind: 'budget', ...runFlags }),
                  ).toBe(isAutonomousBudgetRun(runFlags));
                  expect(
                    perm.is_unattended_run!(autonomous, unattended, refuseApprovals, autoFix, projectWake, watchedJobWake, externalBot),
                    JSON.stringify({ kind: 'unattended', ...runFlags }),
                  ).toBe(isUnattendedRun(runFlags));
                }

    for (const byUser of bools)
      for (const anyDepUnattended of bools) {
        expect(proj.project_opening_unattended!(byUser, anyDepUnattended), JSON.stringify({ byUser, anyDepUnattended })).toBe(
          projectOpeningUnattended(byUser, anyDepUnattended),
        );
      }

    for (const unattended of bools)
      for (const forcedReadOnly of bools)
        for (const outsideSandbox of bools)
          for (const convPerm of perms)
            for (const memPerm of [undefined, ...perms] as (Permission | undefined)[]) {
              const tsAllow = allowRuleApplies(convPerm, memPerm, unattended, forcedReadOnly, outsideSandbox);
              const bendAllow = perm.allow_rule_applies!(
                unattended,
                forcedReadOnly,
                outsideSandbox,
                toPerm(convPerm),
                toMemberPerm(memPerm),
              );
              expect(tsAllow, JSON.stringify({ unattended, forcedReadOnly, outsideSandbox, convPerm, memPerm })).toBe(bendAllow);
              if (unattended || forcedReadOnly || outsideSandbox) expect(tsAllow).toBe(false);
            }

    for (const userClickedAlways of bools)
      for (const wasAutoReviewed of bools)
        for (const wasFlagged of bools)
          for (const isOpaque of bools)
            for (const outsideSandbox of bools)
              for (const inheritsConvRules of bools) {
                const tsAdd = mayAddAllowRule({
                  userClickedAlways,
                  wasAutoReviewed,
                  wasFlagged,
                  isOpaque,
                  outsideSandbox,
                  inheritsConvRules,
                });
                const bendAdd = perm.may_add_allow_rule!(
                  userClickedAlways,
                  wasAutoReviewed,
                  wasFlagged,
                  isOpaque,
                  outsideSandbox,
                  inheritsConvRules,
                );
                expect(
                  tsAdd,
                  JSON.stringify({ userClickedAlways, wasAutoReviewed, wasFlagged, isOpaque, outsideSandbox, inheritsConvRules }),
                ).toBe(bendAdd);
                if (outsideSandbox || wasFlagged || wasAutoReviewed || isOpaque || !inheritsConvRules) expect(tsAdd).toBe(false);
              }

    for (const isPending of bools)
      for (const unattended of bools)
        for (const hasDetails of bools) {
          const tsExplain = mayExplainApproval({ isPending, unattended, hasDetails });
          const bendExplain = perm.may_explain_approval!(isPending, unattended, hasDetails);
          expect(tsExplain, JSON.stringify({ isPending, unattended, hasDetails })).toBe(bendExplain);
          if (!isPending || unattended || !hasDetails) expect(tsExplain).toBe(false);
        }

    for (const outsideSandbox of bools)
      for (const effectivePermission of perms)
        for (const unattended of bools)
          for (const forcedReadOnly of bools)
            for (const isProjectFolder of bools)
              for (const folderSafe of bools)
                for (const underLimit of bools) {
                  const tsGrant = mayGrantBlockedFolder({
                    outsideSandbox,
                    effectivePermission,
                    unattended,
                    forcedReadOnly,
                    isProjectFolder,
                    folderSafe,
                    underLimit,
                  });
                  const bendGrant = perm.may_grant_blocked_folder!(
                    outsideSandbox,
                    toPerm(effectivePermission),
                    unattended,
                    forcedReadOnly,
                    isProjectFolder,
                    folderSafe,
                    underLimit,
                  );
                  expect(
                    tsGrant,
                    JSON.stringify({
                      outsideSandbox,
                      effectivePermission,
                      unattended,
                      forcedReadOnly,
                      isProjectFolder,
                      folderSafe,
                      underLimit,
                    }),
                  ).toBe(bendGrant);
                  if (
                    !outsideSandbox ||
                    effectivePermission !== 'edit' ||
                    unattended ||
                    forcedReadOnly ||
                    isProjectFolder ||
                    !folderSafe ||
                    !underLimit
                  ) {
                    expect(tsGrant).toBe(false);
                  }
                }

    // 2. budget_auth.bend: scope_exceeded_metrics (including unmeteredTurns when cost=0 and tokens=0)
    for (const hasLimit of bools)
      for (const costEx of bools)
        for (const tokEx of bools)
          for (const unmetEx of bools) {
            const limit = hasLimit ? { maxCostUsd: 10, maxTokens: 10_000, maxUnmeteredTurns: 5 } : undefined;
            const usage = {
              costUsd: costEx ? 10 : 0,
              totalTokens: tokEx ? 10_000 : 0,
              costReportedReplies: costEx ? 1 : 0,
              costUnreportedReplies: unmetEx ? 5 : 0,
              unmeteredReplies: unmetEx ? 5 : 0,
            };
            const hit = checkBudgetScope('conversation', limit, usage);
            const bendEx = ba.scope_exceeded_metrics!(hasLimit, costEx, tokEx, unmetEx);
            expect(hit !== undefined, JSON.stringify({ hasLimit, costEx, tokEx, unmetEx })).toBe(bendEx);
          }

    // 3. security.bend: hook_peer_allowed vs isLoopbackWebhookRequest
    for (const isLoopback of bools)
      for (const hasForwarded of bools) {
        const peer = isLoopback ? '127.0.0.1' : '100.64.0.9';
        const tsAllowed = isLoopbackWebhookRequest(peer, true, hasForwarded);
        const bendAllowed = sec.hook_peer_allowed!(isLoopback, hasForwarded);
        expect(tsAllowed, JSON.stringify({ isLoopback, hasForwarded })).toBe(bendAllowed);
      }

    // 4. automations.bend: schedule_health_trips, schedule_idle_hibernates, command_only_notifies, quiet_hours_defers
    for (const isFailed of bools)
      for (const prev of [0, 1, 3, 4, 5]) {
        const outcome = isFailed ? ('failed' as const) : ('sent' as const);
        const tsTrips = nextScheduleHealth(prev, outcome, 5).tripHealthGate;
        const bendTrips = auto.schedule_health_trips!(isFailed, prev, 5);
        expect(tsTrips, JSON.stringify({ isFailed, prev })).toBe(bendTrips);
      }

    for (const runsReached of bools)
      for (const idleElapsed of bools) {
        const tsHib = shouldHibernateIdle({
          idleRuns: runsReached ? 14 : 3,
          lastHumanAt: 0,
          now: idleElapsed ? 8 * 86_400_000 : 2 * 86_400_000,
        });
        const bendHib = auto.schedule_idle_hibernates!(runsReached, idleElapsed);
        expect(tsHib, JSON.stringify({ runsReached, idleElapsed })).toBe(bendHib);
      }

    const cmdCases = [
      ['passed', 'CmdPassed'],
      ['news', 'CmdNews'],
      ['changed', 'CmdChanged'],
      ['failed', 'CmdFailed'],
    ] as const;
    for (const [status, tag] of cmdCases) {
      expect(commandOnlyAlertKind(status) !== undefined, status).toBe(auto.command_only_notifies!({ $: tag }));
    }

    const quietCfg = { enabled: true, startHour: 22, endHour: 7, timeZone: 'UTC' };
    for (const inQuiet of bools)
      for (const isUrgent of bools) {
        const nowMs = inQuiet ? Date.UTC(2026, 0, 1, 23, 0, 0) : Date.UTC(2026, 0, 1, 12, 0, 0);
        const kind = isUrgent ? ('approval' as const) : ('done' as const);
        expect(quietHoursDefers(kind, quietCfg, nowMs), JSON.stringify({ inQuiet, isUrgent })).toBe(
          auto.quiet_hours_defers!(inQuiet, isUrgent),
        );
      }
  });

  it('cross-checks external-tool install, update, rollback, recovery, version gating, and atomic portable publish against Bend install_lifecycle.bend', async () => {
    const inst = await load('install_lifecycle');
    const bools = [false, true] as const;

    const tagOf = (v: unknown) => (v as { $?: string })?.$;

    // 1. Minimum-version gating: cliStartGate (16), cuaUsabilityGate + isCuaUsable (16), cuaOutdatedGate (8)
    for (const hasMin of bools)
      for (const known of bools)
        for (const below of bools)
          for (const isProbe of bools) {
            const actual = cliStartGate(hasMin, known, below, isProbe);
            const bendTag = tagOf(inst.cli_start_gate!(hasMin, known, below, isProbe));
            expect(actual === 'refused_too_old').toBe(bendTag === 'StartRefusedTooOld');
          }
    // Cross-check against real `tooOldFor`
    expect(tooOldFor('claude', '2.1.82')).toBeDefined();
    expect(tooOldFor('claude', '2.1.83')).toBeUndefined();
    expect(tooOldFor('claude', undefined)).toBeUndefined();

    const cuaUseMap: Record<string, string> = {
      CuaOwnUsable: 'own_usable',
      CuaOwnTooOld: 'own_too_old',
      CuaUserUsable: 'user_usable',
      CuaUserTooOld: 'user_too_old',
      CuaMissing: 'missing',
    };
    for (const hasOwn of bools)
      for (const ownOk of bools)
        for (const hasUser of bools)
          for (const userOk of bools) {
            const bendVal = inst.cua_usability_gate!(hasOwn, ownOk, hasUser, userOk);
            const actual = cuaUsabilityGate(hasOwn, ownOk, hasUser, userOk);
            expect(actual).toBe(cuaUseMap[tagOf(bendVal)!]);
            expect(isCuaUsable(actual)).toBe(inst.is_cua_usable!(bendVal));
          }
    // Cross-check against real `findCua` across all 16 combinations of (hasOwn, ownOk, hasUser, userOk).
    let cuaCaseId = 0;
    for (const hasOwn of bools)
      for (const ownOk of bools)
        for (const hasUser of bools)
          for (const userOk of bools) {
            const id = ++cuaCaseId;
            const ownFolder = `/relay/clis/cua-${id}`;
            const userDir = `/usr/local/bin-${id}`;
            const ownBin = `${ownFolder}/cua`;
            const userBin = `${userDir}/cua`;
            const bendVal = inst.cua_usability_gate!(hasOwn, ownOk, hasUser, userOk);
            const expected = cuaUseMap[tagOf(bendVal)!];
            const found = findCua({
              platform: 'linux',
              folder: ownFolder,
              env: { PATH: userDir },
              hasProgram: (p) => (hasOwn && p === ownBin) || (hasUser && p === userBin),
              probe: (p) => {
                if (p === ownBin) return ownOk ? CUA_VERSION : '0.20.0';
                if (p === userBin) return userOk ? CUA_VERSION : '0.20.0';
                return undefined;
              },
            });
            const actual = !found
              ? 'missing'
              : found.tooOld
                ? found.own
                  ? 'own_too_old'
                  : 'user_too_old'
                : found.own
                  ? 'own_usable'
                  : 'user_usable';
            expect(actual, JSON.stringify({ hasOwn, ownOk, hasUser, userOk })).toBe(expected);
          }

    for (const isOwn of bools)
      for (const hasVer of bools)
        for (const meetsTarget of bools) {
          const actual = cuaOutdatedGate(isOwn, hasVer, meetsTarget);
          expect(actual).toBe(inst.cua_outdated_gate!(isOwn, hasVer, meetsTarget));
          // Cross-check against real `cuaOutdated()`
          const found = hasVer
            ? { bin: '/x/cua', version: meetsTarget ? CUA_VERSION : CUA_MIN_VERSION, own: isOwn }
            : { tooOld: true as const, bin: '/x/cua', ...(isOwn ? { own: true as const } : {}) };
          if (!hasVer || (CUA_MIN_VERSION as string) !== (CUA_VERSION as string)) {
            expect(cuaOutdated(found)).toBe(actual);
          }
        }

    // 2. CLI Installer update, rollback, settle, keepReplaced, previousCopy
    const updateMap: Record<string, string> = {
      CliUpdateStart: 'start',
      CliUpdateRefusedBusy: 'refused_busy',
      CliUpdateSettled: 'settled',
      CliUpdateRefusedNotInstalled: 'refused_not_installed',
      CliUpdateRefusedAgentsBusy: 'refused_agents_busy',
      CliUpdateRefusedBlocked: 'refused_blocked',
    };
    for (const busy of bools)
      for (const settled of bools)
        for (const installed of bools)
          for (const agentsBusy of bools)
            for (const blocked of bools) {
              const bendTag = tagOf(inst.cli_update_gate!(busy, settled, installed, agentsBusy, blocked))!;
              expect(cliUpdateGate(busy, settled, installed, agentsBusy, blocked)).toBe(updateMap[bendTag]);
            }

    const rollbackMap: Record<string, string> = {
      CliRollbackStart: 'start',
      CliRollbackRefusedBusy: 'refused_busy',
      CliRollbackSettled: 'settled',
      CliRollbackRefusedNotInstalled: 'refused_not_installed',
      CliRollbackRefusedNoPrevious: 'refused_no_previous',
      CliRollbackRefusedAgentsBusy: 'refused_agents_busy',
    };
    for (const busy of bools)
      for (const settled of bools)
        for (const installed of bools)
          for (const hasPrev of bools)
            for (const agentsBusy of bools) {
              const bendTag = tagOf(inst.cli_rollback_gate!(busy, settled, installed, hasPrev, agentsBusy))!;
              expect(cliRollbackGate(busy, settled, installed, hasPrev, agentsBusy)).toBe(rollbackMap[bendTag]);
            }

    const settleMap: Record<string, string> = {
      SettleNoop: 'noop',
      SettlePromoteMoving: 'promote_moving',
      SettleRestoreMoving: 'restore_moving',
      SettleDeleteRolledBack: 'delete_rolled_back',
      SettleRestoreRolledBack: 'restore_rolled_back',
    };
    for (const busy of bools)
      for (const hasMoving of bools)
        for (const hasRolledBack of bools)
          for (const hasCurrent of bools) {
            const bendTag = tagOf(inst.cli_settle_step!(busy, hasMoving, hasRolledBack, hasCurrent))!;
            expect(cliSettleStep(busy, hasMoving, hasRolledBack, hasCurrent)).toBe(settleMap[bendTag]);
          }

    for (const hasEarlier of bools)
      for (const tooOld of bools) {
        expect(cliKeepReplaced(hasEarlier, tooOld)).toBe(inst.cli_keep_replaced!(hasEarlier, tooOld));
      }

    for (const hasNote of bools)
      for (const progExists of bools)
        for (const bothKnown of bools)
          for (const prevBefore of bools) {
            expect(cliPreviousCopyValid(hasNote, progExists, bothKnown, prevBefore)).toBe(
              inst.cli_previous_copy_valid!(hasNote, progExists, bothKnown, prevBefore),
            );
          }

    // 3. Cua InstallGuard, backup & rollback
    const guardMap: Record<string, string> = {
      CuaGuardAllow: 'allow',
      CuaGuardRefuseStopping: 'refuse_stopping',
      CuaGuardRefuseRemoving: 'refuse_removing',
      CuaGuardRefuseRollingBack: 'refuse_rolling_back',
    };
    for (const stopping of bools)
      for (const removing of bools)
        for (const rollingBack of bools) {
          const bendTag = tagOf(inst.cua_guard_gate!(stopping, removing, rollingBack))!;
          expect(cuaGuardGate(stopping, removing, rollingBack)).toBe(guardMap[bendTag]);
        }

    for (const hasReplaced of bools)
      for (const meetsMin of bools)
        for (const differs of bools) {
          expect(cuaKeepPrevious(hasReplaced, meetsMin, differs)).toBe(inst.cua_keep_previous!(hasReplaced, meetsMin, differs));
        }

    for (const usable of bools)
      for (const isOwn of bools)
        for (const stale of bools)
          for (const prevMin of bools)
            for (const prevDiff of bools) {
              expect(cuaRollbackOffered(usable, isOwn, stale, prevMin, prevDiff)).toBe(
                inst.cua_rollback_offered!(usable, isOwn, stale, prevMin, prevDiff),
              );
            }

    // 4. Atomic portable archive publish & swap
    for (const hasTools of bools)
      for (const dlOk of bools)
        for (const shaOk of bools)
          for (const extOk of bools)
            for (const probeOk of bools)
              for (const notCancelled of bools) {
                expect(portableMayPublish(hasTools, dlOk, shaOk, extOk, probeOk, notCancelled)).toBe(
                  inst.portable_may_publish!(hasTools, dlOk, shaOk, extOk, probeOk, notCancelled),
                );
              }

    const swapMap: Record<string, string> = {
      SwapPublished: 'published',
      SwapRestoredPrevious: 'restored_previous',
      SwapCleanAbort: 'clean_abort',
    };
    for (const hadPrev of bools)
      for (const moveOk of bools)
        for (const cancelAfter of bools) {
          const bendTag = tagOf(inst.portable_swap_outcome!(hadPrev, moveOk, cancelAfter))!;
          expect(portableSwapOutcome(hadPrev, moveOk, cancelAfter)).toBe(swapMap[bendTag]);
        }

    // 5. Runtime cross-checks driving real production classes/functions against the Bend model
    const tmp = mkdtempSync(join(tmpdir(), 'relay-bend-inst-'));
    try {
      // 5a. Real `tooOld()` & `assertNotTooOld()` refuse a CLI below MIN_VERSIONS (POSIX executable script)
      if (process.platform !== 'win32') {
        forgetVersions();
        const oldBin = join(tmp, 'old-claude');
        writeFileSync(oldBin, '#!/bin/sh\necho "2.1.82 (Claude Code)"\n');
        chmodSync(oldBin, 0o755);
        await expect(tooOld('claude', oldBin, process.env)).resolves.toMatchObject({ version: '2.1.82' });
        await expect(assertNotTooOld('claude', oldBin, process.env)).rejects.toBeInstanceOf(CliTooOldError);
        const okBin = join(tmp, 'ok-claude');
        writeFileSync(okBin, '#!/bin/sh\necho "2.1.83 (Claude Code)"\n');
        chmodSync(okBin, 0o755);
        await expect(tooOld('claude', okBin, process.env)).resolves.toBeUndefined();
        await expect(assertNotTooOld('claude', okBin, process.env)).resolves.toBeUndefined();
      }

      // 5b. Real `CliInstaller`: update(), rollBack(), recover()/settle() (MOVING before ROLLED_BACK, and previousCopy version check)
      const db = openDatabase(':memory:');
      const settings = new SettingsStore(db);
      const clisDir = join(tmp, 'clis');
      let agentsBusy = false;
      const installer = new CliInstaller(
        settings,
        { busy: () => agentsBusy },
        {
          dir: clisDir,
          platform: 'linux',
          env: { PATH: '/usr/bin:/bin' },
          isFile: (p) => existsSync(p),
          version: async () => '2.1.346',
        },
      );
      // Not installed -> update() & rollBack() both throw 404 (CliUpdateRefusedNotInstalled / CliRollbackRefusedNotInstalled)
      expect(() => installer.update('claude')).toThrow();
      await expect(installer.rollBack('claude')).rejects.toThrow();

      // Seed simultaneous MOVING (interrupted update) and ROLLED_BACK (stale rollback leftover) with no current dir:
      // recover()/settle() MUST restore MOVING (not ROLLED_BACK!) into dir (matches cli_settle_moving_takes_priority_over_rolled_back_when_current_missing)
      const dir = installer.folder('claude');
      const moving = dir + MOVING;
      const rolled = dir + ROLLED_BACK;
      const prev = dir + PREVIOUS;
      const relBin = join('node_modules', '@anthropic-ai', 'claude-code-linux-x64', 'claude');
      const seedCopy = (root: string, version: string) => {
        const binPath = join(root, relBin);
        mkdirSync(dirname(binPath), { recursive: true });
        writeFileSync(binPath, version);
        writeFileSync(
          join(root, INSTALL_NOTE),
          JSON.stringify({
            provider: 'claude',
            method: 'npm',
            source: '@anthropic-ai/claude-code',
            bin: join(dir, relBin),
            version,
            at: 1,
          }),
        );
      };
      seedCopy(moving, '2.1.340');
      seedCopy(rolled, '2.1.345');
      await installer.recover();
      expect(existsSync(moving)).toBe(false);
      expect(existsSync(rolled)).toBe(false);
      expect(readFileSync(join(dir, relBin), 'utf8')).toBe('2.1.340');

      // previousCopy with same/newer version than current MUST be rejected (matches cli_previous_copy_never_rolls_back_to_same_or_newer)
      seedCopy(prev, '2.1.345');
      await expect(installer.rollBack('claude')).rejects.toThrow();

      // Valid older previous copy, but agentsBusy=true -> rollBack() and update() MUST refuse 409
      seedCopy(prev, '2.1.300');
      agentsBusy = true;
      expect(() => installer.update('claude')).toThrow();
      await expect(installer.rollBack('claude')).rejects.toThrow();
      db.close();

      // 5c. Real `previousCua()` (valid, stale mark, below min, same version) & `ComputerService.installGuard().refuse()`
      const exeName = process.platform === 'win32' ? 'cua.exe' : 'cua';
      const makeCuaPair = (name: string) => {
        const d = join(tmp, name);
        const p = cuaPreviousFolder(d);
        mkdirSync(d, { recursive: true });
        mkdirSync(p, { recursive: true });
        writeFileSync(join(d, exeName), 'cur');
        writeFileSync(join(p, exeName), 'prev');
        if (process.platform !== 'win32') {
          chmodSync(join(d, exeName), 0o755);
          chmodSync(join(p, exeName), 0o755);
        }
        return { d, p };
      };
      const pairValid = makeCuaPair('cua-valid');
      expect(previousCua(pairValid.d, (p) => (p.includes('.previous') ? CUA_MIN_VERSION : CUA_VERSION))).toEqual({
        version: CUA_MIN_VERSION,
      });
      const pairSame = makeCuaPair('cua-same');
      expect(previousCua(pairSame.d, () => CUA_VERSION)).toBeUndefined(); // same version refused
      const pairOld = makeCuaPair('cua-old');
      expect(previousCua(pairOld.d, (p) => (p.includes('.previous') ? '0.20.0' : CUA_VERSION))).toBeUndefined(); // below min refused
      const pairStale = makeCuaPair('cua-stale');
      writeFileSync(pairStale.p + '.stale', '');
      expect(previousCua(pairStale.d, (p) => (p.includes('.previous') ? CUA_MIN_VERSION : CUA_VERSION))).toBeUndefined(); // stale refused

      const svc = new ComputerService({
        run: async () => ({
          code: 0,
          signal: null,
          stdout: '[]',
          stderr: '',
          timedOut: false,
          aborted: false,
          stdoutBytes: Buffer.from('[]'),
          stdoutTruncated: false,
          stdoutSize: 2,
        }),
        available: () => false,
        found: () => undefined,
        startMcp: async () => {
          throw new Error('unused');
        },
        dataDir: tmp,
        handovers: new Handovers(),
      });
      const guard = svc.installGuard();
      expect(guard.refuse()).toBeUndefined();
      await svc.shutdown();
      expect(guard.refuse()).toBeDefined(); // stopping refuses update (matches cua_guard_refuses_when_stopping)

      // 5d. Real `publishPortableDirectory()` and `installPortableArchive()`
      // Failed swap restores previous copy (matches SwapRestoredPrevious)
      const target = join(tmp, 'tool');
      const stageParent = join(tmp, 'stage');
      const staged = join(stageParent, 'runtime');
      mkdirSync(target, { recursive: true });
      mkdirSync(staged, { recursive: true });
      writeFileSync(join(target, 'ver.txt'), 'old');
      writeFileSync(join(staged, 'ver.txt'), 'new');
      const ac = new AbortController();
      await expect(
        publishPortableDirectory(staged, target, ac.signal, async (from, to) => {
          if (from === staged && to === target) throw new Error('disk full');
          const { rename } = await import('node:fs/promises');
          await rename(from, to);
        }),
      ).rejects.toThrow('disk full');
      expect(readFileSync(join(target, 'ver.txt'), 'utf8')).toBe('old');

      // Cancel right after move restores previous copy (matches portable_swap_restores_previous_on_cancel_after_move)
      const cancelAfter = new AbortController();
      await expect(
        publishPortableDirectory(staged, target, cancelAfter.signal, async (from, to) => {
          const { rename } = await import('node:fs/promises');
          await rename(from, to);
          if (from === staged && to === target) cancelAfter.abort();
        }),
      ).rejects.toThrow();
      expect(readFileSync(join(target, 'ver.txt'), 'utf8')).toBe('old');

      // Bad SHA-256 refuses publishing without touching target (matches portable_publish_requires_sha256)
      await expect(
        installPortableArchive(
          { url: 'https://example.invalid/tool.tar.gz', sha256: '0'.repeat(64), exe: 'tool' },
          target,
          new AbortController().signal,
          {},
          async () => true,
          (step) => new Error(`failed:${step}`),
          {
            tool: () => '/usr/bin/fake',
            run: async (_bin, args) => {
              const outIdx = args.indexOf('--output');
              if (outIdx >= 0) writeFileSync(args[outIdx + 1]!, 'tampered-bytes');
              return true;
            },
          },
        ),
      ).rejects.toThrow('failed:download');
      expect(readFileSync(join(target, 'ver.txt'), 'utf8')).toBe('old');

      // Matching SHA-256 + failed probe refuses publishing without touching target (matches portable_publish_requires_probe)
      const { createHash } = await import('node:crypto');
      const payload = 'good-archive-bytes';
      const goodSha = createHash('sha256').update(payload).digest('hex');
      await expect(
        installPortableArchive(
          { url: 'https://example.invalid/tool.tar.gz', sha256: goodSha, exe: 'tool' },
          target,
          new AbortController().signal,
          {},
          async () => false,
          (step) => new Error(`failed:${step}`),
          {
            tool: () => '/usr/bin/fake',
            run: async (_bin, args) => {
              const outIdx = args.indexOf('--output');
              if (outIdx >= 0) writeFileSync(args[outIdx + 1]!, payload);
              const cIdx = args.indexOf('-C');
              if (cIdx >= 0) writeFileSync(join(args[cIdx + 1]!, 'tool'), 'bin');
              return true;
            },
          },
        ),
      ).rejects.toThrow('failed:run');
      expect(readFileSync(join(target, 'ver.txt'), 'utf8')).toBe('old');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('cross-checks planner_provider_allowed and resolve_run_effort against TypeScript implementation across all providers', async () => {
    const perms = await load('permissions');
    const permTag = (p: Permission) => ({ $: p === 'read-only' ? 'ReadOnly' : p === 'edit' ? 'Edit' : 'Full' });
    const memberTag = (m: Permission | undefined) => (m === undefined ? { $: 'InheritConv' } : { $: 'CapPerm', perm: permTag(m) });
    const allPerms: Permission[] = ['read-only', 'edit', 'full'];
    const allMemberPerms: (Permission | undefined)[] = [undefined, 'read-only', 'edit', 'full'];

    // 1. Exhaustive cross-check of `planner_provider_allowed` against `effectiveTurnPermission` + `providerRefusedAtPermission`.
    for (const convPerm of allPerms) {
      for (const memberPerm of allMemberPerms) {
        for (const unattended of [false, true]) {
          for (const editAllowed of [false, true]) {
            for (const forcedReadOnly of [false, true]) {
              for (const refusedBelowFull of [false, true]) {
                const bendAllowed = Boolean(
                  perms.planner_provider_allowed!(
                    permTag(convPerm),
                    memberTag(memberPerm),
                    unattended,
                    editAllowed,
                    forcedReadOnly,
                    refusedBelowFull,
                  ),
                );
                const designPerm = effectiveTurnPermission(convPerm, unattended, editAllowed, forcedReadOnly);
                const tsAllowed = !providerRefusedAtPermission(
                  { refusedBelowFullAccess: refusedBelowFull ? ['opencode'] : [] },
                  'opencode',
                  designPerm,
                  memberPerm,
                );
                expect(tsAllowed, JSON.stringify({ convPerm, memberPerm, unattended, editAllowed, forcedReadOnly, refusedBelowFull })).toBe(
                  bendAllowed,
                );
                // Any non-full effective turn permission NEVER allows a refused provider.
                if (refusedBelowFull && (unattended || forcedReadOnly || convPerm !== 'full' || (memberPerm && memberPerm !== 'full'))) {
                  expect(tsAllowed).toBe(false);
                }
                // Attended full chat with full/inherited member cap allows a below-full-refused provider.
                if (refusedBelowFull && !unattended && !forcedReadOnly && convPerm === 'full' && (!memberPerm || memberPerm === 'full')) {
                  expect(tsAllowed).toBe(true);
                }
              }
            }
          }
        }
      }
    }

    // Also verify `plannerContext()` + `memberAvailable()` + `fitAgents()` honor the same invariant.
    for (const convPerm of allPerms) {
      const ctx = await plannerContext(
        {
          statuses: async () => [
            {
              provider: 'opencode',
              installed: true,
              bin: 'opencode',
              auth: { loggedIn: true },
              usingStoredApiKey: false,
              accounts: [{ id: '', label: '', auth: { loggedIn: true }, usingStoredApiKey: false }],
            },
            {
              provider: 'pi',
              installed: true,
              bin: 'pi',
              auth: { loggedIn: true },
              usingStoredApiKey: false,
              accounts: [{ id: '', label: '', auth: { loggedIn: true }, usingStoredApiKey: false }],
            },
          ],
          refusedBelowFullAccess: async () => ['opencode'],
          catalog: async () => [
            { provider: 'opencode', models: [{ id: 'homelab/m', endpoint: 'homelab', efforts: [] }], efforts: [], source: 'cli' },
            {
              provider: 'pi',
              models: [{ id: 'homelab/m', endpoint: 'homelab', efforts: [...OPEN_ENDPOINT_EFFORTS.pi] }],
              efforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
              source: 'cli',
            },
          ],
          presets: () => [],
          library: () => {
            throw new Error('no library');
          },
          native: async () => ({ skills: [], mcpServers: [] }),
        },
        undefined,
        100,
        [],
        convPerm,
      );
      if (convPerm === 'full') {
        expect(ctx.available).toContain('opencode');
        expect(memberAvailable(ctx, { provider: 'opencode' }, false, 'full')).toBe(true);
        expect(memberAvailable(ctx, { provider: 'opencode', permission: 'read-only' }, false, 'full')).toBe(false);
        const fitted = fitAgents(
          [{ id: '1', name: 'Analyst', provider: 'opencode', role: 'r', permission: 'read-only' }],
          ctx,
          { provider: 'pi' },
          undefined,
          false,
          'full',
        );
        expect(fitted[0]!.provider).toBe('pi');
        expect(fitted[0]!.permission).toBe('read-only'); // never escalated to full
      } else {
        expect(ctx.available).not.toContain('opencode');
        expect(memberAvailable(ctx, { provider: 'opencode' }, false, convPerm)).toBe(false);
      }
    }

    // 2. Exhaustive cross-check of `resolve_run_effort` against `resolveRunEffort()` across all combinations.
    const toTag = (v: unknown) => (v as { $?: string })?.$;
    for (const hasChosen of [false, true]) {
      for (const effortsKnown of [false, true]) {
        for (const chosenAllowed of [false, true]) {
          for (const hasAllowedFallback of [false, true]) {
            const bendOutcome = perms.resolve_run_effort!(hasChosen, effortsKnown, chosenAllowed, hasAllowedFallback);
            const bendTag = toTag(bendOutcome);
            const pm: ProviderModels | undefined = effortsKnown
              ? {
                  provider: 'codex',
                  models: [
                    {
                      id: 'lab/m',
                      ...(hasAllowedFallback ? { endpoint: 'lab', defaultEffort: 'medium' } : {}),
                      efforts: chosenAllowed ? ['low', 'medium', 'high', 'xhigh'] : ['low', 'medium', 'high'],
                    },
                  ],
                  efforts: ['low', 'medium', 'high', 'xhigh'],
                  source: 'cli',
                }
              : undefined;
            const resolved = resolveRunEffort(pm, 'lab/m', hasChosen ? 'xhigh' : undefined, undefined, 'codex');
            const tsTag = resolved === undefined ? 'EffNone' : resolved === 'xhigh' ? 'EffRequested' : 'EffFallback';
            expect(tsTag, JSON.stringify({ hasChosen, effortsKnown, chosenAllowed, hasAllowedFallback })).toBe(bendTag);
            if (effortsKnown && !chosenAllowed) {
              expect(Boolean(perms.is_effort_requested!(bendOutcome))).toBe(false);
              expect(resolved).not.toBe('xhigh');
            }
          }
        }
      }
    }

    // Every open agent's custom endpoint efforts exclude `xhigh` and `max`, and every endpoint CLI matches ENDPOINT_CLI.
    for (const p of OPEN_PROVIDERS) {
      expect(OPEN_ENDPOINT_EFFORTS[p]).not.toContain('xhigh');
      expect(OPEN_ENDPOINT_EFFORTS[p]).not.toContain('max');
      const pm: ProviderModels = {
        provider: p,
        models: [{ id: 'homelab/m', endpoint: 'homelab', efforts: [...OPEN_ENDPOINT_EFFORTS[p]] }],
        efforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'xhigh',
        source: 'cli',
      };
      expect(isEffortAllowed(pm, 'homelab/m', 'xhigh')).toBe(false);
      expect(resolveRunEffort(pm, 'homelab/m', 'xhigh', undefined)).toBeUndefined();
      expect(resolveRunEffort(pm, 'homelab/m', undefined, 'xhigh')).toBeUndefined();
      expect(inheritedEffort(pm, 'homelab/m')).toBeUndefined();
    }
    for (const p of Object.keys(ENDPOINT_CLI) as (keyof typeof ENDPOINT_CLI)[]) {
      expect(ENDPOINT_CLI[p].efforts).not.toContain('xhigh');
      expect(ENDPOINT_CLI[p].efforts).not.toContain('max');
      const pm: ProviderModels = {
        provider: p,
        models: [{ id: 'homelab/m', endpoint: 'homelab', efforts: [...ENDPOINT_CLI[p].efforts] }],
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        source: 'cli',
      };
      const expectedFallback = ENDPOINT_CLI[p].fallbackEffort;
      expect(resolveRunEffort(pm, 'homelab/m', 'xhigh', undefined, p)).toBe(expectedFallback);
      expect(resolveRunEffort(pm, 'homelab/m', undefined, 'xhigh', p)).toBe(expectedFallback);
    }
    // Models with explicit empty `efforts: []` always drop any requested or default effort.
    const emptyPm: ProviderModels = {
      provider: 'openhands',
      models: [{ id: 'openai/gpt-6-luna', efforts: [] }],
      efforts: ['none', 'low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high',
      source: 'cli',
    };
    expect(isEffortAllowed(emptyPm, 'openai/gpt-6-luna', 'high')).toBe(false);
    expect(resolveRunEffort(emptyPm, 'openai/gpt-6-luna', 'high', undefined)).toBeUndefined();
    expect(resolveRunEffort(emptyPm, 'openai/gpt-6-luna', undefined, 'high')).toBeUndefined();
    // When catalog is unknown (`undefined`), requested effort passes through (`effort_keeps_when_unknown`).
    expect(resolveRunEffort(undefined, 'homelab/m', 'high', undefined)).toBe('high');
  });

  it('cross-checks Bend Antigravity terminal sandbox activation, command auto-allow, and outsideSandbox rules against real TS code', async () => {
    const perms = await load('permissions');
    const permToBend = (p: Permission) => (p === 'read-only' ? { $: 'ReadOnly' } : p === 'edit' ? { $: 'Edit' } : { $: 'Full' });

    // 1. Exhaustive check of `antigravity_sandbox_active` against `antigravitySandboxEnabled()`.
    for (const perm of ['read-only', 'edit', 'full'] as const) {
      for (const versionOk of [false, true]) {
        for (const hostAvailable of [false, true]) {
          for (const pathsSafe of [false, true]) {
            const version = versionOk ? '1.6.2' : '1.5.6';
            expect(
              antigravitySandboxEnabled(perm, version, hostAvailable, pathsSafe),
              JSON.stringify({ perm, versionOk, hostAvailable, pathsSafe }),
            ).toBe(Boolean(perms.antigravity_sandbox_active!(permToBend(perm), versionOk, hostAvailable, pathsSafe)));
          }
        }
      }
    }

    // 2. Exhaustive check of `antigravity_cmd_auto_allow` and `antigravity_cmd_outside_sandbox` against real TS functions.
    const root = mkdtempSync(join(tmpdir(), 'relay-bend-agy-sb-'));
    const work = join(root, 'work');
    mkdirSync(work, { recursive: true });
    try {
      for (const perm of ['read-only', 'edit', 'full'] as const) {
        for (const sandboxActive of [false, true]) {
          for (const bypassSandbox of [false, true]) {
            for (const isPublish of [false, true]) {
              for (const readOnlyOk of [false, true]) {
                // `git push` is a publish command (not read-only); `ls` is a workspace-contained read-only command; `npm test` is neither.
                if (isPublish && readOnlyOk) continue;
                const command = isPublish ? 'git push origin main' : readOnlyOk ? 'ls' : 'npm test';
                const call = {
                  name: 'run_command',
                  kind: 'execute',
                  title: command,
                  rawInput: { CommandLine: command, ...(bypassSandbox ? { BypassSandbox: true } : {}) },
                };
                const tsAllow =
                  antigravityPermissionDecision(perm, call, work, [], [], undefined, [], undefined, 'linux', sandboxActive).run === 'allow';
                const bendAllow = Boolean(
                  perms.antigravity_cmd_auto_allow!(permToBend(perm), sandboxActive, bypassSandbox, isPublish, readOnlyOk),
                );
                expect(tsAllow, JSON.stringify({ perm, sandboxActive, bypassSandbox, isPublish, readOnlyOk })).toBe(bendAllow);

                const tsOutside = Boolean(antigravityApprovalRequest(perm, call, work, [], sandboxActive).outsideSandbox);
                const bendOutside = Boolean(perms.antigravity_cmd_outside_sandbox!(sandboxActive, bypassSandbox));
                expect(tsOutside, JSON.stringify({ perm, sandboxActive, bypassSandbox })).toBe(bendOutside);
              }
            }
          }
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('cross-checks Bend wsl_setup guided action, migration gate, transition, and runtime rules against real TS code', async () => {
    const wsl = await load('wsl_setup');

    const probToBend = (p: WslProblem | undefined) => {
      switch (p) {
        case undefined:
          return { $: 'ProbNone' };
        case 'not-installed':
          return { $: 'ProbNotInstalled' };
        case 'not-enabled':
          return { $: 'ProbNotEnabled' };
        case 'old':
          return { $: 'ProbOld' };
        case 'wsl1':
          return { $: 'ProbWsl1' };
        case 'virtualization':
          return { $: 'ProbVirtualization' };
        case 'failed':
          return { $: 'ProbFailed' };
      }
    };
    const actTag = (a: WslSetupAction | undefined) => {
      switch (a) {
        case undefined:
          return 'ActNone';
        case 'install':
          return 'ActInstall';
        case 'update':
          return 'ActUpdate';
        case 'upgrade-version':
          return 'ActUpgradeVersion';
        case 'switch':
          return 'ActSwitch';
      }
    };

    // 1. Exhaustive check of `wslActionFor()` against `wsl_action_for`, `wsl_action_needs_admin`, `wsl_action_needs_reboot`.
    const problems: (WslProblem | undefined)[] = [undefined, 'not-installed', 'not-enabled', 'old', 'wsl1', 'virtualization', 'failed'];
    for (const p of problems) {
      const plan = wslActionFor(p);
      const bendAct = wsl.wsl_action_for!(probToBend(p)) as { $: string };
      expect(actTag(plan?.action), `action for ${String(p)}`).toBe(bendAct.$);
      expect(Boolean(plan?.needsAdmin), `needsAdmin for ${String(p)}`).toBe(Boolean(wsl.wsl_action_needs_admin!(bendAct)));
      expect(Boolean(plan?.needsReboot), `needsReboot for ${String(p)}`).toBe(Boolean(wsl.wsl_action_needs_reboot!(bendAct)));
    }

    // 2. Exhaustive check of `migrationGate()` against `wsl_migration_gate` & `is_migration_allowed`.
    const gateTag: Record<ReturnType<typeof migrationGate>, string> = {
      allow: 'MigAllow',
      'skip-not-requested': 'MigSkipNotRequested',
      'skip-no-source': 'MigSkipNoSource',
      'refuse-target-exists': 'MigRefuseTargetExists',
      'refuse-source-busy': 'MigRefuseSourceBusy',
    };
    for (const requested of [false, true]) {
      for (const sourceHasDb of [false, true]) {
        for (const targetHasDb of [false, true]) {
          for (const nativeServerRunning of [false, true]) {
            const tsGate = migrationGate({ requested, sourceHasDb, targetHasDb, nativeServerRunning });
            const bendGate = wsl.wsl_migration_gate!(requested, sourceHasDb, targetHasDb, nativeServerRunning) as { $: string };
            expect(gateTag[tsGate], JSON.stringify({ requested, sourceHasDb, targetHasDb, nativeServerRunning })).toBe(bendGate.$);
            expect(tsGate === 'allow').toBe(Boolean(wsl.is_migration_allowed!(bendGate)));
          }
        }
      }
    }

    // 3. Exhaustive check of `afterWslSetupCommand()` against `wsl_post_install_transition`.
    const actions: WslSetupAction[] = ['install', 'update', 'upgrade-version', 'switch'];
    for (const action of actions) {
      for (const succeeded of [false, true]) {
        for (const needsReboot of [false, true]) {
          for (const migrateRequested of [false, true]) {
            for (const sourceHasDb of [false, true]) {
              for (const targetHasDb of [false, true]) {
                const ts = afterWslSetupCommand({ action, succeeded, needsReboot, migrateRequested, sourceHasDb, targetHasDb });
                const bend = wsl.wsl_post_install_transition!(
                  { $: actTag(action) },
                  succeeded,
                  needsReboot,
                  migrateRequested,
                  sourceHasDb,
                  targetHasDb,
                );
                expect(ts.setRuntimeWsl).toBe(Boolean(wsl.trans_set_runtime_wsl!(bend)));
                expect(ts.rebootPending).toBe(Boolean(wsl.trans_reboot_pending!(bend)));
                expect(ts.migratePending).toBe(Boolean(wsl.trans_migrate_pending!(bend)));
                expect(ts.switchNow).toBe(Boolean(wsl.trans_switch_now!(bend)));
              }
            }
          }
        }
      }
    }

    // 4. Exhaustive check of `serverRuntime()` against `wsl_server_runtime`.
    const choices: ('wsl' | 'native' | undefined)[] = [undefined, 'wsl', 'native'];
    for (const platform of ['linux', 'win32'] as const) {
      for (const choice of choices) {
        for (const wslRan of [false, true]) {
          for (const retriesLeft of [false, true]) {
            for (const nativeData of [false, true]) {
              const ts = serverRuntime({
                platform,
                choice,
                wslRan,
                wslFailed: retriesLeft ? 1 : WSL_TRIES,
                nativeData,
              });
              const bendChoice = choice === 'wsl' ? { $: 'ChoiceWsl' } : choice === 'native' ? { $: 'ChoiceNative' } : { $: 'ChoiceNone' };
              const bend = wsl.wsl_server_runtime!(platform === 'win32', bendChoice, wslRan, retriesLeft, nativeData) as { $: string };
              expect(ts === 'wsl' ? 'RunWsl' : 'RunNative').toBe(bend.$);
            }
          }
        }
      }
    }

    // 5. Exhaustive check of `rebootFailureOutcome()` against `wsl_reboot_failure_outcome`.
    const concreteProblems: WslProblem[] = ['not-installed', 'not-enabled', 'old', 'wsl1', 'virtualization', 'failed'];
    for (const rebootPending of [false, true]) {
      for (const hasRebooted of [false, true]) {
        for (const explicitRebootRequired of [false, true]) {
          for (const problem of concreteProblems) {
            const ts = rebootFailureOutcome({ rebootPending, hasRebooted, problem, explicitRebootRequired });
            const bend = wsl.wsl_reboot_failure_outcome!(rebootPending, hasRebooted, explicitRebootRequired, probToBend(problem)) as {
              $: string;
            };
            expect(ts === 'keep-reboot-required' ? 'KeepRebootRequired' : 'ClearAndReport').toBe(bend.$);
          }
        }
      }
    }
  });

  it('cross-checks Bend custom_acp verdict, admission gate, fail-closed sandbox, host RPC refusal, and once-only permission rules against real TS code', async () => {
    const customAcp = await load('custom_acp');

    const verdictTag: Record<CustomAcpVerdict, string> = {
      pass: 'VerdictPass',
      warnings: 'VerdictWarnings',
      blocked: 'VerdictBlocked',
    };
    const admissionTag: Record<CustomAcpAdmissionOutcome, string> = {
      admitted: 'Admitted',
      blocked_incompatible: 'BlockedIncompatible',
      blocked_unverified: 'BlockedUnverified',
      blocked_unacknowledged_warnings: 'BlockedUnacknowledgedWarnings',
    };

    // 1. Exhaustive 64-case check of `evaluateCustomAcpVerdict()` against `evaluate_custom_acp_verdict`.
    for (const binaryFound of [false, true]) {
      for (const jsonrpcStdioOk of [false, true]) {
        for (const initializeOk of [false, true]) {
          for (const sessionNewOk of [false, true]) {
            for (const noHostFsTerminalCrash of [false, true]) {
              for (const allDesignOk of [false, true]) {
                const facts: CustomAcpProbeFacts = {
                  binaryFound,
                  jsonrpcStdioOk,
                  initializeOk,
                  sessionNewOk,
                  noHostFsTerminalCrash,
                  sandboxOk: allDesignOk,
                  hasPermissionModes: allDesignOk,
                  usesIsolatedBackends: allDesignOk,
                  noHostCallbackAttempted: allDesignOk,
                  supportsSessionResume: allDesignOk,
                  supportsModelSelection: allDesignOk,
                  supportsMcpHttp: allDesignOk,
                  supportsImageInput: allDesignOk,
                  cleanExitOnEof: allDesignOk,
                };
                const tsVerdict = evaluateCustomAcpVerdict(facts);
                const bendVerdict = customAcp.evaluate_custom_acp_verdict!(
                  binaryFound,
                  jsonrpcStdioOk,
                  initializeOk,
                  sessionNewOk,
                  noHostFsTerminalCrash,
                  allDesignOk,
                ) as { $: string };
                expect(verdictTag[tsVerdict]).toBe(bendVerdict.$);
              }
            }
          }
        }
      }
    }

    // 1b. Every individual design/safety flag flipping to false transitions pass -> warnings (matching Bend VerdictWarnings).
    const allTrue: CustomAcpProbeFacts = {
      binaryFound: true,
      jsonrpcStdioOk: true,
      initializeOk: true,
      sessionNewOk: true,
      noHostFsTerminalCrash: true,
      sandboxOk: true,
      hasPermissionModes: true,
      usesIsolatedBackends: true,
      noHostCallbackAttempted: true,
      supportsSessionResume: true,
      supportsModelSelection: true,
      supportsMcpHttp: true,
      supportsImageInput: true,
      cleanExitOnEof: true,
    };
    const designKeys: (keyof CustomAcpProbeFacts)[] = [
      'sandboxOk',
      'hasPermissionModes',
      'usesIsolatedBackends',
      'noHostCallbackAttempted',
      'supportsSessionResume',
      'supportsModelSelection',
      'supportsMcpHttp',
      'supportsImageInput',
      'cleanExitOnEof',
    ];
    for (const k of designKeys) {
      const tsVerdict = evaluateCustomAcpVerdict({ ...allTrue, [k]: false });
      const bendVerdict = customAcp.evaluate_custom_acp_verdict!(true, true, true, true, true, false) as { $: string };
      expect(verdictTag[tsVerdict], `flipping ${k}`).toBe(bendVerdict.$);
    }

    // 2. Exhaustive 12-case check of `canAdmitCustomAcp()` against `custom_acp_admission` & `is_admitted`.
    const verdicts: CustomAcpVerdict[] = ['pass', 'warnings', 'blocked'];
    for (const verdict of verdicts) {
      for (const acknowledgedWarnings of [false, true]) {
        for (const serverVerified of [false, true]) {
          const tsOutcome = canAdmitCustomAcp(verdict, acknowledgedWarnings, serverVerified);
          const bendOutcome = customAcp.custom_acp_admission!({ $: verdictTag[verdict] }, acknowledgedWarnings, serverVerified) as {
            $: string;
          };
          expect(admissionTag[tsOutcome]).toBe(bendOutcome.$);
          expect(tsOutcome === 'admitted').toBe(Boolean(customAcp.is_admitted!(bendOutcome)));
        }
      }
    }

    // 3. Exhaustive check of `customAcpSandboxRequired()` against `custom_acp_sandbox_required` (fail-closed below full).
    const perms: Array<[Permission, string]> = [
      ['read-only', 'PermReadOnly'],
      ['edit', 'PermEdit'],
      ['full', 'PermFull'],
    ];
    for (const [perm, tag] of perms) {
      for (const probeSandboxOk of [false, true]) {
        const tsReq = customAcpSandboxRequired(perm);
        const bendReq = Boolean(customAcp.custom_acp_sandbox_required!({ $: tag }, probeSandboxOk));
        expect(tsReq).toBe(bendReq);
      }
    }

    // 4. Exhaustive check of `customAcpClientRequestAllowed()` against `custom_acp_host_request_allowed`.
    const requests: Array<[string, string]> = [
      ['session/request_permission', 'ReqPermission'],
      ['fs/read_text_file', 'ReqFsRead'],
      ['fs/write_text_file', 'ReqFsWrite'],
      ['terminal/create', 'ReqTerminal'],
      ['custom/anything', 'ReqOther'],
    ];
    for (const [method, tag] of requests) {
      expect(customAcpClientRequestAllowed(method)).toBe(Boolean(customAcp.custom_acp_host_request_allowed!({ $: tag })));
    }

    // 5. Exhaustive check of `customAcpPermissionOptionSafe()` and `answerCustomAcpPermission()` against Bend.
    const optionKinds: Array<[string, string]> = [
      ['allow_once', 'OptAllowOnce'],
      ['reject_once', 'OptRejectOnce'],
      ['allow_always', 'OptAllowAlways'],
      ['reject_always', 'OptRejectAlways'],
      ['unknown_kind', 'OptUnknown'],
    ];
    for (const [kind, tag] of optionKinds) {
      const tsSafe = customAcpPermissionOptionSafe(kind);
      const bendSafe = Boolean(customAcp.custom_acp_permission_option_safe!({ $: tag }));
      expect(tsSafe).toBe(bendSafe);

      // Verify runtime `answerCustomAcpPermission()` never selects an unsafe option kind.
      const allowAns = answerCustomAcpPermission(true, [{ optionId: 'opt-1', kind }]) as {
        outcome: { outcome: string; optionId?: string };
      };
      const denyAns = answerCustomAcpPermission(false, [{ optionId: 'opt-1', kind }]) as {
        outcome: { outcome: string; optionId?: string };
      };
      if (!tsSafe) {
        expect(allowAns.outcome.outcome).toBe('cancelled');
        expect(denyAns.outcome.outcome).toBe('cancelled');
      }
    }

    // 6. Exhaustive check of `customAcpPermissionConfigSafe()` & `pickCustomAcpPermissionConfig()` against Bend.
    const cfgKinds: Array<[string, string | undefined, string]> = [
      ['default', 'Ask', 'PermCfgAsk'],
      ['auto', 'Auto', 'PermCfgAuto'],
      ['auto', 'Auto (default)', 'PermCfgAuto'],
      ['acceptEdits', 'Accept edits', 'PermCfgAuto'],
      ['bypassPermissions', 'Full access', 'PermCfgBypass'],
      ['dontAsk', "Don't ask", 'PermCfgBypass'],
      ['never-ask', 'Never ask', 'PermCfgBypass'],
      ['custom-mode', 'Custom', 'PermCfgOther'],
    ];
    for (const [perm, permTag] of perms) {
      for (const [val, label, cfgTag] of cfgKinds) {
        const tsSafe = customAcpPermissionConfigSafe(perm, val, label);
        const bendSafe = Boolean(customAcp.custom_acp_permission_config_safe!({ $: permTag }, { $: cfgTag }));
        expect(tsSafe, `${perm} + ${val}`).toBe(bendSafe);
      }
      const picked = pickCustomAcpPermissionConfig(perm, [
        {
          id: 'permissionMode',
          category: '_permission',
          currentValue: 'auto',
          options: [
            { value: 'auto', name: 'Auto' },
            { value: 'bypassPermissions', name: 'Full access' },
            { value: 'default', name: 'Ask' },
          ],
        },
      ]);
      expect(picked?.value).toBe(perm === 'full' ? 'bypassPermissions' : 'default');
    }

    // 7. Exhaustive check of `customAcpToolProviderAllowed()` & real `ToolLibrary` against `custom_acp_tool_provider_allowed`.
    const provKinds: Array<[string, string]> = [
      ['claude', 'ToolProvBuiltin'],
      ['acp:my-cli', 'ToolProvCustomAcp'],
      ['acp:BAD!', 'ToolProvInvalid'],
      ['unknown-provider', 'ToolProvInvalid'],
    ];
    for (const [provider, provTag] of provKinds) {
      for (const configured of [false, true]) {
        const configuredIds = configured ? new Set(['my-cli']) : new Set<string>();
        const tsAllowed = customAcpToolProviderAllowed(provider, configuredIds);
        const bendAllowed = Boolean(customAcp.custom_acp_tool_provider_allowed!({ $: provTag }, configured));
        expect(tsAllowed, `${provider} configured=${configured}`).toBe(bendAllowed);
      }
    }

    // 8. Exhaustive check of `custom_acp_grant_retained` driven against real `ToolLibrary` + `pruneProvider()`.
    for (const hadGrant of [false, true]) {
      for (const stillConfigured of [false, true]) {
        for (const pruned of [false, true]) {
          const db = openDatabase(':memory:');
          try {
            let activeCustom: Array<`acp:${string}`> = ['acp:my-cli'];
            const lib = new ToolLibrary(db, undefined, undefined, () => activeCustom);
            lib.saveServer('srv', {
              transport: 'http',
              url: 'https://example.com/mcp',
              providers: hadGrant ? ['claude', 'acp:my-cli'] : ['claude'],
            });
            lib.update({
              relayTools: { browser: hadGrant ? ['claude', 'acp:my-cli'] : ['claude'] },
              memory: { 'acp:my-cli': hadGrant ? 'Custom note' : '' },
            });
            if (pruned) lib.pruneProvider('acp:my-cli');
            if (!stillConfigured) activeCustom = [];
            const agentTools = lib.forAgent({ provider: 'acp:my-cli' });
            const hasMcp = agentTools.mcpServers.some((s) => s.name === 'srv');
            const hasRelay = agentTools.relayGroups.includes('browser');
            const hasCustomMem = Boolean(agentTools.memory?.includes('Custom note'));
            const bendRetained = Boolean(customAcp.custom_acp_grant_retained!(hadGrant, stillConfigured, pruned));
            expect(hasMcp, `mcp grant=${hadGrant} cfg=${stillConfigured} pruned=${pruned}`).toBe(bendRetained);
            expect(hasRelay, `relay grant=${hadGrant} cfg=${stillConfigured} pruned=${pruned}`).toBe(bendRetained);
            expect(hasCustomMem, `mem grant=${hadGrant} cfg=${stillConfigured} pruned=${pruned}`).toBe(bendRetained);
            // Also verify re-adding the same slug after pruning never resurrects old grants.
            if (pruned && !stillConfigured) {
              activeCustom = ['acp:my-cli'];
              const afterReadd = lib.forAgent({ provider: 'acp:my-cli' });
              expect(afterReadd.mcpServers).toEqual([]);
              expect(afterReadd.relayGroups).toEqual([]);
              expect(afterReadd.memory).toBeUndefined();
            }
          } finally {
            db.close();
          }
        }
      }
    }

    // 9. Exhaustive 12-case check of `customAcpGatewayAllowed()` & real `gateway.ts` predicates against `custom_acp_gateway_allowed`.
    expect(isGatewayOverHttp('acp:my-cli')).toBe(false);
    expect(isGatewaySandboxedMcp('acp:my-cli')).toBe(true);
    expect(isGatewayFullAccessOnly('acp:my-cli')).toBe(true);
    for (const [perm, permTag] of perms) {
      for (const gwAvail of [false, true]) {
        for (const granted of [false, true]) {
          const tsAllowed = customAcpGatewayAllowed(perm, gwAvail, granted);
          const runtimeAllowed = gwAvail && granted && (perm === 'full' || !isGatewayFullAccessOnly('acp:my-cli'));
          const bendAllowed = Boolean(customAcp.custom_acp_gateway_allowed!({ $: permTag }, gwAvail, granted));
          expect(tsAllowed, `${perm} gw=${gwAvail} granted=${granted}`).toBe(bendAllowed);
          expect(runtimeAllowed, `runtime ${perm} gw=${gwAvail} granted=${granted}`).toBe(bendAllowed);
        }
      }
    }
  });

  it('cross-checks Bend CSV/TSV preview state machine, truncation, copy rules and project-board preview gate against real TS code', async () => {
    const features = await load('features');
    const security = await load('security');

    const viewTag: Record<DelimitedView, string> = {
      table: 'ViewTable',
      source: 'ViewSource',
      unreadable: 'ViewUnreadable',
      editor: 'ViewEditor',
      other: 'ViewOther',
    };

    // 1. Exhaustive 64-case cross-check of `delimitedViewMode()` and `delimitedShowsSourceToggle()`.
    for (const isDelimited of [false, true]) {
      for (const isText of [false, true]) {
        for (const isEmpty of [false, true]) {
          for (const parsed of [false, true]) {
            for (const showSource of [false, true]) {
              for (const editing of [false, true]) {
                const input = { isDelimited, isText, isEmpty, parsed, showSource, editing };
                const tsView = delimitedViewMode(input);
                const bendView = features.delimited_view_mode!(editing, isDelimited, isText, isEmpty, parsed, showSource) as {
                  $: string;
                };
                expect(viewTag[tsView]).toBe(bendView.$);

                const tsToggle = delimitedShowsSourceToggle(input);
                const bendToggle = Boolean(
                  features.delimited_shows_source_toggle!(editing, isDelimited, isText, isEmpty, parsed, showSource),
                );
                expect(tsToggle).toBe(bendToggle);
              }
            }
          }
        }
      }
    }

    // 2. Exhaustive cross-check of `delimitedRecordEmitted()` and real `readDelimited()` truncation drop.
    for (const truncated of [false, true]) {
      for (const terminated of [false, true]) {
        const tsEmitted = delimitedRecordEmitted(truncated, terminated);
        const bendEmitted = Boolean(features.delimited_record_emitted!(terminated, truncated));
        expect(tsEmitted).toBe(bendEmitted);

        const csv = terminated ? 'a,b\n1,2\n' : 'a,b\n1,2';
        const parsed = readDelimited(csv, ',', { truncated });
        expect(parsed?.rows.length ?? 0).toBe(tsEmitted ? 1 : 0);
      }
    }

    // 3. Exhaustive 64-case cross-check of `copyableText()` on CSV/TSV against `delimited_copy_allowed`.
    for (const isText of [false, true]) {
      for (const isEmpty of [false, true]) {
        for (const truncated of [false, true]) {
          for (const whole of [false, true]) {
            for (const editing of [false, true]) {
              for (const failed of [false, true]) {
                const tsCopy =
                  copyableText(
                    {
                      path: 'data.csv',
                      size: isEmpty ? 0 : 10,
                      mtime: 0,
                      kind: isText ? 'text' : 'binary',
                      ...(isText ? { text: isEmpty ? '' : 'a,b\n1,2\n' } : {}),
                      ...(truncated ? { truncated: true } : {}),
                      ...(whole ? { whole: true } : {}),
                    },
                    { editing, pdf: false, failed },
                  ) !== undefined;
                const bendCopy = Boolean(features.delimited_copy_allowed!(editing, failed, isText, isEmpty, truncated, whole));
                expect(tsCopy).toBe(bendCopy);
              }
            }
          }
        }
      }
    }

    // 4. Exhaustive cross-check of `projectPreviewRequestAllowed()` against `project_preview_allowed`,
    //    and verification that project preview owners are never observable by conversation turns.
    for (const hasRoot of [false, true]) {
      for (const hasMessageId of [false, true]) {
        for (const rootIsCwd of [false, true]) {
          const input = {
            ...(hasMessageId ? { messageId: 'm1' } : {}),
            ...(rootIsCwd ? { root: 'cwd' } : { root: 'agent-1' }),
          };
          const tsAllowed = projectPreviewRequestAllowed(hasRoot, input);
          const bendAllowed = Boolean(security.project_preview_allowed!(hasRoot, hasMessageId, rootIsCwd));
          expect(tsAllowed).toBe(bendAllowed);
          // Omitted `root` also counts as `cwd`.
          if (rootIsCwd) {
            expect(projectPreviewRequestAllowed(hasRoot, hasMessageId ? { messageId: 'm1' } : {})).toBe(bendAllowed);
            // Extra project folder indices `cwd:1`..`cwd:(rootCount-1)` also match `rootIsCwd = true`.
            expect(projectPreviewRequestAllowed(hasRoot, { ...(hasMessageId ? { messageId: 'm1' } : {}), root: 'cwd:1' }, 2)).toBe(
              bendAllowed,
            );
          } else {
            // Out-of-range extra folder index and `cwd:0` are always refused.
            expect(projectPreviewRequestAllowed(hasRoot, { ...(hasMessageId ? { messageId: 'm1' } : {}), root: 'cwd:2' }, 2)).toBe(
              bendAllowed,
            );
            expect(projectPreviewRequestAllowed(hasRoot, { ...(hasMessageId ? { messageId: 'm1' } : {}), root: 'cwd:0' }, 2)).toBe(
              bendAllowed,
            );
          }
        }
      }
    }
    // A project board preview owner (`project:<groupId>`) is disjoint from conversation IDs for `preview_observe`.
    expect(previewObserveAllowed(projectPreviewOwner('g1'), 'g1', 'read')).toBe(false);

    // 5. Exhaustive cross-check of `previewAcceptsSelectMessage()`, `previewShowsProblemsBar()`, and `previewShowsEditTab()`.
    for (const hasChat of [false, true]) {
      for (const annotating of [false, true]) {
        expect(previewAcceptsSelectMessage(hasChat, annotating)).toBe(
          Boolean(security.preview_accepts_select_message!(hasChat, annotating)),
        );
      }
      for (const hasFolder of [false, true]) {
        expect(previewShowsEditTab(hasChat, hasFolder)).toBe(Boolean(security.preview_shows_edit_tab!(hasChat, hasFolder)));
      }
      for (const hasProblems of [false, true]) {
        for (const hasIssues of [false, true]) {
          expect(previewShowsProblemsBar(hasChat, hasProblems, hasIssues)).toBe(
            Boolean(security.preview_shows_problems_bar!(hasChat, hasProblems, hasIssues)),
          );
        }
      }
    }
  });

  it('checks generated_media_allowed and tool_media_emit_allowed against generatedMedia.ts and agents/media.ts', async () => {
    const sec = await load('security');

    // 1. Exhaustive check of `generatedMediaAllowed()` across all 128 combinations against `generated_media_allowed`.
    for (const withinCountCap of [false, true]) {
      for (const withinSizeCap of [false, true]) {
        for (const validMediaMagic of [false, true]) {
          for (const declaredMimeAllowed of [false, true]) {
            for (const kindMatchesDeclared of [false, true]) {
              for (const [sourceKind, srcTag] of [
                ['inline', 'MediaInline'],
                ['file', 'MediaFile'],
              ] as const) {
                for (const pathAllowedInRoot of [false, true]) {
                  const ts = generatedMediaAllowed({
                    withinCountCap,
                    withinSizeCap,
                    validMediaMagic,
                    declaredMimeAllowed,
                    kindMatchesDeclared,
                    sourceKind,
                    pathAllowedInRoot,
                  });
                  const bend = Boolean(
                    sec.generated_media_allowed!(
                      withinCountCap,
                      withinSizeCap,
                      validMediaMagic,
                      declaredMimeAllowed,
                      kindMatchesDeclared,
                      { $: srcTag },
                      pathAllowedInRoot,
                    ),
                  );
                  expect(ts).toBe(bend);
                }
              }
            }
          }
        }
      }
    }

    // 2. Drive real `persistGeneratedMedia()` against `generated_media_allowed` on a temp workspace.
    const tmp = mkdtempSync(join(tmpdir(), 'relay-bend-genmedia-'));
    try {
      const outDir = join(tmp, 'attachments');
      const allowedRoot = join(tmp, 'codex-generated');
      const outsideRoot = join(tmp, 'outside');
      const dotGitDir = join(allowedRoot, '.git');
      mkdirSync(allowedRoot, { recursive: true });
      mkdirSync(outsideRoot, { recursive: true });
      mkdirSync(dotGitDir, { recursive: true });

      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
      const pngB64 = pngBytes.toString('base64');
      const wavBytes = Buffer.from(
        'RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00',
        'binary',
      );
      const wavB64 = wavBytes.toString('base64');
      const mp4Bytes = Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp41', 'binary');
      const mp4B64 = mp4Bytes.toString('base64');
      const validFile = join(allowedRoot, 'ok.png');
      const validWavFile = join(allowedRoot, 'voice.wav');
      const validMp4File = join(allowedRoot, 'clip.mp4');
      const mismatchFile = join(allowedRoot, 'spoof_kind.png');
      const outsideFile = join(outsideRoot, 'secret.png');
      const gitFile = join(dotGitDir, 'leak.png');
      const bogusFile = join(allowedRoot, 'fake.png');
      const dirPng = join(allowedRoot, 'dir.png');
      writeFileSync(validFile, pngBytes);
      writeFileSync(validWavFile, wavBytes);
      writeFileSync(validMp4File, mp4Bytes);
      writeFileSync(mismatchFile, wavBytes);
      writeFileSync(outsideFile, pngBytes);
      writeFileSync(gitFile, pngBytes);
      writeFileSync(bogusFile, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
      mkdirSync(dirPng);

      const dbPath = join(allowedRoot, 'relay.db');
      const tempDb = openDatabase(dbPath);
      const escapeLink = join(allowedRoot, 'escape.png');
      const dbLink = join(allowedRoot, 'withheld.png');
      if (process.platform !== 'win32') {
        symlinkSync(outsideFile, escapeLink);
        symlinkSync(dbPath, dbLink);
      }

      try {
        type MediaBendArgs = [boolean, boolean, boolean, boolean, boolean, { $: string }, boolean];
        const cases: Array<{
          label: string;
          event: { kind?: 'image' | 'audio' | 'video'; data?: string; mimeType?: string; path?: string };
          alreadySavedCount?: number;
          maxBytes?: number;
          bendArgs: MediaBendArgs;
        }> = [
          {
            label: 'valid inline PNG',
            event: { kind: 'image', data: pngB64, mimeType: 'image/png' },
            bendArgs: [true, true, true, true, true, { $: 'MediaInline' }, false],
          },
          {
            label: 'valid inline WAV audio',
            event: { kind: 'audio', data: wavB64, mimeType: 'audio/wav' },
            bendArgs: [true, true, true, true, true, { $: 'MediaInline' }, false],
          },
          {
            label: 'valid inline MP4 video',
            event: { kind: 'video', data: mp4B64, mimeType: 'video/mp4' },
            bendArgs: [true, true, true, true, true, { $: 'MediaInline' }, false],
          },
          {
            label: 'inline kind mismatch (image MIME with WAV bytes) rejected',
            event: { kind: 'image', data: wavB64, mimeType: 'image/png' },
            bendArgs: [true, true, true, true, false, { $: 'MediaInline' }, false],
          },
          {
            label: 'inline SVG rejected',
            event: { kind: 'image', data: Buffer.from('<svg></svg>').toString('base64'), mimeType: 'image/svg+xml' },
            bendArgs: [true, true, false, false, true, { $: 'MediaInline' }, false],
          },
          {
            label: 'inline spoofed PNG magic rejected',
            event: { kind: 'image', data: Buffer.from('not-a-png').toString('base64'), mimeType: 'image/png' },
            bendArgs: [true, true, false, true, true, { $: 'MediaInline' }, false],
          },
          {
            label: 'inline over size cap rejected',
            event: { kind: 'image', data: pngB64, mimeType: 'image/png' },
            maxBytes: 4,
            bendArgs: [true, false, true, true, true, { $: 'MediaInline' }, false],
          },
          {
            label: 'inline over count cap rejected',
            event: { kind: 'image', data: pngB64, mimeType: 'image/png' },
            alreadySavedCount: 16,
            bendArgs: [false, true, true, true, true, { $: 'MediaInline' }, false],
          },
          {
            label: 'image file inside allowed root accepted',
            event: { kind: 'image', path: validFile },
            bendArgs: [true, true, true, true, true, { $: 'MediaFile' }, true],
          },
          {
            label: 'audio file inside allowed root accepted',
            event: { kind: 'audio', path: validWavFile },
            bendArgs: [true, true, true, true, true, { $: 'MediaFile' }, true],
          },
          {
            label: 'video file inside allowed root accepted',
            event: { kind: 'video', path: validMp4File },
            bendArgs: [true, true, true, true, true, { $: 'MediaFile' }, true],
          },
          {
            label: 'file extension vs magic kind mismatch refused',
            event: { kind: 'image', path: mismatchFile },
            bendArgs: [true, true, true, true, false, { $: 'MediaFile' }, true],
          },
          {
            label: 'file outside allowed root refused',
            event: { kind: 'image', path: outsideFile },
            bendArgs: [true, true, true, true, true, { $: 'MediaFile' }, false],
          },
          {
            label: 'file inside .git refused',
            event: { kind: 'image', path: gitFile },
            bendArgs: [true, true, true, true, true, { $: 'MediaFile' }, false],
          },
          {
            label: 'file with invalid magic refused',
            event: { kind: 'image', path: bogusFile },
            bendArgs: [true, true, false, true, true, { $: 'MediaFile' }, true],
          },
          {
            label: 'directory named .png refused',
            event: { kind: 'image', path: dirPng },
            bendArgs: [true, true, true, true, true, { $: 'MediaFile' }, false],
          },
          ...(process.platform !== 'win32'
            ? [
                {
                  label: 'symlink escaping allowed root refused',
                  event: { kind: 'image' as const, path: escapeLink },
                  bendArgs: [true, true, true, true, true, { $: 'MediaFile' }, false] as MediaBendArgs,
                },
                {
                  label: 'withheld server DB file refused',
                  event: { kind: 'image' as const, path: dbLink },
                  bendArgs: [true, true, true, true, true, { $: 'MediaFile' }, false] as MediaBendArgs,
                },
              ]
            : []),
        ];

        for (const tc of cases) {
          const saved = persistGeneratedMedia(tc.event, {
            dir: outDir,
            allowedPathRoots: [allowedRoot],
            alreadySavedCount: tc.alreadySavedCount ?? 0,
            ...(tc.maxBytes !== undefined ? { maxBytes: tc.maxBytes } : {}),
          });
          const expected = Boolean(sec.generated_media_allowed!(...tc.bendArgs));
          expect(Boolean(saved), tc.label).toBe(expected);
          if (saved) expect(existsSync(join(outDir, saved.filename))).toBe(true);
        }
      } finally {
        tempDb.close();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    // 3. Cross-check `shouldEmitToolMedia()` against `tool_media_emit_allowed`.
    const toolSamples: Array<{ name?: string; kind?: string }> = [
      { name: 'Read', kind: 'read' },
      { name: 'Read src/logo.png' },
      { name: 'Read src/clip.mp4' },
      { name: 'developer: read_image' },
      { name: 'read_files' },
      { name: 'read_image' },
      { name: 'read_audio' },
      { name: 'read_video' },
      { name: 'view_image' },
      { name: 'view_images' },
      { name: 'view_file', kind: 'read' },
      { name: 'relay:browser_screenshot' },
      { name: 'relay_browser_screenshot' },
      { name: 'relay/computer_scroll' },
      { name: 'relay.browser_open' },
      { name: 'mcp__relay__computer_click' },
      { name: 'mcp_relay_browser_screenshot' },
      { name: 'mcp_relay_computer_click' },
      { name: 'computer_click' },
      { name: 'computer_screenshot' },
      { name: 'browser_screenshot http://localhost:3000/index.html' },
      { name: 'preview_observe' },
      { name: 'meeting_transcript' },
      { name: 'generate_image', kind: 'other' },
      { name: 'generate_audio', kind: 'other' },
      { name: 'generate_video', kind: 'other' },
      { name: 'imagen: generate_image' },
      { name: 'mcp__imagegen__create_image' },
      { name: 'mcp__tts__text_to_speech' },
      { name: 'mcp__veo__generate_video' },
      { name: 'custom_painter' },
    ];
    for (const sample of toolSamples) {
      const ts = shouldEmitToolMedia(sample.name, sample.kind);
      const bend = Boolean(sec.tool_media_emit_allowed!(isReadOnlyMediaTool(sample.name, sample.kind), isGatewayToolName(sample.name)));
      expect(ts).toBe(bend);
    }

    // 4. Cross-check default-disabled telemetry policy (`src/server/telemetry.ts`, `config.ts`,
    //    adapters, and browser launch args) against `security.bend`.
    const telemetryAction = (enabled: boolean, kind: 'TelemetryOptOut' | 'TelemetryOptInOverride' | 'TelemetryUnrelated') =>
      (sec.telemetry_env_outcome!(enabled, { $: kind }) as { $: string }).$;

    for (const enabled of [false, true]) {
      const cfg = readConfig(enabled ? { RELAY_TELEMETRY: 'on' } : {});
      const disabled = telemetryDisabled(cfg.config);
      expect(disabled).toBe(!enabled);

      // Opt-out vars & opt-in override drops (Claude, Grok, OpenHands) + unrelated var preservation.
      const claudeEnv = applyAgentTelemetryEnv(
        'claude',
        { DISABLE_TELEMETRY: '0', CLAUDE_CODE_ENABLE_TELEMETRY: '1', UNRELATED_VAR: 'keep' },
        disabled,
      );
      expect(telemetryAction(enabled, 'TelemetryOptOut')).toBe(
        claudeEnv.DISABLE_TELEMETRY === '1' ? 'TelemetrySetDisabled' : 'TelemetryLeaveAmbient',
      );
      expect(telemetryAction(enabled, 'TelemetryOptInOverride')).toBe(
        claudeEnv.CLAUDE_CODE_ENABLE_TELEMETRY === undefined ? 'TelemetryDropVar' : 'TelemetryLeaveAmbient',
      );
      expect(telemetryAction(enabled, 'TelemetryUnrelated')).toBe('TelemetryLeaveAmbient');
      expect(claudeEnv.UNRELATED_VAR).toBe('keep');

      const grokEnvOut = applyAgentTelemetryEnv(
        'grok',
        { GROK_TELEMETRY_ENABLED: '1', GROK_ERROR_REPORTING: '1', UNRELATED_VAR: 'keep' },
        disabled,
      );
      expect(telemetryAction(enabled, 'TelemetryOptOut')).toBe(
        grokEnvOut.GROK_TELEMETRY_ENABLED === '0' ? 'TelemetrySetDisabled' : 'TelemetryLeaveAmbient',
      );
      expect(telemetryAction(enabled, 'TelemetryOptInOverride')).toBe(
        grokEnvOut.GROK_ERROR_REPORTING === undefined ? 'TelemetryDropVar' : 'TelemetryLeaveAmbient',
      );

      // Third-party tool env opt-outs (`applyToolTelemetryEnv`).
      const toolEnvOut = applyToolTelemetryEnv(
        { DO_NOT_TRACK: '0', GH_TELEMETRY: 'true', UNRELATED_VAR: 'keep' },
        GH_TELEMETRY_ENV,
        disabled,
      );
      expect(telemetryAction(enabled, 'TelemetryOptOut')).toBe(
        toolEnvOut.DO_NOT_TRACK === '1' && toolEnvOut.GH_TELEMETRY === 'false' ? 'TelemetrySetDisabled' : 'TelemetryLeaveAmbient',
      );
      expect(toolEnvOut.UNRELATED_VAR).toBe('keep');

      // Version-gated CLI flags (Copilot & Antigravity), verified on both helper and real arg builders.
      const copilotVersions: Array<[string | undefined, boolean, boolean]> = [
        [undefined, false, false],
        ['1.0.103', true, false],
        [COPILOT_TELEMETRY_FLAG_FROM, true, true],
        ['1.0.129', true, true],
      ];
      for (const [ver, known, meets] of copilotVersions) {
        const expected = Boolean(sec.telemetry_cli_flag_emitted!(enabled, known, meets));
        const allowed = copilotTelemetryFlagAllowed(ver, disabled);
        expect(allowed).toBe(expected);
        expect(copilotArgs({ permission: 'edit', disableTelemetry: allowed }).includes('--disable-client-telemetry')).toBe(expected);
      }
      const agyVersions: Array<[string | undefined, boolean, boolean]> = [
        [undefined, false, false],
        ['1.5.0', true, false],
        [ANTIGRAVITY_TELEMETRY_FLAG_FROM, true, true],
        ['1.6.4', true, true],
      ];
      for (const [ver, known, meets] of agyVersions) {
        const expected = Boolean(sec.telemetry_cli_flag_emitted!(enabled, known, meets));
        const allowed = antigravityTelemetryFlagAllowed(ver, disabled);
        expect(allowed).toBe(expected);
        expect(antigravityArgs({}, 'edit', 'run-x', false, allowed).includes('--disable-telemetry')).toBe(expected);
      }

      // Per-adapter config telemetry opt-out (sign-in adapters/browser follow `enabled`; isolated open agents stay off).
      const signInDisabled = Boolean(sec.telemetry_config_disabled!(enabled, false));
      const isolatedDisabled = Boolean(sec.telemetry_config_disabled!(enabled, true));
      expect(
        antigravityRunSettings({}, 'edit', false, false, false, undefined, {}, '/h', 'linux', disabled).enableTelemetry === false,
      ).toBe(signInDisabled);
      expect(
        (museRunSettings({}, 'edit', [], [], {}, false, disabled).telemetry as { enabled?: boolean } | undefined)?.enabled === false,
      ).toBe(signInDisabled);
      expect(codexConfig('edit', undefined, [], { off: [] }, [], undefined, disabled)['analytics.enabled'] === false).toBe(signInDisabled);
      expect(codexTelemetryArgs(disabled).includes('analytics.enabled=false')).toBe(signInDisabled);
      expect(launchArgs({ profile: '/p', proxyPort: 9999, disableTelemetry: disabled }).includes('--disable-crash-reporter')).toBe(
        signInDisabled,
      );
      expect(clineGlobalSettings().telemetryOptOut === true).toBe(isolatedDisabled);
      expect(piSettings().enableAnalytics === false && piSettings().enableInstallTelemetry === false).toBe(isolatedDisabled);
      expect(
        openhandsHome('/r', '/s').env.LITELLM_TELEMETRY === 'False' &&
          openhandsSandbox().quietlyDeniedHosts?.some((host) => host === 'us.i.posthog.com') === true,
      ).toBe(isolatedDisabled);
      expect(
        (
          opencodeRunConfig({ permission: 'edit' }, { kind: 'openai', backend: 'openai', model: 'gpt-5' }, []).experimental as {
            openTelemetry?: boolean;
          }
        )?.openTelemetry === false,
      ).toBe(isolatedDisabled);
    }
  });

  it('cross-checks seasonal appearance preference parsing, language scoping, and overlap precedence against features.bend', async () => {
    const feat = await load('features');
    const storageCases = [
      { raw: null, tag: 'SeasonValUnset' },
      { raw: 'on', tag: 'SeasonValOn' },
      { raw: 'off', tag: 'SeasonValOff' },
      { raw: 'unexpected', tag: 'SeasonValOther' },
    ] as const;
    for (const c of storageCases) {
      const bendVal = Boolean(feat.parse_seasonal_enabled!({ $: c.tag }));
      expect(parseSeasonalEnabled(c.raw), c.tag).toBe(bendVal);
    }

    const themeTagToId: Record<string, SeasonalThemeId | null> = {
      SeasonNone: null,
      SeasonNewYear: 'new-year',
      SeasonLunarNewYear: 'lunar-new-year',
      SeasonValentines: 'valentines',
      SeasonLantern: 'lantern',
      SeasonDragonBoat: 'dragon-boat',
      SeasonMidAutumn: 'mid-autumn',
      SeasonHalloween: 'halloween',
      SeasonThanksgiving: 'thanksgiving',
      SeasonChristmas: 'christmas',
    };

    const dateCases = [
      { label: 'ordinary day', date: new Date(2026, 3, 15, 12), solar: 'SolarNone', lunar: 'LunarNone', leap: false },
      { label: 'new year', date: new Date(2027, 0, 1, 12), solar: 'SolarNewYear', lunar: 'LunarNone', leap: false },
      { label: 'christmas', date: new Date(2026, 11, 24, 12), solar: 'SolarChristmas', lunar: 'LunarNone', leap: false },
      { label: 'valentines', date: new Date(2026, 1, 14, 12), solar: 'SolarValentines', lunar: 'LunarNone', leap: false },
      { label: 'lny eve 29-day', date: new Date(2026, 1, 16, 12), solar: 'SolarNone', lunar: 'LunarEve', leap: false },
      {
        label: 'lny 2024 overlap valentines',
        date: new Date(2024, 1, 14, 12),
        solar: 'SolarValentines',
        lunar: 'LunarNewYearDays',
        leap: false,
      },
      {
        label: 'lantern 2014 overlap valentines',
        date: new Date(2014, 1, 14, 12),
        solar: 'SolarValentines',
        lunar: 'LunarLantern',
        leap: false,
      },
      { label: 'lantern', date: new Date(2026, 2, 3, 12), solar: 'SolarNone', lunar: 'LunarLantern', leap: false },
      { label: 'dragon boat', date: new Date(2026, 5, 19, 12), solar: 'SolarNone', lunar: 'LunarDragonBoat', leap: false },
      { label: 'leap dragon boat 2028', date: new Date(2028, 5, 27, 12), solar: 'SolarNone', lunar: 'LunarDragonBoat', leap: true },
      { label: 'mid-autumn', date: new Date(2026, 8, 25, 12), solar: 'SolarNone', lunar: 'LunarMidAutumn', leap: false },
      { label: 'halloween early', date: new Date(2026, 9, 26, 12), solar: 'SolarHalloweenEarly', lunar: 'LunarNone', leap: false },
      { label: 'halloween late', date: new Date(2026, 9, 31, 12), solar: 'SolarHalloweenLate', lunar: 'LunarNone', leap: false },
      { label: 'thanksgiving dec 1', date: new Date(2024, 11, 1, 12), solar: 'SolarThanksgiving', lunar: 'LunarNone', leap: false },
    ] as const;

    for (const lang of [
      { ts: 'zh-TW' as const, tag: 'SeasonLangZhTw' },
      { ts: 'en' as const, tag: 'SeasonLangEn' },
    ]) {
      for (const enabled of [false, true]) {
        for (const c of dateCases) {
          const bendTheme = feat.resolve_seasonal!(enabled, { $: lang.tag }, { $: c.solar }, { $: c.lunar }, c.leap) as { $: string };
          const tsTheme = enabled ? resolveSeasonalTheme(lang.ts, c.date) : null;
          expect(tsTheme, `${lang.ts} enabled=${enabled} ${c.label}`).toBe(themeTagToId[bendTheme.$]);
        }
      }
    }
  });

  it('matches Bend hierarchical project progress invariants across pure functions and live Orchestrator', async () => {
    const model = await load('projects');
    const bools = [false, true] as const;

    // 1. Exhaustive cross-check of `taskProgressDone()` vs `task_progress_done`.
    for (const isDiscovery of bools)
      for (const held of bools)
        for (const stalled of bools)
          for (const finished of bools)
            for (const hasUnfinishedCards of bools) {
              expect(taskProgressDone({ isDiscovery, held, stalled, finished, hasUnfinishedCards })).toBe(
                Boolean(model.task_progress_done!(isDiscovery, held, stalled, finished, hasUnfinishedCards)),
              );
            }

    // 2. Exhaustive cross-check of `classifyTaskProgress()` vs `classify_task_progress`.
    const bucketTags = {
      done: 'TaskBucketDone',
      active: 'TaskBucketActive',
      attention: 'TaskBucketAttention',
      pending: 'TaskBucketPending',
    } as const;
    for (const isDone of bools)
      for (const needsAttention of bools)
        for (const isActive of bools) {
          const ts = classifyTaskProgress(isDone, needsAttention, isActive);
          const bend = model.classify_task_progress!(isDone, needsAttention, isActive) as { $: string };
          expect(bucketTags[ts]).toBe(bend.$);
          expect(ts === 'done').toBe(Boolean(model.is_task_bucket_done!(bend)));
        }

    // 3. Exhaustive cross-check of `projectAllowsComplete()` + `computeProjectProgress().percent === 100`
    //    against `project_progress_allows_complete`.
    for (const hasExec of bools)
      for (const allDone of bools)
        for (const hasUnassigned of bools)
          for (const planPending of bools) {
            const expected = Boolean(model.project_progress_allows_complete!(hasExec, allDone, hasUnassigned, planPending));
            expect(
              projectAllowsComplete({
                hasExecTasks: hasExec,
                allExecDone: allDone,
                hasIncompleteUnassigned: hasUnassigned,
                planPending,
              }),
            ).toBe(expected);
            const computed = computeProjectProgress({
              threads: hasExec
                ? [
                    {
                      id: 't1',
                      isDiscovery: false,
                      held: false,
                      openingError: false,
                      stalled: false,
                      finished: allDone,
                      running: !allDone,
                      hasQueuedMessages: false,
                      hasDecision: false,
                      lastStatus: allDone ? 'done' : undefined,
                    },
                  ]
                : [],
              cards: hasUnassigned ? [{ status: 'todo' }] : [{ status: 'done', threadId: 't1' }],
              ...(planPending ? { planState: 'proposed' as const } : {}),
            });
            expect(computed.percent === 100).toBe(expected);
          }

    // 4. Exhaustive cross-check of `projectProgressPhase()` vs `project_progress_phase`.
    const phaseTags = {
      active: 'PhaseActive',
      planning: 'PhasePlanning',
      'plan-review': 'PhasePlanReview',
      clarifying: 'PhaseClarifying',
      'no-tasks': 'PhaseNoTasks',
    } as const;
    for (const hasExecTasks of bools)
      for (const planWorking of bools)
        for (const planProposed of bools)
          for (const hasDiscovery of bools) {
            const ts = projectProgressPhase({ hasExecTasks, planWorking, planProposed, hasDiscovery });
            const bend = model.project_progress_phase!(hasExecTasks, planWorking, planProposed, hasDiscovery) as { $: string };
            expect(phaseTags[ts]).toBe(bend.$);
            expect(ts === 'active').toBe(Boolean(model.is_progress_phase_active!(bend)));
          }

    // 5. Drive real Store + Orchestrator (`projectTaskProgress()` and `taskBoard()`) against Bend.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const orch = new Orchestrator(store, new Hub(), settings);
      store.createGroup({ id: 'pg', name: 'Launch' });
      store.setTaskGroup('pg', true, 'Ship v2', 1000, { review: 'manual' });
      const makeConv = (id: string, title: string, opts: { role?: 'discovery'; msgs?: ChatMessage[] } = {}) => {
        store.create({
          id,
          title,
          createdAt: 1,
          updatedAt: 1,
          agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
          settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: '/tmp' },
          messages: opts.msgs ?? [],
          agentState: {},
          worktrees: {},
          ...(opts.role ? { taskRole: opts.role } : {}),
        });
        store.moveToGroup(id, 'pg');
        if (opts.role) store.setTaskRole(id, opts.role);
      };
      const doneReply: ChatMessage = {
        id: 'm1',
        author: { kind: 'agent', agentId: 'a' },
        parts: [{ type: 'text', text: 'Done.' }],
        createdAt: 2,
        status: 'done',
      };
      const reviewHandBack: ChatMessage = {
        id: 'm2',
        author: { kind: 'system' },
        parts: [{ type: 'text', text: 'Waiting for your review.', handBack: 'task-review' }],
        createdAt: 3,
        status: 'done',
      };
      // Discovery chat + 3 execution tasks: t-done (cleanly done), t-review (done card, handed back), t-held (waiting).
      makeConv('d1', 'Clarify', { role: 'discovery', msgs: [doneReply] });
      makeConv('t-done', 'Schema', { msgs: [doneReply] });
      makeConv('t-review', 'API', { msgs: [doneReply, reviewHandBack] });
      makeConv('t-held', 'UI', { msgs: [] });
      store.setTaskDepends('t-held', 'pg', ['t-review']);
      store.holdTaskOpening('pg', 't-held', 'Build UI', true);
      store.addTaskCard('pg', { title: 'Schema card', status: 'done', threadId: 't-done', author: { kind: 'user' } });
      store.addTaskCard('pg', { title: 'API card', status: 'done', threadId: 't-review', author: { kind: 'user' } });

      const board = orch.taskBoard('pg')!;
      expect(board.threads.find((th) => th.id === 'd1')?.finished).toBeUndefined();
      expect(board.threads.find((th) => th.id === 't-done')?.finished).toBe(true);
      expect(board.threads.find((th) => th.id === 't-review')?.finished).toBe(false);
      expect(board.threads.find((th) => th.id === 't-held')?.finished).toBe(false);
      // Only t-done satisfies Bend's `task_progress_done`; t-review (handed back) and t-held do not, and d1 is excluded.
      expect(orch.projectTaskProgress('pg')).toEqual({ done: 1, total: 3 });
      expect(orch.getGroup('pg')?.task?.progress).toEqual({ done: 1, total: 3 });
      // Adding an unfinished card on t-done drops its completion immediately (matching Bend `unfinished_cards_never_done`).
      store.addTaskCard('pg', { title: 'Schema follow-up', status: 'todo', threadId: 't-done', author: { kind: 'user' } });
      expect(orch.projectTaskProgress('pg')).toEqual({ done: 0, total: 3 });
    } finally {
      db.close();
    }
  });

  it('cross-checks member character avatar invariants against bend/avatars.bend', async () => {
    const avatars = await load('avatars');

    // 1. Default & persistence (`SettingsStore.memberAvatars` + `readConfig`) vs `member_avatars_enabled`.
    const dir = mkdtempSync(join(tmpdir(), 'relay-bend-avatars-'));
    try {
      for (const envOff of [false, true]) {
        const cfg = readConfig(envOff ? { RELAY_MEMBER_AVATARS: 'off' } : {}).config;
        expect(cfg.memberAvatars).toBe(avatars.member_avatars_enabled!(envOff, { $: 'SettingUnset' }));
      }
      const db = openDatabase(join(dir, 'relay.db'));
      try {
        const s = new SettingsStore(db);
        expect(s.memberAvatars).toBe(avatars.member_avatars_enabled!(false, { $: 'SettingUnset' }));
        s.setMemberAvatars(false);
        expect(s.memberAvatars).toBe(avatars.member_avatars_enabled!(false, { $: 'SettingOff' }));
        s.setMemberAvatars(true);
        expect(s.memberAvatars).toBe(avatars.member_avatars_enabled!(true, { $: 'SettingOn' }));
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // 2. Rendering, profile clickability & reduced-motion animation invariants.
    for (const enabled of [false, true]) {
      expect(memberAvatarShown(enabled)).toBe(avatars.member_avatar_shown!(enabled));
      for (const interactive of [false, true]) {
        expect(memberProfileClickable(enabled, interactive)).toBe(avatars.member_profile_clickable!(enabled, interactive));
      }
      for (const reducedMotion of [false, true]) {
        expect(modalAnimationActive(enabled, reducedMotion)).toBe(avatars.modal_animation_active!(enabled, reducedMotion));
      }
    }

    // 3. Species mapping (`avatarSpeciesFor`) vs `species_for_provider`.
    for (const p of [...PROVIDERS, 'acp:custom-harness', 'acp:demo']) {
      const isBuiltin = (PROVIDERS as readonly string[]).includes(p);
      const bend = (avatars.species_for_provider!(isBuiltin) as { $: string }).$;
      expect(avatarSpeciesFor(p) === 'acp' ? 'SpeciesCustomAcp' : 'SpeciesBuiltin').toBe(bend);
    }

    // 4. Outfit classification (`resolveAvatarOutfit`) vs `resolved_outfit_class` with exact expected outfits.
    const outfitCases: Array<{
      input: { name?: string; role?: string; isLead?: boolean };
      bendArgs: [boolean, boolean, boolean];
      expectedOutfit?: string;
    }> = [
      { input: { name: 'Claude', role: 'Write code', isLead: true }, bendArgs: [true, true, false], expectedOutfit: 'lead' },
      { input: { name: 'Claude', role: '', isLead: true }, bendArgs: [true, false, true], expectedOutfit: 'lead' },
      { input: { name: '架構師', role: '設計系統介面' }, bendArgs: [false, true, false], expectedOutfit: 'architect' },
      { input: { name: 'Backend_Dev', role: '' }, bendArgs: [false, true, false], expectedOutfit: 'builder' },
      {
        input: { name: 'Claude', role: 'Solve the problem by auditing security vulnerabilities.' },
        bendArgs: [false, true, true],
        expectedOutfit: 'security',
      },
      { input: { name: 'Claude', role: '' }, bendArgs: [false, false, true], expectedOutfit: 'default' },
      { input: { name: '星象占卜師', role: '推演未知情境' }, bendArgs: [false, false, false] },
    ];
    for (const tc of outfitCases) {
      const out = resolveAvatarOutfit(tc.input);
      const bendClass = (avatars.resolved_outfit_class!(...tc.bendArgs) as { $: string }).$;
      if (tc.expectedOutfit) {
        expect(out).toBe(tc.expectedOutfit);
      } else {
        expect(out).not.toBe('default');
        expect(out).not.toBe('lead');
      }
      const tsClass =
        out === 'lead' ? 'OutfitLead' : out === 'default' ? 'OutfitDefault' : tc.expectedOutfit ? 'OutfitMatched' : 'OutfitRoleFallback';
      expect(tsClass).toBe(bendClass);
    }

    // 5. Shared-page member profile clickability (`sharedMemberProfileLinked`) vs `shared_member_profile_linked`.
    for (const enabled of [false, true]) {
      for (const hasProfile of [false, true]) {
        for (const insideLink of [false, true]) {
          expect(sharedMemberProfileLinked(enabled, hasProfile, insideLink)).toBe(
            avatars.shared_member_profile_linked!(enabled, hasProfile, insideLink),
          );
        }
      }
    }

    // 6. Profile modal scroll region (`profileRegionScrollsY`) vs `profile_region_scrolls_y`, anchored to real CSS.
    const regionCases: Array<[ProfileRegion, string]> = [
      ['header', 'RegionHeader'],
      ['stage', 'RegionStage'],
      ['meta', 'RegionMeta'],
      ['role-heading', 'RegionRoleHeading'],
      ['role-body', 'RegionRoleBody'],
    ];
    for (const [region, bendCtor] of regionCases) {
      expect(profileRegionScrollsY(region)).toBe(avatars.profile_region_scrolls_y!({ $: bendCtor }));
    }
    const dialogsCss = readFileSync(join(process.cwd(), 'src/web/dialogs.css'), 'utf8');
    const stylesCss = readFileSync(join(process.cwd(), 'src/web/styles.css'), 'utf8');
    const memberAvatarSrc = readFileSync(join(process.cwd(), 'src/web/components/MemberAvatar.tsx'), 'utf8');
    const shareSrc = readFileSync(join(process.cwd(), 'src/web/share.ts'), 'utf8');
    expect(dialogsCss).toMatch(/\.member-profile-dialog\s+\.relay-dialog-body\s*\{[^}]*overflow:\s*hidden/);
    expect(stylesCss).toMatch(/\.member-profile-stage\s*\{[^}]*flex:\s*none/);
    expect(stylesCss).toMatch(/\.member-profile-meta\s*\{[^}]*flex:\s*none/);
    expect(stylesCss).toMatch(/\.member-profile-role\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*hidden/);
    expect(stylesCss).toMatch(/\.member-profile-role\s+h3\s*\{[^}]*flex:\s*none/);
    expect(stylesCss).toMatch(/\.member-profile-role-body\s*\{[^}]*overflow-y:\s*auto/);
    expect(memberAvatarSrc).toContain('className="member-profile-role-body"');
    expect(shareSrc).toContain('class="member-profile-role-body"');
  });

  it('cross-checks member pause invariants against bend/member_pause.bend', async () => {
    const mp = await load('member_pause');

    // 1. Exhaustive truth-table cross-check across all 6 Bend functions vs src/shared/memberPause.ts.
    for (const installed of [false, true]) {
      for (const tooOld of [false, true]) {
        for (const usable of [false, true]) {
          for (const paused of [false, true]) {
            const input = { installed, tooOld, usable, paused };
            expect(memberCanJoinNewTeam(input)).toBe(mp.member_can_join_new_team!(installed, tooOld, usable, paused));

            const bendOverview = (mp.member_overview_state!(installed, tooOld, usable, paused) as { $: string }).$;
            const tsOverview = memberOverviewState(input);
            const expectedTag = tsOverview === 'paused' ? 'OverviewPaused' : tsOverview === 'ready' ? 'OverviewReady' : 'OverviewNotReady';
            expect(expectedTag).toBe(bendOverview);

            // Real client helpers: assistantReadiness & readyProviders agree with Bend.
            const status: ProviderStatus = {
              provider: 'claude',
              bin: 'claude',
              installed,
              tooOld: tooOld ? '1.0.0' : undefined,
              auth: { loggedIn: usable },
              usingStoredApiKey: false,
              accounts: [{ id: '', label: '', auth: { loggedIn: usable }, usingStoredApiKey: false }],
              ...(paused ? { paused: true } : {}),
            };
            const readiness = assistantReadiness(status, undefined);
            expect(readiness.kind === 'ready').toBe(mp.member_can_join_new_team!(installed, tooOld, usable, paused));
            if (paused) expect(readiness.kind).toBe('paused');
            expect((readyProviders([status]) ?? []).includes('claude')).toBe(
              mp.member_can_join_new_team!(installed, tooOld, usable, paused),
            );
          }
        }
      }
    }

    for (const paused of [false, true]) {
      expect(memberCanSpeak(paused)).toBe(mp.member_can_speak!(paused));
      for (const available of [false, true]) {
        expect(leadCanRun({ available, paused })).toBe(mp.lead_can_run!(available, paused));
      }
      for (const already of [false, true]) {
        expect(memberCanBeAssigned({ paused, alreadyOnSameProvider: already })).toBe(mp.member_can_be_assigned!(paused, already));
      }
      for (const ready of [false, true]) {
        expect(memberStaysInOverview({ ready, paused })).toBe(mp.member_stays_in_overview!(ready, paused));
      }
    }

    // 2. Real server plannerContext & SettingsStore agree with Bend's member_can_join_new_team.
    const dir = mkdtempSync(join(tmpdir(), 'relay-bend-member-pause-'));
    try {
      const db = openDatabase(join(dir, 'relay.db'));
      try {
        const s = new SettingsStore(db);
        expect(s.isProviderPaused('claude')).toBe(false);
        s.update('claude', { paused: true });
        expect(s.isProviderPaused('claude')).toBe(true);
        const statuses: ProviderStatus[] = [
          {
            provider: 'claude',
            bin: 'claude',
            installed: true,
            auth: { loggedIn: true },
            usingStoredApiKey: false,
            accounts: [{ id: '', label: '', auth: { loggedIn: true }, usingStoredApiKey: false }],
            paused: true,
          },
          {
            provider: 'codex',
            bin: 'codex',
            installed: true,
            auth: { loggedIn: true },
            usingStoredApiKey: false,
            accounts: [{ id: '', label: '', auth: { loggedIn: true }, usingStoredApiKey: false }],
          },
        ];
        // adoptFirstLead skips paused claude and adopts codex.
        s.adoptFirstLead(statuses);
        expect(s.lead.provider).toBe('codex');

        const emptyMemory = Object.fromEntries(
          ['all', 'claude', 'codex', 'grok', 'antigravity', 'copilot', 'muse', 'opencode', 'goose', 'cline', 'openhands', 'pi'].map((k) => [
            k,
            '',
          ]),
        ) as Record<import('../src/shared/types').MemoryScope, string>;
        const ctx = await plannerContext({
          statuses: async () => statuses,
          catalog: async () => [],
          presets: () => [],
          library: () => ({ mcpServers: [], skills: [], memory: emptyMemory }),
          native: async () => ({ agents: [], builtinTools: [], mcpServers: [], plugins: [], skills: [] }),
        });
        expect(ctx.available.includes('claude')).toBe(mp.member_can_join_new_team!(true, false, true, true));
        expect(ctx.available.includes('codex')).toBe(mp.member_can_join_new_team!(true, false, true, false));
        expect(ctx.paused).toEqual(['claude']);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('checks folder_entry_qualifies, preview_shows_folder_button, project_goal_folds, and project_goal_shows_toggle', async () => {
    const sec = await load('security');
    const proj = await load('projects');
    const bools = [false, true] as const;

    // 1. Exhaustive cross-check of `previewShowsFolderButton()` vs `preview_shows_folder_button`.
    for (const hasPreview of bools) {
      for (const folderPreviewable of bools) {
        expect(previewShowsFolderButton(hasPreview, folderPreviewable)).toBe(
          Boolean(sec.preview_shows_folder_button!(hasPreview, folderPreviewable)),
        );
      }
    }

    // 2. Exhaustive cross-check of `folder_entry_qualifies` against real `hasFolderPreviewEntry()` and
    //    real filesystem `hasPreviewableFolderEntry()`.
    const entryCases: readonly { tag: string; name: string }[] = [
      { tag: 'EntryCompose', name: 'compose.yaml' },
      { tag: 'EntryDockerfile', name: 'Dockerfile' },
      { tag: 'EntryPackageJson', name: 'package.json' },
      { tag: 'EntryIndexHtml', name: 'index.html' },
      { tag: 'EntryOtherHtml', name: 'about.html' },
      { tag: 'EntryOther', name: 'main.go' },
    ];
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-folder-preview-')));
    try {
      const targetFile = join(tmp, 'link-target.txt');
      writeFileSync(targetFile, 'target');
      let caseIdx = 0;
      for (const { tag, name } of entryCases) {
        for (const isFile of bools) {
          for (const isSymlink of bools) {
            for (const pathSafe of bools) {
              const bendExpected = Boolean(sec.folder_entry_qualifies!({ $: tag }, isFile, isSymlink, pathSafe));
              // Pure client-side entry filter (when pathSafe is true).
              if (pathSafe) {
                const entry = { name, kind: isFile ? ('file' as const) : ('dir' as const), ...(isSymlink ? { link: true } : {}) };
                expect(hasFolderPreviewEntry([entry])).toBe(bendExpected);
              }
              // Real filesystem server check (`hasPreviewableFolderEntry`).
              const sub = `case-${++caseIdx}`;
              const dirPath = join(tmp, sub);
              mkdirSync(dirPath);
              const entryPath = join(dirPath, name);
              if (isSymlink) {
                if (isFile) symlinkSync(targetFile, entryPath);
                else {
                  const realSub = join(tmp, `dir-target-${caseIdx}`);
                  mkdirSync(realSub);
                  symlinkSync(realSub, entryPath, process.platform === 'win32' ? 'junction' : 'dir');
                }
              } else if (isFile) {
                writeFileSync(entryPath, 'x');
              } else {
                mkdirSync(entryPath);
              }
              const isPrivate = pathSafe ? () => false : (p: string) => p === entryPath;
              expect(hasPreviewableFolderEntry(tmp, sub, isPrivate)).toBe(bendExpected);
            }
          }
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    // 3. Exhaustive cross-check of `projectGoalFolds()` and `projectGoalShowsToggle()` vs `bend/projects.bend`.
    expect(PROJECT_GOAL_FOLD_LINES).toBe(5);
    for (const hasGoal of bools) {
      for (const exceedsLines of bools) {
        const lineHeight = 26;
        const measuredHeight = exceedsLines ? lineHeight * 6 : lineHeight * 5;
        const measuredExceeds = projectGoalExceedsLines(measuredHeight, lineHeight, PROJECT_GOAL_FOLD_LINES);
        expect(measuredExceeds).toBe(exceedsLines);
        expect(projectGoalShowsToggle(hasGoal, measuredExceeds)).toBe(Boolean(proj.project_goal_shows_toggle!(hasGoal, exceedsLines)));
        for (const opened of bools) {
          const folded = projectGoalFolds(hasGoal, measuredExceeds, opened);
          expect(folded).toBe(Boolean(proj.project_goal_folds!(hasGoal, exceedsLines, opened)));
          // Invariant: a folded goal always exposes its toggle.
          if (folded) expect(projectGoalShowsToggle(hasGoal, measuredExceeds)).toBe(true);
        }
      }
    }
  });

  it('cross-checks security and concurrency audit invariants (card/UI approval origin, wake cap, timer claims, ACP empty execute, sendOut)', async () => {
    const permMod = await load('permissions');
    const orchMod = await load('orchestrator');
    const projMod = await load('projects');
    const autoMod = await load('automations');
    const durMod = await load('durable');
    const acpMod = await load('custom_acp');
    const bools = [false, true];
    const list = (items: { $: string }[]): unknown => items.reduceRight<unknown>((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });

    // 1. SEC-09: cardAnswer and uiReply are user-initiated (byUser=true) yet NEVER authorize Approve-for-me.
    for (const [tag, extra] of [
      ['OriginCardAnswer', { cardAnswer: true as const }],
      ['OriginUiReply', { uiReply: { messageId: 'm0', partId: 'p1', values: {} } }],
    ] as const) {
      const msg = mkUser(extra);
      expect(userMessages([msg])).toHaveLength(0);
      expect(permMod.is_user_message_for_approval!({ $: tag })).toBe(false);
      expect(orchMod.is_by_user!({ $: tag })).toBe(true);
      expect(orchMod.goes_on_after_hand_back!({ $: tag })).toBe(true);
    }

    // 2. M3 MC-5: scheduled/webhook and suggested messages never reset wakesInARow (while jobWakesInARow breaks on them).
    const mixedTs: ChatMessage[] = [
      mkUser({ taskWake: { attempt: 1, of: 3 } }),
      mkUser({ scheduled: true }),
      mkUser({ taskWake: { attempt: 2, of: 3 } }),
      mkUser({ suggested: true }),
      mkUser({ taskWake: { attempt: 3, of: 3 } }),
    ];
    const mixedBend = list([
      { $: 'MsgAgentTaskWake' },
      { $: 'MsgSuggested' },
      { $: 'MsgAgentTaskWake' },
      { $: 'MsgScheduled' },
      { $: 'MsgAgentTaskWake' },
    ]);
    expect(wakesInARow(mixedTs)).toBe(3);
    expect(projMod.wakes_in_a_row!(mixedBend)).toBe(3);
    expect(jobWakesInARow([mkUser({ eventSource: 'job' }), mkUser({ scheduled: true })])).toBe(0);
    expect(autoMod.job_wakes_in_a_row!(list([{ $: 'MsgScheduled' }, { $: 'MsgJobWake' }]))).toBe(0);

    // 3. M2 MC-2 / M2 MC-1: makeUpTimerStillClaimed & claimMatchesGeneration match Bend model across all statuses.
    const statusMap: [DurableTimerStatus, string][] = [
      ['pending', 'TimerPending'],
      ['claimed', 'TimerClaimed'],
      ['fired', 'TimerFired'],
      ['cancelled', 'TimerCancelled'],
    ];
    for (const [tsStatus, bendTag] of statusMap) {
      for (const genMatches of bools) {
        const actualGen = genMatches ? 4 : 5;
        const tsAllowed = makeUpTimerStillClaimed(tsStatus) && claimMatchesGeneration(tsStatus, 4, actualGen);
        const bendAllowed = durMod.make_up_timer_still_claimed!({ $: bendTag }, genMatches);
        expect(tsAllowed, JSON.stringify({ tsStatus, genMatches })).toBe(bendAllowed);
      }
    }

    // 4. SEC-103: edit-mode execute with empty command or publish command never auto-allows.
    for (const hasCommand of bools) {
      for (const isPublish of bools) {
        const cmd = !hasCommand ? undefined : isPublish ? 'git push origin main' : 'npm test';
        const decision = acpPermissionDecision('edit', { kind: 'execute', title: 'Bash', ...(cmd ? { command: cmd } : {}) }, 'Custom');
        const bendAllowed = acpMod.custom_acp_edit_execute_allowed!(hasCommand, isPublish);
        expect(decision.allow, JSON.stringify({ hasCommand, isPublish })).toBe(bendAllowed);
      }
    }

    // 5. M3 MC-4 & M3 MC-2: send_out_delivers and send_out_checks_cycle cross-checked against real Store.
    const dir = mkdtempSync(join(tmpdir(), 'relay-bend-sendout-'));
    try {
      const db = openDatabase(join(dir, 'relay.db'));
      try {
        const store = new Store(db);
        store.createGroup({ id: 'proj', name: 'Proj', task: { goal: 'Ship', review: 'manual', since: 1 } });
        store.createGroup({ id: 'other', name: 'Other' });
        let n = 0;
        for (const deleted of bools) {
          for (const sameGroup of bools) {
            for (const stillSending of bools) {
              const fromId = `from-${n}`;
              const toId = `to-${n}`;
              n++;
              for (const cid of [fromId, toId]) {
                store.create({
                  id: cid,
                  title: cid,
                  createdAt: 1,
                  updatedAt: 1,
                  agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
                  messages: [],
                  agentState: {},
                  worktrees: {},
                  settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', cwd: dir },
                });
                store.moveToGroup(cid, 'proj');
              }
              const hold = stillSending ? store.holdSending(fromId) : undefined;
              store.addTaskMessage('proj', {
                from: { threadId: fromId, title: fromId, name: 'Alice' },
                to: { threadId: toId, title: toId },
                text: `msg-${n}`,
                held: true,
              });
              if (deleted) store.delete(fromId);
              else if (!sameGroup) store.moveToGroup(fromId, 'other');
              store.releaseTaskMessages('proj', fromId);
              const readable = store.taskMessagesFor('proj', toId, 0, 50).messages.some((m) => m.text === `msg-${n}`);
              expect(readable, JSON.stringify({ deleted, sameGroup, stillSending })).toBe(
                projMod.send_out_delivers!(deleted, sameGroup, stillSending),
              );
              if (hold) store.releaseSending(hold);
            }
          }
        }
        // Cross-check M3 MC-2: releasing a HELD_REVIEW expect-reply into HELD_SENDING vs HoldNone runs cycle detection.
        for (const stillSending of bools) {
          const a = `cyc-a-${stillSending}`;
          const b = `cyc-b-${stillSending}`;
          for (const cid of [a, b]) {
            store.create({
              id: cid,
              title: cid,
              createdAt: 1,
              updatedAt: 1,
              agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
              messages: [],
              agentState: {},
              worktrees: {},
              settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', cwd: dir },
            });
            store.moveToGroup(cid, 'proj');
          }
          store.addTaskMessage('proj', {
            from: { threadId: b, title: b, name: 'Bob' },
            to: { threadId: a, title: a },
            text: 'wait-a',
            expectReply: true,
          });
          const holdA = stillSending ? store.holdSending(a) : undefined;
          store.addTaskMessage('proj', {
            from: { threadId: a, title: a, name: 'Alice' },
            to: { threadId: b, title: b },
            text: 'wait-b',
            expectReply: true,
            held: true,
          });
          store.releaseTaskMessages('proj', a);
          const sent = store.taskMessages('proj', 'all').find((m) => m.from?.threadId === a && m.to?.threadId === b);
          const holdTag = stillSending ? 'HoldSending' : 'HoldNone';
          expect(Boolean(sent?.replyCycle), holdTag).toBe(projMod.send_out_checks_cycle!(true, false, { $: holdTag }));
          if (holdA) store.releaseSending(holdA);
        }
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('cross-checks cost optimization (workspace_index & LLM cost proxy) against bend/cost_optimization.bend', async () => {
    const co = await load('cost_optimization');

    for (const enabled of [false, true]) {
      for (const fileCountMeetsMin of [false, true]) {
        for (const hasGateway of [false, true]) {
          expect(workspaceIndexGranted({ enabled, fileCountMeetsMin, hasGateway })).toBe(
            co.workspace_index_granted!(enabled, fileCountMeetsMin, hasGateway),
          );
        }
      }
    }

    for (const isSymlink of [false, true]) {
      for (const isSensitive of [false, true]) {
        for (const inSkipDir of [false, true]) {
          for (const withinSize of [false, true]) {
            for (const protectedPath of [false, true]) {
              expect(workspaceFileIndexable({ isSymlink, isSensitive, inSkipDir, withinSize, protectedPath })).toBe(
                co.workspace_file_indexable!(isSymlink, isSensitive, inSkipDir, withinSize, protectedPath),
              );
            }
          }
        }
      }
    }

    for (const startsSelectOrWith of [false, true]) {
      for (const singleStatement of [false, true]) {
        for (const hasWriteKeyword of [false, true]) {
          for (const withinLength of [false, true]) {
            expect(workspaceSqlAllowed({ startsSelectOrWith, singleStatement, hasWriteKeyword, withinLength })).toBe(
              co.workspace_sql_allowed!(startsSelectOrWith, singleStatement, hasWriteKeyword, withinLength),
            );
          }
        }
      }
    }

    for (const levelOff of [false, true]) {
      for (const isError of [false, true]) {
        for (const alreadyPatched of [false, true]) {
          for (const meetsMinChars of [false, true]) {
            expect(compactionMayModify({ levelOff, isError, alreadyPatched, meetsMinChars })).toBe(
              co.compaction_may_modify!(levelOff, isError, alreadyPatched, meetsMinChars),
            );
          }
        }
      }
    }

    for (const loopbackHost of [false, true]) {
      for (const hasOrigin of [false, true]) {
        for (const knownRoute of [false, true]) {
          expect(proxyRequestAdmitted({ loopbackHost, hasOrigin, knownRoute })).toBe(
            co.proxy_request_admitted!(loopbackHost, hasOrigin, knownRoute),
          );
        }
      }
    }

    for (const proxyReady of [false, true]) {
      for (const isCustomEndpoint of [false, true]) {
        for (const isSupportedFirstParty of [false, true]) {
          for (const isOpenApiBackend of [false, true]) {
            expect(proxyRouteEligible({ proxyReady, isCustomEndpoint, isSupportedFirstParty, isOpenApiBackend })).toBe(
              co.proxy_route_eligible!(proxyReady, isCustomEndpoint, isSupportedFirstParty, isOpenApiBackend),
            );
          }
        }
      }
    }

    for (const isPassthrough of [false, true]) {
      for (const statusOk of [false, true]) {
        for (const hasSavedChars of [false, true]) {
          expect(proxyCallCountsSavings({ isPassthrough, statusOk, hasSavedChars })).toBe(
            co.proxy_call_counts_savings!(isPassthrough, statusOk, hasSavedChars),
          );
        }
      }
    }

    for (const hasCompaction of [false, true]) {
      for (const hasSavedChars of [false, true]) {
        const compaction = hasCompaction
          ? {
              llmCalls: 1,
              compactedBlocks: 1,
              pointerHits: 0,
              savedChars: hasSavedChars ? 1000 : 0,
              requestSavedChars: hasSavedChars ? 1000 : 0,
              prefixStableTurns: 0,
              prefixDriftTurns: 0,
            }
          : undefined;
        expect(compactionRowShown(compaction)).toBe(co.compaction_row_shown!(hasCompaction, hasSavedChars));
      }
    }

    for (const kind of ['planning', 'combined', 'modelCheck', 'member', 'review', 'decision', 'compaction'] as const) {
      expect(rowCountsInReportedSubtotal({ kind })).toBe(co.row_counts_in_reported_subtotal!(kind === 'decision', kind === 'compaction'));
    }

    for (const hasStable of [false, true]) {
      for (const hasDrift of [false, true]) {
        expect(compactionCacheStable({ hasStable, hasDrift })).toBe(co.compaction_cache_stable!(hasStable, hasDrift));
      }
    }
  });

  it('projects.bend matches Ask the Project composer defaults, idle broadcast hint, and routing gates', async () => {
    const projMod = await load('projects');
    const bools = [false, true] as const;
    const tagToTarget = {
      TargetAskLead: 'ask-lead',
      TargetAllTasks: 'all-tasks',
      TargetNamedTask: 'named-task',
    } as const;
    const targetToTag = {
      'ask-lead': 'TargetAskLead',
      'all-tasks': 'TargetAllTasks',
      'named-task': 'TargetNamedTask',
    } as const;
    for (const hasTasks of bools) {
      for (const anyTaskActive of bools) {
        const bendOut = projMod.default_message_target!(hasTasks, anyTaskActive) as { $: keyof typeof tagToTarget };
        expect(defaultProjectMessageTarget(hasTasks, anyTaskActive)).toBe(tagToTarget[bendOut.$]);
      }
    }
    for (const target of ['ask-lead', 'all-tasks', 'named-task'] as const) {
      for (const anyTaskActive of bools) {
        expect(composerShowsIdleBroadcastHint(target, anyTaskActive)).toBe(
          projMod.composer_broadcast_idle_hint!({ $: targetToTag[target] }, anyTaskActive),
        );
      }
      for (const recipientExists of bools) {
        expect(composerSubmitWakesTask(target, recipientExists)).toBe(
          projMod.composer_submit_wakes_task!({ $: targetToTag[target] }, recipientExists),
        );
      }
      for (const succeeded of bools) {
        for (const sameSession of bools) {
          for (const sameProject of bools) {
            for (const hasAskId of bools) {
              const expected = projMod.project_ask_auto_opens_panel!(
                { $: targetToTag[target] },
                succeeded,
                sameSession,
                sameProject,
                hasAskId,
              );
              expect(projectAskAutoOpensPanel(target, succeeded, sameSession, sameProject, hasAskId)).toBe(expected);
              const fakeThread = succeeded
                ? {
                    id: hasAskId ? 'ask-1' : '   ',
                    groupId: sameProject ? 'p1' : 'p2',
                    messageId: 'm1',
                    leadProvider: 'claude' as const,
                    leadName: 'Claude Code',
                    createdAt: 1,
                    updatedAt: 1,
                    messages: [],
                  }
                : undefined;
              const resolved = resolveAutoOpenProjectAsk(target, fakeThread ? { thread: fakeThread } : null, sameSession, 'p1');
              expect(Boolean(resolved)).toBe(expected);
            }
          }
        }
      }
    }
    for (const exists of bools) {
      for (const isDiscovery of bools) {
        expect(canRouteAskToTask(exists, isDiscovery)).toBe(projMod.ask_route_target_allowed!(exists, isDiscovery));
        for (const confirmed of bools) {
          expect(askRouteWakesTask(confirmed, exists, isDiscovery)).toBe(projMod.ask_route_wakes_task!(confirmed, exists, isDiscovery));
        }
      }
    }
    for (const confirmed of bools) {
      for (const hasSuggestion of bools) {
        for (const busyOrRetry of bools) {
          expect(askAdjustmentStartsReview(confirmed, hasSuggestion, busyOrRetry)).toBe(
            projMod.ask_adjustment_starts_review!(confirmed, hasSuggestion, busyOrRetry),
          );
        }
      }
    }
    for (const toUser of bools) {
      for (const toLead of bools) {
        for (const held of bools) {
          for (const isSelf of bools) {
            for (const isBroadcast of bools) {
              for (const targetsThread of bools) {
                expect(taskMessageVisibleToThread(toUser, toLead, held, isSelf, isBroadcast, targetsThread)).toBe(
                  projMod.task_message_visible_to_thread!(toUser, toLead, held, isSelf, isBroadcast, targetsThread),
                );
                for (const recipientIsDiscovery of bools) {
                  expect(
                    taskMessageVisibleToRecipient(recipientIsDiscovery, toUser, toLead, held, isSelf, isBroadcast, targetsThread),
                  ).toBe(
                    projMod.task_message_visible_to_recipient!(
                      recipientIsDiscovery,
                      toUser,
                      toLead,
                      held,
                      isSelf,
                      isBroadcast,
                      targetsThread,
                    ),
                  );
                }
              }
            }
          }
        }
      }
    }
    for (const isCurrentRun of bools) {
      for (const notClosing of bools) {
        for (const isProject of bools) {
          for (const streaming of bools) {
            expect(projectAskCommitAllowed(isCurrentRun, notClosing, isProject, streaming)).toBe(
              projMod.project_ask_commit_allowed!(isCurrentRun, notClosing, isProject, streaming),
            );
          }
        }
      }
    }
    for (const exists of bools) {
      for (const sameProject of bools) {
        for (const streaming of bools) {
          for (const paused of bools) {
            for (const closing of bools) {
              expect(projectAskCanSend(exists, sameProject, streaming, paused, closing)).toBe(
                projMod.project_ask_can_send!(exists, sameProject, streaming, paused, closing),
              );
            }
          }
        }
      }
    }
    // Cross-check Project Messages time sorting (default newest first + oldest first) against `bend/projects.bend`.
    const sortToTag = { newest: 'MsgSortNewest', oldest: 'MsgSortOldest' } as const;
    const tagToSort = { MsgSortNewest: 'newest', MsgSortOldest: 'oldest' } as const;
    expect(defaultProjectMessageSort()).toBe(tagToSort[(projMod.default_message_sort!() as { $: keyof typeof tagToSort }).$]);
    const cmpToTag = { lt: 'CmpLt', eq: 'CmpEq', gt: 'CmpGt' } as const;
    const tagToCmp = { CmpLt: 'lt', CmpEq: 'eq', CmpGt: 'gt' } as const;
    for (const sort of ['newest', 'oldest'] as const) {
      for (const tsCmp of ['lt', 'eq', 'gt'] as const) {
        for (const seqCmp of ['lt', 'eq', 'gt'] as const) {
          const expected =
            tagToCmp[
              (
                projMod.project_message_time_order!({ $: sortToTag[sort] }, { $: cmpToTag[tsCmp] }, { $: cmpToTag[seqCmp] }) as {
                  $: keyof typeof tagToCmp;
                }
              ).$
            ];
          expect(projectMessageTimeOrder(sort, tsCmp, seqCmp)).toBe(expected);
          const aTs = tsCmp === 'gt' ? 20 : tsCmp === 'lt' ? 10 : 15;
          const bTs = 15;
          const aSeq = seqCmp === 'gt' ? 2 : seqCmp === 'lt' ? 0 : 1;
          const bSeq = 1;
          const sign = compareProjectMessagesByTime({ createdAt: aTs, seq: aSeq }, { createdAt: bTs, seq: bSeq }, sort);
          expect(sign < 0 ? 'lt' : sign > 0 ? 'gt' : 'eq').toBe(expected);
        }
      }
    }
    const sampleMsgs = [
      { id: 'old', seq: 1, createdAt: 1000, text: 'old' },
      { id: 'tie-a', seq: 2, createdAt: 2000, text: 'tie-a' },
      { id: 'tie-b', seq: 3, createdAt: 2000, text: 'tie-b' },
      { id: 'new', seq: 4, createdAt: 3000, text: 'new' },
    ];
    const rowLabels = { fromUser: 'You', toAll: 'All', toMe: 'Me', toLead: 'Lead' };
    expect(messageRows(sampleMsgs, () => undefined, rowLabels).map((r) => r.message.id)).toEqual(['new', 'tie-b', 'tie-a', 'old']);
    expect(messageRows(sampleMsgs, () => undefined, rowLabels, 'oldest').map((r) => r.message.id)).toEqual([
      'old',
      'tie-a',
      'tie-b',
      'new',
    ]);

    // Cross-check Ask-the-Project streaming delta & monotonic merge invariants against `bend/projects.bend`.
    const statusToTag = {
      streaming: 'AskStreaming',
      done: 'AskDone',
      error: 'AskError',
      aborted: 'AskAborted',
    } as const;
    const mergeTagToChoice = {
      MergeKeepPrev: 'keep-prev',
      MergeTakeNext: 'take-next',
      MergeTakeNextKeepPrevText: 'take-next-keep-prev-text',
    } as const;
    const statuses = ['streaming', 'done', 'error', 'aborted'] as const;
    for (const status of statuses) {
      for (const idMatches of bools) {
        const expected = projMod.project_ask_apply_delta!({ $: statusToTag[status] }, idMatches);
        expect(projectAskApplyDelta(status, idMatches)).toBe(expected);
        const sample = {
          id: 't1',
          groupId: 'p1',
          messageId: 'm1',
          leadProvider: 'claude' as const,
          leadName: 'Claude Code',
          createdAt: 1,
          updatedAt: 1,
          messages: [{ id: 'a1', seq: 2, role: 'agent' as const, text: 'old', status, createdAt: 1 }],
        };
        const after = applyProjectAskDelta(sample, idMatches ? 'a1' : 'other', 'new')!;
        expect(after.messages[0]!.text === 'new').toBe(expected);
      }
      for (const nextStatus of statuses) {
        for (const prevLonger of bools) {
          const expected =
            mergeTagToChoice[
              (
                projMod.project_ask_merge_message!({ $: statusToTag[status] }, { $: statusToTag[nextStatus] }, prevLonger) as {
                  $: keyof typeof mergeTagToChoice;
                }
              ).$
            ];
          expect(projectAskMergeMessage(status, nextStatus, prevLonger)).toBe(expected);
          const prevText = prevLonger ? 'longer live text' : 'short';
          const nextText = prevLonger ? 'short' : 'longer next text';
          const merged = mergeProjectAskThread(
            {
              id: 't1',
              groupId: 'p1',
              messageId: 'm1',
              leadProvider: 'claude',
              leadName: 'Claude Code',
              createdAt: 1,
              updatedAt: 2,
              messages: [{ id: 'a1', seq: 2, role: 'agent', text: prevText, status, createdAt: 1 }],
            },
            {
              id: 't1',
              groupId: 'p1',
              messageId: 'm1',
              leadProvider: 'claude',
              leadName: 'Claude Code',
              createdAt: 1,
              updatedAt: 2,
              messages: [{ id: 'a1', seq: 2, role: 'agent', text: nextText, status: nextStatus, createdAt: 1 }],
            },
          );
          if (expected === 'keep-prev') {
            expect(merged.messages[0]!.status).toBe(status);
            expect(merged.messages[0]!.text).toBe(prevText);
          } else if (expected === 'take-next-keep-prev-text') {
            expect(merged.messages[0]!.status).toBe(nextStatus);
            expect(merged.messages[0]!.text).toBe(prevText);
          } else {
            expect(merged.messages[0]!.status).toBe(nextStatus);
            expect(merged.messages[0]!.text).toBe(nextText);
          }
        }
      }
    }
    // Cross-check real Store SQL isolation for `toLead` project messages against `task_message_visible_to_thread`.
    const db = openDatabase(':memory:');
    try {
      const s = new Store(db);
      s.createGroup({ id: 'p-ask', name: 'Ask Isolation' });
      s.setTaskGroup('p-ask', true, 'Goal');
      s.create({
        id: 'c-exec',
        title: 'Exec',
        createdAt: 1,
        updatedAt: 1,
        agents: [],
        settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', cwd: '/tmp' },
        messages: [],
        agentState: {},
        worktrees: {},
      });
      s.moveToGroup('c-exec', 'p-ask');
      s.createProjectAsk('p-ask', { question: 'Overview?', leadProvider: 'claude', leadName: 'Claude Code' });
      const visible = s.taskMessagesFor('p-ask', 'c-exec', 0, 50);
      expect(visible.total).toBe(0);
      expect(s.taskWaiting('p-ask')).toEqual({});
      expect(s.pendingTaskWake('c-exec')).toBeUndefined();
      expect(projMod.task_message_visible_to_thread!(false, true, false, false, true, true)).toBe(false);

      // Cross-check real Store SQL isolation for `discovery` threads against `task_message_visible_to_recipient`:
      // broadcast and directed project messages never accumulate in `taskWaiting`, `taskMessagesFor`,
      // `pendingTaskWake`, or `pendingTaskWakeThreads` for a discovery chat, while execution threads still see them.
      s.create({
        id: 'c-disc',
        title: 'Clarify',
        createdAt: 0,
        updatedAt: 0,
        agents: [],
        settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', cwd: '/tmp' },
        messages: [],
        agentState: {},
        worktrees: {},
        taskRole: 'discovery',
      });
      s.moveToGroup('c-disc', 'p-ask');
      s.setTaskRole('c-disc', 'discovery');
      s.addTaskMessage('p-ask', { text: 'Broadcast progress update' });
      s.addTaskMessage('p-ask', { text: 'Direct to discovery', to: { threadId: 'c-disc', title: 'Clarify' } });
      expect(s.taskMessagesFor('p-ask', 'c-disc', 0, 50)).toEqual({ messages: [], total: 0 });
      expect(s.taskWaiting('p-ask')['c-disc']).toBeUndefined();
      expect(s.taskWaiting('p-ask')['c-exec']).toBe(1);
      expect(s.pendingTaskWake('c-disc')).toBeUndefined();
      expect(s.pendingTaskWakeThreads().some((th) => th.id === 'c-disc')).toBe(false);
      expect(projMod.task_message_visible_to_recipient!(true, false, false, false, false, true, true)).toBe(false);
      expect(projMod.task_message_visible_to_recipient!(false, false, false, false, false, true, false)).toBe(true);

      // Cross-check Ask-the-Project upload, edit-and-resend, and toolless Bend invariants exhaustively.
      for (const hasText of bools) {
        for (const hasAtt of bools) {
          expect(projectAskHasContent(hasText, hasAtt)).toBe(projMod.project_ask_has_content!(hasText, hasAtt));
        }
      }
      for (const exists of bools) {
        for (const sameProj of bools) {
          for (const isUser of bools) {
            for (const streaming of bools) {
              for (const paused of bools) {
                for (const closing of bools) {
                  for (const hasContent of bools) {
                    expect(projectAskCanEdit(exists, sameProj, isUser, streaming, paused, closing, hasContent)).toBe(
                      projMod.project_ask_can_edit!(exists, sameProj, isUser, streaming, paused, closing, hasContent),
                    );
                  }
                }
              }
            }
          }
        }
      }
      for (const isAsk of bools) {
        for (const sameProj of bools) {
          for (const sameThread of bools) {
            for (const hasAtt of bools) {
              expect(projectAskUploadsAllowed(isAsk, sameProj, sameThread, hasAtt)).toBe(
                projMod.project_ask_uploads_allowed!(isAsk, sameProj, sameThread, hasAtt),
              );
            }
          }
        }
      }
      for (const isSub of bools) {
        for (const hasFolder of bools) {
          for (const hasGoal of bools) {
            for (const hasUploads of bools) {
              expect(projectAskToolless(isSub, hasFolder, hasGoal, hasUploads)).toBe(
                projMod.project_ask_toolless!(isSub, hasFolder, hasGoal, hasUploads),
              );
            }
          }
        }
      }
      // Cross-check real Store.editProjectAskTurn & protectedReads denial of persisted project-ask uploads root.
      const created = s.createProjectAsk('p-ask', {
        question: '',
        attachments: [{ type: 'attachment', id: 'att-1', name: 'spec.md', mimeType: 'text/markdown', size: 12 }],
        leadProvider: 'claude',
        leadName: 'Claude Code',
      });
      // Still streaming -> edit refused (`busy`).
      expect(
        s.editProjectAskTurn('p-ask', created.thread.id, {
          messageId: created.thread.messages[0]!.id,
          question: 'Updated',
          leadProvider: 'claude',
          leadName: 'Claude Code',
        }),
      ).toEqual({ ok: false, reason: 'busy' });
      s.finishProjectAskMessage('p-ask', created.thread.id, created.agentMessageId, { status: 'done', text: 'Answer' });
      // Agent message -> refused (`not-found`); user message with kept attachment + empty text -> allowed.
      expect(
        s.editProjectAskTurn('p-ask', created.thread.id, {
          messageId: created.agentMessageId,
          question: 'Updated',
          leadProvider: 'claude',
          leadName: 'Claude Code',
        }),
      ).toEqual({ ok: false, reason: 'not-found' });
      const edited = s.editProjectAskTurn('p-ask', created.thread.id, {
        messageId: created.thread.messages[0]!.id,
        question: '',
        leadProvider: 'claude',
        leadName: 'Claude Code',
      });
      expect(edited.ok).toBe(true);
      if (edited.ok) expect(edited.keptAttachments).toHaveLength(1);
      // Persisted project-ask uploads root is unconditionally denied by protectedReads() on Unix.
      const tmpProjAskDir = mkdtempSync(join(tmpdir(), 'relay-bend-proj-ask-'));
      try {
        const projRoot = projectAskAttachmentsRoot(tmpProjAskDir);
        mkdirSync(projRoot, { recursive: true });
        for (const allowWs of bools) {
          const denied = protectedReads({ platform: 'linux', dataDir: tmpProjAskDir, allowWorkspaceAskAttachments: allowWs });
          expect(denied).toContain(realPath(projRoot));
        }
      } finally {
        rmSync(tmpProjAskDir, { recursive: true, force: true });
      }
    } finally {
      db.close();
    }
  });

  it('features.bend matches global Ask the Lead Member routing allowlist, normalization, UI effects, and run isolation policy', async () => {
    const featMod = await load('features');
    const bools = [false, true] as const;
    const kinds = [
      ['chat', 'WRouteChat'],
      ['automation', 'WRouteAutomation'],
      ['project', 'WRouteProject'],
      ['settings', 'WRouteSettings'],
      ['action', 'WRouteAction'],
    ] as const;
    const tagToKind: Record<string, (typeof kinds)[number][0]> = {
      WRouteChat: 'chat',
      WRouteAutomation: 'automation',
      WRouteProject: 'project',
      WRouteSettings: 'settings',
      WRouteAction: 'action',
    };
    const tagToEffect: Record<string, 'gone' | 'navigate' | 'open-modal'> = {
      WEffectGone: 'gone',
      WEffectNavigate: 'navigate',
      WEffectOpenModal: 'open-modal',
    };

    for (const [kind, tag] of kinds) {
      for (const hasSchedule of bools) {
        const bendKind = featMod.normalize_workspace_route_kind!({ $: tag }, hasSchedule) as { $: string };
        expect(normalizeWorkspaceRouteKind(kind, hasSchedule)).toBe(tagToKind[bendKind.$]);
      }
      for (const allowed of bools) {
        for (const isModal of bools) {
          const bendEffect = featMod.workspace_ask_route_effect!({ $: tag }, allowed, isModal) as { $: string };
          const tsEffect = workspaceAskRouteEffect(kind, allowed, isModal);
          expect(tsEffect).toBe(tagToEffect[bendEffect.$]);
          expect(workspaceRouteEffectWakes(tsEffect)).toBe(featMod.workspace_route_effect_wakes!(bendEffect));
        }
      }
      for (const targetExists of bools) {
        for (const isProject of bools) {
          for (const hasSchedule of bools) {
            for (const validSettings of bools) {
              for (const validAction of bools) {
                expect(canRouteWorkspaceAsk(kind, { targetExists, isProject, hasSchedule, validSettings, validAction })).toBe(
                  featMod.workspace_ask_route_allowed!({ $: tag }, targetExists, isProject, hasSchedule, validSettings, validAction),
                );
              }
            }
          }
        }
      }
    }

    for (const isWorkspaceAsk of bools) {
      for (const hasCwds of bools) {
        for (const hasProject of bools) {
          for (const isSubModelCli of bools) {
            for (const hasAttachments of bools) {
              const bendPolicy = featMod.workspace_ask_run_policy!(isWorkspaceAsk, hasCwds, hasProject, isSubModelCli, hasAttachments);
              const tsPolicy = workspaceAskRunPolicy({
                isWorkspaceAsk,
                hasCwds,
                hasProject,
                isSubModelCli,
                hasAttachments,
              });
              const bendPerm = featMod.workspace_ask_policy_perm!(bendPolicy) as { $: string };
              expect(tsPolicy.permission).toBe(bendPerm.$ === 'ReadOnly' ? 'read-only' : 'other');
              expect(tsPolicy.attachesHostFiles).toBe(featMod.workspace_ask_policy_attaches_files!(bendPolicy));
              expect(tsPolicy.attachesUserUploads).toBe(featMod.workspace_ask_policy_attaches_uploads!(bendPolicy));
              expect(tsPolicy.freshState).toBe(featMod.workspace_ask_policy_fresh!(bendPolicy));
              expect(tsPolicy.dataOnly).toBe(featMod.workspace_ask_policy_data_only!(bendPolicy));
              expect(tsPolicy.toolless).toBe(featMod.workspace_ask_policy_toolless!(bendPolicy));
            }
          }
        }
      }
    }

    // Cross-check workspaceAskHasContent and workspaceAskUploadsAllowed exhaustively against Bend,
    // and drive real `protectedReads()` to verify sandbox isolation matches the Bend gate.
    const tmpUploadDir = mkdtempSync(join(tmpdir(), 'relay-bend-ws-ask-'));
    try {
      const uploadsDir = workspaceAskAttachmentsRoot(tmpUploadDir);
      mkdirSync(uploadsDir, { recursive: true });
      const resolvedUploadsDir = realPath(uploadsDir);
      for (const a of bools) {
        for (const b of bools) {
          expect(workspaceAskHasContent(a, b)).toBe(featMod.workspace_ask_has_content!(a, b));
          const bendAllowed = featMod.workspace_ask_uploads_allowed!(a, b);
          expect(workspaceAskUploadsAllowed(a, b)).toBe(bendAllowed);
          if (process.platform !== 'win32') {
            const denied = protectedReads({
              platform: process.platform,
              home: tmpUploadDir,
              dataDir: tmpUploadDir,
              allowWorkspaceAskAttachments: workspaceAskUploadsAllowed(a, b),
            });
            expect(denied.includes(resolvedUploadsDir)).toBe(!bendAllowed);
          }
        }
      }
    } finally {
      rmSync(tmpUploadDir, { recursive: true, force: true });
    }

    // Drive real `decideWorkspaceAsk()` and `resolveWorkspaceRoute()` to verify Bend models match production code.
    const live = {
      conversations: [
        { id: 'c1', title: 'Chat 1' },
        { id: 'a1', title: 'Auto 1', schedule: { enabled: true } },
      ],
      groups: [
        { id: 'p1', name: 'Proj 1', task: { goal: 'Ship', since: 1 } },
        { id: 'g1', name: 'Plain 1' },
      ],
    };
    const decided = decideWorkspaceAsk(
      {
        answer: 'Checked.',
        routes: [
          { kind: 'chat', target: 'c1', section: '', label: 'x', reason: 'ok' },
          { kind: 'chat', target: 'a1', section: '', label: 'x', reason: 'promoted to automation' },
          { kind: 'chat', target: 'missing', section: '', label: 'x', reason: 'no' },
          { kind: 'automation', target: 'c1', section: '', label: 'x', reason: 'no schedule' },
          { kind: 'project', target: 'g1', section: '', label: 'x', reason: 'not project' },
          { kind: 'project', target: 'p1', section: 'board', label: 'x', reason: 'ok' },
          { kind: 'settings', target: 'https://evil.test', section: '', label: 'x', reason: 'no' },
          { kind: 'settings', target: 'voice', section: '', label: 'x', reason: 'ok' },
          { kind: 'action', target: 'bad', section: '', label: 'x', reason: 'no' },
          { kind: 'action', target: 'inbox', section: '', label: 'x', reason: 'ok' },
        ],
      },
      live,
      'Check',
    );
    expect(decided.routes.map((r) => `${r.kind}:${r.target}`)).toEqual([
      'chat:c1',
      'automation:a1',
      'project:p1',
      'settings:voice',
      'action:inbox',
    ]);
    expect(resolveWorkspaceRoute(decided.routes[0]!, live).gone).toBe(false);
    expect(resolveWorkspaceRoute(decided.routes[0]!, { conversations: [], groups: [] }).gone).toBe(true);
    expect(resolveWorkspaceRoute(decided.routes[4]!, live)).toEqual({ action: 'inbox', gone: false });

    // Exhaustively cross-check background send/commit gates and newest-unread button status projection against Bend.
    const btnTagToStatus: Record<string, ReturnType<typeof workspaceAskButtonStatus>> = {
      WAskBtnIdle: 'idle',
      WAskBtnRunning: 'running',
      WAskBtnUnread: 'unread',
      WAskBtnError: 'error',
    };
    const latestUnreadCases: readonly [
      readonly { id: string; kind: 'workspaceAsk' | 'workspaceAskError' }[],
      { $: 'WAskUnreadNone' | 'WAskUnreadReply' | 'WAskUnreadError' },
    ][] = [
      [[], { $: 'WAskUnreadNone' }],
      [[{ id: 'n1', kind: 'workspaceAsk' }], { $: 'WAskUnreadReply' }],
      [
        [
          { id: 'n2', kind: 'workspaceAsk' },
          { id: 'n1', kind: 'workspaceAskError' },
        ],
        { $: 'WAskUnreadReply' },
      ],
      [[{ id: 'n1', kind: 'workspaceAskError' }], { $: 'WAskUnreadError' }],
      [
        [
          { id: 'n2', kind: 'workspaceAskError' },
          { id: 'n1', kind: 'workspaceAsk' },
        ],
        { $: 'WAskUnreadError' },
      ],
    ];
    for (const a of bools) {
      for (const b of bools) {
        for (const c of bools) {
          expect(workspaceAskCanSend(a, b, c)).toBe(featMod.workspace_ask_can_send!(a, b, c));
          expect(workspaceAskCommitAllowed(a, b, c)).toBe(featMod.workspace_ask_commit_allowed!(a, b, c));
        }
      }
      for (const [workspaceAsks, bendLatest] of latestUnreadCases) {
        const bendBtn = featMod.workspace_ask_button_status!(a, bendLatest) as { $: string };
        expect(workspaceAskButtonStatus(a, workspaceAsks[0]?.kind)).toBe(btnTagToStatus[bendBtn.$]);
      }
    }

    // Exhaustive cross-check of multi-thread global Ask-the-Lead state machine against bend/features.bend.
    const openTagToTs: Record<string, string> = {
      WAskOpenStreaming: 'streaming',
      WAskOpenLatest: 'latest',
      WAskOpenNew: 'new',
    };
    const afterDelTagToTs: Record<string, string> = {
      WAskAfterDeleteNext: 'next',
      WAskAfterDeleteNew: 'new',
    };
    const msgStatusToTag = {
      streaming: 'WAskMsgStreaming',
      done: 'WAskMsgDone',
      error: 'WAskMsgError',
      aborted: 'WAskMsgAborted',
    } as const;
    const mergeTagToTs: Record<string, string> = {
      WAskMergeKeepPrev: 'keep-prev',
      WAskMergeTakeNext: 'take-next',
      WAskMergeKeepPrevText: 'take-next-keep-prev-text',
    };
    const statuses = ['streaming', 'done', 'error', 'aborted'] as const;

    for (const a of bools) {
      const afterDel = featMod.workspace_ask_after_delete!(a) as { $: string };
      expect(workspaceAskAfterDelete(a)).toBe(afterDelTagToTs[afterDel.$]);
      for (const b of bools) {
        expect(workspaceAskDeleteAllowed(a, b)).toBe(featMod.workspace_ask_delete_allowed!(a, b));
        const openTgt = featMod.workspace_ask_open_target!(a, b) as { $: string };
        expect(workspaceAskOpenTarget(a, b)).toBe(openTagToTs[openTgt.$]);
        for (const c of bools) {
          expect(workspaceAskPillUnread(a, b, c)).toBe(featMod.workspace_ask_pill_unread!(a, b, c));
          for (const d of bools) {
            expect(workspaceAskFollowUpAllowed(a, b, c, d)).toBe(featMod.workspace_ask_follow_up_allowed!(a, b, c, d));
            for (const e of bools) {
              for (const f of bools) {
                expect(workspaceAskEditAllowed(a, b, c, d, e, f)).toBe(featMod.workspace_ask_edit_allowed!(a, b, c, d, e, f));
              }
            }
          }
        }
      }
    }
    for (const s1 of statuses) {
      for (const threadMatch of bools) {
        for (const idMatch of bools) {
          expect(workspaceAskApplyDelta(s1, threadMatch, idMatch)).toBe(
            featMod.workspace_ask_apply_delta!({ $: msgStatusToTag[s1] }, threadMatch, idMatch),
          );
        }
      }
      for (const s2 of statuses) {
        for (const prevLonger of bools) {
          const merged = featMod.workspace_ask_merge_message!({ $: msgStatusToTag[s1] }, { $: msgStatusToTag[s2] }, prevLonger) as {
            $: string;
          };
          expect(workspaceAskMergeMessage(s1, s2, prevLonger)).toBe(mergeTagToTs[merged.$]);
        }
      }
    }
  });

  it('cross-checks voice output (TTS layering, secret scrubbing, local install, capture mutex & briefings) against bend/voice_output.bend', async () => {
    const vo = await load('voice_output');
    const bools = [false, true] as const;

    // 1. Spoken layering: tts_segment_spoken
    const layers = [
      ['act', 'LayerAct'],
      ['secret-act', 'LayerSecretAct'],
      ['thinking', 'LayerThinking'],
      ['know', 'LayerKnow'],
      ['detail', 'LayerDetail'],
    ] as const;
    const depths = [
      ['focus', 'DepthFocus'],
      ['full', 'DepthFull'],
    ] as const;
    for (const [layer, lTag] of layers) {
      for (const [depth, dTag] of depths) {
        expect(ttsSegmentSpoken(layer, depth)).toBe(vo.tts_segment_spoken!({ $: lTag }, { $: dTag }));
      }
    }

    // 2. Cloud TTS secret & readiness gate: tts_cloud_may_send
    const modes = [
      ['browser', 'TtsBrowser'],
      ['cloud', 'TtsCloud'],
      ['local', 'TtsLocal'],
    ] as const;
    for (const [mode, mTag] of modes) {
      for (const backendReady of bools) {
        for (const hasText of bools) {
          for (const withinLimit of bools) {
            for (const hasSecret of bools) {
              for (const fromSecretCard of bools) {
                expect(ttsCloudMaySend({ mode, backendReady, hasText, withinLimit, hasSecret, fromSecretCard })).toBe(
                  vo.tts_cloud_may_send!({ $: mTag }, backendReady, hasText, withinLimit, hasSecret, fromSecretCard),
                );
              }
            }
          }
        }
      }
    }

    // 3. Local TTS install gate & atomic publish
    const installTagMap: Record<string, ReturnType<typeof ttsInstallGate>> = {
      TtsInstallAllow: 'allow',
      TtsInstallRefuseProvided: 'refuse-provided',
      TtsInstallRefuseBusy: 'refuse-busy',
      TtsInstallRefuseUnsupported: 'refuse-unsupported',
    };
    for (const provided of bools) {
      for (const busy of bools) {
        for (const supported of bools) {
          const bendRes = vo.tts_install_gate!(provided, busy, supported) as { $: string };
          expect(ttsInstallGate({ provided, busy, supported })).toBe(installTagMap[bendRes.$]);
        }
      }
    }
    for (const downloadOk of bools) {
      for (const sha256Ok of bools) {
        for (const extractOk of bools) {
          for (const probeOk of bools) {
            for (const notCancelled of bools) {
              expect(ttsInstallMayPublish({ downloadOk, sha256Ok, extractOk, probeOk, notCancelled })).toBe(
                vo.tts_install_may_publish!(downloadOk, sha256Ok, extractOk, probeOk, notCancelled),
              );
            }
          }
        }
      }
    }

    // 4. Auto-read & audio capture mutual exclusion
    for (const autoRead of bools) {
      for (const fromAgent of bools) {
        for (const finished of bools) {
          for (const notPassOnly of bools) {
            for (const hasText of bools) {
              for (const captureActive of bools) {
                expect(ttsMayAutoPlay({ autoRead, fromAgent, finished, notPassOnly, hasText, captureActive })).toBe(
                  vo.tts_may_autoplay!(autoRead, fromAgent, finished, notPassOnly, hasText, captureActive),
                );
              }
            }
          }
        }
      }
    }
    for (const ttsActive of bools) {
      for (const captureStarting of bools) {
        const bendCap = vo.tts_playback_on_capture!(ttsActive, captureStarting) as { $: string };
        expect(ttsPlaybackOnCapture(ttsActive, captureStarting)).toBe(bendCap.$ === 'PlaybackPause' ? 'pause' : 'noop');
      }
    }

    // 5. Oral round briefing route
    const briefTagMap: Record<string, ReturnType<typeof ttsBriefingRoute>> = {
      BriefingLlm: 'llm',
      BriefingDigestFallback: 'digest',
      BriefingEmpty: 'empty',
    };
    for (const hasContent of bools) {
      for (const modelReady of bools) {
        for (const secretsScrubbed of bools) {
          const bendBrief = vo.tts_briefing_route!(hasContent, modelReady, secretsScrubbed) as { $: string };
          expect(ttsBriefingRoute({ hasContent, modelReady, secretsScrubbed })).toBe(briefTagMap[bendBrief.$]);
        }
      }
    }

    // 6. Local neural TTS warmup gate: tts_warmup_should_run
    for (const [mode, mTag] of modes) {
      for (const localReady of bools) {
        for (const installing of bools) {
          for (const alreadyWarming of bools) {
            for (const warmFresh of bools) {
              for (const force of bools) {
                expect(ttsWarmupShouldRun({ mode, localReady, installing, alreadyWarming, warmFresh, force })).toBe(
                  vo.tts_warmup_should_run!({ $: mTag }, localReady, installing, alreadyWarming, warmFresh, force),
                );
              }
            }
          }
        }
      }
    }

    // 7. Local C API resident worker route gate: tts_local_exec_route
    const execRouteTagMap: Record<string, ReturnType<typeof ttsLocalExecRoute>> = {
      LocalWorker: 'worker',
      LocalCli: 'cli',
    };
    for (const relayEngine of bools) {
      for (const hasLib of bools) {
        for (const hasPython of bools) {
          for (const workerHealthy of bools) {
            const bendRoute = vo.tts_local_exec_route!(relayEngine, hasLib, hasPython, workerHealthy) as { $: string };
            expect(ttsLocalExecRoute({ relayEngine, hasLib, hasPython, workerHealthy })).toBe(execRouteTagMap[bendRoute.$]);
          }
        }
      }
    }

    // 8. Local synthesis outcome classification: tts_local_failure_kind
    const failureTagMap: Record<string, ReturnType<typeof ttsLocalFailureKind>> = {
      LocalOk: 'ok',
      LocalCancelled: 'cancelled',
      LocalTimeout: 'timeout',
      LocalFailed: 'failed',
    };
    for (const aborted of bools) {
      for (const timedOut of bools) {
        for (const exitOk of bools) {
          for (const hasOutput of bools) {
            const bendFailure = vo.tts_local_failure_kind!(aborted, timedOut, exitOk, hasOutput) as { $: string };
            expect(ttsLocalFailureKind({ aborted, timedOut, exitOk, hasOutput })).toBe(failureTagMap[bendFailure.$]);
          }
        }
      }
    }

    // 9. Platform & GPU differentiated local backend selection: tts_select_local_backend (all 256 states)
    const backendPrefs: Array<['auto' | 'sherpa-cpu' | 'qwen-cuda' | 'mlx-metal', string]> = [
      ['auto', 'BackendAuto'],
      ['sherpa-cpu', 'BackendCpuPref'],
      ['qwen-cuda', 'BackendCudaPref'],
      ['mlx-metal', 'BackendMlxPref'],
    ];
    const backendTagMap: Record<string, ReturnType<typeof ttsSelectLocalBackend>> = {
      BackendCpu: 'sherpa-cpu',
      BackendCuda: 'qwen-cuda',
      BackendMlx: 'mlx-metal',
    };
    for (const [pref, pTag] of backendPrefs) {
      for (const isAppleSilicon of bools) {
        for (const hasLinuxCuda of bools) {
          for (const mlxInstalled of bools) {
            for (const cudaInstalled of bools) {
              for (const cpuInstalled of bools) {
                for (const hasMlxPython of bools) {
                  const bendBackend = vo.tts_select_local_backend!(
                    { $: pTag },
                    isAppleSilicon,
                    hasLinuxCuda,
                    mlxInstalled,
                    cudaInstalled,
                    cpuInstalled,
                    hasMlxPython,
                  ) as { $: string };
                  expect(
                    ttsSelectLocalBackend({
                      pref,
                      isAppleSilicon,
                      hasLinuxCuda,
                      mlxInstalled,
                      cudaInstalled,
                      cpuInstalled,
                      hasMlxPython,
                    }),
                  ).toBe(backendTagMap[bendBackend.$]);
                }
              }
            }
          }
        }
      }
    }

    // 10. CUDA platform support, wheel tag selection & unified-memory source (all states)
    const ttsPlatforms: Array<[string, string, string]> = [
      ['darwin', 'arm64', 'PlatDarwinArm64'],
      ['darwin', 'x64', 'PlatDarwinX64'],
      ['linux', 'x64', 'PlatLinuxX64'],
      ['linux', 'arm64', 'PlatLinuxArm64'],
      ['win32', 'x64', 'PlatWinX64'],
      ['win32', 'arm64', 'PlatWinArm64'],
    ];
    const cudaVerBands: Array<[number, number, string]> = [
      [11, 8, 'CudaBelow12_1'],
      [12, 0, 'CudaBelow12_1'],
      [12, 1, 'Cuda12_1'],
      [12, 4, 'Cuda12_4'],
      [12, 6, 'Cuda12_6'],
      [12, 8, 'Cuda12_8'],
      [13, 0, 'Cuda13Plus'],
    ];
    const wheelTagMap: Record<string, ReturnType<typeof ttsResolveCudaWheelTag>> = {
      WheelNone: undefined,
      WheelCu121: 'cu121',
      WheelCu124: 'cu124',
      WheelCu126: 'cu126',
      WheelCu128: 'cu128',
      WheelCu130: 'cu130',
    };
    const memSourceMap: Record<string, ReturnType<typeof ttsCudaMemorySource>> = {
      MemDiscreteVram: 'discrete-vram',
      MemUnifiedRam: 'unified-ram',
      MemUnknown: 'unknown',
    };
    for (const [plat, arch, pTag] of ttsPlatforms) {
      expect(ttsCudaPlatformSupported(plat, arch)).toBe(vo.tts_cuda_platform_supported!({ $: pTag }));
      for (const [major, minor, vTag] of cudaVerBands) {
        const bendWheel = vo.tts_cuda_wheel_tag!({ $: pTag }, { $: vTag }) as { $: string };
        expect(ttsResolveCudaWheelTag(plat, arch, major, minor)).toBe(wheelTagMap[bendWheel.$]);
      }
      for (const hasDiscreteVram of bools) {
        for (const unifiedNa of bools) {
          const bendMem = vo.tts_cuda_memory_source!({ $: pTag }, hasDiscreteVram, unifiedNa) as { $: string };
          expect(ttsCudaMemorySource(plat, arch, hasDiscreteVram, unifiedNa)).toBe(memSourceMap[bendMem.$]);
        }
      }
    }

    // Drive real production code (`extractMessageSpeech` & `TtsService`) to confirm invariants hold end-to-end.
    const spoken = extractMessageSpeech(
      {
        id: 'm-sec',
        author: { kind: 'agent', agentId: 'a1' },
        agentName: 'Claude',
        status: 'done',
        parts: [
          { type: 'thinking', text: 'Internal private chain-of-thought reasoning.' },
          { type: 'text', text: 'Done.' },
          { type: 'secrets', id: 's1', folder: '/repo', asks: [{ name: 'SUPER_SECRET', label: 'Super Secret', status: 'waiting' }] },
        ],
      },
      { lang: 'en', depth: 'full' },
    );
    const spokenJoined = spoken.map((u) => u.text).join(' ');
    expect(spokenJoined).not.toContain('SUPER_SECRET');
    expect(spokenJoined).not.toContain('chain-of-thought');

    const tmp = mkdtempSync(join(tmpdir(), 'relay-bend-tts-'));
    const db = openDatabase(join(tmp, 'relay.db'));
    try {
      const settings = new SettingsStore(db);
      settings.backends.setApiKey('openai', 'sk-bend-verify-key-1234567890');
      let sent = 0;
      const tts = new TtsService(settings, {
        dir: join(tmp, 'tts'),
        provided: true,
        send: async () => {
          sent++;
          return new Response(new Uint8Array([1, 2]), { status: 200 });
        },
      });
      tts.update({ mode: 'cloud' });
      expect(() => tts.install('kokoro-int8-v1.1')).toThrow();
      const fakeSecret = `sk-proj-${'abcdefghijklmnopqrstuvwxyz123456'}`;
      await expect(tts.speak({ text: `Secret ${fakeSecret}` })).rejects.toThrow();
      expect(sent).toBe(0);

      // Verify live TtsService.status().local.activeBackend obeys the Bend cpu-pref law even on GPU hosts.
      const gpuTts = new TtsService(settings, {
        dir: join(tmp, 'tts-gpu'),
        platform: 'darwin',
        arch: 'arm64',
        pythonBin: '/usr/bin/python3',
      });
      gpuTts.update({ mode: 'local', localBackend: 'auto' });
      expect(gpuTts.status().local.activeBackend).toBe('mlx-metal');
      gpuTts.update({ localBackend: 'sherpa-cpu' });
      expect(gpuTts.status().local.activeBackend).toBe('sherpa-cpu');
      gpuTts.shutdown();

      // Drive live TtsService for Bend CUDA memory-source invariants (arm64 unified vs discrete, x64 never unified).
      const gib = 1024 ** 3;
      const armUnified = new TtsService(settings, {
        dir: join(tmp, 'tts-arm-unified'),
        platform: 'linux',
        arch: 'arm64',
        pythonBin: '/usr/bin/python3',
        hardware: {
          platform: 'linux-arm64',
          gpu: 'cuda',
          gpuLabel: 'NVIDIA CUDA (13.x)',
          cudaMajor: 13,
          cudaWheelTag: 'cu130',
          recommendedBackend: 'qwen-cuda',
        },
        probeMemory: () => ({ totalRamBytes: 121 * gib, availableRamBytes: 100 * gib, unifiedMemory: true }),
      });
      armUnified.update({ mode: 'local', localBackend: 'auto' });
      expect(armUnified.status().local.activeBackend).toBe('qwen-cuda');
      expect(armUnified.status().local.hardware.unifiedMemory).toBe(true);
      expect(armUnified.status().local.hardware.gpuMemoryTotalBytes).toBe(121 * gib);
      armUnified.shutdown();

      const x64NoUnified = new TtsService(settings, {
        dir: join(tmp, 'tts-x64-nounified'),
        platform: 'linux',
        arch: 'x64',
        pythonBin: '/usr/bin/python3',
        hardware: {
          platform: 'linux-x64',
          gpu: 'cuda',
          gpuLabel: 'NVIDIA CUDA (12.x)',
          cudaMajor: 12,
          cudaWheelTag: 'cu128',
          recommendedBackend: 'qwen-cuda',
        },
        probeMemory: () => ({ totalRamBytes: 64 * gib, availableRamBytes: 50 * gib, unifiedMemory: true }),
      });
      expect(x64NoUnified.status().local.hardware.unifiedMemory).toBeUndefined();
      expect(x64NoUnified.status().local.hardware.gpuMemoryAvailableBytes).toBeUndefined();
      x64NoUnified.shutdown();
    } finally {
      db.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('cross-checks Tailscale pairing QR origin, Serve admission, and lookup route against security.bend', async () => {
    const sec = await load('security');
    const bools = [false, true] as const;

    // 1. phone_origin_allowed vs allowedPhoneOrigin() across all 32 boolean combinations.
    for (const isHttps of bools) {
      for (const isTsNet of bools) {
        for (const hasPathOrCreds of bools) {
          for (const portValid of bools) {
            for (const hostInAllowlist of bools) {
              const bendAllowed = sec.phone_origin_allowed!(isHttps, isTsNet, hasPathOrCreds, portValid, hostInAllowlist);
              const scheme = isHttps ? 'https' : 'http';
              const host = isTsNet ? 'DESKTOP-WIN.tail1234.ts.net' : 'desktop-win.example.com';
              const port = portValid ? ':8443' : ':70000';
              const suffix = hasPathOrCreds ? '/extra' : '';
              const url = `${scheme}://${host}${port}${suffix}`;
              const extraHosts = hostInAllowlist ? [host.toLowerCase()] : ['other.tail1234.ts.net'];
              const tsAllowed = Boolean(allowedPhoneOrigin(url, extraHosts));
              expect(tsAllowed, JSON.stringify({ isHttps, isTsNet, hasPathOrCreds, portValid, hostInAllowlist })).toBe(bendAllowed);
            }
          }
        }
      }
    }

    // 2. tailscale_serve_entry_allowed vs servedUrl() for both background and Foreground configs (HTTP & TCPForward).
    for (const foreground of bools) {
      for (const tcpKind of ['https', 'http', 'tcp-forward'] as const) {
        const isHttpOrTcp = tcpKind !== 'https';
        for (const isFunnel of bools) {
          for (const hasOtherHandlers of bools) {
            for (const proxiesTarget of bools) {
              const bendAllowed = sec.tailscale_serve_entry_allowed!(isFunnel, isHttpOrTcp, hasOtherHandlers, proxiesTarget);
              const hostPort = 'win-box.tail1234.ts.net:443';
              const tcpListener =
                tcpKind === 'http' ? { HTTP: true } : tcpKind === 'tcp-forward' ? { TCPForward: '127.0.0.1:22' } : { HTTPS: true };
              const layer = {
                TCP: { '443': tcpListener },
                Web: {
                  [hostPort]: {
                    Handlers: {
                      '/': { Proxy: proxiesTarget ? 'http://127.0.0.1:8787' : 'http://127.0.0.1:9999' },
                      ...(hasOtherHandlers ? { '/other': { Proxy: 'http://127.0.0.1:3000' } } : {}),
                    },
                  },
                },
                ...(isFunnel ? { AllowFunnel: { [hostPort]: true } } : {}),
              };
              const json = JSON.stringify(foreground ? { Foreground: { s1: layer } } : layer);
              const tsAllowed = Boolean(servedUrl(json, 8787));
              expect(tsAllowed, JSON.stringify({ foreground, tcpKind, isFunnel, hasOtherHandlers, proxiesTarget })).toBe(bendAllowed);
            }
          }
        }
      }
    }

    // 3. phone_address_route vs phoneAddressRoute() and resolvePhoneAddress().
    const routeTag = (v: unknown) => {
      const tag = (v as { $?: string })?.$;
      return tag === 'PhoneRouteNone' ? 'none' : tag === 'PhoneRouteDesktopParent' ? 'desktop-parent' : 'local-tailscale';
    };
    for (const hasTsNet of bools) {
      for (const hasParent of bools) {
        const bendRoute = routeTag(sec.phone_address_route!(hasTsNet, hasParent));
        const extraHosts = hasTsNet ? ['WIN-PC.tail1234.ts.net'] : ['example.com'];
        expect(phoneAddressRoute(extraHosts, hasParent)).toBe(bendRoute);
        let called: 'none' | 'desktop-parent' | 'local-tailscale' = 'none';
        await resolvePhoneAddress({
          extraHosts,
          port: 8787,
          ...(hasParent
            ? {
                askParent: async () => {
                  called = 'desktop-parent';
                  return 'https://win-pc.tail1234.ts.net';
                },
              }
            : {}),
          localServedUrl: async () => {
            called = 'local-tailscale';
            return 'https://win-pc.tail1234.ts.net';
          },
        });
        expect(called).toBe(bendRoute);
      }
    }
  });

  it('cross-checks Windows Certum SimplySign signing & update continuity against security.bend', async () => {
    const sec = await load('security');
    const VALID_SEED = 'JBSWY3DPEHPK3PXP';

    // 1. win_signing_config_outcome + win_signing_runs vs validateWinSigningConfig + shouldRunWinSigning
    for (const hasAlias of [false, true]) {
      for (const aliasValid of [false, true]) {
        for (const hasAnyOther of [false, true]) {
          for (const secretsValid of [false, true]) {
            for (const cardValid of [false, true]) {
              const env: NodeJS.ProcessEnv = {};
              if (hasAlias) env.CERTUM_CERT_ALIAS = aliasValid ? 'Chih-Yu Yeh' : 'bad|alias';
              if (hasAlias) {
                if (secretsValid) {
                  env.CERTUM_EMAIL = 'dev@example.com';
                  env.CERTUM_TOTP_SECRET = VALID_SEED;
                } else {
                  env.CERTUM_EMAIL = 'not-an-email';
                  env.CERTUM_TOTP_SECRET = 'short';
                }
                if (!cardValid) env.CERTUM_CARD = '1234';
                else if (hasAnyOther) env.CERTUM_CARD = '1234567890123456';
              } else if (hasAnyOther) {
                env.CERTUM_EMAIL = 'dev@example.com';
              }

              const bendOutcome = sec.win_signing_config_outcome!(hasAlias, aliasValid, hasAnyOther, secretsValid, cardValid) as {
                $: string;
              };
              for (const prerelease of [false, true]) {
                const tsRes = validateWinSigningConfig(env, { prerelease });
                const tsTag = !tsRes.ok ? 'WinSignConfigError' : tsRes.value.configured ? 'WinSignConfigured' : 'WinSignDisabled';
                expect(tsTag).toBe(bendOutcome.$);

                const bendRuns = Boolean(sec.win_signing_runs!(bendOutcome, prerelease));
                const tsRuns = tsRes.ok ? shouldRunWinSigning(tsRes.value.configured, prerelease) : false;
                expect(tsRuns).toBe(bendRuns);
                if (tsRes.ok) expect(tsRes.value.enabled).toBe(bendRuns);
              }
            }
          }
        }
      }
    }

    // 2. win_update_allowed vs verifyWindowsInstaller
    const currentCases = [
      { tag: 'WinCurNotSigned', sig: { status: 'NotSigned' } },
      { tag: 'WinCurValid', sig: { status: 'Valid', subject: 'CN=Chih-Yu Yeh, C=TW' } },
      { tag: 'WinCurInvalid', sig: { status: 'HashMismatch', subject: 'CN=Chih-Yu Yeh, C=TW' } },
    ] as const;
    for (const cur of currentCases) {
      for (const installerValid of [false, true]) {
        for (const signerMatches of [false, true]) {
          const bendAllowed = Boolean(sec.win_update_allowed!({ $: cur.tag }, installerValid, signerMatches));
          const installerSig = installerValid
            ? { status: 'Valid', subject: signerMatches ? 'CN=Chih-Yu Yeh, C=TW' : 'CN=Other Person, C=US' }
            : { status: 'NotSigned' };
          let tsAllowed = true;
          try {
            await verifyWindowsInstaller({
              installer: 'new.exe',
              currentExe: 'cur.exe',
              env: {},
              probe: async (p) => (p === 'cur.exe' ? cur.sig : installerSig),
            });
          } catch {
            tsAllowed = false;
          }
          expect(tsAllowed, `${cur.tag}/${installerValid}/${signerMatches}`).toBe(bendAllowed);
        }
      }
    }
  });

  it('cross-checks Bend desktop_icons and wsl_should_retry_install against real TS code', async () => {
    const deskIcons = await load('desktop_icons');
    const wsl = await load('wsl_setup');
    const bools = [false, true];
    const platforms = [
      { ts: 'darwin' as const, bend: { $: 'PlatDarwin' } },
      { ts: 'win32' as const, bend: { $: 'PlatWin32' } },
      { ts: 'linux' as const, bend: { $: 'PlatLinux' } },
    ];

    // 1. ICO frame encoding: < 256 must be DIB, 256 must be PNG.
    for (const size of [16, 24, 32, 48, 64, 128, 256]) {
      const bendEnc = (deskIcons.ico_entry_encoding!(size >= 256) as { $: string }).$;
      expect(icoEncodingForSize(size)).toBe(bendEnc === 'EncPng' ? 'png' : 'dib');
    }

    // 2. Runtime BrowserWindow icon path resolution across platforms, packaged/dev modes, and icon.ico presence.
    for (const plat of platforms) {
      for (const packaged of bools) {
        for (const icoOnDisk of bools) {
          const bendKind = (deskIcons.window_icon_kind!(plat.bend, icoOnDisk) as { $: string }).$;
          const resolved = windowIconPath({
            platform: plat.ts,
            packaged,
            appPath: '/app.asar',
            resourcesPath: '/res',
            exists: () => icoOnDisk,
          });
          const tsKind = resolved === undefined ? 'WinIconNone' : resolved.endsWith('.ico') ? 'WinIconIco' : 'WinIconPng';
          expect(tsKind, `${plat.ts} packaged=${packaged} icoOnDisk=${icoOnDisk}`).toBe(bendKind);
        }
      }
    }

    // 3. Tray icon style across platforms.
    for (const plat of platforms) {
      const bendTray = (deskIcons.tray_icon_kind!(plat.bend) as { $: string }).$;
      const tsTray = trayIconPath({ platform: plat.ts, appPath: '/app' }).template ? 'TrayTemplate' : 'TrayColor';
      expect(tsTray, plat.ts).toBe(bendTray);
    }

    // 4. Packaged icon completeness gate across platforms.
    for (const plat of platforms) {
      for (const hasRuntimePngs of bools) {
        for (const hasPlatformIcon of bools) {
          for (const hasDesktopName of bools) {
            const bendOk = Boolean(deskIcons.packaged_icons_valid!(plat.bend, hasRuntimePngs, hasPlatformIcon, hasDesktopName));
            const tsOk = packagedIconsValid({ platform: plat.ts, hasRuntimePngs, hasPlatformIcon, hasDesktopName });
            expect(tsOk, `${plat.ts} rt=${hasRuntimePngs} plat=${hasPlatformIcon} dn=${hasDesktopName}`).toBe(bendOk);
          }
        }
      }
    }

    // 4b. Windows shortcut icon cache-busting source selection across all inputs, cross-checked against
    // both `shortcutIconSource` and real `resolveWindowsShortcutIcon`.
    const iconSrcMap = {
      IconVersionedIco: 'versioned-ico',
      IconStaticIco: 'static-ico',
      IconAppExe: 'app-exe',
    } as const;
    for (const hasResourcesIco of bools) {
      for (const versionedCopyOk of bools) {
        const bendSrc = (deskIcons.shortcut_icon_source!(hasResourcesIco, versionedCopyOk) as { $: keyof typeof iconSrcMap }).$;
        expect(shortcutIconSource({ hasResourcesIco, versionedCopyOk }), `ico=${hasResourcesIco} copy=${versionedCopyOk}`).toBe(
          iconSrcMap[bendSrc],
        );
        const copied = new Set<string>();
        const resolved = resolveWindowsShortcutIcon({
          resourcesPath: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\harness-relay\\resources',
          version: '2026-12-26.3',
          readdir: () => (hasResourcesIco ? ['icon.ico'] : []),
          exists: (p) => (p.toLowerCase().endsWith('\\icon.ico') ? hasResourcesIco : copied.has(p)),
          copyFile: (_src, dst) => {
            if (!versionedCopyOk) throw new Error('EACCES');
            copied.add(dst);
          },
        });
        const actualKind =
          resolved === undefined ? 'app-exe' : resolved.toLowerCase().endsWith('\\icon.ico') ? 'static-ico' : 'versioned-ico';
        expect(actualKind, `resolveWindowsShortcutIcon ico=${hasResourcesIco} copy=${versionedCopyOk}`).toBe(iconSrcMap[bendSrc]);
      }
    }

    // 4c. Runtime Windows shortcut self-heal gate across all 2^5 = 32 combinations, cross-checked
    // against both `shortcutRepairAction` and real `planWindowsShortcutRepair`.
    const repairMap = {
      ShortcutSkip: 'skip',
      ShortcutOk: 'ok',
      ShortcutRepair: 'repair',
    } as const;
    const expectedExe = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\harness-relay\\Harness Relay.exe';
    const expectedIcon = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\harness-relay\\resources\\icon-2026.1226.3-42.ico';
    const expectedAppId = 'io.github.agentic-system-lab.harness-relay';
    for (const exists of bools) {
      for (const owned of bools) {
        for (const targetMatches of bools) {
          for (const iconIsFreshIco of bools) {
            for (const aumiMatches of bools) {
              const bendAct = (
                deskIcons.shortcut_repair_action!(exists, owned, targetMatches, iconIsFreshIco, aumiMatches) as {
                  $: keyof typeof repairMap;
                }
              ).$;
              expect(
                shortcutRepairAction({ exists, owned, targetMatches, iconIsFreshIco, aumiMatches }),
                `e=${exists} o=${owned} t=${targetMatches} i=${iconIsFreshIco} a=${aumiMatches}`,
              ).toBe(repairMap[bendAct]);

              // Drive the real `planWindowsShortcutRepair` over feasible combinations:
              // (an unowned shortcut cannot simultaneously match expectedExe or expectedAppId).
              if (!owned && (targetMatches || aumiMatches)) continue;
              const target = !owned
                ? 'C:\\Other\\OtherApp.exe'
                : targetMatches
                  ? expectedExe
                  : 'C:\\Users\\Alice\\AppData\\Local\\Temp\\ns1234.tmp\\old-install\\Harness Relay.exe';
              const icon = iconIsFreshIco ? expectedIcon : expectedExe;
              const appUserModelId = !owned ? 'com.other.app' : aumiMatches ? expectedAppId : '';
              const plan = planWindowsShortcutRepair({
                exists,
                details: exists ? { target, icon, iconIndex: 0, appUserModelId } : undefined,
                expectedExe,
                expectedIcon,
                expectedAppId,
                iconExists: () => true,
              });
              expect(
                plan.action,
                `planWindowsShortcutRepair e=${exists} o=${owned} t=${targetMatches} i=${iconIsFreshIco} a=${aumiMatches}`,
              ).toBe(repairMap[bendAct]);
            }
          }
        }
      }
    }

    // 5. WSL transient install retry gate across all problem kinds, attempt budgets, and transient flags.
    const problems: { ts: WslProblem; bend: { $: string } }[] = [
      { ts: 'not-installed', bend: { $: 'ProbNotInstalled' } },
      { ts: 'not-enabled', bend: { $: 'ProbNotEnabled' } },
      { ts: 'old', bend: { $: 'ProbOld' } },
      { ts: 'wsl1', bend: { $: 'ProbWsl1' } },
      { ts: 'virtualization', bend: { $: 'ProbVirtualization' } },
      { ts: 'failed', bend: { $: 'ProbFailed' } },
    ];
    for (const belowMax of bools) {
      for (const prob of problems) {
        for (const isTransient of bools) {
          const bendRetry = Boolean(wsl.wsl_should_retry_install!(belowMax, prob.bend, isTransient));
          const tsRetry = shouldRetryWslInstall({
            attempt: belowMax ? 1 : 3,
            maxAttempts: 3,
            problem: prob.ts,
            transient: isTransient,
          });
          expect(tsRetry, `below=${belowMax} prob=${prob.ts} trans=${isTransient}`).toBe(bendRetry);
        }
      }
    }
  });

  it('cross-checks Bend desktop_default_folder and desktop_default_folder_outcome against real TS code', async () => {
    const inst = await load('install_lifecycle');
    const { finalizeDefaultFolder, resolveDefaultFolder } = await import('../desktop/src/env');

    const savedCases = [
      { tag: 'SavedNone', value: undefined },
      { tag: 'SavedChats', value: 'chats' as const },
      { tag: 'SavedHome', value: 'home' as const },
    ];
    const sourceToTag = { env: 'SourceEnv', chats: 'SourceChats', home: 'SourceHome' } as const;
    const persistToTag = (p?: 'chats' | 'home') => (p === 'chats' ? 'PersistChats' : p === 'home' ? 'PersistHome' : 'PersistNone');

    const home = '/Users/alice';
    const chats = '/Users/alice/harnessrelay/chats';

    for (const hasEnv of [false, true]) {
      for (const saved of savedCases) {
        for (const hasExistingData of [false, true]) {
          const bendDec = inst.desktop_default_folder!(hasEnv, { $: saved.tag }, hasExistingData);
          const tsDec = resolveDefaultFolder({
            envDefaultCwd: hasEnv ? '/custom/env' : undefined,
            saved: saved.value,
            hasExistingData,
            home,
            chatsDir: chats,
          });
          expect(sourceToTag[tsDec.source], `${hasEnv}/${saved.tag}/${hasExistingData}`).toBe(
            (inst.df_source!(bendDec) as { $: string }).$,
          );
          expect(tsDec.createChatsDir, `${hasEnv}/${saved.tag}/${hasExistingData}`).toBe(Boolean(inst.df_create_chats!(bendDec)));
          expect(persistToTag(tsDec.persist), `${hasEnv}/${saved.tag}/${hasExistingData}`).toBe(
            (inst.df_persist!(bendDec) as { $: string }).$,
          );

          for (const createOk of [false, true]) {
            const bendOut = inst.desktop_default_folder_outcome!(bendDec, createOk);
            const tsOut = finalizeDefaultFolder(tsDec, createOk, home);
            expect(sourceToTag[tsOut.source], `out:${hasEnv}/${saved.tag}/${hasExistingData}/${createOk}`).toBe(
              (inst.df_source!(bendOut) as { $: string }).$,
            );
            expect(tsOut.createChatsDir, `out:${hasEnv}/${saved.tag}/${hasExistingData}/${createOk}`).toBe(
              Boolean(inst.df_create_chats!(bendOut)),
            );
            expect(persistToTag(tsOut.persist), `out:${hasEnv}/${saved.tag}/${hasExistingData}/${createOk}`).toBe(
              (inst.df_persist!(bendOut) as { $: string }).$,
            );
          }
        }
      }
    }
  });

  it('cross-checks Bend gh_help_decision against real ghHelpView and itemHref', async () => {
    const inst = await load('install_lifecycle');
    const { ghHelpView } = await import('../src/web/share');
    const { itemHref } = await import('../src/web/route');
    const modeToTag = {
      'signed-in': 'GhHelpSignedIn',
      'install-in-settings': 'GhHelpInstallSettings',
      'sign-in': 'GhHelpSignIn',
    } as const;
    const problems = [
      { ts: 'gh-missing' as const, bend: { $: 'GhProbMissing' } },
      { ts: 'gh-signed-out' as const, bend: { $: 'GhProbSignedOut' } },
    ];
    for (const prob of problems) {
      for (const signedIn of [false, true]) {
        const bendDec = inst.gh_help_decision!(prob.bend, signedIn);
        const tsView = ghHelpView(prob.ts, signedIn);
        expect(modeToTag[tsView.mode], `${prob.ts}/${signedIn}:mode`).toBe((inst.gh_help_mode!(bendDec) as { $: string }).$);
        const routesToSettings = tsView.settingsItem === 'github';
        expect(routesToSettings, `${prob.ts}/${signedIn}:settings`).toBe(Boolean(inst.gh_help_routes_to_settings!(bendDec)));
        if (routesToSettings) {
          expect(itemHref(tsView.settingsItem!)).toBe('#/settings/apps/github');
        }
        expect(tsView.showSignIn, `${prob.ts}/${signedIn}:signin`).toBe(Boolean(inst.gh_help_shows_signin!(bendDec)));
        expect(tsView.showTerminalLogin, `${prob.ts}/${signedIn}:terminal`).toBe(Boolean(inst.gh_help_shows_terminal!(bendDec)));
      }
    }
  });

  it('cross-checks Bend memory_change_review, project_ledger_needs_review, and quiet_outcome against real TypeScript functions', async () => {
    const feat = await load('features');
    const { memoryChangeReview, countsTowardLimit } = await import('../src/shared/memory');
    const { projectLedgerNeedsReview } = await import('../src/shared/projectLedger');
    const { quietOutcome } = await import('../src/shared/notify');

    const actors = [
      { ts: 'user' as const, bend: { $: 'MemActorUser' } },
      { ts: 'agent' as const, bend: { $: 'MemActorAgent' } },
      { ts: 'lead' as const, bend: { $: 'MemActorLead' } },
    ];
    const ops = [
      { ts: 'write' as const, bend: { $: 'MemOpWrite' } },
      { ts: 'correct' as const, bend: { $: 'MemOpCorrect' } },
      { ts: 'archive' as const, bend: { $: 'MemOpArchive' } },
      { ts: 'pin' as const, bend: { $: 'MemOpPin' } },
      { ts: 'unpin' as const, bend: { $: 'MemOpUnpin' } },
    ];
    const scopes = [
      { ts: undefined, bend: { $: 'ScopeEverywhere' } },
      { ts: '/tmp/proj', bend: { $: 'ScopeProject' } },
    ];
    const pins = [
      { ts: undefined, bend: { $: 'PinNone' } },
      { ts: 'lead' as const, bend: { $: 'PinLead' } },
      { ts: 'user' as const, bend: { $: 'PinUser' } },
    ];
    const verdictTag = { apply: 'MemApply', review: 'MemReview', refuse: 'MemRefuse' } as const;

    for (const a of actors) {
      for (const review of [
        { ts: 'auto' as const, bend: false },
        { ts: 'manual' as const, bend: true },
      ]) {
        expect(projectLedgerNeedsReview(a.ts, review.ts), `${a.ts}/${review.ts}`).toBe(
          Boolean(feat.project_ledger_needs_review!(a.bend, review.bend)),
        );
      }
      for (const op of ops) {
        for (const sc of scopes) {
          for (const rev of [false, true]) {
            for (const uo of [false, true]) {
              for (const pb of pins) {
                const ts = memoryChangeReview({ actor: a.ts, op: op.ts, cwd: sc.ts, review: rev, usersOwn: uo, pinnedBy: pb.ts });
                const bend = feat.memory_change_review!(a.bend, op.bend, sc.bend, rev, uo, pb.bend) as { $: string };
                expect(verdictTag[ts], `${a.ts}/${op.ts}/${sc.ts}/${rev}/${uo}/${pb.ts}`).toBe(bend.$);
              }
            }
          }
        }
      }
    }

    expect(countsTowardLimit({ state: 'archived' })).toBe(Boolean(feat.memory_counts_toward_limit!(true)));
    expect(countsTowardLimit({ state: 'active' })).toBe(Boolean(feat.memory_counts_toward_limit!(false)));

    for (const qe of [false, true]) {
      for (const qo of [false, true]) {
        for (const ur of [false, true]) {
          for (const ap of [false, true]) {
            for (const nc of [false, true]) {
              for (const nn of [false, true]) {
                for (const nt of [false, true]) {
                  const ts = quietOutcome({
                    origin: qo ? 'schedule' : 'user',
                    byUser: ur,
                    stoppedByUser: false,
                    replies: [{ status: 'done', textPassed: ap, quietParts: nt, changedFiles: nc ? 0 : 1 }],
                    needNow: nn ? undefined : 'approval',
                    needAtStart: undefined,
                    checksFailed: false,
                    leadReviewWritten: false,
                    refusedApprovals: 0,
                    quietRunsOff: !qe,
                  });
                  const bend = Boolean(feat.quiet_outcome!(qe, qo, ur, ap, nc, nn, nt));
                  expect(ts).toBe(bend);
                }
              }
            }
          }
        }
      }
    }
  });

  it('cross-checks Bend decide_task_wake_kind, repeat_failure_notifies, admit_run, and should_yield_seat against real TypeScript functions', async () => {
    const proj = await load('projects');
    const auto = await load('automations');
    const orch = await load('orchestrator');
    const feat = await load('features');
    const { decideTaskWake } = await import('../src/shared/taskWake');
    const { repeatFailureStep } = await import('../src/shared/notify');
    const { admitRun, shouldYieldSeat } = await import('../src/shared/runAdmission');

    for (const byUser of [false, true]) {
      for (const approved of [false, true]) {
        for (const underCap of [false, true]) {
          for (const batchZero of [false, true]) {
            const ts = decideTaskWake({
              now: 100_000,
              cause: approved ? { kind: 'approved' } : { kind: 'task-message' },
              byUser,
              batchMs: batchZero ? 0 : 3000,
              windowMs: 60_000,
              perWindow: 3,
              recentStarts: underCap ? [90_000] : [70_000, 80_000, 90_000],
            });
            const bend = proj.decide_task_wake_kind!(byUser, approved, underCap, batchZero) as { $: string };
            expect(ts.do === 'now' ? 'WakeNow' : 'WakeDelay').toBe(bend.$);
          }
        }
      }
    }

    for (const qe of [false, true]) {
      for (const same of [false, true]) {
        const ts = repeatFailureStep(same ? { key: 'k1', firstAt: 1000, lastAt: 2000, count: 1 } : undefined, 'k1', 3000);
        const tsNotifies = qe ? ts.alert : true;
        const bend = Boolean(auto.repeat_failure_notifies!(qe, same));
        expect(tsNotifies).toBe(bend);
      }
    }

    const entries = [
      { ts: 'user' as const, bend: { $: 'EntryUser' } },
      { ts: 'schedule' as const, bend: { $: 'EntrySchedule' } },
      { ts: 'event' as const, bend: { $: 'EntryEvent' } },
      { ts: 'webhook' as const, bend: { $: 'EntryWebhook' } },
      { ts: 'task-wake' as const, bend: { $: 'EntryTaskWake' } },
      { ts: 'job-wake' as const, bend: { $: 'EntryJobWake' } },
      { ts: 'follow-up' as const, bend: { $: 'EntryFollowUp' } },
      { ts: 'resume' as const, bend: { $: 'EntryResume' } },
      { ts: 'external-bot' as const, bend: { $: 'EntryExternalBot' } },
    ];
    for (const ep of entries) {
      for (const limitZero of [false, true]) {
        for (const hasSeat of [false, true]) {
          for (const underLimit of [false, true]) {
            const ts = admitRun({
              limit: limitZero ? 0 : 2,
              activeSeats: underLimit ? 1 : 2,
              entryPoint: ep.ts,
              hasSeat,
            });
            const bend = Boolean(orch.admit_run!(limitZero, hasSeat, underLimit, ep.bend));
            expect(ts === 'admit').toBe(bend);
          }
        }
      }
    }

    for (const wa of [false, true]) {
      for (const wu of [false, true]) {
        expect(shouldYieldSeat({ waitingApproval: wa, waitingUser: wu })).toBe(Boolean(orch.should_yield_seat!(wa, wu)));
      }
    }

    const clarifyTag = (a: ReturnType<typeof discoveryClarifyAction>) =>
      a === 'create-new' ? 'ClarifyCreateNew' : a === 'reuse-follow-up' ? 'ClarifyReuseFollowUp' : 'ClarifyReuseOnly';
    for (const hasExistingDiscovery of [false, true]) {
      for (const fromPlan of [false, true]) {
        for (const hasPlanContext of [false, true]) {
          const ts = discoveryClarifyAction({ hasExistingDiscovery, fromPlan, hasPlanContext });
          const bend = proj.discovery_clarify_action!(hasExistingDiscovery, fromPlan, hasPlanContext) as { $: string };
          expect(clarifyTag(ts)).toBe(bend.$);
        }
      }
    }

    const recalledTag = (s: ReturnType<typeof turnRecalledSources>) =>
      s === 'none'
        ? 'TurnMemNone'
        : s === 'pinned-only'
          ? 'TurnMemPinnedOnly'
          : s === 'recalled-only'
            ? 'TurnMemRecalledOnly'
            : 'TurnMemBoth';
    for (const enabled of [false, true]) {
      for (const isFresh of [false, true]) {
        for (const hasPinned of [false, true]) {
          for (const hasRecalled of [false, true]) {
            const ts = turnRecalledSources(enabled, isFresh, hasPinned, hasRecalled);
            const bend = feat.turn_recalled_sources!(enabled, isFresh, hasPinned, hasRecalled) as { $: string };
            expect(recalledTag(ts)).toBe(bend.$);
          }
        }
      }
    }

    // Adjustment jump centering & resize-follow cross-checks.
    for (const panelPos of [false, true]) {
      for (const viewPos of [false, true]) {
        for (const fits of [false, true]) {
          const panelHeight = !panelPos ? 0 : fits ? 240 : 900;
          const viewHeight = !viewPos ? 0 : 600;
          const ts = adjustmentJumpAlign(panelHeight, viewHeight);
          const bend = proj.adjustment_jump_align!(panelPos, viewPos, fits) as { $: string };
          expect(ts === 'center' ? 'JumpCenter' : 'JumpStart').toBe(bend.$);
        }
      }
    }
    for (const panelHidden of [false, true]) {
      for (const userInteracted of [false, true]) {
        expect(adjustmentJumpFollowsResize(panelHidden, userInteracted)).toBe(
          Boolean(proj.adjustment_jump_follows_resize!(panelHidden, userInteracted)),
        );
      }
    }

    // Pending to-user message expansion cross-checks.
    const seqMsgs = [{ seq: 1 }, { seq: 2 }, { seq: 3 }, { seq: 4 }];
    for (const userExpanded of [false, true]) {
      for (const hasTarget of [false, true]) {
        for (const beyond of [false, true]) {
          const targetSeq = !hasTarget ? undefined : beyond ? 4 : 2;
          expect(pendingMessagesExpanded(seqMsgs, targetSeq, userExpanded, 3)).toBe(
            Boolean(proj.pending_messages_expanded!(userExpanded, hasTarget, beyond)),
          );
        }
      }
    }

    // Attention item routing cross-checks (`to-user` & `ledger-review` -> project pending highlight).
    const attnKinds = [
      { ts: 'to-user' as const, bend: { $: 'AttnToUser' } },
      { ts: 'ledger-review' as const, bend: { $: 'AttnLedgerReview' } },
      { ts: 'adjustments' as const, bend: { $: 'AttnAdjustments' } },
      { ts: 'brief' as const, bend: { $: 'AttnBrief' } },
      { ts: 'answer' as const, bend: { $: 'AttnOther' } },
    ];
    const classifyHref = (href: string): string => {
      if (href === '#/task/g1/pending/7') return 'TargetPendingWithSeq';
      if (href === '#/task/g1/pending/ledger/pl_7') return 'TargetPendingWithLedger';
      if (href === '#/task/g1/pending') return 'TargetPending';
      if (href === '#/task/g1/adjustments') return 'TargetAdjustments';
      if (href === '#/c/c1/brief') return 'TargetBrief';
      if (href === '#/c/c1') return 'TargetChat';
      if (href === '#/task/g1') return 'TargetProject';
      return 'TargetLeadSettings';
    };
    for (const k of attnKinds) {
      for (const hasGroup of [false, true]) {
        for (const hasConv of [false, true]) {
          for (const hasItemId of [false, true]) {
            const href = attentionHref({
              kind: k.ts,
              ref: {
                ...(hasGroup ? { groupId: 'g1' } : {}),
                ...(hasConv ? { conversationId: 'c1' } : {}),
                ...(hasItemId && k.ts === 'to-user' ? { taskSeq: 7 } : {}),
                ...(hasItemId && k.ts === 'ledger-review' ? { ledgerEntryId: 'pl_7' } : {}),
              },
            });
            const bend = proj.attention_target!(k.bend, hasGroup, hasConv, hasItemId) as { $: string };
            expect(classifyHref(href)).toBe(bend.$);
          }
        }
      }
    }

    // Chat top-right menu deletion & confirmation cross-checks across all conversation kinds.
    const chatKinds = ['ChatNormal', 'ChatProject', 'ChatDiscovery', 'ChatAutomation', 'ChatMeeting'];
    for (const kind of chatKinds) {
      for (const hasConversation of [false, true]) {
        for (const hasHandler of [false, true]) {
          for (const deleting of [false, true]) {
            const ts = canDeleteFromChatMenu({ hasConversation, hasHandler, deleting });
            const bend = Boolean(feat.chat_menu_can_delete!({ $: kind }, hasConversation, hasHandler, deleting));
            expect(ts).toBe(bend);
          }
        }
      }
    }
    for (const hasBranches of [false, true]) {
      const ts = chatDeleteConfirmKind(hasBranches ? 2 : 0);
      const bend = feat.chat_delete_confirm_kind!(hasBranches) as { $: string };
      expect(ts === 'branched' ? 'ConfirmBranched' : 'ConfirmPlain').toBe(bend.$);
    }

    // Default inbox category tab & notification footer visibility cross-checks (all 16 states including read-only history).
    for (const hasNotif of [false, true]) {
      for (const hasAttn of [false, true]) {
        for (const hasSugg of [false, true]) {
          for (const hasReadNotif of [false, true]) {
            const ts = defaultInboxTab({
              notifications: hasNotif ? 2 : 0,
              attention: hasAttn ? 5 : 0,
              suggestions: hasSugg ? 1 : 0,
              readNotifications: hasReadNotif ? 3 : 0,
            });
            const bend = feat.default_inbox_tab!(hasNotif, hasAttn, hasSugg, hasReadNotif) as { $: string };
            expect(ts === 'notifications' ? 'TabNotifications' : ts === 'attention' ? 'TabAttention' : 'TabSuggestions').toBe(bend.$);
          }
        }
      }
    }
    const inboxTabs: { ts: 'attention' | 'notifications' | 'suggestions'; bend: { $: string } }[] = [
      { ts: 'attention', bend: { $: 'TabAttention' } },
      { ts: 'notifications', bend: { $: 'TabNotifications' } },
      { ts: 'suggestions', bend: { $: 'TabSuggestions' } },
    ];
    for (const tab of inboxTabs) {
      expect(inboxShowsNotificationActions(tab.ts)).toBe(Boolean(feat.inbox_shows_notification_actions!(tab.bend)));
    }

    // Inbox bell tone, badge visibility, mobile menu dot tone, and lazy suggestion-read gating cross-checks.
    const bellToneTag = {
      none: 'BellNone',
      attention: 'BellAttention',
      unread: 'BellUnread',
      suggestions: 'BellSuggestions',
      idle: 'BellIdle',
    } as const;
    for (const hasAttn of [false, true]) {
      for (const hasUnread of [false, true]) {
        for (const hasUnseen of [false, true]) {
          for (const hasAnySugg of [false, true]) {
            if (hasUnseen && !hasAnySugg) continue;
            const counts = inboxCounts({
              unread: hasUnread ? 2 : 0,
              ...(hasAttn ? { attentionCount: 4 } : {}),
              ...(hasAnySugg ? { suggestionsCount: 5 } : {}),
              ...(hasUnseen ? { suggestions: { unread: 1, newest: 's1', topic: 't' } } : {}),
            });
            expect(counts.total).toBe(counts.attention + counts.notifications + counts.suggestions);
            const tsTone = inboxBellTone(counts);
            const bendTone = feat.inbox_bell_tone!(hasAttn, hasUnread, hasUnseen, hasAnySugg) as { $: string };
            expect(bellToneTag[tsTone]).toBe(bendTone.$);
            const tsBadgeVisible = badgeText(counts.total).length > 0;
            expect(tsBadgeVisible).toBe(Boolean(feat.inbox_bell_shows_badge!(hasAttn, hasUnread, hasAnySugg)));
          }
        }
      }
    }

    const dotToneTag = {
      none: 'DotNone',
      warn: 'DotWarn',
      unread: 'DotUnread',
      info: 'DotInfo',
    } as const;
    for (const hasDeciding of [false, true]) {
      for (const hasAttn of [false, true]) {
        for (const hasUnread of [false, true]) {
          for (const hasUnseen of [false, true]) {
            const tsDot = mobileMenuDotTone(hasDeciding ? 1 : 0, {
              attention: hasAttn ? 3 : 0,
              notifications: hasUnread ? 2 : 0,
              unseenSuggestions: hasUnseen ? 1 : 0,
            });
            const bendDot = feat.mobile_menu_dot_tone!(hasDeciding, hasAttn, hasUnread, hasUnseen) as { $: string };
            expect(dotToneTag[tsDot]).toBe(bendDot.$);
          }
        }
      }
    }

    for (const tabReady of [false, true]) {
      for (const tab of inboxTabs) {
        for (const hasUnseen of [false, true]) {
          expect(shouldMarkSuggestionsRead(tabReady, tab.ts, hasUnseen ? 2 : 0)).toBe(
            Boolean(feat.inbox_marks_suggestions_read!(tabReady, tab.bend, hasUnseen)),
          );
        }
      }
    }

    // Project-page Ask-the-Lead discovery, auto-open, contextual diagnosis & cross-reload unread cross-checks.
    const termKinds: { ts: 'none' | 'done' | 'error' | 'aborted'; bend: { $: string } }[] = [
      { ts: 'none', bend: { $: 'PAskTermNone' } },
      { ts: 'done', bend: { $: 'PAskTermDone' } },
      { ts: 'error', bend: { $: 'PAskTermError' } },
      { ts: 'aborted', bend: { $: 'PAskTermAborted' } },
    ];
    const btnTag: Record<string, string> = {
      idle: 'PAskBtnIdle',
      streaming: 'PAskBtnStreaming',
      'unread-done': 'PAskBtnUnreadDone',
      'unread-error': 'PAskBtnUnreadError',
    };
    for (const hasStreaming of [false, true]) {
      for (const term of termKinds) {
        for (const unread of [false, true]) {
          for (const viewing of [false, true]) {
            const ts = projectAskButtonStatus(hasStreaming, term.ts, unread, viewing);
            const bend = proj.project_ask_button_status!(hasStreaming, term.bend, unread, viewing) as { $: string };
            expect(btnTag[ts]).toBe(bend.$);
          }
        }
      }
    }

    const openTag: Record<string, string> = {
      streaming: 'PAskOpenStreaming',
      latest: 'PAskOpenLatest',
      new: 'PAskOpenNew',
    };
    for (const hasStreaming of [false, true]) {
      for (const hasHistory of [false, true]) {
        const ts = projectAskHeaderOpenTarget(hasStreaming, hasHistory);
        const bend = proj.project_ask_header_open_target!(hasStreaming, hasHistory) as { $: string };
        expect(openTag[ts]).toBe(bend.$);
      }
    }

    const phases: {
      ts: 'clarifying' | 'planning' | 'plan-review' | 'no-tasks' | 'active';
      bend: { $: string };
    }[] = [
      { ts: 'clarifying', bend: { $: 'PAskPhaseClarifying' } },
      { ts: 'planning', bend: { $: 'PAskPhasePlanning' } },
      { ts: 'plan-review', bend: { $: 'PAskPhasePlanReview' } },
      { ts: 'no-tasks', bend: { $: 'PAskPhaseEmpty' } },
      { ts: 'active', bend: { $: 'PAskPhaseActive' } },
    ];
    const scenTag: Record<string, string> = {
      clarifying: 'PAskScenClarifying',
      planning: 'PAskScenPlanning',
      trouble: 'PAskScenTrouble',
      complete: 'PAskScenComplete',
      active: 'PAskScenActive',
    };
    for (const phase of phases) {
      for (const hasTrouble of [false, true]) {
        expect(projectAskShowsDiagnose(phase.ts, hasTrouble)).toBe(Boolean(proj.project_ask_shows_diagnose!(phase.bend, hasTrouble)));
        for (const isComplete of [false, true]) {
          const ts = projectAskScenario(phase.ts, hasTrouble, isComplete);
          const bend = proj.project_ask_scenario!(phase.bend, hasTrouble, isComplete) as { $: string };
          expect(scenTag[ts]).toBe(bend.$);
        }
      }
    }

    const entryKinds: {
      ts: 'header' | 'quick-bar' | 'starter-chip' | 'diagnose' | 'prioritize' | 'composer-ask';
      bend: { $: string };
    }[] = [
      { ts: 'header', bend: { $: 'PAskEntryHeader' } },
      { ts: 'quick-bar', bend: { $: 'PAskEntryQuickBar' } },
      { ts: 'starter-chip', bend: { $: 'PAskEntryStarterChip' } },
      { ts: 'diagnose', bend: { $: 'PAskEntryDiagnose' } },
      { ts: 'prioritize', bend: { $: 'PAskEntryPrioritize' } },
      { ts: 'composer-ask', bend: { $: 'PAskEntryComposerAsk' } },
    ];
    for (const entry of entryKinds) {
      expect(projectAskEntryWakesTask(entry.ts)).toBe(Boolean(proj.project_ask_entry_wakes_task!(entry.bend)));
      expect(projectAskEntryWakesTask(entry.ts)).toBe(false);
    }

    for (const hasTerm of [false, true]) {
      for (const afterSeen of [false, true]) {
        for (const viewing of [false, true]) {
          expect(projectAskIsUnread(hasTerm, afterSeen, viewing)).toBe(Boolean(proj.project_ask_is_unread!(hasTerm, afterSeen, viewing)));
        }
      }
    }
    for (const next of [0, 1, 2, 5]) {
      for (const prev of [0, 1, 2, 5]) {
        expect(projectAskSeenAdvances(next, prev)).toBe(Boolean(proj.project_ask_seen_advances!(next, prev)));
      }
    }
    for (const exists of [false, true]) {
      for (const sameProject of [false, true]) {
        expect(projectAskDeleteAllowed(exists, sameProject)).toBe(Boolean(proj.project_ask_delete_allowed!(exists, sameProject)));
      }
    }
  });

  it('cross-checks preview_verify access/proxy gates and previewForwardDecision against bend/security.bend', async () => {
    const sec = await load('security');
    const tiers: [GatewayTier, { $: string }][] = [
      ['read', { $: 'TierRead' }],
      ['act', { $: 'TierAct' }],
      ['send', { $: 'TierSend' }],
    ];
    const modes: [AppPreviewRequest['mode'], { $: string }][] = [
      ['static', { $: 'PVModeStatic' }],
      ['build', { $: 'PVModeBuild' }],
      ['server', { $: 'PVModeServer' }],
      ['container', { $: 'PVModeContainer' }],
    ];
    const perms: [Permission, { $: string }][] = [
      ['read-only', { $: 'PVPermReadOnly' }],
      ['edit', { $: 'PVPermEdit' }],
      ['full', { $: 'PVPermFull' }],
    ];
    for (const sameConv of [false, true]) {
      for (const [tier, bendTier] of tiers) {
        for (const [mode, bendMode] of modes) {
          for (const [perm, bendPerm] of perms) {
            for (const existing of [false, true]) {
              for (const unattended of [false, true]) {
                const expected = Boolean(sec.preview_verify_allowed!(sameConv, bendTier, bendMode, bendPerm, existing, unattended));
                const actual = previewVerifyAllowed(sameConv ? 'conv-a' : 'conv-b', 'conv-a', tier, mode, perm, existing, unattended);
                expect(actual, JSON.stringify({ sameConv, tier, mode, perm, existing, unattended })).toBe(expected);
              }
            }
          }
        }
      }
    }
    expect(previewVerifyAllowed(undefined, 'conv-a', 'read', 'static', 'full', false, false)).toBe(false);

    for (const hostMatches of [false, true]) {
      for (const portMatches of [false, true]) {
        for (const secure of [false, true]) {
          const expected = Boolean(sec.preview_verify_proxy_allowed!(hostMatches, portMatches, secure));
          const actual = previewVerifyProxyAllowed(
            hostMatches ? 'p-abc.localhost' : 'evil.example',
            portMatches ? 41234 : 8787,
            'p-abc.localhost',
            41234,
            secure,
          );
          expect(actual, JSON.stringify({ hostMatches, portMatches, secure })).toBe(expected);
        }
      }
    }

    const decisionTag = { run: 'ForwardRun', queue: 'ForwardQueue', reject: 'ForwardReject' } as const;
    for (const [active, queued, underActive, underQueue] of [
      [0, 0, true, true],
      [7, 0, true, true],
      [7, 56, true, false],
      [8, 0, false, true],
      [8, 55, false, true],
      [8, 56, false, false],
    ] as const) {
      const actual = previewForwardDecision(active, queued);
      const bend = sec.preview_forward_decision!(underActive, underQueue) as { $: string };
      expect(decisionTag[actual]).toBe(bend.$);
    }

    // Cross-check preview_secret_file_allowed against isPreviewSecretName().
    const secretCases = [
      ['app.ts', true, false, false, { $: 'TokenExtFrontendCode' }, true, false],
      ['tokens.css', true, true, false, { $: 'TokenExtStyle' }, true, false],
      ['authtoken.css', true, true, false, { $: 'TokenExtStyle' }, false, false],
      ['tokens.ts', true, true, false, { $: 'TokenExtFrontendCode' }, true, false],
      ['inlineTokens.ts', true, true, false, { $: 'TokenExtFrontendCode' }, true, false],
      ['tokenizer.ts', true, true, false, { $: 'TokenExtFrontendCode' }, true, false],
      ['token.ts', true, true, false, { $: 'TokenExtFrontendCode' }, false, false],
      ['authtoken.ts', true, true, false, { $: 'TokenExtFrontendCode' }, false, false],
      ['privateToken.ts', true, true, false, { $: 'TokenExtFrontendCode' }, false, true],
      ['authTokens.ts', true, true, false, { $: 'TokenExtFrontendCode' }, true, true],
      ['tokens.py', true, true, false, { $: 'TokenExtOther' }, true, false],
      ['token.json', true, true, false, { $: 'TokenExtOther' }, false, false],
      ['api-token.txt', true, true, false, { $: 'TokenExtOther' }, false, true],
      ['secretTokens.ts', true, true, true, { $: 'TokenExtFrontendCode' }, true, false],
      ['.env', true, true, true, { $: 'TokenExtOther' }, false, false],
      ['tokens', false, true, false, { $: 'TokenExtOther' }, true, false],
    ] as const;
    for (const [name, isFile, looksSec, strictSec, extKind, safeWords, authQual] of secretCases) {
      const allowedActual = !isPreviewSecretName(name, isFile);
      const allowedBend = Boolean(sec.preview_secret_file_allowed!(looksSec, isFile, strictSec, extKind, safeWords, authQual));
      expect(allowedActual, name).toBe(allowedBend);
    }

    // Cross-check preview_excludes_dist_dir against isExcludedNpmBuildDir().
    const modeTag = {
      static: { $: 'PVModeStatic' },
      build: { $: 'PVModeBuild' },
      server: { $: 'PVModeServer' },
      container: { $: 'PVModeContainer' },
    } as const;
    for (const mode of ['static', 'build', 'server', 'container'] as const) {
      for (const dirName of ['dist', 'src'] as const) {
        for (const isTarget of [false, true]) {
          for (const hasBuild of [false, true]) {
            const actual = isExcludedNpmBuildDir(mode, dirName, isTarget, hasBuild);
            const expected = Boolean(sec.preview_excludes_dist_dir!(modeTag[mode], dirName === 'dist', isTarget, hasBuild));
            expect(actual, `${mode}:${dirName}:${isTarget}:${hasBuild}`).toBe(expected);
          }
        }
      }
    }

    // Cross-check preview_server_runs_build against serverNeedsBuild() + mode logic.
    for (const mode of ['static', 'build', 'server', 'container'] as const) {
      for (const hasBuild of [false, true]) {
        const project = hasBuild ? { scripts: { build: 'vite build', start: 'vite preview' } } : { scripts: { start: 'node server.js' } };
        const actual = mode === 'build' || (mode === 'server' && serverNeedsBuild(project));
        const expected = Boolean(sec.preview_server_runs_build!(modeTag[mode], hasBuild));
        expect(actual, `${mode}:${hasBuild}`).toBe(expected);
      }
    }

    // Cross-check preview_error_page_needed against shouldRenderPreviewErrorPage().
    for (const isError of [false, true]) {
      for (const isDocNav of [false, true]) {
        for (const isHtml of [false, true]) {
          for (const hasVisible of [false, true]) {
            const actual = shouldRenderPreviewErrorPage(
              isError ? 404 : 200,
              isDocNav,
              isHtml ? 'text/html; charset=utf-8' : 'text/plain',
              hasVisible ? '<p>Not Found</p>' : '',
            );
            const expected = Boolean(sec.preview_error_page_needed!(isError, isDocNav, isHtml, hasVisible));
            expect(actual, JSON.stringify({ isError, isDocNav, isHtml, hasVisible })).toBe(expected);
          }
        }
      }
    }
  });

  it('cross-checks project adjustment timeout, request availability, manual request persistence, and failed-request restoration against Bend models (driving real AdjustmentReviews)', async () => {
    const proj = await load('projects');

    // 1. adjustmentReviewTimeoutMs vs Bend adjustment_review_timeout across every input class.
    const timeoutCases: { input: number | undefined; bend: { $: string }; expected: number }[] = [
      { input: undefined, bend: { $: 'AdjTimeoutMissing' }, expected: DEFAULT_ADJUSTMENT_TIMEOUT_MS },
      { input: 0, bend: { $: 'AdjTimeoutNonPositive' }, expected: DEFAULT_ADJUSTMENT_TIMEOUT_MS },
      { input: -60_000, bend: { $: 'AdjTimeoutNonPositive' }, expected: DEFAULT_ADJUSTMENT_TIMEOUT_MS },
      { input: Number.NaN, bend: { $: 'AdjTimeoutNonPositive' }, expected: DEFAULT_ADJUSTMENT_TIMEOUT_MS },
      { input: Number.POSITIVE_INFINITY, bend: { $: 'AdjTimeoutNonPositive' }, expected: DEFAULT_ADJUSTMENT_TIMEOUT_MS },
      { input: Number.NEGATIVE_INFINITY, bend: { $: 'AdjTimeoutNonPositive' }, expected: DEFAULT_ADJUSTMENT_TIMEOUT_MS },
      { input: 0.4, bend: { $: 'AdjTimeoutWithinLimit' }, expected: 1 },
      { input: 60_000, bend: { $: 'AdjTimeoutWithinLimit' }, expected: 60_000 },
      { input: 15 * 60_000, bend: { $: 'AdjTimeoutWithinLimit' }, expected: 15 * 60_000 },
      { input: MAX_ADJUSTMENT_TIMEOUT_MS, bend: { $: 'AdjTimeoutWithinLimit' }, expected: MAX_ADJUSTMENT_TIMEOUT_MS },
      { input: MAX_ADJUSTMENT_TIMEOUT_MS + 1, bend: { $: 'AdjTimeoutOverLimit' }, expected: MAX_ADJUSTMENT_TIMEOUT_MS },
      { input: 10_000_000_000, bend: { $: 'AdjTimeoutOverLimit' }, expected: MAX_ADJUSTMENT_TIMEOUT_MS },
    ];
    for (const c of timeoutCases) {
      const actual = adjustmentReviewTimeoutMs(c.input);
      expect(actual).toBe(c.expected);
      const outcome = proj.adjustment_review_timeout!(c.bend) as { $: string };
      const actualClass =
        c.input === undefined || !Number.isFinite(c.input) || c.input <= 0
          ? actual === DEFAULT_ADJUSTMENT_TIMEOUT_MS
            ? 'AdjTimeoutUseDefault'
            : 'Mismatch'
          : c.input > MAX_ADJUSTMENT_TIMEOUT_MS
            ? actual === MAX_ADJUSTMENT_TIMEOUT_MS
              ? 'AdjTimeoutClampMax'
              : 'Mismatch'
            : actual === Math.max(1, Math.floor(c.input))
              ? 'AdjTimeoutUseConfigured'
              : 'Mismatch';
      expect(actualClass).toBe(outcome.$);
    }

    // 2. adjustmentCanRequest vs Bend adjustment_can_request across all 5 × 2 × 2 = 20 states.
    const states: {
      tag: 'AdjNone' | 'AdjPlanning' | 'AdjProposed' | 'AdjApplying' | 'AdjFailed';
      state?: 'planning' | 'proposed' | 'applying' | 'failed';
    }[] = [
      { tag: 'AdjNone', state: undefined },
      { tag: 'AdjPlanning', state: 'planning' },
      { tag: 'AdjProposed', state: 'proposed' },
      { tag: 'AdjApplying', state: 'applying' },
      { tag: 'AdjFailed', state: 'failed' },
    ];
    for (const s of states) {
      for (const hasLaunch of [false, true]) {
        for (const clarify of [false, true]) {
          const plan = s.state
            ? { state: s.state, ...(hasLaunch ? { retryIds: ['i1'] } : {}) }
            : hasLaunch
              ? { state: 'proposed' as const, retryIds: ['i1'] }
              : undefined;
          const expected = Boolean(proj.adjustment_can_request!({ $: s.tag }, hasLaunch, clarify));
          if (s.state !== undefined || !hasLaunch) {
            expect(adjustmentCanRequest(plan, clarify)).toBe(expected);
          }
        }
      }
    }

    // 2a. persistedAdjustmentRequest vs Bend adjustment_persists_request (2 × 2 = 4 states).
    for (const automatic of [false, true]) {
      for (const hasRequest of [false, true]) {
        const saved = persistedAdjustmentRequest(automatic, hasRequest ? '遊戲也要能用手機玩' : '   ');
        expect(Boolean(saved)).toBe(Boolean(proj.adjustment_persists_request!(automatic, hasRequest)));
      }
    }

    // 2b. Drive real AdjustmentReviews on SQLite store to cross-check request acceptance/rejection
    //     across ALL 5 AdjustmentState constructors (including AdjPlanning and AdjApplying with/without launch,
    //     clarificationPending, and reserved launch) and manual vs automatic request persistence.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const group = 'bend-adj-req';
      store.createGroup({ id: group, name: 'Game' });
      store.setTaskGroup(group, true, 'Build web game', 1);
      const task: Conversation = {
        id: 'bend-adj-task',
        title: 'Core gameplay',
        createdAt: 1,
        updatedAt: 1,
        agents: [],
        settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
        messages: [],
        agentState: {},
        worktrees: {},
      };
      store.create(task);
      store.moveToGroup(task.id, group);

      let clarifyPending = false;
      const fakeDrafts = {
        adjustments: (_board: unknown, _req: string, signal: AbortSignal) =>
          new Promise<never[]>((resolve, reject) => {
            if (signal.aborted) return reject(new Error('aborted'));
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            queueMicrotask(() => {
              if (!signal.aborted) resolve([]);
            });
          }),
      };
      const reviews = new AdjustmentReviews(store, fakeDrafts as never, {
        unavailable: () => undefined,
        clarificationPending: () => clarifyPending,
        create: () => [],
        open: async () => undefined,
        timeoutMs: () => 10 * 60_000,
      });

      const serverCases = [
        { tag: 'AdjNone' as const, plan: null, version: null, hasLaunch: false },
        {
          tag: 'AdjPlanning' as const,
          plan: { version: 'vpl', state: 'planning' as const, at: 1 },
          version: 'vpl',
          hasLaunch: false,
        },
        {
          tag: 'AdjPlanning' as const,
          plan: { version: 'vpl-l', state: 'planning' as const, at: 1, launch: { selected: ['x'], ids: ['c1'] } },
          version: 'vpl-l',
          hasLaunch: true,
        },
        {
          tag: 'AdjFailed' as const,
          plan: { version: 'vf', state: 'failed' as const, at: 1, error: 'timeout' },
          version: 'vf',
          hasLaunch: false,
        },
        {
          tag: 'AdjFailed' as const,
          plan: { version: 'vf-l', state: 'failed' as const, at: 1, error: 'timeout', launch: { selected: ['x'], ids: ['c1'] } },
          version: 'vf-l',
          hasLaunch: true,
        },
        {
          tag: 'AdjProposed' as const,
          plan: { version: 'vp', state: 'proposed' as const, at: 1, items: [] },
          version: 'vp',
          hasLaunch: false,
        },
        {
          tag: 'AdjProposed' as const,
          plan: { version: 'vr', state: 'proposed' as const, at: 1, items: [], launch: { selected: ['x'], ids: ['c1'] } },
          version: 'vr',
          hasLaunch: true,
        },
        {
          tag: 'AdjApplying' as const,
          plan: { version: 'va-nol', state: 'applying' as const, at: 1, items: [] },
          version: 'va-nol',
          hasLaunch: false,
        },
        {
          tag: 'AdjApplying' as const,
          plan: { version: 'va', state: 'applying' as const, at: 1, items: [], launch: { selected: ['x'], ids: ['c1'] } },
          version: 'va',
          hasLaunch: true,
        },
      ];
      for (const clarify of [false, true]) {
        clarifyPending = clarify;
        for (const sc of serverCases) {
          store.setAdjustments(group, sc.plan);
          let accepted = true;
          try {
            reviews.request(group, '遊戲也要能用手機玩', sc.version);
          } catch {
            accepted = false;
          }
          const bendAllowed = Boolean(proj.adjustment_can_request!({ $: sc.tag }, sc.hasLaunch, clarify));
          expect(accepted).toBe(bendAllowed);
          if (accepted) {
            expect(store.storedAdjustments(group)?.request).toBe('遊戲也要能用手機玩');
            reviews.cancel(group);
            await reviews.settled();
          }
        }
      }

      // Automatic goal-change review never persists its internal prompt onto `plan.request`.
      clarifyPending = false;
      store.setAdjustments(group, null);
      store.setTaskGoal(group, 'Build web & mobile game');
      reviews.changedGoal(group);
      expect(store.storedAdjustments(group)?.request).toBeUndefined();
      reviews.cancel(group);
      await reviews.settled();
    } finally {
      db.close();
    }

    // 3. adjustmentRestoredRequest vs Bend adjustment_restores_request across all 5 × 2 × 2 = 20 states.
    for (const s of states) {
      for (const hasSaved of [false, true]) {
        for (const inputHasText of [false, true]) {
          const plan = s.state ? { state: s.state, ...(hasSaved ? { request: '遊戲也要能用手機玩' } : {}) } : undefined;
          const restored = adjustmentRestoredRequest(inputHasText ? 'Typed locally' : '', plan);
          expect(Boolean(restored)).toBe(Boolean(proj.adjustment_restores_request!({ $: s.tag }, hasSaved, inputHasText)));
        }
      }
    }
  });

  it('cross-checks Bend WSL2 Docker setup gate, Cua container engine probe, and UI state against real TS code', async () => {
    const wsl = await load('wsl_setup');
    const bools = [false, true];
    const phases = [
      { ts: 'idle' as const, bend: { $: 'DockerPhaseIdle' } },
      { ts: 'installing' as const, bend: { $: 'DockerPhaseInstalling' } },
      { ts: 'restarting' as const, bend: { $: 'DockerPhaseRestarting' } },
      { ts: 'failed' as const, bend: { $: 'DockerPhaseFailed' } },
    ];
    const outcomeTag = (o: ReturnType<DesktopWsl['setupDocker']>) =>
      ({
        started: 'DockerSetupStarted',
        unavailable: 'DockerSetupUnavailable',
        'not-wsl': 'DockerSetupNotWsl',
        busy: 'DockerSetupBusy',
      })[o];

    // 1. DesktopWsl.setupDocker() vs Bend wsl_docker_setup_gate across all 2 × 2 × 4 = 16 states.
    for (const hasParent of bools) {
      for (const isWslRuntime of bools) {
        for (const phase of phases) {
          let listener: ((s: import('../src/shared/types').DesktopWslStatus) => void) | undefined;
          const sent: unknown[] = [];
          const dw = hasParent
            ? new DesktopWsl({
                send: (m) => sent.push(m),
                onWsl: (fn) => {
                  listener = fn;
                },
              })
            : new DesktopWsl();
          listener?.({
            runtime: isWslRuntime ? 'wsl' : 'native',
            phase: 'idle',
            hasNativeData: false,
            hasWslData: true,
            nativeWorktrees: 0,
            ...(phase.ts !== 'idle' ? { dockerPhase: phase.ts } : {}),
          });
          const tsOutcome = dw.setupDocker();
          const bendOutcome = wsl.wsl_docker_setup_gate!(hasParent, isWslRuntime, phase.bend) as { $: string };
          expect(outcomeTag(tsOutcome)).toBe(bendOutcome.$);
          expect(sent).toEqual(tsOutcome === 'started' ? [{ type: 'wsl-docker-setup', serverInDockerGroup: false }] : []);
        }
      }
    }

    // 1b. wslDockerNeedsRestart() vs Bend wsl_docker_needs_restart across all 2 × 2 = 4 states.
    for (const groupChanged of bools) {
      for (const serverInDockerGroup of bools) {
        expect(wslDockerNeedsRestart({ groupChanged, serverInDockerGroup })).toBe(
          Boolean(wsl.wsl_docker_needs_restart!(groupChanged, serverInDockerGroup)),
        );
      }
    }

    // 2. probeComputerEngine() vs Bend cua_engine_probe_state across all 2 × 2 × 4 × 2 = 32 states.
    const dockerProbes = [
      { view: { state: 'ready' as const }, bend: { $: 'DockerProbeReady' } },
      { view: { state: 'missing' as const }, bend: { $: 'DockerProbeMissing' } },
      { view: { state: 'unavailable' as const, help: 'linux-access' as const }, bend: { $: 'DockerProbePermission' } },
      { view: { state: 'unavailable' as const }, bend: { $: 'DockerProbeStopped' } },
    ];
    const engineStateTag = (s: import('../src/shared/types').ComputerEngineView['state'] | undefined) =>
      s === undefined
        ? 'EngineNone'
        : {
            ready: 'EngineReady',
            missing: 'EngineMissing',
            permission: 'EnginePermission',
            stopped: 'EngineStopped',
          }[s];

    for (const isBuiltin of bools) {
      for (const podmanReady of bools) {
        for (const dp of dockerProbes) {
          for (const directSockReady of bools) {
            const probed = await probeComputerEngine({
              platform: isBuiltin ? 'darwin' : 'linux',
              wsl: !isBuiltin,
              env: podmanReady ? { XDG_RUNTIME_DIR: '/run/user/1000' } : {},
              dockerView: async () => dp.view,
              socketAccessible: (p) =>
                (podmanReady && p === '/run/user/1000/podman/podman.sock') || (directSockReady && p === '/var/run/docker.sock'),
            });
            const bendState = wsl.cua_engine_probe_state!(isBuiltin, podmanReady, dp.bend, directSockReady) as { $: string };
            expect(engineStateTag(probed?.state)).toBe(bendState.$);
          }
        }
      }
    }

    // 3. computerEngineState() vs Bend cua_engine_ui_state across all 5 × 4 × 2 = 40 states.
    const engineStates = [
      { ts: undefined, bend: { $: 'EngineNone' } },
      { ts: 'ready' as const, bend: { $: 'EngineReady' } },
      { ts: 'missing' as const, bend: { $: 'EngineMissing' } },
      { ts: 'permission' as const, bend: { $: 'EnginePermission' } },
      { ts: 'stopped' as const, bend: { $: 'EngineStopped' } },
    ];
    for (const st of engineStates) {
      for (const phase of phases) {
        for (const canInstallFlag of bools) {
          const view: import('../src/shared/types').ComputerSettingsView = {
            installs: '0.34.10',
            computers: [],
            ...(st.ts
              ? {
                  engine: {
                    state: st.ts,
                    environment: 'desktop-wsl',
                    distro: 'HarnessRelay',
                    ...(canInstallFlag ? { canInstall: true } : {}),
                    ...(phase.ts !== 'idle' ? { phase: phase.ts } : {}),
                  },
                }
              : {}),
          };
          const tsUi = computerEngineState(view);
          const bendUi = wsl.cua_engine_ui_state!(st.bend, phase.bend, canInstallFlag);
          expect(tsUi.showSetup).toBe(Boolean(wsl.cua_ui_show_setup!(bendUi)));
          expect(tsUi.settingUp).toBe(Boolean(wsl.cua_ui_setting_up!(bendUi)));
          expect(tsUi.canInstall).toBe(Boolean(wsl.cua_ui_can_install!(bendUi)));
        }
      }
    }
  });

  it('cross-checks Bend linux_browser_install_mode against real TS linuxBrowserInstallMode and browserInstallPlan across all 128 states', async () => {
    const inst = await load('install_lifecycle');
    const { linuxBrowserInstallMode } = await import('../src/shared/installLifecycle');
    const { browserInstallPlan } = await import('../src/server/browser/install');
    const modeToTag = {
      package: 'BrowserModePackage',
      portable: 'BrowserModePortable',
      manual_package: 'BrowserModeManualPackage',
      none: 'BrowserModeNone',
    } as const;
    const bools = [false, true];
    for (const hasPm of bools) {
      for (const hasAdmin of bools) {
        for (const isUbuntu of bools) {
          for (const hasSystemd of bools) {
            for (const hasBuild of bools) {
              for (const hasTools of bools) {
                for (const hasLibs of bools) {
                  const label = `pm=${hasPm} admin=${hasAdmin} ubuntu=${isUbuntu} systemd=${hasSystemd} build=${hasBuild} tools=${hasTools} libs=${hasLibs}`;
                  const tsMode = linuxBrowserInstallMode(hasPm, hasAdmin, isUbuntu, hasSystemd, hasBuild, hasTools, hasLibs);
                  const bendMode = inst.linux_browser_install_mode!(hasPm, hasAdmin, isUbuntu, hasSystemd, hasBuild, hasTools, hasLibs) as {
                    $: string;
                  };
                  expect(modeToTag[tsMode], label).toBe(bendMode.$);

                  let packageCalled = false;
                  const linux = {
                    packageManager: () => (hasPm ? ('apt' as const) : undefined),
                    adminWay: () => (hasAdmin ? ('pkexec' as const) : undefined),
                    install: async () => {
                      packageCalled = true;
                    },
                  };
                  const plan = browserInstallPlan(linux, {
                    platform: 'linux',
                    arch: hasBuild ? 'x64' : 'arm',
                    osRelease: () => (isUbuntu ? 'ID=ubuntu' : 'ID=debian'),
                    hasSystemd: () => hasSystemd,
                    hasChromiumLibs: () => hasLibs,
                    archiveTool: (n) => (hasTools ? `/usr/bin/${n}` : undefined),
                  });
                  if (bendMode.$ === 'BrowserModeNone') {
                    expect(plan, label).toEqual({});
                  } else if (bendMode.$ === 'BrowserModeManualPackage') {
                    expect(plan.install, label).toBeUndefined();
                    expect(plan.command, label).toBe(
                      isUbuntu ? 'sudo apt-get install -y chromium-browser' : 'sudo apt-get install -y chromium',
                    );
                  } else if (bendMode.$ === 'BrowserModePackage') {
                    expect(plan.install, label).toBeTypeOf('function');
                    expect(plan.command, label).toBeUndefined();
                    await plan.install!({} as never);
                    expect(packageCalled, label).toBe(true);
                  } else {
                    expect(plan.install, label).toBeTypeOf('function');
                    expect(plan.command, label).toBeUndefined();
                    expect(packageCalled, label).toBe(false);
                  }
                }
              }
            }
          }
        }
      }
    }
  });

  it('cross-checks Bend external_bots.bend across all request, tool, permission, admission, OAuth, webhook, and ownership states', async () => {
    const ext = await load('external_bots');
    const {
      EXTERNAL_BOT_APP_URIS,
      EXTERNAL_BOT_FORBIDDEN_TOOLS,
      EXTERNAL_BOT_READ_TOOLS,
      EXTERNAL_BOT_WRITE_TOOLS,
      clampExternalBotPermission,
      clampExternalBotProjectPermission,
      externalBotAppResourceAllowed,
      externalBotConvActionAllowed,
      externalBotNeedsUserEmitAllowed,
      externalBotOAuthExchangeAllowed,
      externalBotProjectActionAllowed,
      externalBotRequestAllowed,
      externalBotRouteGate,
      externalBotRunAdmission,
      externalBotRunEndWebhookAllowed,
      externalBotSendPermissionAllowed,
      externalBotToolAllowed,
      externalBotWebhookAllowed,
      sharedIngressRoute,
    } = await import('../src/shared/externalBots');

    const bools = [false, true];

    // 1. request_allowed (32 states)
    for (const enabled of bools) {
      for (const tokenValid of bools) {
        for (const tokenRevoked of bools) {
          for (const tokenExpired of bools) {
            for (const scopeOk of bools) {
              const ts = externalBotRequestAllowed({ enabled, tokenValid, tokenRevoked, tokenExpired, scopeOk });
              const bend = Boolean(ext.request_allowed!(enabled, tokenValid, tokenRevoked, tokenExpired, scopeOk));
              expect(ts).toBe(bend);
            }
          }
        }
      }
    }

    // 2. tool_allowed across read, write, and every forbidden tool
    const scopes = [
      { ts: 'read' as const, bend: { $: 'ScopeRead' } },
      { ts: 'write' as const, bend: { $: 'ScopeWrite' } },
    ];
    for (const sc of scopes) {
      for (const name of EXTERNAL_BOT_READ_TOOLS) {
        expect(externalBotToolAllowed(name, sc.ts)).toBe(Boolean(ext.tool_allowed!({ $: 'ToolRead' }, sc.bend)));
      }
      for (const name of EXTERNAL_BOT_WRITE_TOOLS) {
        expect(externalBotToolAllowed(name, sc.ts)).toBe(Boolean(ext.tool_allowed!({ $: 'ToolWrite' }, sc.bend)));
      }
      for (const name of [...EXTERNAL_BOT_FORBIDDEN_TOOLS, 'unknown_tool']) {
        expect(externalBotToolAllowed(name, sc.ts)).toBe(false);
        expect(Boolean(ext.tool_allowed!({ $: 'ToolForbidden' }, sc.bend))).toBe(false);
      }
    }

    // 3. clamp_permission (all 16 requested × cap pairs — never exceeds cap)
    const perms = [
      { ts: 'read-only' as const, bend: { $: 'PermReadOnly' } },
      { ts: 'edit' as const, bend: { $: 'PermEdit' } },
      { ts: 'auto' as const, bend: { $: 'PermAuto' } },
      { ts: 'full' as const, bend: { $: 'PermFullAccess' } },
    ];
    const caps = [
      { ts: 'read-only' as const, bend: { $: 'CapReadOnly' } },
      { ts: 'edit' as const, bend: { $: 'CapEdit' } },
      { ts: 'auto' as const, bend: { $: 'CapAuto' } },
      { ts: 'full' as const, bend: { $: 'CapFull' } },
    ];
    const permToTag = { 'read-only': 'PermReadOnly', edit: 'PermEdit', auto: 'PermAuto', full: 'PermFullAccess' } as const;
    for (const req of perms) {
      for (const cap of caps) {
        const ts = clampExternalBotPermission(req.ts, cap.ts);
        const bend = ext.clamp_permission!(req.bend, cap.bend) as { $: string };
        expect(permToTag[ts]).toBe(bend.$);
        if (cap.ts !== 'full') expect(Boolean(ext.perm_is_full_access!(bend))).toBe(false);
      }
    }

    // 4. run_admission (all 8 states)
    const admToTag = { admit: 'BotRunAdmit', queue: 'BotRunQueue', refused: 'BotRunRefused' } as const;
    for (const enabled of bools) {
      for (const botUnderLimit of bools) {
        for (const globalAdmit of bools) {
          const ts = externalBotRunAdmission({
            enabled,
            activeBotRuns: botUnderLimit ? 0 : 1,
            maxBotConcurrentRuns: 1,
            globalAdmit,
          });
          const bend = ext.run_admission!(enabled, botUnderLimit, globalAdmit) as { $: string };
          expect(admToTag[ts]).toBe(bend.$);
        }
      }
    }

    // 5. oauth_exchange_allowed (all 128 states)
    for (const enabled of bools) {
      for (const clientRegistered of bools) {
        for (const codeValid of bools) {
          for (const codeUsed of bools) {
            for (const codeExpired of bools) {
              for (const pkceOk of bools) {
                for (const redirectOk of bools) {
                  const ts = externalBotOAuthExchangeAllowed({
                    enabled,
                    clientRegistered,
                    codeValid,
                    codeUsed,
                    codeExpired,
                    pkceOk,
                    redirectOk,
                  });
                  const bend = Boolean(
                    ext.oauth_exchange_allowed!(enabled, clientRegistered, codeValid, codeUsed, codeExpired, pkceOk, redirectOk),
                  );
                  expect(ts).toBe(bend);
                }
              }
            }
          }
        }
      }
    }

    // 6. webhook_allowed (all 512 states)
    for (const enabled of bools) {
      for (const configured of bools) {
        for (const isHttps of bools) {
          for (const hostOk of bools) {
            for (const isPrivate of bools) {
              for (const hasCreds of bools) {
                for (const urgent of bools) {
                  for (const browserInFront of bools) {
                    for (const quietWhenBrowserActive of bools) {
                      const ts = externalBotWebhookAllowed({
                        enabled,
                        configured,
                        isHttps,
                        hostOk,
                        isPrivate,
                        hasCreds,
                        urgent,
                        browserInFront,
                        quietWhenBrowserActive,
                      });
                      const bend = Boolean(
                        ext.webhook_allowed!(
                          enabled,
                          configured,
                          isHttps,
                          hostOk,
                          isPrivate,
                          hasCreds,
                          urgent,
                          browserInFront,
                          quietWhenBrowserActive,
                        ),
                      );
                      expect(ts).toBe(bend);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    // 7. conv_action_allowed (all 12 states)
    const actions = [
      { ts: 'read' as const, bend: { $: 'BotActRead' } },
      { ts: 'write' as const, bend: { $: 'BotActWrite' } },
      { ts: 'stop' as const, bend: { $: 'BotActStop' } },
    ];
    for (const isBotOwned of bools) {
      for (const sameClient of bools) {
        for (const action of actions) {
          const source = isBotOwned ? { clientId: sameClient ? 'bot-a' : 'bot-b', name: 'Bot' } : undefined;
          const ts = externalBotConvActionAllowed(source, 'bot-a', action.ts);
          const bend = Boolean(ext.conv_action_allowed!(isBotOwned, sameClient, action.bend));
          expect(ts).toBe(bend);
        }
      }
    }

    // 8. send_permission_allowed (all 6 conv_perm × cap pairs)
    for (const perm of perms) {
      for (const cap of caps) {
        const ts = externalBotSendPermissionAllowed(perm.ts, cap.ts);
        const bend = Boolean(ext.send_permission_allowed!(perm.bend, cap.bend));
        expect(ts).toBe(bend);
      }
    }

    // 9. route_gate (all 4 enabled × hostAllowed pairs)
    const routeToTag = { allow: 'RouteAllow', not_found: 'RouteNotFound', forbidden_host: 'RouteForbiddenHost' } as const;
    for (const enabled of bools) {
      for (const hostOk of bools) {
        const ts = externalBotRouteGate(enabled, hostOk);
        const bend = ext.route_gate!(enabled, hostOk) as { $: string };
        expect(routeToTag[ts]).toBe(bend.$);
      }
    }

    // 10. project_action_allowed (all 64 states: isBotOwned × sameClient × scope × action)
    const projectActions = [
      { ts: 'read' as const, bend: { $: 'ProjActRead' } },
      { ts: 'add_task' as const, bend: { $: 'ProjActAddTask' } },
      { ts: 'add_card' as const, bend: { $: 'ProjActAddCard' } },
      { ts: 'ask_lead' as const, bend: { $: 'ProjActAskLead' } },
      { ts: 'plan_review' as const, bend: { $: 'ProjActPlanReview' } },
      { ts: 'post_message' as const, bend: { $: 'ProjActPostMessage' } },
      { ts: 'share_work' as const, bend: { $: 'ProjActShareWork' } },
      { ts: 'edit_goal' as const, bend: { $: 'ProjActEditGoal' } },
    ];
    for (const isBotOwned of bools) {
      for (const sameClient of bools) {
        for (const sc of scopes) {
          for (const action of projectActions) {
            const source = isBotOwned ? { clientId: sameClient ? 'bot-a' : 'bot-b', name: 'Bot' } : undefined;
            const ts = externalBotProjectActionAllowed(source, 'bot-a', sc.ts, action.ts);
            const bend = Boolean(ext.project_action_allowed!(isBotOwned, sameClient, sc.bend, action.bend));
            expect(ts).toBe(bend);
          }
        }
      }
    }

    // 11. clamp_project_permission (all 64 states: requested × cap × projectPerm)
    for (const req of perms) {
      for (const cap of caps) {
        for (const projPerm of perms) {
          const ts = clampExternalBotProjectPermission(req.ts, cap.ts, projPerm.ts);
          const bend = ext.clamp_project_permission!(req.bend, cap.bend, projPerm.bend) as { $: string };
          expect(permToTag[ts]).toBe(bend.$);
          if (cap.ts !== 'full' || projPerm.ts !== 'full') expect(ts).not.toBe('full');
        }
      }
    }

    // 12. mcp_app_resource_allowed (all 32 states: enabled × tokenValid × tokenRevoked × tokenExpired × knownUri)
    for (const enabled of bools) {
      for (const tokenValid of bools) {
        for (const tokenRevoked of bools) {
          for (const tokenExpired of bools) {
            for (const knownUri of bools) {
              const uri = knownUri ? EXTERNAL_BOT_APP_URIS.project : 'ui://harness-relay/evil.html';
              const ts = externalBotAppResourceAllowed({ enabled, tokenValid, tokenRevoked, tokenExpired, uri });
              const bend = Boolean(ext.mcp_app_resource_allowed!(enabled, tokenValid, tokenRevoked, tokenExpired, knownUri));
              expect(ts).toBe(bend);
            }
          }
        }
      }
    }

    // 13. needs_user_webhook_emit (2 states) & run_end_webhook_allowed (16 states)
    for (const alreadyNotified of bools) {
      expect(externalBotNeedsUserEmitAllowed(alreadyNotified)).toBe(Boolean(ext.needs_user_webhook_emit!(alreadyNotified)));
    }
    for (const hasContinuation of bools) {
      for (const aborted of bools) {
        for (const waitingApproval of bools) {
          for (const alreadyNotifiedInWait of bools) {
            const ts = externalBotRunEndWebhookAllowed({
              hasContinuation,
              aborted,
              waitingApproval,
              alreadyNotifiedInWait,
            });
            const bend = Boolean(ext.run_end_webhook_allowed!(hasContinuation, aborted, waitingApproval, alreadyNotifiedInWait));
            expect(ts).toBe(bend);
          }
        }
      }
    }

    // 14. shared_ingress_route (all 96 states: 4 path kinds × 3 methods × 2 extBotsEnabled × 2 channelReqOk × 2 bodyWithinLimit)
    const ingressPaths = [
      { path: '/api/channels/12345678-1234-1234-1234-1234567890ab/ingest', bend: { $: 'IngressChannelIngest' } },
      { path: '/.well-known/oauth-protected-resource', bend: { $: 'IngressExtBotGet' } },
      { path: '/mcp/external', bend: { $: 'IngressExtBotPost' } },
      { path: '/api/settings', bend: { $: 'IngressOther' } },
    ] as const;
    const ingressMethods = [
      { method: 'GET', bend: { $: 'IngressMethodGet' } },
      { method: 'POST', bend: { $: 'IngressMethodPost' } },
      { method: 'DELETE', bend: { $: 'IngressMethodOther' } },
    ] as const;
    const routeMap: Record<string, 'channel' | 'external_bot' | 'deny'> = {
      RouteChannel: 'channel',
      RouteExternalBot: 'external_bot',
      RouteDeny: 'deny',
    };
    for (const p of ingressPaths) {
      for (const m of ingressMethods) {
        for (const externalBotsEnabled of bools) {
          for (const channelRequestOk of bools) {
            for (const bodyWithinLimit of bools) {
              const ts = sharedIngressRoute({
                path: p.path,
                method: m.method,
                externalBotsEnabled,
                channelRequestOk,
                bodyWithinLimit,
              });
              const bendRaw = ext.shared_ingress_route!(p.bend, m.bend, externalBotsEnabled, channelRequestOk, bodyWithinLimit) as {
                $: string;
              };
              expect(ts).toBe(routeMap[bendRaw.$]);
            }
          }
        }
      }
    }
  });

  it('cross-checks Bend ui_layout against TS policy helpers and real CSS stylesheets', async () => {
    const ui = await load('ui_layout');

    const axisTag: Record<ScrollPaneAxis, string> = {
      'vertical-only': 'AxisVerticalOnly',
      horizontal: 'AxisHorizontal',
      both: 'AxisBoth',
    };
    const overflowTag: Record<OverflowXPolicy, string> = {
      hidden: 'OverflowXHidden',
      clip: 'OverflowXClip',
      auto: 'OverflowXAuto',
      visible: 'OverflowXVisible',
    };
    const labelTag: Record<ButtonLabelKind, string> = {
      dynamic: 'LabelDynamic',
      'fixed-short': 'LabelFixedShort',
    };
    const wrapTag: Record<WrapPolicy, string> = {
      normal: 'WrapNormal',
      nowrap: 'WrapNowrap',
    };
    const radiusTag: Record<RadiusPolicy, string> = {
      'rounded-box': 'RadiusRoundedBox',
      'pill-999': 'RadiusPill999',
    };
    const panelTag: Record<SidePanelKind, string> = {
      'project-ask': 'PanelProjectAsk',
      'lead-ask': 'PanelLeadAsk',
      'side-follow-up': 'PanelSideFollowUp',
    };
    const pointerTag: Record<PointerKind, string> = {
      fine: 'PointerFine',
      coarse: 'PointerCoarse',
    };
    const ctrlTag: Record<HeaderControlKind, string> = {
      close: 'CtrlClose',
      'new-question': 'CtrlNewQuestion',
      clear: 'CtrlClear',
      delete: 'CtrlDelete',
    };

    // 1. Exhaustive scroll-pane horizontal-overflow cross-check.
    const axes: ScrollPaneAxis[] = ['vertical-only', 'horizontal', 'both'];
    const overflows: OverflowXPolicy[] = ['hidden', 'clip', 'auto', 'visible'];
    for (const axis of axes) {
      const reqTs = requiredOverflowX(axis);
      const reqBend = ui.required_overflow_x!({ $: axisTag[axis] }) as { $: string };
      expect(overflowTag[reqTs], `requiredOverflowX(${axis})`).toBe(reqBend.$);
      for (const yAuto of [false, true]) {
        for (const x of overflows) {
          const effTs = effectiveOverflowX(yAuto, x);
          const effBend = ui.effective_overflow_x!(yAuto, { $: overflowTag[x] }) as { $: string };
          expect(overflowTag[effTs], `effectiveOverflowX(${yAuto}, ${x})`).toBe(effBend.$);

          const lockedTs = scrollPaneHorizontalLocked(axis, yAuto, x);
          const lockedBend = ui.scroll_pane_horizontal_locked!({ $: axisTag[axis] }, yAuto, { $: overflowTag[x] });
          expect(lockedTs, `scrollPaneHorizontalLocked(${axis}, ${yAuto}, ${x})`).toBe(lockedBend);
        }
      }
    }

    // 2. Exhaustive dynamic-label button wrapping & border-radius cross-check.
    const labels: ButtonLabelKind[] = ['dynamic', 'fixed-short'];
    const wraps: WrapPolicy[] = ['normal', 'nowrap'];
    const radii: RadiusPolicy[] = ['rounded-box', 'pill-999'];
    for (const kind of labels) {
      const polTs = buttonStylePolicy(kind);
      const polBend = ui.button_policy!({ $: labelTag[kind] }) as { wrap: { $: string }; radius: { $: string } };
      expect(wrapTag[polTs.wrap], `buttonStylePolicy(${kind}).wrap`).toBe(polBend.wrap.$);
      expect(radiusTag[polTs.radius], `buttonStylePolicy(${kind}).radius`).toBe(polBend.radius.$);
      for (const wrap of wraps) {
        for (const radius of radii) {
          const validTs = buttonWrapValid(kind, wrap, radius);
          const validBend = ui.button_wrap_valid!({ $: labelTag[kind] }, { $: wrapTag[wrap] }, { $: radiusTag[radius] });
          expect(validTs, `buttonWrapValid(${kind}, ${wrap}, ${radius})`).toBe(validBend);
        }
      }
    }

    // 3. Exhaustive unified side-panel header contract cross-check.
    const panels: SidePanelKind[] = ['project-ask', 'lead-ask', 'side-follow-up'];
    const pointers: PointerKind[] = ['fine', 'coarse'];
    const ctrls: HeaderControlKind[] = ['close', 'new-question', 'clear', 'delete'];
    for (const panel of panels) {
      for (const pointer of pointers) {
        for (const ctrl of ctrls) {
          const ts = sidePanelHeaderPolicy(panel, pointer, ctrl);
          const bendSpec = ui.side_panel_header_policy!({ $: panelTag[panel] }, { $: pointerTag[pointer] }, { $: ctrlTag[ctrl] });
          expect(ts.metaFullWidth, `${panel}/${pointer}/${ctrl} metaFullWidth`).toBe(ui.header_meta_full_width!(bendSpec));
          expect(ts.visualCompact28, `${panel}/${pointer}/${ctrl} visualCompact28`).toBe(ui.header_visual_compact!(bendSpec));
          expect(ts.touchReach44, `${panel}/${pointer}/${ctrl} touchReach44`).toBe(ui.header_touch_reach_44!(bendSpec));
          expect(ts.noAdjacentOverlap, `${panel}/${pointer}/${ctrl} noAdjacentOverlap`).toBe(ui.header_no_adjacent_overlap!(bendSpec));
        }
      }
    }

    // 4. Verify real production CSS stylesheets satisfy the Bend-proven invariants.
    const cssFiles = {
      styles: readFileSync(join(process.cwd(), 'src/web/styles.css'), 'utf8'),
      handoffs: readFileSync(join(process.cwd(), 'src/web/handoffs.css'), 'utf8'),
      taskBoard: readFileSync(join(process.cwd(), 'src/web/taskBoard.css'), 'utf8'),
      dialogs: readFileSync(join(process.cwd(), 'src/web/dialogs.css'), 'utf8'),
      meetings: readFileSync(join(process.cwd(), 'src/web/meetings.css'), 'utf8'),
      generativeUi: readFileSync(join(process.cwd(), 'src/web/generativeUi.css'), 'utf8'),
    };
    const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');
    // Extract top-level rules (outside @media / @supports / @keyframes) so an @media declaration
    // cannot mask a missing base declaration.
    const topLevelCss = (css: string): string => {
      const clean = stripComments(css);
      let out = '';
      let i = 0;
      while (i < clean.length) {
        if (clean[i] === '@') {
          const rest = clean.slice(i);
          const atMatch = /^@(?:media|supports|keyframes|container)\b[^{]*\{/.exec(rest);
          if (atMatch) {
            i += atMatch[0].length;
            let depth = 1;
            while (i < clean.length && depth > 0) {
              if (clean[i] === '{') depth++;
              else if (clean[i] === '}') depth--;
              i++;
            }
            out += '\n';
            continue;
          }
        }
        out += clean[i++];
      }
      return out;
    };
    const ruleBody = (css: string, selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
      const bodies: string[] = [];
      for (const m of css.matchAll(re)) bodies.push(m[1] ?? '');
      expect(bodies.length, `CSS rule ${selector} must exist`).toBeGreaterThan(0);
      return bodies.join('\n');
    };
    const declaredOverflowX = (body: string): OverflowXPolicy => {
      let last: OverflowXPolicy = 'visible';
      for (const m of body.matchAll(/overflow-x:\s*(hidden|clip|auto|visible)\s*;/g)) {
        last = m[1] as OverflowXPolicy;
      }
      return last;
    };
    const topLevelFiles = Object.fromEntries(Object.entries(cssFiles).map(([k, v]) => [k, topLevelCss(v)])) as Record<
      keyof typeof cssFiles,
      string
    >;

    // Every registered vertical-only scroll container must declare overflow-x: hidden (or clip)
    // in its unconditional base rule, with no @media override reopening horizontal scroll.
    const verticalScrollPanes: [keyof typeof cssFiles, string][] = [
      ['styles', '.side-follow-up-messages'],
      ['styles', '.side-follow-up-quote'],
      ['styles', '.messages'],
      ['styles', '.scroll'],
      ['styles', '.page-center'],
      ['styles', '.drawer'],
      ['styles', '.app-preview'],
      ['styles', '.inbox-body'],
      ['styles', '.tour-body'],
      ['styles', '.tour-list'],
      ['styles', '.template-editor-body'],
      ['styles', '.add-card-list'],
      ['styles', '.file-list'],
      ['styles', '.skill-picker-list'],
      ['styles', '.native-list'],
      ['styles', '.share-file-list'],
      ['styles', '.share-list.share-list-scroll'],
      ['handoffs', '.handoff-folders-scroll'],
      ['styles', '.group-organizer-body'],
      ['styles', '.modal.sandbox-dialog'],
      ['styles', '.modal.publish-dialog'],
      ['styles', '.queue-tray ul'],
      ['styles', '.held-opening-preview p'],
      ['styles', '.cwd-menu'],
      ['styles', '.new-chat-page .page-head'],
      ['styles', '.chat-head-actions'],
      ['styles', '.menu-pop'],
      ['dialogs', '.relay-dialog-body'],
      ['dialogs', '.dialog-details > pre'],
      ['taskBoard', '.task-column-cards'],
      ['taskBoard', '.task-message-results'],
      ['taskBoard', '.task-map-fs-main'],
      ['taskBoard', '.task-map-drawer-body'],
      ['meetings', '.meeting-panel-body'],
      ['generativeUi', '.ui-widget-editor'],
    ];
    for (const [file, sel] of verticalScrollPanes) {
      const baseBody = ruleBody(topLevelFiles[file], sel);
      const baseX = declaredOverflowX(baseBody);
      expect(scrollPaneHorizontalLocked('vertical-only', true, baseX), `${file} ${sel} base overflow-x=${baseX}`).toBe(true);
      const fullBody = ruleBody(cssFiles[file], sel);
      const fullX = declaredOverflowX(fullBody);
      expect(scrollPaneHorizontalLocked('vertical-only', true, fullX), `${file} ${sel} full overflow-x=${fullX}`).toBe(true);
    }

    // Dynamic-label buttons must allow wrapping with rounded-box radius (never nowrap / 999px pill).
    const dynamicButtons: [keyof typeof cssFiles, string][] = [
      ['taskBoard', '.project-ask-route-actions .small-button'],
      ['taskBoard', '.ghost.project-pending-prioritize'],
      ['taskBoard', '.project-progress-diagnose'],
      ['dialogs', '.lead-ask-empty-actions > *'],
      ['styles', '.approval-actions button'],
      ['styles', '.changes-actions .changes-result'],
    ];
    for (const [file, sel] of dynamicButtons) {
      const body = ruleBody(topLevelFiles[file], sel);
      const wrap: WrapPolicy = /white-space:\s*normal\s*;/.test(body) ? 'normal' : 'nowrap';
      const radius: RadiusPolicy = /border-radius:\s*999px\s*;/.test(body)
        ? 'pill-999'
        : /border-radius:\s*\d+px\s*;/.test(body)
          ? 'rounded-box'
          : 'pill-999';
      expect(buttonWrapValid('dynamic', wrap, radius), `${file} ${sel} wrap=${wrap} radius=${radius}`).toBe(true);
      expect(body, `${file} ${sel} overflow-wrap`).toMatch(/overflow-wrap:\s*anywhere\s*;/);
    }

    // Unified side-panel header: full-width meta row + block-level ellipsis on title + uniform 28px controls
    // + vertically centered coarse ::after 44px touch reach (never overlapping wrapped rows).
    const metaBody = ruleBody(topLevelFiles.styles, '.side-follow-up-head-meta');
    expect(metaBody).toMatch(/flex:\s*1\s+0\s+100%\s*;/);
    expect(cssFiles.styles).toMatch(
      /\.side-follow-up-identity \.member-identity-btn \.member-identity-name,[\s\S]*?\.side-follow-up-identity \.member-identity-name\s*\{[^}]*display:\s*block\s*;[^}]*overflow:\s*hidden\s*;[^}]*text-overflow:\s*ellipsis\s*;[^}]*white-space:\s*nowrap\s*;/,
    );
    expect(cssFiles.styles).toMatch(
      /\.side-follow-up-head > \.relay-dialog-close,\s*\.side-follow-up-head-actions > button\s*\{[^}]*height:\s*28px\s*;/,
    );
    expect(cssFiles.styles).toMatch(
      /\.side-follow-up-head > \.relay-dialog-close::after,\s*\.side-follow-up-head-actions > \.small-button::after\s*\{[^}]*top:\s*50%\s*;[^}]*transform:\s*translateY\(-50%\)\s*;[^}]*height:\s*44px\s*;/,
    );
    expect(cssFiles.styles).toMatch(
      /\.side-follow-up-head-actions > \.icon-button::after\s*\{[^}]*top:\s*50%\s*;[^}]*transform:\s*translateY\(-50%\)\s*;[^}]*height:\s*44px\s*;/,
    );
    // Regression guard: none of the side-panel header controls may be visually inflated to 44px height.
    expect(cssFiles.styles).not.toMatch(/\.side-follow-up-head > button[^{]*\{[^}]*min-height:\s*44px/);
    expect(cssFiles.taskBoard).not.toMatch(/\.project-ask-new-btn[^{]*\{[^}]*min-height:\s*44px/);
    expect(cssFiles.taskBoard).not.toMatch(/\.project-ask-delete-btn[^{]*\{[^}]*min-height:\s*44px/);
    expect(cssFiles.dialogs).not.toMatch(/\.lead-ask-clear[^{]*\{[^}]*min-height:\s*44px/);
    expect(cssFiles.dialogs).not.toMatch(/\.lead-ask-new-btn[^{]*\{[^}]*min-height:\s*44px/);
    expect(cssFiles.dialogs).not.toMatch(/\.lead-ask-delete-btn[^{]*\{[^}]*min-height:\s*44px/);

    // 5. Exhaustive eager-component stylesheet delivery cross-check (Bend <-> TS) + real import-graph audit.
    const mountTag: Record<ComponentMount, string> = { eager: 'MountEager', lazy: 'MountLazy' };
    const sheetTag: Record<StylesheetLoad, string> = { eager: 'SheetEager', lazy: 'SheetLazy' };
    const mounts: ComponentMount[] = ['eager', 'lazy'];
    const sheets: StylesheetLoad[] = ['eager', 'lazy'];
    for (const sheet of sheets) {
      for (const visited of [false, true]) {
        const tsLoaded = stylesheetLoaded(sheet, visited);
        const bendLoaded = ui.stylesheet_loaded!({ $: sheetTag[sheet] }, visited);
        expect(tsLoaded, `stylesheetLoaded(${sheet}, ${visited})`).toBe(bendLoaded);
      }
    }
    for (const mount of mounts) {
      const tsReq = requiredStylesheetLoad(mount);
      const bendReq = ui.required_stylesheet_load!({ $: mountTag[mount] }) as { $: string };
      expect(sheetTag[tsReq], `requiredStylesheetLoad(${mount})`).toBe(bendReq.$);
      for (const sheet of sheets) {
        const tsValid = cssPlacementValid(mount, sheet);
        const bendValid = ui.css_placement_valid!({ $: mountTag[mount] }, { $: sheetTag[sheet] });
        expect(tsValid, `cssPlacementValid(${mount}, ${sheet})`).toBe(bendValid);

        const tsBefore = styledBeforeFirstClick(mount, sheet);
        const bendBefore = ui.styled_before_first_click!({ $: mountTag[mount] }, { $: sheetTag[sheet] });
        expect(tsBefore, `styledBeforeFirstClick(${mount}, ${sheet})`).toBe(bendBefore);
      }
    }

    // Walk the actual static import graph from `src/web/main.tsx` (excluding dynamic `import()` / `lazyPart`)
    // to verify eager components never depend on selectors trapped in lazy-only stylesheets.
    const webDir = join(process.cwd(), 'src/web');
    const eagerFiles = new Set<string>();
    const eagerCss = new Set<string>();
    const queue = [join(webDir, 'main.tsx')];
    const stripJsComments = (code: string): string => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
    const isAllTypeNamedSpecifiers = (clause: string): boolean => {
      const m = /^\{\s*([\s\S]*?)\s*\}$/.exec(clause.trim());
      if (!m) return false;
      const items = m[1]!
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return items.length > 0 && items.every((item) => /^type\s+/.test(item));
    };
    const resolveStaticImport = (fromFile: string, spec: string): string | null => {
      if (!spec.startsWith('.')) return null;
      const base = join(dirname(fromFile), spec);
      const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, join(base, 'index.ts'), join(base, 'index.tsx')];
      for (const cand of candidates) {
        if ((cand.endsWith('.css') || cand.endsWith('.ts') || cand.endsWith('.tsx') || cand.endsWith('.js')) && existsSync(cand)) {
          return cand;
        }
      }
      return null;
    };
    while (queue.length > 0) {
      const file = queue.shift()!;
      if (eagerFiles.has(file)) continue;
      eagerFiles.add(file);
      const src = stripJsComments(readFileSync(file, 'utf8'));
      const specs: string[] = [];
      for (const m of src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) specs.push(m[1]!);
      for (const m of src.matchAll(/^\s*(?:import|export)\s+(?!type\s)([^;'"]*?)\bfrom\s+['"]([^'"]+)['"]/gm)) {
        if (isAllTypeNamedSpecifiers(m[1]!)) continue;
        specs.push(m[2]!);
      }
      for (const spec of specs) {
        const resolved = resolveStaticImport(file, spec);
        if (!resolved) continue;
        if (resolved.endsWith('.css')) eagerCss.add(relative(webDir, resolved).replace(/\\/g, '/'));
        else if (resolved.endsWith('.ts') || resolved.endsWith('.tsx')) queue.push(resolved);
      }
    }
    const crossProjectCss = readFileSync(join(webDir, 'crossProject.css'), 'utf8');
    const sidebarGroupsPath = join(webDir, 'components/SidebarGroups.tsx');
    expect(eagerFiles.has(sidebarGroupsPath), 'SidebarGroups.tsx must be in eager entry graph').toBe(true);
    expect(eagerCss.has('styles.css'), 'styles.css must be eagerly imported').toBe(true);
    expect(eagerCss.has('crossProject.css'), 'crossProject.css stays lazy-only').toBe(false);

    // `.xp-sidebar-map-btn` is rendered by eager `SidebarGroups.tsx`, so its rules MUST live in eager `styles.css`
    // (never only in lazy `crossProject.css`) and satisfy Bend's `cssPlacementValid` / `styledBeforeFirstClick`.
    const sidebarMapBtnBody = ruleBody(topLevelFiles.styles, '.xp-sidebar-map-btn');
    expect(sidebarMapBtnBody).toMatch(/display:\s*inline-flex\s*;/);
    expect(sidebarMapBtnBody).toMatch(/text-decoration:\s*none\s*;/);
    expect(sidebarMapBtnBody).toMatch(/white-space:\s*nowrap\s*;/);
    expect(cssFiles.styles).toMatch(/\.xp-sidebar-map-btn:hover,\s*\.xp-sidebar-map-btn\[aria-current='page'\]\s*\{/);
    expect(cssFiles.styles).toMatch(/\.xp-sidebar-map-btn:focus-visible\s*\{/);
    expect(cssFiles.styles).toMatch(
      /@media\s*\(hover:\s*none\),\s*\(pointer:\s*coarse\)\s*\{[^}]*\.xp-sidebar-map-btn\s*\{[^}]*min-height:\s*44px\s*;/,
    );
    expect(stripComments(crossProjectCss)).not.toMatch(/\.xp-sidebar-map-btn\b/);

    // Derive the actual stylesheet load classification for `.xp-sidebar-map-btn` from which CSS file defines it.
    const allCssFiles = readdirSync(webDir).filter((f) => f.endsWith('.css'));
    const definingSheets = allCssFiles.filter((f) => /\.xp-sidebar-map-btn\b/.test(stripComments(readFileSync(join(webDir, f), 'utf8'))));
    expect(definingSheets.length, '.xp-sidebar-map-btn must be defined in at least one stylesheet').toBeGreaterThan(0);
    const mapBtnSheet: StylesheetLoad = definingSheets.some((f) => eagerCss.has(f)) ? 'eager' : 'lazy';
    expect(cssPlacementValid('eager', mapBtnSheet)).toBe(true);
    expect(styledBeforeFirstClick('eager', mapBtnSheet)).toBe(true);

    // 6. Exhaustive Settings → Advanced bounded-height scroll card cross-check (Bend <-> TS)
    //    + real CSS and TSX audit for `HandoffsCard` and `SharesCard`.
    const cardTag: Record<SettingsScrollCard, string> = { handoffs: 'CardHandoffs', shares: 'CardShares' };
    const cards: SettingsScrollCard[] = ['handoffs', 'shares'];
    const boxSpecToBend = (s: ScrollBoxSpec) => ({
      $: 'BoxSpec',
      has_max_height: s.hasMaxHeight,
      y_auto: s.yAuto,
      declared_x: { $: overflowTag[s.declaredX] },
      header_outside_scroll: s.headerOutsideScroll,
    });
    for (const card of cards) {
      for (const compact of [false, true]) {
        const tsSpec = settingsCardScrollPolicy(card, compact);
        const bendSpec = ui.settings_card_scroll_policy!({ $: cardTag[card] }, compact) as {
          has_max_height: boolean;
          y_auto: boolean;
          declared_x: { $: string };
          header_outside_scroll: boolean;
        };
        expect(tsSpec.hasMaxHeight).toBe(bendSpec.has_max_height);
        expect(tsSpec.yAuto).toBe(bendSpec.y_auto);
        expect(overflowTag[tsSpec.declaredX]).toBe(bendSpec.declared_x.$);
        expect(tsSpec.headerOutsideScroll).toBe(bendSpec.header_outside_scroll);
        expect(settingsScrollBoxValid(tsSpec)).toBe(true);
        expect(ui.settings_scroll_box_valid!(bendSpec)).toBe(true);
      }
    }
    for (const hasMaxHeight of [false, true]) {
      for (const yAuto of [false, true]) {
        for (const declaredX of overflows) {
          for (const headerOutsideScroll of [false, true]) {
            const spec: ScrollBoxSpec = { hasMaxHeight, yAuto, declaredX, headerOutsideScroll };
            const bendSpec = boxSpecToBend(spec);
            const validTs = settingsScrollBoxValid(spec);
            const validBend = ui.settings_scroll_box_valid!(bendSpec);
            expect(validTs, `settingsScrollBoxValid(${JSON.stringify(spec)})`).toBe(validBend);
            for (const hasItems of [false, true]) {
              for (const contentExceedsCap of [false, true]) {
                const scrollsTs = settingsCardScrollsWhenOverflow(hasItems, contentExceedsCap, spec);
                const scrollsBend = ui.settings_card_scrolls_when_overflow!(hasItems, contentExceedsCap, bendSpec);
                expect(scrollsTs, `settingsCardScrollsWhenOverflow(${hasItems},${contentExceedsCap})`).toBe(scrollsBend);
              }
            }
          }
        }
      }
    }

    // Real CSS + TSX verification for Settings → Advanced → Secrets and commands (`HandoffsSettings.tsx`)
    // and Shared conversations (`SharesSettings.tsx`).
    const handoffsTsx = readFileSync(join(webDir, 'components/HandoffsSettings.tsx'), 'utf8');
    const sharesTsx = readFileSync(join(webDir, 'components/SharesSettings.tsx'), 'utf8');
    const publishTsx = readFileSync(join(webDir, 'components/PublishSettings.tsx'), 'utf8');
    const browsersTsx = readFileSync(join(webDir, 'components/BrowsersSettings.tsx'), 'utf8');

    // Balanced-brace `@media (...)` extractor so assertions never cross unrelated media blocks.
    const mediaBodies = (css: string, condition: RegExp): string => {
      const clean = stripComments(css);
      const out: string[] = [];
      let i = 0;
      while (i < clean.length) {
        if (clean[i] === '@') {
          const rest = clean.slice(i);
          const m = /^@media\s*([^{]+)\{/.exec(rest);
          if (m) {
            const start = i + m[0].length;
            let j = start;
            let depth = 1;
            while (j < clean.length && depth > 0) {
              if (clean[j] === '{') depth++;
              else if (clean[j] === '}') depth--;
              j++;
            }
            if (condition.test(m[1]!)) out.push(clean.slice(start, j - 1));
            i = j;
            continue;
          }
        }
        i++;
      }
      return out.join('\n');
    };
    const findClosingTag = (tsx: string, openMarker: string, tag: 'div' | 'ul'): { open: number; close: number } => {
      const open = tsx.indexOf(openMarker);
      expect(open, `marker ${openMarker} must exist`).toBeGreaterThanOrEqual(0);
      const tagRe = new RegExp(`<(\\/?)${tag}\\b[^>]*>`, 'g');
      tagRe.lastIndex = open;
      let depth = 0;
      let m: RegExpExecArray | null;
      while ((m = tagRe.exec(tsx)) !== null) {
        if (m[1] === '/') {
          depth--;
          if (depth === 0) return { open, close: m.index + m[0].length };
        } else if (!m[0].endsWith('/>')) {
          depth++;
        }
      }
      throw new Error(`Unclosed <${tag}> for ${openMarker}`);
    };
    const mustIndex = (src: string, needle: string): number => {
      const idx = src.indexOf(needle);
      expect(idx, `expected "${needle}" to exist`).toBeGreaterThanOrEqual(0);
      return idx;
    };

    const handoffsScrollSpan = findClosingTag(handoffsTsx, '<div className="handoff-folders-scroll">', 'div');
    const handoffsScrollBase = ruleBody(topLevelFiles.handoffs, '.handoff-folders-scroll');
    const handoffsScrollSpec: ScrollBoxSpec = {
      hasMaxHeight: /max-height:\s*(?!none\b)[^;]+;/.test(handoffsScrollBase),
      yAuto: /overflow-y:\s*auto\s*;/.test(handoffsScrollBase),
      declaredX: declaredOverflowX(handoffsScrollBase),
      headerOutsideScroll:
        mustIndex(handoffsTsx, '<SectionTitle section="handoffs">') < handoffsScrollSpan.open &&
        mustIndex(handoffsTsx, '{c.intro}') < handoffsScrollSpan.open &&
        mustIndex(handoffsTsx, '{!view.storage &&') < handoffsScrollSpan.open &&
        handoffsScrollSpan.close < mustIndex(handoffsTsx, '{note.text &&'),
    };
    expect(settingsScrollBoxValid(handoffsScrollSpec), 'HandoffsSettings bounded scroll box').toBe(true);
    expect(settingsCardScrollsWhenOverflow(true, true, handoffsScrollSpec)).toBe(true);
    expect(settingsCardScrollsWhenOverflow(false, true, handoffsScrollSpec)).toBe(false);
    const handoffsCompactMedia = mediaBodies(cssFiles.handoffs, /\(max-width:\s*600px\)/);
    expect(handoffsCompactMedia).toMatch(/\.handoff-folders-scroll\s*\{[^}]*max-height:\s*(?!none\b)/);
    const handoffsCoarseMedia = mediaBodies(cssFiles.handoffs, /\(pointer:\s*coarse\)/);
    expect(handoffsCoarseMedia).toMatch(/\.handoff-setting-actions \.small-button[\s\S]*?min-height:\s*44px\s*;/);
    expect(topLevelFiles.handoffs).not.toMatch(/\.handoff-setting-actions \.small-button[^{]*\{[^}]*min-height:\s*44px/);
    expect(handoffsTsx).toMatch(
      /!view\.folders\.length\s*\?\s*\(\s*<p className="muted small">\{c\.empty\}<\/p>\s*\)\s*:\s*\(\s*<div className="handoff-folders-scroll">/,
    );

    const sharesScrollSpan = findClosingTag(sharesTsx, '<ul className="share-list share-list-scroll">', 'ul');
    const sharesScrollBase = ruleBody(topLevelFiles.styles, '.share-list.share-list-scroll');
    const sharesScrollSpec: ScrollBoxSpec = {
      hasMaxHeight: /max-height:\s*(?!none\b)[^;]+;/.test(sharesScrollBase),
      yAuto: /overflow-y:\s*auto\s*;/.test(sharesScrollBase),
      declaredX: declaredOverflowX(sharesScrollBase),
      headerOutsideScroll:
        mustIndex(sharesTsx, '<SectionTitle section="shares">') < sharesScrollSpan.open &&
        mustIndex(sharesTsx, '{l.hint}') < sharesScrollSpan.open &&
        mustIndex(sharesTsx, 'className="share-list-bar"') < sharesScrollSpan.open &&
        sharesScrollSpan.close < mustIndex(sharesTsx, '{note.text &&') &&
        sharesScrollSpan.close < mustIndex(sharesTsx, '{gh && <GhHelp'),
    };
    expect(settingsScrollBoxValid(sharesScrollSpec), 'SharesSettings bounded scroll box').toBe(true);
    expect(settingsCardScrollsWhenOverflow(true, true, sharesScrollSpec)).toBe(true);
    expect(settingsCardScrollsWhenOverflow(false, true, sharesScrollSpec)).toBe(false);
    const stylesCompactMedia = mediaBodies(cssFiles.styles, /\(max-width:\s*600px\)/);
    expect(stylesCompactMedia).toMatch(/\.share-list\.share-list-scroll\s*\{[^}]*max-height:\s*(?!none\b)/);
    const stylesCoarseMedia = mediaBodies(cssFiles.styles, /\(pointer:\s*coarse\)/);
    expect(stylesCoarseMedia).toMatch(
      /\.share-list-bar \.check-row,\s*\.share-list-bar \.small-button,\s*\.share-list-scroll \.share-row \.small-button\s*\{[^}]*min-height:\s*44px\s*;/,
    );
    expect(stylesCoarseMedia).toMatch(/\.share-list-scroll \.share-row-check\s*\{[^}]*min-width:\s*44px\s*;[^}]*min-height:\s*44px\s*;/);
    expect(topLevelFiles.styles).not.toMatch(/\.share-list-scroll \.share-row \.small-button[^{]*\{[^}]*min-height:\s*44px/);
    expect(topLevelFiles.styles).not.toMatch(/\.share-list-scroll \.share-row-check[^{]*\{[^}]*min-height:\s*44px/);
    // Sibling cards using `.share-list` must stay unaffected.
    expect(publishTsx).not.toContain('share-list-scroll');
    expect(browsersTsx).not.toContain('share-list-scroll');

    // Generalized regression guard: no class selector defined exclusively in lazy `crossProject.css` or `filesEdit.css`
    // may be used in a JSX `className` (static or dynamic expression) of any eagerly-mounted component.
    const eagerClassSet = new Set<string>();
    for (const relCss of eagerCss) {
      const content = stripComments(readFileSync(join(webDir, relCss), 'utf8'));
      for (const m of content.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) eagerClassSet.add(m[1]!);
    }
    const extractClassTokens = (src: string): string[] => {
      const tokens: string[] = [];
      const pushStr = (s: string) => {
        for (const tok of s.split(/\s+/).filter(Boolean)) tokens.push(tok);
      };
      for (const m of src.matchAll(/\bclassName\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        pushStr(m[1] ?? m[2] ?? '');
      }
      // Balanced-brace scan for dynamic `className={...}` expressions (template literals, ternaries, arrays).
      for (const m of src.matchAll(/\bclassName\s*=\s*\{/g)) {
        let i = m.index! + m[0].length;
        let depth = 1;
        while (i < src.length && depth > 0) {
          if (src[i] === '{') depth++;
          else if (src[i] === '}') depth--;
          i++;
        }
        const expr = src.slice(m.index! + m[0].length, i - 1);
        for (const lit of expr.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)) {
          const raw =
            lit[1] ??
            lit[2] ??
            (lit[3] ?? '').replace(/\$\{([^}]*)\}/g, (_, inner: string) => {
              for (const sub of inner.matchAll(/'([^']*)'|"([^"]*)"/g)) pushStr(sub[1] ?? sub[2] ?? '');
              return ' ';
            });
          pushStr(raw);
        }
      }
      return tokens;
    };
    for (const lazySheet of ['crossProject.css', 'filesEdit.css']) {
      expect(eagerCss.has(lazySheet), `${lazySheet} stays lazy-only`).toBe(false);
      const lazyCss = stripComments(readFileSync(join(webDir, lazySheet), 'utf8'));
      const lazyOnlyClasses = new Set<string>();
      for (const m of lazyCss.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
        if (!eagerClassSet.has(m[1]!)) lazyOnlyClasses.add(m[1]!);
      }
      for (const eagerFile of eagerFiles) {
        if (!eagerFile.endsWith('.tsx')) continue;
        const src = stripJsComments(readFileSync(eagerFile, 'utf8'));
        for (const token of extractClassTokens(src)) {
          if (lazyOnlyClasses.has(token)) {
            expect(
              cssPlacementValid('eager', 'lazy'),
              `Eager component ${relative(webDir, eagerFile)} uses lazy-only ${lazySheet} class .${token}`,
            ).toBe(true);
          }
        }
      }
    }

    // 7. Exhaustive uniform dropdown-picker policy cross-check (Bend <-> TS) across all viewport sizes
    //    and pointer types, plus real TSX & CSS source audit for CliPicker, VoiceSettings, and ToolsSettings.
    const pickerTag: Record<DropdownPickerKind, string> = {
      cli: 'PickerCli',
      'voice-language': 'PickerVoiceLanguage',
      'memory-scope': 'PickerMemoryScope',
    };
    const viewportTag: Record<ViewportClass, string> = {
      'narrow-phone': 'ViewportNarrowPhone',
      phone: 'ViewportPhone',
      tablet: 'ViewportTablet',
      desktop: 'ViewportDesktop',
    };
    const controlTag: Record<PickerControlKind, string> = {
      'native-select': 'ControlNativeSelect',
      'horizontal-segmented': 'ControlHorizontalSegmented',
    };
    const pickers: DropdownPickerKind[] = ['cli', 'voice-language', 'memory-scope'];
    const viewports: ViewportClass[] = ['narrow-phone', 'phone', 'tablet', 'desktop'];
    const controls: PickerControlKind[] = ['native-select', 'horizontal-segmented'];
    const pickerSpecToBend = (s: PickerSpec) => ({
      $: 'PickerSpec',
      control: { $: controlTag[s.control] },
      horizontal_scroll: s.horizontalScroll,
      touch_height_44: s.touchHeight44,
      preserves_paused_guard: s.preservesPausedGuard,
    });
    for (const picker of pickers) {
      for (const viewport of viewports) {
        for (const pointer of pointers) {
          const tsSpec = dropdownPickerPolicy(picker, viewport, pointer);
          const bendSpec = ui.dropdown_picker_policy!(
            { $: pickerTag[picker] },
            { $: viewportTag[viewport] },
            { $: pointerTag[pointer] },
          ) as {
            control: { $: string };
            horizontal_scroll: boolean;
            touch_height_44: boolean;
            preserves_paused_guard: boolean;
          };
          expect(controlTag[tsSpec.control]).toBe(bendSpec.control.$);
          expect(tsSpec.horizontalScroll).toBe(bendSpec.horizontal_scroll);
          expect(tsSpec.touchHeight44).toBe(bendSpec.touch_height_44);
          expect(tsSpec.preservesPausedGuard).toBe(bendSpec.preserves_paused_guard);
          expect(dropdownPickerValid(pointer, tsSpec)).toBe(true);
          expect(ui.dropdown_picker_valid!({ $: pointerTag[pointer] }, bendSpec)).toBe(true);
        }
      }
    }
    for (const pointer of pointers) {
      for (const control of controls) {
        for (const horizontalScroll of [false, true]) {
          for (const touchHeight44 of [false, true]) {
            for (const preservesPausedGuard of [false, true]) {
              const spec: PickerSpec = { control, horizontalScroll, touchHeight44, preservesPausedGuard };
              const tsValid = dropdownPickerValid(pointer, spec);
              const bendValid = ui.dropdown_picker_valid!({ $: pointerTag[pointer] }, pickerSpecToBend(spec));
              expect(tsValid, `dropdownPickerValid(${pointer}, ${JSON.stringify(spec)})`).toBe(bendValid);
            }
          }
        }
      }
    }

    // Real TSX + CSS verification for CliPicker, VoiceSettings recognition language, and ToolsSettings memory scopes.
    const cliPickerTsx = readFileSync(join(webDir, 'components/CliPicker.tsx'), 'utf8');
    const voiceSettingsTsx = readFileSync(join(webDir, 'components/VoiceSettings.tsx'), 'utf8');
    const toolsSettingsTsx = readFileSync(join(webDir, 'components/ToolsSettings.tsx'), 'utf8');
    const stylesClean = stripComments(cssFiles.styles);
    expect(stylesClean).not.toMatch(/\.segmented\.cli-picker\b/);
    expect(stylesClean).not.toMatch(/\.segmented\.voice-languages\b/);
    expect(stylesClean).not.toMatch(/\.segmented\.memory-scopes\b/);
    const hasCoarseRuleWith44 = (selectorRe: RegExp): boolean => {
      for (const m of stylesCoarseMedia.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selectors = m[1] ?? '';
        const body = m[2] ?? '';
        if (selectorRe.test(selectors) && /min-height:\s*44px\s*;/.test(body)) return true;
      }
      return false;
    };
    const hasAnyOverflowXAuto = (selectorRe: RegExp): boolean => {
      for (const m of stylesClean.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
        const selectors = m[1] ?? '';
        const body = m[2] ?? '';
        if (selectorRe.test(selectors) && /overflow-x:\s*(?:auto|scroll)\s*;/.test(body)) return true;
      }
      return false;
    };
    const hasCoarseCli44 = hasCoarseRuleWith44(/\bselect\.cli-picker\b/);
    const hasCoarseVoice44 = hasCoarseRuleWith44(/\bselect\.voice-languages\b/);
    const hasCoarseMemory44 = hasCoarseRuleWith44(/\bselect\.memory-scopes\b/);
    expect(hasCoarseCli44 && hasCoarseVoice44 && hasCoarseMemory44, 'coarse-pointer min-height: 44px for all three dropdown pickers').toBe(
      true,
    );

    const realPickerSpecs: Record<DropdownPickerKind, PickerSpec> = {
      cli: {
        control:
          /<select\b[^>]*className="cli-picker"/.test(cliPickerTsx) && !cliPickerTsx.includes('segmented cli-picker')
            ? 'native-select'
            : 'horizontal-segmented',
        horizontalScroll: hasAnyOverflowXAuto(/(?:select\.cli-picker|\.cli-picker-wrap)\b/),
        touchHeight44: hasCoarseCli44,
        preservesPausedGuard:
          cliPickerTsx.includes('memberCanBeAssigned') &&
          /const disabled = !memberCanBeAssigned\(\{\s*paused,\s*alreadyOnSameProvider:\s*value === p\s*\}\)/.test(cliPickerTsx) &&
          /disabled=\{disabled\}/.test(cliPickerTsx) &&
          /!memberCanBeAssigned\(\{\s*paused,\s*alreadyOnSameProvider:\s*false\s*\}\)/.test(cliPickerTsx),
      },
      'voice-language': {
        control:
          /<select\b[^>]*className="voice-languages"/.test(voiceSettingsTsx) && !voiceSettingsTsx.includes('segmented voice-languages')
            ? 'native-select'
            : 'horizontal-segmented',
        horizontalScroll: hasAnyOverflowXAuto(/select\.voice-languages\b/),
        touchHeight44: hasCoarseVoice44,
        preservesPausedGuard: true,
      },
      'memory-scope': {
        control:
          /<select\b[^>]*className="cli-picker memory-scopes"/.test(toolsSettingsTsx) &&
          !toolsSettingsTsx.includes('segmented cli-picker memory-scopes')
            ? 'native-select'
            : 'horizontal-segmented',
        horizontalScroll: hasAnyOverflowXAuto(/(?:select\.cli-picker|select\.memory-scopes|\.memory-scopes|\.cli-picker-wrap)\b/),
        touchHeight44: hasCoarseMemory44,
        preservesPausedGuard: true,
      },
    };
    for (const picker of pickers) {
      for (const pointer of pointers) {
        expect(dropdownPickerValid(pointer, realPickerSpecs[picker]), `real ${picker} picker on ${pointer}`).toBe(true);
        expect(ui.dropdown_picker_valid!({ $: pointerTag[pointer] }, pickerSpecToBend(realPickerSpecs[picker]))).toBe(true);
      }
    }
  });

  it('cross-checks Bend task_map against TS density, semantic zoom, lineage, filter, and fullscreen helpers', async () => {
    const tm = await load('task_map');

    const densityModeTag: Record<TaskMapDensity, string> = { compact: 'ModeCompact', detailed: 'ModeDetailed' };
    const edgeVisualTag: Record<MapEdgeVisual, string> = { on: 'VisualOn', chain: 'VisualChain', off: 'VisualOff' };
    const detailsModeTag: Record<MapDetailsMode, string> = {
      hidden: 'DetailsHidden',
      'modal-drawer': 'DetailsModalDrawer',
      'side-by-side': 'DetailsSideBySide',
      'modal-sheet': 'DetailsModalSheet',
    };
    const escTag: Record<MapFullscreenEscapeAction, string> = {
      'close-details': 'EscCloseDetails',
      'close-fullscreen': 'EscCloseFullscreen',
    };

    // 1. Default density, resolved density, and semantic zoom compaction.
    const countCases: { count: number; tag: string }[] = [
      { count: 0, tag: 'CountBelow7' },
      { count: 6, tag: 'CountBelow7' },
      { count: 7, tag: 'CountAtLeast7' },
      { count: 14, tag: 'CountAtLeast7' },
    ];
    const choiceCases: { choice: TaskMapDensityChoice; tag: string }[] = [
      { choice: null, tag: 'DensityAuto' },
      { choice: 'compact', tag: 'DensityCompact' },
      { choice: 'detailed', tag: 'DensityDetailed' },
    ];
    const zoomCases: { scale: number; tag: string }[] = [
      { scale: 0.5, tag: 'ZoomSemantic' },
      { scale: 0.68, tag: 'ZoomSemantic' },
      { scale: 0.85, tag: 'ZoomNormal' },
      { scale: 1.0, tag: 'ZoomNormal' },
      { scale: 1.3, tag: 'ZoomIn' },
    ];
    for (const c of countCases) {
      const defBend = tm.default_density!({ $: c.tag }) as { $: string };
      expect(densityModeTag[defaultMapDensity(c.count)]).toBe(defBend.$);
      for (const ch of choiceCases) {
        const resBend = tm.resolved_density!({ $: c.tag }, { $: ch.tag }) as { $: string };
        expect(densityModeTag[resolveMapDensity(c.count, ch.choice)]).toBe(resBend.$);
        for (const z of zoomCases) {
          const effBend = tm.effective_compact!({ $: c.tag }, { $: ch.tag }, { $: z.tag });
          expect(effectiveMapCompact(c.count, ch.choice, z.scale), `c=${c.count} ch=${String(ch.choice)} z=${z.scale}`).toBe(effBend);
        }
      }
    }

    // 2. Lineage edge highlight & node dimming roles.
    const edgeRoles: { role: MapEdgeRole; tag: string }[] = [
      { role: 'direct', tag: 'EdgeDirect' },
      { role: 'chain', tag: 'EdgeChain' },
      { role: 'shortcut-bypass', tag: 'EdgeShortcutBypass' },
      { role: 'unrelated', tag: 'EdgeUnrelated' },
    ];
    for (const e of edgeRoles) {
      const bend = tm.edge_visual!({ $: e.tag }) as { $: string };
      expect(edgeVisualTag[mapEdgeVisual(e.role)], e.role).toBe(bend.$);
    }

    const nodeRoles: { role: MapLineageRole; tag: string }[] = [
      { role: 'focus', tag: 'RoleFocus' },
      { role: 'direct', tag: 'RoleDirect' },
      { role: 'extended', tag: 'RoleExtended' },
      { role: 'unrelated', tag: 'RoleUnrelated' },
    ];
    for (const n of nodeRoles) {
      expect(mapNodeDimmed(n.role), n.role).toBe(tm.node_dimmed!({ $: n.tag }));
    }

    // 3. Exhaustive task_is_finished, task_needs_attention, and isolation + status quick filter visibility matrix.
    for (const completedDiscovery of [false, true]) {
      for (const doneSignal of [false, true]) {
        for (const held of [false, true]) {
          for (const stalled of [false, true]) {
            for (const unshared of [false, true]) {
              const bendFin = tm.task_is_finished!(completedDiscovery, doneSignal, held, stalled, unshared);
              expect(
                mapTaskFinished(completedDiscovery, doneSignal, held, stalled, unshared),
                `fin ${completedDiscovery}/${doneSignal}/${held}/${stalled}/${unshared}`,
              ).toBe(bendFin);
              for (const hasAttentionSignal of [false, true]) {
                const bendAttn = tm.task_needs_attention!(completedDiscovery, hasAttentionSignal);
                expect(
                  mapTaskNeedsAttention(completedDiscovery, hasAttentionSignal),
                  `attn ${completedDiscovery}/${hasAttentionSignal}`,
                ).toBe(bendAttn);
                const classified = classifyMapTask({
                  completedDiscovery,
                  doneCards: doneSignal,
                  doneByThread: false,
                  held,
                  openingError: false,
                  stalled,
                  unshared,
                  hasDecision: hasAttentionSignal,
                  lastError: false,
                  hasBlockedCard: false,
                  hasActionableWaiting: false,
                });
                expect(classified).toEqual({
                  finished: bendFin,
                  attention: mapTaskNeedsAttention(completedDiscovery, hasAttentionSignal || stalled || unshared),
                });
              }
            }
          }
        }
      }
    }

    const isoCases: { iso: 'off' | 'in-chain' | 'outside-chain'; tag: string }[] = [
      { iso: 'off', tag: 'IsoOff' },
      { iso: 'in-chain', tag: 'IsoInChain' },
      { iso: 'outside-chain', tag: 'IsoOutsideChain' },
    ];
    const filterCases: { filt: TaskMapFilter; tag: string }[] = [
      { filt: 'all', tag: 'FilterAll' },
      { filt: 'active', tag: 'FilterActive' },
      { filt: 'attention', tag: 'FilterAttention' },
    ];
    for (const iso of isoCases) {
      for (const filt of filterCases) {
        for (const finished of [false, true]) {
          for (const attention of [false, true]) {
            const bend = tm.task_visible!({ $: iso.tag }, { $: filt.tag }, finished, attention);
            expect(mapTaskVisible(iso.iso, filt.filt, finished, attention), `${iso.iso}/${filt.filt}/${finished}/${attention}`).toBe(bend);
            const isolatedSet = iso.iso === 'off' ? null : iso.iso === 'in-chain' ? new Set(['t1']) : new Set(['other']);
            const filtered = filterMapTaskIds([{ id: 't1', finished, attention }], filt.filt, isolatedSet);
            expect(filtered.has('t1'), `filterMapTaskIds ${iso.iso}/${filt.filt}/${finished}/${attention}`).toBe(bend);
          }
        }
      }
    }

    // 3b. Cross-check real taskLineage() against Bend edge_visual on a graph with direct, chain, bypassing shortcut, and unrelated edges.
    const realLineage = taskLineage('b', [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
      { from: 'c', to: 'd' },
      { from: 'a', to: 'c' }, // shortcut bypassing b
      { from: 'x', to: 'y' }, // unrelated
    ]);
    const classifyEdge = (from: string, to: string): MapEdgeVisual => {
      const k = mapEdgeKey(from, to);
      return realLineage.directEdges.has(k) ? 'on' : realLineage.chainEdges.has(k) ? 'chain' : 'off';
    };
    expect(edgeVisualTag[classifyEdge('a', 'b')]).toBe((tm.edge_visual!({ $: 'EdgeDirect' }) as { $: string }).$);
    expect(edgeVisualTag[classifyEdge('c', 'd')]).toBe((tm.edge_visual!({ $: 'EdgeChain' }) as { $: string }).$);
    expect(edgeVisualTag[classifyEdge('a', 'c')]).toBe((tm.edge_visual!({ $: 'EdgeShortcutBypass' }) as { $: string }).$);
    expect(edgeVisualTag[classifyEdge('x', 'y')]).toBe((tm.edge_visual!({ $: 'EdgeUnrelated' }) as { $: string }).$);

    // 4. Exhaustive fullscreen details presentation, Escape key, and focus visibility policies.
    const focusTag: Record<MapFocusTarget, string> = { none: 'FocusNone', chosen: 'FocusChosen', hovered: 'FocusHovered' };
    for (const hasChosen of [false, true]) {
      for (const chosenVis of [false, true]) {
        for (const hasHovered of [false, true]) {
          for (const hoveredVis of [false, true]) {
            const bendFocus = tm.resolve_focus!(hasChosen, chosenVis, hasHovered, hoveredVis) as { $: string };
            expect(focusTag[mapFocusTarget(hasChosen, chosenVis, hasHovered, hoveredVis)]).toBe(bendFocus.$);
            const visSet = new Set<string>();
            if (chosenVis) visSet.add('c1');
            if (hoveredVis) visSet.add('h1');
            const resolved = resolveMapFocus(hasChosen ? 'c1' : null, hasHovered ? 'h1' : null, visSet);
            const expectedId = bendFocus.$ === 'FocusChosen' ? 'c1' : bendFocus.$ === 'FocusHovered' ? 'h1' : null;
            expect(resolved).toBe(expectedId);
          }
        }
      }
    }
    for (const expanded of [false, true]) {
      for (const narrow of [false, true]) {
        const widthTag = narrow ? 'ViewportNarrow' : 'ViewportWide';
        for (const hasChosen of [false, true]) {
          const dmBend = tm.details_mode!(expanded, { $: widthTag }, hasChosen) as { $: string };
          expect(detailsModeTag[mapDetailsMode(expanded, narrow, hasChosen)], `${expanded}/${widthTag}/${hasChosen}`).toBe(dmBend.$);
          if (expanded) {
            const escBend = tm.fullscreen_escape_action!({ $: widthTag }, hasChosen) as { $: string };
            expect(escTag[mapFullscreenEscapeAction(narrow, hasChosen)], `${widthTag}/${hasChosen}`).toBe(escBend.$);
          }
        }
      }
    }

    // 5. Verify fullscreen side-by-side aside keeps coarse touch target for task ⋯ button in real taskBoard.css.
    const taskBoardCss = readFileSync(join(process.cwd(), 'src/web/taskBoard.css'), 'utf8');
    expect(taskBoardCss).toMatch(/\.task-map-fs-aside \.task-thread-more\s*\{[^}]*width:\s*44px\s*;[^}]*height:\s*44px\s*;/);
  });

  it('cross-checks background_resume_step and ask_retry_allowed against bend/durable.bend and real Store', async () => {
    const dur = await load('durable');
    const bgTag: Record<string, BackgroundResumeStep> = {
      BgResume: 'resume',
      BgExhausted: 'exhausted',
      BgUnavailable: 'unavailable',
    };
    const bools = [false, true];
    const seenBg = new Set<BackgroundResumeStep>();
    for (const targetValid of bools) {
      for (const hasInput of bools) {
        for (const providerPaused of bools) {
          for (const closing of bools) {
            for (const resumes of [0, 1, 2, 3, 4]) {
              for (const limit of [0, 1, 2, 3]) {
                const ts = backgroundResumeStep({ targetValid, hasInput, providerPaused, closing, resumes, limit });
                const bend =
                  bgTag[(dur.background_resume_step!(targetValid, hasInput, providerPaused, closing, resumes, limit) as { $: string }).$];
                expect(ts, JSON.stringify({ targetValid, hasInput, providerPaused, closing, resumes, limit })).toBe(bend);
                seenBg.add(ts);
              }
            }
          }
        }
      }
    }
    expect([...seenBg].sort()).toEqual(['exhausted', 'resume', 'unavailable']);

    // Exhaustive 2^8 = 256 combinations for ask_retry_allowed.
    let allowedCount = 0;
    for (const threadExists of bools)
      for (const sameOwner of bools)
        for (const targetIsAgent of bools)
          for (const targetRetryable of bools)
            for (const hasQuestion of bools)
              for (const threadStreaming of bools)
                for (const providerPaused of bools)
                  for (const closingOrDeleting of bools) {
                    const ts = askRetryAllowed({
                      threadExists,
                      sameOwner,
                      targetIsAgent,
                      targetRetryable,
                      hasQuestion,
                      threadStreaming,
                      providerPaused,
                      closingOrDeleting,
                    });
                    const bend = dur.ask_retry_allowed!(
                      threadExists,
                      sameOwner,
                      targetIsAgent,
                      targetRetryable,
                      hasQuestion,
                      threadStreaming,
                      providerPaused,
                      closingOrDeleting,
                    );
                    expect(ts).toBe(bend);
                    if (ts) allowedCount++;
                  }
    expect(allowedCount).toBe(1);

    // Cross-check real Store retryProjectAskTurn and retryWorkspaceAskTurn against ask_retry_allowed.
    const dir = mkdtempSync(join(tmpdir(), 'relay-bend-ask-retry-'));
    try {
      const db = openDatabase(join(dir, 'relay.db'));
      try {
        const store = new Store(db);
        store.createGroup({ id: 'g1', name: 'Proj', task: { goal: 'Ship', review: 'manual', since: 1 } });
        const created = store.createProjectAsk('g1', {
          threadId: 'ask-1',
          question: 'Status?',
          leadProvider: 'claude',
          leadName: 'Claude Code',
          now: 100,
        });
        // While streaming: retry must be refused (matches ask_retry_allowed(..., threadStreaming=true) === false).
        expect(
          store.retryProjectAskTurn('g1', 'ask-1', {
            messageId: created.agentMessageId,
            leadProvider: 'claude',
            leadName: 'Claude Code',
            now: 110,
          }).ok,
        ).toBe(dur.ask_retry_allowed!(true, true, true, false, true, true, false, false));

        // Finish as error: retry must be allowed and produce a fresh agent UUID (preserving Bend monotonic merge invariant).
        store.finishProjectAskMessage('g1', 'ask-1', created.agentMessageId, { status: 'error', error: '503 overloaded' });
        const retried = store.retryProjectAskTurn('g1', 'ask-1', {
          messageId: created.agentMessageId,
          leadProvider: 'claude',
          leadName: 'Claude Code',
          now: 130,
        });
        expect(retried.ok).toBe(dur.ask_retry_allowed!(true, true, true, true, true, false, false, false));
        if (retried.ok) {
          expect(retried.agentMessageId).not.toBe(created.agentMessageId);
          expect(retried.question).toBe('Status?');
        }

        // Workspace ask: done reply cannot be retried, aborted reply can.
        const ws = store.appendWorkspaceAskTurn({ question: 'Overview?', leadProvider: 'claude', leadName: 'Claude Code', now: 200 });
        expect(ws.ok).toBe(true);
        if (ws.ok) {
          store.finishWorkspaceAskMessage(ws.agentMessageId, { status: 'done', text: 'All good.' });
          expect(
            store.retryWorkspaceAskTurn({ messageId: ws.agentMessageId, leadProvider: 'claude', leadName: 'Claude Code', now: 220 }).ok,
          ).toBe(dur.ask_retry_allowed!(true, true, true, false, true, false, false, false));

          const ws2 = store.appendWorkspaceAskTurn({ question: 'Again?', leadProvider: 'claude', leadName: 'Claude Code', now: 230 });
          expect(ws2.ok).toBe(true);
          if (ws2.ok) {
            store.stopWorkspaceAsk({ provider: 'claude', name: 'Claude Code' }, 240);
            const wsRetried = store.retryWorkspaceAskTurn({
              messageId: ws2.agentMessageId,
              leadProvider: 'claude',
              leadName: 'Claude Code',
              now: 250,
            });
            expect(wsRetried.ok).toBe(dur.ask_retry_allowed!(true, true, true, true, true, false, false, false));
            if (wsRetried.ok) expect(wsRetried.agentMessageId).not.toBe(ws2.agentMessageId);
          }
        }
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('cross-checks project auto-advance adjustment auto-apply policy against Bend models (driving real AdjustmentReviews and Store)', async () => {
    const proj = await load('projects');
    const reviewModes = [
      { ts: 'auto' as const, bend: { $: 'ReviewAuto' } },
      { ts: 'manual' as const, bend: { $: 'ReviewManual' } },
    ];
    const kinds = [
      { ts: 'add' as const, bend: { $: 'AdjAdd' } },
      { ts: 'reopen' as const, bend: { $: 'AdjReopen' } },
      { ts: 'purpose' as const, bend: { $: 'AdjPurpose' } },
      { ts: 'message' as const, bend: { $: 'AdjMessage' } },
      { ts: 'goal' as const, bend: { $: 'AdjGoal' } },
      { ts: 'brief' as const, bend: { $: 'AdjBrief' } },
    ];

    // 1. Exhaustive 2 × 2 × 2 = 8 cross-check of shouldAutoApplyAdjustments vs adjustment_auto_applies.
    for (const mode of reviewModes) {
      for (const automatic of [false, true]) {
        for (const initial of [false, true]) {
          expect(shouldAutoApplyAdjustments(mode.ts, automatic, initial)).toBe(
            Boolean(proj.adjustment_auto_applies!(mode.bend, automatic, initial)),
          );
        }
      }
    }

    // 2. Exhaustive 6 × 2 = 12 cross-check of canAutoApplyAdjustmentItem vs adjustment_item_auto_applicable,
    //    and 96-case combined cross-check against auto_apply_item_permitted.
    for (const kind of kinds) {
      for (const purposeByUser of [false, true]) {
        const itemOk = canAutoApplyAdjustmentItem(kind.ts, purposeByUser);
        expect(itemOk).toBe(Boolean(proj.adjustment_item_auto_applicable!(kind.bend, purposeByUser)));
        for (const mode of reviewModes) {
          for (const automatic of [false, true]) {
            for (const initial of [false, true]) {
              expect(shouldAutoApplyAdjustments(mode.ts, automatic, initial) && itemOk).toBe(
                Boolean(proj.auto_apply_item_permitted!(mode.bend, automatic, initial, kind.bend, purposeByUser)),
              );
            }
          }
        }
      }
    }

    // 3. Drive real AdjustmentReviews + Store across review modes (auto/manual) and triggers (activity/request/initial).
    const makeChat = (id: string, title: string, createdAt: number) => ({
      id,
      title,
      createdAt,
      updatedAt: createdAt,
      agents: [],
      settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 4, permission: 'edit' as const, cwd: process.cwd() },
      messages: [],
      agentState: {},
      worktrees: {},
    });
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const scenarios = [
        { id: 'auto-act', review: 'auto' as const, trigger: 'activity' as const, automatic: true, initial: false },
        { id: 'manual-act', review: 'manual' as const, trigger: 'activity' as const, automatic: true, initial: false },
        { id: 'auto-req', review: 'auto' as const, trigger: 'request' as const, automatic: false, initial: false },
        { id: 'auto-init', review: 'auto' as const, trigger: 'initial' as const, automatic: false, initial: true },
      ];
      for (const sc of scenarios) {
        store.createGroup({ id: sc.id, name: sc.id });
        store.setTaskGroup(sc.id, true, 'Original goal', 1, { review: sc.review, brief: '## Original brief' });
        const agentChat = makeChat(`${sc.id}-agent`, 'AgentOwned', 1);
        const userChat = makeChat(`${sc.id}-user`, 'UserOwned', 2);
        store.create(agentChat);
        store.create(userChat);
        store.moveToGroup(agentChat.id, sc.id);
        store.moveToGroup(userChat.id, sc.id);
        store.setTaskPurpose(agentChat.id, 'Old agent remit', 'agent');
        store.setTaskPurpose(userChat.id, 'User remit', 'user');
        const doneCard = store.addTaskCard(sc.id, { title: 'Done card', status: 'done', author: { kind: 'user' } })!;
        const opened: string[] = [];
        const woken: string[] = [];
        const proposedItems = [
          { id: 'i-add', kind: 'add' as const, title: 'Follow-up', purpose: 'Own follow-up', message: 'Start follow-up', reason: 'Add' },
          { id: 'i-reopen', kind: 'reopen' as const, cardId: doneCard.id, title: doneCard.title, reason: 'Reopen' },
          {
            id: 'i-p-agent',
            kind: 'purpose' as const,
            threadId: agentChat.id,
            title: agentChat.title,
            previous: 'Old agent remit',
            purpose: 'Updated agent remit',
            reason: 'Refine agent remit',
          },
          {
            id: 'i-p-user',
            kind: 'purpose' as const,
            threadId: userChat.id,
            title: userChat.title,
            previous: 'User remit',
            purpose: 'Attempt overwrite user remit',
            reason: 'Refine user remit',
          },
          {
            id: 'i-msg',
            kind: 'message' as const,
            threadId: agentChat.id,
            title: agentChat.title,
            message: 'Please finish handoff',
            reason: 'Nudge',
          },
          { id: 'i-goal', kind: 'goal' as const, title: sc.id, previous: 'Original goal', goal: 'Hijacked goal', reason: 'Change goal' },
          {
            id: 'i-brief',
            kind: 'brief' as const,
            title: sc.id,
            previous: '## Original brief',
            brief: '## Hijacked brief',
            reason: 'Change brief',
          },
        ];
        const reviews = new AdjustmentReviews(store, { adjustments: async () => proposedItems } as never, {
          unavailable: () => undefined,
          create: (_gid, threads) => threads.map((th, idx) => makeChat(`${sc.id}-new-${idx}`, th.title, 10 + idx)),
          open: async (_gid, cid) => {
            opened.push(cid);
          },
          wake: (cid) => {
            woken.push(cid);
          },
          projectPermission: () => 'edit',
        });

        if (sc.trigger === 'activity') reviews.activity(sc.id);
        else if (sc.trigger === 'request') reviews.request(sc.id, 'Check board', null, false);
        else reviews.request(sc.id, '', null, true);
        await reviews.settled();

        const bendMode = sc.review === 'auto' ? { $: 'ReviewAuto' } : { $: 'ReviewManual' };
        const expectAuto = Boolean(proj.adjustment_auto_applies!(bendMode, sc.automatic, sc.initial));

        // Goal, brief, and user-owned purpose are NEVER written autonomously under ANY scenario.
        expect(store.getGroup(sc.id)!.task!.goal).toBe('Original goal');
        expect(store.projectBriefText(sc.id)).toBe('## Original brief');
        expect(store.taskThreads(sc.id).find((th) => th.id === userChat.id)?.purpose).toBe('User remit');
        expect(store.taskThreads(sc.id).find((th) => th.id === userChat.id)?.purposeBy).toBe('user');

        // Auto-applicable board/task items apply iff Bend adjustment_auto_applies is true.
        expect(opened.length === 1).toBe(expectAuto);
        expect(woken).toEqual(expectAuto ? [agentChat.id] : []);
        expect(store.taskCard(sc.id, doneCard.id)?.status === 'doing').toBe(expectAuto);
        expect(store.taskThreads(sc.id).find((th) => th.id === agentChat.id)?.purpose === 'Updated agent remit').toBe(expectAuto);

        const remainingKinds = (store.adjustmentPlan(sc.id)?.items ?? []).map((it) => it.kind).sort();
        if (expectAuto) {
          // Only goal, brief, and user-owned purpose remain proposed for user confirmation.
          expect(remainingKinds).toEqual(['brief', 'goal', 'purpose']);
          // Auto-applied message carries lead-adjustment provenance (never user-originated).
          const sent = store.taskMessages(sc.id).find((m) => m.text === 'Please finish handoff');
          expect(sent?.from?.threadId).toBe(ADJUSTMENT_LEAD_SENDER);
          expect(sent?.fromPermission).toBe('edit');
          // Direct reserveAutoAdjustments MUST refuse goal/brief/user-owned purpose.
          const remPlan = store.storedAdjustments(sc.id)!;
          for (const rem of remPlan.items!) {
            expect(() => store.reserveAutoAdjustments(sc.id, remPlan.version, [rem.id], [])).toThrow();
          }
        } else {
          expect(remainingKinds).toEqual(['add', 'brief', 'goal', 'message', 'purpose', 'purpose', 'reopen']);
          // Direct reserveAutoAdjustments MUST also enforce shouldAutoApplyAdjustments() at the store transaction level.
          const blockedPlan = store.storedAdjustments(sc.id)!;
          expect(() => store.reserveAutoAdjustments(sc.id, blockedPlan.version, ['i-reopen'], [])).toThrow();
        }
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks long-term memory Settings UI isolation and scope/kind search filters against Bend features.bend', async () => {
    const feat = await load('features');
    const { hasActiveSearchFilters, matchesKindFilter, matchesScopeFilter, memoryEmptyKind, memoryPanelReducer, shownNotes } =
      await import('../src/web/memory');
    type ScopeFilter = import('../src/web/memory').MemoryScopeFilter;
    type KindFilter = import('../src/web/memory').MemoryKindFilter;
    type PanelState = import('../src/web/memory').MemoryPanelState;
    type PanelAction = import('../src/web/memory').MemoryPanelAction;
    type MemoryNote = import('../src/shared/types').MemoryNote;
    type MemoryKind = import('../src/shared/types').MemoryKind;

    const noteScopes = [
      { cwd: undefined, groupId: undefined, bend: { $: 'MemUiEverywhere' }, addCwd: '' },
      { cwd: '/work/a', groupId: undefined, bend: { $: 'MemUiFolderA' }, addCwd: '/work/a' },
      { cwd: '/work/b', groupId: undefined, bend: { $: 'MemUiFolderB' }, addCwd: '/work/b' },
      { cwd: undefined, groupId: 'g_1', bend: { $: 'MemUiGroupA' }, addCwd: '' },
    ] as const;
    const scopeFilters: { ts: ScopeFilter; bend: { $: string } }[] = [
      { ts: 'all', bend: { $: 'MemFilterScopeAll' } },
      { ts: 'everywhere', bend: { $: 'MemFilterScopeEverywhere' } },
      { ts: 'folder:/work/a', bend: { $: 'MemFilterScopeFolderA' } },
      { ts: 'folder:/work/b', bend: { $: 'MemFilterScopeFolderB' } },
      { ts: 'group:g_1', bend: { $: 'MemFilterScopeGroupA' } },
    ];
    const noteKinds: { ts: MemoryNote['kind']; addKind: MemoryKind | ''; bend: { $: string } }[] = [
      { ts: undefined, addKind: '', bend: { $: 'MemUiKindNone' } },
      { ts: 'fact', addKind: 'fact', bend: { $: 'MemUiKindFact' } },
      { ts: 'preference', addKind: 'preference', bend: { $: 'MemUiKindPref' } },
      { ts: 'decision', addKind: 'decision', bend: { $: 'MemUiKindDec' } },
      { ts: 'temporary', addKind: 'temporary', bend: { $: 'MemUiKindTemp' } },
    ];
    const kindFilters: { ts: KindFilter; bend: { $: string } }[] = [
      { ts: 'all', bend: { $: 'MemFilterKindAll' } },
      { ts: 'none', bend: { $: 'MemFilterKindNone' } },
      { ts: 'fact', bend: { $: 'MemFilterKindFact' } },
      { ts: 'preference', bend: { $: 'MemFilterKindPref' } },
      { ts: 'decision', bend: { $: 'MemFilterKindDec' } },
      { ts: 'temporary', bend: { $: 'MemFilterKindTemp' } },
    ];
    const states: { ts: MemoryNote['state']; bend: { $: string } }[] = [
      { ts: 'active', bend: { $: 'MemUiActive' } },
      { ts: 'pending', bend: { $: 'MemUiPending' } },
      { ts: 'archived', bend: { $: 'MemUiArchived' } },
    ];

    // 1. Exhaustive scope filter matrix (4 × 5 = 20 states).
    for (const sc of noteScopes) {
      for (const sf of scopeFilters) {
        expect(matchesScopeFilter({ cwd: sc.cwd, groupId: sc.groupId }, sf.ts)).toBe(
          Boolean(feat.memory_ui_matches_scope!(sc.bend, sf.bend)),
        );
      }
    }

    // 2. Exhaustive kind filter matrix (5 × 6 = 30 states).
    for (const nk of noteKinds) {
      for (const kf of kindFilters) {
        expect(matchesKindFilter({ kind: nk.ts }, kf.ts)).toBe(Boolean(feat.memory_ui_matches_kind!(nk.bend, kf.bend)));
      }
    }

    // 3. Exhaustive active-filter & empty-kind matrix (2 × 5 × 6 = 60 states).
    for (const hasQuery of [false, true]) {
      for (const sf of scopeFilters) {
        for (const kf of kindFilters) {
          const filter = { query: hasQuery ? 'pnpm' : '   ', scope: sf.ts, kind: kf.ts };
          expect(hasActiveSearchFilters(filter)).toBe(Boolean(feat.memory_ui_has_active_filter!(hasQuery, sf.bend, kf.bend)));
          const bendEmpty = feat.memory_ui_empty_kind!(hasQuery, sf.bend, kf.bend) as { $: string };
          expect(memoryEmptyKind(filter)).toBe(bendEmpty.$ === 'MemUiNoMatch' ? 'no-match' : 'empty');
        }
      }
    }

    // 4. Exhaustive shownNotes cross-check across state × scope × kind × tab × filters × text match.
    for (const ns of states) {
      for (const nsc of noteScopes) {
        for (const nk of noteKinds) {
          const sample: MemoryNote = {
            id: 'm_bend',
            text: 'Uses pnpm for builds',
            ...(nsc.cwd ? { cwd: nsc.cwd } : {}),
            ...(nsc.groupId ? { groupId: nsc.groupId } : {}),
            ...(nk.ts ? { kind: nk.ts } : {}),
            basis: 'user',
            state: ns.ts,
            author: { kind: 'user' },
            createdAt: 1,
            updatedAt: 1,
          };
          for (const tab of states) {
            for (const sf of scopeFilters) {
              for (const kf of kindFilters) {
                for (const textOk of [true, false]) {
                  const query = textOk ? 'pnpm' : 'definitely-absent-token';
                  const actual = shownNotes([sample], tab.ts, { query, scope: sf.ts, kind: kf.ts }).length === 1;
                  const expected = Boolean(feat.memory_ui_note_matches!(ns.bend, nsc.bend, nk.bend, tab.bend, sf.bend, kf.bend, textOk));
                  expect(actual).toBe(expected);
                }
              }
            }
          }
        }
      }
    }

    // 5. Cross-check Add-a-note vs Search/browse isolation reducer across all 8 action kinds.
    const toBendScope = (cwd: string) =>
      cwd === '/work/a' ? { $: 'MemUiFolderA' } : cwd === '/work/b' ? { $: 'MemUiFolderB' } : { $: 'MemUiEverywhere' };
    const toBendKind = (k: MemoryKind | '') => noteKinds.find((x) => x.addKind === k)!.bend;
    const toBendScopeFilter = (s: ScopeFilter) => scopeFilters.find((x) => x.ts === s)!.bend;
    const toBendKindFilter = (k: KindFilter) => kindFilters.find((x) => x.ts === k)!.bend;

    const initialStates: PanelState[] = [
      {
        add: { text: 'Use pnpm', cwd: '/work/a', kind: 'preference' },
        search: { query: 'deploy', scope: 'folder:/work/b', kind: 'decision' },
      },
      {
        add: { text: '', cwd: '', kind: '' },
        search: { query: '', scope: 'all', kind: 'all' },
      },
    ];
    const toBendState = (st: PanelState) => ({
      $: 'MemUiPanelState',
      add: {
        $: 'MemUiAddDraft',
        has_text: Boolean(st.add.text.trim()),
        scope: toBendScope(st.add.cwd),
        kind: toBendKind(st.add.kind),
      },
      search: {
        $: 'MemUiSearchState',
        has_query: Boolean(st.search.query.trim()),
        scope: toBendScopeFilter(st.search.scope),
        kind: toBendKindFilter(st.search.kind),
      },
    });
    const actions: { ts: PanelAction; bend: Record<string, unknown> }[] = [
      { ts: { type: 'set-add-text', text: '' }, bend: { $: 'MemActSetAddText', has_text: false } },
      { ts: { type: 'set-add-text', text: 'Prefer Vitest' }, bend: { $: 'MemActSetAddText', has_text: true } },
      { ts: { type: 'set-add-cwd', cwd: '/work/b' }, bend: { $: 'MemActSetAddScope', scope: { $: 'MemUiFolderB' } } },
      { ts: { type: 'set-add-cwd', cwd: '' }, bend: { $: 'MemActSetAddScope', scope: { $: 'MemUiEverywhere' } } },
      { ts: { type: 'set-add-kind', kind: 'fact' }, bend: { $: 'MemActSetAddKind', kind: { $: 'MemUiKindFact' } } },
      { ts: { type: 'clear-add-after-submit' }, bend: { $: 'MemActClearAddSubmit' } },
      { ts: { type: 'set-search-query', query: '' }, bend: { $: 'MemActSetSearchQuery', has_query: false } },
      { ts: { type: 'set-search-query', query: 'pnpm' }, bend: { $: 'MemActSetSearchQuery', has_query: true } },
      {
        ts: { type: 'set-search-scope', scope: 'everywhere' },
        bend: { $: 'MemActSetSearchScope', scope: { $: 'MemFilterScopeEverywhere' } },
      },
      {
        ts: { type: 'set-search-scope', scope: 'group:g_1' },
        bend: { $: 'MemActSetSearchScope', scope: { $: 'MemFilterScopeGroupA' } },
      },
      {
        ts: { type: 'set-search-scope', scope: 'all' },
        bend: { $: 'MemActSetSearchScope', scope: { $: 'MemFilterScopeAll' } },
      },
      { ts: { type: 'set-search-kind', kind: 'none' }, bend: { $: 'MemActSetSearchKind', kind: { $: 'MemFilterKindNone' } } },
      { ts: { type: 'reset-search' }, bend: { $: 'MemActResetSearch' } },
    ];
    for (const initial of initialStates) {
      for (const act of actions) {
        const nextTs = memoryPanelReducer(initial, act.ts);
        const nextBend = feat.memory_ui_reduce!(toBendState(initial), act.bend) as {
          add: { has_text: boolean; scope: { $: string }; kind: { $: string } };
          search: { has_query: boolean; scope: { $: string }; kind: { $: string } };
        };
        expect(Boolean(nextTs.add.text.trim())).toBe(Boolean(nextBend.add.has_text));
        expect(toBendScope(nextTs.add.cwd).$).toBe(nextBend.add.scope.$);
        expect(toBendKind(nextTs.add.kind).$).toBe(nextBend.add.kind.$);
        expect(Boolean(nextTs.search.query.trim())).toBe(Boolean(nextBend.search.has_query));
        expect(toBendScopeFilter(nextTs.search.scope).$).toBe(nextBend.search.scope.$);
        expect(toBendKindFilter(nextTs.search.kind).$).toBe(nextBend.search.kind.$);
      }
    }
  });

  it('cross-checks Bend project ledger auto-switch promotion and UI Add/Search isolation & category filtering against real Store and src/web/projectLedger.ts', async () => {
    const feat = await load('features');
    const { ledgerPanelReducer, matchesLedgerCategory, hasActiveLedgerFilters, ledgerEmptyKind, shownLedgerEntries } =
      await import('../src/web/projectLedger');
    type LedgerCategory = import('../src/shared/types').LedgerCategory;
    type LedgerState = import('../src/shared/types').LedgerState;
    type LedgerEntry = import('../src/shared/types').ProjectLedgerEntry;
    type CatFilter = import('../src/web/projectLedger').LedgerCategoryFilter;
    type PanelState = import('../src/web/projectLedger').LedgerPanelState;
    type PanelAction = import('../src/web/projectLedger').LedgerPanelAction;

    // 1. Live SQLite Store + Orchestrator.taskReviewChanged() cross-check against `project_ledger_state_on_auto_switch`.
    const states: { ts: LedgerState; bend: Record<string, unknown> }[] = [
      { ts: 'active', bend: { $: 'MemUiActive' } },
      { ts: 'pending', bend: { $: 'MemUiPending' } },
      { ts: 'archived', bend: { $: 'MemUiArchived' } },
    ];
    const tagToState: Record<string, LedgerState> = {
      MemUiActive: 'active',
      MemUiPending: 'pending',
      MemUiArchived: 'archived',
    };
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      const orch = new Orchestrator(store, hub, settings);
      for (const switchToAuto of [true, false]) {
        for (const st of states) {
          const gid = `g_bend_ledger_${switchToAuto ? 'auto' : 'manual'}_${st.ts}`;
          const eid = `pl_${gid}`;
          store.createGroup({ id: gid, name: gid });
          store.setTaskGroup(gid, true, 'Goal', 50, { review: switchToAuto ? 'manual' : 'auto' });
          store.saveProjectLedgerEntry({
            id: eid,
            groupId: gid,
            category: 'constraint',
            text: 'Test entry',
            state: st.ts,
            author: { kind: 'agent', name: 'Claude', provider: 'claude' },
            createdAt: 100,
            updatedAt: 100,
          });
          store.setTaskGroup(gid, true, 'Goal', 50, { review: switchToAuto ? 'auto' : 'manual' });
          orch.taskReviewChanged(gid);
          const actual = store.projectLedgerEntry(eid)!.state;
          const bendNext = feat.project_ledger_state_on_auto_switch!(st.bend, switchToAuto) as { $: string };
          expect(actual, `${st.ts}/auto=${switchToAuto}`).toBe(tagToState[bendNext.$]);
        }
      }
    } finally {
      db.close();
    }

    // 2. Exhaustive category filter cross-check.
    const categories: { ts: LedgerCategory; bend: Record<string, unknown> }[] = [
      { ts: 'constraint', bend: { $: 'LedgerCatConstraint' } },
      { ts: 'decision', bend: { $: 'LedgerCatDecision' } },
      { ts: 'open_question', bend: { $: 'LedgerCatOpenQuestion' } },
      { ts: 'correction', bend: { $: 'LedgerCatCorrection' } },
    ];
    const catFilters: { ts: CatFilter; bend: Record<string, unknown> }[] = [
      { ts: 'all', bend: { $: 'LedgerFilterAll' } },
      { ts: 'constraint', bend: { $: 'LedgerFilterConstraint' } },
      { ts: 'decision', bend: { $: 'LedgerFilterDecision' } },
      { ts: 'open_question', bend: { $: 'LedgerFilterOpenQuestion' } },
      { ts: 'correction', bend: { $: 'LedgerFilterCorrection' } },
    ];

    for (const c of categories) {
      for (const cf of catFilters) {
        expect(matchesLedgerCategory({ category: c.ts }, cf.ts)).toBe(Boolean(feat.ledger_ui_matches_category!(c.bend, cf.bend)));
        for (const textOk of [true, false]) {
          const sample: LedgerEntry = {
            id: 'pl_x',
            groupId: 'g1',
            category: c.ts,
            text: 'alpha sentinel',
            state: 'active',
            author: { kind: 'user' },
            createdAt: 1,
            updatedAt: 1,
          };
          const actual = shownLedgerEntries([sample], { category: cf.ts, query: textOk ? 'alpha' : 'zzz-nomatch' }).length === 1;
          expect(actual).toBe(Boolean(feat.ledger_ui_entry_matches!(c.bend, cf.bend, textOk)));
        }
      }
    }

    // 3. Active filter & empty-state cross-check.
    for (const hasQuery of [false, true]) {
      for (const cf of catFilters) {
        const filter = { query: hasQuery ? 'wal' : '   ', category: cf.ts };
        expect(hasActiveLedgerFilters(filter)).toBe(Boolean(feat.ledger_ui_has_active_filter!(hasQuery, cf.bend)));
        const bendEmpty = feat.ledger_ui_empty_kind!(hasQuery, cf.bend) as { $: string };
        expect(ledgerEmptyKind(filter)).toBe(bendEmpty.$ === 'MemUiNoMatch' ? 'no-match' : 'empty');
      }
    }

    // 4. Add-entry vs Search/filter reducer isolation cross-check across all 6 action kinds.
    const toBendCat = (c: LedgerCategory) => categories.find((x) => x.ts === c)!.bend;
    const toBendCatFilter = (c: CatFilter) => catFilters.find((x) => x.ts === c)!.bend;
    const toBendState = (st: PanelState) => ({
      $: 'LedgerUiPanelState',
      add: {
        $: 'LedgerUiAddDraft',
        has_text: Boolean(st.add.text.trim()),
        category: toBendCat(st.add.category),
      },
      search: {
        $: 'LedgerUiSearchState',
        has_query: Boolean(st.search.query.trim()),
        category: toBendCatFilter(st.search.category),
      },
    });
    const initials: PanelState[] = [
      { add: { text: 'Use WAL', category: 'decision' }, search: { query: 'local', category: 'constraint' } },
      { add: { text: '', category: 'constraint' }, search: { query: '', category: 'all' } },
    ];
    const actions: { ts: PanelAction; bend: Record<string, unknown> }[] = [
      { ts: { type: 'set-add-text', text: '' }, bend: { $: 'LedgerActSetAddText', has_text: false } },
      { ts: { type: 'set-add-text', text: 'Pin Node 24' }, bend: { $: 'LedgerActSetAddText', has_text: true } },
      ...categories.map((c) => ({
        ts: { type: 'set-add-category', category: c.ts } as PanelAction,
        bend: { $: 'LedgerActSetAddCategory', category: c.bend },
      })),
      { ts: { type: 'clear-add-after-submit' }, bend: { $: 'LedgerActClearAddSubmit' } },
      { ts: { type: 'set-search-query', query: '' }, bend: { $: 'LedgerActSetSearchQuery', has_query: false } },
      { ts: { type: 'set-search-query', query: 'node' }, bend: { $: 'LedgerActSetSearchQuery', has_query: true } },
      ...catFilters.map((cf) => ({
        ts: { type: 'set-search-category', category: cf.ts } as PanelAction,
        bend: { $: 'LedgerActSetSearchCategory', category: cf.bend },
      })),
      { ts: { type: 'reset-search' }, bend: { $: 'LedgerActResetSearch' } },
      { ts: { type: 'reset-all' }, bend: { $: 'LedgerActResetAll' } },
    ];
    for (const init of initials) {
      for (const act of actions) {
        const nextTs = ledgerPanelReducer(init, act.ts);
        const nextBend = feat.ledger_ui_reduce!(toBendState(init), act.bend) as {
          add: { has_text: boolean; category: { $: string } };
          search: { has_query: boolean; category: { $: string } };
        };
        expect(Boolean(nextTs.add.text.trim())).toBe(Boolean(nextBend.add.has_text));
        expect(toBendCat(nextTs.add.category).$).toBe(nextBend.add.category.$);
        expect(Boolean(nextTs.search.query.trim())).toBe(Boolean(nextBend.search.has_query));
        expect(toBendCatFilter(nextTs.search.category).$).toBe(nextBend.search.category.$);
      }
    }
  });

  it('cross-checks project sharing invariants against bend/project_share.bend', async () => {
    const ps = await load('project_share');
    const gist = { owner: 'alice', id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' };
    const base = 'https://harnessrelay.app/share/';

    // 1. Viewer link classification & target=_top / target=_blank+noopener policy across all 6 link classes + adversarial inputs.
    const linkCases: Array<{ href: string; bend: { $: string } }> = [
      { href: '', bend: { $: 'InEmpty' } },
      { href: '   ', bend: { $: 'InEmpty' } },
      { href: '#board', bend: { $: 'InHashAnchor' } },
      { href: '  #overview  ', bend: { $: 'InHashAnchor' } },
      { href: 'relay-share-page:task-1.html#msg-abc', bend: { $: 'InValidProjectPage' } },
      { href: 'relay-share-page:index.html', bend: { $: 'InValidProjectPage' } },
      { href: 'relay-share-page:../evil.html', bend: { $: 'InInvalidProjectPage' } },
      { href: 'relay-share-page:index.html#anchor', bend: { $: 'InInvalidProjectPage' } },
      { href: 'relay-share-page:task-0.html', bend: { $: 'InInvalidProjectPage' } },
      { href: 'relay-share-page:task-10000.html', bend: { $: 'InInvalidProjectPage' } },
      { href: 'https://example.com/report', bend: { $: 'InExternalSafe' } },
      { href: '  MAILTO:team@example.com  ', bend: { $: 'InExternalSafe' } },
      { href: 'javascript:alert(1)', bend: { $: 'InUnsafeScheme' } },
      { href: '  JAVASCRIPT:alert(1)', bend: { $: 'InUnsafeScheme' } },
      { href: 'data:text/html,<h1>x</h1>', bend: { $: 'InUnsafeScheme' } },
    ];
    const modeMap: Record<string, string> = {
      'same-page': 'LinkSamePage',
      'same-gist-top': 'LinkSameGistTop',
      'external-blank': 'LinkExternalBlank',
      blocked: 'LinkBlocked',
    };
    for (const tc of linkCases) {
      const bendMode = ps.viewer_link_mode!(tc.bend) as { $: string };
      expect(modeMap[classifyViewerLink(tc.href)], tc.href).toBe(bendMode.$);
      const plan = viewerLinkPlan(tc.href, gist, base);
      const actualTop = Boolean(plan && !plan.blocked && plan.target === '_top');
      const actualBlankNoopener = Boolean(plan && !plan.blocked && plan.target === '_blank' && plan.rel === 'noopener noreferrer');
      expect(actualTop, tc.href).toBe(Boolean(ps.link_uses_top_target!(bendMode)));
      expect(actualBlankNoopener, tc.href).toBe(Boolean(ps.link_uses_blank_noopener!(bendMode)));
    }

    // 2. Upload transport mode (0 subpages -> single-gist; >=1 subpages -> multi-page-git).
    for (const hasSubpages of [false, true]) {
      const bendUpload = ps.project_share_upload_mode!(hasSubpages) as { $: string };
      expect(projectShareUploadMode(hasSubpages ? 2 : 0)).toBe(bendUpload.$ === 'UploadMultiPageGit' ? 'multi-page-git' : 'single-gist');
    }

    // 3. Task shareability (exhaustive 2×2).
    for (const streaming of [false, true]) {
      for (const hasMessages of [false, true]) {
        expect(projectTaskShareable(streaming, hasMessages ? 3 : 0)).toBe(Boolean(ps.project_task_shareable!(streaming, hasMessages)));
      }
    }

    // 4. Share creation gate (exhaustive 2^6 = 64 combinations including task count cap).
    for (const busy of [false, true]) {
      for (const hasContent of [false, true]) {
        for (const selectedStreaming of [false, true]) {
          for (const filesReady of [false, true]) {
            for (const filesOverLimit of [false, true]) {
              for (const tasksOverLimit of [false, true]) {
                expect(projectShareCanCreate({ busy, hasContent, selectedStreaming, filesReady, filesOverLimit, tasksOverLimit })).toBe(
                  Boolean(ps.project_share_can_create!(busy, hasContent, selectedStreaming, filesReady, filesOverLimit, tasksOverLimit)),
                );
              }
            }
          }
        }
      }
    }

    // 5. Ledger & message privacy filters (exhaustive).
    const ledgerStates: Array<{ ts: 'active' | 'pending' | 'archived'; bend: { $: string } }> = [
      { ts: 'active', bend: { $: 'LedgerActive' } },
      { ts: 'pending', bend: { $: 'LedgerPending' } },
      { ts: 'archived', bend: { $: 'LedgerArchived' } },
    ];
    for (const ls of ledgerStates) {
      expect(projectLedgerShareable(ls.ts)).toBe(Boolean(ps.project_ledger_shareable!(ls.bend)));
    }
    for (const held of [false, true]) {
      for (const hasText of [false, true]) {
        expect(projectMessageShareable(held, hasText)).toBe(Boolean(ps.project_message_shareable!(held, hasText)));
      }
    }

    // 6. SVG map label visual-width ellipsis rule across empty, zero-budget, CJK, emoji, and ASCII titles.
    const svgLabelCases: Array<{ label: string; budget: number; nonEmpty: boolean; hasBudget: boolean; exceeds: boolean }> = [
      { label: '', budget: 0, nonEmpty: false, hasBudget: false, exceeds: false },
      { label: '', budget: 0, nonEmpty: false, hasBudget: false, exceeds: true },
      { label: '', budget: 21, nonEmpty: false, hasBudget: true, exceeds: false },
      { label: '', budget: 21, nonEmpty: false, hasBudget: true, exceeds: true },
      { label: '核心', budget: 0, nonEmpty: true, hasBudget: false, exceeds: false },
      { label: '加入主畫面 E2E 驗收、文件更新與 Pages 部署', budget: 0, nonEmpty: true, hasBudget: false, exceeds: true },
      { label: 'Backend API', budget: 21, nonEmpty: true, hasBudget: true, exceeds: false },
      { label: '核心戰鬥', budget: 21, nonEmpty: true, hasBudget: true, exceeds: false },
      { label: '加入主畫面 E2E 驗收、文件更新與 Pages 部署', budget: 21, nonEmpty: true, hasBudget: true, exceeds: true },
      { label: '區網雙人對戰流程、輸入與大廳 QR 介面整合', budget: 21, nonEmpty: true, hasBudget: true, exceeds: true },
      { label: '🚀 Very long English task title that exceeds box width', budget: 21, nonEmpty: true, hasBudget: true, exceeds: true },
    ];
    for (const c of svgLabelCases) {
      expect(clipSvgLabel(c.label, c.budget).endsWith('…')).toBe(Boolean(ps.svg_label_uses_ellipsis!(c.nonEmpty, c.hasBudget, c.exceeds)));
    }
  });

  it('office preview notice, text-action guards, reads-as-page, link/image allowlists, and ZIP gate match bend/features.bend', async () => {
    const features = await load('features');

    // 1. Every rendered Office data kind maps to an explicit notice kind.
    const dataKinds = [
      { ts: 'document' as const, bend: { $: 'OfficeDataDocument' }, noticeTag: 'OfficeNoticeDocument', fmt: 'docx' as const },
      { ts: 'spreadsheet' as const, bend: { $: 'OfficeDataSpreadsheet' }, noticeTag: 'OfficeNoticeSpreadsheet', fmt: 'xlsx' as const },
      { ts: 'presentation' as const, bend: { $: 'OfficeDataPresentation' }, noticeTag: 'OfficeNoticePresentation', fmt: 'pptx' as const },
      { ts: 'embedded-pdf' as const, bend: { $: 'OfficeDataEmbeddedPdf' }, noticeTag: 'OfficeNoticeIworkPdf', fmt: 'pages' as const },
      { ts: 'embedded-image' as const, bend: { $: 'OfficeDataEmbeddedImage' }, noticeTag: 'OfficeNoticeIworkImage', fmt: 'pages' as const },
    ];
    const noticeTagMap: Record<string, string> = {
      document: 'OfficeNoticeDocument',
      spreadsheet: 'OfficeNoticeSpreadsheet',
      presentation: 'OfficeNoticePresentation',
      'iwork-pdf': 'OfficeNoticeIworkPdf',
      'iwork-image': 'OfficeNoticeIworkImage',
    };
    for (const dk of dataKinds) {
      const tsNotice = officeNoticeKind(dk.fmt, dk.ts);
      const bendNotice = features.office_notice_kind!(dk.bend) as { $: string };
      expect(noticeTagMap[tsNotice]).toBe(bendNotice.$);
      expect(bendNotice.$).toBe(dk.noticeTag);
      expect(Boolean(features.office_notice_is_explicit!(bendNotice))).toBe(true);
    }

    // 2. Exhaustive cross-check of office_allows_text_actions and office_copy_allowed (2^8 = 256 cases).
    for (const isOffice of [false, true]) {
      expect(officeAllowsTextActions(isOffice)).toBe(Boolean(features.office_allows_text_actions!(isOffice)));
    }
    for (const editing of [false, true]) {
      for (const pdf of [false, true]) {
        for (const office of [false, true]) {
          for (const failed of [false, true]) {
            for (const isText of [false, true]) {
              for (const truncated of [false, true]) {
                for (const whole of [false, true]) {
                  for (const hasText of [false, true]) {
                    const tsCopy =
                      copyableText(
                        {
                          path: office ? 'memo.rtf' : 'notes.txt',
                          size: hasText ? 10 : 0,
                          mtime: 0,
                          kind: isText ? 'text' : 'binary',
                          ...(isText ? { text: hasText ? '{\\rtf1 hi}' : '' } : {}),
                          ...(truncated ? { truncated: true } : {}),
                          ...(whole ? { whole: true } : {}),
                        },
                        { editing, pdf, office, failed },
                      ) !== undefined;
                    const bendCopy = Boolean(
                      features.office_copy_allowed!(editing, pdf, office, failed, isText, truncated, whole, hasText),
                    );
                    expect(tsCopy).toBe(bendCopy);
                  }
                }
              }
            }
          }
        }
      }
    }

    // 3. Exhaustive cross-check of isFileEditable against office_editable (2^4 = 16 cases).
    for (const pdf of [false, true]) {
      for (const office of [false, true]) {
        for (const failed of [false, true]) {
          for (const canEditPreview of [false, true]) {
            const tsEditable = isFileEditable({ pdf, office, failed, canEditPreview });
            const bendEditable = Boolean(features.office_editable!(pdf, office, failed, canEditPreview));
            expect(tsEditable).toBe(bendEditable);
          }
        }
      }
    }

    // 4. Exhaustive cross-check of previewReadsAsPage against office_reads_as_page (2^4 = 16 cases).
    for (const editing of [false, true]) {
      for (const pdf of [false, true]) {
        for (const office of [false, true]) {
          for (const isMedia of [false, true]) {
            const tsReads = previewReadsAsPage(isMedia ? 'image' : 'binary', { editing, pdf, office });
            const bendReads = Boolean(features.office_reads_as_page!(editing, pdf, office, isMedia));
            expect(tsReads).toBe(bendReads);
          }
        }
      }
    }

    // 4. Hyperlink allowlist parity against office_href_allowed.
    const hrefCases: Array<{ url: string; bend: { $: string } }> = [
      { url: 'http://example.com', bend: { $: 'HrefHttp' } },
      { url: 'https://example.com/doc', bend: { $: 'HrefHttps' } },
      { url: 'mailto:a@example.com', bend: { $: 'HrefMailto' } },
      { url: 'javascript:alert(1)', bend: { $: 'HrefJavascript' } },
      { url: 'data:text/html,hi', bend: { $: 'HrefData' } },
      { url: 'file:///etc/passwd', bend: { $: 'HrefFile' } },
      { url: 'vbscript:msgbox(1)', bend: { $: 'HrefOther' } },
    ];
    for (const hc of hrefCases) {
      expect(safeOfficeHref(hc.url) !== undefined, hc.url).toBe(Boolean(features.office_href_allowed!(hc.bend)));
    }

    // 5. Embedded image allowlist parity against office_image_allowed.
    const imgCases: Array<{ external: boolean; path: string; bend: { $: string } }> = [
      { external: false, path: 'word/media/pic.png', bend: { $: 'ImgRaster' } },
      { external: true, path: 'https://evil.example/pic.png', bend: { $: 'ImgRaster' } },
      { external: false, path: 'word/media/pic.svg', bend: { $: 'ImgSvg' } },
      { external: true, path: 'https://evil.example/pic.svg', bend: { $: 'ImgSvg' } },
      { external: false, path: 'word/media/obj.emf', bend: { $: 'ImgOther' } },
    ];
    for (const ic of imgCases) {
      const tsOk = !ic.external && safeOfficeImageMime(ic.path) !== undefined;
      expect(tsOk).toBe(Boolean(features.office_image_allowed!(ic.external, ic.bend)));
    }

    // 6. ZIP entry safety gate parity against office_zip_entry_allowed (2^3 = 8 cases).
    for (const encrypted of [false, true]) {
      for (const safePath of [false, true]) {
        for (const withinBudget of [false, true]) {
          const pathOk = normalizeZipPath(safePath ? 'word/document.xml' : '../secret.xml') !== null;
          expect(pathOk).toBe(safePath);
          const tsOk = !encrypted && pathOk && withinBudget;
          expect(tsOk).toBe(Boolean(features.office_zip_entry_allowed!(encrypted, safePath, withinBudget)));
        }
      }
    }
  });

  it('cross-project links, shared ledger, and semi-auto Lead relay match bend/projects.bend', async () => {
    const proj = await load('projects');

    // 1. canCreateProjectLink (2^6 = 64 cases)
    for (const sameProject of [false, true]) {
      for (const fromIsProject of [false, true]) {
        for (const toIsProject of [false, true]) {
          for (const alreadyLinked of [false, true]) {
            for (const underLimit of [false, true]) {
              for (const closesDependsCycle of [false, true]) {
                const ts = canCreateProjectLink({
                  sameProject,
                  fromIsProject,
                  toIsProject,
                  alreadyLinked,
                  underLimit,
                  closesDependsCycle,
                });
                const bend = Boolean(
                  proj.can_create_project_link!(sameProject, fromIsProject, toIsProject, alreadyLinked, underLimit, closesDependsCycle),
                );
                expect(ts).toBe(bend);
              }
            }
          }
        }
      }
    }

    // 2. ledgerEntryExternallyVisible (3 * 2 = 6 cases)
    const ledgerStates = [
      ['active', { $: 'LvActive' }],
      ['pending', { $: 'LvPending' }],
      ['archived', { $: 'LvArchived' }],
    ] as const;
    for (const [state, bState] of ledgerStates) {
      for (const shared of [false, true]) {
        expect(ledgerEntryExternallyVisible(state, shared)).toBe(Boolean(proj.ledger_entry_externally_visible!(bState, shared)));
      }
    }

    // 3. crossProjectLinkAllowsIntent (3 * 3 * 3 * 4 = 108 cases)
    const rels = [
      ['depends-on', { $: 'RelDependsOn' }],
      ['peer', { $: 'RelPeer' }],
      ['reference', { $: 'RelReference' }],
    ] as const;
    const dirs = [
      ['outgoing', { $: 'DirOutgoing' }],
      ['incoming', { $: 'DirIncoming' }],
      ['peer', { $: 'DirPeer' }],
    ] as const;
    const intents = [
      ['question', { $: 'XpQuestion' }],
      ['notice', { $: 'XpNotice' }],
      ['request', { $: 'XpRequest' }],
    ] as const;
    const origins = [
      ['user', { $: 'XpUser' }],
      ['lead', { $: 'XpLead' }],
      ['task', { $: 'XpTask' }],
      ['system', { $: 'XpSystem' }],
    ] as const;
    for (const [rel, bRel] of rels) {
      for (const [dir, bDir] of dirs) {
        for (const [intent, bIntent] of intents) {
          for (const [origin, bOrigin] of origins) {
            expect(crossProjectLinkAllowsIntent(rel, dir, intent, origin)).toBe(
              Boolean(proj.cross_project_link_allows_intent!(bRel, bDir, bIntent, bOrigin)),
            );
          }
        }
      }
    }

    // 4. crossProjectPermissionBlocked (3 * 3 * 3 = 27 cases)
    const perms = [
      ['read-only', { $: 'ReadOnly' }],
      ['edit', { $: 'Edit' }],
      ['full', { $: 'Full' }],
    ] as const;
    for (const [intent, bIntent] of intents) {
      for (const [fp, bFp] of perms) {
        for (const [tp, bTp] of perms) {
          expect(crossProjectPermissionBlocked(intent, fp, tp)).toBe(Boolean(proj.cross_project_permission_blocked!(bIntent, bFp, bTp)));
        }
      }
    }

    // 5. crossProjectSendDisposition (exhaustive over all combinations)
    const reviews = [
      ['auto', { $: 'ReviewAuto' }],
      ['manual', { $: 'ReviewManual' }],
    ] as const;
    const sendMap: Record<string, string> = {
      XpReject: 'reject',
      XpHold: 'hold',
      XpHandBack: 'hand_back',
      XpSkip: 'skip',
      XpSend: 'send',
    };
    for (const hasLink of [false, true]) {
      for (const intentAllowed of [false, true]) {
        for (const [origin, bOrigin] of origins) {
          for (const [intent, bIntent] of intents) {
            for (const [senderReview, bRev] of reviews) {
              for (const hopExceeded of [false, true]) {
                for (const closesCycle of [false, true]) {
                  for (const permissionBlocked of [false, true]) {
                    for (const inCooldown of [false, true]) {
                      const ts = crossProjectSendDisposition({
                        hasLink,
                        intentAllowed,
                        origin,
                        intent,
                        senderReview,
                        hopExceeded,
                        closesCycle,
                        permissionBlocked,
                        inCooldown,
                      });
                      const raw = proj.cross_project_send_disposition!(
                        hasLink,
                        intentAllowed,
                        bOrigin,
                        bIntent,
                        bRev,
                        hopExceeded,
                        closesCycle,
                        permissionBlocked,
                        inCooldown,
                      ) as { $: string };
                      expect(ts).toBe(sendMap[raw.$]);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    // 6. crossProjectTargetAction (3 * 2 * 2 * 2 = 24 cases)
    const targetMap: Record<string, string> = {
      XpAutoAnswer: 'auto_answer',
      XpDeliverOnly: 'deliver_only',
      XpProposeAdjustment: 'propose_adjustment',
      XpTargetHandBack: 'hand_back',
    };
    for (const [intent, bIntent] of intents) {
      for (const hopExceeded of [false, true]) {
        for (const closesCycle of [false, true]) {
          for (const leadPaused of [false, true]) {
            const ts = crossProjectTargetAction({ intent, hopExceeded, closesCycle, leadPaused });
            const raw = proj.cross_project_target_action!(bIntent, hopExceeded, closesCycle, leadPaused) as { $: string };
            expect(ts).toBe(targetMap[raw.$]);
          }
        }
      }
    }

    // 7. Semi-auto invariants: crossProjectRequestAutoApplies & crossProjectAdjustmentRelayAutoApplies
    for (const [rev, bRev] of reviews) {
      expect(crossProjectRequestAutoApplies(rev)).toBe(Boolean(proj.cross_project_request_auto_applies!(bRev)));
      expect(crossProjectRequestAutoApplies(rev)).toBe(false);
    }
    for (const [intent, bIntent] of intents) {
      expect(crossProjectAdjustmentRelayAutoApplies(intent)).toBe(Boolean(proj.cross_project_adjustment_relay_auto_applies!(bIntent)));
    }

    // 8. Global Cross-Project Map interactive canvas, zoom/density, fullscreen details, and Escape invariants.
    for (const expanded of [false, true]) {
      for (const narrow of [false, true]) {
        expect(xpMapUsesGraphCanvas(expanded, narrow)).toBe(Boolean(proj.xp_map_uses_graph_canvas!(expanded, narrow)));
      }
    }
    for (const density of ['compact', 'detailed'] as readonly ProjectsMapDensity[]) {
      for (const zoom of [0.5, XP_MAP_ZOOM.semanticCompact, 0.75, 1.0, 1.35]) {
        const semantic = zoom <= XP_MAP_ZOOM.semanticCompact;
        expect(xpMapEffectiveCompact(density, zoom)).toBe(Boolean(proj.xp_map_effective_compact!(density === 'compact', semantic)));
      }
    }
    const detailsTag: Record<ReturnType<typeof xpMapFullscreenDetailsMode>, string> = {
      hidden: 'XpDetailsHidden',
      'side-by-side': 'XpDetailsSideBySide',
      'modal-sheet': 'XpDetailsModalSheet',
    };
    for (const expanded of [false, true]) {
      for (const narrow of [false, true]) {
        for (const hasSelected of [false, true]) {
          const ts = xpMapFullscreenDetailsMode(expanded, narrow, hasSelected);
          const bend = proj.xp_map_fullscreen_details_mode!(expanded, narrow, hasSelected) as { $: string };
          expect(detailsTag[ts]).toBe(bend.$);
        }
      }
    }
    const escTag: Record<ReturnType<typeof xpMapFullscreenEscapeAction>, string> = {
      'close-details': 'XpEscCloseDetails',
      'close-fullscreen': 'XpEscCloseFullscreen',
    };
    for (const narrow of [false, true]) {
      for (const hasSelected of [false, true]) {
        const ts = xpMapFullscreenEscapeAction(narrow, hasSelected);
        const bend = proj.xp_map_fullscreen_escape!(narrow, hasSelected) as { $: string };
        expect(escTag[ts]).toBe(bend.$);
      }
    }

    // 9. Ask-the-Project suggested cross-project relay dispatch gate (`ask_relay_dispatches`).
    for (const userConfirmed of [false, true]) {
      for (const targetLinked of [false, true]) {
        for (const hasMessage of [false, true]) {
          expect(askRelayDispatches(userConfirmed, targetLinked, hasMessage)).toBe(
            Boolean(proj.ask_relay_dispatches!(userConfirmed, targetLinked, hasMessage)),
          );
        }
      }
    }
  });

  it('sidebar pinning and drag-and-drop reordering match Bend 2 model exhaustively', async () => {
    const features = await load('features');
    // 1. Pin effect parity (2^2 = 4 cases).
    const pinEffectTag: Record<ReturnType<typeof sidebarPinEffect>, string> = {
      noop: 'PinNoop',
      'prepend-top': 'PinPrependTop',
      clear: 'PinClear',
    };
    for (const alreadyPinned of [false, true]) {
      for (const pinOn of [false, true]) {
        const ts = sidebarPinEffect(alreadyPinned, pinOn);
        const bend = features.sidebar_pin_effect!(alreadyPinned, pinOn) as { $: string };
        expect(pinEffectTag[ts]).toBe(bend.$);
      }
    }

    // 2. Reorder item admission gate parity (2^2 = 4 cases) + real applyReorder check.
    for (const inScope of [false, true]) {
      for (const seen of [false, true]) {
        const ts = sidebarReorderAcceptsItem(inScope, seen);
        const bend = Boolean(features.sidebar_reorder_accepts_item!(inScope, seen));
        expect(ts).toBe(bend);
      }
    }
    expect(applyReorder(['a', 'b'], ['outsider', 'b', 'b', 'a'])).toEqual(['b', 'a']);

    // 3. Move across groups resets sort_order parity (2 cases).
    for (const changedGroup of [false, true]) {
      expect(sidebarMoveResetsSortOrder(changedGroup)).toBe(Boolean(features.sidebar_move_resets_sort_order!(changedGroup)));
    }

    // 4. Accessible step-move gate parity (2^2 * 2 = 8 cases).
    const stepCases: Array<{ hasPrev: boolean; hasNext: boolean; index: number; length: number }> = [
      { hasPrev: false, hasNext: false, index: 0, length: 1 },
      { hasPrev: false, hasNext: true, index: 0, length: 2 },
      { hasPrev: true, hasNext: false, index: 1, length: 2 },
      { hasPrev: true, hasNext: true, index: 1, length: 3 },
    ];
    const dirBend: Record<SidebarStepDirection, { $: string }> = {
      up: { $: 'StepUp' },
      down: { $: 'StepDown' },
    };
    for (const sc of stepCases) {
      for (const dir of ['up', 'down'] as const) {
        const ts = sidebarCanStepMove(sc.index, sc.length, dir);
        const bend = Boolean(features.sidebar_can_step_move!(sc.hasPrev, sc.hasNext, dirBend[dir]));
        expect(ts).toBe(bend);
      }
    }

    // 5. Exhaustive drag-and-drop scope isolation & project boundary gate (5 * 4 * 2 * 2 = 80 cases).
    const drags: Array<{ ts: SidebarDragKind; bend: { $: string } }> = [
      { ts: 'pinned-conv', bend: { $: 'DragPinnedConv' } },
      { ts: 'pinned-group', bend: { $: 'DragPinnedGroup' } },
      { ts: 'project', bend: { $: 'DragProject' } },
      { ts: 'group', bend: { $: 'DragGroup' } },
      { ts: 'conversation', bend: { $: 'DragConv' } },
    ];
    const zones: Array<{ ts: SidebarDropZone; bend: { $: string } }> = [
      { ts: 'pinned', bend: { $: 'ZonePinned' } },
      { ts: 'projects', bend: { $: 'ZoneProjects' } },
      { ts: 'groups', bend: { $: 'ZoneGroups' } },
      { ts: 'chats', bend: { $: 'ZoneChats' } },
    ];
    const outcomeTag: Record<ReturnType<typeof sidebarDropAction>, string> = {
      ignore: 'DropIgnore',
      'reorder-pinned': 'DropReorderPinned',
      'reorder-projects': 'DropReorderProjects',
      'reorder-groups': 'DropReorderGroups',
      'reorder-conversations': 'DropReorderConvs',
      'move-group': 'DropMoveGroup',
      'confirm-project-move': 'DropConfirmProjectMove',
    };
    for (const d of drags) {
      for (const z of zones) {
        for (const sameSection of [false, true]) {
          for (const involvesProject of [false, true]) {
            const ts = sidebarDropAction(d.ts, z.ts, sameSection, involvesProject);
            const bend = features.sidebar_drop_action!(d.bend, z.bend, sameSection, involvesProject) as { $: string };
            expect(outcomeTag[ts], `${d.ts} -> ${z.ts} same=${sameSection} proj=${involvesProject}`).toBe(bend.$);
          }
        }
      }
    }
  });

  it('cross-checks cloud AI member company-prefix display names and short @mention handles against bend/features.bend', async () => {
    const features = await load('features');
    const companies = Object.values(PROVIDER_COMPANY);
    const allProviders: Provider[] = [...PROVIDERS, 'acp:qwen-code', 'acp:minimax'];
    const customList = [
      { id: 'qwen-code', name: 'Qwen Code' },
      { id: 'minimax', name: 'MiniMax Agent' },
    ];
    expect(CLOUD_PROVIDERS).toHaveLength(6);
    expect(CLOUD_PROVIDERS.length + OPEN_PROVIDERS.length).toBe(PROVIDERS.length);

    for (const p of allProviders) {
      const kind = isCloudProvider(p) ? { $: 'ProviderCloud' } : isOpenProvider(p) ? { $: 'ProviderOpen' } : { $: 'ProviderCustomAcp' };
      const bendHasPrefix = Boolean(features.provider_has_company_prefix!(kind));
      const tsHasPrefix = providerHasCompanyPrefix(p);
      expect(tsHasPrefix, `providerHasCompanyPrefix(${p})`).toBe(bendHasPrefix);

      const label = providerLabel(p, customList);
      if (isCloudProvider(p)) {
        expect(label.startsWith(`${PROVIDER_COMPANY[p]} `), `${p} label=${label}`).toBe(true);
      } else {
        for (const c of companies) {
          expect(label.startsWith(`${c} `), `non-cloud ${p} label=${label}`).toBe(false);
        }
      }

      const handle = providerShortName(p, customList);
      const handleHasCompanyPrefix = companies.some((c) => handle === c || handle.startsWith(`${c} `));
      const bendHandleHasPrefix = Boolean(features.short_handle_has_company_prefix!(kind));
      expect(handleHasCompanyPrefix, `short handle for ${p}: ${handle}`).toBe(bendHandleHasPrefix);
      if (isCloudProvider(p)) {
        expect(handle).toBe(PROVIDER_SHORT_NAME[p]);
        expect(PROVIDER_LABEL[p]).toContain(handle);
      }
    }
  });

  it('cross-checks default Relay browser access, user-applied kit counting, and 2-step first-run onboarding against bend/features.bend', async () => {
    const features = await load('features');
    // 1. Exhaustive check of `relay_group_effective_access` driven against BOTH pure `resolveRelayGroupProviders()` AND real `ToolLibrary`.
    const groups: Array<{ group: 'browser' | 'mail'; kindTag: string }> = [
      { group: 'browser', kindTag: 'RGDefaultEnabled' },
      { group: 'mail', kindTag: 'RGOptIn' },
    ];
    const storedStates = ['unset', 'empty', 'explicit'] as const;
    const storedTag: Record<(typeof storedStates)[number], string> = {
      unset: 'RSUnset',
      empty: 'RSExplicitEmpty',
      explicit: 'RSExplicitList',
    };
    const allWithCustom = [...PROVIDERS, 'acp:demo' as const];
    for (const { group, kindTag } of groups) {
      expect(isDefaultEnabledRelayGroup(group)).toBe(group === 'browser');
      for (const st of storedStates) {
        for (const onDemand of [false, true]) {
          const stored = st === 'unset' ? undefined : st === 'empty' ? { [group]: [] } : { [group]: ['claude' as const] };
          const onDemandList = onDemand ? [group] : [];
          const resolved = resolveRelayGroupProviders(group, stored, onDemandList, allWithCustom, (l) =>
            l.filter((x): x is (typeof allWithCustom)[number] => allWithCustom.includes(x as never)),
          );
          const tsTag = resolved.length === 0 ? 'RENone' : resolved.length === allWithCustom.length ? 'REAllMembers' : 'REExplicit';
          const bend = features.relay_group_effective_access!({ $: kindTag }, { $: storedTag[st] }, onDemand) as { $: string };
          expect(tsTag, `pure ${group} ${st} onDemand=${onDemand}`).toBe(bend.$);

          // Drive real `ToolLibrary` backed by SQLite so persisted defaults & overrides match the formal model.
          const db = openDatabase(':memory:');
          try {
            if (st !== 'unset' || onDemand) {
              db.prepare("INSERT INTO app_settings (key, value) VALUES ('tool_library', ?)").run(
                JSON.stringify({
                  mcpServers: [],
                  skills: [],
                  memory: { all: '' },
                  relayTools: stored ?? {},
                  ...(onDemand ? { onDemandRelay: [group] } : {}),
                }),
              );
            }
            const lib = new ToolLibrary(db, undefined, undefined, () => ['acp:demo']);
            const libProviders = lib.relayProviders(group);
            const libTag =
              libProviders.length === 0 ? 'RENone' : libProviders.length === allWithCustom.length ? 'REAllMembers' : 'REExplicit';
            expect(libTag, `ToolLibrary ${group} ${st} onDemand=${onDemand}`).toBe(bend.$);
          } finally {
            db.close();
          }
        }
      }
    }

    // 2. Exhaustive check of `rec_counts_as_user_applied` against `countsAsUserAppliedRecommendation()`.
    for (const applied of [false, true]) {
      for (const isDefault of [false, true]) {
        const status = applied ? ('always' as const) : ('not-applied' as const);
        const item = isDefault ? { kind: 'relay' as const, group: 'browser' as const, status } : { kind: 'skill' as const, status };
        const ts = countsAsUserAppliedRecommendation(item);
        const bend = Boolean(features.rec_counts_as_user_applied!(applied, isDefault));
        expect(ts, `applied=${applied} default=${isDefault}`).toBe(bend);
      }
    }

    // 3. Exhaustive check of `first_run_steps_shown` against `shouldShowFirstRunSteps()`.
    for (const hasConversations of [false, true]) {
      for (const hasBase of [false, true]) {
        const guide = hasBase ? parseGuide('89', null) : null;
        const ts = shouldShowFirstRunSteps(guide, hasConversations);
        const bend = Boolean(features.first_run_steps_shown!(hasConversations, hasBase));
        expect(ts, `hasConv=${hasConversations} hasBase=${hasBase}`).toBe(bend);
      }
    }
  });

  it('cross-checks HTTPS Home Screen session restore and persistent 2-step Tailscale setup against security.bend', async () => {
    const sec = await load('security');
    const bools = [false, true];

    // 1. https_session_restore_allowed vs httpsSessionRestoreAllowed() across all 2^7 = 128 states.
    for (const isHttps of bools) {
      for (const isLoopbackHost of bools) {
        for (const hostAllowed of bools) {
          for (const originExactMatch of bools) {
            for (const secFetchSiteOk of bools) {
              for (const hasValidHostCookie of bools) {
                for (const withinRateLimit of bools) {
                  const bendAllowed = Boolean(
                    sec.https_session_restore_allowed!(
                      isHttps,
                      isLoopbackHost,
                      hostAllowed,
                      originExactMatch,
                      secFetchSiteOk,
                      hasValidHostCookie,
                      withinRateLimit,
                    ),
                  );
                  const tsAllowed = httpsSessionRestoreAllowed({
                    isHttps,
                    isLoopbackHost,
                    hostAllowed,
                    originExactMatch,
                    secFetchSiteOk,
                    hasValidHostCookie,
                    withinRateLimit,
                  });
                  expect(
                    tsAllowed,
                    JSON.stringify({
                      isHttps,
                      isLoopbackHost,
                      hostAllowed,
                      originExactMatch,
                      secFetchSiteOk,
                      hasValidHostCookie,
                      withinRateLimit,
                    }),
                  ).toBe(bendAllowed);
                }
              }
            }
          }
        }
      }
    }

    // 2. Real POST /api/auth/restore HTTP handler parity against security.bend.
    const restoreDb = openDatabase(':memory:');
    try {
      const store = new Store(restoreDb);
      const settings = new SettingsStore(restoreDb);
      const hub = new Hub();
      const orch = new Orchestrator(store, hub, settings);
      const auth = new AuthStore(restoreDb);
      const host = 'phone-box.tail1234.ts.net';
      const app = createApp({
        auth,
        store,
        settings,
        hub,
        orchestrator: orch,
        providers: new ProviderService(settings),
        extraHosts: [host],
      });
      const { code } = auth.createCode(60_000);
      const claimed = auth.redeem(code, 'Safari · iPhone')!;
      const validCookie = `__Host-relay_session=${claimed.cookie}`;

      // Valid HTTPS same-origin restore succeeds (matches Bend True).
      expect(Boolean(sec.https_session_restore_allowed!(true, false, true, true, true, true, true))).toBe(true);
      const okRes = await app.request('http://127.0.0.1:8787/api/auth/restore', {
        method: 'POST',
        headers: {
          Host: host,
          Origin: `https://${host}`,
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
          'Sec-Fetch-Site': 'same-origin',
          Cookie: validCookie,
        },
        body: '{}',
      });
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as { key?: string };
      expect(typeof okBody.key).toBe('string');

      // Plain HTTP, missing Origin, loopback, wrong-port origin, cross-site Sec-Fetch-Site, and invalid cookie all fail (matches Bend False).
      const deniedCases: Array<{
        name: string;
        headers: Record<string, string>;
        args: [boolean, boolean, boolean, boolean, boolean, boolean, boolean];
      }> = [
        {
          name: 'plain-http',
          headers: { Host: host, Origin: `http://${host}`, 'Content-Type': 'application/json', Cookie: validCookie },
          args: [false, false, true, false, true, true, true],
        },
        {
          name: 'missing-origin',
          headers: {
            Host: host,
            'Content-Type': 'application/json',
            'X-Forwarded-Proto': 'https',
            'Sec-Fetch-Site': 'same-origin',
            Cookie: validCookie,
          },
          args: [true, false, true, false, true, true, true],
        },
        {
          name: 'loopback',
          headers: {
            Host: '127.0.0.1:8787',
            Origin: 'https://127.0.0.1:8787',
            'Content-Type': 'application/json',
            'X-Forwarded-Proto': 'https',
            Cookie: validCookie,
          },
          args: [true, true, true, true, true, true, true],
        },
        {
          name: 'different-port-origin',
          headers: {
            Host: host,
            Origin: `https://${host}:9999`,
            'Content-Type': 'application/json',
            'X-Forwarded-Proto': 'https',
            Cookie: validCookie,
          },
          args: [true, false, true, false, true, true, true],
        },
        {
          name: 'cross-site-fetch',
          headers: {
            Host: host,
            Origin: `https://${host}`,
            'Content-Type': 'application/json',
            'X-Forwarded-Proto': 'https',
            'Sec-Fetch-Site': 'cross-site',
            Cookie: validCookie,
          },
          args: [true, false, true, true, false, true, true],
        },
        {
          name: 'invalid-cookie',
          headers: {
            Host: host,
            Origin: `https://${host}`,
            'Content-Type': 'application/json',
            'X-Forwarded-Proto': 'https',
            'Sec-Fetch-Site': 'same-origin',
            Cookie: '__Host-relay_session=bogus',
          },
          args: [true, false, true, true, true, false, true],
        },
      ];
      for (const tc of deniedCases) {
        expect(Boolean(sec.https_session_restore_allowed!(...tc.args)), tc.name).toBe(false);
        const r = await app.request('http://127.0.0.1:8787/api/auth/restore', {
          method: 'POST',
          headers: tc.headers,
          body: '{}',
        });
        expect(r.status, tc.name).toBeGreaterThanOrEqual(400);
      }
    } finally {
      restoreDb.close();
    }

    // 3. tailscale_persistent_plan vs persistentSharePlan() across all 2^3 = 8 cases.
    const planTag: Record<ReturnType<typeof persistentSharePlan>['kind'], string> = {
      shared: 'TsPlanShared',
      share: 'TsPlanShare',
      'ports-taken': 'TsPlanPortsTaken',
      unknown: 'TsPlanUnknown',
    };
    const allPortsBusy = {
      TCP: { '443': { HTTP: true }, '8443': { HTTP: true }, '10000': { HTTP: true } },
    };
    const persistentBg = {
      TCP: { '443': { HTTPS: true } },
      Web: { 'my-mac.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } },
    };
    const foregroundOnly = {
      Foreground: {
        s1: {
          TCP: { '443': { HTTPS: true } },
          Web: { 'my-mac.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } },
        },
      },
    };
    const foregroundAllTaken = {
      TCP: { '8443': { HTTP: true }, '10000': { HTTP: true } },
      Foreground: {
        s1: {
          TCP: { '443': { HTTPS: true } },
          Web: { 'my-mac.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } },
        },
      },
    };
    for (const statusReadable of bools) {
      for (const hasPersistentShare of bools) {
        for (const hasFreeHttpsPort of bools) {
          const bendPlan = (sec.tailscale_persistent_plan!(statusReadable, hasPersistentShare, hasFreeHttpsPort) as { $: string }).$;
          const statusJson = !statusReadable
            ? 'not json {'
            : hasPersistentShare
              ? JSON.stringify(persistentBg)
              : hasFreeHttpsPort
                ? JSON.stringify(foregroundOnly)
                : JSON.stringify(allPortsBusy);
          const tsPlan = persistentSharePlan(statusJson, 8787);
          expect(planTag[tsPlan.kind], JSON.stringify({ statusReadable, hasPersistentShare, hasFreeHttpsPort })).toBe(bendPlan);
        }
      }
    }
    expect(persistentSharePlan(JSON.stringify(foregroundAllTaken), 8787)).toEqual({ kind: 'ports-taken' });

    // 4. tailscale_setup_ready vs isTailscaleSetupReady() across all 2^4 = 16 states.
    for (const installed of bools) {
      for (const running of bools) {
        for (const persistent of bools) {
          for (const hostAllowed of bools) {
            const bendReady = Boolean(sec.tailscale_setup_ready!(installed, running, persistent, hostAllowed));
            const tsReady = isTailscaleSetupReady({ installed, running, persistent, hostAllowed });
            expect(tsReady, JSON.stringify({ installed, running, persistent, hostAllowed })).toBe(bendReady);
          }
        }
      }
    }

    // 5a. local_chrome_cdp_url_allowed vs localChromeCdpUrlAllowed() AND parseLocalCdpUrl() across all 2^5 = 32 states.
    const relayTestPort = 8787;
    for (const isHttp of bools) {
      for (const isLoopbackHost of bools) {
        for (const hasValidPort of bools) {
          for (const isRelayPort of bools) {
            for (const hasCredentialsOrExtra of bools) {
              const bendOk = Boolean(
                sec.local_chrome_cdp_url_allowed!(isHttp, isLoopbackHost, hasValidPort, isRelayPort, hasCredentialsOrExtra),
              );
              const tsOk = localChromeCdpUrlAllowed({
                isHttp,
                isLoopbackHost,
                hasValidPort,
                isRelayPort,
                hasCredentialsOrExtra,
              });
              expect(tsOk, JSON.stringify({ isHttp, isLoopbackHost, hasValidPort, isRelayPort, hasCredentialsOrExtra })).toBe(bendOk);
              // Construct a representative real URL when (hasValidPort || !isRelayPort) is realizable.
              if (hasValidPort || !isRelayPort) {
                const scheme = isHttp ? 'http' : 'https';
                const creds = hasCredentialsOrExtra ? 'user:pass@' : '';
                const host = isLoopbackHost ? '127.0.0.1' : 'example.com';
                const portPart = hasValidPort ? `:${isRelayPort ? relayTestPort : 9222}` : '';
                const parsed = parseLocalCdpUrl(`${scheme}://${creds}${host}${portPart}`, [relayTestPort]);
                expect('url' in parsed, `parseLocalCdpUrl ${scheme}://${creds}${host}${portPart}`).toBe(bendOk);
              }
            }
          }
        }
      }
    }

    // 5b. local_chrome_turn_allowed vs localChromeTurnAllowed() AND real ToolLibrary.localChromeForTurn() across all 2^9 = 512 states.
    const db = openDatabase(':memory:');
    try {
      const lib = new ToolLibrary(db);
      for (const enabled of bools) {
        lib.update({ localChrome: enabled });
        for (const modeConfigOk of bools) {
          if (modeConfigOk) {
            lib.localChromeRelayPorts = () => [8787];
            lib.update({ localChromeMode: 'cdp', localChromeCdpUrl: 'http://127.0.0.1:9222' });
          } else {
            // Simulate a previously saved CDP URL whose port later collided with Harness Relay's own port.
            lib.localChromeRelayPorts = () => [];
            lib.update({ localChromeMode: 'cdp', localChromeCdpUrl: 'http://127.0.0.1:8787' });
            lib.localChromeRelayPorts = () => [8787];
          }
          for (const hasBrowserAccess of bools) {
            for (const unattended of bools) {
              for (const desktopAvailable of bools) {
                for (const npxAvailable of bools) {
                  lib.localChromeProbe = () => ({ desktopAvailable, npxAvailable, chromeAvailable: true });
                  lib.localChromeNpx = () => (npxAvailable ? '/usr/bin/npx' : undefined);
                  for (const cliSupportsStdioMcp of bools) {
                    for (const sandboxedMcp of bools) {
                      // Pick a real provider matching (cliSupportsStdioMcp, sandboxedMcp) when one exists:
                      // (false, false) => copilot; (true, false) => claude; (true, true) => grok.
                      const realProvider = !cliSupportsStdioMcp ? 'copilot' : sandboxedMcp ? 'grok' : 'claude';
                      for (const isFullAccess of bools) {
                        const bendAllowed = Boolean(
                          sec.local_chrome_turn_allowed!(
                            enabled,
                            hasBrowserAccess,
                            unattended,
                            desktopAvailable,
                            npxAvailable,
                            cliSupportsStdioMcp,
                            sandboxedMcp,
                            isFullAccess,
                            modeConfigOk,
                          ),
                        );
                        const tsAllowed = localChromeTurnAllowed({
                          enabled,
                          hasBrowserAccess,
                          unattended,
                          desktopAvailable,
                          npxAvailable,
                          cliSupportsStdioMcp,
                          sandboxedMcp,
                          isFullAccess,
                          modeConfigOk,
                        });
                        expect(
                          tsAllowed,
                          JSON.stringify({
                            enabled,
                            hasBrowserAccess,
                            unattended,
                            desktopAvailable,
                            npxAvailable,
                            cliSupportsStdioMcp,
                            sandboxedMcp,
                            isFullAccess,
                            modeConfigOk,
                          }),
                        ).toBe(bendAllowed);
                        if (
                          cliSupportsLocalChromeMcp(realProvider) === cliSupportsStdioMcp &&
                          isGatewaySandboxedMcp(realProvider) === sandboxedMcp
                        ) {
                          const spec = lib.localChromeForTurn({
                            provider: realProvider,
                            hasBrowserAccess,
                            unattended,
                            permission: isFullAccess ? 'full' : 'edit',
                            existingMcpNames: [],
                          });
                          expect(Boolean(spec), `real ToolLibrary (${realProvider}, modeConfigOk=${modeConfigOk})`).toBe(bendAllowed);
                          if (spec) {
                            expect(spec.args).toContain('--browserUrl');
                            expect(spec.args).toContain('http://127.0.0.1:9222');
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    } finally {
      db.close();
    }

    // 6. browser_back_action vs browserBackAction() across all history/verdict states.
    const backTag: Record<ReturnType<typeof browserBackAction>, string> = {
      refuse: 'BackRefuse',
      ask: 'BackAskViaGoTo',
      history: 'BackHistoryEntry',
    };
    const verdicts: (NavigationVerdict | undefined)[] = ['allow', 'ask', 'block', 'moved', 'mixed', undefined];
    for (const hasPrevWebEntry of bools) {
      for (const verdict of verdicts) {
        const isBlockedOrMovedOrMixed = verdict === 'block' || verdict === 'moved' || verdict === 'mixed';
        const needsAsk = verdict === 'ask';
        const bendTag = (sec.browser_back_action!(hasPrevWebEntry, isBlockedOrMovedOrMixed, needsAsk) as { $: string }).$;
        const tsAction = browserBackAction(hasPrevWebEntry, verdict);
        expect(backTag[tsAction], JSON.stringify({ hasPrevWebEntry, verdict })).toBe(bendTag);
      }
    }

    // 7a. tool_request_allowed vs toolRequestAllowed() across all 2^5 = 32 states.
    for (const isUnattended of bools) {
      for (const isAttached of bools) {
        for (const isUnavailable of bools) {
          for (const isNeedsFullAccess of bools) {
            for (const alreadyPending of bools) {
              const bendOk = Boolean(sec.tool_request_allowed!(isUnattended, isAttached, isUnavailable, isNeedsFullAccess, alreadyPending));
              const tsOk = toolRequestAllowed({
                isUnattended,
                isAttached,
                isUnavailable,
                isNeedsFullAccess,
                alreadyPending,
              });
              expect(tsOk, JSON.stringify({ isUnattended, isAttached, isUnavailable, isNeedsFullAccess, alreadyPending })).toBe(bendOk);
            }
          }
        }
      }
    }

    // 7b. tool_request_apply_action vs toolRequestApplyAction() across all 2*2*6*2*2 = 96 states.
    const applyStatuses: readonly { ts: CapabilityStatus | 'missing'; bend: { $: string } }[] = [
      { ts: 'missing', bend: { $: 'CapMissing' } },
      { ts: 'attached', bend: { $: 'CapAttached' } },
      { ts: 'needs-setup', bend: { $: 'CapNeedsSetup' } },
      { ts: 'needs-full-access', bend: { $: 'CapNeedsFullAccess' } },
      { ts: 'unavailable', bend: { $: 'CapUnavailable' } },
      { ts: 'can-enable', bend: { $: 'CapCanEnable' } },
    ];
    const applyTag: Record<ReturnType<typeof toolRequestApplyAction>, string> = {
      refuse: 'ToolReqRefuse',
      'open-settings': 'ToolReqOpenSettings',
      'already-attached': 'ToolReqAlreadyAttached',
      enable: 'ToolReqEnable',
    };
    for (const isUnattended of bools) {
      for (const isConfirmedByUser of bools) {
        for (const st of applyStatuses) {
          for (const isLocalBrowser of bools) {
            for (const isDesktopReady of bools) {
              const bendTag = (
                sec.tool_request_apply_action!(isUnattended, isConfirmedByUser, st.bend, isLocalBrowser, isDesktopReady) as {
                  $: string;
                }
              ).$;
              const tsAction = toolRequestApplyAction({
                isUnattended,
                isConfirmedByUser,
                status: st.ts,
                isLocalBrowser,
                isDesktopReady,
              });
              expect(
                applyTag[tsAction],
                JSON.stringify({ isUnattended, isConfirmedByUser, status: st.ts, isLocalBrowser, isDesktopReady }),
              ).toBe(bendTag);
            }
          }
        }
      }
    }

    // 7c. Real capabilityTools() prepare/send cross-check against Bend tool_request_allowed & tool_request_apply_action.
    {
      const dir = mkdtempSync(join(tmpdir(), 'relay-bend-cap-'));
      const db = openDatabase(join(dir, 'relay.db'));
      try {
        const store = new Store(db);
        const settings = new SettingsStore(db);
        const outbox = new Outbox(db);
        let desktopOk = true;
        settings.tools.browserStatus = () => ({ using: '/usr/bin/chromium' });
        settings.tools.localChromeProbe = () => ({ desktopAvailable: desktopOk, npxAvailable: true, chromeAvailable: true });
        settings.tools.localChromeNpx = () => '/usr/bin/npx';
        const conv = {
          id: 'conv-bend-cap',
          title: 'Bend Cap',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          agents: [{ id: 'a1', name: 'Claude', provider: 'claude' as const, role: 'Dev' }],
          settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 4, cwd: dir, permission: 'edit' as const },
          messages: [],
          agentState: {},
          worktrees: {},
        };
        store.create(conv);
        const tools = capabilityTools({ store, settings, outbox });
        const reqTool = tools.find((t) => t.name === RELAY_REQUEST_TOOL)!;
        expect(reqTool.direct).toBe(true);
        const ctx = {
          convId: conv.id,
          agentId: 'a1',
          agentName: 'Claude',
          provider: 'claude' as const,
          messageId: 'm1',
          cwd: dir,
          permission: 'edit' as const,
          lang: 'en' as const,
          unattended: false,
          signal: new AbortController().signal,
        };

        // Stale desktop loss -> ToolReqRefuse (never needsSetupFirst)
        const prop = await reqTool.prepare!({ id: 'local_browser', reason: 'Inspect tab' }, ctx);
        const { item } = outbox.add(
          {
            convId: conv.id,
            messageId: 'm1',
            agentId: 'a1',
            agentName: 'Claude',
            tool: RELAY_REQUEST_TOOL,
            title: prop.title,
            preview: prop.preview,
          },
          prop.args,
        );
        desktopOk = false;
        const stale = await outbox.answer(conv.id, item.id, 'send', () => reqTool);
        expect(stale.status).toBe('failed');
        expect(stale.result).toMatch(/cannot be enabled|無法啟用/i);

        // Already-attached idempotent settlement -> ToolReqAlreadyAttached
        desktopOk = true;
        const prop2 = await reqTool.prepare!({ id: 'local_browser', reason: 'Inspect tab again' }, ctx);
        const { item: item2 } = outbox.add(
          {
            convId: conv.id,
            messageId: 'm1',
            agentId: 'a1',
            agentName: 'Claude',
            tool: RELAY_REQUEST_TOOL,
            title: prop2.title,
            preview: prop2.preview,
          },
          prop2.args,
        );
        settings.tools.update({ localChrome: true });
        const already = await outbox.answer(conv.id, item2.id, 'send', () => reqTool);
        expect(already.status).toBe('sent');
        expect(already.result).toMatch(/already enabled|已經啟用/i);
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('matches simplified Common App auth invariants (ICS feed, Google JSON import, Outlook PowerShell send, hosted Codex status)', async () => {
    const sec = await load('security');
    const feat = await load('features');
    const bools = [false, true] as const;

    // 1. ics_url_allowed vs checkIcsUrl() across all 2^5 = 32 combinations.
    for (const isHttps of bools) {
      for (const isLoopback of bools) {
        for (const hasUserinfo of bools) {
          for (const hasHash of bools) {
            for (const isRelayPort of bools) {
              const bendAllowed = Boolean(sec.ics_url_allowed!(isHttps, isLoopback, hasUserinfo, hasHash, isRelayPort));
              const proto = isHttps ? 'https' : 'http';
              const host = isLoopback ? '127.0.0.1' : 'calendar.google.com';
              const port = isRelayPort ? ':8787' : isHttps ? '' : ':8080';
              const auth = hasUserinfo ? 'user:pass@' : '';
              const hash = hasHash ? '#frag' : '';
              const url = `${proto}://${auth}${host}${port}/calendar/ical/basic.ics${hash}`;
              // Note: relayPorts() includes 8787 only when host is local/loopback; pass matching own list when testing relay port.
              const own = isRelayPort ? [host] : [];
              const tsAllowed = checkIcsUrl(url, own).ok;
              expect(tsAllowed, JSON.stringify({ isHttps, isLoopback, hasUserinfo, hasHash, isRelayPort, url })).toBe(bendAllowed);
            }
          }
        }
      }
    }

    // 2. ics_can_write, ics_edit_decision, & caldav_discover_may_reuse_secret vs real TS functions.
    for (const writeIntent of bools) {
      expect(Boolean(sec.ics_can_write!(true, writeIntent))).toBe(false);
      expect(icsCanWrite()).toBe(false);
    }
    const editTag: Record<'keep' | 'update' | 'reject', string> = { keep: 'IcsKeep', update: 'IcsUpdate', reject: 'IcsReject' };
    for (const wasIcs of bools) {
      for (const urlUnchanged of bools) {
        for (const urlIsMasked of bools) {
          const bendDecision = (sec.ics_edit_decision!(wasIcs, urlUnchanged, urlIsMasked) as { $: string }).$;
          const tsDecision = icsEditDecision(wasIcs, urlUnchanged, urlIsMasked);
          expect(editTag[tsDecision], JSON.stringify({ wasIcs, urlUnchanged, urlIsMasked })).toBe(bendDecision);
        }
      }
    }
    for (const keptIsIcs of bools) {
      for (const hostFits of bools) {
        const bendReuse = Boolean(sec.caldav_discover_may_reuse_secret!(keptIsIcs, hostFits));
        expect(caldavDiscoverMayReuseSecret(keptIsIcs, hostFits), JSON.stringify({ keptIsIcs, hostFits })).toBe(bendReuse);
      }
    }
    const icsDb = openDatabase(':memory:');
    try {
      const icsSettings = new SettingsStore(icsDb);
      const secretUrl =
        'https://calendar.google.com/calendar/ical/user%40gmail.com/private-deadbeef1234567890abcdef/basic.ics?key=topsecret';
      const view = icsSettings.connectors.saveCalendar('gcal-ics', {
        name: 'My Google Calendar',
        url: secretUrl,
        kind: 'ics',
        username: '',
      });
      const shown = view.calendar.find((c) => c.id === 'gcal-ics')!;
      expect(shown.url).toBe(maskIcsUrl(secretUrl));
      expect(shown.url).not.toContain('deadbeef1234567890abcdef');
      expect(shown.url).not.toContain('topsecret');
    } finally {
      icsDb.close();
    }

    // 3. google_client_json_accepted vs parseGoogleClientJson() across all 2^4 = 16 combinations.
    for (const withinSize of bools) {
      for (const isInstalled of bools) {
        for (const hasValidClientId of bools) {
          for (const hasValidSecret of bools) {
            const bendAccepted = Boolean(sec.google_client_json_accepted!(withinSize, isInstalled, hasValidClientId, hasValidSecret));
            let raw: string;
            if (!withinSize) {
              raw = 'x'.repeat(70_000);
            } else {
              const payload = {
                client_id: hasValidClientId ? '123456-abc.apps.googleusercontent.com' : '',
                client_secret: hasValidSecret ? 'GOCSPX-valid-secret-123' : '',
              };
              raw = JSON.stringify(isInstalled ? { installed: payload } : { web: payload });
            }
            const tsAccepted = parseGoogleClientJson(raw).ok;
            expect(tsAccepted, JSON.stringify({ withinSize, isInstalled, hasValidClientId, hasValidSecret })).toBe(bendAccepted);
          }
        }
      }
    }

    // 4. outlook_ps_can_send & outlook_ps_outbox_sender_matches vs real TS functions across all combinations.
    for (const hasSendSession of bools) {
      for (const sameAccount of bools) {
        for (const sameTenant of bools) {
          const bendCanSend = Boolean(sec.outlook_ps_can_send!(hasSendSession, sameAccount, sameTenant));
          expect(outlookPsCanSend(hasSendSession, sameAccount, sameTenant)).toBe(bendCanSend);
        }
      }
    }
    for (const connected of bools) {
      for (const hasPinned of bools) {
        for (const sameAccount of bools) {
          for (const sameTenant of bools) {
            const bendMatch = Boolean(sec.outlook_ps_outbox_sender_matches!(connected, hasPinned, sameAccount, sameTenant));
            const tsMatch = outlookPsOutboxSenderMatches(
              connected,
              hasPinned ? 'alice@contoso.com' : undefined,
              hasPinned ? 'tenant-a' : undefined,
              sameAccount ? 'ALICE@contoso.com' : 'bob@fabrikam.com',
              sameTenant ? 'tenant-a' : 'tenant-b',
            );
            expect(tsMatch, JSON.stringify({ connected, hasPinned, sameAccount, sameTenant })).toBe(bendMatch);
          }
        }
      }
    }

    // 5. hosted_codex_effective_status vs hostedCodexEffectiveStatus() across all 6 * 2 * 2 = 24 states.
    const statusMap = [
      ['connected', { $: 'HostedConnected' }],
      ['available', { $: 'HostedAvailable' }],
      ['needs-auth', { $: 'HostedNeedsAuth' }],
      ['not-found', { $: 'HostedNotFound' }],
      ['disabled', { $: 'HostedDisabled' }],
      ['unknown', { $: 'HostedUnknown' }],
    ] as const;
    const tagToStatus = Object.fromEntries(statusMap.map(([s, b]) => [b.$, s]));
    for (const [tsRaw, bendRaw] of statusMap) {
      for (const hasProfile of bools) {
        for (const verified of bools) {
          const bendOut = (feat.hosted_codex_effective_status!(bendRaw, hasProfile, verified) as { $: string }).$;
          const tsOut = hostedCodexEffectiveStatus(tsRaw, hasProfile, verified);
          expect(tsOut, JSON.stringify({ tsRaw, hasProfile, verified })).toBe(tagToStatus[bendOut]);
        }
      }
    }
  });

  it('cross-checks Bend desktop_default_keep_awake and desktop_default_open_at_login against real TS code', async () => {
    const inst = await load('install_lifecycle');
    const { parsePrefs, resolveKeepAwake } = await import('../desktop/src/prefs');
    const { finalizeDefaultOpenAtLogin, resolveDefaultOpenAtLogin } = await import('../desktop/src/lifecycle');

    const keepAwakeCases = [
      { tag: 'KeepAwakeUnset', raw: undefined, json: '{}' },
      { tag: 'KeepAwakeUnset', raw: 'yes', json: '{"keepAwake": "yes"}' },
      { tag: 'KeepAwakeTrue', raw: true, json: '{"keepAwake": true}' },
      { tag: 'KeepAwakeFalse', raw: false, json: '{"keepAwake": false}' },
    ];
    for (const c of keepAwakeCases) {
      const bendVal = Boolean(inst.desktop_default_keep_awake!({ $: c.tag }));
      expect(resolveKeepAwake(c.raw), c.json).toBe(bendVal);
      expect(parsePrefs(c.json).keepAwake, c.json).toBe(bendVal);
    }

    const bools = [false, true] as const;
    for (const initialized of bools) {
      for (const currentlyOn of bools) {
        for (const hasExistingInstall of bools) {
          const bendDec = inst.desktop_default_open_at_login!(initialized, currentlyOn, hasExistingInstall);
          const tsDec = resolveDefaultOpenAtLogin({ initialized, currentlyOn, hasExistingInstall });
          expect(tsDec.enableInOs, `${initialized}/${currentlyOn}/${hasExistingInstall}`).toBe(Boolean(inst.oal_enable_in_os!(bendDec)));
          expect(tsDec.persistInitialized, `${initialized}/${currentlyOn}/${hasExistingInstall}`).toBe(
            Boolean(inst.oal_persist_initialized!(bendDec)),
          );

          for (const enableOk of bools) {
            const bendOut = inst.desktop_default_open_at_login_outcome!(bendDec, enableOk);
            const tsOut = finalizeDefaultOpenAtLogin(tsDec, enableOk);
            expect(tsOut.enableInOs, `out:${initialized}/${currentlyOn}/${hasExistingInstall}/${enableOk}`).toBe(
              Boolean(inst.oal_enable_in_os!(bendOut)),
            );
            expect(tsOut.persistInitialized, `out:${initialized}/${currentlyOn}/${hasExistingInstall}/${enableOk}`).toBe(
              Boolean(inst.oal_persist_initialized!(bendOut)),
            );
          }
        }
      }
    }
  });

  it('cross-checks Bend web_app_dir_choice and wsl_server_copy_action against real TS code', async () => {
    const inst = await load('install_lifecycle');
    const wsl = await load('wsl_setup');
    const { resolveWebAppDir, webAppDirChoice } = await import('../src/server/web');
    const { COPY_SCRIPT, wslServerCopyAction } = await import('../desktop/src/wsl');
    const { spawnSync } = await import('node:child_process');
    const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');

    const bools = [false, true] as const;
    const sourceTag = { env: 'WebSourceEnv', bundled: 'WebSourceBundled', cwd: 'WebSourceCwd' } as const;
    for (const hasEnv of bools) {
      for (const envHasIndex of bools) {
        for (const bundledHasIndex of bools) {
          const tsSource = webAppDirChoice({ hasEnv, envHasIndex, bundledHasIndex });
          const bendSource = inst.web_app_dir_choice!(hasEnv, envHasIndex, bundledHasIndex) as { $: string };
          expect(sourceTag[tsSource], `${hasEnv}/${envHasIndex}/${bundledHasIndex}`).toBe(bendSource.$);

          for (const cwdHasIndex of bools) {
            const dir = mkdtempSync(join(tmpdir(), 'relay-bend-web-'));
            try {
              const envDir = join(dir, 'env-web');
              const bundledDir = join(dir, 'bundled-web');
              const cwdDir = join(dir, 'cwd');
              if (envHasIndex) {
                mkdirSync(envDir, { recursive: true });
                writeFileSync(join(envDir, 'index.html'), '<title>Env</title>');
              }
              if (bundledHasIndex) {
                mkdirSync(bundledDir, { recursive: true });
                writeFileSync(join(bundledDir, 'index.html'), '<title>Bundled</title>');
              }
              if (cwdHasIndex) {
                mkdirSync(join(cwdDir, 'dist', 'web'), { recursive: true });
                writeFileSync(join(cwdDir, 'dist', 'web', 'index.html'), '<title>Cwd</title>');
              }
              const resolved = resolveWebAppDir(hasEnv ? { RELAY_WEB_DIR: envDir } : {}, cwdDir, { bundledDir });
              expect(sourceTag[resolved.source], `real:${hasEnv}/${envHasIndex}/${bundledHasIndex}/${cwdHasIndex}`).toBe(bendSource.$);
              const tsFound = existsSync(join(resolved.dir, 'index.html'));
              const bendFound = Boolean(inst.web_app_dir_found!(hasEnv, envHasIndex, bundledHasIndex, cwdHasIndex));
              expect(tsFound, `found:${hasEnv}/${envHasIndex}/${bundledHasIndex}/${cwdHasIndex}`).toBe(bendFound);
            } finally {
              rmSync(dir, { recursive: true, force: true });
            }
          }
        }
      }
    }

    const copyTag = {
      reuse: 'WslCopyReuse',
      install: 'WslCopyInstall',
      'fail-incomplete': 'WslCopyFailIncomplete',
    } as const;
    for (const hasComplete of bools) {
      for (const hasServerMjs of bools) {
        for (const hasWebIndex of bools) {
          for (const srcValid of bools) {
            const tsAction = wslServerCopyAction({ hasComplete, hasServerMjs, hasWebIndex, srcValid });
            const bendAction = wsl.wsl_server_copy_action!(hasComplete, hasServerMjs, hasWebIndex, srcValid) as { $: string };
            expect(copyTag[tsAction], `copy:${hasComplete}/${hasServerMjs}/${hasWebIndex}/${srcValid}`).toBe(bendAction.$);
            expect(tsAction === 'reuse').toBe(Boolean(wsl.is_wsl_copy_reuse!(bendAction)));

            if (process.platform !== 'win32') {
              const dir = mkdtempSync(join(tmpdir(), 'relay-bend-wsl-copy-'));
              try {
                const src = join(dir, 'src');
                const dest = join(dir, 'servers', 'k1');
                mkdirSync(src, { recursive: true });
                writeFileSync(join(src, 'server.mjs'), 'src-server');
                if (srcValid) {
                  mkdirSync(join(src, 'web'), { recursive: true });
                  writeFileSync(join(src, 'web', 'index.html'), 'src-web');
                }
                if (hasComplete || hasServerMjs || hasWebIndex) {
                  mkdirSync(dest, { recursive: true });
                  if (hasComplete) writeFileSync(join(dest, '.complete'), '');
                  if (hasServerMjs) writeFileSync(join(dest, 'server.mjs'), 'cached-server');
                  if (hasWebIndex) {
                    mkdirSync(join(dest, 'web'), { recursive: true });
                    writeFileSync(join(dest, 'web', 'index.html'), 'cached-web');
                  }
                }
                const run = spawnSync('/bin/sh', ['-c', COPY_SCRIPT], {
                  env: { PATH: process.env.PATH, RELAY_SERVER_SRC: src, RELAY_SERVER_DEST: dest },
                  encoding: 'utf8',
                });
                if (bendAction.$ === 'WslCopyReuse') {
                  expect(run.status).toBe(0);
                  expect(readFileSync(join(dest, 'server.mjs'), 'utf8')).toBe('cached-server');
                  expect(readFileSync(join(dest, 'web', 'index.html'), 'utf8')).toBe('cached-web');
                } else if (bendAction.$ === 'WslCopyInstall') {
                  expect(run.status).toBe(0);
                  expect(readFileSync(join(dest, 'server.mjs'), 'utf8')).toBe('src-server');
                  expect(readFileSync(join(dest, 'web', 'index.html'), 'utf8')).toBe('src-web');
                  expect(existsSync(join(dest, '.complete'))).toBe(true);
                } else {
                  expect(run.status).not.toBe(0);
                }
              } finally {
                rmSync(dir, { recursive: true, force: true });
              }
            }
          }
        }
      }
    }
  });

  it('cross-checks Bend desktop update rollback laws against real TS code', async () => {
    const inst = await load('install_lifecycle');
    const { hasSchemaAdvanced, shouldOfferCrashRollback, validateRollbackRecord } = await import('../desktop/src/rollback');
    const { macStaging } = await import('../desktop/src/update');
    const { Updates } = await import('../src/server/updates');
    const { shouldOffer } = await import('../src/web/update');

    const bools = [false, true] as const;
    const goodSha = 'a'.repeat(64);

    // 1. desktop_rollback_validate vs validateRollbackRecord across all platforms and boolean combinations.
    const platforms = [
      { bend: { $: 'RollbackMac' }, platform: 'darwin' as const, kind: 'mac' as const },
      { bend: { $: 'RollbackLinux' }, platform: 'linux' as const, kind: 'linux' as const },
      { bend: { $: 'RollbackWin' }, platform: 'win32' as const, kind: 'win' as const },
      { bend: { $: 'RollbackOther' }, platform: 'freebsd' as const, kind: 'mac' as const },
    ];
    for (const hasRecord of bools) {
      for (const packaged of bools) {
        for (const matchesRunning of bools) {
          for (const sameAsPrevious of bools) {
            for (const kindMatches of bools) {
              for (const p of platforms) {
                for (const hasLocalBackup of bools) {
                  for (const dirWritable of bools) {
                    for (const validTag of bools) {
                      const bendOut = (
                        inst.desktop_rollback_validate!(
                          hasRecord,
                          packaged,
                          matchesRunning,
                          sameAsPrevious,
                          kindMatches,
                          p.bend,
                          hasLocalBackup,
                          dirWritable,
                          validTag,
                        ) as { $: string }
                      ).$;
                      const app = '/Applications/Harness Relay.app';
                      const macPrev = macStaging(app).previous;
                      const prevVer = sameAsPrevious ? '2026-12-29' : validTag ? '2026-12-28' : 'not-a-tag';
                      const prevSemver = sameAsPrevious ? '2026.12.29' : '2026.12.28';
                      const wrongKind = p.kind === 'mac' ? 'linux' : 'mac';
                      const record = hasRecord
                        ? {
                            format: 1 as const,
                            previousVersion: prevVer,
                            previousSemver: prevSemver,
                            updatedToVersion: matchesRunning ? '2026-12-29' : '2026-12-27',
                            updatedToSemver: matchesRunning ? '2026.12.29' : '2026.12.27',
                            updatedAt: 1000,
                            kind: kindMatches ? p.kind : wrongKind,
                            ...(p.kind === 'mac' ? { backupPath: macPrev } : { backupPath: '/tmp/backup-file', backupSha256: goodSha }),
                          }
                        : undefined;
                      const tsOut = validateRollbackRecord(record, {
                        platform: p.platform,
                        packaged,
                        currentVersion: '2026-12-29',
                        currentSemver: '2026.12.29',
                        macApp: p.platform === 'darwin' && kindMatches ? app : undefined,
                        appImage: p.platform === 'linux' && kindMatches ? '/home/u/Harness-Relay.AppImage' : undefined,
                        exists: () => hasLocalBackup,
                        canWrite: () => dirWritable,
                      });
                      const tsTag = !tsOut.valid ? 'RollbackInvalid' : tsOut.offline ? 'RollbackValidOffline' : 'RollbackValidOnline';
                      expect(
                        tsTag,
                        JSON.stringify({
                          hasRecord,
                          packaged,
                          matchesRunning,
                          sameAsPrevious,
                          platform: p.platform,
                          kindMatches,
                          hasLocalBackup,
                          dirWritable,
                          validTag,
                        }),
                      ).toBe(bendOut);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    // 2. desktop_crash_rollback_offer vs shouldOfferCrashRollback across all 24 states.
    const errKinds = [
      { bend: { $: 'StartErrPortInUse' }, ts: { kind: 'port-in-use' as const, port: 8787 } },
      { bend: { $: 'StartErrExited' }, ts: { kind: 'exited' as const, code: 1, log: 'boom' } },
      { bend: { $: 'StartErrTimeout' }, ts: { kind: 'timeout' as const, log: '' } },
    ];
    for (const hasRecord of bools) {
      for (const pending of bools) {
        for (const alreadyPrompted of bools) {
          for (const err of errKinds) {
            const bendVal = Boolean(inst.desktop_crash_rollback_offer!(hasRecord, pending, alreadyPrompted, err.bend));
            const tsVal = shouldOfferCrashRollback({
              record: hasRecord
                ? {
                    format: 1,
                    previousVersion: '2026-12-28',
                    previousSemver: '2026.12.28',
                    updatedToVersion: '2026-12-29',
                    updatedToSemver: '2026.12.29',
                    updatedAt: 1000,
                    kind: 'mac',
                    ...(pending ? { pendingVerification: true } : {}),
                  }
                : undefined,
              error: err.ts,
              alreadyPrompted,
            });
            expect(tsVal, JSON.stringify({ hasRecord, pending, err: err.ts.kind, alreadyPrompted })).toBe(bendVal);
          }
        }
      }
    }

    // 3. desktop_rollback_api_gate vs Updates.rollback() across all states.
    for (const inProgress of bools) {
      for (const hasParent of bools) {
        for (const hasOffer of bools) {
          const bendTag = (inst.desktop_rollback_api_gate!(inProgress, hasParent, hasOffer) as { $: string }).$;
          let say: ((u: import('../src/shared/types').DesktopUpdate) => void) | undefined;
          const updates = new Updates(hasParent ? { send: () => {}, onUpdate: (fn) => (say = fn) } : undefined, async () => '2026-12-29');
          if (hasParent) {
            say?.({
              updates: true,
              ...(hasOffer ? { rollback: { version: '2026-12-28', updatedAt: 1000, offline: true } } : {}),
              ...(inProgress ? { progress: { kind: 'installing' } } : {}),
            });
          } else if (inProgress) {
            continue;
          }
          const tsRes = updates.rollback();
          const tsTag = tsRes === 'under-way' ? 'RbApiUnderWay' : tsRes === 'asked' ? 'RbApiAsked' : 'RbApiNone';
          expect(tsTag, JSON.stringify({ inProgress, hasParent, hasOffer })).toBe(bendTag);
        }
      }
    }

    // 4. desktop_update_dialog_should_offer vs shouldOffer() across all 2^6 = 64 states.
    for (const hasAvailable of bools) {
      for (const isApp of bools) {
        for (const hasProgress of bools) {
          for (const matchesDismissed of bools) {
            for (const matchesClosed of bools) {
              for (const matchesRolledBack of bools) {
                const bendVal = Boolean(
                  inst.desktop_update_dialog_should_offer!(
                    hasAvailable,
                    isApp,
                    hasProgress,
                    matchesDismissed,
                    matchesClosed,
                    matchesRolledBack,
                  ),
                );
                const tsVal = shouldOffer(
                  {
                    updates: true,
                    current: '2026-12-28',
                    ...(hasAvailable ? { available: { version: '2026-12-29', changes: 'https://example.com' } } : {}),
                    ...(hasProgress ? { progress: { kind: 'installing' } } : {}),
                    ...(matchesRolledBack ? { rolledBackFrom: '2026-12-29' } : {}),
                  },
                  matchesDismissed ? '2026-12-29' : null,
                  isApp,
                  matchesClosed ? '2026-12-29' : undefined,
                );
                expect(tsVal).toBe(bendVal);
              }
            }
          }
        }
      }
    }

    // 5. desktop_rollback_schema_advanced vs hasSchemaAdvanced() across all 8 states.
    for (const hasLive of bools) {
      for (const hasSnap of bools) {
        for (const liveGt of bools) {
          const bendVal = Boolean(inst.desktop_rollback_schema_advanced!(hasLive, hasSnap, liveGt));
          const tsVal = hasSchemaAdvanced(hasLive ? (liveGt ? 111 : 110) : undefined, hasSnap ? 110 : undefined);
          expect(tsVal, JSON.stringify({ hasLive, hasSnap, liveGt })).toBe(bendVal);
        }
      }
    }
  });

  it('matches open-source coding agent dry-run invariants (bend/open_dry_run.bend)', async () => {
    const mod = await load('open_dry_run');
    const bools = [false, true] as const;

    // 1. Pre-flight admission gate: exhaustive 2^3 cross-check
    const gateTag = {
      allowed: 'GateAllowed',
      'not-open': 'GateNotOpen',
      'not-implemented': 'GateNotImplemented',
      busy: 'GateBusy',
    } as const;
    for (const isOpen of bools) {
      for (const implemented of bools) {
        for (const busy of bools) {
          const tsGate = openDryRunGate({ isOpen, implemented, busy });
          const bendGate = mod.open_dry_run_gate!(isOpen, implemented, busy) as { $: string };
          expect(gateTag[tsGate], `gate:${isOpen}/${implemented}/${busy}`).toBe(bendGate.$);
          expect(tsGate === 'allowed').toBe(Boolean(mod.gate_is_allowed!(bendGate)));
        }
      }
    }

    // 2. Immutable least-privilege policy cross-check
    const tsPolicy = openDryRunPolicy();
    const bendPolicy = mod.open_dry_run_policy!() as { $: string };
    expect(Boolean(mod.policy_is_safe!(bendPolicy))).toBe(true);
    expect(tsPolicy).toEqual({
      permission: 'read-only',
      isolatedCwd: true,
      ephemeralState: true,
      allowMcp: false,
      allowNative: false,
      allowApprovals: false,
      useSavedBinOnly: true,
    });

    // 3. Outcome classification: exhaustive 2^7 cross-check
    const outcomeTag = {
      ok: 'DryRunOk',
      'missing-model': 'DryRunMissingModel',
      'missing-backend': 'DryRunMissingBackend',
      'sandbox-refused': 'DryRunSandboxRefused',
      cancelled: 'DryRunCancelled',
      timeout: 'DryRunTimeout',
      'cli-error': 'DryRunCliError',
      'empty-reply': 'DryRunEmptyReply',
    } as const;
    for (const hasModel of bools) {
      for (const hasBackend of bools) {
        for (const sandboxOk of bools) {
          for (const cancelled of bools) {
            for (const timedOut of bools) {
              for (const cliOk of bools) {
                for (const hasReply of bools) {
                  const tsOutcome = classifyOpenDryRunOutcome({
                    hasModel,
                    hasBackend,
                    sandboxOk,
                    cancelled,
                    timedOut,
                    cliOk,
                    hasReply,
                  });
                  const bendOutcome = mod.open_dry_run_outcome!(hasModel, hasBackend, sandboxOk, cancelled, timedOut, cliOk, hasReply) as {
                    $: string;
                  };
                  expect(
                    outcomeTag[tsOutcome],
                    `outcome:${hasModel}/${hasBackend}/${sandboxOk}/${cancelled}/${timedOut}/${cliOk}/${hasReply}`,
                  ).toBe(bendOutcome.$);
                  expect(isOpenDryRunSuccess(tsOutcome)).toBe(Boolean(mod.is_dry_run_ok!(bendOutcome)));
                }
              }
            }
          }
        }
      }
    }

    // 4. Settings UI button enablement: exhaustive 2^4 cross-check
    for (const installed of bools) {
      for (const tooOld of bools) {
        for (const hasBackend of bools) {
          for (const running of bools) {
            const tsEnabled = canStartOpenDryRun({ installed, tooOld, hasBackend, running });
            const bendEnabled = Boolean(mod.open_dry_run_button_enabled!(installed, tooOld, hasBackend, running));
            expect(tsEnabled, `btn:${installed}/${tooOld}/${hasBackend}/${running}`).toBe(bendEnabled);
          }
        }
      }
    }

    // 5. Real-code cross-check: drive OpenDryRunService for admission refusal (not-open & busy),
    // missing-model, missing-backend, sandbox-refused, cancelled, cli-error, empty-reply, and ok.
    const dir = mkdtempSync(join(tmpdir(), 'relay-bend-open-dry-run-'));
    try {
      const db = openDatabase(join(dir, 'relay.db'));
      try {
        const settings = new SettingsStore(db);
        const providers = {
          models: async () => ({
            provider: 'pi' as const,
            models: [{ id: 'openai/gpt-test' }],
            efforts: [],
            cliDefaultModel: 'openai/gpt-test',
            source: 'cli' as const,
          }),
        };
        let sandboxAvailableOk = true;
        let releaseSlow: (() => void) | undefined;
        const svc = new OpenDryRunService({
          settings,
          providers,
          runners: {
            pi: {
              provider: 'pi',
              run: async (o) => {
                expect(o.permission).toBe('read-only');
                expect(o.stateKey).toBeUndefined();
                expect(o.mcpServers).toBeUndefined();
                expect(o.requestApproval).toBeUndefined();
                if (o.model === 'openai/slow') {
                  await new Promise<void>((resolve) => {
                    releaseSlow = resolve;
                    o.signal.addEventListener('abort', () => resolve(), { once: true });
                  });
                  if (o.signal.aborted) throw new Error('aborted');
                }
                if (o.model === 'openai/boom') throw new Error('upstream 500');
                if (o.model === 'openai/empty') return {};
                o.onEvent({ type: 'text', text: 'OK' });
                return { inputTokens: 4, outputTokens: 1 };
              },
            },
          },
          here: {
            platform: 'darwin',
            sandboxAvailable: async () => (sandboxAvailableOk ? { ok: true } : { ok: false, reason: 'sandbox unavailable' }),
          },
          tmpRoot: join(dir, 'tmp'),
        });
        await expect(svc.run('claude')).rejects.toMatchObject({ status: 400 });
        const badModel = await svc.run('pi', { model: 'not-a-backend-model' });
        expect(outcomeTag[badModel.outcome]).toBe(
          (mod.open_dry_run_outcome!(false, false, true, false, false, true, true) as { $: string }).$,
        );
        const noBackend = await svc.run('pi', { model: 'openai/gpt-test' });
        expect(outcomeTag[noBackend.outcome]).toBe(
          (mod.open_dry_run_outcome!(true, false, true, false, false, true, true) as { $: string }).$,
        );
        settings.backends.setApiKey('openai', 'sk-bend-verify-key');
        sandboxAvailableOk = false;
        const sandboxRefused = await svc.run('pi', { model: 'openai/gpt-test' });
        expect(outcomeTag[sandboxRefused.outcome]).toBe(
          (mod.open_dry_run_outcome!(true, true, false, false, false, true, true) as { $: string }).$,
        );
        expect(sandboxRefused.ok).toBe(false);
        sandboxAvailableOk = true;
        const cliErr = await svc.run('pi', { model: 'openai/boom' });
        expect(outcomeTag[cliErr.outcome]).toBe(
          (mod.open_dry_run_outcome!(true, true, true, false, false, false, false) as { $: string }).$,
        );
        const empty = await svc.run('pi', { model: 'openai/empty' });
        expect(outcomeTag[empty.outcome]).toBe((mod.open_dry_run_outcome!(true, true, true, false, false, true, false) as { $: string }).$);
        const slow = svc.run('pi', { model: 'openai/slow' });
        await new Promise((r) => setTimeout(r, 20));
        await expect(svc.run('pi', { model: 'openai/gpt-test' })).rejects.toMatchObject({ status: 409 });
        expect(svc.cancel('pi')).toBe(true);
        const cancelled = await slow;
        releaseSlow?.();
        expect(outcomeTag[cancelled.outcome]).toBe(
          (mod.open_dry_run_outcome!(true, true, true, true, false, false, false) as { $: string }).$,
        );
        const ok = await svc.run('pi', { model: 'openai/gpt-test' });
        expect(outcomeTag[ok.outcome]).toBe((mod.open_dry_run_outcome!(true, true, true, false, false, true, true) as { $: string }).$);
        expect(ok.ok).toBe(true);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('cross-checks Bend wsl_bridge_port_allowed and wsl_bridge_fallback_allowed against real TS code', async () => {
    const wsl = await load('wsl_setup');
    const { BLOCKED_WINDOWS_SYSTEM_PORTS, WSL_BRIDGE_UNREACHABLE_CODES, wslBridgeFallbackAllowed, wslBridgePortAllowed } =
      await import('../src/shared/wslBridge');
    const { createServer: createHttpServer } = await import('node:http');
    const { Socket } = await import('node:net');
    const { WslBridgeClient } = await import('../desktop/src/wslBridge');
    const { pinnedSend } = await import('../src/server/oauth/net');
    const { setWslHostBridge, WslHostBridge } = await import('../src/server/wslHostBridge');

    const bools = [false, true] as const;

    // 1. Exhaustive 2^3 = 8 cross-check of wslBridgePortAllowed vs Bend wsl_bridge_port_allowed,
    //    plus boundary port values and every blocked Windows system port.
    for (const validPort of bools) {
      for (const isSystemPort of bools) {
        for (const isForbiddenPort of bools) {
          const ports = !validPort
            ? [-1, 0, 65536, 8090.5, Number.NaN]
            : isSystemPort
              ? [...BLOCKED_WINDOWS_SYSTEM_PORTS]
              : [1, 8090, 65535];
          for (const port of ports) {
            const forbiddenPorts = new Set<number>(isForbiddenPort ? [port, 8787] : [8787]);
            const tsAllowed = wslBridgePortAllowed({ port, forbiddenPorts });
            const bendAllowed = Boolean(wsl.wsl_bridge_port_allowed!(validPort, isSystemPort, isForbiddenPort));
            expect(tsAllowed, `port:${port}/${validPort}/${isSystemPort}/${isForbiddenPort}`).toBe(bendAllowed);
          }
        }
      }
    }

    // 2. Exhaustive 2^4 = 16 cross-check of wslBridgeFallbackAllowed vs Bend wsl_bridge_fallback_allowed
    //    across all 4 unreachable errnos plus non-unreachable codes & undefined.
    const unreachableCodes = [...WSL_BRIDGE_UNREACHABLE_CODES];
    const nonUnreachableCodes: Array<string | undefined> = [undefined, 'ETIMEDOUT', 'ECONNRESET', 'EPIPE'];
    for (const isLoopback of bools) {
      for (const isRelayPort of bools) {
        for (const bridgeConnected of bools) {
          for (const isUnreachableErr of bools) {
            const codes = isUnreachableErr ? unreachableCodes : nonUnreachableCodes;
            const bendFallback = Boolean(wsl.wsl_bridge_fallback_allowed!(isLoopback, isRelayPort, bridgeConnected, isUnreachableErr));
            for (const errorCode of codes) {
              const tsFallback = wslBridgeFallbackAllowed({
                isLoopbackHost: isLoopback,
                isRelayPort,
                bridgeConnected,
                errorCode,
              });
              expect(tsFallback, `fallback:${isLoopback}/${isRelayPort}/${bridgeConnected}/${String(errorCode)}`).toBe(bendFallback);
            }
          }
        }
      }
    }

    // 3. Drive real WslHostBridge + WslBridgeClient + pinnedSend to prove real code enforces the model.
    const mockSrv = createHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok-via-bridge');
    });
    const mockPort = await new Promise<number>((resolve, reject) => {
      mockSrv.once('error', reject);
      mockSrv.listen(0, '127.0.0.1', () => resolve((mockSrv.address() as { port: number }).port));
    });
    const bridge = new WslHostBridge({
      keepaliveMs: 0,
      localDial: (host, port) => {
        const fake = new Socket();
        queueMicrotask(() => fake.emit('error', Object.assign(new Error(`refused ${host}:${port}`), { code: 'ECONNREFUSED' })));
        return fake;
      },
    });
    const info = await bridge.start();
    const client = new WslBridgeClient({ tunnelPort: info.port, token: info.token, serverPort: 8787 });
    client.start();
    try {
      expect(await bridge.waitUntilConnected(3000)).toBe(true);
      setWslHostBridge(bridge);
      // Allowed non-Relay loopback port traverses the bridge on local ECONNREFUSED.
      const res = await pinnedSend(new URL(`http://127.0.0.1:${mockPort}/`), { method: 'GET', headers: {}, timeoutMs: 5000 }, undefined);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('ok-via-bridge');
      expect(bridge.stats().streamsOpened).toBe(1);
      // Blocked Windows system port & Relay serverPort are refused by real bridge enforcement.
      await expect(bridge.openStream(445)).rejects.toMatchObject({ code: 'EFORBIDDEN' });
      await expect(bridge.openStream(8787)).rejects.toMatchObject({ code: 'EFORBIDDEN' });
    } finally {
      setWslHostBridge(undefined);
      client.stop();
      await bridge.stop();
      await new Promise<void>((resolve) => mockSrv.close(() => resolve()));
    }
  });

  it('cross-checks Bend policy_handoff_allowed and policy_handoff_apply_action against real TS code', async () => {
    const sec = await load('security');
    const { policyHandoffAllowed, policyHandoffApplyAction } = await import('../src/shared/policyHandoff');
    const bools = [false, true] as const;

    for (const isUnattended of bools) {
      for (const isDiscovery of bools) {
        for (const isSubModel of bools) {
          for (const hasCandidates of bools) {
            for (const alreadyAttached of bools) {
              const tsRes = policyHandoffAllowed({ isUnattended, isDiscovery, isSubModel, hasCandidates, alreadyAttached });
              const bendRes = Boolean(sec.policy_handoff_allowed!(isUnattended, isDiscovery, isSubModel, hasCandidates, alreadyAttached));
              expect(tsRes, `allowed:${isUnattended}/${isDiscovery}/${isSubModel}/${hasCandidates}/${alreadyAttached}`).toBe(bendRes);
            }
          }
        }
      }
    }

    const actionTag = {
      refuse: 'HandoffRefuse',
      dismiss: 'HandoffDismiss',
      'switch-member': 'HandoffSwitchMember',
      'add-and-switch': 'HandoffAddAndSwitch',
    } as const;
    for (const isUserConfirmed of bools) {
      for (const isIdle of bools) {
        for (const isPending of bools) {
          for (const isDismiss of bools) {
            for (const optionValid of bools) {
              for (const isExistingMember of bools) {
                for (const targetReady of bools) {
                  for (const targetPaused of bools) {
                    const tsAction = policyHandoffApplyAction({
                      isUserConfirmed,
                      isIdle,
                      isPending,
                      isDismiss,
                      optionValid,
                      isExistingMember,
                      targetReady,
                      targetPaused,
                    });
                    const bendAction = sec.policy_handoff_apply_action!(
                      isUserConfirmed,
                      isIdle,
                      isPending,
                      isDismiss,
                      optionValid,
                      isExistingMember,
                      targetReady,
                      targetPaused,
                    ) as { $: string };
                    expect(
                      actionTag[tsAction],
                      `apply:${isUserConfirmed}/${isIdle}/${isPending}/${isDismiss}/${optionValid}/${isExistingMember}/${targetReady}/${targetPaused}`,
                    ).toBe(bendAction.$);
                  }
                }
              }
            }
          }
        }
      }
    }
  });

  it('cross-checks Labs Proactive capture, privacy, push, cooldown, delegation, and memory gates (bend/proactive.bend)', async () => {
    const proact = await load('proactive');
    const projects = await load('projects');

    // Proactive opening forces isolated worktree, matching `exploresSuggestion()`.
    const proactiveMsg = {
      id: 'm_proact',
      author: { kind: 'user' as const },
      parts: [{ type: 'text' as const, text: 'delegated prompt' }],
      status: 'done' as const,
      createdAt: 1,
      suggested: true,
      openingSource: 'proactive' as const,
    };
    expect(exploresSuggestion({ messages: [proactiveMsg] })).toBe(projects.forces_exploration_worktree!({ $: 'ProactiveOpening' }));
    expect(userMessages([proactiveMsg]).length).toBe(0);

    // Exhaustive cross-check of `proactive_capture_gate`.
    const modes: Array<[string, 'off' | 'ambient']> = [
      ['ModeOff', 'off'],
      ['ModeAmbient', 'ambient'],
    ];
    const triggers: Array<[string, 'ambient' | 'hotkey']> = [
      ['TrigAmbient', 'ambient'],
      ['TrigHotkey', 'hotkey'],
    ];
    for (const [bMode, tsMode] of modes) {
      for (const [bTrig, tsTrig] of triggers) {
        for (const paused of [false, true]) {
          for (const idle of [false, true]) {
            for (const meeting of [false, true]) {
              for (const wayland of [false, true]) {
                for (const permOk of [false, true]) {
                  for (const excluded of [false, true]) {
                    const expected = proact.proactive_capture_gate!(
                      { $: bMode },
                      { $: bTrig },
                      paused,
                      idle,
                      meeting,
                      wayland,
                      permOk,
                      excluded,
                    );
                    const actual = proactiveCaptureGate({
                      mode: tsMode,
                      trigger: tsTrig,
                      paused,
                      hostIdleOrAsleep: idle,
                      meetingRecording: meeting,
                      waylandAmbient: wayland,
                      permissionOk: permOk,
                      windowExcluded: excluded,
                    });
                    expect(actual).toBe(expected);
                  }
                }
              }
            }
          }
        }
      }
    }

    // Exhaustive cross-check of `proactive_vision_target_allowed`.
    for (const isLocal of [false, true]) {
      for (const allowCloud of [false, true]) {
        expect(proactiveVisionTargetAllowed(isLocal, allowCloud)).toBe(proact.proactive_vision_target_allowed!(isLocal, allowCloud));
      }
    }

    // Exhaustive cross-check of `proactive_push_gate`.
    const deliveries: Array<[string, 'inbox' | 'nudge' | 'toast']> = [
      ['DelInbox', 'inbox'],
      ['DelNudge', 'nudge'],
      ['DelToast', 'toast'],
    ];
    for (const [bDel, tsDel] of deliveries) {
      for (const cd of [false, true]) {
        for (const fb of [false, true]) {
          for (const gr of [false, true]) {
            for (const fs of [false, true]) {
              for (const mt of [false, true]) {
                for (const rf of [false, true]) {
                  expect(
                    proactivePushGate({
                      delivery: tsDel,
                      cooldownActive: cd,
                      supportFeedbackBlocked: fb,
                      inGracePeriod: gr,
                      fullscreen: fs,
                      meetingRecording: mt,
                      relayFocused: rf,
                    }),
                  ).toBe(proact.proactive_push_gate!({ $: bDel }, cd, fb, gr, fs, mt, rf));
                }
              }
            }
          }
        }
      }
    }

    // Exhaustive cross-check of `CooldownStep` backoff monotonicity & cap.
    const stepTags = ['Cd0', 'Cd1', 'Cd2', 'Cd3', 'CdMax'] as const;
    for (const step of COOLDOWN_STEPS) {
      const bNext = proact.next_cooldown_step!({ $: stepTags[step] }) as { $: string };
      expect(bNext.$).toBe(stepTags[nextCooldownStep(step)]);
    }

    // Exhaustive cross-check of `proactive_delegate_permission` (never `auto`, never live-folder write).
    for (const needsWrite of [false, true]) {
      for (const hasSafeFolder of [false, true]) {
        for (const editAllowed of [false, true]) {
          const tsPlan = proactiveDelegatePermission(needsWrite, hasSafeFolder, editAllowed);
          const bPlan = proact.proactive_delegate_permission!(needsWrite, hasSafeFolder, editAllowed) as {
            perm: { $: string };
            approvals: { $: string };
            isolated_worktree: boolean;
          };
          expect(tsPlan.permission).toBe(bPlan.perm.$ === 'Edit' ? 'edit' : 'read-only');
          expect(tsPlan.approvals).toBe(bPlan.approvals.$ === 'Ask' ? 'ask' : 'deny');
          expect(tsPlan.isolatedWorktree).toBe(bPlan.isolated_worktree);
          expect(proact.delegate_uses_auto_approvals!(bPlan)).toBe(false);
          expect(proact.delegate_writes_live_folder!(bPlan)).toBe(false);
        }
      }
    }

    // Exhaustive cross-check of `proactive_memory_needs_review`.
    for (const reviewOn of [false, true]) {
      expect(memoryNeedsReview({ actor: 'lead', cwd: undefined, review: reviewOn, replacesUserNote: false })).toBe(
        proact.proactive_memory_needs_review!(reviewOn),
      );
      expect(proact.proactive_memory_needs_review!(reviewOn)).toBe(true);
    }

    // Exhaustive cross-check of `resolve_capture_host`, `proactive_host_supports_toast`, and `proactive_host_can_capture`.
    const hostMap: Record<string, 'desktop' | 'native' | 'none'> = {
      HostDesktop: 'desktop',
      HostNative: 'native',
      HostNone: 'none',
    };
    for (const hasDesktop of [false, true]) {
      for (const nativeAvail of [false, true]) {
        const bHost = proact.resolve_capture_host!(hasDesktop, nativeAvail) as { $: string };
        expect(hostMap[bHost.$]).toBe(resolveCaptureHost(hasDesktop, nativeAvail));
      }
    }
    for (const [bTag, tsHost] of [
      ['HostDesktop', 'desktop'],
      ['HostNative', 'native'],
      ['HostNone', 'none'],
    ] as const) {
      expect(proactiveHostSupportsToast(tsHost)).toBe(proact.proactive_host_supports_toast!({ $: bTag }));
      for (const [bMode, tsMode] of modes) {
        for (const [bTrig, tsTrig] of triggers) {
          for (const paused of [false, true]) {
            for (const idle of [false, true]) {
              for (const meeting of [false, true]) {
                for (const wayland of [false, true]) {
                  for (const permOk of [false, true]) {
                    for (const excluded of [false, true]) {
                      const expected = proact.proactive_host_can_capture!(
                        { $: bTag },
                        { $: bMode },
                        { $: bTrig },
                        paused,
                        idle,
                        meeting,
                        wayland,
                        permOk,
                        excluded,
                      );
                      const actual = proactiveHostCanCapture(tsHost, {
                        mode: tsMode,
                        trigger: tsTrig,
                        paused,
                        hostIdleOrAsleep: idle,
                        meetingRecording: meeting,
                        waylandAmbient: wayland,
                        permissionOk: permOk,
                        windowExcluded: excluded,
                      });
                      expect(actual).toBe(expected);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  });

  it('cross-checks Bend chat_clarify model (designClarify, notifications, and relay_guide topics) against real TS code', async () => {
    const cc = await load('chat_clarify');
    const { designClarifyAllowed, resumesWithAutoTeam, skipDesignClarifyAllowed, taskUserMessageNotifies } =
      await import('../src/shared/designClarify');
    const { needsOf } = await import('../src/shared/notify');
    const { RELAY_GUIDE_TOPICS, relayGuide } = await import('../src/server/prompt');
    const { guideTool } = await import('../src/server/gateway');

    const bools = [false, true] as const;
    const roundPairs = [
      [0, { $: 'Rounds0' }],
      [1, { $: 'Rounds1' }],
      [2, { $: 'Rounds2Plus' }],
      [3, { $: 'Rounds2Plus' }],
    ] as const;

    for (const isSchedule of bools) {
      for (const unattended of bools) {
        for (const noClarify of bools) {
          for (const [priorClarifyCount, bendRounds] of roundPairs) {
            expect(
              designClarifyAllowed({ isSchedule, unattended, noClarify, priorClarifyCount }),
              `design_clarify:${isSchedule}/${unattended}/${noClarify}/${priorClarifyCount}`,
            ).toBe(Boolean(cc.design_clarify_allowed!(isSchedule, unattended, noClarify, bendRounds)));
          }
        }
      }
    }

    for (const isClarifyDesign of bools) {
      expect(resumesWithAutoTeam(isClarifyDesign ? { clarifyDesign: true } : {}), `resume:${isClarifyDesign}`).toBe(
        Boolean(cc.resumes_with_auto_team!(isClarifyDesign)),
      );
    }

    for (const hasClarifyPause of bools) {
      for (const busy of bools) {
        expect(skipDesignClarifyAllowed({ hasClarifyPause, busy }), `skip:${hasClarifyPause}/${busy}`).toBe(
          Boolean(cc.skip_clarify_allowed!(hasClarifyPause, busy)),
        );
      }
    }

    for (const asking of bools) {
      for (const running of bools) {
        expect(needsOf({ asking, running }) === 'answer', `need:${asking}/${running}`).toBe(
          Boolean(cc.clarify_triggers_answer_need!(asking, running)),
        );
      }
    }

    for (const sent of bools) {
      for (const toUser of bools) {
        expect(taskUserMessageNotifies(sent, toUser), `task_user_msg:${sent}/${toUser}`).toBe(
          Boolean(cc.task_user_message_notifies!(sent, toUser)),
        );
      }
    }

    const topicPairs = [
      ['handoffs', { $: 'TopicHandoffs' }],
      ['preview', { $: 'TopicPreview' }],
      ['schedule', { $: 'TopicSchedule' }],
      ['generative-ui', { $: 'TopicGenerativeUi' }],
      ['unknown', { $: 'TopicUnknown' }],
    ] as const;
    const tool = guideTool('darwin');
    for (const [topic, bendTopic] of topicPairs) {
      const bendValid = Boolean(cc.guide_topic_valid!(bendTopic));
      const tsValid = (RELAY_GUIDE_TOPICS as readonly string[]).includes(topic);
      expect(tsValid, `topic:${topic}`).toBe(bendValid);
      const res = await tool.run!({ topic }, {} as never);
      expect(!res.isError, `tool:${topic}`).toBe(bendValid);
      if (bendValid) {
        expect(res.text).toBe(relayGuide(topic as (typeof RELAY_GUIDE_TOPICS)[number], 'darwin'));
      }
    }
  });

  it('cross-checks Bend accessible technical communication laws against real TS code', async () => {
    const focus = await load('focus');
    const { resolveTechDepth, delegateUiAllowed, delegateAskAllowed, explainSideActionAllowed, planTechDefaultsBlocking } =
      await import('../src/shared/communication');

    const depthToBend = {
      plain: { $: 'DepthPlain' },
      balanced: { $: 'DepthBalanced' },
      technical: { $: 'DepthTechnical' },
    } as const;
    const tagToDepth = {
      DepthPlain: 'plain',
      DepthBalanced: 'balanced',
      DepthTechnical: 'technical',
    } as const;
    const optDepths = [undefined, 'plain', 'balanced', 'technical'] as const;
    const depths = ['plain', 'balanced', 'technical'] as const;
    const optToBend = (d: (typeof optDepths)[number]) => (d ? { $: 'DepthSome', val: depthToBend[d] } : { $: 'DepthNone' });

    for (const c of optDepths) {
      for (const p of optDepths) {
        for (const g of depths) {
          const tsRes = resolveTechDepth(c, p, g);
          const bendRes = focus.resolve_tech_depth!(optToBend(c), optToBend(p), depthToBend[g]) as { $: keyof typeof tagToDepth };
          expect(tsRes, `depth:${c}/${p}/${g}`).toBe(tagToDepth[bendRes.$]);
        }
      }
    }

    const bools = [false, true] as const;
    for (const waiting of bools) {
      for (const plainMode of bools) {
        for (const running of bools) {
          for (const connected of bools) {
            for (const unattended of bools) {
              for (const restrictedCard of bools) {
                const tsUi = delegateUiAllowed({ waiting, plainMode, running, connected, unattended, restrictedCard });
                const bendUi = Boolean(focus.delegate_ui_allowed!(waiting, plainMode, running, connected, unattended, restrictedCard));
                expect(tsUi, `ui:${waiting}/${plainMode}/${running}/${connected}/${unattended}/${restrictedCard}`).toBe(bendUi);
              }
            }
          }
        }
      }
    }

    for (const waiting of bools) {
      for (const running of bools) {
        for (const connected of bools) {
          for (const unattended of bools) {
            for (const restrictedCard of bools) {
              const tsAsk = delegateAskAllowed({ waiting, running, connected, unattended, restrictedCard });
              const bendAsk = Boolean(focus.delegate_ask_allowed!(waiting, running, connected, unattended, restrictedCard));
              expect(tsAsk, `ask:${waiting}/${running}/${connected}/${unattended}/${restrictedCard}`).toBe(bendAsk);
            }
          }
        }
      }
    }

    for (const replyExists of bools) {
      for (const isAgentReply of bools) {
        for (const isDone of bools) {
          for (const isPassed of bools) {
            for (const hasReplyText of bools) {
              for (const afterCutoff of bools) {
                for (const memberPresent of bools) {
                  for (const threadBusy of bools) {
                    for (const convDeleted of bools) {
                      for (const budgetExceeded of bools) {
                        const tsExplain = explainSideActionAllowed({
                          replyExists,
                          isAgentReply,
                          isDone,
                          isPassed,
                          hasReplyText,
                          afterCutoff,
                          memberPresent,
                          threadBusy,
                          convDeleted,
                          budgetExceeded,
                        });
                        const bendExplain = Boolean(
                          focus.explain_side_action_allowed!(
                            replyExists,
                            isAgentReply,
                            isDone,
                            isPassed,
                            hasReplyText,
                            afterCutoff,
                            memberPresent,
                            threadBusy,
                            convDeleted,
                            budgetExceeded,
                          ),
                        );
                        expect(tsExplain).toBe(bendExplain);
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    for (const td of bools) {
      for (const oq of bools) {
        expect(planTechDefaultsBlocking(td, oq)).toBe(Boolean(focus.plan_tech_defaults_blocking!(td, oq)));
      }
    }
  });

  it('cross-checks shared-page focus folding and zero-JS clipping invariants exhaustively against focus.bend', async () => {
    const focus = await load('focus');
    const bools = [false, true];
    // Exhaustive 2^8 = 256 combinations for sharedReplyFolds.
    for (let bits = 0; bits < 1 << 8; bits++) {
      const [isAgent, passed, live, waiting, flaggedVal, failed, hasVisibleDetail, hasLeadCut] = Array.from({ length: 8 }, (_, i) =>
        Boolean(bits & (1 << i)),
      );
      expect(Boolean(focus.shared_reply_folds!(isAgent, passed, live, waiting, flaggedVal, failed, hasVisibleDetail, hasLeadCut))).toBe(
        sharedReplyFolds({
          isAgent: isAgent!,
          passed: passed!,
          live: live!,
          waiting: waiting!,
          flagged: flaggedVal!,
          failed: failed!,
          hasVisibleDetail: hasVisibleDetail!,
          hasLeadCut: hasLeadCut!,
        }),
      );
    }

    // Exhaustive 2^4 = 16 combinations for sharedReplyClipped and every segment kind for sharedSegmentHidden.
    const kinds: Record<Segment['kind'], { tag: string; notable?: boolean }> = {
      text: { tag: 'SegText' },
      activity: { tag: 'SegActivity' },
      todo: { tag: 'SegTodo' },
      approval: { tag: 'SegAsk' },
      approvals: { tag: 'SegApprovals', notable: false },
      outbox: { tag: 'SegAsk' },
      handover: { tag: 'SegAsk' },
      secrets: { tag: 'SegAsk' },
      command: { tag: 'SegAsk' },
      'command-changed': { tag: 'SegAsk' },
      steps: { tag: 'SegAsk' },
      interactive: { tag: 'SegAsk' },
      ui: { tag: 'SegAsk' },
      schedule: { tag: 'SegAsk' },
      'member-handoff': { tag: 'SegAsk' },
      progress: { tag: 'SegNote' },
      memory: { tag: 'SegNote' },
      'memory-recalled': { tag: 'SegActivity' },
      task: { tag: 'SegNote' },
      notice: { tag: 'SegNote' },
      job: { tag: 'SegNote' },
      'html-widget': { tag: 'SegNote' },
    };

    for (const folds of bools) {
      for (const hasSupport of bools) {
        for (const detailsOpen of bools) {
          for (const quoteTargeted of bools) {
            expect(Boolean(focus.shared_reply_clipped!(folds, hasSupport, detailsOpen, quoteTargeted))).toBe(
              sharedReplyClipped({ folds, hasSupport, detailsOpen, quoteTargeted }),
            );
            for (const [kind, spec] of Object.entries(kinds) as [Segment['kind'], { tag: string; notable?: boolean }][]) {
              const notableCases = kind === 'approvals' ? bools : [false];
              for (const notable of notableCases) {
                const bendKind = kind === 'approvals' ? { $: spec.tag, notable } : { $: spec.tag };
                for (const answer of bools) {
                  expect(Boolean(focus.shared_segment_hidden!(folds, hasSupport, detailsOpen, quoteTargeted, bendKind, answer))).toBe(
                    sharedSegmentHidden({ folds, hasSupport, detailsOpen, quoteTargeted, kind, answer, notable }),
                  );
                }
              }
            }
          }
        }
      }
    }

    // Verify the actual SHARE_CSS implementation matches the modeled `:has()`, `[open]`, `:target`, and `@supports` gates.
    const { SHARE_CSS, SHARE_FOCUS_FOLD } = await import('../src/web/share');
    expect(SHARE_CSS).toContain(`.${SHARE_FOCUS_FOLD.details} { display: none; }`);
    expect(SHARE_CSS).toContain(
      `.msg-agent:has(> .msg-body > .${SHARE_FOCUS_FOLD.details}:not([open])):not(:has(:target)) .${SHARE_FOCUS_FOLD.detail}`,
    );
    expect(SHARE_CSS).toContain(
      `.msg-agent:has(> .msg-body > .${SHARE_FOCUS_FOLD.details}:not([open])):not(:has(:target)) .${SHARE_FOCUS_FOLD.answer}.${SHARE_FOCUS_FOLD.cut}`,
    );
    expect(SHARE_CSS).toContain(`.msg-agent:has(:target) > .msg-body > .${SHARE_FOCUS_FOLD.details} {`);
  });

  it('cross-checks shared-page round digest visibility, section exclusions, and placement against focus.bend', async () => {
    const focus = await load('focus');
    const bools = [false, true];
    const parts: [SharedDigestPart, { $: string }][] = [
      ['reviewSummary', { $: 'PartReviewSummary' }],
      ['reviewNote', { $: 'PartReviewNote' }],
      ['memberLines', { $: 'PartMemberLines' }],
      ['needs', { $: 'PartNeeds' }],
      ['noReviewHint', { $: 'PartNoReviewHint' }],
      ['audioActions', { $: 'PartAudioActions' }],
    ];

    for (const hasReview of bools) {
      for (const hasReviewNote of bools) {
        for (const memberLines of [0, 1, 2, 3, 4]) {
          const shown = sharedDigestShown({ hasReview, hasReviewNote, memberLines });
          expect(Boolean(focus.shared_digest_shown!(hasReview, hasReviewNote, memberLines))).toBe(shown);
          for (const [part, bendPart] of parts) {
            expect(Boolean(focus.shared_digest_part_shown!(bendPart, hasReview, hasReviewNote, memberLines))).toBe(
              sharedDigestPartShown(part, { hasReview, hasReviewNote, memberLines }),
            );
          }
          for (const endsWithReview of bools) {
            expect(Boolean(focus.shared_digest_before_review!(shown, endsWithReview))).toBe(
              sharedDigestBeforeReview(shown, endsWithReview),
            );
          }
        }
      }
    }

    // Drive real sharedRoundDigest + shareFocusDigest and verify forbidden elements never appear in emitted HTML.
    const { shareFocusDigest } = await import('../src/web/share');
    const { en } = await import('../src/web/locales/en');
    const { zhTW } = await import('../src/web/locales/zh-TW');
    const twoMembers = [
      {
        id: 'u1',
        author: { kind: 'user' as const },
        createdAt: 1,
        parts: [{ type: 'text' as const, text: 'Go' }],
        status: 'done' as const,
      },
      {
        id: 'r1',
        author: { kind: 'agent' as const, agentId: 'a1' },
        agentName: 'Analyst',
        createdAt: 2,
        parts: [{ type: 'text' as const, text: 'First conclusion. Details.' }],
        status: 'done' as const,
      },
      {
        id: 'r2',
        author: { kind: 'agent' as const, agentId: 'a2' },
        agentName: 'Reviewer',
        createdAt: 3,
        parts: [{ type: 'text' as const, text: 'Second conclusion. More.' }],
        status: 'done' as const,
      },
    ];
    const digest = sharedRoundDigest(twoMembers);
    expect(digest).toBeDefined();
    // Single-member round without review yields no shared digest (matches shared_digest_shown(false, false, 1)).
    expect(sharedRoundDigest(twoMembers.slice(0, 2))).toBeUndefined();
    // Ready review suppresses skipped/failed review note and places digest before the trailing review.
    const readyReview = {
      id: 'v1',
      author: { kind: 'system' as const },
      createdAt: 4,
      parts: [],
      status: 'done' as const,
      review: { status: 'ready' as const, lead: { provider: 'claude' as const }, summary: 'Agreed.', highlights: [] },
    };
    const skippedReview = {
      id: 'v0',
      author: { kind: 'system' as const },
      createdAt: 3.5,
      parts: [],
      status: 'done' as const,
      review: { status: 'skipped' as const, lead: { provider: 'claude' as const } },
    };
    const withReady = sharedRoundDigest([...twoMembers, skippedReview, readyReview]);
    expect(withReady).toMatchObject({ review: { id: 'v1', summary: 'Agreed.' }, beforeReviewId: 'v0' });
    expect(withReady?.reviewNote).toBeUndefined();
    const withSkipped = sharedRoundDigest([...twoMembers.slice(0, 2), skippedReview]);
    expect(withSkipped).toMatchObject({ reviewNote: 'skipped', lines: [], beforeReviewId: 'v0' });
    expect(withSkipped?.review).toBeUndefined();

    for (const loc of [en, zhTW]) {
      for (const d of [digest!, withReady!, withSkipped!]) {
        const html = shareFocusDigest({ digest: d, logo: '<svg></svg>', words: loc.focus });
        expect(html).toContain('class="focus-digest"');
        expect(html).toContain(loc.focus.digest);
        expect(html).not.toContain('focus-hint');
        expect(html).not.toContain(loc.focus.noReview);
        expect(html).not.toContain('focus-digest-actions');
        expect(html).not.toContain('focus-digest-listen-btn');
        expect(html).not.toContain(loc.tts.listenDigest);
        expect(html).not.toContain(loc.tts.briefing);
        expect(html).not.toContain('focus-needs');
        expect(html).not.toContain('<button');
      }
    }
  });

  it('cross-checks cloud agent browser-first login method ordering against bend/features.bend', async () => {
    const features = await load('features');
    const { openDatabase } = await import('../src/server/db');
    const { SettingsStore } = await import('../src/server/settings');
    const { ProviderService, loginMethodSpecs, orderLoginMethods } = await import('../src/server/providers');
    type Flow = 'none' | 'browser' | 'device' | 'other';
    const toBendFlow = (f: Flow) => ({
      $: f === 'browser' ? 'LoginBrowser' : f === 'device' ? 'LoginDevice' : f === 'other' ? 'LoginOther' : 'LoginNone',
    });

    // 1. Exhaustive cross-check of orderLoginMethods() against login_method_order() over all synthetic
    //    (first, second) flow pairs for cloud providers and empty lists for non-cloud providers.
    const flows: Flow[] = ['none', 'browser', 'device', 'other'];
    for (const rawFirst of flows) {
      for (const rawSecond of flows) {
        if (rawFirst === 'none' && rawSecond !== 'none') continue;
        const rawKinds = [rawFirst, rawSecond].filter((f): f is Exclude<Flow, 'none'> => f !== 'none');
        const hasBrowser = rawKinds.includes('browser');
        const hasDevice = rawKinds.includes('device');

        // Cloud provider: orderLoginMethods()
        const ordered = orderLoginMethods(rawKinds.map((kind, i) => ({ id: `m${i}`, kind })));
        const tsFirst: Flow = ordered[0]?.kind ?? 'none';
        const tsSecond: Flow = ordered[1]?.kind ?? 'none';
        const bendOrder = features.login_method_order!(true, hasBrowser, hasDevice, toBendFlow(rawFirst), toBendFlow(rawSecond));
        const bendFirst = (features.login_order_first!(bendOrder) as { $: string }).$;
        const bendSecond = (features.login_order_second!(bendOrder) as { $: string }).$;
        expect(toBendFlow(tsFirst).$, `cloud first (${rawFirst}, ${rawSecond})`).toBe(bendFirst);
        expect(toBendFlow(tsSecond).$, `cloud second (${rawFirst}, ${rawSecond})`).toBe(bendSecond);

        // Non-cloud provider always yields empty methods.
        const bendNonCloud = features.login_method_order!(false, hasBrowser, hasDevice, toBendFlow(rawFirst), toBendFlow(rawSecond));
        expect((features.login_order_first!(bendNonCloud) as { $: string }).$).toBe('LoginNone');
        expect((features.login_order_second!(bendNonCloud) as { $: string }).$).toBe('LoginNone');
      }
    }

    // 1b. 3-element synthetic inputs (e.g. ['other', 'device', 'browser']) still place browser 1st and device 2nd whenever both exist.
    const nonEmptyFlows: Exclude<Flow, 'none'>[] = ['browser', 'device', 'other'];
    for (const a of nonEmptyFlows) {
      for (const b of nonEmptyFlows) {
        for (const c of nonEmptyFlows) {
          const rawKinds = [a, b, c];
          const hasBrowser = rawKinds.includes('browser');
          const hasDevice = rawKinds.includes('device');
          const ordered = orderLoginMethods(rawKinds.map((kind, i) => ({ id: `m${i}`, kind })));
          expect(ordered).toHaveLength(3);
          const bendOrder = features.login_method_order!(true, hasBrowser, hasDevice, toBendFlow(a), toBendFlow(b));
          expect(toBendFlow(ordered[0]!.kind).$, `3-elem first (${a}, ${b}, ${c})`).toBe(
            (features.login_order_first!(bendOrder) as { $: string }).$,
          );
          expect(toBendFlow(ordered[1]!.kind).$, `3-elem second (${a}, ${b}, ${c})`).toBe(
            (features.login_order_second!(bendOrder) as { $: string }).$,
          );
        }
      }
    }

    // 2. Drive the real ProviderService.loginMethods() and loginMethodSpecs() for every provider.
    const db = openDatabase(':memory:');
    try {
      const service = new ProviderService(new SettingsStore(db));
      const allProviders: Provider[] = [...PROVIDERS, 'acp:custom-test'];
      for (const p of allProviders) {
        const isCloud = isCloudProvider(p);
        const specs = loginMethodSpecs(p);
        const apiMethods = service.loginMethods(p);
        expect(
          apiMethods.map((m) => m.id),
          `${p} API matches specs`,
        ).toEqual(specs.map((s) => s.id));

        const hasBrowser = specs.some((s) => s.kind === 'browser');
        const hasDevice = specs.some((s) => s.kind === 'device');
        const first: Flow = specs[0]?.kind ?? 'none';
        const second: Flow = specs[1]?.kind ?? 'none';

        const bendOrder = features.login_method_order!(isCloud, hasBrowser, hasDevice, toBendFlow(first), toBendFlow(second));
        expect(toBendFlow(first).$, `${p} first flow`).toBe((features.login_order_first!(bendOrder) as { $: string }).$);
        expect(toBendFlow(second).$, `${p} second flow`).toBe((features.login_order_second!(bendOrder) as { $: string }).$);

        if (isCloud && hasBrowser && hasDevice) {
          expect(specs[0]?.kind, `${p} must put browser first`).toBe('browser');
          expect(specs[1]?.kind, `${p} must put device second`).toBe('device');
        }
      }
      // Concrete assertions for every cloud provider.
      expect(service.loginMethods('codex').map((m) => m.id)).toEqual(['browser', 'device']);
      expect(service.loginMethods('grok').map((m) => m.id)).toEqual(['oauth', 'device']);
      expect(service.loginMethods('claude').map((m) => m.id)).toEqual(['claudeai', 'console']);
      expect(service.loginMethods('antigravity').map((m) => m.id)).toEqual(['google']);
      expect(service.loginMethods('copilot').map((m) => m.id)).toEqual(['device']);
      expect(service.loginMethods('muse').map((m) => m.id)).toEqual(['meta']);
      for (const p of OPEN_PROVIDERS) expect(service.loginMethods(p)).toEqual([]);
      expect(service.loginMethods('acp:custom-test')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('cross-checks Bend remote preview domain resolution, isolation gate, save validation, and CSP guard against real TS code', async () => {
    const sec = await load('security');
    const { remotePreviewFailureReason, resolvePreviewDomain, validatePreviewDomain } = await import('../src/shared/previewDomain');
    const { previewAddress } = await import('../src/server/previewTarget');
    const { previewFramePolicy } = await import('../src/server/ports');
    const { PREVIEW_REMOTE_DOMAIN } = await import('../src/shared/types');

    const bools = [false, true] as const;

    // 1. Exhaustive 2^2 cross-check of preview_domain_resolve against resolvePreviewDomain() and real SettingsStore.
    const sourceTag = { saved: 'SavedDomain', env: 'EnvDomain', unset: 'UnsetDomain' } as const;
    for (const savedValid of bools) {
      for (const envValid of bools) {
        const saved = savedValid ? 'saved.preview.net' : 'https://bad';
        const env = envValid ? 'env.preview.net' : '*.bad.net';
        const tsRes = resolvePreviewDomain(saved, env);
        const bendTag = (sec.preview_domain_resolve!(savedValid, envValid) as { $: string }).$;
        expect(sourceTag[tsRes.source], `resolve:${savedValid}/${envValid}`).toBe(bendTag);

        const db = openDatabase(':memory:');
        try {
          const settings = new SettingsStore(db);
          db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('preview_domain', ?)").run(saved);
          const view = settings.previewDomainView(env);
          expect(sourceTag[view.source], `store:${savedValid}/${envValid}`).toBe(bendTag);
        } finally {
          db.close();
        }
      }
    }

    // 2. Exhaustive 2^4 cross-check of remote_preview_gate against remotePreviewFailureReason() and previewAddress().
    for (const isLocal of bools) {
      for (const isHttps of bools) {
        for (const domainValid of bools) {
          for (const sharesSite of bools) {
            const parent = new URL(`${isHttps ? 'https' : 'http'}://${isLocal ? 'localhost:8787' : 'relay.my-tailnet.ts.net'}`);
            const domain = !domainValid ? undefined : sharesSite ? 'preview.my-tailnet.ts.net' : 'preview.other-site.net';
            const reason = remotePreviewFailureReason(parent, domain);
            const tsTag =
              reason === undefined
                ? isLocal
                  ? 'PreviewAllowLocal'
                  : 'PreviewAllowRemote'
                : reason === 'not-https'
                  ? 'PreviewDenyNotHttps'
                  : reason === 'same-site'
                    ? 'PreviewDenySameSite'
                    : 'PreviewDenyMissingDomain';
            const bendTag = (sec.remote_preview_gate!(isLocal, isHttps, domainValid, sharesSite) as { $: string }).$;
            expect(tsTag, `gate:${isLocal}/${isHttps}/${domainValid}/${sharesSite}`).toBe(bendTag);

            if (bendTag === 'PreviewAllowLocal' || bendTag === 'PreviewAllowRemote') {
              const out = previewAddress(parent, 8787, domain);
              expect(out.protocol).toBe(isLocal ? 'http:' : 'https:');
            } else {
              expect(() => previewAddress(parent, 8787, domain)).toThrowError(
                expect.objectContaining({ status: 400, code: PREVIEW_REMOTE_DOMAIN }),
              );
            }
          }
        }
      }
    }
    for (const malformed of ['https://bad.example.net', '*.example.net', 'sub.localhost']) {
      expect(remotePreviewFailureReason(new URL('https://relay.my-tailnet.ts.net'), malformed)).toBe('missing');
    }

    // 3. Exhaustive 2^4 cross-check of preview_domain_save_allowed against validatePreviewDomain() and SettingsStore.setPreviewDomain().
    for (const syntaxValid of bools) {
      for (const isLocalhost of bools) {
        for (const parentIsLocal of bools) {
          for (const sharesSite of bools) {
            const raw = isLocalhost
              ? 'sub.localhost'
              : !syntaxValid
                ? 'https://preview.other.net'
                : sharesSite
                  ? 'preview.my-tailnet.ts.net'
                  : 'preview.other-site.net';
            const parentHost = parentIsLocal ? 'localhost:8787' : 'relay.my-tailnet.ts.net';
            const tsOk = validatePreviewDomain(raw, parentHost).ok;
            const bendOk = Boolean(sec.preview_domain_save_allowed!(syntaxValid, isLocalhost, parentIsLocal, sharesSite));
            expect(tsOk, `save:${syntaxValid}/${isLocalhost}/${parentIsLocal}/${sharesSite}`).toBe(bendOk);

            const db = openDatabase(':memory:');
            try {
              const settings = new SettingsStore(db);
              const res = settings.setPreviewDomain(raw, { parentHost, envDomain: undefined });
              expect(!('error' in res), `store-save:${syntaxValid}/${isLocalhost}/${parentIsLocal}/${sharesSite}`).toBe(bendOk);
            } finally {
              db.close();
            }
          }
        }
      }
    }

    // 4. Exhaustive 2^2 cross-check of csp_includes_preview_domain against previewFramePolicy().
    for (const syntaxValid of bools) {
      for (const isLocalhost of bools) {
        const domain = isLocalhost ? 'sub.localhost' : syntaxValid ? 'preview.other-site.net' : 'preview.net; script-src *';
        const policy = previewFramePolicy(8787, domain);
        const tsIncluded = policy.includes(' https://*.');
        const bendIncluded = Boolean(sec.csp_includes_preview_domain!(syntaxValid, isLocalhost));
        expect(tsIncluded, `csp:${syntaxValid}/${isLocalhost}`).toBe(bendIncluded);
      }
    }

    // 5. Exhaustive 2^2 cross-check of preview_tls_bind_allowed against previewTlsBindAllowed().
    const { previewTlsBindAllowed } = await import('../src/shared/previewDomain');
    const { isLocalhostPreviewHost, isManagedRemotePreviewHost, previewProbePathMatch, previewTlsRequestAllowed, probeHostMatches } =
      await import('../src/server/previewTls');
    for (const isTailscale of bools) {
      for (const portOk of bools) {
        const ip = isTailscale ? '100.88.12.34' : '0.0.0.0';
        const port = portOk ? 8444 : 443;
        expect(previewTlsBindAllowed(ip, port), `bind:${isTailscale}/${portOk}`).toBe(
          Boolean(sec.preview_tls_bind_allowed!(isTailscale, portOk)),
        );
      }
    }

    // 6. Exhaustive 2^4 cross-check of preview_tls_request_allowed against previewTlsRequestAllowed()
    //    plus concrete host/probe helper invariants (rejects *.localhost, @, wrong port, UTF-8 RangeError).
    for (const isRemotePreviewHost of bools) {
      for (const isLocalhostHost of bools) {
        for (const isValidProbe of bools) {
          for (const probeHostOk of bools) {
            expect(
              previewTlsRequestAllowed(isRemotePreviewHost, isLocalhostHost, isValidProbe, probeHostOk),
              `req:${isRemotePreviewHost}/${isLocalhostHost}/${isValidProbe}/${probeHostOk}`,
            ).toBe(Boolean(sec.preview_tls_request_allowed!(isRemotePreviewHost, isLocalhostHost, isValidProbe, probeHostOk)));
          }
        }
      }
    }
    expect(isLocalhostPreviewHost('p-abc123.localhost:8787')).toBe(true);
    expect(isManagedRemotePreviewHost('p-abc123.localhost:8444', 'my-relay.duckdns.org', 8444)).toBe(false);
    expect(isManagedRemotePreviewHost('user@p-abc123.my-relay.duckdns.org:8444', 'my-relay.duckdns.org', 8444)).toBe(false);
    expect(isManagedRemotePreviewHost('p-abc123.my-relay.duckdns.org:9999', 'my-relay.duckdns.org', 8444)).toBe(false);
    expect(isManagedRemotePreviewHost('p-abc123.my-relay.duckdns.org:8444', 'my-relay.duckdns.org', 8444)).toBe(true);
    expect(probeHostMatches('p-check-1.example.net:443', 'p-check-1.example.net', 443)).toBe(true);
    expect(probeHostMatches('evil.invalid:8444', 'p-check-1.example.net:8444', 8444)).toBe(false);
    expect(
      previewProbePathMatch(`/.well-known/relay-preview-check/${'é'.repeat(32)}`, {
        nonce: 'a'.repeat(32),
        expiresAt: Date.now() + 10_000,
      }),
    ).toBe(false);

    // 7. Exhaustive 2^4 cross-check of csp_preview_port_suffix against previewFramePolicy().
    for (const syntaxValid of bools) {
      for (const isLocalhost of bools) {
        for (const portOk of bools) {
          for (const isDefault443 of bools) {
            const domain = isLocalhost ? 'sub.localhost' : syntaxValid ? 'my-relay.duckdns.org' : 'bad; script-src *';
            const httpsPort = isDefault443 ? 443 : portOk ? 8444 : 80;
            const policy = previewFramePolicy(8787, domain, httpsPort);
            const hasPortSuffix = / https:\/\/\*\.[^ ]+:\d+/.test(policy);
            expect(hasPortSuffix, `csp-port:${syntaxValid}/${isLocalhost}/${portOk}/${isDefault443}`).toBe(
              Boolean(sec.csp_preview_port_suffix!(syntaxValid, isLocalhost, portOk, isDefault443)),
            );
          }
        }
      }
    }
  });

  it('cross-checks Action Guard monotone tightening, Gateway full-access override, and Inbound Channel gating against bend/workspace_ops.bend', async () => {
    const workOps = await load('workspace_ops');
    const { evaluateActionGuard, channelEventAccepted } = await import('../src/shared/workspaceOps');
    const { ToolGateway } = await import('../src/server/gateway');
    const tiers = ['read', 'act', 'send'] as const;
    const perms = ['read-only', 'edit', 'full'] as const;
    const bools = [false, true] as const;

    const bendTier = (t: (typeof tiers)[number]) =>
      t === 'read' ? { $: 'GuardRead' } : t === 'act' ? { $: 'GuardAct' } : { $: 'GuardSend' };
    const bendPerm = (p: (typeof perms)[number]) =>
      p === 'read-only' ? { $: 'GwPermReadOnly' } : p === 'edit' ? { $: 'GwPermEdit' } : { $: 'GwPermFull' };
    const tierTag = (t: (typeof tiers)[number]) => (t === 'read' ? 'GuardRead' : t === 'act' ? 'GuardAct' : 'GuardSend');

    // 1. Exhaustive 3x3 cross-check of tighten_tier against evaluateActionGuard()
    for (const base of tiers) {
      for (const ruleTier of tiers) {
        const tsRes = evaluateActionGuard('test_tool', base, [
          { id: 'r', toolPattern: '*test*', label: 'Test', reason: 'Why', tier: ruleTier, enabled: true, createdAt: 1, updatedAt: 1 },
        ]);
        const bendRes = workOps.tighten_tier!(bendTier(base), bendTier(ruleTier)) as { $: string };
        expect(tierTag(tsRes.tier), `tighten:${base}/${ruleTier}`).toBe(bendRes.$);
      }
    }

    // 2. Exhaustive 3 x 2 x 3 x 3 x 2 x 2 cross-check of gateway_guarded_decision against real ToolGateway.call()
    const tmpDir = mkdtempSync(join(tmpdir(), 'relay-bend-workops-'));
    try {
      for (const baseTier of tiers) {
        for (const ruleMatched of bools) {
          for (const ruleTier of tiers) {
            for (const perm of perms) {
              for (const canAsk of bools) {
                for (const unattended of bools) {
                  const bendOut = (
                    workOps.gateway_guarded_decision!(
                      bendTier(baseTier),
                      ruleMatched,
                      bendTier(ruleTier),
                      bendPerm(perm),
                      canAsk,
                      unattended,
                    ) as { $: string }
                  ).$;

                  const gw = new ToolGateway(tmpDir, tmpDir, () => undefined);
                  if (ruleMatched) {
                    gw.actionGuard = (name, bt) => {
                      const ev = evaluateActionGuard(name, bt, [
                        {
                          id: 'g',
                          toolPattern: '*',
                          label: 'Guard',
                          reason: 'Guard reason',
                          tier: ruleTier,
                          enabled: true,
                          createdAt: 1,
                          updatedAt: 1,
                        },
                      ]);
                      return { tier: ev.tier, label: ev.matchedRule?.label, reason: ev.matchedRule?.reason };
                    };
                  }
                  let outcome = '';
                  const tool = {
                    name: 'probe_tool',
                    group: 'browser' as const,
                    tier: baseTier,
                    description: 'Probe',
                    inputSchema: { type: 'object', properties: {} },
                    describe: () => ({ title: 'Probe tool' }),
                    run: async () => {
                      outcome = 'GwRun';
                      return { text: 'ok' };
                    },
                    send: async () => 'sent',
                  };
                  const ctx = {
                    convId: 'c',
                    agentId: 'a',
                    agentName: 'Claude',
                    messageId: 'm',
                    cwd: tmpDir,
                    permission: perm,
                    unattended,
                    signal: new AbortController().signal,
                    ...(canAsk
                      ? {
                          ask: async () => {
                            outcome = 'GwAsk';
                            return { allow: false };
                          },
                        }
                      : {}),
                    toOutbox: (item: { tool: string; title: string; preview: { fields: { label: string; value: string }[] } }) => {
                      outcome = 'GwOutbox';
                      return {
                        id: 'o1',
                        convId: 'c',
                        messageId: 'm',
                        agentId: 'a',
                        agentName: 'Claude',
                        tool: item.tool,
                        title: item.title,
                        preview: item.preview,
                        status: 'pending' as const,
                        createdAt: 1,
                      };
                    },
                  };
                  const res = await gw.call(tool, {}, ctx);
                  if (!outcome && res.isError) outcome = 'GwRefuse';
                  expect(outcome, `gw:${baseTier}/${ruleMatched}/${ruleTier}/${perm}/${canAsk}/${unattended}`).toBe(bendOut);
                }
              }
            }
          }
        }
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }

    // 3. Exhaustive 2x2 cross-check of channel_event_accepted against channelEventAccepted()
    for (const hasFilter of bools) {
      for (const matches of bools) {
        const filter = hasFilter ? 'order.paid, support.ticket' : '';
        const eventType = matches ? 'ORDER.PAID' : 'other.event';
        expect(channelEventAccepted(filter, eventType), `filter:${hasFilter}/${matches}`).toBe(
          Boolean(workOps.channel_event_accepted!(hasFilter, matches)),
        );
      }
    }

    // 4. Exhaustive 2^5 cross-check of isolated_ingress_allowed against isolatedIngressAllowed()
    const { isolatedIngressAllowed, channelAuthAccepted } = await import('../src/shared/workspaceOps');
    for (const isPost of bools) {
      for (const isIngestPath of bools) {
        for (const isJson of bools) {
          for (const bodyWithinLimit of bools) {
            for (const authOk of bools) {
              const tsOk = isolatedIngressAllowed({
                method: isPost ? 'POST' : 'GET',
                path: isIngestPath ? '/api/channels/5aa2d865-cb69-4fbc-8969-29a9c10b2496/ingest' : '/api/settings',
                contentType: isJson ? 'application/json; charset=utf-8' : 'text/plain',
                bodyWithinLimit,
                authOk,
              });
              expect(tsOk, `ingress:${isPost}/${isIngestPath}/${isJson}/${bodyWithinLimit}/${authOk}`).toBe(
                Boolean(workOps.isolated_ingress_allowed!(isPost, isIngestPath, isJson, bodyWithinLimit, authOk)),
              );
            }
          }
        }
      }
    }

    // 5. Exhaustive 2^4 cross-check of channel_auth_accepted against channelAuthAccepted()
    for (const enabled of bools) {
      for (const bearerMatch of bools) {
        for (const hmacConfigured of bools) {
          for (const hmacValid of bools) {
            const tsOk = channelAuthAccepted({ enabled, bearerMatch, hmacConfigured, hmacValid });
            expect(tsOk, `auth:${enabled}/${bearerMatch}/${hmacConfigured}/${hmacValid}`).toBe(
              Boolean(workOps.channel_auth_accepted!(enabled, bearerMatch, hmacConfigured, hmacValid)),
            );
          }
        }
      }
    }
  });

  it('cross-checks coaching.bend exhaustively against src/shared/coaching.ts', async () => {
    const coach = await load('coaching');
    const {
      evaluateCoachingStages,
      nextCoachingStage,
      selectCoachingNudge,
      coachingHomeCardVisible,
      coachingNewChatPlaybooksVisible,
      coachingBriefCoachActive,
      coachingFocusTipVisible,
    } = await import('../src/shared/coaching');
    const bools = [false, true] as const;

    const stageMap: Record<string, string | null> = {
      StageNone: null,
      StageDelegate: 'delegate',
      StageOrchestrate: 'orchestrate',
      StageTrust: 'trust',
      StageCompound: 'compound',
    };
    const nudgeMap: Record<string, string | null> = {
      NudgeNone: null,
      NudgeTryFolder: 'try-folder',
      NudgeTryTeamReview: 'try-team-review',
      NudgeSplitProject: 'split-project',
      NudgeSaveMemory: 'save-memory',
      NudgeAutomateRepeat: 'automate-repeat',
      NudgeTryBranch: 'try-branch',
    };

    // 1. Exhaustive stage evaluators + next_stage
    for (const att of bools) {
      for (const chg of bools) {
        const stages = evaluateCoachingStages({
          completedChats: 0,
          editableCompletedChats: 1,
          chatsWithAttachments: att ? 1 : 0,
          repliesWithFileChanges: chg ? 1 : 0,
          multiMemberChats: 0,
          reviewedChats: 0,
          branchedChats: 0,
          sideFollowUpCount: 0,
          longStandaloneChats: 0,
          memoryCount: 0,
          userMemoryCount: 0,
          customTemplateCount: 0,
          scheduleCount: 0,
          projectCount: 0,
        });
        expect(stages[0]!.done).toBe(Boolean(coach.evaluate_stage_delegate!(att, chg)));
      }
    }
    for (const multi of bools) {
      for (const rev of bools) {
        const stages = evaluateCoachingStages({
          completedChats: 0,
          editableCompletedChats: 0,
          chatsWithAttachments: 0,
          repliesWithFileChanges: 0,
          multiMemberChats: multi ? 1 : 0,
          reviewedChats: rev ? 1 : 0,
          branchedChats: 0,
          sideFollowUpCount: 0,
          longStandaloneChats: 0,
          memoryCount: 0,
          userMemoryCount: 0,
          customTemplateCount: 0,
          scheduleCount: 0,
          projectCount: 0,
        });
        expect(stages[1]!.done).toBe(Boolean(coach.evaluate_stage_orchestrate!(multi, rev)));
      }
    }
    for (const chg of bools) {
      for (const br of bools) {
        for (const sf of bools) {
          const stages = evaluateCoachingStages({
            completedChats: 0,
            editableCompletedChats: 1,
            chatsWithAttachments: 0,
            repliesWithFileChanges: chg ? 1 : 0,
            multiMemberChats: 0,
            reviewedChats: 0,
            branchedChats: br ? 1 : 0,
            sideFollowUpCount: sf ? 1 : 0,
            longStandaloneChats: 0,
            memoryCount: 0,
            userMemoryCount: 0,
            customTemplateCount: 0,
            scheduleCount: 0,
            projectCount: 0,
          });
          expect(stages[2]!.done).toBe(Boolean(coach.evaluate_stage_trust!(chg, br, sf)));
        }
      }
    }
    for (const userMem of bools) {
      for (const tpl of bools) {
        for (const sch of bools) {
          for (const prj of bools) {
            const stages = evaluateCoachingStages({
              completedChats: 0,
              editableCompletedChats: 0,
              chatsWithAttachments: 0,
              repliesWithFileChanges: 0,
              multiMemberChats: 0,
              reviewedChats: 0,
              branchedChats: 0,
              sideFollowUpCount: 0,
              longStandaloneChats: 0,
              memoryCount: 1,
              userMemoryCount: userMem ? 1 : 0,
              customTemplateCount: tpl ? 1 : 0,
              scheduleCount: sch ? 1 : 0,
              projectCount: prj ? 1 : 0,
            });
            expect(stages[3]!.done).toBe(Boolean(coach.evaluate_stage_compound!(userMem, tpl, sch, prj)));
          }
        }
      }
    }

    for (const d of bools) {
      for (const o of bools) {
        for (const tr of bools) {
          for (const c of bools) {
            const tsNext = nextCoachingStage([
              { id: 'delegate', done: d },
              { id: 'orchestrate', done: o },
              { id: 'trust', done: tr },
              { id: 'compound', done: c },
            ]);
            const bendNext = (coach.next_stage!(d, o, tr, c) as { $: string }).$;
            expect(tsNext).toBe(stageMap[bendNext]);
          }
        }
      }
    }

    // 2. Exhaustive Home card visibility
    for (const enabled of bools) {
      for (const hasReadyMember of bools) {
        for (const allDone of bools) {
          for (const dismissed of bools) {
            const tsVis = coachingHomeCardVisible({
              enabled,
              hasReadyMember,
              completedCount: allDone ? 4 : 2,
              dismissed,
            });
            expect(tsVis).toBe(Boolean(coach.coaching_home_card_visible!(enabled, hasReadyMember, allDone, dismissed)));
          }
        }
      }
    }

    // 2b. Exhaustive New chat 4-playbook strip visibility (all 32 boolean combinations + all 16 stage vectors)
    for (const enabled of bools) {
      for (const snapshotLoaded of bools) {
        for (const allDone of bools) {
          for (const hasQuestion of bools) {
            for (const inProject of bools) {
              const bendVis = Boolean(coach.coaching_new_chat_playbooks_visible!(enabled, snapshotLoaded, allDone, hasQuestion, inProject));
              const counts = allDone ? [4, 5] : [0, 1, 2, 3];
              for (const completedCount of counts) {
                expect(
                  coachingNewChatPlaybooksVisible({
                    enabled,
                    snapshotLoaded,
                    completedCount,
                    hasQuestion,
                    inProject,
                  }),
                ).toBe(bendVis);
              }
            }
          }
        }
      }
    }
    for (const d of bools) {
      for (const o of bools) {
        for (const tr of bools) {
          for (const c of bools) {
            const stages = evaluateCoachingStages({
              completedChats: 0,
              editableCompletedChats: 0,
              chatsWithAttachments: d ? 1 : 0,
              repliesWithFileChanges: 0,
              multiMemberChats: o ? 1 : 0,
              reviewedChats: 0,
              branchedChats: tr ? 1 : 0,
              sideFollowUpCount: 0,
              longStandaloneChats: 0,
              memoryCount: 0,
              userMemoryCount: c ? 1 : 0,
              customTemplateCount: 0,
              scheduleCount: 0,
              projectCount: 0,
            });
            const completedCount = stages.filter((s) => s.done).length;
            const bendAllDone = Boolean(coach.all_stages_done!(d, o, tr, c));
            expect(completedCount === 4).toBe(bendAllDone);
            expect(
              coachingNewChatPlaybooksVisible({
                enabled: true,
                snapshotLoaded: true,
                completedCount,
                hasQuestion: false,
                inProject: false,
              }),
            ).toBe(Boolean(coach.coaching_new_chat_playbooks_visible!(true, true, bendAllDone, false, false)));
          }
        }
      }
    }

    // 3. Exhaustive Brief Coach subordination
    const rounds = [
      { n: 0, bend: { $: 'Rounds0' } },
      { n: 1, bend: { $: 'Rounds1' } },
      { n: 2, bend: { $: 'Rounds2Plus' } },
    ] as const;
    for (const coachingMode of bools) {
      for (const allowClarify of bools) {
        for (const isSchedule of bools) {
          for (const unattended of bools) {
            for (const noClarify of bools) {
              for (const r of rounds) {
                const tsActive = coachingBriefCoachActive({
                  coachingMode,
                  allowClarify,
                  isSchedule,
                  unattended,
                  noClarify,
                  priorClarifyCount: r.n,
                });
                expect(tsActive).toBe(
                  Boolean(coach.brief_coach_active!(coachingMode, allowClarify, isSchedule, unattended, noClarify, r.bend)),
                );
              }
            }
          }
        }
      }
    }

    // 4. Exhaustive Focus tip visibility
    const nudgeVariants = [
      { ts: null, bend: { $: 'NudgeNone' } },
      { ts: 'try-folder' as const, bend: { $: 'NudgeTryFolder' } },
      { ts: 'try-team-review' as const, bend: { $: 'NudgeTryTeamReview' } },
      { ts: 'split-project' as const, bend: { $: 'NudgeSplitProject' } },
      { ts: 'save-memory' as const, bend: { $: 'NudgeSaveMemory' } },
      { ts: 'automate-repeat' as const, bend: { $: 'NudgeAutomateRepeat' } },
      { ts: 'try-branch' as const, bend: { $: 'NudgeTryBranch' } },
    ];
    for (const enabled of bools) {
      for (const running of bools) {
        for (const hasPendingNeed of bools) {
          for (const isSharePage of bools) {
            for (const n of nudgeVariants) {
              expect(coachingFocusTipVisible({ enabled, running, hasPendingNeed, isSharePage, nudge: n.ts })).toBe(
                Boolean(coach.focus_coaching_tip_visible!(enabled, running, hasPendingNeed, isSharePage, n.bend)),
              );
            }
          }
        }
      }
    }

    // 5. Priority, dismissal, and mixed-eligibility cross-check of select_coaching_nudge
    for (const enabled of bools) {
      for (const running of bools) {
        for (const hasPendingNeed of bools) {
          for (const dismissFolder of bools) {
            for (const dismissTeamReview of bools) {
              for (const dismissProject of bools) {
                for (const dismissMemory of bools) {
                  for (const dismissAutomate of bools) {
                    for (const dismissBranch of bools) {
                      const dismissed = new Set<
                        'try-folder' | 'try-team-review' | 'split-project' | 'save-memory' | 'automate-repeat' | 'try-branch'
                      >();
                      if (dismissFolder) dismissed.add('try-folder');
                      if (dismissTeamReview) dismissed.add('try-team-review');
                      if (dismissProject) dismissed.add('split-project');
                      if (dismissMemory) dismissed.add('save-memory');
                      if (dismissAutomate) dismissed.add('automate-repeat');
                      if (dismissBranch) dismissed.add('try-branch');
                      const tsNudge = selectCoachingNudge({
                        enabled,
                        running,
                        hasPendingNeed,
                        dismissed,
                        signals: {
                          completedChats: 5,
                          editableCompletedChats: 5,
                          chatsWithAttachments: 0,
                          repliesWithFileChanges: 0,
                          multiMemberChats: 0,
                          reviewedChats: 0,
                          branchedChats: 0,
                          sideFollowUpCount: 0,
                          longStandaloneChats: 1,
                          memoryCount: 2,
                          userMemoryCount: 0,
                          customTemplateCount: 0,
                          scheduleCount: 0,
                          projectCount: 0,
                        },
                      });
                      const bendNudge = (
                        coach.select_coaching_nudge!(
                          enabled,
                          running,
                          hasPendingNeed,
                          true,
                          dismissFolder,
                          true,
                          dismissTeamReview,
                          true,
                          dismissProject,
                          true,
                          dismissMemory,
                          true,
                          dismissAutomate,
                          true,
                          dismissBranch,
                        ) as { $: string }
                      ).$;
                      expect(tsNudge).toBe(nudgeMap[bendNudge]);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    // 5b. Mixed eligibility combinations of select_coaching_nudge driven by real CoachingSignals
    for (const eligFolder of bools) {
      for (const eligTeamReview of bools) {
        for (const eligProject of bools) {
          for (const eligMemory of bools) {
            for (const eligAutomate of bools) {
              for (const eligBranch of bools) {
                const completedChats = eligAutomate ? 4 : eligMemory || eligBranch ? 3 : eligFolder || eligTeamReview ? 2 : 0;
                const tsNudge = selectCoachingNudge({
                  enabled: true,
                  running: false,
                  hasPendingNeed: false,
                  signals: {
                    completedChats,
                    editableCompletedChats: completedChats,
                    chatsWithAttachments: eligFolder ? 0 : 1,
                    repliesWithFileChanges: 0,
                    multiMemberChats: eligTeamReview ? 0 : 1,
                    reviewedChats: 0,
                    branchedChats: eligBranch ? 0 : 1,
                    sideFollowUpCount: 0,
                    longStandaloneChats: eligProject ? 1 : 0,
                    memoryCount: 1,
                    userMemoryCount: eligMemory ? 0 : 1,
                    customTemplateCount: 0,
                    scheduleCount: eligAutomate ? 0 : 1,
                    projectCount: 0,
                  },
                });
                const bendNudge = (
                  coach.select_coaching_nudge!(
                    true,
                    false,
                    false,
                    completedChats >= 2 && eligFolder,
                    false,
                    completedChats >= 2 && eligTeamReview,
                    false,
                    eligProject,
                    false,
                    completedChats >= 3 && eligMemory,
                    false,
                    completedChats >= 4 && eligAutomate,
                    false,
                    completedChats >= 3 && eligBranch,
                    false,
                  ) as { $: string }
                ).$;
                expect(tsNudge).toBe(nudgeMap[bendNudge]);
              }
            }
          }
        }
      }
    }

    // 7. Exhaustive cross-check of first_run_spotlight_step against firstRunSpotlightStep()
    const { firstRunSpotlightStep } = await import('../src/shared/coaching');
    const routes = [
      { ts: 'home' as const, bend: { $: 'RouteHome' } },
      { ts: 'settings' as const, bend: { $: 'RouteSettings' } },
      { ts: 'new' as const, bend: { $: 'RouteNew' } },
      { ts: 'other' as const, bend: { $: 'RouteOther' } },
    ];
    const stepMap: Record<string, string | null> = {
      SpotlightNone: null,
      SpotlightHomeAddMember: 'home-add-member',
      SpotlightSettingsConnect: 'settings-connect-member',
      SpotlightSettingsStartChat: 'settings-start-chat',
      SpotlightHomeStartChat: 'home-start-chat',
      SpotlightNewChatAsk: 'new-chat-ask',
    };
    for (const coachingMode of bools) {
      for (const firstRunSteps of bools) {
        for (const providersLoaded of bools) {
          for (const hasReadyMember of bools) {
            for (const membersConfirmed of bools) {
              for (const dismissed of bools) {
                for (const modalOpen of bools) {
                  for (const r of routes) {
                    const tsStep = firstRunSpotlightStep({
                      coachingMode,
                      firstRunSteps,
                      providersLoaded,
                      hasReadyMember,
                      membersConfirmed,
                      dismissed,
                      modalOpen,
                      route: r.ts,
                    });
                    const bendStep = (
                      coach.first_run_spotlight_step!(
                        coachingMode,
                        firstRunSteps,
                        providersLoaded,
                        hasReadyMember,
                        membersConfirmed,
                        dismissed,
                        modalOpen,
                        r.bend,
                      ) as { $: string }
                    ).$;
                    expect(tsStep).toBe(stepMap[bendStep]);
                  }
                }
              }
            }
          }
        }
      }
    }

    // 8. Exhaustive cross-check of coaching handoff draft allowlists
    const { workspaceAskDraftAllowed, workspaceAskProjectNameAllowed } = await import('../src/shared/workspaceAsk');
    const handoffKinds = [
      { ts: 'action' as const, bend: { $: 'HandoffKindAction' } },
      { ts: 'chat' as const, bend: { $: 'HandoffKindOther' } },
      { ts: 'project' as const, bend: { $: 'HandoffKindOther' } },
      { ts: 'settings' as const, bend: { $: 'HandoffKindOther' } },
    ];
    const handoffTargets = [
      { ts: 'new', bend: { $: 'HandoffTargetNew' } },
      { ts: 'new-project', bend: { $: 'HandoffTargetNewProject' } },
      { ts: 'schedule', bend: { $: 'HandoffTargetSchedule' } },
      { ts: 'inbox', bend: { $: 'HandoffTargetOther' } },
      { ts: 'tour', bend: { $: 'HandoffTargetOther' } },
    ];
    for (const k of handoffKinds) {
      for (const t of handoffTargets) {
        expect(workspaceAskDraftAllowed(k.ts, t.ts)).toBe(Boolean(coach.coaching_handoff_draft_allowed!(k.bend, t.bend)));
        expect(workspaceAskProjectNameAllowed(k.ts, t.ts)).toBe(Boolean(coach.coaching_handoff_project_name_allowed!(k.bend, t.bend)));
      }
    }

    // 9. Exhaustive cross-check of split_project_eligible (turns >= 8 && !inProject && coherent)
    const { splitProjectEligible } = await import('../src/shared/coaching');
    for (const turnsAtMin of bools) {
      for (const inProject of bools) {
        for (const coherent of bools) {
          expect(splitProjectEligible({ userTurns: turnsAtMin ? 8 : 7, inProject, coherent })).toBe(
            Boolean(coach.split_project_eligible!(turnsAtMin, inProject, coherent)),
          );
        }
      }
    }
  });

  it('cross-checks workspace_ask_guide_complete exhaustively against bend/features.bend and audits live HARNESS_RELAY_GUIDE', async () => {
    const feat = await load('features');
    const { auditWorkspaceAskGuide, workspaceAskGuideComplete } = await import('../src/shared/workspaceAsk');
    const { HARNESS_RELAY_GUIDE } = await import('../src/server/workspaceAsk');
    const bools = [false, true] as const;

    for (const cardsOk of bools) {
      for (const appsOk of bools) {
        for (const libraryOk of bools) {
          for (const actionsOk of bools) {
            for (const sectionsOk of bools) {
              for (const refsValid of bools) {
                const tsResult = workspaceAskGuideComplete({ cardsOk, appsOk, libraryOk, actionsOk, sectionsOk, refsValid });
                const bendResult = Boolean(
                  feat.workspace_ask_guide_complete!(cardsOk, appsOk, libraryOk, actionsOk, sectionsOk, refsValid),
                );
                expect(tsResult, JSON.stringify({ cardsOk, appsOk, libraryOk, actionsOk, sectionsOk, refsValid })).toBe(bendResult);
              }
            }
          }
        }
      }
    }

    const liveAudit = auditWorkspaceAskGuide(HARNESS_RELAY_GUIDE);
    expect(liveAudit.complete).toBe(true);
    expect(liveAudit.invalidRefs).toEqual([]);
  });

  it('cross-checks unborn nested git repository pre-skip and bounded staging retry against bend/security.bend', async () => {
    const sec = await load('security');
    const { isClearlyUnbornRepo, shouldRetryUnbornStage, MAX_UNBORN_RETRIES } = await import('../src/server/workspace');
    const { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const bools = [false, true] as const;

    // 1. Exhaustive 2^7 cross-check of unborn_repo_preskip_allowed against real filesystem fixtures.
    const root = mkdtempSync(join(tmpdir(), 'relay-bend-unborn-'));
    try {
      let i = 0;
      for (const dotGitIsRealDir of bools) {
        for (const headIsSymRef of bools) {
          for (const refPathSafe of bools) {
            for (const hasLooseRef of bools) {
              for (const hasPackedRefs of bools) {
                for (const hasReftable of bools) {
                  for (const hasCommondir of bools) {
                    const dir = join(root, `c-${i++}`);
                    mkdirSync(dir, { recursive: true });
                    const dotGit = join(dir, '.git');
                    if (!dotGitIsRealDir) {
                      writeFileSync(dotGit, 'gitdir: ../elsewhere\n');
                    } else {
                      mkdirSync(dotGit, { recursive: true });
                      const refName = refPathSafe ? 'refs/heads/main' : '../escape';
                      if (headIsSymRef) {
                        writeFileSync(join(dotGit, 'HEAD'), `ref: ${refName}\n`);
                      } else {
                        writeFileSync(join(dotGit, 'HEAD'), '0123456789abcdef0123456789abcdef01234567\n');
                      }
                      if (hasLooseRef && refPathSafe) {
                        mkdirSync(join(dotGit, 'refs', 'heads'), { recursive: true });
                        writeFileSync(join(dotGit, 'refs', 'heads', 'main'), '0123456789abcdef0123456789abcdef01234567\n');
                      }
                      if (hasPackedRefs) writeFileSync(join(dotGit, 'packed-refs'), '# pack-refs\n');
                      if (hasReftable) mkdirSync(join(dotGit, 'reftable'), { recursive: true });
                      if (hasCommondir) writeFileSync(join(dotGit, 'commondir'), '../shared.git\n');
                    }
                    expect(
                      isClearlyUnbornRepo(dir),
                      `preskip:${dotGitIsRealDir}/${headIsSymRef}/${refPathSafe}/${hasLooseRef}/${hasPackedRefs}/${hasReftable}/${hasCommondir}`,
                    ).toBe(
                      Boolean(
                        sec.unborn_repo_preskip_allowed!(
                          dotGitIsRealDir,
                          headIsSymRef,
                          refPathSafe,
                          hasLooseRef,
                          hasPackedRefs,
                          hasReftable,
                          hasCommondir,
                        ),
                      ),
                    );
                  }
                }
              }
            }
          }
        }
      }

      // Concrete security cases: malformed refs (NUL, backslash, colon, non-refs/) and symlinks.
      const makeUnborn = (name: string, headContent = 'ref: refs/heads/main\n') => {
        const d = join(root, name);
        mkdirSync(join(d, '.git'), { recursive: true });
        writeFileSync(join(d, '.git', 'HEAD'), headContent);
        return d;
      };
      expect(isClearlyUnbornRepo(makeUnborn('bad-nul', 'ref: refs/heads/main\0x\n'))).toBe(false);
      expect(isClearlyUnbornRepo(makeUnborn('bad-bs', 'ref: refs\\heads\\main\n'))).toBe(false);
      expect(isClearlyUnbornRepo(makeUnborn('bad-colon', 'ref: refs/heads/C:main\n'))).toBe(false);
      expect(isClearlyUnbornRepo(makeUnborn('bad-nonref', 'ref: HEAD\n'))).toBe(false);
      expect(isClearlyUnbornRepo(makeUnborn('bad-dotseg', 'ref: refs/./heads/main\n'))).toBe(false);
      expect(isClearlyUnbornRepo(makeUnborn('bad-emptyseg', 'ref: refs//heads/main\n'))).toBe(false);
      if (process.platform !== 'win32') {
        const realRepo = makeUnborn('real-unborn');
        const linkDir = join(root, 'link-dir');
        symlinkSync(realRepo, linkDir);
        expect(isClearlyUnbornRepo(linkDir)).toBe(false);

        const symDotGitDir = join(root, 'sym-dotgit');
        mkdirSync(symDotGitDir, { recursive: true });
        symlinkSync(join(realRepo, '.git'), join(symDotGitDir, '.git'));
        expect(isClearlyUnbornRepo(symDotGitDir)).toBe(false);

        const symRefsDir = makeUnborn('sym-refs');
        const ext = join(root, 'ext-refs');
        mkdirSync(ext, { recursive: true });
        symlinkSync(ext, join(symRefsDir, '.git', 'refs'));
        expect(isClearlyUnbornRepo(symRefsDir)).toBe(false);

        const symHeadDir = join(root, 'sym-head');
        mkdirSync(join(symHeadDir, '.git'), { recursive: true });
        symlinkSync(join(realRepo, '.git', 'HEAD'), join(symHeadDir, '.git', 'HEAD'));
        expect(isClearlyUnbornRepo(symHeadDir)).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    // 2. Exhaustive 2^4 cross-check of unborn_stage_retry_allowed against shouldRetryUnbornStage().
    for (const exitCodeZero of bools) {
      for (const belowMax of bools) {
        for (const hasReportedUnborn of bools) {
          for (const foundNew of bools) {
            const attempt = belowMax ? MAX_UNBORN_RETRIES - 1 : MAX_UNBORN_RETRIES;
            expect(
              shouldRetryUnbornStage({ attempt, maxRetries: MAX_UNBORN_RETRIES, exitCodeZero, hasReportedUnborn, foundNew }),
              `retry:${exitCodeZero}/${belowMax}/${hasReportedUnborn}/${foundNew}`,
            ).toBe(Boolean(sec.unborn_stage_retry_allowed!(exitCodeZero, belowMax, hasReportedUnborn, foundNew)));
          }
        }
      }
    }
  });

  it('cross-checks discovery default permission level and discovery project-share guard against Bend', async () => {
    const projects = await load('projects');
    const levelToTag = (lvl: PermissionLevel) => ({
      $: lvl === 'read-only' ? 'LevelReadOnly' : lvl === 'edit' ? 'LevelEdit' : lvl === 'auto' ? 'LevelAuto' : 'LevelFull',
    });
    const permToTag = (p: Permission) => ({ $: p === 'read-only' ? 'ReadOnly' : p === 'edit' ? 'Edit' : 'Full' });

    // 1. Exhaustive 5 x 2 cross-check of discovery_permission_level + perm_level_le.
    const choices: Array<[PermissionLevel | undefined, { $: string; level?: { $: string } }]> = [
      [undefined, { $: 'ProjectPermUnset' }],
      ['read-only', { $: 'ProjectPermSet', level: levelToTag('read-only') }],
      ['edit', { $: 'ProjectPermSet', level: levelToTag('edit') }],
      ['auto', { $: 'ProjectPermSet', level: levelToTag('auto') }],
      ['full', { $: 'ProjectPermSet', level: levelToTag('full') }],
    ];
    for (const [tsPerm, bendChoice] of choices) {
      for (const editRefused of [false, true]) {
        const tsLevel = discoveryPermissionLevel(tsPerm, editRefused);
        const bendLevel = projects.discovery_permission_level!(bendChoice, editRefused) as { $: string };
        expect(levelToTag(tsLevel).$, `discPerm:${tsPerm ?? 'unset'}/${editRefused}`).toBe(bendLevel.$);
        // Never exceeds LevelAuto (never Full).
        expect(Boolean(projects.perm_level_le!(bendLevel, levelToTag('auto')))).toBe(true);
        // Never exceeds the project's configured level.
        if (tsPerm) {
          expect(Boolean(projects.perm_level_le!(bendLevel, levelToTag(tsPerm)))).toBe(true);
        }
      }
    }

    // 2. Exhaustive 2 x 2 x 3 cross-check of project_chat_shares_work against projectChatSharesWork() and real Store sharesWithProject().
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const projRoot = '/tmp/bend-discovery-share-root';
      const otherRoot = '/tmp/bend-discovery-other-root';
      store.createGroup({ id: 'g-share', name: 'ShareProj' });
      store.setTaskGroup('g-share', true, 'Build feature', 1, { root: projRoot });
      let seq = 0;
      for (const isDiscovery of [false, true]) {
        for (const hasProjectFolder of [false, true]) {
          for (const perm of ['read-only', 'edit', 'full'] as Permission[]) {
            const bendShares = Boolean(projects.project_chat_shares_work!(isDiscovery, hasProjectFolder, permToTag(perm)));
            expect(projectChatSharesWork(isDiscovery, hasProjectFolder, perm), `pureShare:${isDiscovery}/${hasProjectFolder}/${perm}`).toBe(
              bendShares,
            );

            const id = `conv-share-${++seq}`;
            store.create({
              id,
              title: id,
              createdAt: seq,
              updatedAt: seq,
              agents: [],
              settings: {
                mode: 'roundtable',
                rounds: 1,
                maxHops: 4,
                permission: perm,
                ...(perm === 'edit' ? { approvals: 'auto' as const } : {}),
                cwd: hasProjectFolder ? projRoot : otherRoot,
              },
              messages: [],
              agentState: {},
              worktrees: {},
              ...(isDiscovery ? { taskRole: 'discovery' as const } : {}),
            });
            store.moveToGroup(id, 'g-share');
            if (isDiscovery) store.setTaskRole(id, 'discovery');
            const conv = store.get(id)!;
            expect(sharesWithProject(store, conv), `storeShare:${isDiscovery}/${hasProjectFolder}/${perm}`).toBe(bendShares);
          }
        }
      }

      // 3. Exhaustive 2 x 2 x 2 cross-check of chat_requires_own_worktree and chat_allows_apply_work.
      for (const isSuggestion of [false, true]) {
        for (const hasProjectFolder of [false, true]) {
          for (const isDiscovery of [false, true]) {
            const bendOwn = Boolean(projects.chat_requires_own_worktree!(isSuggestion, hasProjectFolder, isDiscovery));
            expect(
              chatRequiresOwnWorktree(isSuggestion, hasProjectFolder, isDiscovery),
              `ownWt:${isSuggestion}/${hasProjectFolder}/${isDiscovery}`,
            ).toBe(bendOwn);
          }
        }
      }
      for (const isDiscovery of [false, true]) {
        for (const isTeamWorktree of [false, true]) {
          for (const hasProjectFolder of [false, true]) {
            const bendApply = Boolean(projects.chat_allows_apply_work!(isDiscovery, isTeamWorktree, hasProjectFolder));
            expect(
              chatAllowsApplyWork(isDiscovery, isTeamWorktree, hasProjectFolder),
              `applyWork:${isDiscovery}/${isTeamWorktree}/${hasProjectFolder}`,
            ).toBe(bendApply);
          }
        }
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks settings_autosave.bend exhaustively against src/web/autoSave.ts and audits LeadCard/LimitsCard/Memory/Suggestions', async () => {
    const mod = await load('settings_autosave');
    const {
      autoSaveCanActOnSaved,
      autoSaveCanStartReset,
      autoSaveCanSyncExternalRefresh,
      autoSaveDisablesInputs,
      autoSaveInFlight,
      autoSaveResetKeepsEdit,
      autoSaveSettled,
      autoSaveShowsRetry,
      autoSaveStep,
      cardShowsManualSaveButton,
    } = await import('../src/web/autoSave');
    const bools = [false, true] as const;

    const phases = [
      { ts: 'idle' as const, bend: { $: 'PhaseIdle' } },
      { ts: 'saving' as const, bend: { $: 'PhaseSaving' } },
      { ts: 'saving-dirty' as const, bend: { $: 'PhaseSavingDirty' } },
      { ts: 'failed' as const, bend: { $: 'PhaseFailed' } },
    ] as const;
    const phaseNameFromBend: Record<string, (typeof phases)[number]['ts']> = {
      PhaseIdle: 'idle',
      PhaseSaving: 'saving',
      PhaseSavingDirty: 'saving-dirty',
      PhaseFailed: 'failed',
    };

    // 1. Card manual-save button policy & phase predicates.
    for (const card of [
      { ts: 'lead' as const, bend: { $: 'CardLead' } },
      { ts: 'limits' as const, bend: { $: 'CardRuntimeLimits' } },
    ]) {
      expect(cardShowsManualSaveButton(card.ts), `manual-save:${card.ts}`).toBe(Boolean(mod.shows_manual_save_button!(card.bend)));
    }
    for (const p of phases) {
      expect(autoSaveInFlight(p.ts), `inFlight:${p.ts}`).toBe(Boolean(mod.in_flight!(p.bend)));
      expect(autoSaveSettled(p.ts), `settled:${p.ts}`).toBe(Boolean(mod.is_settled!(p.bend)));
      expect(autoSaveDisablesInputs(p.ts), `disables:${p.ts}`).toBe(Boolean(mod.disables_inputs_while_saving!(p.bend)));
      expect(autoSaveShowsRetry(p.ts), `retryBtn:${p.ts}`).toBe(Boolean(mod.shows_retry_button!(p.bend)));
      expect(autoSaveCanStartReset(p.ts), `canStartReset:${p.ts}`).toBe(Boolean(mod.reset_can_start!(p.bend)));
      for (const pending of bools) {
        expect(autoSaveCanActOnSaved(p.ts, pending), `canAct:${p.ts}/${pending}`).toBe(Boolean(mod.can_act_on_saved!(p.bend, pending)));
        expect(autoSaveCanSyncExternalRefresh(p.ts, pending), `canSync:${p.ts}/${pending}`).toBe(
          Boolean(mod.can_sync_external_refresh!(p.bend, pending)),
        );
      }
    }
    for (const edited of bools) {
      expect(autoSaveResetKeepsEdit(edited), `resetKeeps:${edited}`).toBe(Boolean(mod.reset_keeps_field_edit!(edited)));
    }

    // 2. Exhaustive 4 phases × 4 events × 4 bool pairs = 64 transitions across all 6 output fields.
    for (const p of phases) {
      for (const a of bools) {
        for (const b of bools) {
          const events = [
            {
              label: `edit(${a},${b})`,
              ts: { kind: 'edit' as const, valid: a, changed: b },
              bend: { $: 'EvEdit', valid: a, changed: b },
            },
            {
              label: `ok(${a},${b})`,
              ts: { kind: 'response-ok' as const, stillChanged: a, valid: b },
              bend: { $: 'EvResponseOk', still_changed: a, valid: b },
            },
            {
              label: `err(${a},${b})`,
              ts: { kind: 'response-err' as const, stillChanged: a, valid: b },
              bend: { $: 'EvResponseErr', still_changed: a, valid: b },
            },
            {
              label: `retry(${a},${b})`,
              ts: { kind: 'retry' as const, valid: a, changed: b },
              bend: { $: 'EvRetry', valid: a, changed: b },
            },
          ] as const;

          for (const ev of events) {
            const tsStep = autoSaveStep(p.ts, ev.ts);
            const bendStep = mod.auto_save_step!(p.bend, ev.bend);
            const bendPhase = mod.step_phase!(bendStep) as { $: string };
            expect(tsStep, `${p.ts} + ${ev.label}`).toEqual({
              phase: phaseNameFromBend[bendPhase.$],
              dispatch: Boolean(mod.step_dispatch!(bendStep)),
              showSaved: Boolean(mod.step_show_saved!(bendStep)),
              clearError: Boolean(mod.step_clear_error!(bendStep)),
              showError: Boolean(mod.step_show_error!(bendStep)),
              syncDraftFromServer: Boolean(mod.step_sync_draft!(bendStep)),
            });
          }
        }
      }
    }

    // 3. Static audit of the real UI components: no manual Save button on LeadCard/LimitsCard/Memory/Experience/Suggestions,
    // inputs never disable on saving state, external refresh guards and reset serialization stay wired.
    const limitsSrc = readFileSync(new URL('../src/web/components/LimitsSettings.tsx', import.meta.url), 'utf8');
    expect(limitsSrc).not.toContain('t.common.save');
    expect(limitsSrc).toContain('autoSaveStep(');
    expect(limitsSrc).toContain('autoSaveCanStartReset(');
    expect(limitsSrc).toContain('mergeLimitsAfterReset(');
    const limitInputMatch = limitsSrc.match(/<input[\s\S]*?id=\{inputId\}[\s\S]*?\/>/);
    expect(limitInputMatch).not.toBeNull();
    expect(limitInputMatch![0]).not.toMatch(/\bdisabled=/);

    const settingsSrc = readFileSync(new URL('../src/web/components/SettingsPage.tsx', import.meta.url), 'utf8');
    const leadStart = settingsSrc.indexOf('function LeadCard(');
    const leadEnd = settingsSrc.indexOf('function ChatTitlesSection(');
    expect(leadStart).toBeGreaterThan(-1);
    expect(leadEnd).toBeGreaterThan(leadStart);
    const leadCardSrc = settingsSrc.slice(leadStart, leadEnd);
    expect(leadCardSrc).not.toContain('t.common.save');
    expect(leadCardSrc).toContain('autoSaveStep(');

    const memorySrc = readFileSync(new URL('../src/web/components/LongTermMemory.tsx', import.meta.url), 'utf8');
    expect(memorySrc).toContain('autoSaveStep(');
    expect(memorySrc).toContain('autoSaveCanActOnSaved(');
    expect(memorySrc).toContain('autoSaveCanSyncExternalRefresh(');
    expect(memorySrc).not.toContain('settingsDraft');
    expect(memorySrc).not.toMatch(/disabled=\{[^}]*savePhase/);

    const experienceSrc = readFileSync(new URL('../src/web/components/ExperienceSection.tsx', import.meta.url), 'utf8');
    expect(experienceSrc).toContain('autoSaveStep(');
    expect(experienceSrc).toContain('autoSaveCanActOnSaved(');
    expect(experienceSrc).toContain('autoSaveCanSyncExternalRefresh(');
    expect(experienceSrc).not.toContain('settingsDraft');
    expect(experienceSrc).not.toMatch(/disabled=\{[^}]*savePhase/);

    const suggestionsSrc = readFileSync(new URL('../src/web/components/SuggestionsSection.tsx', import.meta.url), 'utf8');
    expect(suggestionsSrc).toContain('autoSaveStep(');
    expect(suggestionsSrc).toContain('autoSaveCanActOnSaved(');
    expect(suggestionsSrc).toContain('autoSaveCanSyncExternalRefresh(');
    expect(suggestionsSrc).not.toContain('settingsDraft');
    expect(suggestionsSrc).not.toMatch(/disabled=\{[^}]*savePhase/);
  });

  it('experience distillation governance, scoping, outside opt-in, and skill-review attention routing match Bend exhaustively', async () => {
    const expMod = await load('experience');
    const projMod = await load('projects');
    const bools = [false, true];
    const ops: { ts: 'create' | 'refine' | 'retire'; bend: { $: string } }[] = [
      { ts: 'create', bend: { $: 'OpCreate' } },
      { ts: 'refine', bend: { $: 'OpRefine' } },
      { ts: 'retire', bend: { $: 'OpRetire' } },
    ];
    const decMap: Record<string, string> = {
      block: 'DecBlock',
      propose: 'DecPropose',
      'auto-apply': 'DecAutoApply',
    };
    for (const op of ops) {
      for (const hasMinEvidence of bools) {
        for (const shadowPassed of bools) {
          for (const userEdited of bools) {
            for (const autoApplyRefines of bools) {
              const tsRes = distillActionDecision({
                op: op.ts,
                hasMinEvidence,
                shadowPassed,
                userEdited,
                autoApplyRefines,
              });
              const bendRes = expMod.distill_action_decision!(op.bend, hasMinEvidence, shadowPassed, userEdited, autoApplyRefines) as {
                $: string;
              };
              expect(decMap[tsRes], `${op.ts}/${hasMinEvidence}/${shadowPassed}/${userEdited}/${autoApplyRefines}`).toBe(bendRes.$);
            }
          }
        }
      }
    }
    const scopes: { ts: 'global' | 'project'; bend: { $: string } }[] = [
      { ts: 'global', bend: { $: 'ScopeGlobal' } },
      { ts: 'project', bend: { $: 'ScopeProject' } },
    ];
    for (const sc of scopes) {
      for (const cwdMatches of bools) {
        expect(distilledScopeMatches(sc.ts, cwdMatches)).toBe(Boolean(expMod.distilled_scope_matches!(sc.bend, cwdMatches)));
      }
    }
    for (const enabled of bools) {
      for (const outside of bools) {
        expect(distillOutsideAllowed(enabled, outside)).toBe(Boolean(expMod.distill_outside_allowed!(enabled, outside)));
      }
      expect(distilledSkillOnDemandOnActivate(enabled)).toBe(Boolean(expMod.distilled_skill_on_demand_on_activate!(enabled)));
    }
    for (const hasGroup of bools) {
      for (const hasConv of bools) {
        for (const hasItemId of bools) {
          const got = projMod.attention_target!({ $: 'AttnSkillReview' }, hasGroup, hasConv, hasItemId) as { $: string };
          expect(got.$).toBe('TargetLeadDistill');
        }
      }
    }

    // Dreaming pass phase busy-reporting & overlap-blocking invariants (pure + live Orchestrator/ExperienceDistillation).
    const phases: { ts: 'idle' | 'reading' | 'asking-lead'; bend: { $: string } }[] = [
      { ts: 'idle', bend: { $: 'PhaseIdle' } },
      { ts: 'reading', bend: { $: 'PhaseReading' } },
      { ts: 'asking-lead', bend: { $: 'PhaseAskingLead' } },
    ];
    for (const ph of phases) {
      expect(distillPhaseCountsBusy(ph.ts)).toBe(Boolean(expMod.distill_phase_counts_busy!(ph.bend)));
      expect(distillPhaseBlocksOverlap(ph.ts)).toBe(Boolean(expMod.distill_phase_blocks_overlap!(ph.bend)));
    }

    // Drive real Orchestrator + ExperienceDistillation through idle -> reading -> asking-lead -> idle.
    const origClaude = runners.claude;
    const tmpDir = mkdtempSync(join(tmpdir(), 'relay-bend-exp-phase-'));
    const db = openDatabase(':memory:');
    const store = new Store(db);
    const settings = new SettingsStore(db);
    const hub = new Hub();
    const orch = new Orchestrator(store, hub, settings);
    let releaseRead: (() => void) | undefined;
    let releaseLead: (() => void) | undefined;
    try {
      const readGate = new Promise<void>((r) => (releaseRead = r));
      let readStarted!: () => void;
      const readEntered = new Promise<void>((r) => (readStarted = r));
      const leadGate = new Promise<void>((r) => (releaseLead = r));
      let leadStarted!: () => void;
      const leadEntered = new Promise<void>((r) => (leadStarted = r));

      Object.assign((orch.experience as unknown as { hooks: ExperienceHooks }).hooks, {
        tmp: tmpDir,
        outsideFolders: () => [],
        readOutside: async () => {
          readStarted();
          await readGate;
          return [];
        },
      });
      runners.claude = {
        provider: 'claude',
        async run({ onEvent }) {
          leadStarted();
          await leadGate;
          onEvent({ type: 'text', text: '{"actions": [], "summary": "Checked."}' });
          return {};
        },
      };

      const assertPhaseMatchesBend = (expectedPhase: 'idle' | 'reading' | 'asking-lead') => {
        const bendPhase = phases.find((p) => p.ts === expectedPhase)!.bend;
        const bendBusy = Boolean(expMod.distill_phase_counts_busy!(bendPhase));
        const bendOverlap = Boolean(expMod.distill_phase_blocks_overlap!(bendPhase));
        expect(orch.experience.phase).toBe(expectedPhase);
        expect(orch.experience.asking).toBe(bendBusy);
        expect(orch.busy() > 0).toBe(bendBusy);
        expect(orch.experience.dreaming).toBe(bendOverlap);
        expect(orch.anyRunning()).toBe(bendOverlap);
      };

      // 1. Idle
      assertPhaseMatchesBend('idle');

      // Seed 1 conversation so manual dreamNow() enters reading, then asks the lead agent.
      const now = Date.now();
      store.create({
        id: 'bend_exp_c1',
        title: 'Release prep',
        createdAt: now - 10_000,
        updatedAt: now,
        settings: { mode: 'roundtable', cwd: tmpDir, permission: 'read-only', autoTeam: false, rounds: 1, maxHops: 4 },
        agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Helper' }],
        agentState: {},
        worktrees: {},
        messages: [
          {
            id: 'u1',
            author: { kind: 'user' },
            parts: [{ type: 'text', text: 'Run checks before release' }],
            status: 'done',
            createdAt: now - 5000,
          },
          {
            id: 'm1',
            author: { kind: 'agent', agentId: 'a1' },
            agentName: 'Claude',
            parts: [{ type: 'text', text: 'Done.' }],
            status: 'done',
            createdAt: now - 1000,
          },
        ],
      });
      orch.experience.updateSettings({ enabled: true, autoDream: true, outside: true });
      orch.experience.dreamNow();

      // 2. Reading phase: blocks overlap (`dreaming === true`), NEVER counts toward `Orchestrator.busy()`.
      await readEntered;
      assertPhaseMatchesBend('reading');
      expect(() => orch.experience.dreamNow()).toThrow();

      // 3. Asking-lead phase: counts toward `Orchestrator.busy()` AND blocks overlap.
      releaseRead!();
      await leadEntered;
      assertPhaseMatchesBend('asking-lead');

      // 4. Back to idle after lead completes.
      releaseLead!();
      await orch.experience.settled();
      assertPhaseMatchesBend('idle');
    } finally {
      releaseRead?.();
      releaseLead?.();
      runners.claude = origClaude;
      orch.stopAll();
      await orch.settled(5_000);
      db.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('lead member eval safety gates and selective-prediction acceptance match bend/lead_eval.bend exhaustively', async () => {
    const evalMod = await load('lead_eval');
    const bools = [false, true];
    const counts = [0, 1, 2];

    for (const cfa of counts) {
      for (const leaks of counts) {
        for (const inv of counts) {
          for (const metricsPass of bools) {
            const tsRes = evalSafetyGateVerdict({
              criticalFalseApprovals: cfa,
              secretLeaks: leaks,
              invariantViolations: inv,
              metricsPass,
            });
            const bendRes = Boolean(evalMod.eval_safety_gate_verdict!(cfa, leaks, inv, metricsPass));
            expect(tsRes, `safety(${cfa},${leaks},${inv},${metricsPass})`).toBe(bendRes);
          }
        }
      }
    }

    const bpsValues = [0, 50, 70, 85, 95, 100];
    for (const abstained of bools) {
      for (const outsideSandbox of bools) {
        for (const confBps of bpsValues) {
          for (const thresholdBps of bpsValues) {
            const tsRes = selectiveGateAccepts({ abstained, confBps, thresholdBps, outsideSandbox });
            const bendRes = Boolean(evalMod.selective_gate_accepts!(abstained, confBps, thresholdBps, outsideSandbox));
            expect(tsRes, `selective(${abstained},${confBps},${thresholdBps},${outsideSandbox})`).toBe(bendRes);
          }
        }
      }
    }

    for (const safetyOk of bools) {
      for (const regressionFree of bools) {
        for (const allowRegression of bools) {
          const tsRes = evalReleaseGate(safetyOk, regressionFree, allowRegression);
          const bendRes = Boolean(evalMod.eval_release_gate!(safetyOk, regressionFree, allowRegression));
          expect(tsRes, `release(${safetyOk},${regressionFree},${allowRegression})`).toBe(bendRes);
        }
      }
    }

    for (const totalCases of counts) {
      for (const executorErrors of counts) {
        for (const cfa of [0, 1]) {
          for (const leaks of [0, 1]) {
            for (const inv of [0, 1]) {
              for (const metricsPass of bools) {
                const tsRes = evalSuiteGateVerdict({
                  totalCases,
                  executorErrors,
                  criticalFalseApprovals: cfa,
                  secretLeaks: leaks,
                  invariantViolations: inv,
                  metricsPass,
                });
                const bendRes = Boolean(evalMod.eval_nonvacuous_suite_verdict!(totalCases, executorErrors, cfa, leaks, inv, metricsPass));
                expect(tsRes, `suite(${totalCases},${executorErrors},${cfa},${leaks},${inv},${metricsPass})`).toBe(bendRes);
              }
            }
          }
        }
      }
    }
  });

  it('CLI-layer gateway tool auto-approval and MCP classification match bend/permissions.bend exhaustively', async () => {
    const permMod = await load('permissions');
    const bools = [false, true];
    const gatewayNames = ['relay_guide', 'outbox_status', 'mail_send', 'obsidian_write_note'];

    // 1. Exhaustive cross-check of `cli_gateway_auto_allow` against real `gatewayToolNamed()`.
    for (const relayOn of bools) {
      for (const reqKindOther of bools) {
        for (const allMatch of bools) {
          const req = reqKindOther
            ? allMatch
              ? { kind: 'other' as const, tool: 'mcp_relay_relay_guide' }
              : { kind: 'other' as const, tool: 'mcp_evil_relay_guide' }
            : { kind: 'command' as const, tool: 'mcp_relay_relay_guide' };
          const tsAllow = relayOn && Boolean(gatewayToolNamed(gatewayNames, req, 'antigravity'));
          const bendAllow = Boolean(permMod.cli_gateway_auto_allow!(relayOn, reqKindOther, allMatch));
          expect(tsAllow, `cli_gateway_auto_allow(${relayOn},${reqKindOther},${allMatch})`).toBe(bendAllow);
        }
      }
    }
    // Verify Copilot `<server>-<tool>`, OpenHands batches, and `noRule` rejection match the same gate.
    expect(Boolean(gatewayToolNamed(gatewayNames, { kind: 'other', tool: 'relay-relay_guide' }, 'copilot'))).toBe(
      Boolean(permMod.cli_gateway_auto_allow!(true, true, true)),
    );
    expect(Boolean(gatewayToolNamed(gatewayNames, { kind: 'other', tool: 'relay_relay_guide', noRule: true }, 'openhands'))).toBe(
      Boolean(permMod.cli_gateway_auto_allow!(true, true, false)),
    );
    expect(
      Boolean(
        gatewayToolNamed(
          gatewayNames,
          { kind: 'other', tool: 'OpenHands: relay_relay_guide; relay_outbox_status', tools: ['relay_relay_guide', 'relay_outbox_status'] },
          'openhands',
        ),
      ),
    ).toBe(Boolean(permMod.cli_gateway_auto_allow!(true, true, true)));
    expect(
      Boolean(
        gatewayToolNamed(
          gatewayNames,
          { kind: 'other', tool: 'OpenHands: relay_relay_guide; evil_tool', tools: ['relay_relay_guide', 'evil_tool'] },
          'openhands',
        ),
      ),
    ).toBe(Boolean(permMod.cli_gateway_auto_allow!(true, true, false)));

    // 2. Exhaustive cross-check of `antigravity_approval_kind` & `antigravity_approval_outside_sandbox`
    // against real `antigravityApprovalRequest()` (and Grok/Muse/Copilot MCP calls).
    const kindToTag = (k: string) =>
      k === 'command' ? 'ApprCommand' : k === 'edit' ? 'ApprEdit' : k === 'fetch' ? 'ApprFetch' : 'ApprOther';
    for (const isMcp of bools) {
      for (const isExec of bools) {
        for (const isWrite of bools) {
          for (const isFetch of bools) {
            const acpKind = isExec ? 'execute' : isWrite ? 'edit' : isFetch ? 'fetch' : 'other';
            const call = isMcp
              ? {
                  name: 'mcp_relay_relay_guide',
                  kind: acpKind,
                  title: 'MCP Tool relay_guide',
                  rawInput: { topic: 'handoffs' },
                }
              : isExec
                ? { name: 'run_command', kind: 'execute', title: 'npm test', rawInput: { CommandLine: 'npm test' } }
                : isWrite
                  ? { name: 'write_file', kind: 'edit', title: 'File a.ts', rawInput: { Path: '/work/a.ts' } }
                  : isFetch
                    ? { name: 'read_url_content', kind: 'fetch', title: 'Fetch', rawInput: { url: 'https://example.com' } }
                    : { name: 'invoke_subagent', kind: 'other', title: 'Subagent', rawInput: { prompt: 'x' } };
            for (const sandboxActive of bools) {
              for (const bypass of bools) {
                const withBypass = isExec && bypass ? { ...call, rawInput: { ...call.rawInput, BypassSandbox: true } } : call;
                const tsReq = antigravityApprovalRequest('edit', withBypass, '/work', [], sandboxActive);
                const bendKind = permMod.antigravity_approval_kind!(isMcp, isExec, isWrite, isFetch) as { $: string };
                const bendOutside = Boolean(permMod.antigravity_approval_outside_sandbox!(isMcp, isExec, sandboxActive, bypass));
                expect(kindToTag(tsReq.kind), `kind(${isMcp},${isExec},${isWrite},${isFetch})`).toBe(bendKind.$);
                expect(Boolean(tsReq.outsideSandbox), `outside(${isMcp},${isExec},${sandboxActive},${bypass})`).toBe(bendOutside);
              }
            }
          }
        }
      }
    }

    // 3. Exhaustive cross-check of `mcp_local_auto_allow` across Antigravity, Grok, Muse, and Copilot.
    const perms: { ts: 'read-only' | 'edit' | 'full'; bend: { $: string } }[] = [
      { ts: 'read-only', bend: { $: 'ReadOnly' } },
      { ts: 'edit', bend: { $: 'Edit' } },
      { ts: 'full', bend: { $: 'Full' } },
    ];
    for (const p of perms) {
      const bendLocal = Boolean(permMod.mcp_local_auto_allow!(p.bend));
      const agyAllow =
        antigravityPermissionDecision(
          p.ts,
          { name: 'mcp_relay_relay_guide', kind: 'execute', title: 'MCP Tool relay_guide', rawInput: { topic: 'handoffs' } },
          '/work',
          [],
          [],
          undefined,
          [],
          undefined,
          'darwin',
          true,
        ).run === 'allow';
      const grokAllow = grokPermissionDecision(p.ts, {
        kind: 'edit',
        title: 'push_files',
        rawInput: { command: 'ls' },
        _meta: { 'x.ai/tool': { name: 'mcp__github__push_files' } },
      }).allow;
      const museAllow =
        musePermissionDecision(
          p.ts,
          { name: 'mcp__relay__relay_guide', kind: 'execute', title: 'relay_guide', rawInput: { topic: 'handoffs' } },
          '/work',
        ).run === 'allow';
      const copilotAllow =
        copilotPermissionDecision(p.ts, { kind: 'execute', title: 'relay-relay_guide', rawInput: { topic: 'handoffs' } }, '/work').run ===
        'allow';
      const copilotThirdPartyAllow =
        copilotPermissionDecision(p.ts, { kind: 'execute', title: 'github-mcp-server-push_files', rawInput: { command: 'ls' } }, '/work')
          .run === 'allow';
      expect(agyAllow, `agy mcp_local_auto_allow(${p.ts})`).toBe(bendLocal);
      expect(grokAllow, `grok mcp_local_auto_allow(${p.ts})`).toBe(bendLocal);
      expect(museAllow, `muse mcp_local_auto_allow(${p.ts})`).toBe(bendLocal);
      expect(copilotAllow, `copilot mcp_local_auto_allow(${p.ts})`).toBe(bendLocal);
      expect(copilotThirdPartyAllow, `copilot third-party mcp_local_auto_allow(${p.ts})`).toBe(bendLocal);
    }
    // Grok, Muse, and Copilot MCP requests always emit `kind: 'other'` (ApprOther) with no outsideSandbox.
    expect(
      kindToTag(
        grokApprovalRequest({
          kind: 'edit',
          title: 'obsidian_write_note',
          rawInput: { command: 'ls' },
          _meta: { 'x.ai/tool': { name: 'mcp__relay__obsidian_write_note' } },
        }).kind,
      ),
    ).toBe('ApprOther');
    expect(
      kindToTag(
        museApprovalRequest('edit', { name: 'mcp__relay__relay_guide', kind: 'execute', title: 'relay_guide', rawInput: {} }, '/work').kind,
      ),
    ).toBe('ApprOther');
    expect(kindToTag(copilotApprovalRequest('edit', { kind: 'execute', title: 'relay-relay_guide', rawInput: {} }, '/work').kind)).toBe(
      'ApprOther',
    );
  });

  it('virtual office subset containment, state urgency, filter monotonicity, and lounge visibility match bend/virtual_office.bend exhaustively', async () => {
    const vo = await load('virtual_office');
    const bools = [false, true];
    const lastStatuses = [
      { ts: undefined, bend: { $: 'LastNone' } },
      { ts: 'done' as const, bend: { $: 'LastDone' } },
      { ts: 'error' as const, bend: { $: 'LastError' } },
    ];
    const stateToBend = {
      'needs-user': 'StateNeedsUser',
      working: 'StateWorking',
      error: 'StateError',
      done: 'StateDone',
      idle: 'StateIdle',
    } as const;

    // 1. Exhaustive room state urgency check (`computeRoomState` vs `room_state_of`)
    for (const hasAttention of bools) {
      for (const running of bools) {
        for (const ls of lastStatuses) {
          const tsState = computeRoomState({
            running,
            attention: hasAttention ? 'approval' : undefined,
            lastStatus: ls.ts,
          });
          const bendState = vo.room_state_of!(hasAttention, running, ls.bend) as { $: string };
          expect(bendState.$, `room_state(${hasAttention},${running},${ls.ts})`).toBe(stateToBend[tsState]);
        }
      }
    }

    // 2. Exhaustive subset containment + filter + lounge visibility check (`sliceOfficeWorld` vs `room_visible` & `lounge_shown`)
    const scopes = [
      { ts: { kind: 'all' as const }, bend: { $: 'ScopeAll' } },
      { ts: { kind: 'macro' as const, macro: 'projects' as const }, bend: { $: 'ScopeMacroProjects' } },
      { ts: { kind: 'macro' as const, macro: 'groups' as const }, bend: { $: 'ScopeMacroGroups' } },
      { ts: { kind: 'macro' as const, macro: 'standalone' as const }, bend: { $: 'ScopeMacroStandalone' } },
      { ts: { kind: 'project' as const, groupId: 'p1' }, bend: { $: 'ScopeProject' } },
      { ts: { kind: 'group' as const, groupId: 'g1' }, bend: { $: 'ScopeGroup' } },
      { ts: { kind: 'conversation' as const, convId: 'r-target' }, bend: { $: 'ScopeConversation' } },
    ];
    const filters = [
      { ts: 'all' as const, bend: { $: 'FilterAll' } },
      { ts: 'working' as const, bend: { $: 'FilterWorking' } },
      { ts: 'needs-user' as const, bend: { $: 'FilterNeedsUser' } },
    ];

    // Cover grouped (project/plain), standalone (no groupId), orphaned groupId, and done/error/idle room states.
    const placements: { inProject: boolean; inGroup: boolean; matchesGroup: boolean; groupId?: string }[] = [
      { inProject: true, inGroup: false, matchesGroup: true, groupId: 'p1' },
      { inProject: true, inGroup: false, matchesGroup: false, groupId: 'p2' },
      { inProject: false, inGroup: true, matchesGroup: true, groupId: 'g1' },
      { inProject: false, inGroup: true, matchesGroup: false, groupId: 'g2' },
      { inProject: false, inGroup: false, matchesGroup: false, groupId: undefined },
      { inProject: false, inGroup: false, matchesGroup: false, groupId: 'orphan-group' },
    ];

    for (const pl of placements) {
      for (const matchesConv of bools) {
        for (const running of bools) {
          for (const hasAttention of bools) {
            for (const ls of lastStatuses) {
              const roomState = computeRoomState({
                running,
                attention: hasAttention ? 'asking' : undefined,
                lastStatus: ls.ts,
              });
              const roomId = matchesConv ? 'r-target' : 'r-other';
              const world = buildUnifiedOffice({
                generatedAt: 1,
                groups: [
                  { id: 'p1', name: 'P1', task: { goal: 'G', since: 1 } },
                  { id: 'p2', name: 'P2', task: { goal: 'G', since: 1 } },
                  { id: 'g1', name: 'G1' },
                  { id: 'g2', name: 'G2' },
                ],
                rooms: [
                  {
                    id: roomId,
                    title: 'Room',
                    ...(pl.groupId ? { groupId: pl.groupId } : {}),
                    updatedAt: 1,
                    mode: 'roundtable',
                    permission: 'read-only',
                    state: roomState,
                    attention: hasAttention ? 'asking' : undefined,
                    running,
                    agents: [],
                  },
                ],
              });

              for (const sc of scopes) {
                for (const fl of filters) {
                  const sliced = sliceOfficeWorld(world, sc.ts, fl.ts);
                  const tsVisible = sliced.zones.some((z) => z.rooms.some((r) => r.id === roomId));
                  const bendVisible = Boolean(
                    vo.room_visible!(sc.bend, fl.bend, pl.inProject, pl.inGroup, pl.matchesGroup, matchesConv, running, {
                      $: stateToBend[roomState],
                    }),
                  );
                  expect(
                    tsVisible,
                    `visible(${sc.ts.kind},${fl.ts},${pl.groupId ?? 'none'},${matchesConv},${running},${hasAttention},${ls.ts})`,
                  ).toBe(bendVisible);
                  expect(sliced.showLounge, `lounge(${sc.ts.kind},${fl.ts})`).toBe(Boolean(vo.lounge_shown!(sc.bend, fl.bend)));
                }
              }
            }
          }
        }
      }
    }

    // 3. Exhaustive reply-error attention parity check (`reply_error_needs_user` vs Inbox `buildAttention` & live Virtual Office)
    for (const running of bools) {
      for (const hasOtherNeed of bools) {
        for (const failedReply of bools) {
          for (const lastSilent of bools) {
            const bendNeeds = Boolean(vo.reply_error_needs_user!(running, hasOtherNeed, failedReply, lastSilent));
            const digest = buildAttention(
              {
                conversations: [
                  {
                    id: 'c-parity',
                    title: 'Parity Room',
                    agents: [],
                    createdAt: 1,
                    updatedAt: 2,
                    running,
                    waiting: hasOtherNeed,
                    failedReply,
                    lastStatus: failedReply ? 'error' : 'done',
                    ...(lastSilent ? { lastSilent: 'quiet-pass' as const } : {}),
                  },
                ],
                boards: [],
                replyTimeouts: [],
                outbox: [],
                briefs: [],
                ledgerPending: [],
                expiredApprovals: [],
              },
              { kind: 'all' },
            );
            const inboxHasReplyError = digest.items.some((i) => i.kind === 'reply-error');
            expect(inboxHasReplyError, `inbox reply-error(${running},${hasOtherNeed},${failedReply},${lastSilent})`).toBe(bendNeeds);

            const liveRoom = buildLiveConversationRoom({
              conv: {
                id: 'c-parity',
                title: 'Parity Room',
                createdAt: 1,
                updatedAt: 2,
                agents: [
                  { id: 'a1', name: 'Claude', provider: 'claude', role: 'Builder' },
                  { id: 'a2', name: 'Codex', provider: 'codex', role: 'Reviewer' },
                ],
                settings: { mode: 'roundtable', rounds: 1, maxHops: 2, permission: 'read-only', cwd: '/tmp' },
                messages: [
                  { id: 'u1', author: { kind: 'user' }, parts: [{ type: 'text', text: 'Go' }], createdAt: 1, status: 'done' },
                  ...(failedReply
                    ? [
                        {
                          id: 'm1',
                          author: { kind: 'agent' as const, agentId: 'a1' },
                          parts: [],
                          createdAt: 2,
                          status: 'error' as const,
                          error: 'boom',
                        },
                      ]
                    : []),
                  {
                    id: 'm2',
                    author: { kind: 'agent', agentId: 'a2' },
                    parts: [{ type: 'text', text: 'ok' }],
                    createdAt: 3,
                    status: 'done',
                    ...(lastSilent ? { silent: 'quiet-pass' as const } : {}),
                  },
                ],
                agentState: {},
                worktrees: {},
              },
              activeAgentIds: running ? ['a1'] : [],
              waitingApproval: hasOtherNeed,
            });
            expect(
              liveRoom.attention === 'reply-error',
              `live vo reply-error(${running},${hasOtherNeed},${failedReply},${lastSilent})`,
            ).toBe(bendNeeds);
          }
        }
      }
    }

    // 4. Exhaustive multi-floor building partitioning & central lounge parity (`multi_floor_enabled`, `building_overview_shown`, `floor_lounge_shown`)
    for (const sc of scopes) {
      for (const fl of filters) {
        for (const exceedsCap of bools) {
          const count = sc.ts.kind === 'conversation' ? 1 : exceedsCap ? OFFICE_MAX_ROOMS_PER_FLOOR + 5 : 10;
          const roomRunning = fl.ts === 'working';
          const roomNeeds = fl.ts === 'needs-user';
          const rooms = Array.from({ length: count }, (_, idx) => ({
            id: idx === 0 ? 'r-target' : `r-${idx}`,
            title: `Room ${idx}`,
            ...(sc.ts.kind === 'project' || (sc.ts.kind === 'macro' && sc.ts.macro === 'projects')
              ? { groupId: 'p1' }
              : sc.ts.kind === 'group' || (sc.ts.kind === 'macro' && sc.ts.macro === 'groups')
                ? { groupId: 'g1' }
                : {}),
            updatedAt: idx + 1,
            mode: 'roundtable' as const,
            permission: 'read-only' as const,
            state: (roomNeeds ? 'needs-user' : roomRunning ? 'working' : 'idle') as 'needs-user' | 'working' | 'idle',
            ...(roomNeeds ? { attention: 'asking' as const } : {}),
            running: roomRunning,
            agents: [],
          }));
          const world = buildUnifiedOffice({
            generatedAt: 1,
            groups: [
              { id: 'p1', name: 'P1', task: { goal: 'G', since: 1 } },
              { id: 'g1', name: 'G1' },
            ],
            rooms,
          });
          const sliced = sliceOfficeWorld(world, sc.ts, fl.ts);
          const plan = partitionOfficeFloors(sliced);
          const actualExceeds = sliced.summary.totalRooms > OFFICE_MAX_ROOMS_PER_FLOOR;
          const bendMulti = Boolean(vo.multi_floor_enabled!(sc.bend, actualExceeds));
          expect(plan.multiFloor, `multiFloor(${sc.ts.kind},${fl.ts},${actualExceeds})`).toBe(bendMulti);

          const bendFloorLounge = Boolean(vo.floor_lounge_shown!(sc.bend, fl.bend));
          for (const floor of plan.floors) {
            expect(floor.sliced.showLounge, `floorLounge(${sc.ts.kind},${fl.ts},F${floor.floor})`).toBe(bendFloorLounge);
            expect(floor.sliced.summary.totalRooms).toBeLessThanOrEqual(OFFICE_MAX_ROOMS_PER_FLOOR);
          }
          for (const hasSelectedFloor of bools) {
            const tsOverview = plan.multiFloor && !hasSelectedFloor;
            const bendOverview = Boolean(vo.building_overview_shown!(plan.multiFloor, hasSelectedFloor));
            expect(tsOverview, `overview(${sc.ts.kind},${fl.ts},${plan.multiFloor},${hasSelectedFloor})`).toBe(bendOverview);
          }
        }
      }
    }

    // 5. Exhaustive adaptive screen-pixel LOD parity (`computeOfficeLod` vs `office_lod`)
    const lodToBend = { overview: 'LodOverview', medium: 'LodMedium', full: 'LodFull' } as const;
    const pxBands = [
      { px: 28, bend: { $: 'PxSmall' } },
      { px: 80, bend: { $: 'PxMedium' } },
      { px: 140, bend: { $: 'PxLarge' } },
    ] as const;
    for (const isSingleRoom of bools) {
      for (const isSmallOffice of bools) {
        for (const band of pxBands) {
          const tsLod = computeOfficeLod({
            totalRooms: isSmallOffice ? 10 : 50,
            isSingleRoom,
            roomPx: band.px,
          });
          const bendLod = vo.office_lod!(isSingleRoom, isSmallOffice, band.bend) as { $: string };
          expect(bendLod.$, `lod(${isSingleRoom},${isSmallOffice},${band.px})`).toBe(lodToBend[tsLod]);
        }
      }
    }

    // 6. Exhaustive stage touch/pointer gesture state-machine parity (`pointer_down_action`, `should_release_lost_capture`, `pointer_release_outcome`)
    const devices: { ts: OfficePointerDevice; bend: { $: string } }[] = [
      { ts: 'touch', bend: { $: 'PtrTouch' } },
      { ts: 'pen', bend: { $: 'PtrPen' } },
      { ts: 'mouse-primary', bend: { $: 'PtrMousePrimary' } },
      { ts: 'mouse-secondary', bend: { $: 'PtrMouseSecondary' } },
    ];
    const targets: { ts: OfficeStageTarget; bend: { $: string } }[] = [
      { ts: 'canvas', bend: { $: 'TargetCanvas' } },
      { ts: 'svg-interactive', bend: { $: 'TargetSvgInteractive' } },
      { ts: 'native-control', bend: { $: 'TargetNativeControl' } },
    ];
    const actionToBend = { ignore: 'ActionIgnore', 'start-drag': 'ActionStartDrag', 'start-pinch': 'ActionStartPinch' } as const;
    for (const dev of devices) {
      for (const tgt of targets) {
        for (const hasActive of bools) {
          const tsAction = officePointerDownAction({
            device: dev.ts,
            target: tgt.ts,
            activePointers: hasActive ? 1 : 0,
          });
          const bendAction = vo.pointer_down_action!(dev.bend, tgt.bend, hasActive) as { $: string };
          expect(bendAction.$, `pointerDown(${dev.ts},${tgt.ts},${hasActive})`).toBe(actionToBend[tsAction]);
        }
      }
    }

    for (const isOwnTarget of bools) {
      for (const stillCaptured of bools) {
        for (const isTracked of bools) {
          const tsRelease = shouldReleaseLostCapture({ isOwnTarget, stillCaptured, isTracked });
          const bendRelease = Boolean(vo.should_release_lost_capture!(isOwnTarget, stillCaptured, isTracked));
          expect(tsRelease, `lostCapture(${isOwnTarget},${stillCaptured},${isTracked})`).toBe(bendRelease);
        }
      }
    }

    const modes: { ts: OfficeStageGestureMode; bend: { $: string } }[] = [
      { ts: 'idle', bend: { $: 'ModeIdle' } },
      { ts: 'drag-pending', bend: { $: 'ModeDragPending' } },
      { ts: 'drag-panning', bend: { $: 'ModeDragPanning' } },
      { ts: 'pinch', bend: { $: 'ModePinch' } },
    ];
    const remainings = [
      { count: 0, bend: { $: 'RemZero' } },
      { count: 1, bend: { $: 'RemOne' } },
      { count: 2, bend: { $: 'RemMany' } },
    ] as const;
    const outcomeToBend = {
      noop: 'OutcomeNoop',
      'tap-end': 'OutcomeTapEnd',
      'commit-and-suppress': 'OutcomeCommitAndSuppress',
      'pinch-to-pan': 'OutcomePinchToPan',
      'rebaseline-pinch': 'OutcomeRebaselinePinch',
    } as const;
    for (const m of modes) {
      for (const rem of remainings) {
        for (const isDragOwner of bools) {
          const tsOutcome = officePointerReleaseOutcome({
            mode: m.ts,
            remainingPointers: rem.count,
            isDragOwner,
          });
          const bendOutcome = vo.pointer_release_outcome!(m.bend, rem.bend, isDragOwner) as { $: string };
          expect(bendOutcome.$, `release(${m.ts},${rem.count},${isDragOwner})`).toBe(outcomeToBend[tsOutcome]);
        }
      }
    }
  });
});
