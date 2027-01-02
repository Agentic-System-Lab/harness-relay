import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DurableRunStore } from './durableRuns';
import { HttpError } from './errors';
import { projectTitleKey, THREAD_EXCERPT_LIMITS, threadExcerpt, type ThreadExcerptMessage } from './projectPlan';
import { redactKeyFormats, redactSecrets } from './redact';
import { closesLoop, keptDepends } from '../shared/taskDepends';
import { ftsToken, memoryTerms } from '../shared/memory';
import { normalizeMemoryPath } from './memoryScope';
import type { TaskBoardView } from '../shared/taskWake';
import type { AlertDedupe } from '../shared/notify';
import type { SilentReason } from '../shared/types';
import { projectAskHasContent } from '../shared/projectAsk';
import { crossProjectRequestAutoApplies } from '../shared/crossProject';
import { discoveryBarMode, discoveryIsCompleted } from '../shared/projectDiscovery';
import { workspaceAskHasContent } from '../shared/workspaceAsk';
import { emptyBudgetUsage, normalizeBudgetLimit, roundUsd } from '../shared/budget';
import { COACHING_SPLIT_PROJECT_MIN_TURNS, isCoherentMultiStepChat } from '../shared/coaching';
import { parseCompactionUsage } from '../shared/compaction';
import type { AttentionSkillReviewSource } from '../shared/attention';
import {
  applyReorder,
  compareConversationFamilies,
  comparePinnedEntries,
  parsePinnedRefKey,
  pinnedRefKey,
  sidebarMoveResetsSortOrder,
  sidebarPinEffect,
} from '../shared/sidebarOrder';
import type { PinnedItemRef } from '../shared/types';
import {
  adjustmentTarget,
  ADJUSTMENT_MESSAGES,
  canAutoApplyAdjustmentItem,
  canTargetAdjustmentMessage,
  shouldAutoApplyAdjustments,
  type AdjustmentBoard,
} from './projectAdjustments';
import { removeProjectAskAttachments, type AttachmentData, type AttachmentPart, type FolderFileData } from './attachments';
import type {
  AgentConfig,
  AgentSessionState,
  AgentWorktree,
  CoachingSignals,
  FileChange,
  MessageChanges,
  ChatMessage,
  Conversation,
  BudgetLimit,
  BudgetUsage,
  BranchPart,
  ConversationBranch,
  ConversationGroup,
  ConversationSchedule,
  ConversationSummary,
  CrossProjectHandBackReason,
  CrossProjectIntent,
  CrossProjectOrigin,
  CrossProjectRelay,
  CrossProjectStatus,
  AlertKind,
  ActiveBriefSynthesis,
  DetachedJobRecord,
  DistilledSkill,
  DistilledSkillProposal,
  DistilledSkillState,
  DistilledSkillTelemetry,
  DistilledSkillVersion,
  ExperienceDreamRun,
  ExperienceEpisodeDigest,
  ExperienceEvidenceSource,
  ExperiencePattern,
  ExperiencePatternState,
  ExperienceScope,
  ExpiredApprovalRecord,
  InboxItem,
  ShadowEvalResult,
  LinkedProjectSummary,
  ProjectLink,
  ProjectLinkRelation,
  InboxProjectAdjustment,
  InboxProjectBrief,
  LedgerCategory,
  LedgerState,
  MemoryKind,
  MemoryTidyRunRecord,
  ProjectLedgerEntry,
  InboxReadRequest,
  InboxSummary,
  Lang,
  LeadReview,
  MemberHandoffOption,
  MemberHandoffPart,
  CheckList,
  ConversationSettings,
  ChecksResult,
  DecisionOutcome,
  DecisionUsage,
  DecisionUsageGate,
  MessagePart,
  Mode,
  Permission,
  PermissionLevel,
  ProgressStatus,
  ProjectBriefSynthesis,
  ProjectAskHistoryEntry,
  ProjectAskBoardItem,
  ProjectAskMessage,
  ProjectAskMessageStatus,
  ProjectAskSuggestedAdjustment,
  ProjectAskSuggestedRelay,
  ProjectAskSuggestedTask,
  ProjectAskSummary,
  ProjectAskThread,
  ProjectPlan,
  PlannedThread,
  ProjectAdjustment,
  ProjectAdjustmentPlan,
  Provider,
  RunPause,
  TrackedRun,
  ScheduleHook,
  ScheduleRepeat,
  ScheduleResult,
  ScheduleTracking,
  ScheduleWatch,
  TeamPlan,
  TeamPreset,
  ToolCallKind,
  ToolStatus,
  MessageMeta,
  MessageStatus,
  MemoryAuthor,
  MemoryNote,
  MemoryPartNote,
  RecalledMemoryNote,
  SecretAsk,
  SkillInvocation,
  SkillUse,
  FixedCommandRun,
  StepItem,
  SideFollowUpKind,
  SideFollowUpMessage,
  SideFollowUpThread,
  StepsAnswer,
  InteractiveSession,
  SearchResult,
  SharedPage,
  Suggestion,
  SuggestionSource,
  SuggestionState,
  TaskAuthor,
  TaskAutomation,
  TaskBoard,
  TaskCard,
  TaskCardEvidence,
  TaskCardEvidenceActor,
  TaskCardStatus,
  TaskGroupInfo,
  TaskLink,
  TaskMessage,
  TaskMessageHandoff,
  TaskPartAction,
  TaskScheduleProposal,
  TaskThread,
  TaskThreadRole,
  EventSource,
  JobMetric,
  JobPart,
  JobStatus,
  JobWake,
  UiAnswer,
  InboxWorkspaceAsk,
  UiReplyRef,
  UiSpec,
  WorkspaceAskHistoryEntry,
  WorkspaceAskListItem,
  WorkspaceAskMessage,
  WorkspaceAskMessageStatus,
  WorkspaceAskRoute,
  WorkspaceAskThread,
} from '../shared/types';
import {
  ALERT_KINDS,
  ATTACHMENT_LIMITS,
  CROSS_PROJECT_LIMITS,
  HAND_BACK_REASONS,
  type HandBackReason,
  FOLDER_MIME_TYPE,
  JOB_STATUSES,
  LANGS,
  MEMORY_BASES,
  MEMORY_KINDS,
  MEMORY_STATES,
  PERMISSION_LEVELS,
  PERMISSION_ORDER,
  permissionAbove,
  ADJUSTMENT_LEAD_SENDER,
  PROJECT_BRIEF_FILENAME,
  PROJECT_BRIEF_LIMITS,
  PROJECT_STARTS,
  TECH_DEPTHS,
  type ProjectStart,
  type TechDepth,
  type TaskReview,
  SUGGESTION_LIMITS,
  PROGRESS_STATUSES,
  DECISION_OUTCOMES,
  DECISION_USAGE_GATES,
  PROVIDERS,
  isBuiltinProvider,
  isCustomAcpProvider,
  TASK_CARD_STATUSES,
  TASK_EVIDENCE_KINDS,
  TASK_LIMITS,
  TEAM_WORKTREE,
  TOOL_CALL_KINDS,
  TRIGGER_SOURCES,
  agentLimitsFor,
  canSetCardEvidence,
  taskCardEvidenceKindFor,
  approvalsOf,
  cwdSettings,
  pendingPlan,
  EXTERNAL_BOT_PRESETS,
  type ExternalBotPreset,
  type ExternalBotSource,
  type ScheduleTrigger,
} from '../shared/types';
import { byAge, families, familyOf, type FamilyMember } from '../shared/family';
import { mailFolder, triggerKey, watchOf } from '../shared/schedule';
import { readProposal } from '../shared/scheduleProposal';
import { uiPlainText } from '../shared/ui';
import { searchTerms, snippetAround, termsIn } from '../shared/search';
import { shareLinkOf } from '../shared/share';
import { nul, prepareCached, transaction, type Database, type Statement } from './db';
import { reviewText } from '../shared/review';
import { currentLang, t, withLang } from './i18n';
import { overallStatus } from '../shared/checks';
import { replyBlocksGoal } from '../shared/tracking';
import { handBackNote, handBackReason } from '../shared/handBack';
import { builtinPresets } from './presets';
import { isPermission } from './taskGroups';

/** Fixed SQL identifiers for the two kinds of uploads whose private originals survive a run. */
const UPLOAD_TABLES = {
  schedule: { table: 'schedule_attachments', owner: 'conversation_id' },
  project: { table: 'project_attachments', owner: 'group_id' },
} as const;
type UploadOwner = keyof typeof UPLOAD_TABLES;

/** Content and owner identify each upload. Keep the first position when the same upload appears twice. */
function identifiedFiles(ownerId: string, files: AttachmentData[]): Map<string, AttachmentData> {
  const indexed = new Map<string, AttachmentData>();
  for (const file of files) {
    const hash = createHash('sha256')
      .update(JSON.stringify([ownerId, file.name, file.mimeType]))
      .update(file.bytes);
    for (const f of file.files ?? []) hash.update(`${Buffer.byteLength(f.path)}:${f.path}:${f.bytes.length}:`).update(f.bytes);
    indexed.set(hash.digest('hex'), file);
  }
  return indexed;
}

interface ShareRow {
  id: string;
  kind: string | null;
  conversation_id: string;
  group_id: string | null;
  title: string;
  up_to_message_id: string | null;
  up_to_agent: string | null;
  url: string;
  gist_url: string;
  created_at: number;
  tasks: number;
  files: number;
  files_gist: string | null;
  unfinished: number;
  /** How many conversations have its conversation's id: 0 once it was deleted. */
  live: number;
  /** How many live projects have its group's id: 0 once it was deleted or turned back into a plain group. */
  group_live: number;
}

/** How many notifications the inbox keeps: past them, the oldest go. */
export const INBOX_KEPT = 200;

/** How many sessions' grants each CLI keeps (`Store.sessionGrants()`): past them, the oldest go. */
export const SESSION_GRANTS_KEPT = 1000;

interface NotificationRow {
  id: string;
  conversation_id: string | null;
  group_id: string | null;
  title: string;
  kind: string;
  agent: string | null;
  text: string | null;
  created_at: number;
  read_at: number | null;
}

/** A share with whether its conversation or project is still there. */
const SHARE_SELECT = `SELECT s.*,
  (SELECT COUNT(*) FROM conversations c WHERE c.id = s.conversation_id) AS live,
  (SELECT COUNT(*) FROM conversation_groups g WHERE g.id = s.group_id AND g.task_since IS NOT NULL) AS group_live
  FROM shares s`;

function shareFromRow(r: ShareRow): SharedPage {
  const isProject = r.kind === 'project';
  return {
    id: r.id,
    ...(isProject ? { kind: 'project' as const } : {}),
    conversationId: r.conversation_id,
    ...(r.group_id ? { groupId: r.group_id } : {}),
    title: r.title,
    ...(r.up_to_message_id ? { upTo: { messageId: r.up_to_message_id, agentName: r.up_to_agent ?? '' } } : {}),
    // A link kept from before share links names the same gist on one, which link previews can read.
    url: shareLinkOf(r.url),
    gistUrl: r.gist_url,
    createdAt: r.created_at,
    ...(isProject ? (r.group_live ? {} : { groupGone: true }) : r.live ? {} : { conversationGone: true }),
    ...(r.tasks ? { tasks: r.tasks } : {}),
    ...(r.files ? { files: r.files } : {}),
    ...(r.files_gist ? { filesGist: r.files_gist } : {}),
    ...(r.unfinished ? { unfinished: true } : {}),
  };
}

interface ConversationRow {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  mode: Mode;
  rounds: number;
  max_hops: number;
  permission: Permission;
  cwd: string;
  extra_cwds: string | null;
  auto_team: number;
  auto_confirm: number;
  lead_review: number;
  tech_depth: string | null;
  approvals: string | null;
  steer: number;
  checks: string | null;
  allow_rules: string | null;
  queue: string | null;
  pause: string | null;
  held_by_stop: number;
  branch: string | null;
  budget: string | null;
  task_role: string | null;
  bot_source: string | null;
}

function parseBotSource(raw: string | null | undefined): ExternalBotSource | undefined {
  if (!raw) return undefined;
  const v = parseJson<Record<string, unknown>>(raw, {});
  if (typeof v.clientId !== 'string' || !v.clientId || typeof v.name !== 'string' || !v.name) return undefined;
  const preset =
    typeof v.preset === 'string' && (EXTERNAL_BOT_PRESETS as readonly string[]).includes(v.preset)
      ? (v.preset as ExternalBotPreset)
      : undefined;
  return { clientId: v.clientId, name: v.name, ...(preset ? { preset } : {}) };
}

interface AgentRow {
  agent_id: string;
  name: string;
  provider: Provider;
  role: string;
  model: string | null;
  effort: string | null;
  tools: string | null;
  account: string | null;
  limits: string | null;
  permission: string | null;
  follows_lead?: number | null;
}

interface MessageRow {
  id: string;
  author_kind: 'user' | 'agent' | 'system';
  agent_id: string | null;
  agent_name: string | null;
  provider: Provider | null;
  created_at: number;
  status: MessageStatus;
  passed: number;
  silent?: string | null;
  error: string | null;
  round: number | null;
  duration_ms: number | null;
  cost_usd: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  change_root: string | null;
  change_base: string | null;
  change_head: string | null;
  change_isolated: number | null;
  change_branch: string | null;
  more_changes: string | null;
  plan: string | null;
  review: string | null;
  checks: string | null;
  queued: number | null;
  steered: string | null;
  usage_question_id: string | null;
  auto_fix: string | null;
  task_wake: string | null;
  suggested: number | null;
  asked: number | null;
  interrupted: number | null;
  scheduled: number | null;
  schedule_id: string | null;
  autonomous: number | null;
  tracked: string | null;
  event: string | null;
  event_source: string | null;
  ui_reply: string | null;
  card_answer: number | null;
  decisions: string | null;
  compaction: string | null;
}

interface ScheduleRow {
  conversation_id: string;
  text: string;
  repeat: string;
  time_zone: string;
  lang: Lang;
  enabled: number;
  approvals: string;
  missed: string;
  updated_at: number;
  next_run_at: number | null;
  last_run_at: number | null;
  last_result: ScheduleResult | null;
  last_error: string | null;
  new_chat: number;
  last_chat_id: string | null;
  goal: string | null;
  tracking: string | null;
  hook: string | null;
  watch: string | null;
  command: string | null;
  command_only: number;
  skills: string | null;
  made_id: string | null;
  budget: string | null;
  consecutive_failures: number | null;
  idle_runs: number | null;
}

interface ChangeRow {
  message_id: string;
  path: string;
  status: FileChange['status'];
  added: number | null;
  deleted: number | null;
}

interface PartRow {
  message_id: string;
  type: MessagePart['type'];
  text: string | null;
  tool_id: string | null;
  tool_name: string | null;
  tool_detail: string | null;
  tool_status: ToolStatus | null;
  tool_error: string | null;
  tool_output: string | null;
  /** JSON: plan entries, or the approval request. */
  data: string | null;
}

/** A member's record per CLI (`agent_sessions.by_cli`): only known CLIs and permissions are kept. */
function byCliOf(json: string | null): AgentSessionState['byCli'] {
  const raw = parseJson<Record<string, { permission?: unknown; home?: unknown; mustEmpty?: unknown }>>(json, {});
  const out: NonNullable<AgentSessionState['byCli']> = {};
  for (const p of PROVIDERS) {
    const e = raw[p];
    const permission = PERMISSION_ORDER.find((x) => x === e?.permission);
    if (!permission) continue;
    out[p] = {
      permission,
      ...(typeof e?.home === 'string' && e.home ? { home: e.home } : {}),
      ...(e?.mustEmpty === true ? { mustEmpty: true } : {}),
    };
  }
  return Object.keys(out).length ? out : undefined;
}

function parseJson<T>(json: string | null, fallback: T): T {
  if (!json) return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

const opt = <T>(v: T | null): T | undefined => (v === null ? undefined : v);

/** A group as stored: a task group's when `task_since` is set. */
interface GroupRow {
  id: string;
  name: string;
  pinned_at: number | null;
  pin_position: number | null;
  task_position: number | null;
  task_since: number | null;
  task_updated_at: number | null;
  task_goal: string | null;
  task_root: string | null;
  task_extra_roots: string | null;
  task_permission: string | null;
  task_lead_review: number | null;
  task_tech_depth: string | null;
  task_review: string | null;
  task_start: string | null;
  task_budget: string | null;
  bot_source: string | null;
}

/** The columns a group is read with (`Orchestrator.listGroups()` adds live execution-task progress for projects). */
const GROUP_COLUMNS = `g.id, g.name, g.pinned_at, g.pin_position, g.task_position, g.task_since, g.task_updated_at, g.task_goal, g.task_root, g.task_extra_roots, g.task_permission, g.task_lead_review, g.task_tech_depth, g.task_review, g.task_start, g.task_budget, g.bot_source`;

function parseExtraRoots(value: string | null | undefined): string[] | undefined {
  if (!value) return undefined;
  const parsed = parseJson<unknown>(value, null);
  if (!Array.isArray(parsed)) return undefined;
  const list = parsed.filter((d): d is string => typeof d === 'string' && d.length > 0);
  return list.length ? list : undefined;
}

function parsePermissionLevel(value: string | null): PermissionLevel | undefined {
  return PERMISSION_LEVELS.find((p) => p === value);
}

/** How a project's tasks go on (`TaskReview`): a project made before the choice (NULL) goes on at once. */
export function parseTaskReview(value: string | null | undefined): TaskReview {
  return value === 'manual' ? 'manual' : 'auto';
}

function parseProjectStart(value: string | null): ProjectStart | undefined {
  return PROJECT_STARTS.find((s) => s === value);
}

function parseTechDepth(value: string | null | undefined): TechDepth | undefined {
  return TECH_DEPTHS.find((d) => d === value);
}

function parseTaskRole(value: string | null | undefined): TaskThreadRole | undefined {
  return value === 'discovery' ? 'discovery' : undefined;
}

function parseBudget(value: string | null | undefined): BudgetLimit | undefined {
  if (!value) return undefined;
  return normalizeBudgetLimit(parseJson<unknown>(value, null));
}

function groupOfRow(r: GroupRow): ConversationGroup {
  const permission = parsePermissionLevel(r.task_permission);
  const leadReview = Boolean(r.task_lead_review);
  const techDepth = parseTechDepth(r.task_tech_depth);
  const budget = parseBudget(r.task_budget);
  const botSource = parseBotSource(r.bot_source);
  const extraRoots = r.task_root ? parseExtraRoots(r.task_extra_roots) : undefined;
  const pin = {
    ...(r.pinned_at !== null ? { pinnedAt: r.pinned_at } : {}),
    ...(r.pinned_at !== null && r.pin_position !== null ? { pinPosition: r.pin_position } : {}),
  };
  if (r.task_since !== null) {
    const root = r.task_root ? { root: r.task_root, ...(extraRoots ? { extraRoots } : {}) } : {};
    const start = parseProjectStart(r.task_start);
    return {
      id: r.id,
      name: r.name,
      ...pin,
      task: {
        goal: r.task_goal ?? '',
        since: r.task_since,
        ...root,
        ...(permission ? { permission } : {}),
        ...(leadReview ? { leadReview: true } : {}),
        ...(techDepth ? { techDepth } : {}),
        ...(parseTaskReview(r.task_review) === 'manual' ? { review: 'manual' as const } : {}),
        ...(start ? { start } : {}),
        ...(budget ? { budget } : {}),
      },
      ...(botSource ? { botSource } : {}),
    };
  }
  return {
    id: r.id,
    name: r.name,
    ...pin,
    ...(r.task_goal ? { keptGoal: r.task_goal } : {}),
    ...(r.task_root ? { keptRoot: r.task_root } : {}),
    ...(extraRoots ? { keptExtraRoots: extraRoots } : {}),
    ...(permission ? { keptPermission: permission } : {}),
    ...(leadReview ? { keptLeadReview: true } : {}),
    ...(techDepth ? { keptTechDepth: techDepth } : {}),
    ...(budget ? { keptBudget: budget } : {}),
    ...(botSource ? { botSource } : {}),
  };
}

/** What a conversation that is no longer a thread of a task leaves behind (an SQL `SET` list). */
const LEFT_TASK =
  'task_purpose = NULL, task_purpose_by = NULL, task_role = NULL, task_read_seq = NULL, task_joined_seq = NULL, task_unshared = NULL';

interface TaskCardRow {
  id: string;
  title: string;
  notes: string | null;
  notes_by: string | null;
  status: string;
  conversation_id: string | null;
  source_thread_id: string | null;
  source_message_id: string | null;
  evidence: string | null;
  author: string;
  created_at: number;
  updated_at: number;
}

function parseCardEvidence(json: string | null): TaskCardEvidence | undefined {
  const raw = parseJson<Record<string, unknown> | null>(json, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const kind = TASK_EVIDENCE_KINDS.find((k) => k === raw.kind);
  if (!kind) return undefined;
  return {
    kind,
    ...(typeof raw.summary === 'string' && raw.summary ? { summary: raw.summary } : {}),
    ...(typeof raw.ref === 'string' && raw.ref ? { ref: raw.ref } : {}),
    ...(typeof raw.checkPassed === 'boolean' ? { checkPassed: raw.checkPassed } : {}),
    ...(typeof raw.verifiedAt === 'number' && Number.isFinite(raw.verifiedAt) ? { verifiedAt: raw.verifiedAt } : {}),
    ...(typeof raw.verifiedBy === 'string' && raw.verifiedBy ? { verifiedBy: raw.verifiedBy } : {}),
  };
}

function parseMessageHandoff(json: string | null): TaskMessageHandoff | undefined {
  const raw = parseJson<Record<string, unknown> | null>(json, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const str = (k: string) => (typeof raw[k] === 'string' && (raw[k] as string).trim() ? (raw[k] as string).trim() : undefined);
  const owner = str('owner');
  const criteria = str('criteria');
  const scope = str('scope');
  const risks = str('risks');
  const artifact = str('artifact');
  const artifactVerified = raw.artifactVerified === true ? (true as const) : undefined;
  const changedFiles =
    typeof raw.changedFiles === 'number' && Number.isInteger(raw.changedFiles) && raw.changedFiles >= 0 ? raw.changedFiles : undefined;
  const userWords = str('userWords');
  if (!owner && !criteria && !scope && !risks && !artifact && changedFiles === undefined && !userWords) return undefined;
  return {
    ...(owner ? { owner } : {}),
    ...(criteria ? { criteria } : {}),
    ...(scope ? { scope } : {}),
    ...(risks ? { risks } : {}),
    ...(artifact ? { artifact } : {}),
    ...(artifact && artifactVerified ? { artifactVerified } : {}),
    ...(changedFiles !== undefined ? { changedFiles } : {}),
    ...(userWords ? { userWords } : {}),
  };
}

/** Trust rank of card evidence: `self-reported` < `verified` < `approved`. */
function evidenceRank(kind: TaskCardEvidence['kind'] | undefined): number {
  if (kind === 'approved') return 3;
  if (kind === 'verified') return 2;
  if (kind === 'self-reported') return 1;
  return 0;
}

/** Whether a card keeps its notes when `by` writes it new ones: an agent's never replace the user's. */
export function notesKept(card: Pick<TaskCard, 'notes' | 'notesBy'>, by: 'user' | 'agent'): boolean {
  return by === 'agent' && Boolean(card.notes) && card.notesBy !== 'agent';
}

/** A card as the board shows it: on a thread only while that thread is in the task (`threads`). */
function cardOfRow(r: TaskCardRow, threads: ReadonlySet<string>): TaskCard {
  const status = (TASK_CARD_STATUSES as readonly string[]).includes(r.status) ? (r.status as TaskCardStatus) : 'todo';
  const author = parseJson<TaskAuthor>(r.author, { kind: 'user' });
  const evidence = parseCardEvidence(r.evidence);
  return {
    id: r.id,
    title: r.title,
    ...(r.notes ? { notes: r.notes, notesBy: r.notes_by === 'agent' ? 'agent' : 'user' } : {}),
    status,
    ...(r.conversation_id && threads.has(r.conversation_id) ? { threadId: r.conversation_id } : {}),
    ...(r.source_thread_id && r.source_message_id && threads.has(r.source_thread_id)
      ? { source: { threadId: r.source_thread_id, messageId: r.source_message_id } }
      : {}),
    ...(evidence ? { evidence } : {}),
    author: author.kind === 'agent' && typeof author.name === 'string' ? author : { kind: 'user' },
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * How a project message waits (`task_messages.held`): for the user's review of its sender's work (`HELD_REVIEW`), or for
 * the reply that sends it to be done (`HELD_SENDING`, `Store.holdSending()`). No task reads one that waits, nor is woken
 * by it (`held IS NULL` wherever they are read for a task).
 */
const HELD_REVIEW = 1;
const HELD_SENDING = 2;

interface TaskMessageRow {
  seq: number;
  group_id: string;
  held: number | null;
  id: string;
  from_conversation_id: string | null;
  from_title: string | null;
  from_name: string | null;
  from_permission: string | null;
  from_unattended: string | null;
  from_refuse_approvals: number;
  to_user: number;
  handled_at: number | null;
  to_lead: number;
  ask_id: string | null;
  to_conversation_id: string | null;
  to_title: string | null;
  text: string;
  handoff: string | null;
  expect_reply: number;
  reply_cycle: number;
  reply_resolved_at: number | null;
  reminder_of?: number | null;
  reply_timed_out_at?: number | null;
  reply_timeout_handed_at?: number | null;
  created_at: number;
}

function messageOfRow(r: TaskMessageRow): TaskMessage {
  const handoff = parseMessageHandoff(r.handoff);
  const fromPermission = isPermission(r.from_permission) ? r.from_permission : undefined;
  return {
    id: r.id,
    seq: r.seq,
    ...(r.from_conversation_id ? { from: { threadId: r.from_conversation_id, title: r.from_title ?? '', name: r.from_name ?? '' } } : {}),
    ...(r.from_conversation_id && fromPermission ? { fromPermission } : {}),
    ...(r.from_conversation_id && r.from_unattended ? { fromUnattended: r.from_unattended } : {}),
    ...(r.from_conversation_id && r.from_refuse_approvals ? { fromRefuseApprovals: true } : {}),
    ...(r.to_user ? { toUser: true as const } : {}),
    ...(r.handled_at !== null ? { handledAt: r.handled_at } : {}),
    ...(r.to_lead ? { toLead: true as const } : {}),
    ...(r.ask_id ? { askId: r.ask_id } : {}),
    ...(r.to_conversation_id ? { to: { threadId: r.to_conversation_id, title: r.to_title ?? '' } } : {}),
    text: r.text,
    ...(handoff ? { handoff } : {}),
    ...(r.expect_reply ? { expectReply: true as const } : {}),
    ...(r.reply_cycle ? { replyCycle: true as const } : {}),
    ...(r.reminder_of != null ? { reminderOf: r.reminder_of } : {}),
    ...(r.reply_timed_out_at != null ? { replyTimedOutAt: r.reply_timed_out_at } : {}),
    ...(r.reply_timeout_handed_at != null ? { replyTimeoutHandedAt: r.reply_timeout_handed_at } : {}),
    createdAt: r.created_at,
    // Waiting for the user's review; one waiting for its reply to be done is shown as any (it goes out in moments).
    ...(r.held === HELD_REVIEW ? { held: true as const } : {}),
  };
}

function toAgent(r: AgentRow): AgentConfig {
  const agent: AgentConfig = {
    id: r.agent_id,
    name: r.name,
    provider: r.provider,
    role: r.role,
    model: opt(r.model),
    effort: opt(r.effort),
  };
  const tools = parseTools(r.tools);
  if (tools) agent.tools = tools;
  if (r.account) agent.account = r.account;
  const limits = agentLimitsFor(r.provider, parseJson<unknown>(r.limits, undefined));
  if (limits) agent.limits = limits;
  const permission = PERMISSION_ORDER.find((p) => p === r.permission);
  if (permission) agent.permission = permission;
  if (r.follows_lead === 1) agent.followsLead = true;
  else if (r.follows_lead === 0) agent.followsLead = false;
  return agent;
}

/** An agent's tool exceptions as stored (JSON), or undefined when it has none. */
function parseTools(json: string | null): Record<string, boolean> | undefined {
  if (!json) return undefined;
  try {
    const v = JSON.parse(json) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    const out = Object.fromEntries(Object.entries(v).filter(([, on]) => typeof on === 'boolean')) as Record<string, boolean>;
    return Object.keys(out).length ? out : undefined;
  } catch {
    return undefined;
  }
}

function toolsJson(a: AgentConfig): string | null {
  return a.tools && Object.keys(a.tools).length ? JSON.stringify(a.tools) : null;
}

/** A member's limits as stored (JSON: `AgentLimits`), only those its CLI has; null when it has none. */
function limitsJson(a: AgentConfig): string | null {
  const limits = agentLimitsFor(a.provider, a.limits);
  return limits ? JSON.stringify(limits) : null;
}

type ToolData = Pick<Extract<MessagePart, { type: 'tool' }>, 'kind' | 'parentId' | 'agent' | 'model'>;

/**
 * What a tool part keeps in its `data` column: its kind (one this server does not know is dropped), the
 * call a subagent made it under, and a subagent's name and model, when it has them.
 */
function toolData(json: string | null): ToolData {
  const data = parseJson<unknown>(json, {});
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const kind = typeof d.kind === 'string' && (TOOL_CALL_KINDS as readonly string[]).includes(d.kind) ? (d.kind as ToolCallKind) : undefined;
  const out: ToolData = {};
  if (kind) out.kind = kind;
  for (const key of ['parentId', 'agent', 'model'] as const) {
    const v = text(d[key]);
    if (v) out[key] = v;
  }
  return out;
}

/** A steps card's words, one step a line: its `text` column, which search reads. */
const stepsSearchText = (items: readonly StepItem[]) => items.map((i) => i.text).join('\n');

/** A tool part's `data` column (`toolData()` reads it back), or null when it has none of it. */
function toolDataJson(p: Extract<MessagePart, { type: 'tool' }>): string | null {
  const data: ToolData = {
    ...(p.kind ? { kind: p.kind } : {}),
    ...(p.parentId ? { parentId: p.parentId } : {}),
    ...(p.agent ? { agent: p.agent } : {}),
    ...(p.model ? { model: p.model } : {}),
  };
  return Object.keys(data).length ? JSON.stringify(data) : null;
}

/** A whole number not below zero, as a part keeps a count or an index. */
function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function toPart(r: PartRow): MessagePart {
  switch (r.type) {
    case 'tool':
      return {
        type: 'tool',
        id: r.tool_id ?? '',
        name: r.tool_name ?? 'tool',
        detail: opt(r.tool_detail),
        ...toolData(r.data),
        status: r.tool_status ?? 'done',
        ...(r.tool_error ? { error: r.tool_error } : {}),
        ...(r.tool_output ? { output: r.tool_output } : {}),
      };
    case 'text': {
      const route = parseJson<{
        replyId?: unknown;
        name?: unknown;
        skill?: unknown;
        skills?: unknown;
        handBack?: unknown;
        undone?: unknown;
        approved?: unknown;
      } | null>(r.data, null);
      const followUp =
        typeof route?.replyId === 'string' && typeof route.name === 'string' ? { replyId: route.replyId, name: route.name } : undefined;
      const skill = skillOf(route?.skill);
      const skills = skillUsesOf(route?.skills);
      const handBack = HAND_BACK_REASONS.find((reason) => reason === route?.handBack);
      return {
        type: 'text',
        text: r.text ?? '',
        ...(followUp ? { followUp } : {}),
        ...(skill ? { skill } : {}),
        ...(skills ? { skills } : {}),
        ...(handBack ? { handBack } : {}),
        ...(isCount(route?.undone) && route.undone > 0 ? { undone: route.undone } : {}),
        ...(route?.approved === true ? { approved: true as const } : {}),
      };
    }
    case 'thinking':
      return { type: 'thinking', text: r.text ?? '' };
    case 'plan':
      return { type: 'plan', entries: parseJson(r.data, []) };
    case 'approval':
      return { type: 'approval', ...parseJson(r.data, { id: '', kind: 'other' as const, status: 'expired' as const }) };
    case 'attachment':
      return { type: 'attachment', ...parseJson(r.data, { id: '', name: 'file', mimeType: 'application/octet-stream', size: 0 }) };
    case 'outbox':
      return {
        type: 'outbox',
        ...parseJson(r.data, { id: '', tool: '', title: '', preview: { fields: [] }, status: 'failed' as const }),
      };
    case 'notice': {
      // What the agent is told of it at its next turn, kept across a restart.
      const d = parseJson<{ forAgent?: unknown }>(r.data, {});
      return { type: 'notice', text: r.text ?? '', ...(typeof d.forAgent === 'string' ? { forAgent: d.forAgent } : {}) };
    }
    case 'secrets': {
      const d = parseJson<{ id?: unknown; folder?: unknown; asks?: unknown; byRelay?: unknown }>(r.data, {});
      return {
        type: 'secrets',
        id: typeof d.id === 'string' ? d.id : '',
        folder: typeof d.folder === 'string' ? d.folder : '',
        asks: Array.isArray(d.asks) ? (d.asks as SecretAsk[]) : [],
        ...(d.byRelay === true ? { byRelay: true } : {}),
      };
    }
    case 'command':
      return {
        type: 'command',
        ...parseJson(r.data, {
          id: '',
          folder: '',
          proposal: { name: '', run: '', hosts: [], secrets: [] },
          status: 'dismissed' as const,
        }),
      };
    case 'handover':
      return {
        type: 'handover',
        ...parseJson(r.data, { id: '', reason: '', modes: ['screencast' as const], status: 'expired' as const }),
      };
    case 'job':
      return { type: 'job', ...jobData(r.data) };
    case 'command-changed': {
      const d = parseJson<Record<string, unknown>>(r.data, {});
      return {
        type: 'command-changed',
        commandId: typeof d.commandId === 'string' ? d.commandId : '',
        name: typeof d.name === 'string' ? d.name : '',
        changed: Array.isArray(d.changed) ? d.changed.filter((f): f is string => typeof f === 'string') : [],
        ...(d.approved === true ? { approved: true } : {}),
      };
    }
    case 'interactive': {
      const d = parseJson<Record<string, unknown>>(r.data, {});
      const status = d.status === 'proposed' || d.status === 'started' ? d.status : 'dismissed';
      return {
        type: 'interactive',
        id: typeof d.id === 'string' ? d.id : '',
        folder: typeof d.folder === 'string' ? d.folder : '',
        run: typeof d.run === 'string' ? d.run : '',
        ...(typeof d.reason === 'string' ? { reason: d.reason } : {}),
        ...(d.workdir === true ? { workdir: true } : {}),
        configFiles: Array.isArray(d.configFiles) ? d.configFiles.filter((f): f is string => typeof f === 'string') : [],
        ...(d.blocked === 'automation' || d.blocked === 'windows' ? { blocked: d.blocked } : {}),
        status,
        ...(d.session && typeof d.session === 'object' ? { session: d.session as InteractiveSession } : {}),
      };
    }
    case 'memory': {
      const notes = parseJson<{ notes?: unknown }>(r.data, {}).notes;
      return { type: 'memory', notes: Array.isArray(notes) ? (notes as MemoryPartNote[]) : [] };
    }
    case 'memory-recalled': {
      const raw = parseJson<{ notes?: unknown }>(r.data, {}).notes;
      const notes: RecalledMemoryNote[] = [];
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (!item || typeof item !== 'object') continue;
          const n = item as Record<string, unknown>;
          if (typeof n.id !== 'string' || !n.id || typeof n.text !== 'string' || !n.text) continue;
          if (n.source !== 'pinned' && n.source !== 'recalled') continue;
          if (n.scope !== 'global' && n.scope !== 'project' && n.scope !== 'group') continue;
          notes.push({
            id: n.id,
            text: n.text,
            source: n.source,
            scope: n.scope,
            ...(typeof n.cwd === 'string' && n.cwd ? { cwd: n.cwd } : {}),
            ...(typeof n.groupId === 'string' && n.groupId ? { groupId: n.groupId } : {}),
            ...(typeof n.basis === 'string' && (MEMORY_BASES as readonly string[]).includes(n.basis)
              ? { basis: n.basis as MemoryNote['basis'] }
              : {}),
            ...(typeof n.kind === 'string' && (MEMORY_KINDS as readonly string[]).includes(n.kind) ? { kind: n.kind as MemoryKind } : {}),
          });
        }
      }
      return { type: 'memory-recalled', notes };
    }
    case 'task': {
      const d = parseJson<{ groupId?: unknown; name?: unknown; actions?: unknown; lang?: unknown; againFrom?: unknown }>(r.data, {});
      return {
        type: 'task',
        groupId: typeof d.groupId === 'string' ? d.groupId : '',
        name: typeof d.name === 'string' ? d.name : '',
        actions: Array.isArray(d.actions) ? (d.actions as TaskPartAction[]) : [],
        ...(d.lang === 'en' || d.lang === 'zh-TW' ? { lang: d.lang } : {}),
        ...(isCount(d.againFrom) ? { againFrom: d.againFrom } : {}),
      };
    }
    case 'steps': {
      const data = parseJson<{ items?: unknown; answer?: unknown }>(r.data, {});
      const items = Array.isArray(data.items)
        ? data.items.flatMap((i: { text?: unknown; done?: unknown }) =>
            typeof i?.text === 'string' ? [{ text: i.text, ...(i.done === true ? { done: true } : {}) }] : [],
          )
        : [];
      const answer = data.answer && typeof data.answer === 'object' ? (data.answer as StepsAnswer) : undefined;
      return { type: 'steps', items, ...(answer ? { answer } : {}) };
    }
    case 'schedule': {
      const d = parseJson<{ proposal?: unknown; status?: unknown }>(r.data, {});
      // Read again as a block's would be: a part kept by an older or newer server stays one that can be shown.
      const proposal = readProposal(d.proposal) ?? { text: '', repeat: { kind: 'manual' as const } };
      const status = d.status === 'created' || d.status === 'dismissed' ? d.status : undefined;
      return { type: 'schedule', proposal, ...(status ? { status } : {}) };
    }
    case 'progress': {
      const status = parseJson<{ status?: unknown }>(r.data, {}).status;
      return {
        type: 'progress',
        status: PROGRESS_STATUSES.includes(status as never) ? (status as ProgressStatus) : 'working',
        text: r.text ?? '',
      };
    }
    case 'ui': {
      const d = parseJson<{ id?: unknown; spec?: unknown; asks?: unknown; dropped?: unknown; answer?: unknown }>(r.data, {});
      const spec = d.spec && typeof d.spec === 'object' ? (d.spec as UiSpec) : { components: [] };
      const answer = d.answer && typeof d.answer === 'object' ? (d.answer as UiAnswer) : undefined;
      return {
        type: 'ui',
        id: typeof d.id === 'string' && d.id ? d.id : 'ui_0',
        spec,
        asks: d.asks === true,
        ...(typeof d.dropped === 'number' && d.dropped > 0 ? { dropped: d.dropped } : {}),
        ...(answer ? { answer } : {}),
      };
    }
    case 'html-widget': {
      const d = parseJson<{ id?: unknown; artifactId?: unknown; title?: unknown; html?: unknown; file?: unknown; summary?: unknown }>(
        r.data,
        {},
      );
      return {
        type: 'html-widget',
        id: typeof d.id === 'string' && d.id ? d.id : 'widget_0',
        ...(typeof d.artifactId === 'string' && d.artifactId ? { artifactId: d.artifactId } : {}),
        ...(typeof d.title === 'string' && d.title ? { title: d.title } : {}),
        ...(typeof d.html === 'string' ? { html: d.html } : {}),
        ...(typeof d.file === 'string' ? { file: d.file } : {}),
        ...(typeof d.summary === 'string' && d.summary ? { summary: d.summary } : {}),
      };
    }
    case 'member-handoff': {
      const d = parseJson<{ source?: unknown; reason?: unknown; options?: unknown; status?: unknown; chosen?: unknown }>(r.data, {});
      const source: MemberHandoffPart['source'] =
        d.source === 'api' || d.source === 'declared' || d.source === 'heuristic' ? d.source : 'declared';
      const status: MemberHandoffPart['status'] =
        d.status === 'pending' || d.status === 'switched' || d.status === 'dismissed' ? d.status : 'pending';
      const options: MemberHandoffOption[] = Array.isArray(d.options)
        ? d.options.flatMap((o: unknown): MemberHandoffOption[] => {
            if (!o || typeof o !== 'object') return [];
            const x = o as Record<string, unknown>;
            if (typeof x.id !== 'string' || !x.id || typeof x.name !== 'string' || !x.name || typeof x.provider !== 'string') return [];
            if (!isBuiltinProvider(x.provider) && !isCustomAcpProvider(x.provider)) return [];
            if (x.kind !== 'member' && x.kind !== 'provider') return [];
            return [
              {
                id: x.id,
                kind: x.kind,
                ...(typeof x.agentId === 'string' && x.agentId ? { agentId: x.agentId } : {}),
                name: x.name,
                provider: x.provider as Provider,
                ...(typeof x.model === 'string' && x.model ? { model: x.model } : {}),
                ...(typeof x.role === 'string' && x.role ? { role: x.role } : {}),
              },
            ];
          })
        : [];
      const c = d.chosen && typeof d.chosen === 'object' ? (d.chosen as Record<string, unknown>) : undefined;
      const chosen =
        c &&
        typeof c.id === 'string' &&
        (c.kind === 'member' || c.kind === 'provider') &&
        typeof c.agentId === 'string' &&
        typeof c.name === 'string' &&
        typeof c.provider === 'string' &&
        (isBuiltinProvider(c.provider) || isCustomAcpProvider(c.provider))
          ? {
              id: c.id,
              kind: c.kind as 'member' | 'provider',
              agentId: c.agentId,
              name: c.name,
              provider: c.provider as Provider,
              ...(c.added === true ? { added: true as const } : {}),
            }
          : undefined;
      return {
        type: 'member-handoff',
        source,
        ...(typeof d.reason === 'string' && d.reason ? { reason: d.reason } : {}),
        options,
        status,
        ...(chosen ? { chosen } : {}),
      };
    }
    default:
      return { type: 'text', text: r.text ?? '' };
  }
}

/** A user message's skill (`SkillInvocation`) as stored with its text part; undefined when it is not one. */
function skillOf(v: unknown): SkillInvocation | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const s = v as Record<string, unknown>;
  if (typeof s.name !== 'string' || typeof s.agentId !== 'string' || typeof s.agentName !== 'string') return undefined;
  if (s.source !== 'builtin' && s.source !== 'library' && s.source !== 'cli') return undefined;
  return { name: s.name, source: s.source, agentId: s.agentId, agentName: s.agentName };
}

/**
 * Several skills (`SkillUse`), as a message's text part or an automation keeps them; undefined when there are
 * none that can be read. One that cannot be read is left out.
 */
export function skillUsesOf(v: unknown): SkillUse[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const uses = v.flatMap((x): SkillUse[] => {
    if (!x || typeof x !== 'object') return [];
    const s = x as Record<string, unknown>;
    if (
      typeof s.name !== 'string' ||
      typeof s.provider !== 'string' ||
      (!isBuiltinProvider(s.provider) && !isCustomAcpProvider(s.provider))
    )
      return [];
    if (s.source !== 'builtin' && s.source !== 'library' && s.source !== 'cli') return [];
    const member = typeof s.agentId === 'string' && typeof s.agentName === 'string';
    return [
      {
        name: s.name,
        source: s.source,
        provider: s.provider as Provider,
        ...(member ? { agentId: s.agentId as string, agentName: s.agentName as string } : {}),
        ...(!member && s.unused === true ? { unused: true as const } : {}),
      },
    ];
  });
  return uses.length ? uses : undefined;
}

/** Columns of one part: text, tool_id, tool_name, tool_detail, tool_status, tool_error, tool_output, data. */
function partColumns(p: MessagePart): (string | null)[] {
  switch (p.type) {
    case 'text':
      return [
        p.text,
        null,
        null,
        null,
        null,
        null,
        null,
        p.followUp || p.skill || p.skills?.length || p.handBack || p.undone || p.approved
          ? JSON.stringify({
              ...p.followUp,
              ...(p.skill ? { skill: p.skill } : {}),
              ...(p.skills?.length ? { skills: p.skills } : {}),
              ...(p.handBack ? { handBack: p.handBack } : {}),
              ...(p.undone ? { undone: p.undone } : {}),
              ...(p.approved ? { approved: true } : {}),
            })
          : null,
      ];
    case 'thinking':
      return [p.text, null, null, null, null, null, null, null];
    case 'notice':
      return [p.text, null, null, null, null, null, null, p.forAgent ? JSON.stringify({ forAgent: p.forAgent }) : null];
    case 'tool':
      return [null, p.id, p.name, nul(p.detail), p.status, nul(p.error), nul(p.output), toolDataJson(p)];
    case 'plan':
      return [null, null, null, null, null, null, null, JSON.stringify(p.entries)];
    case 'progress':
      return [p.text, null, null, null, null, null, null, JSON.stringify({ status: p.status })];
    // The steps' words in `text` too, which search reads.
    case 'steps':
      return [stepsSearchText(p.items), null, null, null, null, null, null, JSON.stringify({ items: p.items, answer: p.answer })];
    case 'ui': {
      const { type: _type, ...data } = p;
      return [uiPlainText(p.spec, p.answer), null, null, null, null, null, null, JSON.stringify(data)];
    }
    case 'html-widget': {
      const { type: _type, ...data } = p;
      const searchText = [p.title, p.summary].filter(Boolean).join('\n') || null;
      return [searchText, null, null, null, null, null, null, JSON.stringify(data)];
    }
    case 'approval':
    case 'attachment':
    case 'memory':
    case 'memory-recalled':
    case 'task':
    case 'schedule':
    case 'outbox':
    case 'secrets':
    case 'command':
    case 'command-changed':
    case 'handover':
    case 'job':
    case 'interactive':
    case 'member-handoff': {
      const { type: _type, ...data } = p;
      return [null, null, null, null, null, null, null, JSON.stringify(data)];
    }
  }
}

function toChanges(r: MessageRow, files: FileChange[]): MessageChanges[] | undefined {
  if (!r.change_root || !r.change_base || !r.change_head) return undefined;
  const first: MessageChanges = {
    root: r.change_root,
    base: r.change_base,
    head: r.change_head,
    files,
    isolated: Boolean(r.change_isolated),
    branch: opt(r.change_branch),
  };
  return [first, ...moreChanges(r.more_changes)];
}

/** The changes in the repositories after the first (`more_changes`), leaving out any that cannot be read. */
function moreChanges(json: string | null): MessageChanges[] {
  const list = parseJson<unknown>(json, []);
  if (!Array.isArray(list)) return [];
  return list.filter(
    (c): c is MessageChanges =>
      Boolean(c) &&
      typeof c.root === 'string' &&
      typeof c.base === 'string' &&
      typeof c.head === 'string' &&
      Array.isArray(c.files) &&
      typeof c.isolated === 'boolean',
  );
}

/** A conversation's working directories after the first (`extra_cwds`), leaving out what cannot be read. */
function extraCwdsOf(json: string | null): string[] {
  const list = parseJson<unknown>(json, []);
  return Array.isArray(list) ? list.filter((d): d is string => typeof d === 'string' && d.length > 0) : [];
}

/**
 * Whether a message's `event_source` names where its event came from other than the webhook: what a
 * trigger found, a schedule's fixed command, or a background job that ended (absent, or anything else: the webhook).
 */
function isEventSource(v: string | null): v is Exclude<EventSource, 'webhook'> {
  return v === 'command' || v === 'job' || (TRIGGER_SOURCES as (string | null)[]).includes(v);
}

/** A job card as kept (`MessagePart` `job`), read back whole, with what cannot be read made harmless. */
function jobData(json: string | null): Omit<JobPart, 'type'> {
  const d = parseJson<Record<string, unknown>>(json, {});
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const status = (JOB_STATUSES as readonly unknown[]).includes(d.status) ? (d.status as JobStatus) : 'error';
  const metrics =
    d.metrics && typeof d.metrics === 'object' && !Array.isArray(d.metrics)
      ? Object.fromEntries(
          Object.entries(d.metrics as Record<string, unknown>).filter((e): e is [string, JobMetric] =>
            ['number', 'string', 'boolean'].includes(typeof e[1]),
          ),
        )
      : undefined;
  const woke = ['woke', 'queued', 'off', 'limit', 'none'].includes(d.woke as string) ? (d.woke as JobWake) : undefined;
  return {
    id: str(d.id),
    name: str(d.name),
    command: str(d.command),
    cwd: str(d.cwd),
    outDir: str(d.outDir),
    logFile: str(d.logFile),
    sandboxed: d.sandboxed !== false,
    status,
    startedAt: num(d.startedAt) ?? 0,
    ...(num(d.endedAt) !== undefined ? { endedAt: num(d.endedAt)! } : {}),
    ...(d.handBackPending === true ? { handBackPending: true as const } : {}),
    timeoutMin: num(d.timeoutMin) ?? 0,
    ...(num(d.exitCode) !== undefined ? { exitCode: num(d.exitCode)! } : {}),
    ...(typeof d.reason === 'string' ? { reason: d.reason } : {}),
    ...(typeof d.tail === 'string' ? { tail: d.tail } : {}),
    ...(metrics && Object.keys(metrics).length ? { metrics } : {}),
    wake: d.wake !== false,
    ...(woke ? { woke } : {}),
    ...(LANGS.includes(d.lang as Lang) ? { lang: d.lang as Lang } : {}),
  };
}

function toMessage(r: MessageRow, parts: MessagePart[], files: FileChange[]): ChatMessage {
  const compaction = parseCompactionUsage(parseJson<unknown>(r.compaction, undefined));
  const meta = {
    round: opt(r.round),
    durationMs: opt(r.duration_ms),
    costUsd: opt(r.cost_usd),
    inputTokens: opt(r.input_tokens),
    outputTokens: opt(r.output_tokens),
    ...(compaction ? { compaction } : {}),
  };
  const hasMeta = Object.values(meta).some((v) => v !== undefined);
  return {
    id: r.id,
    author: r.author_kind === 'agent' ? { kind: 'agent', agentId: r.agent_id ?? '' } : { kind: r.author_kind },
    createdAt: r.created_at,
    parts,
    status: r.status,
    passed: r.passed ? true : undefined,
    ...(r.silent === 'quiet-pass' || r.silent === 'repeat-failure' ? { silent: r.silent as SilentReason } : {}),
    error: opt(r.error),
    meta: hasMeta ? meta : r.author_kind === 'agent' ? {} : undefined,
    agentName: opt(r.agent_name),
    provider: opt(r.provider),
    changes: toChanges(r, files),
    plan: parsePlan(r.plan),
    review: parseReview(r.review),
    ...checksOf(r.checks),
    queued: r.queued ? true : undefined,
    ...steeredOf(r.steered),
    ...autoFixOf(r.auto_fix),
    ...taskWakeOf(r.task_wake),
    ...(r.suggested
      ? {
          suggested: true,
          openingSource: r.suggested === 3 ? ('proactive' as const) : r.suggested === 2 ? ('project' as const) : ('exploration' as const),
        }
      : {}),
    ...(r.usage_question_id ? { usageQuestionId: r.usage_question_id } : {}),
    ...(r.asked ? { asked: true, ...(r.asked === 2 ? { designClarify: true as const } : {}) } : {}),
    ...(r.interrupted ? { interrupted: true } : {}),
    scheduled: r.scheduled ? true : undefined,
    ...(r.schedule_id ? { scheduleId: r.schedule_id } : {}),
    ...(r.autonomous ? { autonomous: true as const } : {}),
    ...(r.event ? { event: r.event } : {}),
    ...(r.event && isEventSource(r.event_source) ? { eventSource: r.event_source } : {}),
    ...trackedOf(r.tracked),
    ...(r.ui_reply ? { uiReply: parseJson<UiReplyRef | undefined>(r.ui_reply, undefined) } : {}),
    ...(r.card_answer ? { cardAnswer: true as const } : {}),
    ...decisionsOf(r.decisions),
  };
}

function toSchedule(r: ScheduleRow): ConversationSchedule | undefined {
  const repeat = parseRepeat(r.repeat);
  if (!repeat) return undefined;
  const tracking = parseTracking(r.tracking);
  const hook = parseHook(r.hook);
  const watches = repeat.kind === 'event' ? parseWatches(r.watch, repeat.triggers) : undefined;
  return {
    ...(r.made_id ? { id: r.made_id } : {}),
    text: r.text,
    repeat,
    timeZone: r.time_zone,
    lang: r.lang,
    enabled: Boolean(r.enabled),
    approvals: r.approvals === 'ask' ? 'ask' : 'deny',
    missed: r.missed === 'run' ? 'run' : 'skip',
    newChat: Boolean(r.new_chat),
    updatedAt: r.updated_at,
    ...(r.next_run_at !== null ? { nextRunAt: r.next_run_at } : {}),
    ...(r.last_run_at !== null ? { lastRunAt: r.last_run_at } : {}),
    ...(r.last_result ? { lastResult: r.last_result } : {}),
    ...(r.last_error ? { lastError: r.last_error } : {}),
    ...(r.last_chat_id ? { lastChatId: r.last_chat_id } : {}),
    ...(r.goal ? { goal: r.goal } : {}),
    ...(r.goal && tracking ? { tracking } : {}),
    ...(hook ? { hook } : {}),
    ...(watches ? { watches } : {}),
    ...(r.command ? { command: r.command, ...(r.command_only ? { commandOnly: true } : {}) } : {}),
    ...withSkills(r.command_only ? null : r.skills),
    ...(parseBudget(r.budget) ? { budget: parseBudget(r.budget) } : {}),
    ...(r.consecutive_failures ? { consecutiveFailures: r.consecutive_failures } : {}),
    ...(r.idle_runs ? { idleRuns: r.idle_runs } : {}),
  };
}

/** An automation's skills as stored (`schedules.skills`), when there are any that can be read. */
function withSkills(raw: string | null): { skills?: SkillUse[] } {
  const skills = raw ? skillUsesOf(parseJson<unknown>(raw, null)) : undefined;
  return skills ? { skills } : {};
}

/**
 * A schedule's times as stored, when they can be read. An automation saved before it could wait for
 * several things kept its one trigger as `trigger`: it is read as the only one of `triggers`. One saved
 * since keeps both (`storedRepeat()`), and `triggers` is what this version reads. A mail folder kept as
 * the inbox in another letter case is read as `INBOX` (`mailFolder()`), and a trigger that waits for
 * what an earlier one does is left out; one that waits for nothing it can read cannot be read.
 */
function parseRepeat(json: string | null): ScheduleRepeat | undefined {
  const r = parseJson<(ScheduleRepeat & { trigger?: unknown; triggers?: unknown }) | null>(json, null);
  if (!r || typeof r !== 'object') return undefined;
  if (r.kind !== 'event') return r;
  const listed: unknown[] = Array.isArray(r.triggers) ? r.triggers : r.trigger ? [r.trigger] : [];
  const keys = new Set<string>();
  const triggers = listed.flatMap((t): ScheduleTrigger[] => {
    if (!t || typeof t !== 'object' || !(TRIGGER_SOURCES as unknown[]).includes((t as { source?: unknown }).source)) return [];
    const tr = t as ScheduleTrigger;
    const read = tr.source === 'mail' ? { ...tr, folder: typeof tr.folder === 'string' ? mailFolder(tr.folder) : 'INBOX' } : tr;
    let key: string;
    try {
      key = triggerKey(read);
    } catch {
      return []; // its fields cannot be read
    }
    if (keys.has(key)) return [];
    keys.add(key);
    return [read];
  });
  return triggers.length ? { kind: 'event', triggers } : undefined;
}

/**
 * A schedule's times as they are written: an automation that starts when something happens keeps its
 * first trigger as `trigger` too, beside `triggers`, which a version from before it could wait for
 * several things reads (as waiting for that one, its checks starting afresh: it reads no object in
 * `watch`). Browsers get `triggers` only.
 */
function storedRepeat(r: ScheduleRepeat): string {
  return JSON.stringify(r.kind === 'event' ? { ...r, trigger: r.triggers[0] } : r);
}

/** A kept watch's key as `triggerKey()` writes it now: one from when the inbox's letter case still counted names `INBOX`. */
function currentKey(key: string): string {
  const k = parseJson<unknown>(key, null);
  return Array.isArray(k) && k.length === 3 && k[0] === 'mail' && typeof k[2] === 'string'
    ? JSON.stringify([k[0], k[1], mailFolder(k[2])])
    : key;
}

/**
 * What an automation that starts when something happens kept of each trigger's source, when it can be
 * read: one for each of its triggers that has one, in their order. One kept before an automation could
 * wait for several things (a single object) is its one trigger's.
 */
function parseWatches(json: string | null, triggers: ScheduleTrigger[]): ScheduleWatch[] | undefined {
  const v = parseJson<unknown>(json, null);
  const kept = (Array.isArray(v) ? v : v ? [v] : [])
    .filter(
      (w): w is ScheduleWatch =>
        Boolean(w) &&
        typeof w === 'object' &&
        typeof (w as ScheduleWatch).key === 'string' &&
        typeof (w as ScheduleWatch).nextCheckAt === 'number',
    )
    .map((w) => {
      const key = currentKey(w.key);
      return key === w.key ? w : { ...w, key };
    });
  const watches = triggers.flatMap((t) => watchOf({ watches: kept }, t) ?? []);
  return watches.length ? watches : undefined;
}

/** A schedule's tracking state as stored, when it can be read. */
function parseTracking(json: string | null): ScheduleTracking | undefined {
  const t = parseJson<ScheduleTracking | null>(json, null);
  if (!t || typeof t !== 'object' || !Array.isArray(t.notes)) return undefined;
  return { ...t, status: PROGRESS_STATUSES.includes(t.status) ? t.status : 'working' };
}

function parseHook(json: string | null): ScheduleHook | undefined {
  const h = parseJson<ScheduleHook | null>(json, null);
  return h && typeof h === 'object' && typeof h.createdAt === 'number' ? h : undefined;
}

/** What the sidebar shows of a schedule; times of day are shown in the schedule's time zone. */
function scheduleSummary(
  s: Pick<ConversationSchedule, 'enabled' | 'nextRunAt' | 'lastResult' | 'timeZone' | 'watches'> & { repeat?: ScheduleRepeat },
): ConversationSummary['schedule'] {
  const ofDay = s.repeat?.kind === 'daily' || s.repeat?.kind === 'weekly';
  return {
    enabled: s.enabled,
    ...(s.nextRunAt !== undefined ? { nextRunAt: s.nextRunAt } : {}),
    ...(s.lastResult ? { lastResult: s.lastResult } : {}),
    ...(ofDay ? { timeZone: s.timeZone } : {}),
    ...(s.repeat?.kind === 'manual' ? { manual: true } : {}),
    ...(s.repeat?.kind === 'event' ? { triggers: s.repeat.triggers } : {}),
    ...(s.repeat?.kind === 'event' && s.enabled && s.watches?.some((w) => w.error) ? { watchError: true } : {}),
  };
}

/** Whether any finished agent reply since the latest user message has a pending `member-handoff` card. */
function hasPendingPolicyHandoff(messages: readonly ChatMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.author.kind === 'user') return false;
    if (m.author.kind !== 'agent' || m.status === 'streaming') continue;
    if (m.parts.some((p) => p.type === 'member-handoff' && p.status === 'pending')) return true;
  }
  return false;
}

/**
 * Whether any agent's latest reply in the current round (since the latest user message) ended with an error,
 * was not kept quiet, and has no pending automatic `usage_reset` retry timer.
 */
function hasFailedRoundReply(messages: readonly ChatMessage[], limitRetryIds: ReadonlySet<string>): boolean {
  const seenAgents = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.author.kind === 'user') break;
    if (m.author.kind !== 'agent') continue;
    const key = m.author.agentId ?? '';
    if (seenAgents.has(key)) continue;
    seenAgents.add(key);
    if (m.status === 'error' && !m.silent && !limitRetryIds.has(m.id)) return true;
  }
  return false;
}

/** The latest agent reply's id and status, from memory when the conversation is open (it may be streaming). */
function statusOf(
  live: Conversation | undefined,
  stored: { id: string; status: MessageStatus; blocked?: boolean; silent?: SilentReason } | undefined,
): Pick<ConversationSummary, 'lastStatus' | 'lastReplyId' | 'blocked' | 'lastSilent'> {
  const reply = live ? [...live.messages].reverse().find((m) => m.author.kind === 'agent') : undefined;
  const last = reply ?? (live ? undefined : stored);
  if (!last) return {};
  // A finished reply whose tracked goal it says is held up needs the user (`blocked`).
  const blocked = reply ? replyBlocksGoal(reply) : stored?.blocked && last.status !== 'streaming';
  const lastSilent = reply ? reply.silent : stored?.silent;
  return {
    lastStatus: last.status,
    lastReplyId: last.id,
    ...(blocked ? { blocked: true } : {}),
    ...(lastSilent ? { lastSilent } : {}),
  };
}

/**
 * The waiting messages. A message is posted (saved as a message) before it leaves the queue, so one
 * that is in both was delivered just before the server died: it counts as delivered.
 */
function queueOf(json: string | null, messages: ChatMessage[]): Pick<Conversation, 'queue'> {
  if (!json) return {};
  const posted = new Set(messages.map((m) => m.id));
  const queue = parseJson<ChatMessage[]>(json, []).filter((m) => !posted.has(m.id));
  return queue.length ? { queue } : {};
}

/** The sidebar's view of a conversation's schedule, from memory when the conversation is open. */
function scheduleOf(live: Conversation | undefined, stored: ConversationSummary['schedule']): Pick<ConversationSummary, 'schedule'> {
  const schedule = live ? live.schedule && scheduleSummary(live.schedule) : stored;
  return schedule ? { schedule } : {};
}

/** A message's `tracked` run (JSON), when it has a sound one. */
function trackedOf(json: string | null): Pick<ChatMessage, 'tracked'> {
  const t = parseJson<Partial<TrackedRun> | null>(json, null);
  return t && typeof t.sourceId === 'string' && typeof t.due === 'number' && typeof t.attempt === 'number'
    ? { tracked: { sourceId: t.sourceId, due: t.due, attempt: t.attempt, retries: Boolean(t.retries) } }
    : {};
}

function pauseOf(json: string | null): Pick<Conversation, 'pause'> {
  const pause = parseJson<RunPause | null>(json, null);
  return pause ? { pause } : {};
}

/** Copied messages of a branch and where they were written (`BranchPart`); undefined when unreadable. */
function partOf(b: Partial<BranchPart> | null | undefined): BranchPart | undefined {
  if (typeof b?.fromId !== 'string' || typeof b.afterId !== 'string') return undefined;
  const via = Array.isArray(b.via)
    ? b.via.filter((v): v is { id: string; title: string } => typeof v?.id === 'string' && typeof v.title === 'string')
    : [];
  return {
    fromId: b.fromId,
    fromTitle: typeof b.fromTitle === 'string' ? b.fromTitle : '',
    afterId: b.afterId,
    ...(via.length ? { via: via.map((v) => ({ id: v.id, title: v.title })) } : {}),
  };
}

/** Where a branched conversation comes from; one that cannot be read is left out, as are unreadable earlier parts. */
function branchOf(json: string | null): Pick<Conversation, 'branch'> {
  const b = parseJson<Partial<ConversationBranch> | null>(json, null);
  const main = partOf(b);
  if (!main) return {};
  const earlier = Array.isArray(b?.earlier) ? b.earlier.map(partOf).filter((p) => p !== undefined) : [];
  const worktrees =
    b?.worktreeSources && typeof b.worktreeSources === 'object' && !Array.isArray(b.worktreeSources)
      ? Object.entries(b.worktreeSources).filter(([, id]) => typeof id === 'string')
      : [];
  return {
    branch: {
      ...main,
      ...(worktrees.length ? { worktreeSources: Object.fromEntries(worktrees) } : {}),
      ...(b?.independent === true ? { independent: true } : {}),
      ...(earlier.length ? { earlier } : {}),
    },
  };
}

/**
 * A part of a branch's copied messages whose line up ends in `deleted`, once that one is deleted:
 * where the deleted one came from goes after it (see `BranchPart.via`), so the family stays together.
 * Undefined when nothing changes.
 */
function partPast<P extends BranchPart>(part: P, deleted: { id: string; title: string; branch?: ConversationBranch }): P | undefined {
  const via = part.via ?? [];
  if ((via.at(-1)?.id ?? part.fromId) !== deleted.id) return undefined;
  const above =
    deleted.branch && !deleted.branch.independent
      ? [{ id: deleted.branch.fromId, title: deleted.branch.fromTitle }, ...(deleted.branch.via ?? [])]
      : [];
  // A deleted one further up keeps the title it had then.
  const kept = via.length ? [...via.slice(0, -1), { id: deleted.id, title: deleted.title }] : [];
  const next = [...kept, ...above];
  return next.length ? { ...part, via: next } : undefined;
}

/**
 * The branch of a conversation once `deleted` is deleted: each of its parts whose line up ends there
 * learns where the deleted one came from (`partPast`). Undefined when nothing changes.
 */
function branchPast(
  branch: ConversationBranch,
  deleted: { id: string; title: string; branch?: ConversationBranch },
): ConversationBranch | undefined {
  // An independent topic remembers its immediate source but never adopts that source's ancestors.
  if (branch.independent) {
    return branch.fromId === deleted.id && branch.fromTitle !== deleted.title ? { ...branch, fromTitle: deleted.title } : undefined;
  }
  const main = partPast(branch, deleted);
  const earlier = branch.earlier?.map((p) => partPast(p, deleted));
  if (!main && !earlier?.some(Boolean)) return undefined;
  return {
    ...(main ?? branch),
    ...(earlier ? { earlier: earlier.map((p, i) => p ?? branch.earlier![i]!) } : {}),
  };
}

function parsePlan(json: string | null): TeamPlan | undefined {
  if (!json) return undefined;
  try {
    return JSON.parse(json) as TeamPlan;
  } catch {
    return undefined;
  }
}

function parseReview(json: string | null): LeadReview | undefined {
  const review = parseJson<LeadReview | null>(json, null);
  return review && typeof review === 'object' ? review : undefined;
}

/** The members whose running turn a user message went into (`ChatMessage.steered`, steering). */
function steeredOf(json: string | null): Pick<ChatMessage, 'steered'> {
  const ids = parseJson<unknown>(json, null);
  const list = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
  return list.length ? { steered: list } : {};
}

/** Which automatic fix of the team checks a user message Relay sent is (`ChatMessage.autoFix`). */
function autoFixOf(json: string | null): Pick<ChatMessage, 'autoFix'> {
  const fix = parseJson<{ attempt?: unknown; of?: unknown } | null>(json, null);
  const n = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0;
  return fix && typeof fix === 'object' && n(fix.attempt) && n(fix.of)
    ? { autoFix: { attempt: fix.attempt as number, of: fix.of as number } }
    : {};
}

/** A message Relay sent by itself for a chat's project messages (`ChatMessage.taskWake`). */
function taskWakeOf(json: string | null): Pick<ChatMessage, 'taskWake'> {
  const wake = parseJson<{ attempt?: unknown; of?: unknown; byUser?: unknown } | null>(json, null);
  if (!wake || typeof wake !== 'object') return {};
  if (wake.byUser === true) return { taskWake: { byUser: true } };
  const n = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0;
  return n(wake.attempt) && n(wake.of) ? { taskWake: { attempt: wake.attempt as number, of: wake.of as number } } : {};
}

/** A system message's team checks result (`ChatMessage.checks`). */
function checksOf(json: string | null): Pick<ChatMessage, 'checks'> {
  const checks = parseJson<ChecksResult | null>(json, null);
  return checks && typeof checks === 'object' && Array.isArray(checks.outcomes) ? { checks } : {};
}

const VALID_DECISION_GATES = new Set<string>(DECISION_USAGE_GATES);
const VALID_DECISION_OUTCOMES = new Set<string>(DECISION_OUTCOMES);

/** System 1 decision model traces stored on a message (`ChatMessage.decisions`). */
function decisionsOf(json: string | null): Pick<ChatMessage, 'decisions'> {
  const raw = parseJson<unknown>(json, null);
  if (!Array.isArray(raw)) return {};
  const list: DecisionUsage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    if (d.kind !== 'decision') continue;
    if (typeof d.gate !== 'string' || !VALID_DECISION_GATES.has(d.gate)) continue;
    if (typeof d.threshold !== 'number' || !Number.isFinite(d.threshold)) continue;
    if (typeof d.passed !== 'boolean') continue;
    const entry: DecisionUsage = {
      kind: 'decision',
      gate: d.gate as DecisionUsageGate,
      threshold: d.threshold,
      passed: d.passed,
      ...(typeof d.probability === 'number' && Number.isFinite(d.probability) ? { probability: d.probability } : {}),
      ...(d.abstain === true ? { abstain: true } : {}),
      ...(typeof d.outcome === 'string' && VALID_DECISION_OUTCOMES.has(d.outcome) ? { outcome: d.outcome as DecisionOutcome } : {}),
      ...(typeof d.round === 'number' && Number.isInteger(d.round) && d.round > 0 ? { round: d.round } : {}),
      ...(typeof d.inputTokens === 'number' && Number.isFinite(d.inputTokens) ? { inputTokens: d.inputTokens } : {}),
      ...(typeof d.outputTokens === 'number' && Number.isFinite(d.outputTokens) ? { outputTokens: d.outputTokens } : {}),
      ...(typeof d.costUsd === 'number' && Number.isFinite(d.costUsd) ? { costUsd: d.costUsd } : {}),
    };
    list.push(entry);
  }
  return list.length ? { decisions: list } : {};
}

/** A conversation's or a template's check list (`ConversationSettings.checks`). */
function checkListOf(json: string | null): Pick<ConversationSettings, 'checks'> {
  const list = parseJson<CheckList | null>(json, null);
  return list && typeof list === 'object' ? { checks: list } : {};
}

const UPSERT_MESSAGE = `INSERT INTO messages (id, conversation_id, seq, author_kind, agent_id, agent_name, provider, created_at,
                       status, passed, error, round, duration_ms, cost_usd, input_tokens, output_tokens,
                       change_root, change_base, change_head, change_isolated, change_branch, more_changes, plan, review, queued,
                       asked, scheduled, schedule_id, autonomous, event, tracked, event_source, checks, steered, auto_fix, task_wake, usage_question_id, suggested, ui_reply, card_answer, decisions,
                       interrupted, compaction, silent)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET
   seq = excluded.seq, status = excluded.status, passed = excluded.passed, error = excluded.error,
   round = excluded.round, duration_ms = excluded.duration_ms, cost_usd = excluded.cost_usd,
   input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens,
   change_root = excluded.change_root, change_base = excluded.change_base, change_head = excluded.change_head,
   change_isolated = excluded.change_isolated, change_branch = excluded.change_branch,
   more_changes = excluded.more_changes, plan = excluded.plan, review = excluded.review,
   queued = excluded.queued, asked = excluded.asked, scheduled = excluded.scheduled, schedule_id = excluded.schedule_id,
   autonomous = excluded.autonomous, event = excluded.event,
   tracked = excluded.tracked, event_source = excluded.event_source, checks = excluded.checks, steered = excluded.steered,
   auto_fix = excluded.auto_fix, task_wake = excluded.task_wake, usage_question_id = excluded.usage_question_id, suggested = excluded.suggested,
   ui_reply = excluded.ui_reply, card_answer = excluded.card_answer, decisions = excluded.decisions, interrupted = excluded.interrupted, compaction = excluded.compaction, silent = excluded.silent`;

const UPSERT_PART = `INSERT INTO message_parts (message_id, idx, type, text, tool_id, tool_name, tool_detail, tool_status, tool_error,
                            tool_output, data)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
 ON CONFLICT(message_id, idx) DO UPDATE SET
   type = excluded.type, text = excluded.text, tool_id = excluded.tool_id, tool_name = excluded.tool_name,
   tool_detail = excluded.tool_detail, tool_status = excluded.tool_status, tool_error = excluded.tool_error,
   tool_output = excluded.tool_output, data = excluded.data`;

const DEFAULT_MAX_CACHED_CONVERSATIONS = 64;

/**
 * Lightweight runtime snapshot of a project conversation used by `Orchestrator.enrichTaskThreads()`
 * and `Store.adjustmentBoard()` so polling `GET /api/groups` never hydrates every project chat into RAM.
 */
export interface ThreadRuntimeSummary {
  id: string;
  queued: boolean;
  paused: boolean;
  heldByStop: boolean;
  userWrote: boolean;
  hasAnyAgentReply: boolean;
  lastNonSystem?: { authorKind: 'user' | 'agent'; status: MessageStatus; interrupted: boolean };
  pendingPlan: boolean;
  lastReplyBlocked: boolean;
  handedBack: boolean;
  designFailedSinceReply: boolean;
}

function samePartRow(a: readonly (string | number | null)[], b: readonly (string | number | null)[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const seenKey = (convId: string, agentId: string) => `${convId}\u0000${agentId}`;

/** Private start receipt and restart-resume metadata in the project's existing task_plan JSON. */
export interface StoredProjectPlan extends ProjectPlan {
  launch?: { ids: string[]; suggested: boolean; complete?: true };
  planRequest?: string;
  resumes?: number;
  lang?: Lang;
}

/** Baselines, delivery receipts, and restart-resume metadata are private. Only the selected IDs are needed for a retry in the UI. */
export interface StoredAdjustmentPlan extends ProjectAdjustmentPlan {
  targets?: Record<string, string>;
  launch?: { selected: string[]; ids: string[]; complete?: true };
  /** Items from an auto-applying batch that require explicit user confirmation (`goal`, `brief`, user-owned `purpose`). */
  remaining?: { items: ProjectAdjustment[]; targets: Record<string, string> };
  promptRequest?: string;
  automatic?: boolean;
  /** True when triggered by an incoming cross-project `request`: never auto-applies even in `auto` review mode. */
  forceProposed?: boolean;
  /** Originating cross-project relay ID when triggered by `requestCrossProject()` (keeps restart recovery in sync). */
  crossProjectRelayId?: string;
  /** Originating cross-project relay thread ID so follow-up `kind: 'relay'` items inherit hop & cycle tracking. */
  crossProjectThreadId?: string;
  resumes?: number;
  lang?: Lang;
}

/** Private restart-resume metadata in `project_brief_syntheses.data` JSON. */
export interface StoredBriefSynthesis extends ProjectBriefSynthesis {
  resumes?: number;
  lang?: Lang;
}

interface AdjustmentAcceptance {
  version: string;
  selected: string[];
  ids: string[];
}

export interface TaskRequest {
  scope: string;
  id: string;
  digest: string;
}

/** One reply's sending (`Store.holdSending()`): done once (`Store.releaseSending()`), however its turn ends. */
export interface SendingHold {
  readonly convId: string;
  done: boolean;
}

/**
 * SQLite-backed persistence. Conversations being used are kept in memory (the orchestrator mutates
 * them while streaming); changes are written back explicitly, message writes debounced.
 */
interface MemoryRow {
  id: string;
  text: string;
  cwd: string | null;
  normalized_cwd?: string | null;
  group_id?: string | null;
  kind?: string | null;
  expires_at?: number | null;
  basis: string;
  state: string;
  pinned: string | null;
  author: string;
  replaces: string | null;
  conversation_id: string | null;
  message_id: string | null;
  reason: string | null;
  created_at: number;
  updated_at: number;
  used_at: number | null;
  seq?: number | null;
  terms_len?: number | null;
  archived_at?: number | null;
  proposed_op?: string | null;
  proposed_by?: string | null;
  proposed_reason?: string | null;
  proposed_at?: number | null;
}

/** Who wrote a note, as kept (JSON); one this server cannot read is the user's. */
function memoryAuthorOf(json: string): MemoryAuthor {
  const a = parseJson<Record<string, unknown>>(json, {});
  const provider =
    typeof a.provider === 'string' && (isBuiltinProvider(a.provider) || isCustomAcpProvider(a.provider))
      ? (a.provider as Provider)
      : undefined;
  if (a.kind === 'agent' && typeof a.name === 'string' && provider) return { kind: 'agent', name: a.name, provider };
  if (a.kind === 'lead' && provider) return { kind: 'lead', provider };
  return { kind: 'user' };
}

function toMemoryNote(r: MemoryRow): MemoryNote {
  const proposalOp = r.proposed_op === 'archive' ? ('archive' as const) : r.proposed_op === 'pin' ? ('pin' as const) : undefined;
  const proposal =
    proposalOp && r.proposed_by && r.proposed_at != null
      ? {
          op: proposalOp,
          by: memoryAuthorOf(r.proposed_by),
          ...(r.proposed_reason ? { reason: r.proposed_reason } : {}),
          at: r.proposed_at,
        }
      : undefined;
  return {
    id: r.id,
    text: r.text,
    ...(r.cwd ? { cwd: r.cwd } : {}),
    ...(r.normalized_cwd ? { normalizedCwd: r.normalized_cwd } : {}),
    ...(r.group_id ? { groupId: r.group_id } : {}),
    ...(r.kind && (MEMORY_KINDS as readonly string[]).includes(r.kind) ? { kind: r.kind as MemoryKind } : {}),
    ...(r.expires_at != null ? { expiresAt: r.expires_at } : {}),
    basis: (MEMORY_BASES as readonly string[]).includes(r.basis) ? (r.basis as MemoryNote['basis']) : 'inferred',
    state: (MEMORY_STATES as readonly string[]).includes(r.state) ? (r.state as MemoryNote['state']) : 'archived',
    ...(r.pinned === 'user' || r.pinned === 'lead' ? { pinned: r.pinned } : {}),
    author: memoryAuthorOf(r.author),
    ...(r.replaces ? { replaces: r.replaces.split(',').filter(Boolean) } : {}),
    ...(r.conversation_id ? { conversationId: r.conversation_id } : {}),
    ...(r.message_id ? { messageId: r.message_id } : {}),
    ...(r.reason ? { reason: r.reason } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    ...(r.used_at ? { usedAt: r.used_at } : {}),
    ...(r.archived_at != null && r.state === 'archived' ? { archivedAt: r.archived_at } : {}),
    ...(proposal ? { proposal } : {}),
  };
}

/** Bump when `memoryTerms()` tokenization changes so derived FTS5 index rebuilds on startup. */
export const MEMORY_TERMS_VERSION = 1;

/**
 * The automation an automation's fixed command's finding is held for (`Store.holdScheduleEvent()`), and read back for
 * (`Store.heldScheduleEvent()`): that automation itself (its own id, `made_id`: never one made again in the chat, whose
 * run of the command it was not), while it still runs that command first, then sends to the team. One that runs it alone
 * now neither keeps a finding nor gives back one kept before, which it would send the team later without running the
 * command again. Its parameters: the conversation's id, the automation's, then the fixed command's.
 */
const HELD_FOR = 'conversation_id = ? AND made_id = ? AND command = ? AND command_only = 0';

export class Store {
  private cache = new Map<string, Conversation>();
  private maxCached = DEFAULT_MAX_CACHED_CONVERSATIONS;
  private pinCheck?: (id: string) => boolean;
  private dirty = new Map<string, Set<string>>();
  private timers = new Map<string, NodeJS.Timeout>();
  /** Deleted conversations: late writes from a run that is still winding down are dropped. */
  private deleted = new Set<string>();
  /** The `agent_seen` rows in the database, per conversation and agent, so saves write only the difference. */
  private savedSeen = new Map<string, Set<string>>();
  /**
   * Last persisted `message_parts` column tuples for currently-streaming messages, so 1 s streaming
   * flushes skip re-writing unchanged finalized parts (`idx 0..N-1`). Cleared once a message stops streaming.
   */
  private savedStreamingParts = new Map<string, (string | number | null)[][]>();
  /**
   * The project chats with a reply sending, and how many (members of a parallel run reply at once: `holdSending()`): what
   * the chat sends meanwhile waits for them (`HELD_SENDING`), read by no task until the last is done (`releaseSending()`).
   * In memory: a server that stops ends every reply.
   */
  private sending = new Map<string, number>();
  private _memoryIndexMode: 'fts5' | 'scan' = 'scan';

  private stmt(sql: string): Statement {
    return prepareCached(this.db, sql);
  }

  /** Register a predicate reporting conversations with live in-memory holders that must not be LRU-evicted. */
  setPinCheck(fn: ((id: string) => boolean) | undefined): void {
    this.pinCheck = fn;
  }

  /** Adjust the maximum number of idle conversations kept in `Store.cache` (minimum 1). */
  setCacheLimit(limit: number): void {
    this.maxCached = Math.max(1, Math.floor(limit));
    this.evictIdleCache();
  }

  /** Number of conversations currently hydrated in `Store.cache`. */
  cachedCount(): number {
    return this.cache.size;
  }

  /** Evict least-recently-used idle conversations once `cache.size` exceeds `maxCached`. */
  private evictIdleCache(keepIds?: string | ReadonlySet<string>): void {
    if (this.cache.size <= this.maxCached) return;
    const kept = typeof keepIds === 'string' ? undefined : keepIds;
    const keptOne = typeof keepIds === 'string' ? keepIds : undefined;
    for (const id of this.cache.keys()) {
      if (this.cache.size <= this.maxCached) break;
      if (id === keptOne || kept?.has(id) || this.dirty.has(id) || this.timers.has(id) || this.sending.has(id) || this.pinCheck?.(id)) {
        continue;
      }
      const evicted = this.cache.get(id);
      this.cache.delete(id);
      const prefix = seenKey(id, '');
      for (const key of this.savedSeen.keys()) if (key.startsWith(prefix)) this.savedSeen.delete(key);
      if (evicted) for (const m of evicted.messages) this.savedStreamingParts.delete(m.id);
    }
  }

  /**
   * The runs' records, the timers that wake them, the signals that start them and the run log (`durable_runs`,
   * `durable_timers`, `durable_signals`, `run_events`: `DurableRunStore`).
   */
  readonly durable: DurableRunStore;

  /** Underlying SQLite handle (shared with co-located services such as meeting notes). */
  get database(): Database {
    return this.db;
  }

  constructor(private db: Database) {
    this.durable = new DurableRunStore(db);
    // A previous server process died mid-turn: its replies are aborted, an approval they still waited
    // on can no longer be answered (expired, as when a run is stopped), nor a hand-over of the browser
    // taken or handed back, and a tool call they still showed running ended without a result (as a
    // stopped run closes it). Also in replies an older server already marked aborted.
    transaction(db, () => {
      const waiting = db
        .prepare(
          `SELECT m.conversation_id, m.created_at, p.message_id, p.idx, p.type, p.data
           FROM message_parts p JOIN messages m ON m.id = p.message_id
           WHERE m.status = 'streaming' AND p.type IN ('approval', 'handover')`,
        )
        .all() as { conversation_id: string; created_at: number; message_id: string; idx: number; type: string; data: string | null }[];
      const expire = db.prepare('UPDATE message_parts SET data = ? WHERE message_id = ? AND idx = ?');
      const recordExpired = db.prepare(
        `INSERT OR IGNORE INTO expired_approvals (id, conversation_id, message_id, part_idx, tool_name, summary, created_at, expired_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const now = Date.now();
      for (const r of waiting) {
        const data = parseJson<Record<string, unknown>>(r.data, {});
        if (data.status === 'pending' || (r.type === 'handover' && data.status === 'active')) {
          if (r.type === 'approval' && data.status === 'pending') {
            const toolName = String(data.tool ?? data.title ?? 'approval').slice(0, 120);
            const rawSummary = String(data.detail ?? data.description ?? data.title ?? toolName);
            const summary = redactKeyFormats(rawSummary).text.replace(/\s+/g, ' ').trim().slice(0, 300);
            const approvalId = `exp_${r.message_id}_${r.idx}`;
            recordExpired.run(approvalId, r.conversation_id, r.message_id, r.idx, toolName, summary, r.created_at, now);
          }
          const { deadline: _deadline, ...rest } = data;
          expire.run(
            JSON.stringify({ ...rest, status: 'expired', ...(r.type === 'handover' ? { ended: 'turn' } : {}) }),
            r.message_id,
            r.idx,
          );
        }
      }
      db.prepare(
        `UPDATE message_parts SET tool_status = 'error' WHERE type = 'tool' AND tool_status = 'running'
           AND message_id IN (SELECT id FROM messages WHERE status IN ('streaming', 'aborted'))`,
      ).run();
      // Cut off by the server stopping, not by the user's Stop: the team carries on by itself (`resumeInterrupted()`).
      db.prepare("UPDATE messages SET status = 'aborted', interrupted = 1 WHERE status = 'streaming'").run();
      // A team checks command it was still running did not finish: the card can be checked again.
      const checking = db.prepare(`SELECT id, checks FROM messages WHERE checks LIKE '%"running"%'`).all() as {
        id: string;
        checks: string;
      }[];
      const settle = db.prepare('UPDATE messages SET checks = ? WHERE id = ?');
      for (const r of checking) {
        const c = parseJson<ChecksResult | null>(r.checks, null);
        if (!c || !Array.isArray(c.outcomes) || !c.outcomes.some((o) => o.status === 'running')) continue;
        const outcomes = c.outcomes.map((o) =>
          o.status === 'running' ? { ...o, status: 'error' as const, reason: t().checksInterrupted, notRun: 'interrupted' as const } : o,
        );
        settle.run(JSON.stringify({ ...c, outcomes, status: overallStatus(outcomes) }), r.id);
      }
      // A command the user ran from its card stopped with that server: its card can start it again.
      const interactive = db
        .prepare(`SELECT message_id, idx, data FROM message_parts WHERE type = 'interactive' AND data LIKE '%"state":"running"%'`)
        .all() as { message_id: string; idx: number; data: string | null }[];
      for (const r of interactive) {
        const data = parseJson<{ session?: Partial<InteractiveSession> } & Record<string, unknown>>(r.data, {});
        if (data.session?.state !== 'running') continue;
        const { asking: _asking, ...session } = data.session;
        expire.run(JSON.stringify({ ...data, session: { ...session, state: 'stopped' } }), r.message_id, r.idx);
      }
      // A fixed command's run the server stopped during never finishes: its card can try it again.
      const commands = db
        .prepare(`SELECT message_id, idx, data FROM message_parts WHERE type = 'command' AND data LIKE '%"status":"running"%'`)
        .all() as { message_id: string; idx: number; data: string | null }[];
      for (const r of commands) {
        const data = parseJson<{ run?: Partial<FixedCommandRun> } & Record<string, unknown>>(r.data, {});
        if (data.run?.status !== 'running') continue;
        const { endsAt: _endsAt, ...run } = data.run;
        expire.run(JSON.stringify({ ...data, run: { ...run, status: 'error', stopped: true } }), r.message_id, r.idx);
      }
      // A background job never outlives the server that ran it: its card says it was stopped, and nobody is woken.
      const jobs = db
        .prepare(`SELECT message_id, idx, data FROM message_parts WHERE type = 'job' AND data LIKE '%"status":"running"%'`)
        .all() as { message_id: string; idx: number; data: string | null }[];
      for (const r of jobs) {
        const data = parseJson<Record<string, unknown>>(r.data, {});
        if (data.status !== 'running') continue;
        // Said in the language of the turn that started it.
        const lang = LANGS.includes(data.lang as Lang) ? (data.lang as Lang) : currentLang();
        expire.run(
          JSON.stringify({
            ...data,
            status: 'stopped',
            reason: withLang(lang, () => t().jobs.serverStopped),
            woke: 'none',
            endedAt: Date.now(),
          }),
          r.message_id,
          r.idx,
        );
      }
    });
    // A reply that was sending ended with the server: what it held goes out, read at each task's next turn (the chats it
    // names woken at the start, `Orchestrator.wakePending()`).
    this.releaseSending();
    // The timers the last server claimed, which nothing took over before it stopped, pending again: before a chat's
    // replies are read (a turn put off until a usage limit resets says so again) and before anything is due.
    this.durable.releaseClaims();
    // The run records, timers, signals and log kept no longer than `DURABLE_LIMITS` says.
    this.durable.prune();
    // Derived FTS5 lexical index for long-term memory recall; fails gracefully to full-table scan.
    this.ensureMemoryIndex();
  }

  // Conversations ------------------------------------------------------------

  /** A conversation's working directory, without loading the conversation (the chat's computer goes by it). */
  cwdOf(id: string): string | undefined {
    const live = this.cache.get(id);
    if (live) return live.settings.cwd;
    const row = this.stmt('SELECT cwd FROM conversations WHERE id = ?').get(id) as { cwd: string } | undefined;
    return row?.cwd;
  }

  /** Whether a conversation exists, without hydrating its messages/parts into `Store.cache`. */
  exists(id: string): boolean {
    if (this.deleted.has(id)) return false;
    if (this.cache.has(id)) return true;
    return Boolean(this.stmt('SELECT 1 FROM conversations WHERE id = ?').get(id));
  }

  /** A conversation's permission level, without hydrating its messages/parts into `Store.cache`. */
  permissionOf(id: string): Permission | undefined {
    if (this.deleted.has(id)) return undefined;
    const live = this.cache.get(id);
    if (live) return live.settings.permission;
    const row = this.stmt('SELECT permission FROM conversations WHERE id = ?').get(id) as { permission: string } | undefined;
    return row && isPermission(row.permission) ? row.permission : undefined;
  }

  /**
   * Lightweight runtime summaries for project conversations without hydrating uncached chats into
   * `Store.cache`. Cached conversations are read directly from memory.
   */
  threadRuntimeSummaries(ids: readonly string[]): Map<string, ThreadRuntimeSummary> {
    const out = new Map<string, ThreadRuntimeSummary>();
    const handBackReasonsJson = JSON.stringify(HAND_BACK_REASONS);
    for (const id of ids) {
      if (this.deleted.has(id) || out.has(id)) continue;
      const live = this.cache.get(id);
      if (live) {
        const lastNonSystemMsg = live.messages.findLast((m) => m.author.kind !== 'system');
        const lastAgentMsg = live.messages.findLast((m) => m.author.kind === 'agent');
        const latestDesign = live.messages.findLast((m) => m.author.kind === 'agent' || m.plan)?.plan;
        out.set(id, {
          id,
          queued: Boolean(live.queue?.length),
          paused: Boolean(live.pause),
          heldByStop: live.heldByStop !== undefined,
          userWrote: live.messages.some((m) => m.author.kind === 'user' && !m.taskWake && !m.openingSource && !m.suggested),
          hasAnyAgentReply: Boolean(lastAgentMsg),
          ...(lastNonSystemMsg && (lastNonSystemMsg.author.kind === 'user' || lastNonSystemMsg.author.kind === 'agent')
            ? {
                lastNonSystem: {
                  authorKind: lastNonSystemMsg.author.kind,
                  status: lastNonSystemMsg.status,
                  interrupted: Boolean(lastNonSystemMsg.interrupted),
                },
              }
            : {}),
          pendingPlan: Boolean(pendingPlan(live.messages)),
          lastReplyBlocked: replyBlocksGoal(lastAgentMsg),
          handedBack: Boolean(handBackReason(live.messages)),
          designFailedSinceReply: latestDesign?.status === 'failed',
        });
        continue;
      }
      const c = this.stmt('SELECT queue, pause, held_by_stop FROM conversations WHERE id = ?').get(id) as
        { queue: string | null; pause: string | null; held_by_stop: number } | undefined;
      if (!c) continue;
      const lastNonSys = this.stmt(
        "SELECT seq, author_kind, status, interrupted FROM messages WHERE conversation_id = ? AND author_kind <> 'system' ORDER BY seq DESC LIMIT 1",
      ).get(id) as { seq: number; author_kind: 'user' | 'agent'; status: MessageStatus; interrupted: number | null } | undefined;
      const lastAgent = this.stmt(
        "SELECT id, status FROM messages WHERE conversation_id = ? AND author_kind = 'agent' ORDER BY seq DESC LIMIT 1",
      ).get(id) as { id: string; status: MessageStatus } | undefined;
      const userWrote = Boolean(
        this.stmt(
          "SELECT 1 FROM messages WHERE conversation_id = ? AND author_kind = 'user' AND task_wake IS NULL AND suggested IS NULL LIMIT 1",
        ).get(id),
      );
      // Matches `pendingPlan()` (`status === 'ready' && awaitingConfirmation === true`) and hits `messages_with_plan` partial index.
      const hasPendingPlan = Boolean(
        this.stmt(
          `SELECT 1 FROM messages
           WHERE conversation_id = ? AND plan IS NOT NULL
             AND json_valid(plan)
             AND json_extract(plan, '$.status') = 'ready'
             AND json_extract(plan, '$.awaitingConfirmation') = 1
           LIMIT 1`,
        ).get(id),
      );
      // Matches `replyBlocksGoal()`: only finished/non-streaming latest agent reply with a `progress` part whose status is 'blocked'.
      const lastReplyBlocked =
        lastAgent && lastAgent.status !== 'streaming'
          ? Boolean(
              this.stmt(
                `SELECT 1 FROM message_parts
                 WHERE message_id = ? AND type = 'progress'
                   AND data IS NOT NULL AND json_valid(data) AND json_extract(data, '$.status') = 'blocked'
                 LIMIT 1`,
              ).get(lastAgent.id),
            )
          : false;
      const isHandedBack = Boolean(
        this.stmt(
          `SELECT 1 FROM messages m
           JOIN message_parts p ON p.message_id = m.id
           WHERE m.conversation_id = ? AND m.seq > ? AND m.author_kind = 'system'
             AND p.type = 'text' AND p.data LIKE '%"handBack":%'
             AND json_valid(p.data) AND json_extract(p.data, '$.handBack') IN (SELECT value FROM json_each(?))
           LIMIT 1`,
        ).get(id, lastNonSys?.seq ?? -1, handBackReasonsJson),
      );
      const latestDesignRow = this.stmt(
        "SELECT plan FROM messages WHERE conversation_id = ? AND (author_kind = 'agent' OR plan IS NOT NULL) ORDER BY seq DESC LIMIT 1",
      ).get(id) as { plan: string | null } | undefined;
      // Match `queueOf(c.queue, messages)`: exclude crash-recovered queued items already persisted in `messages`.
      const hasQueued =
        c.queue !== null &&
        Boolean(
          this.stmt(
            `SELECT 1 FROM json_each(?)
             WHERE json_valid(?) AND json_type(value) = 'object'
               AND typeof(json_extract(value, '$.id')) = 'text'
               AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = ? AND m.id = json_extract(value, '$.id'))
             LIMIT 1`,
          ).get(c.queue, c.queue, id),
        );
      out.set(id, {
        id,
        queued: hasQueued,
        paused: c.pause !== null,
        heldByStop: Boolean(c.held_by_stop),
        userWrote,
        hasAnyAgentReply: Boolean(lastAgent),
        ...(lastNonSys
          ? {
              lastNonSystem: {
                authorKind: lastNonSys.author_kind,
                status: lastNonSys.status,
                interrupted: Boolean(lastNonSys.interrupted),
              },
            }
          : {}),
        pendingPlan: hasPendingPlan,
        lastReplyBlocked,
        handedBack: isHandedBack,
        designFailedSinceReply: parsePlan(latestDesignRow?.plan ?? null)?.status === 'failed',
      });
    }
    return out;
  }

  /** Every conversation's id, title and working directory (Settings' list of the computers). */
  folders(): { id: string; title: string; cwd: string }[] {
    return this.db.prepare('SELECT id, title, cwd FROM conversations ORDER BY updated_at DESC').all() as {
      id: string;
      title: string;
      cwd: string;
    }[];
  }

  list(
    running: (id: string) => boolean,
    waiting: (id: string) => boolean = () => false,
    sorting: (id: string) => boolean = () => false,
  ): ConversationSummary[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.title, c.created_at, c.updated_at, c.group_id, c.pinned_at, c.pin_position, c.sort_order, c.branch, c.bot_source, c.pause IS NOT NULL AS asking, c.queue IS NOT NULL AS queued,
                CASE WHEN g.task_since IS NOT NULL THEN c.task_purpose END AS task_purpose,
                CASE WHEN g.task_since IS NOT NULL THEN c.task_role END AS task_role,
                EXISTS (SELECT 1 FROM meetings m WHERE m.conversation_id = c.id) AS has_meeting
         FROM conversations c LEFT JOIN conversation_groups g ON g.id = c.group_id ORDER BY c.updated_at DESC`,
      )
      .all() as (Pick<ConversationRow, 'id' | 'title' | 'created_at' | 'updated_at' | 'branch' | 'bot_source'> & {
      group_id: string | null;
      pinned_at: number | null;
      pin_position: number | null;
      sort_order: number | null;
      asking: number;
      queued: number;
      task_purpose: string | null;
      task_role: string | null;
      has_meeting: number;
    })[];
    const agents = this.db
      .prepare('SELECT conversation_id, name, provider FROM conversation_agents ORDER BY conversation_id, position')
      .all() as { conversation_id: string; name: string; provider: Provider }[];
    // Each conversation's latest agent reply: which, how it ended, and whether its progress block says
    // the tracked goal is held up (JSON.stringify writes the status this way).
    const lastStatus = new Map(
      (
        this.db
          .prepare(
            `SELECT m.conversation_id, m.id, m.status, m.silent,
                    EXISTS (SELECT 1 FROM message_parts p WHERE p.message_id = m.id AND p.type = 'progress'
                            AND p.data LIKE '%"status":"blocked"%') AS blocked
             FROM messages m
             JOIN (SELECT conversation_id, MAX(seq) AS seq FROM messages WHERE author_kind = 'agent' GROUP BY conversation_id) l
               ON l.conversation_id = m.conversation_id AND l.seq = m.seq`,
          )
          .all() as { conversation_id: string; id: string; status: MessageStatus; silent: string | null; blocked: number }[]
      ).map((r) => [
        r.conversation_id,
        {
          id: r.id,
          status: r.status,
          ...(r.blocked ? { blocked: true } : {}),
          ...(r.silent === 'quiet-pass' || r.silent === 'repeat-failure' ? { silent: r.silent as SilentReason } : {}),
        },
      ]),
    );
    // Chats Harness Relay handed back to the user at one of its limits: a note of its own that says so, with a
    // reason this server knows (as `handBackOf()` reads it), after the latest message or reply (`handBackNote()`).
    // Ordered so the latest hand-back note and its first valid part win, matching `handBackReason()`.
    const handedBackReasons = new Map<string, { reason: HandBackReason; undone: unknown; unshared: unknown }>();
    for (const r of this.db
      .prepare(
        `SELECT m.conversation_id, json_extract(p.data, '$.handBack') AS reason, json_extract(p.data, '$.undone') AS undone,
                json_extract(p.data, '$.unshared') AS unshared
         FROM (SELECT conversation_id, MAX(CASE WHEN author_kind <> 'system' THEN seq END) AS l, MAX(seq) AS s
               FROM messages GROUP BY conversation_id) c
         JOIN messages m ON m.conversation_id = c.conversation_id AND m.seq > COALESCE(c.l, -1)
         JOIN message_parts p ON p.message_id = m.id
         WHERE (c.l IS NULL OR c.s > c.l) AND m.author_kind = 'system'
           AND p.type = 'text' AND p.data LIKE '%"handBack":%'
           AND json_valid(p.data) AND json_extract(p.data, '$.handBack') IN (SELECT value FROM json_each(?))
         ORDER BY m.seq ASC, p.idx DESC`,
      )
      .all(JSON.stringify(HAND_BACK_REASONS)) as {
      conversation_id: string;
      reason: HandBackReason;
      undone: unknown;
      unshared: unknown;
    }[]) {
      handedBackReasons.set(r.conversation_id, { reason: r.reason, undone: r.undone, unshared: r.unshared });
    }
    // Team designs waiting for the user's confirmation (JSON.stringify writes the flag this way).
    const confirming = new Set(
      (
        this.db.prepare(`SELECT DISTINCT conversation_id FROM messages WHERE plan LIKE '%"awaitingConfirmation":true%'`).all() as {
          conversation_id: string;
        }[]
      ).map((r) => r.conversation_id),
    );
    // Conversations with a pending `member-handoff` recommendation since the latest user message.
    const pendingPolicyHandoffs = new Set(
      (
        this.db
          .prepare(
            `SELECT DISTINCT m.conversation_id
             FROM (SELECT conversation_id, MAX(CASE WHEN author_kind = 'user' THEN seq END) AS u FROM messages GROUP BY conversation_id) c
             JOIN messages m ON m.conversation_id = c.conversation_id AND m.seq > COALESCE(c.u, -1)
             JOIN message_parts p ON p.message_id = m.id
             WHERE m.author_kind = 'agent' AND m.status <> 'streaming'
               AND p.type = 'member-handoff' AND p.data LIKE '%"status":"pending"%'
               AND json_valid(p.data) AND json_extract(p.data, '$.status') = 'pending'`,
          )
          .all() as { conversation_id: string }[]
      ).map((r) => r.conversation_id),
    );
    // Conversations where at least one member's latest reply in the current round ended with an error,
    // was not kept quiet, and has no pending automatic `usage_reset` retry timer.
    // Pre-filtering on non-silent error messages avoids a full GROUP BY scan when the DB has no errors.
    const failedRoundReplies = new Set(
      (
        this.stmt(
          `SELECT DISTINCT m.conversation_id
           FROM (
             SELECT DISTINCT conversation_id
             FROM messages
             WHERE author_kind = 'agent' AND status = 'error' AND (silent IS NULL OR silent = '')
           ) err_convs
           JOIN messages m ON m.conversation_id = err_convs.conversation_id
           WHERE m.author_kind = 'agent'
             AND m.status = 'error'
             AND (m.silent IS NULL OR m.silent = '')
             AND m.seq > COALESCE(
               (SELECT MAX(u.seq) FROM messages u WHERE u.conversation_id = m.conversation_id AND u.author_kind = 'user'),
               -1
             )
             AND NOT EXISTS (
               SELECT 1 FROM messages newer
               WHERE newer.conversation_id = m.conversation_id
                 AND newer.author_kind = 'agent'
                 AND COALESCE(newer.agent_id, '') = COALESCE(m.agent_id, '')
                 AND newer.seq > m.seq
             )
             AND NOT EXISTS (
               SELECT 1 FROM durable_timers t
               WHERE t.conversation_id = m.conversation_id
                 AND t.kind = 'usage_reset'
                 AND t.status IN ('pending', 'claimed')
                 AND json_valid(t.payload)
                 AND json_extract(t.payload, '$.messageId') = m.id
             )`,
        ).all() as { conversation_id: string }[]
      ).map((r) => r.conversation_id),
    );
    const schedules = new Map(
      (
        this.db.prepare('SELECT conversation_id, enabled, next_run_at, last_result, time_zone, repeat, watch FROM schedules').all() as Pick<
          ScheduleRow,
          'conversation_id' | 'enabled' | 'next_run_at' | 'last_result' | 'time_zone' | 'repeat' | 'watch'
        >[]
      ).map((r) => {
        const repeat = parseRepeat(r.repeat);
        return [
          r.conversation_id,
          scheduleSummary({
            enabled: Boolean(r.enabled),
            nextRunAt: opt(r.next_run_at),
            lastResult: opt(r.last_result),
            timeZone: r.time_zone,
            repeat,
            watches: repeat?.kind === 'event' ? parseWatches(r.watch, repeat.triggers) : undefined,
          }),
        ] as const;
      }),
    );
    const byConv = new Map<string, ConversationSummary['agents']>();
    for (const a of agents) {
      const list = byConv.get(a.conversation_id) ?? [];
      list.push({ name: a.name, provider: a.provider });
      byConv.set(a.conversation_id, list);
    }
    const taskGroupRows = this.db.prepare('SELECT id, task_plan FROM conversation_groups WHERE task_since IS NOT NULL').all() as {
      id: string;
      task_plan: string | null;
    }[];
    const taskGroupIds = new Set(taskGroupRows.map((g) => g.id));
    const planStateByGroup = new Map<string, ProjectPlan['state']>();
    for (const g of taskGroupRows) {
      if (!g.task_plan) continue;
      const plan = parseJson<ProjectPlan | undefined>(g.task_plan, undefined);
      if (plan?.state) planStateByGroup.set(g.id, plan.state);
    }
    const briefStateByConv = new Map<string, ProjectBriefSynthesis['state']>();
    for (const b of this.db.prepare('SELECT conversation_id, data FROM project_brief_syntheses').all() as {
      conversation_id: string;
      data: string;
    }[]) {
      const parsed = parseJson<ProjectBriefSynthesis | undefined>(b.data, undefined);
      if (parsed?.state === 'synthesizing' || parsed?.state === 'ready' || parsed?.state === 'failed') {
        briefStateByConv.set(b.conversation_id, parsed.state);
      }
    }
    const groupsWithExecTasks = new Set<string>();
    for (const r of rows) {
      if (r.group_id && taskGroupIds.has(r.group_id) && parseTaskRole(r.task_role) !== 'discovery') {
        groupsWithExecTasks.add(r.group_id);
      }
    }
    return rows
      .map((r) => {
        const live = this.cache.get(r.id);
        const branch = live ? live.branch : branchOf(r.branch).branch;
        const backReason = live ? handBackReason(live.messages) : handedBackReasons.get(r.id)?.reason;
        // What a task waiting for review did not pass on, as its note says (`outstandingBlocks()`).
        const backPart = live
          ? handBackNote(live.messages)?.parts.find((p) => p.type === 'text' && p.handBack)
          : { undone: handedBackReasons.get(r.id)?.undone, unshared: handedBackReasons.get(r.id)?.unshared };
        const reviewUndone =
          backReason === 'task-review' && backPart && 'undone' in backPart && isCount(backPart.undone) ? backPart.undone : 0;
        const reviewUnshared =
          backReason === 'task-review' && backPart && 'unshared' in backPart && (backPart.unshared === true || backPart.unshared === 1);
        const isRunning = running(r.id);
        const isWaiting = waiting(r.id);
        const hasQueued = Boolean(live ? live.queue?.length : r.queued);
        const taskRole = parseTaskRole(r.task_role);
        const isDiscovery = taskRole === 'discovery';
        const discMode = isDiscovery
          ? discoveryBarMode({
              synthState: briefStateByConv.get(r.id),
              planState: r.group_id ? planStateByGroup.get(r.group_id) : undefined,
              hasExecutionTasks: Boolean(r.group_id && groupsWithExecTasks.has(r.group_id)),
            })
          : 'initial';
        const completedDiscovery = discoveryIsCompleted(isDiscovery, discMode, isRunning || isWaiting || hasQueued);
        const { blocked: rawBlocked, ...restStatus } = statusOf(live, lastStatus.get(r.id));
        const rawFailedReply = live
          ? hasFailedRoundReply(live.messages, new Set(this.durable.limitRetries(r.id).keys()))
          : failedRoundReplies.has(r.id);
        const failedReply = !completedDiscovery && rawFailedReply;
        return {
          id: r.id,
          title: live?.title ?? r.title,
          createdAt: r.created_at,
          updatedAt: live?.updatedAt ?? r.updated_at,
          agents: byConv.get(r.id) ?? [],
          running: isRunning,
          ...(hasQueued ? { hasQueuedMessages: true } : {}),
          ...(isWaiting ? { waiting: true } : {}),
          ...((live ? pendingPlan(live.messages) : confirming.has(r.id)) ? { confirmTeam: true } : {}),
          ...(!completedDiscovery && (live ? live.pause : r.asking) ? { asking: true } : {}),
          ...(!completedDiscovery && backReason ? { handedBack: true, handBackReason: backReason } : {}),
          ...(!completedDiscovery && reviewUndone ? { reviewUndone } : {}),
          ...(!completedDiscovery && reviewUnshared ? { reviewUnshared: true } : {}),
          ...restStatus,
          ...(failedReply ? { failedReply: true } : restStatus.lastStatus === 'error' ? { failedReply: false } : {}),
          ...(!completedDiscovery && rawBlocked ? { blocked: true } : {}),
          ...(!completedDiscovery && (live ? hasPendingPolicyHandoff(live.messages) : pendingPolicyHandoffs.has(r.id))
            ? { policyHandoff: true }
            : {}),
          ...(r.group_id ? { groupId: r.group_id } : {}),
          ...(r.task_purpose ? { taskPurpose: r.task_purpose } : {}),
          ...(taskRole ? { taskRole } : {}),
          ...(r.pinned_at !== null ? { pinnedAt: r.pinned_at } : {}),
          ...(r.pinned_at !== null && r.pin_position !== null ? { pinPosition: r.pin_position } : {}),
          ...(r.sort_order !== null ? { sortOrder: r.sort_order } : {}),
          ...(r.has_meeting ? { hasMeeting: true } : {}),
          ...(sorting(r.id) ? { sorting: true } : {}),
          ...scheduleOf(live, schedules.get(r.id)),
          ...(branch
            ? {
                branchFrom: {
                  id: branch.fromId,
                  title: branch.fromTitle,
                  ...(branch.independent ? { independent: true as const } : {}),
                  ...(branch.via ? { via: branch.via } : {}),
                },
              }
            : {}),
          ...((live?.botSource ?? parseBotSource(r.bot_source)) ? { botSource: live?.botSource ?? parseBotSource(r.bot_source) } : {}),
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /**
   * Read-only metadata used by `Orchestrator.virtualOffice()` (`GET /api/office`) so the
   * unified virtual office can render every conversation's agents, outfits, and live speaking/handoff cues
   * with cached SQL statements and without full-conversation deserialization.
   * `activeConvIds` scopes the streaming tool-name lookup strictly to currently running conversations
   * (skipped entirely when no run is active).
   */
  virtualOfficeMeta(activeConvIds?: Iterable<string>): {
    settings: Map<string, { mode: Mode; permission: Permission }>;
    agents: Map<string, { id: string; name: string; provider: Provider; role: string; isLead?: boolean }[]>;
    agentStatus: Map<string, Map<string, MessageStatus>>;
    recentSpeakers: Map<string, { lastSpeakerId?: string; handoffFromId?: string }>;
    streamingTools: Map<string, Map<string, string>>;
  } {
    const settings = new Map<string, { mode: Mode; permission: Permission }>();
    for (const r of this.stmt('SELECT id, mode, permission FROM conversations').all() as {
      id: string;
      mode: Mode;
      permission: Permission;
    }[]) {
      settings.set(r.id, { mode: r.mode, permission: r.permission });
    }

    const agents = new Map<string, { id: string; name: string; provider: Provider; role: string; isLead?: boolean }[]>();
    for (const a of this.stmt(
      'SELECT conversation_id, agent_id, name, provider, role, follows_lead FROM conversation_agents ORDER BY conversation_id, position',
    ).all() as {
      conversation_id: string;
      agent_id: string;
      name: string;
      provider: Provider;
      role: string;
      follows_lead: number | null;
    }[]) {
      const list = agents.get(a.conversation_id) ?? [];
      list.push({
        id: a.agent_id,
        name: a.name,
        provider: a.provider,
        role: a.role,
        ...(a.follows_lead ? { isLead: true } : {}),
      });
      agents.set(a.conversation_id, list);
    }

    // Single combined scan for both latest per-agent message status and latest 2 speakers per conversation.
    const agentStatus = new Map<string, Map<string, MessageStatus>>();
    const recentSpeakers = new Map<string, { lastSpeakerId?: string; handoffFromId?: string }>();
    for (const r of this.stmt(
      `SELECT m.conversation_id, m.agent_id, m.status, l.seq AS last_seq
       FROM messages m
       JOIN (
         SELECT conversation_id, agent_id, MAX(seq) AS seq
         FROM messages
         WHERE author_kind = 'agent' AND agent_id IS NOT NULL
         GROUP BY conversation_id, agent_id
       ) l ON l.conversation_id = m.conversation_id AND l.agent_id = m.agent_id AND l.seq = m.seq
       ORDER BY m.conversation_id, l.seq DESC`,
    ).all() as { conversation_id: string; agent_id: string; status: MessageStatus; last_seq: number }[]) {
      let byAgent = agentStatus.get(r.conversation_id);
      if (!byAgent) {
        byAgent = new Map();
        agentStatus.set(r.conversation_id, byAgent);
      }
      byAgent.set(r.agent_id, r.status);

      const entry = recentSpeakers.get(r.conversation_id);
      if (!entry) {
        recentSpeakers.set(r.conversation_id, { lastSpeakerId: r.agent_id });
      } else if (!entry.handoffFromId && entry.lastSpeakerId !== r.agent_id) {
        entry.handoffFromId = r.agent_id;
      }
    }

    // Query streaming tool names (`p.tool_name`) only for currently running conversations not already in `this.cache`.
    const streamingTools = new Map<string, Map<string, string>>();
    const activeIds = activeConvIds ? [...new Set(activeConvIds)] : [];
    const activeSet = new Set(activeIds);

    // Overlay in-memory cached conversations so buffered streaming writes (1s flush) are immediately visible.
    for (const [convId, conv] of this.cache) {
      settings.set(convId, { mode: conv.settings.mode, permission: conv.settings.permission });
      agents.set(
        convId,
        conv.agents.map((a) => ({
          id: a.id,
          name: a.name,
          provider: a.provider,
          role: a.role,
          ...(a.followsLead ? { isLead: true } : {}),
        })),
      );
      const byAgent = new Map<string, MessageStatus>();
      const speakers: string[] = [];
      let toolsByAgent: Map<string, string> | undefined;
      for (let i = conv.messages.length - 1; i >= 0; i -= 1) {
        const m = conv.messages[i]!;
        if (m.author.kind !== 'agent' || !m.author.agentId) continue;
        const aid = m.author.agentId;
        if (!byAgent.has(aid)) byAgent.set(aid, m.status);
        if (speakers.length < 2 && !speakers.includes(aid)) speakers.push(aid);
        if (activeSet.has(convId) && m.status === 'streaming' && !toolsByAgent?.has(aid)) {
          for (let p = m.parts.length - 1; p >= 0; p -= 1) {
            const part = m.parts[p]!;
            if (part.type === 'tool') {
              toolsByAgent ??= new Map();
              toolsByAgent.set(aid, part.name);
              break;
            }
          }
        }
      }
      if (byAgent.size > 0) agentStatus.set(convId, byAgent);
      else agentStatus.delete(convId);
      if (speakers.length > 0) {
        recentSpeakers.set(convId, {
          lastSpeakerId: speakers[0],
          ...(speakers[1] ? { handoffFromId: speakers[1] } : {}),
        });
      } else {
        recentSpeakers.delete(convId);
      }
      if (toolsByAgent && toolsByAgent.size > 0) streamingTools.set(convId, toolsByAgent);
    }

    const uncachedActiveIds = activeIds.filter((id) => !this.cache.has(id));
    if (uncachedActiveIds.length > 0) {
      const placeholders = uncachedActiveIds.map(() => '?').join(', ');
      for (const r of this.db
        .prepare(
          `SELECT m.conversation_id, m.agent_id, p.tool_name
           FROM messages m
           JOIN message_parts p ON p.message_id = m.id
           WHERE m.conversation_id IN (${placeholders})
             AND m.author_kind = 'agent' AND m.status = 'streaming' AND m.agent_id IS NOT NULL
             AND p.type = 'tool' AND p.tool_name IS NOT NULL
           ORDER BY m.seq ASC, p.idx ASC`,
        )
        .all(...uncachedActiveIds) as { conversation_id: string; agent_id: string; tool_name: string | null }[]) {
        if (!r.tool_name) continue;
        let byAgent = streamingTools.get(r.conversation_id);
        if (!byAgent) {
          byAgent = new Map();
          streamingTools.set(r.conversation_id, byAgent);
        }
        byAgent.set(r.agent_id, r.tool_name);
      }
    }

    return { settings, agents, agentStatus, recentSpeakers, streamingTools };
  }

  /**
   * Returns agent IDs whose latest message in the current round (since the latest user message)
   * ended with a non-silent error and has no pending automatic `usage_reset` retry timer.
   * Called only for conversations currently in `reply-error` attention state.
   */
  currentRoundErrorAgents(convIds: readonly string[]): Map<string, Set<string>> {
    const result = new Map<string, Set<string>>();
    const uncached: string[] = [];
    for (const id of convIds) {
      const cached = this.cache.get(id);
      if (!cached) {
        uncached.push(id);
        continue;
      }
      const seen = new Set<string>();
      const failed = new Set<string>();
      for (let i = cached.messages.length - 1; i >= 0; i -= 1) {
        const m = cached.messages[i]!;
        if (m.author.kind === 'user') break;
        if (m.author.kind !== 'agent') continue;
        const key = m.author.agentId ?? '';
        if (seen.has(key)) continue;
        seen.add(key);
        if (m.status === 'error' && !m.silent && m.limitRetryAt === undefined && m.author.agentId) {
          failed.add(m.author.agentId);
        }
      }
      if (failed.size > 0) result.set(id, failed);
    }
    if (uncached.length > 0) {
      const placeholders = uncached.map(() => '?').join(', ');
      for (const r of this.db
        .prepare(
          `SELECT DISTINCT m.conversation_id, m.agent_id
           FROM messages m
           WHERE m.conversation_id IN (${placeholders})
             AND m.author_kind = 'agent'
             AND m.agent_id IS NOT NULL
             AND m.status = 'error'
             AND (m.silent IS NULL OR m.silent = '')
             AND m.seq > COALESCE(
               (SELECT MAX(u.seq) FROM messages u WHERE u.conversation_id = m.conversation_id AND u.author_kind = 'user'),
               -1
             )
             AND NOT EXISTS (
               SELECT 1 FROM messages newer
               WHERE newer.conversation_id = m.conversation_id
                 AND newer.author_kind = 'agent'
                 AND newer.agent_id = m.agent_id
                 AND newer.seq > m.seq
             )
             AND NOT EXISTS (
               SELECT 1 FROM durable_timers t
               WHERE t.conversation_id = m.conversation_id
                 AND t.kind = 'usage_reset'
                 AND t.status IN ('pending', 'claimed')
                 AND json_valid(t.payload)
                 AND json_extract(t.payload, '$.messageId') = m.id
             )`,
        )
        .all(...uncached) as { conversation_id: string; agent_id: string }[]) {
        let set = result.get(r.conversation_id);
        if (!set) {
          set = new Set();
          result.set(r.conversation_id, set);
        }
        set.add(r.agent_id);
      }
    }
    return result;
  }

  get(id: string): Conversation | undefined {
    const cached = this.cache.get(id);
    if (cached) {
      // Refresh LRU position so recently accessed conversations stay resident.
      this.cache.delete(id);
      this.cache.set(id, cached);
      return cached;
    }
    const conv = this.load(id);
    if (conv) {
      this.cache.set(id, conv);
      this.evictIdleCache(id);
    }
    return conv;
  }

  private load(id: string): Conversation | undefined {
    const c = this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as ConversationRow | undefined;
    if (!c) return undefined;

    const agents = (
      this.db
        .prepare(
          'SELECT agent_id, name, provider, role, model, effort, tools, account, limits, permission, follows_lead FROM conversation_agents WHERE conversation_id = ? ORDER BY position',
        )
        .all(id) as unknown as AgentRow[]
    ).map(toAgent);

    const agentState: Record<string, AgentSessionState> = {};
    const sessions = this.db
      .prepare('SELECT agent_id, provider, account, session_id, permission, by_cli, backend FROM agent_sessions WHERE conversation_id = ?')
      .all(id) as {
      agent_id: string;
      provider: Provider | null;
      account: string | null;
      session_id: string | null;
      permission: string | null;
      by_cli: string | null;
      backend: string | null;
    }[];
    for (const s of sessions) {
      const permission = PERMISSION_ORDER.find((p) => p === s.permission);
      const byCli = byCliOf(s.by_cli);
      agentState[s.agent_id] = {
        provider: opt(s.provider),
        sessionId: opt(s.session_id),
        ...(permission ? { permission } : {}),
        ...(byCli ? { byCli } : {}),
        seen: [],
      };
      if (s.account) agentState[s.agent_id]!.account = s.account;
      if (s.backend) agentState[s.agent_id]!.backend = s.backend;
    }
    const seen = this.db.prepare('SELECT agent_id, message_id FROM agent_seen WHERE conversation_id = ?').all(id) as {
      agent_id: string;
      message_id: string;
    }[];
    for (const s of seen) agentState[s.agent_id]?.seen.push(s.message_id);
    for (const [agentId, state] of Object.entries(agentState)) this.savedSeen.set(seenKey(id, agentId), new Set(state.seen));

    const partRows = this.db
      .prepare(
        `SELECT p.message_id, p.type, p.text, p.tool_id, p.tool_name, p.tool_detail, p.tool_status, p.tool_error,
                p.tool_output, p.data
         FROM message_parts p JOIN messages m ON m.id = p.message_id
         WHERE m.conversation_id = ? ORDER BY m.seq, p.idx`,
      )
      .all(id) as unknown as PartRow[];
    const partsByMsg = new Map<string, MessagePart[]>();
    for (const p of partRows) {
      const list = partsByMsg.get(p.message_id) ?? [];
      list.push(toPart(p));
      partsByMsg.set(p.message_id, list);
    }
    const changeRows = this.db
      .prepare(
        `SELECT c.message_id, c.path, c.status, c.added, c.deleted
         FROM message_changes c JOIN messages m ON m.id = c.message_id
         WHERE m.conversation_id = ? ORDER BY m.seq, c.idx`,
      )
      .all(id) as unknown as ChangeRow[];
    const changesByMsg = new Map<string, FileChange[]>();
    for (const c of changeRows) {
      const list = changesByMsg.get(c.message_id) ?? [];
      list.push({ path: c.path, status: c.status, added: c.added, deleted: c.deleted });
      changesByMsg.set(c.message_id, list);
    }
    const messages = (
      this.db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq').all(id) as unknown as MessageRow[]
    ).map((m) => toMessage(m, partsByMsg.get(m.id) ?? [], changesByMsg.get(m.id) ?? []));
    // A reply whose member takes its turn again once a usage limit resets says when: its timer's, never saved with it.
    const limitRetries = this.durable.limitRetries(id);
    for (const m of messages) {
      const at = limitRetries.get(m.id);
      if (at !== undefined) m.limitRetryAt = at;
    }

    const worktrees: Record<string, AgentWorktree[]> = {};
    const wtRows = this.db
      .prepare(
        'SELECT agent_id, repo_root, path, branch, base_commit, needs_reset FROM agent_worktrees WHERE conversation_id = ? ORDER BY rowid',
      )
      .all(id) as { agent_id: string; repo_root: string; path: string; branch: string; base_commit: string; needs_reset: number }[];
    for (const w of wtRows) {
      (worktrees[w.agent_id] ??= []).push({
        root: w.repo_root,
        path: w.path,
        branch: w.branch,
        base: w.base_commit,
        needsReset: Boolean(w.needs_reset),
      });
    }

    const scheduleRow = this.db.prepare('SELECT * FROM schedules WHERE conversation_id = ?').get(id) as ScheduleRow | undefined;
    const schedule = scheduleRow && toSchedule(scheduleRow);
    if (schedule) {
      const files = this.storedFileList('schedule', id);
      if (files.length) schedule.attachments = files;
    }

    const sideFollowUps = this.loadSideFollowUps(id);

    return {
      id: c.id,
      title: c.title,
      createdAt: c.created_at,
      updatedAt: c.updated_at,
      agents,
      settings: {
        mode: c.mode,
        rounds: c.rounds,
        maxHops: c.max_hops,
        permission: c.permission,
        ...cwdSettings([c.cwd, ...extraCwdsOf(c.extra_cwds)]),
        ...(c.auto_team ? { autoTeam: true } : {}),
        ...(c.auto_confirm ? { autoConfirm: true } : {}),
        ...(c.lead_review ? { leadReview: true } : {}),
        ...(parseTechDepth(c.tech_depth) ? { techDepth: parseTechDepth(c.tech_depth) } : {}),
        ...approvalsOf(c.approvals, c.permission),
        ...(c.steer ? { steer: true } : {}),
        ...checkListOf(c.checks),
      },
      messages,
      agentState,
      worktrees,
      ...(c.allow_rules ? { allowRules: parseJson(c.allow_rules, []) } : {}),
      ...queueOf(c.queue, messages),
      ...pauseOf(c.pause),
      ...(c.held_by_stop ? { heldByStop: true as const } : {}),
      ...(schedule ? { schedule } : {}),
      ...(parseBudget(c.budget) ? { budget: parseBudget(c.budget) } : {}),
      ...(parseTaskRole(c.task_role) ? { taskRole: parseTaskRole(c.task_role) } : {}),
      ...branchOf(c.branch),
      ...(parseBotSource(c.bot_source) ? { botSource: parseBotSource(c.bot_source) } : {}),
      ...(sideFollowUps.length ? { sideFollowUps } : {}),
    };
  }

  private loadSideFollowUps(convId: string): SideFollowUpThread[] {
    const threadRows = this.db
      .prepare(
        `SELECT id, conversation_id, message_id, agent_id, agent_name, provider, kind, quote, quote_occurrence, created_at, updated_at
         FROM side_follow_up_threads
         WHERE conversation_id = ?
         ORDER BY created_at, id`,
      )
      .all(convId) as {
      id: string;
      conversation_id: string;
      message_id: string;
      agent_id: string;
      agent_name: string;
      provider: Provider;
      kind: SideFollowUpKind;
      quote: string | null;
      quote_occurrence: number | null;
      created_at: number;
      updated_at: number;
    }[];
    if (!threadRows.length) return [];
    const msgRows = this.db
      .prepare(
        `SELECT id, thread_id, role, text, attachments_json, status, error, notices_json, created_at, duration_ms, cost_usd, input_tokens, output_tokens
         FROM side_follow_up_messages
         WHERE conversation_id = ?
         ORDER BY thread_id, seq`,
      )
      .all(convId) as {
      id: string;
      thread_id: string;
      role: 'user' | 'agent';
      text: string;
      attachments_json: string | null;
      status: SideFollowUpMessage['status'];
      error: string | null;
      notices_json: string | null;
      created_at: number;
      duration_ms: number | null;
      cost_usd: number | null;
      input_tokens: number | null;
      output_tokens: number | null;
    }[];
    const msgsByThread = new Map<string, SideFollowUpMessage[]>();
    for (const r of msgRows) {
      const meta =
        r.duration_ms !== null || r.cost_usd !== null || r.input_tokens !== null || r.output_tokens !== null
          ? {
              ...(r.duration_ms !== null ? { durationMs: r.duration_ms } : {}),
              ...(r.cost_usd !== null ? { costUsd: r.cost_usd } : {}),
              ...(r.input_tokens !== null ? { inputTokens: r.input_tokens } : {}),
              ...(r.output_tokens !== null ? { outputTokens: r.output_tokens } : {}),
            }
          : undefined;
      const attachments = r.attachments_json ? parseJson<SideFollowUpMessage['attachments']>(r.attachments_json, undefined) : undefined;
      const notices = r.notices_json ? parseJson<string[] | undefined>(r.notices_json, undefined) : undefined;
      const m: SideFollowUpMessage = {
        id: r.id,
        threadId: r.thread_id,
        role: r.role,
        text: r.text,
        ...(attachments?.length ? { attachments } : {}),
        createdAt: r.created_at,
        status: r.status,
        ...(r.error !== null ? { error: r.error } : {}),
        ...(notices?.length ? { notices } : {}),
        ...(meta ? { meta } : {}),
      };
      const list = msgsByThread.get(r.thread_id);
      if (list) list.push(m);
      else msgsByThread.set(r.thread_id, [m]);
    }
    return threadRows.map((r) => ({
      id: r.id,
      conversationId: r.conversation_id,
      messageId: r.message_id,
      agentId: r.agent_id,
      agentName: r.agent_name,
      provider: r.provider,
      kind: r.kind,
      ...(r.quote !== null ? { quote: r.quote } : {}),
      ...(r.quote_occurrence !== null ? { quoteOccurrence: r.quote_occurrence } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      messages: msgsByThread.get(r.id) ?? [],
    }));
  }

  /** Reads a side follow-up thread's private CLI session id (server-only, never sent to the browser). */
  getSideFollowUpSession(convId: string, threadId: string): string | undefined {
    const row = this.db
      .prepare('SELECT session_id FROM side_follow_up_threads WHERE conversation_id = ? AND id = ?')
      .get(convId, threadId) as { session_id: string | null } | undefined;
    return opt(row?.session_id ?? null);
  }

  /** Creates or updates a side follow-up thread's metadata (never touches `messages` or `agent_sessions`). */
  saveSideFollowUpThread(thread: SideFollowUpThread, sessionId?: string): void {
    if (this.deleted.has(thread.conversationId)) return;
    this.db
      .prepare(
        `INSERT INTO side_follow_up_threads (
           id, conversation_id, message_id, agent_id, agent_name, provider, kind, quote, quote_occurrence, session_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           agent_name = excluded.agent_name,
           provider = excluded.provider,
           updated_at = excluded.updated_at,
           session_id = COALESCE(excluded.session_id, side_follow_up_threads.session_id)`,
      )
      .run(
        thread.id,
        thread.conversationId,
        thread.messageId,
        thread.agentId,
        thread.agentName,
        thread.provider,
        thread.kind,
        nul(thread.quote),
        nul(thread.quoteOccurrence),
        nul(sessionId),
        thread.createdAt,
        thread.updatedAt,
      );
  }

  /** Updates a side follow-up thread's private CLI session id (or clears it with `undefined`). */
  saveSideFollowUpSession(convId: string, threadId: string, sessionId: string | undefined): void {
    if (this.deleted.has(convId)) return;
    this.db
      .prepare('UPDATE side_follow_up_threads SET session_id = ?, updated_at = MAX(updated_at, ?) WHERE conversation_id = ? AND id = ?')
      .run(nul(sessionId), Date.now(), convId, threadId);
  }

  /** Saves or updates one message inside a side follow-up thread (`seq` is its 0-based order in `thread.messages`). */
  saveSideFollowUpMessage(convId: string, msg: SideFollowUpMessage, seq: number, opts?: { lang?: Lang }): void {
    if (this.deleted.has(convId)) return;
    const m = msg.meta;
    transaction(this.db, () => {
      // Guard against races where the parent reply was truncated/retried (cascade-deleting the thread) while a turn finished.
      if (!this.db.prepare('SELECT 1 FROM side_follow_up_threads WHERE id = ? AND conversation_id = ?').get(msg.threadId, convId)) {
        return;
      }
      this.db
        .prepare(
          `INSERT INTO side_follow_up_messages (
             id, thread_id, conversation_id, seq, role, text, attachments_json, status, error, notices_json, lang, created_at, duration_ms, cost_usd, input_tokens, output_tokens
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             text = excluded.text,
             attachments_json = excluded.attachments_json,
             status = excluded.status,
             error = excluded.error,
             notices_json = excluded.notices_json,
             lang = COALESCE(excluded.lang, side_follow_up_messages.lang),
             duration_ms = excluded.duration_ms,
             cost_usd = excluded.cost_usd,
             input_tokens = excluded.input_tokens,
             output_tokens = excluded.output_tokens`,
        )
        .run(
          msg.id,
          msg.threadId,
          convId,
          seq,
          msg.role,
          msg.text,
          msg.attachments?.length ? JSON.stringify(msg.attachments) : null,
          msg.status,
          nul(msg.error),
          msg.notices?.length ? JSON.stringify(msg.notices) : null,
          nul(opts?.lang),
          msg.createdAt,
          nul(m?.durationMs),
          nul(m?.costUsd),
          nul(m?.inputTokens),
          nul(m?.outputTokens),
        );
      this.db
        .prepare('UPDATE side_follow_up_threads SET updated_at = MAX(updated_at, ?) WHERE conversation_id = ? AND id = ?')
        .run(Date.now(), convId, msg.threadId);
    });
  }

  /**
   * Truncates a side follow-up thread from `fromIndex` (inclusive), clears its CLI session id (since CLI
   * sessions cannot be rewound), and inserts the edited user question and fresh streaming agent placeholder
   * atomically. Returns `false` if the thread no longer exists.
   */
  replaceSideFollowUpFrom(
    convId: string,
    threadId: string,
    fromIndex: number,
    userMsg: SideFollowUpMessage,
    agentMsg: SideFollowUpMessage,
    agentName: string,
    provider: Provider,
    updatedAt: number,
    lang?: Lang,
  ): boolean {
    if (this.deleted.has(convId)) return false;
    let saved = false;
    transaction(this.db, () => {
      if (!this.db.prepare('SELECT 1 FROM side_follow_up_threads WHERE id = ? AND conversation_id = ?').get(threadId, convId)) {
        return;
      }
      this.db
        .prepare('DELETE FROM side_follow_up_messages WHERE conversation_id = ? AND thread_id = ? AND seq >= ?')
        .run(convId, threadId, fromIndex);
      this.db
        .prepare(
          'UPDATE side_follow_up_threads SET agent_name = ?, provider = ?, session_id = NULL, updated_at = MAX(updated_at, ?) WHERE conversation_id = ? AND id = ?',
        )
        .run(agentName, provider, updatedAt, convId, threadId);
      const insert = this.db.prepare(
        `INSERT INTO side_follow_up_messages (
           id, thread_id, conversation_id, seq, role, text, attachments_json, status, error, notices_json, lang, created_at, duration_ms, cost_usd, input_tokens, output_tokens
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const [offset, msg] of [
        [0, userMsg],
        [1, agentMsg],
      ] as const) {
        const m = msg.meta;
        insert.run(
          msg.id,
          msg.threadId,
          convId,
          fromIndex + offset,
          msg.role,
          msg.text,
          msg.attachments?.length ? JSON.stringify(msg.attachments) : null,
          msg.status,
          nul(msg.error),
          msg.notices?.length ? JSON.stringify(msg.notices) : null,
          nul(msg.role === 'agent' ? lang : undefined),
          msg.createdAt,
          nul(m?.durationMs),
          nul(m?.costUsd),
          nul(m?.inputTokens),
          nul(m?.outputTokens),
        );
      }
      saved = true;
    });
    return saved;
  }

  /**
   * Atomically replaces a failed/stopped side follow-up agent message at `seq` with a fresh streaming
   * placeholder (new ID, `resumes = 0`), leaving all other messages in the thread intact.
   */
  replaceSideFollowUpMessageForRetry(
    convId: string,
    threadId: string,
    oldMessageId: string,
    seq: number,
    newAgentMsg: SideFollowUpMessage,
    agentName: string,
    provider: Provider,
    updatedAt: number,
    lang?: Lang,
  ): boolean {
    if (this.deleted.has(convId)) return false;
    let saved = false;
    transaction(this.db, () => {
      if (!this.db.prepare('SELECT 1 FROM side_follow_up_threads WHERE id = ? AND conversation_id = ?').get(threadId, convId)) {
        return;
      }
      if (
        this.db
          .prepare(`SELECT 1 FROM side_follow_up_messages WHERE thread_id = ? AND conversation_id = ? AND status = 'streaming' LIMIT 1`)
          .get(threadId, convId)
      ) {
        return;
      }
      const del = this.db
        .prepare(
          `DELETE FROM side_follow_up_messages
           WHERE id = ? AND conversation_id = ? AND thread_id = ? AND role = 'agent' AND status IN ('error', 'aborted')`,
        )
        .run(oldMessageId, convId, threadId);
      if (Number(del.changes) === 0) return;
      this.db
        .prepare(
          `INSERT INTO side_follow_up_messages (
             id, thread_id, conversation_id, seq, role, text, attachments_json, status, error, notices_json, resumes, lang, created_at
           ) VALUES (?, ?, ?, ?, 'agent', '', NULL, 'streaming', NULL, NULL, 0, ?, ?)`,
        )
        .run(newAgentMsg.id, threadId, convId, seq, nul(lang), newAgentMsg.createdAt);
      this.db
        .prepare(
          'UPDATE side_follow_up_threads SET agent_name = ?, provider = ?, updated_at = MAX(updated_at, ?) WHERE conversation_id = ? AND id = ?',
        )
        .run(agentName, provider, updatedAt, convId, threadId);
      saved = true;
    });
    return saved;
  }

  /** Lists streaming `side_follow_up_messages` left behind by a server stop/crash, ordered oldest first. */
  interruptedSideFollowUps(): {
    conversationId: string;
    threadId: string;
    agentMessageId: string;
    seq: number;
    resumes: number;
    lang?: Lang;
  }[] {
    const rows = this.db
      .prepare(
        `SELECT conversation_id, thread_id, id, seq, resumes, lang
         FROM side_follow_up_messages
         WHERE role = 'agent' AND status = 'streaming'
         ORDER BY created_at ASC, seq ASC`,
      )
      .all() as {
      conversation_id: string;
      thread_id: string;
      id: string;
      seq: number;
      resumes: number;
      lang: string | null;
    }[];
    return rows.map((r) => ({
      conversationId: r.conversation_id,
      threadId: r.thread_id,
      agentMessageId: r.id,
      seq: Number(r.seq),
      resumes: Number(r.resumes) || 0,
      ...(r.lang === 'en' || r.lang === 'zh-TW' ? { lang: r.lang } : {}),
    }));
  }

  /** Atomically increments `resumes` and appends a restart notice on a streaming side follow-up agent message. */
  bumpSideFollowUpResume(convId: string, threadId: string, messageId: string, notice: string): boolean {
    if (this.deleted.has(convId)) return false;
    return transaction(this.db, () => {
      const row = this.db
        .prepare(
          `SELECT notices_json FROM side_follow_up_messages
           WHERE id = ? AND conversation_id = ? AND thread_id = ? AND role = 'agent' AND status = 'streaming'`,
        )
        .get(messageId, convId, threadId) as { notices_json: string | null } | undefined;
      if (!row) return false;
      const prev = row.notices_json ? (parseJson<string[] | undefined>(row.notices_json, undefined) ?? []) : [];
      const notices = [...prev, notice];
      const res = this.db
        .prepare(
          `UPDATE side_follow_up_messages
           SET resumes = resumes + 1, notices_json = ?
           WHERE id = ? AND conversation_id = ? AND thread_id = ? AND status = 'streaming'`,
        )
        .run(JSON.stringify(notices), messageId, convId, threadId);
      return Number(res.changes) > 0;
    });
  }

  taskReceipt(request: TaskRequest) {
    return this.db
      .prepare('SELECT conversation_id AS conversationId, digest, queued FROM task_requests WHERE scope = ? AND request_id = ?')
      .get(request.scope, request.id) as { conversationId: string; digest: string; queued: number | null } | undefined;
  }

  recordTask(request: TaskRequest, convId: string, queued: boolean | null): void {
    this.db
      .prepare(
        'INSERT INTO task_requests (scope, request_id, digest, conversation_id, queued) VALUES (?, ?, ?, ?, ?) ON CONFLICT(scope, request_id) DO UPDATE SET queued = excluded.queued',
      )
      .run(request.scope, request.id, request.digest, convId, queued === null ? null : Number(queued));
  }

  /**
   * Save a new conversation: its settings, its team, and the messages it starts with (a branch's copies). Only a
   * branch starts with replies: the alerts take every reply of another new conversation as news (`madeSince()`).
   */
  create(conv: Conversation, request?: TaskRequest): void {
    transaction(this.db, () => this.insertConversation(conv, request));
    this.cache.set(conv.id, conv);
    this.evictIdleCache(conv.id);
  }

  private insertConversation(conv: Conversation, request?: TaskRequest): void {
    const s = conv.settings;
    this.db
      .prepare(
        `INSERT INTO conversations (id, title, created_at, updated_at, mode, rounds, max_hops, permission, cwd, extra_cwds,
                                   auto_team, auto_confirm, lead_review, tech_depth, approvals, allow_rules, pause, branch, checks, steer, budget, task_role, bot_source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        conv.id,
        conv.title,
        conv.createdAt,
        conv.updatedAt,
        s.mode,
        s.rounds,
        s.maxHops,
        s.permission,
        s.cwd,
        s.extraCwds?.length ? JSON.stringify(s.extraCwds) : null,
        s.autoTeam ? 1 : 0,
        s.autoConfirm ? 1 : 0,
        s.leadReview ? 1 : 0,
        nul(s.techDepth),
        nul(s.approvals),
        conv.allowRules?.length ? JSON.stringify(conv.allowRules) : null,
        conv.pause ? JSON.stringify(conv.pause) : null,
        conv.branch ? JSON.stringify(conv.branch) : null,
        s.checks ? JSON.stringify(s.checks) : null,
        s.steer ? 1 : 0,
        conv.budget ? JSON.stringify(conv.budget) : null,
        nul(conv.taskRole),
        conv.botSource ? JSON.stringify(conv.botSource) : null,
      );
    if (request) this.recordTask(request, conv.id, null);
    this.writeAgents(conv);
    if (conv.messages.length) this.insertMessages(conv.id, conv, new Set(conv.messages.map((m) => m.id)));
  }

  /** Persist title, timestamps, settings, the team, where the team waits for the user's answer, and where a branch's copied messages end. */
  saveMeta(conv: Conversation): void {
    if (this.deleted.has(conv.id)) return;
    transaction(this.db, () => {
      const s = conv.settings;
      this.db
        .prepare(
          `UPDATE conversations SET title = ?, updated_at = ?, mode = ?, rounds = ?, max_hops = ?, permission = ?, cwd = ?,
             extra_cwds = ?, auto_team = ?, auto_confirm = ?, lead_review = ?, tech_depth = ?, approvals = ?, allow_rules = ?, pause = ?, branch = ?,
             checks = ?, steer = ?, budget = ?
           WHERE id = ?`,
        )
        .run(
          conv.title,
          conv.updatedAt,
          s.mode,
          s.rounds,
          s.maxHops,
          s.permission,
          s.cwd,
          s.extraCwds?.length ? JSON.stringify(s.extraCwds) : null,
          s.autoTeam ? 1 : 0,
          s.autoConfirm ? 1 : 0,
          s.leadReview ? 1 : 0,
          nul(s.techDepth),
          nul(s.approvals),
          conv.allowRules?.length ? JSON.stringify(conv.allowRules) : null,
          conv.pause ? JSON.stringify(conv.pause) : null,
          conv.branch ? JSON.stringify(conv.branch) : null,
          s.checks ? JSON.stringify(s.checks) : null,
          s.steer ? 1 : 0,
          conv.budget ? JSON.stringify(conv.budget) : null,
          conv.id,
        );
      this.writeAgents(conv);
    });
  }

  private writeAgents(conv: Conversation): void {
    this.db.prepare('DELETE FROM conversation_agents WHERE conversation_id = ?').run(conv.id);
    const insert = this.db.prepare(
      `INSERT INTO conversation_agents (conversation_id, agent_id, position, name, provider, role, model, effort, tools, account, limits, permission, follows_lead)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    conv.agents.forEach((a, i) =>
      insert.run(
        conv.id,
        a.id,
        i,
        a.name,
        a.provider,
        a.role,
        nul(a.model),
        nul(a.effort),
        toolsJson(a),
        a.account || null,
        limitsJson(a),
        nul(a.permission),
        a.followsLead === undefined ? null : a.followsLead ? 1 : 0,
      ),
    );
  }

  /**
   * Delete a conversation. A schedule that opened it forgets it (`lastChatId`): returns the
   * conversations whose schedule did, so their open chats can be told.
   */
  delete(id: string): string[] {
    const gone = this.cache.get(id);
    this.deleted.add(id);
    for (const key of this.savedSeen.keys()) if (key.startsWith(seenKey(id, ''))) this.savedSeen.delete(key);
    if (gone) for (const m of gone.messages) this.savedStreamingParts.delete(m.id);
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.dirty.delete(id);
    this.cache.delete(id);
    const linked = (
      this.db.prepare('SELECT conversation_id FROM schedules WHERE last_chat_id = ?').all(id) as { conversation_id: string }[]
    ).map((r) => r.conversation_id);
    const below = this.branchesPast(id, gone);
    transaction(this.db, () => {
      this.db.prepare('UPDATE schedules SET last_chat_id = NULL WHERE last_chat_id = ?').run(id);
      // Long-term memory outlives the conversation: its notes only lose where they came from.
      this.db.prepare('UPDATE memories SET conversation_id = NULL, message_id = NULL WHERE conversation_id = ?').run(id);
      // Its task's cards are left to nobody; the messages it sent keep its title as it was, but those it held for the
      // user's review, which never went out.
      this.db.prepare('UPDATE task_cards SET conversation_id = NULL WHERE conversation_id = ?').run(id);
      this.db.prepare(`DELETE FROM task_messages WHERE from_conversation_id = ? AND held IS NOT NULL`).run(id);
      this.db
        .prepare(
          `UPDATE task_messages SET reply_resolved_at = ?
           WHERE (from_conversation_id = ? OR to_conversation_id = ?) AND expect_reply = 1 AND reply_resolved_at IS NULL`,
        )
        .run(Date.now(), id, id);
      this.db.prepare('UPDATE task_cards SET source_thread_id = NULL, source_message_id = NULL WHERE source_thread_id = ?').run(id);
      const deletedOrder = (
        this.db.prepare('SELECT sort_order FROM conversations WHERE id = ?').get(id) as { sort_order: number | null } | undefined
      )?.sort_order;
      const save = this.db.prepare('UPDATE conversations SET branch = ? WHERE id = ?');
      const inheritOrder = this.db.prepare('UPDATE conversations SET sort_order = COALESCE(sort_order, ?) WHERE id = ?');
      for (const [convId, branch] of below) {
        save.run(JSON.stringify(branch), convId);
        if (deletedOrder !== null && deletedOrder !== undefined) inheritOrder.run(deletedOrder, convId);
      }
      this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    });
    for (const [convId, branch] of below) {
      const live = this.cache.get(convId);
      if (live) live.branch = branch;
    }
    for (const convId of linked) {
      const s = this.cache.get(convId)?.schedule;
      if (s?.lastChatId === id) delete s.lastChatId;
    }
    return linked;
  }

  /** Persist whether the user's Stop holds the chat (`Conversation.heldByStop`; 1: held, 0: not held). */
  saveHeldByStop(conv: Conversation): void {
    if (this.deleted.has(conv.id)) return;
    this.db.prepare('UPDATE conversations SET held_by_stop = ? WHERE id = ?').run(conv.heldByStop ? 1 : 0, conv.id);
  }

  /**
   * The user's Stop (`Orchestrator.stopHold()`): the chat held (`Conversation.heldByStop`) and, when it stops the team's
   * run (`marks`), that run's record marked as theirs (`DurableRunStore.markStopped()`), in one write: a restart finds
   * both or neither.
   */
  saveStop(conv: Conversation, marks: boolean): void {
    if (this.deleted.has(conv.id)) return;
    transaction(this.db, () => {
      this.saveHeldByStop(conv);
      if (marks) this.durable.markStopped(conv.id);
    });
  }

  /** Persist the messages waiting to be delivered. */
  saveQueue(conv: Conversation, request?: TaskRequest): void {
    if (this.deleted.has(conv.id)) return;
    const save = () =>
      this.db
        .prepare('UPDATE conversations SET queue = ? WHERE id = ?')
        .run(conv.queue?.length ? JSON.stringify(conv.queue) : null, conv.id);
    if (request)
      transaction(this.db, () => {
        save();
        this.recordTask(request, conv.id, true);
      });
    else save();
  }

  // Schedules ----------------------------------------------------------------------

  /** Saved originals, without loading their contents. */
  private storedFileList(kind: UploadOwner, id: string): AttachmentPart[] {
    const { table, owner } = UPLOAD_TABLES[kind];
    const rows = this.db
      .prepare(
        `SELECT a.id, a.name, a.mime_type AS mimeType,
           CASE WHEN a.mime_type = ? THEN (SELECT COALESCE(SUM(length(f.data)), 0) FROM ${table} f WHERE f.folder = a.id) ELSE length(a.data) END AS size,
           CASE WHEN a.mime_type = ? THEN (SELECT COUNT(*) FROM ${table} f WHERE f.folder = a.id) END AS files
         FROM ${table} a WHERE a.${owner} = ? AND a.folder IS NULL ORDER BY a.rowid`,
      )
      .all(FOLDER_MIME_TYPE, FOLDER_MIME_TYPE, id) as { id: string; name: string; mimeType: string; size: number; files: number | null }[];
    return rows.map(({ files, ...r }) => ({ type: 'attachment', ...r, ...(files === null ? {} : { files }) }));
  }

  /** Read originals only for this owner, optionally just the file or folder being downloaded. */
  *storedFileData(kind: UploadOwner, id: string, file?: string): Iterable<AttachmentData> {
    const { table, owner } = UPLOAD_TABLES[kind];
    const rows = this.db
      .prepare(
        `SELECT id, name, mime_type AS mimeType, data AS bytes FROM ${table}
        WHERE ${owner} = ? AND folder IS NULL${file === undefined ? '' : ' AND id = ?'} ORDER BY rowid`,
      )
      .iterate(...(file === undefined ? [id] : [id, file])) as unknown as Iterable<AttachmentData & { id: string }>;
    const filesOf = this.db.prepare(`SELECT name AS path, data AS bytes FROM ${table} WHERE folder = ? AND ${owner} = ? ORDER BY rowid`);
    for (const { id: fileId, ...row } of rows) {
      yield row.mimeType === FOLDER_MIME_TYPE ? { ...row, files: filesOf.all(fileId, id) as unknown as FolderFileData[] } : row;
    }
  }

  /** Each server has its own staging subtree, including after the server restarts. */
  nextProjectInputGeneration(): number {
    const row = this.db
      .prepare(
        `INSERT INTO app_settings (key, value) VALUES ('project_input_generation', '1')
      ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value`,
      )
      .get();
    const slot = Number(row?.value);
    if (!Number.isSafeInteger(slot) || slot < 1) throw new Error('Invalid project input slot');
    return slot;
  }

  /**
   * What each session of a CLI was made with (`museGrant()`), in the database, so that a session resumes after a restart
   * only under the same: the newest `keep` of the CLI. A failed read or write keeps none, so the session starts afresh.
   */
  sessionGrants(
    cli: string,
    keep = SESSION_GRANTS_KEPT,
  ): { get(sessionId: string): string | undefined; set(sessionId: string, grant: string): void } {
    return {
      get: (sessionId) => {
        const row = this.db.prepare('SELECT grant_hash FROM cli_session_grants WHERE cli = ? AND session_id = ?').get(cli, sessionId);
        return row ? String(row.grant_hash) : undefined;
      },
      set: (sessionId, grant) =>
        transaction(this.db, () => {
          this.db
            .prepare(
              `INSERT INTO cli_session_grants (cli, session_id, grant_hash, at) VALUES (?, ?, ?, ?)
               ON CONFLICT(cli, session_id) DO UPDATE SET grant_hash = excluded.grant_hash, at = excluded.at`,
            )
            .run(cli, sessionId, grant, Date.now());
          this.db
            .prepare(
              `DELETE FROM cli_session_grants WHERE cli = ? AND rowid NOT IN
                 (SELECT rowid FROM cli_session_grants WHERE cli = ? ORDER BY at DESC, rowid DESC LIMIT ?)`,
            )
            .run(cli, cli, keep);
        }),
    };
  }

  hasProjectFiles(id: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM project_attachments WHERE group_id = ? LIMIT 1').get(id));
  }

  /** Reads the saved lossless requirements brief (`project-brief.md`) from a project's goal attachments, when present. */
  projectBriefText(groupId: string): string | undefined {
    const row = this.db
      .prepare(
        'SELECT data FROM project_attachments WHERE group_id = ? AND folder IS NULL AND name = ? AND mime_type != ? ORDER BY rowid DESC LIMIT 1',
      )
      .get(groupId, PROJECT_BRIEF_FILENAME, FOLDER_MIME_TYPE) as { data: Uint8Array } | undefined;
    if (!row?.data) return undefined;
    const text = Buffer.from(row.data).toString('utf8').trim();
    return text || undefined;
  }

  scheduleFileData(id: string): Iterable<AttachmentData> {
    return this.storedFileData('schedule', id);
  }

  private addStoredFiles(kind: UploadOwner, ownerId: string, add: Map<string, AttachmentData>): void {
    const { table, owner } = UPLOAD_TABLES[kind];
    // The same named file has a stable ID for this owner, so retrying a save never adds it twice.
    const insert = this.db.prepare(
      `INSERT INTO ${table}(id, ${owner}, name, mime_type, data, folder) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    );
    for (const [id, file] of add) {
      insert.run(id, ownerId, file.name, file.mimeType, file.bytes, null);
      for (const f of file.files ?? []) {
        const fileId = createHash('sha256')
          .update(JSON.stringify([id, f.path]))
          .digest('hex');
        insert.run(fileId, ownerId, f.path, 'application/octet-stream', f.bytes, id);
      }
    }
  }

  /** Save an edited definition and its file changes together. Routine scheduler writes leave the originals alone. */
  setSchedule(conv: Conversation, schedule: ConversationSchedule, add: AttachmentData[], remove: string[]): void {
    transaction(this.db, () => {
      this.saveSchedule({ ...conv, schedule });
      // A folder goes with its files.
      const del = this.db.prepare('DELETE FROM schedule_attachments WHERE conversation_id = ? AND (id = ? OR folder = ?)');
      for (const id of remove) del.run(conv.id, id, id);
      this.addStoredFiles('schedule', conv.id, identifiedFiles(conv.id, add));
      const files = this.storedFileList('schedule', conv.id);
      if (files.length > ATTACHMENT_LIMITS.maxFiles) throw new HttpError(400, t().tooManyAttachments(ATTACHMENT_LIMITS.maxFiles));
      // Every run sends all of them, in one message.
      if (files.reduce((n, f) => n + f.size, 0) > ATTACHMENT_LIMITS.maxTotalBytes) {
        throw new HttpError(400, t().attachmentsTooLarge(ATTACHMENT_LIMITS.maxTotalBytes));
      }
      if (files.length) schedule.attachments = files;
      else delete schedule.attachments;
    });
    conv.schedule = schedule;
  }

  /** The conversations whose schedule runs this fixed command first (`schedules.command`). */
  schedulesWithCommand(commandId: string): string[] {
    return (this.db.prepare('SELECT conversation_id FROM schedules WHERE command = ?').all(commandId) as { conversation_id: string }[]).map(
      (r) => r.conversation_id,
    );
  }

  /**
   * Persist the conversation's schedule (none: delete it, with what it held for its next try, and, in the same
   * transaction, the events and webhook calls that wait for a retry: a new automation of the chat never sends them). Its
   * id is made when it is first saved and kept through every change after (`ConversationSchedule.id`), the one it was
   * saved with given back to it.
   */
  saveSchedule(conv: Conversation): void {
    if (this.deleted.has(conv.id)) return;
    const s = conv.schedule;
    if (!s) {
      transaction(this.db, () => {
        this.db.prepare('DELETE FROM schedules WHERE conversation_id = ?').run(conv.id);
        this.durable.settleAutomationSignals(conv.id);
      });
      return;
    }
    const saved = this.db
      .prepare(
        `INSERT INTO schedules (conversation_id, text, repeat, time_zone, lang, enabled, approvals, missed, new_chat, updated_at,
                                next_run_at, last_run_at, last_result, last_error, last_chat_id, goal, tracking, hook, watch, command,
                                command_only, skills, made_id, budget, consecutive_failures, idle_runs)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET text = excluded.text, repeat = excluded.repeat,
           time_zone = excluded.time_zone, lang = excluded.lang, enabled = excluded.enabled, approvals = excluded.approvals,
           missed = excluded.missed, new_chat = excluded.new_chat, updated_at = excluded.updated_at,
           next_run_at = excluded.next_run_at, last_run_at = excluded.last_run_at, last_result = excluded.last_result,
           last_error = excluded.last_error, last_chat_id = excluded.last_chat_id, goal = excluded.goal,
           tracking = excluded.tracking, hook = excluded.hook, watch = excluded.watch, command = excluded.command,
           command_only = excluded.command_only, skills = excluded.skills, budget = excluded.budget,
           consecutive_failures = excluded.consecutive_failures, idle_runs = excluded.idle_runs,
           held_event = CASE WHEN schedules.command IS excluded.command AND excluded.command_only = 0
                             THEN schedules.held_event END,
           made_id = COALESCE(schedules.made_id, excluded.made_id)
         RETURNING made_id`,
      )
      .get(
        conv.id,
        s.text,
        storedRepeat(s.repeat),
        s.timeZone,
        s.lang,
        s.enabled ? 1 : 0,
        s.approvals,
        s.missed,
        s.newChat ? 1 : 0,
        s.updatedAt,
        nul(s.nextRunAt),
        nul(s.lastRunAt),
        nul(s.lastResult),
        nul(s.lastError),
        nul(s.lastChatId),
        nul(s.goal),
        s.goal && s.tracking ? JSON.stringify(s.tracking) : null,
        s.hook ? JSON.stringify(s.hook) : null,
        s.repeat.kind === 'event' && s.watches?.length ? JSON.stringify(s.watches) : null,
        nul(s.command),
        s.command && s.commandOnly ? 1 : 0,
        s.skills?.length && !(s.command && s.commandOnly) ? JSON.stringify(s.skills) : null,
        s.id ?? randomUUID(),
        s.budget ? JSON.stringify(s.budget) : null,
        Math.max(0, Math.floor(s.consecutiveFailures ?? 0)),
        Math.max(0, Math.floor(s.idleRuns ?? 0)),
      ) as { made_id: string };
    s.id = saved.made_id;
    // A schedule without a webhook has no token either.
    if (!s.hook) this.db.prepare('UPDATE schedules SET hook_hash = NULL WHERE conversation_id = ?').run(conv.id);
  }

  /**
   * What the automation's fixed command (`command`) found while its chat could not take it, kept with the automation
   * for its next try (`schedules.held_event`, never sent to the client), the one before replaced: across a restart, and
   * gone with the automation, once its command changes or it runs that command alone (`saveSchedule()`), or once its
   * message went (`dropScheduleEvent()`). None kept for an automation that runs another command now, or that command
   * alone (`HELD_FOR`).
   */
  holdScheduleEvent(convId: string, automation: string | undefined, command: string, found: { event: string; eventSource: string }): void {
    this.db
      .prepare(`UPDATE schedules SET held_event = ? WHERE ${HELD_FOR}`)
      .run(JSON.stringify({ event: found.event, eventSource: found.eventSource }), convId, automation ?? '', command);
  }

  /**
   * What the automation `automation`'s fixed command `command` found and its chat holds for its next try
   * (`holdScheduleEvent()`): the row's own id and command name whose it is, since any save that changes the command
   * clears it (`HELD_FOR`).
   */
  heldScheduleEvent(convId: string, automation: string | undefined, command: string): { event: string; eventSource: string } | undefined {
    const row = this.db.prepare(`SELECT held_event FROM schedules WHERE ${HELD_FOR}`).get(convId, automation ?? '', command) as
      { held_event: string | null } | undefined;
    const held = parseJson<{ event?: unknown; eventSource?: unknown }>(row?.held_event ?? null, {});
    return typeof held.event === 'string' && typeof held.eventSource === 'string'
      ? { event: held.event, eventSource: held.eventSource }
      : undefined;
  }

  /**
   * What the automation `automation` held for its next try is not to go any more: its message went
   * (`holdScheduleEvent()`). Never another one's, made again in the chat meanwhile.
   */
  dropScheduleEvent(convId: string, automation: string | undefined): void {
    this.db.prepare('UPDATE schedules SET held_event = NULL WHERE conversation_id = ? AND made_id = ?').run(convId, automation ?? '');
  }

  /** The SHA-256 (hex) of the token of the conversation's schedule's webhook, if it has one. */
  hookHash(convId: string): string | undefined {
    const row = this.db.prepare('SELECT hook_hash FROM schedules WHERE conversation_id = ?').get(convId) as
      { hook_hash: string | null } | undefined;
    return row?.hook_hash ?? undefined;
  }

  /**
   * Give the conversation's schedule a webhook whose token has this hash (replacing one it had), or
   * take it away (`undefined`). The schedule must be saved; its `hook` is set here as well.
   */
  setHook(conv: Conversation, hash: string | undefined, now: number): void {
    if (!conv.schedule || this.deleted.has(conv.id)) return;
    if (hash) conv.schedule.hook = { createdAt: now };
    else delete conv.schedule.hook;
    transaction(this.db, () => {
      this.saveSchedule(conv);
      this.db.prepare('UPDATE schedules SET hook_hash = ? WHERE conversation_id = ?').run(nul(hash), conv.id);
    });
  }

  /**
   * The new-mail triggers of the automations that are on, each with its automation (one automation may
   * wait for mail in several folders): those IMAP IDLE listens for (`idle.ts`).
   */
  mailWatches(): { conversationId: string; trigger: Extract<ScheduleTrigger, { source: 'mail' }> }[] {
    return this.eventSchedules().flatMap((r) =>
      r.repeat.triggers.flatMap((trigger) => (trigger.source === 'mail' ? [{ conversationId: r.conversation_id, trigger }] : [])),
    );
  }

  /**
   * Conversations whose automation is on and starts when something happens, and the next check of one
   * of whose triggers has come by `now` (or that was never checked), the longest waiting first.
   */
  watchDue(now: number): string[] {
    return this.eventSchedules(true)
      .map((r) => {
        const watches = parseWatches(r.watch, r.repeat.triggers);
        return { id: r.conversation_id, next: Math.min(...r.repeat.triggers.map((t) => watchOf({ watches }, t)?.nextCheckAt ?? 0)) };
      })
      .filter((r) => r.next <= now)
      .sort((a, b) => a.next - b.next)
      .map((r) => r.id);
  }

  /** The automations that are on and start when something happens, their times read (and what their checks keep, with `watch`). */
  private eventSchedules(
    watch = false,
  ): { conversation_id: string; repeat: Extract<ScheduleRepeat, { kind: 'event' }>; watch: string | null }[] {
    const rows = this.db
      .prepare(
        // A row that cannot be read (JSON that is not) is left out, not an error for every other one.
        `SELECT conversation_id, repeat${watch ? ', watch' : ''} FROM schedules
         WHERE enabled = 1 AND (CASE WHEN json_valid(repeat) THEN json_extract(repeat, '$.kind') END) = 'event'`,
      )
      .all() as { conversation_id: string; repeat: string; watch?: string | null }[];
    return rows.flatMap((r) => {
      const repeat = parseRepeat(r.repeat);
      return repeat?.kind === 'event' ? [{ conversation_id: r.conversation_id, repeat, watch: r.watch ?? null }] : [];
    });
  }

  /** Conversations whose schedule is on and due by `now`, the most overdue first. */
  dueSchedules(now: number): string[] {
    return (
      this.db.prepare('SELECT conversation_id FROM schedules WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at').all(now) as {
        conversation_id: string;
      }[]
    ).map((r) => r.conversation_id);
  }

  // Messages -------------------------------------------------------------------

  /** Queue a message for writing; `immediate` writes it (and anything else pending) now. */
  saveMessage(convId: string, msg: ChatMessage, immediate = false, request?: TaskRequest): void {
    if (this.deleted.has(convId)) return;
    let set = this.dirty.get(convId);
    if (!set) this.dirty.set(convId, (set = new Set()));
    set.add(msg.id);
    if (immediate || request) {
      this.flush(convId, request);
    } else if (!this.timers.has(convId)) {
      // Streaming changes a message many times per second; batch them.
      this.scheduleFlush(convId, 1000);
    }
  }

  /** Flush later; an error there (database busy, disk full) is logged and retried, never thrown. */
  private scheduleFlush(convId: string, ms: number): void {
    this.timers.set(
      convId,
      setTimeout(() => {
        try {
          this.flush(convId);
        } catch (err) {
          console.error('[store] could not save messages, retrying in 5 s:', err);
          if (!this.timers.has(convId) && this.dirty.has(convId)) this.scheduleFlush(convId, 5000);
        }
      }, ms),
    );
  }

  flush(convId: string, request?: TaskRequest): void {
    clearTimeout(this.timers.get(convId));
    this.timers.delete(convId);
    const ids = this.dirty.get(convId);
    const conv = this.cache.get(convId);
    this.dirty.delete(convId);
    if (!ids?.size || !conv) return;

    try {
      this.writeMessages(convId, conv, ids, request);
    } catch (err) {
      // Keep them pending for the next flush.
      const pending = this.dirty.get(convId);
      if (pending) for (const id of ids) pending.add(id);
      else this.dirty.set(convId, ids);
      throw err;
    }
  }

  private writeMessages(convId: string, conv: Conversation, ids: Set<string>, request?: TaskRequest): void {
    const stagedStreamingParts = new Map<string, (string | number | null)[][] | null>();
    transaction(this.db, () => {
      this.insertMessages(convId, conv, ids, stagedStreamingParts);
      if (request) this.recordTask(request, convId, false);
    });
    // Commit streaming-part snapshots only after SQLite commits so a rolled-back transaction never poisons cache state.
    for (const [msgId, cols] of stagedStreamingParts) {
      if (cols) this.savedStreamingParts.set(msgId, cols);
      else this.savedStreamingParts.delete(msgId);
    }
  }

  /** Write these of the conversation's messages, with their parts and file changes (inside the caller's transaction). */
  private insertMessages(
    convId: string,
    conv: Conversation,
    ids: Set<string>,
    stagedStreamingParts?: Map<string, (string | number | null)[][] | null>,
  ): void {
    const upsert = this.stmt(UPSERT_MESSAGE);
    const clearChanges = this.stmt('DELETE FROM message_changes WHERE message_id = ?');
    const insertChange = this.stmt('INSERT INTO message_changes (message_id, idx, path, status, added, deleted) VALUES (?, ?, ?, ?, ?, ?)');
    const upsertPart = this.stmt(UPSERT_PART);
    const trimParts = this.stmt('DELETE FROM message_parts WHERE message_id = ? AND idx >= ?');
    conv.messages.forEach((m, seq) => {
      if (!ids.has(m.id)) return;
      const agentId = m.author.kind === 'agent' ? m.author.agentId : null;
      const meta = m.meta ?? {};
      // The first repository's changes in their columns and rows, the others' as JSON.
      const [first, ...more] = m.changes ?? [];
      upsert.run(
        m.id,
        convId,
        seq,
        m.author.kind,
        agentId,
        nul(m.agentName),
        nul(m.provider),
        m.createdAt,
        m.status,
        m.passed ? 1 : 0,
        nul(m.error),
        nul(meta.round),
        nul(meta.durationMs),
        nul(meta.costUsd),
        nul(meta.inputTokens),
        nul(meta.outputTokens),
        nul(first?.root),
        nul(first?.base),
        nul(first?.head),
        first ? (first.isolated ? 1 : 0) : null,
        nul(first?.branch),
        more.length ? JSON.stringify(more) : null,
        m.plan ? JSON.stringify(m.plan) : null,
        m.review ? JSON.stringify(m.review) : null,
        m.queued ? 1 : null,
        m.designClarify ? 2 : m.asked ? 1 : null,
        m.scheduled ? 1 : null,
        nul(m.scheduleId),
        m.autonomous ? 1 : 0,
        nul(m.event),
        m.tracked ? JSON.stringify(m.tracked) : null,
        m.event !== undefined ? nul(m.eventSource) : null,
        m.checks ? JSON.stringify(m.checks) : null,
        m.steered?.length ? JSON.stringify(m.steered) : null,
        m.autoFix ? JSON.stringify(m.autoFix) : null,
        m.taskWake ? JSON.stringify(m.taskWake) : null,
        nul(m.usageQuestionId),
        m.suggested ? (m.openingSource === 'proactive' ? 3 : m.openingSource === 'project' ? 2 : 1) : null,
        m.uiReply ? JSON.stringify(m.uiReply) : null,
        m.cardAnswer ? 1 : null,
        m.decisions?.length ? JSON.stringify(m.decisions) : null,
        m.interrupted ? 1 : null,
        meta.compaction ? JSON.stringify(meta.compaction) : null,
        nul(m.silent),
      );
      clearChanges.run(m.id);
      first?.files.forEach((f, idx) => insertChange.run(m.id, idx, f.path, f.status, f.added, f.deleted));
      const prevParts = this.savedStreamingParts.get(m.id);
      const nextParts: (string | number | null)[][] | undefined = m.status === 'streaming' ? [] : undefined;
      for (let idx = 0; idx < m.parts.length; idx++) {
        const p = m.parts[idx]!;
        const cols: (string | number | null)[] = [p.type, ...partColumns(p)];
        if (nextParts) nextParts.push(cols);
        if (prevParts && idx < prevParts.length && samePartRow(prevParts[idx]!, cols)) continue;
        upsertPart.run(m.id, idx, ...cols);
      }
      if (!prevParts || m.parts.length < prevParts.length) {
        trimParts.run(m.id, m.parts.length);
      }
      if (stagedStreamingParts) stagedStreamingParts.set(m.id, nextParts ?? null);
      else if (!nextParts) this.savedStreamingParts.delete(m.id);
    });
  }

  /** Delete messages (with their parts and file changes); the caller has already removed them from `conv.messages`. */
  deleteMessages(convId: string, ids: string[]): void {
    if (this.deleted.has(convId)) return;
    const pending = this.dirty.get(convId);
    for (const id of ids) {
      pending?.delete(id);
      this.savedStreamingParts.delete(id);
    }
    const del = this.stmt('DELETE FROM messages WHERE conversation_id = ? AND id = ?');
    transaction(this.db, () => {
      for (const id of ids) del.run(convId, id);
    });
  }

  flushAll(): void {
    for (const id of [...this.dirty.keys()]) this.flush(id);
  }

  // Agent sessions ---------------------------------------------------------------

  saveAgentState(convId: string, agentId: string, state: AgentSessionState): void {
    if (this.deleted.has(convId)) return;
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO agent_sessions (conversation_id, agent_id, provider, account, session_id, permission, by_cli, backend) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(conversation_id, agent_id) DO UPDATE SET
             provider = excluded.provider, account = excluded.account, session_id = excluded.session_id,
             permission = excluded.permission, by_cli = excluded.by_cli, backend = excluded.backend`,
        )
        .run(
          convId,
          agentId,
          nul(state.provider),
          state.account || null,
          nul(state.sessionId),
          nul(state.permission),
          state.byCli ? JSON.stringify(state.byCli) : null,
          state.backend || null,
        );
      // Write only what changed since the last save: the list grows with the conversation.
      const key = seenKey(convId, agentId);
      const saved = this.savedSeen.get(key);
      const current = new Set(state.seen);
      if (!saved) this.db.prepare('DELETE FROM agent_seen WHERE conversation_id = ? AND agent_id = ?').run(convId, agentId);
      const del = this.db.prepare('DELETE FROM agent_seen WHERE conversation_id = ? AND agent_id = ? AND message_id = ?');
      for (const m of saved ?? []) if (!current.has(m)) del.run(convId, agentId, m);
      const insert = this.db.prepare('INSERT OR IGNORE INTO agent_seen (conversation_id, agent_id, message_id) VALUES (?, ?, ?)');
      for (const m of current) if (!saved?.has(m)) insert.run(convId, agentId, m);
      this.savedSeen.set(key, current);
    });
  }

  // Worktrees ----------------------------------------------------------------------

  /** Saves an agent's worktree of one repository (`w.root`), in place of the one it had there. */
  saveWorktree(convId: string, agentId: string, w: AgentWorktree): void {
    if (this.deleted.has(convId)) return;
    this.db
      .prepare(
        `INSERT INTO agent_worktrees (conversation_id, agent_id, repo_root, path, branch, base_commit, needs_reset)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id, agent_id, repo_root) DO UPDATE SET path = excluded.path,
           branch = excluded.branch, base_commit = excluded.base_commit, needs_reset = excluded.needs_reset`,
      )
      .run(convId, agentId, w.root, w.path, w.branch, w.base, w.needsReset ? 1 : 0);
  }

  /** Forgets an agent's worktree of a repository no working directory is in any more. */
  deleteWorktree(convId: string, agentId: string, root: string): void {
    if (this.deleted.has(convId)) return;
    this.db.prepare('DELETE FROM agent_worktrees WHERE conversation_id = ? AND agent_id = ? AND repo_root = ?').run(convId, agentId, root);
  }

  // --- Shared conversations (secret gists) ----------------------------------------------

  addShare(s: SharedPage): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO shares (id, kind, conversation_id, group_id, title, up_to_message_id, up_to_agent, url, gist_url, created_at, tasks, files, files_gist, unfinished)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        s.id,
        s.kind ?? 'conversation',
        s.conversationId,
        nul(s.groupId),
        s.title,
        nul(s.upTo?.messageId),
        nul(s.upTo?.agentName),
        s.url,
        s.gistUrl,
        s.createdAt,
        s.tasks ?? 0,
        s.files ?? 0,
        nul(s.filesGist),
        s.unfinished ? 1 : 0,
      );
  }

  /** Every share, the newest first. */
  listShares(): SharedPage[] {
    return (this.db.prepare(`${SHARE_SELECT} ORDER BY s.created_at DESC, s.rowid DESC`).all() as unknown as ShareRow[]).map(shareFromRow);
  }

  getShare(id: string): SharedPage | undefined {
    const row = this.db.prepare(`${SHARE_SELECT} WHERE s.id = ?`).get(id) as ShareRow | undefined;
    return row && shareFromRow(row);
  }

  deleteShare(id: string): void {
    this.db.prepare('DELETE FROM shares WHERE id = ?').run(id);
  }

  /** Puts `s` in the place of the share recorded as `id` (its files gist, recorded while it was made), in one step. */
  replaceShare(id: string, s: SharedPage): void {
    transaction(this.db, () => {
      this.deleteShare(id);
      this.addShare(s);
    });
  }

  // Groups -------------------------------------------------------------------------

  /**
   * The user's projects (in their sidebar order, newest first by default) followed by plain groups
   * (in their sidebar order, creation order by default). The default group, "Other", is not stored.
   */
  listGroups(): ConversationGroup[] {
    return (
      this.db
        .prepare(
          `SELECT ${GROUP_COLUMNS} FROM conversation_groups g
           ORDER BY
             CASE WHEN g.task_since IS NOT NULL THEN 0 ELSE 1 END,
             CASE WHEN g.task_since IS NOT NULL THEN COALESCE(g.task_position, 2147483647) ELSE g.position END,
             CASE WHEN g.task_since IS NOT NULL THEN -g.task_since ELSE g.created_at END,
             g.id`,
        )
        .all() as unknown as GroupRow[]
    ).map(groupOfRow);
  }

  getGroup(id: string): ConversationGroup | undefined {
    const row = this.groupRow(id);
    return row && groupOfRow(row);
  }

  private groupRow(id: string): GroupRow | undefined {
    return this.db.prepare(`SELECT ${GROUP_COLUMNS} FROM conversation_groups g WHERE g.id = ?`).get(id) as GroupRow | undefined;
  }

  /** A new group goes after the others. */
  createGroup(group: ConversationGroup): void {
    this.db
      .prepare(
        `INSERT INTO conversation_groups (id, name, position, created_at, bot_source)
         VALUES (?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM conversation_groups), ?, ?)`,
      )
      .run(group.id, group.name, Date.now(), nul(group.botSource ? JSON.stringify(group.botSource) : undefined));
  }

  /**
   * Finds or lazily creates the non-project sidebar group used for external-bot conversations so
   * bot-started chats never crowd the user's main chat list, and users who never connect a bot
   * never see an empty group.
   */
  ensureExternalBotsGroup(name: string): ConversationGroup {
    const trimmed = name.trim() || 'External Bots';
    const existing = this.listGroups().find((g) => !g.task && g.name.toLowerCase() === trimmed.toLowerCase());
    if (existing) return existing;
    const group: ConversationGroup = { id: randomUUID(), name: trimmed };
    this.createGroup(group);
    return group;
  }

  /**
   * Creates a brand-new bot-owned Project (cannot modify any existing group or project's goal).
   * Enforces `botSource` provenance and cleans up on failure.
   */
  createBotProject(input: {
    id: string;
    name: string;
    goal: string;
    botSource: ExternalBotSource;
    now?: number;
    root?: string;
    permission: PermissionLevel;
    review?: TaskReview;
    budget?: BudgetLimit;
  }): void {
    const now = input.now ?? Date.now();
    this.createGroup({ id: input.id, name: input.name, botSource: input.botSource });
    try {
      this.setTaskGroup(input.id, true, input.goal, now, {
        ...(input.root ? { root: input.root } : {}),
        permission: input.permission,
        review: input.review,
        ...(input.budget ? { budget: input.budget } : {}),
        skipAdjustmentReview: true,
      });
    } catch (err) {
      try {
        this.deleteGroup(input.id);
      } catch {
        /* best effort cleanup */
      }
      throw err;
    }
  }

  renameGroup(id: string, name: string): void {
    this.db.prepare('UPDATE conversation_groups SET name = ? WHERE id = ?').run(name, id);
  }

  /**
   * Its conversations go to the default group (the foreign key sets their group to NULL), no longer
   * threads of a task and with their manual group sort order cleared; its task board's cards and
   * messages go with it (`ON DELETE CASCADE`).
   */
  deleteGroup(id: string): void {
    transaction(this.db, () => {
      const memberIds = (this.db.prepare('SELECT id FROM conversations WHERE group_id = ?').all(id) as { id: string }[]).map((r) => r.id);
      this.db.prepare(`UPDATE conversations SET ${LEFT_TASK}, sort_order = NULL WHERE group_id = ?`).run(id);
      for (const cid of memberIds) {
        const cached = this.cache.get(cid);
        if (cached) delete cached.taskRole;
      }
      this.db.prepare('DELETE FROM conversation_groups WHERE id = ?').run(id);
    });
  }

  /**
   * A conversation's title now (what is in memory counts), without loading it. Once it is deleted, the
   * title the sidebar shows for it (`deletedTitles()` in `src/web/sidebar.ts`): the one it had when
   * deleted, where a conversation further down remembers it (`via`), else its title when the newest of
   * the conversations branched from it was made. Undefined when nothing knows it.
   */
  titleOf(convId: string): string | undefined {
    const live = this.cache.get(convId);
    if (live) return live.title;
    if (!this.deleted.has(convId)) {
      const row = this.db.prepare('SELECT title FROM conversations WHERE id = ?').get(convId) as { title: string } | undefined;
      if (row) return row.title;
    }
    const rows = this.db.prepare('SELECT id, created_at, branch FROM conversations WHERE branch IS NOT NULL').all() as Pick<
      ConversationRow,
      'id' | 'created_at' | 'branch'
    >[];
    const branches = rows.flatMap((r) => {
      const cached = this.cache.get(r.id);
      const branch = cached ? cached.branch : branchOf(r.branch).branch;
      return branch ? [{ id: r.id, createdAt: r.created_at, branch }] : [];
    });
    let title: string | undefined;
    for (const b of byAge(branches)) if (b.branch.fromId === convId) title = b.branch.fromTitle;
    for (const b of branches) for (const v of b.branch.via ?? []) if (v.id === convId) title = v.title;
    return title;
  }

  /** The sidebar group a conversation is in (`null`: the default group, "Other"). */
  groupOf(convId: string): string | null {
    const row = this.db.prepare('SELECT group_id FROM conversations WHERE id = ?').get(convId) as { group_id: string | null } | undefined;
    return row?.group_id ?? null;
  }

  /**
   * The conversations below `id` (branched from it, or from deleted ones under it) with their branch
   * as it is once `id` is deleted: knowing where it came from, they stay in its family.
   */
  private branchesPast(id: string, live: Conversation | undefined): [string, ConversationBranch][] {
    const row = this.db.prepare('SELECT title, branch FROM conversations WHERE id = ?').get(id) as
      Pick<ConversationRow, 'title' | 'branch'> | undefined;
    if (!row) return [];
    const deleted = { id, title: live?.title ?? row.title, branch: live ? live.branch : branchOf(row.branch).branch };
    const rows = this.db.prepare('SELECT id, branch FROM conversations WHERE branch IS NOT NULL AND id != ?').all(id) as Pick<
      ConversationRow,
      'id' | 'branch'
    >[];
    const out: [string, ConversationBranch][] = [];
    for (const r of rows) {
      const cached = this.cache.get(r.id);
      const branch = cached ? cached.branch : branchOf(r.branch).branch;
      const next = branch && branchPast(branch, deleted);
      if (next) out.push([r.id, next]);
    }
    return out;
  }

  /** Every conversation's place in a family of branched conversations (see `src/shared/family.ts`). */
  private familyMembers(): (FamilyMember & { groupId: string | null })[] {
    const rows = this.db.prepare('SELECT id, created_at, group_id, branch FROM conversations').all() as (Pick<
      ConversationRow,
      'id' | 'created_at' | 'branch'
    > & { group_id: string | null })[];
    return rows.map((r) => {
      const live = this.cache.get(r.id);
      const branch = live ? live.branch : branchOf(r.branch).branch;
      return {
        id: r.id,
        createdAt: r.created_at,
        groupId: r.group_id,
        ...(branch && !branch.independent ? { fromId: branch.fromId, ...(branch.via ? { via: branch.via.map((v) => v.id) } : {}) } : {}),
      };
    });
  }

  /** The ids of the conversations in the same family as `convId` (itself included), oldest first. */
  family(convId: string): string[] {
    return familyOf(this.familyMembers(), convId);
  }

  /** The group a family of branched conversations is in: its oldest conversation's (`null`: "Other"). */
  familyGroupOf(convId: string): string | null {
    const members = this.familyMembers();
    const ids = new Set(familyOf(members, convId));
    return byAge(members.filter((m) => ids.has(m.id)))[0]?.groupId ?? null;
  }

  /**
   * The user puts a conversation in a group (`null`: the default group), and with it the rest of its
   * family: the conversations it was branched from, and those branched from them or from it.
   */
  moveToGroup(convId: string, groupId: string | null): void {
    const ids = this.family(convId);
    transaction(this.db, () => this.relocate(ids.length ? ids : [convId], groupId));
  }

  /** Commit all prepared worktrees and working directories with their family move. The cache only changes
   * after the transaction succeeds, so a rejected move can discard its staged file imports. */
  putProjectFolders(
    root: string,
    chats: readonly { conv: Conversation; copied: boolean; worktree?: AgentWorktree; worktrees?: readonly AgentWorktree[] }[],
    move?: { id: string; groupId: string | null },
    extraRoots: readonly string[] = [],
  ): void {
    const extraJson = extraRoots.length ? JSON.stringify(extraRoots) : null;
    transaction(this.db, () => {
      if (move) this.relocate(this.family(move.id), move.groupId);
      const folder = this.db.prepare(
        'UPDATE conversations SET cwd = ?, extra_cwds = ?, task_unshared = CASE WHEN ? THEN 1 ELSE COALESCE(task_unshared, 0) END WHERE id = ?',
      );
      for (const { conv, copied, worktree, worktrees } of chats) {
        const markUnshared = copied && conv.taskRole !== 'discovery';
        folder.run(root, extraJson, markUnshared ? 1 : 0, conv.id);
        for (const wt of worktrees ?? (worktree ? [worktree] : [])) {
          this.saveWorktree(conv.id, TEAM_WORKTREE, wt);
        }
      }
    });
    for (const { conv, worktree, worktrees } of chats) {
      const { extraCwds: _extra, ...rest } = conv.settings;
      conv.settings = extraRoots.length ? { ...rest, cwd: root, extraCwds: [...extraRoots] } : { ...rest, cwd: root };
      const added = worktrees ?? (worktree ? [worktree] : []);
      if (added.length) {
        const addedRoots = new Set(added.map((w) => w.root));
        conv.worktrees[TEAM_WORKTREE] = [...(conv.worktrees[TEAM_WORKTREE] ?? []).filter((w) => !addedRoots.has(w.root)), ...added];
      }
    }
  }

  /**
   * Atomically updates a project's extra folders (`task_extra_roots`) and syncs `extra_cwds` (plus dropped worktree
   * rows and recomputed `task_unshared`) across all chats working in the project's primary folder.
   */
  updateProjectExtraRoots(
    groupId: string,
    extraRoots: readonly string[],
    chats: readonly { conv: Conversation; removedRoots: readonly string[]; unshared?: boolean }[],
  ): void {
    const extraJson = extraRoots.length ? JSON.stringify(extraRoots) : null;
    transaction(this.db, () => {
      this.db.prepare('UPDATE conversation_groups SET task_extra_roots = ? WHERE id = ?').run(extraJson, groupId);
      const setCwds = this.db.prepare('UPDATE conversations SET extra_cwds = ? WHERE id = ?');
      const setUnshared = this.db.prepare('UPDATE conversations SET task_unshared = ? WHERE id = ?');
      const dropWt = this.db.prepare('DELETE FROM agent_worktrees WHERE conversation_id = ? AND repo_root = ?');
      for (const { conv, removedRoots, unshared } of chats) {
        setCwds.run(extraJson, conv.id);
        if (unshared !== undefined) setUnshared.run(unshared ? 1 : 0, conv.id);
        for (const r of removedRoots) dropWt.run(conv.id, r);
      }
    });
    for (const { conv, removedRoots } of chats) {
      const { extraCwds: _extra, ...rest } = conv.settings;
      conv.settings = extraRoots.length ? { ...rest, extraCwds: [...extraRoots] } : rest;
      if (removedRoots.length) {
        const removed = new Set(removedRoots);
        for (const [owner, list] of Object.entries(conv.worktrees)) {
          const kept = list.filter((w) => !removed.has(w.root));
          if (kept.length) conv.worktrees[owner] = kept;
          else delete conv.worktrees[owner];
        }
      }
    }
  }

  /**
   * Puts conversations in a group (`null`: "Other") as the user's choice, in a transaction of the
   * caller's: one that leaves a task group is no longer its thread (its purpose cleared, the cards on it
   * left to nobody, see `LEFT_TASK`), and one that joins a task group gets only the task's messages sent
   * from now on.
   */
  private relocate(ids: readonly string[], groupId: string | null): void {
    const from = this.db.prepare(
      `SELECT c.group_id, g.task_since FROM conversations c LEFT JOIN conversation_groups g ON g.id = c.group_id WHERE c.id = ?`,
    );
    const updateKeepOrder = this.db.prepare("UPDATE conversations SET group_id = ?, group_source = 'user' WHERE id = ?");
    const updateResetOrder = this.db.prepare(
      "UPDATE conversations SET group_id = ?, group_source = 'user', sort_order = NULL WHERE id = ?",
    );
    const left = this.db.prepare(`UPDATE conversations SET ${LEFT_TASK} WHERE id = ?`);
    const unassign = this.db.prepare('UPDATE task_cards SET conversation_id = NULL WHERE group_id = ? AND conversation_id = ?');
    const clearSource = this.db.prepare(
      'UPDATE task_cards SET source_thread_id = NULL, source_message_id = NULL WHERE group_id = ? AND source_thread_id = ?',
    );
    const dropDepends = this.db.prepare('DELETE FROM task_dependencies WHERE group_id = ? AND (conversation_id = ? OR depends_on = ?)');
    // What it held for review or while sending never goes out, and open expect-reply waits involving it are resolved.
    const dropHeld = this.db.prepare(`DELETE FROM task_messages WHERE group_id = ? AND from_conversation_id = ? AND held IS NOT NULL`);
    const resolveWaits = this.db.prepare(
      `UPDATE task_messages SET reply_resolved_at = ?
       WHERE group_id = ? AND (from_conversation_id = ? OR to_conversation_id = ?) AND expect_reply = 1 AND reply_resolved_at IS NULL`,
    );
    const dropOpening = this.db.prepare('DELETE FROM task_openings WHERE conversation_id = ?');
    const dropBriefSynthesis = this.db.prepare('DELETE FROM project_brief_syntheses WHERE conversation_id = ?');
    const intoTask = groupId !== null && this.getGroup(groupId)?.task !== undefined;
    const joined = this.db.prepare('UPDATE conversations SET task_joined_seq = ?, task_read_seq = ? WHERE id = ?');
    const newest = groupId !== null ? this.newestTaskSeq(groupId) : 0;
    const now = Date.now();
    for (const id of ids) {
      const was = from.get(id) as { group_id: string | null; task_since: number | null } | undefined;
      if (!was) continue;
      const changed = was.group_id !== groupId;
      if (!changed) {
        updateKeepOrder.run(groupId, id);
        continue;
      }
      if (was.group_id !== null) {
        unassign.run(was.group_id, id);
        clearSource.run(was.group_id, id);
        // Neither depends on the other any longer: one of them left the project.
        dropDepends.run(was.group_id, id, id);
        dropHeld.run(was.group_id, id);
        resolveWaits.run(now, was.group_id, id, id);
        dropOpening.run(id);
        dropBriefSynthesis.run(id);
        left.run(id);
        const cached = this.cache.get(id);
        if (cached) delete cached.taskRole;
      }
      if (sidebarMoveResetsSortOrder(changed)) updateResetOrder.run(groupId, id);
      else updateKeepOrder.run(groupId, id);
      if (intoTask) joined.run(newest, newest, id);
    }
  }

  /**
   * The next `pin_position` at the top of the Pinned section across both conversations and groups/projects:
   * strictly less than every existing pinned item's `pin_position`, or `0` when nothing is pinned yet.
   */
  private nextTopPinPosition(): number {
    const convMin = (
      this.db.prepare('SELECT MIN(pin_position) AS m FROM conversations WHERE pinned_at IS NOT NULL').get() as { m: number | null }
    ).m;
    const groupMin = (
      this.db.prepare('SELECT MIN(pin_position) AS m FROM conversation_groups WHERE pinned_at IS NOT NULL').get() as { m: number | null }
    ).m;
    const mins = [convMin, groupMin].filter((v): v is number => v !== null);
    return mins.length ? Math.min(...mins) - 1 : 0;
  }

  /**
   * The user pins a conversation to the top of the sidebar, or unpins it. Pinning one that is pinned
   * already keeps when it was pinned, and so its place among the pinned ones. Neither is activity: the
   * conversation keeps its `updatedAt`. Returns whether there was such a conversation.
   */
  setPinned(convId: string, pinned: boolean, now = Date.now()): boolean {
    if (this.deleted.has(convId)) return false;
    return transaction(this.db, () => {
      const row = this.db.prepare('SELECT pinned_at FROM conversations WHERE id = ?').get(convId) as
        { pinned_at: number | null } | undefined;
      if (!row) return false;
      const effect = sidebarPinEffect(row.pinned_at !== null, pinned);
      if (effect === 'prepend-top') {
        const pos = this.nextTopPinPosition();
        this.db.prepare('UPDATE conversations SET pinned_at = ?, pin_position = ? WHERE id = ?').run(now, pos, convId);
      } else if (effect === 'clear') {
        this.db.prepare('UPDATE conversations SET pinned_at = NULL, pin_position = NULL WHERE id = ?').run(convId);
      }
      return true;
    });
  }

  /**
   * The user pins a group or project to the top of the sidebar, or unpins it. Pinning one that is pinned
   * already keeps when it was pinned and its place among pinned items. Returns whether the group existed.
   */
  setGroupPinned(groupId: string, pinned: boolean, now = Date.now()): boolean {
    return transaction(this.db, () => {
      const row = this.db.prepare('SELECT pinned_at FROM conversation_groups WHERE id = ?').get(groupId) as
        { pinned_at: number | null } | undefined;
      if (!row) return false;
      const effect = sidebarPinEffect(row.pinned_at !== null, pinned);
      if (effect === 'prepend-top') {
        const pos = this.nextTopPinPosition();
        this.db.prepare('UPDATE conversation_groups SET pinned_at = ?, pin_position = ? WHERE id = ?').run(now, pos, groupId);
      } else if (effect === 'clear') {
        this.db.prepare('UPDATE conversation_groups SET pinned_at = NULL, pin_position = NULL WHERE id = ?').run(groupId);
      }
      return true;
    });
  }

  /**
   * Reorders either all projects (`kind === 'project'`) or all plain groups (`kind === 'group'`) via in-place
   * slot permutation: unknown ids or ids of the opposite kind are ignored, and concurrently added items keep their slots.
   */
  reorderGroups(kind: 'project' | 'group', ids: readonly string[]): void {
    transaction(this.db, () => {
      const rows = (
        kind === 'project'
          ? this.db
              .prepare(
                `SELECT id FROM conversation_groups
                 WHERE task_since IS NOT NULL
                 ORDER BY COALESCE(task_position, 2147483647), task_since DESC, id`,
              )
              .all()
          : this.db
              .prepare(
                `SELECT id FROM conversation_groups
                 WHERE task_since IS NULL
                 ORDER BY position, created_at, id`,
              )
              .all()
      ) as { id: string }[];
      const current = rows.map((r) => r.id);
      const present = new Set(current);
      const matched = new Set(ids.filter((id) => present.has(id)));
      if (matched.size < 2) return;
      const next = applyReorder(current, ids);
      const update =
        kind === 'project'
          ? this.db.prepare('UPDATE conversation_groups SET task_position = ? WHERE id = ?')
          : this.db.prepare('UPDATE conversation_groups SET position = ? WHERE id = ?');
      next.forEach((id, idx) => update.run(idx, id));
    });
  }

  /**
   * Reorders top-level conversation families within one sidebar section (`groupId`, or `null` for Chats).
   * Strictly ignores conversations belonging to other groups or missing ids (never crosses group/project boundaries)
   * and preserves each conversation's `updated_at`.
   */
  reorderConversations(groupId: string | null, ids: readonly string[]): void {
    transaction(this.db, () => {
      const rows = this.db.prepare('SELECT id, created_at, updated_at, group_id, sort_order, branch FROM conversations').all() as {
        id: string;
        created_at: number;
        updated_at: number;
        group_id: string | null;
        sort_order: number | null;
        branch: string | null;
      }[];
      const members = rows.map((r) => {
        const live = this.cache.get(r.id);
        const branch = live ? live.branch : branchOf(r.branch).branch;
        return {
          id: r.id,
          createdAt: r.created_at,
          updatedAt: live ? live.updatedAt : r.updated_at,
          groupId: r.group_id,
          sortOrder: r.sort_order ?? undefined,
          ...(branch && !branch.independent ? { fromId: branch.fromId, ...(branch.via ? { via: branch.via.map((v) => v.id) } : {}) } : {}),
        };
      });
      const fam = families(members);
      const byFamily = new Map<string, typeof members>();
      for (const m of members) {
        const key = fam.top.get(m.id)!;
        const list = byFamily.get(key);
        if (list) list.push(m);
        else byFamily.set(key, [m]);
      }
      const inScope: { key: string; sortOrder?: number; latestUpdatedAt: number; memberIds: string[] }[] = [];
      for (const [key, list] of byFamily) {
        const ordered = byAge(list);
        const effectiveGroup = ordered[0]!.groupId;
        if (effectiveGroup !== groupId) continue;
        const sortOrder = ordered.find((m) => m.sortOrder !== undefined)?.sortOrder;
        const latestUpdatedAt = Math.max(...list.map((m) => m.updatedAt));
        inScope.push({ key, sortOrder, latestUpdatedAt, memberIds: list.map((m) => m.id) });
      }
      inScope.sort(compareConversationFamilies);
      const currentKeys = inScope.map((f) => f.key);
      const present = new Set(currentKeys);
      const requestedKeys: string[] = [];
      for (const id of ids) {
        const key = fam.top.get(id);
        if (key && present.has(key)) requestedKeys.push(key);
      }
      if (new Set(requestedKeys).size < 2) return;
      const nextKeys = applyReorder(currentKeys, requestedKeys);
      const membersByKey = new Map(inScope.map((f) => [f.key, f.memberIds]));
      const update = this.db.prepare('UPDATE conversations SET sort_order = ? WHERE id = ?');
      nextKeys.forEach((key, idx) => {
        for (const cid of membersByKey.get(key) ?? []) update.run(idx, cid);
      });
    });
  }

  /**
   * Reorders currently pinned items (conversations, groups, and projects together) in the Pinned section.
   * Strictly ignores any unpinned or nonexistent item (never pins an unpinned item) and preserves concurrent pins.
   */
  reorderPinned(items: readonly PinnedItemRef[]): void {
    transaction(this.db, () => {
      const convRows = this.db.prepare('SELECT id, pinned_at, pin_position FROM conversations WHERE pinned_at IS NOT NULL').all() as {
        id: string;
        pinned_at: number;
        pin_position: number | null;
      }[];
      const groupRows = this.db
        .prepare('SELECT id, pinned_at, pin_position FROM conversation_groups WHERE pinned_at IS NOT NULL')
        .all() as { id: string; pinned_at: number; pin_position: number | null }[];
      const entries = [
        ...convRows.map((r) => ({
          kind: 'conversation' as const,
          id: r.id,
          pinnedAt: r.pinned_at,
          ...(r.pin_position !== null ? { pinPosition: r.pin_position } : {}),
        })),
        ...groupRows.map((r) => ({
          kind: 'group' as const,
          id: r.id,
          pinnedAt: r.pinned_at,
          ...(r.pin_position !== null ? { pinPosition: r.pin_position } : {}),
        })),
      ].sort(comparePinnedEntries);
      const currentKeys = entries.map((e) => pinnedRefKey({ kind: e.kind, id: e.id }));
      const present = new Set(currentKeys);
      const requestedKeys = items.map(pinnedRefKey);
      const matched = new Set(requestedKeys.filter((k) => present.has(k)));
      if (matched.size < 2) return;
      const nextKeys = applyReorder(currentKeys, requestedKeys);
      const updateConv = this.db.prepare('UPDATE conversations SET pin_position = ? WHERE id = ?');
      const updateGroup = this.db.prepare('UPDATE conversation_groups SET pin_position = ? WHERE id = ?');
      nextKeys.forEach((key, idx) => {
        const ref = parsePinnedRefKey(key);
        if (!ref) return;
        if (ref.kind === 'conversation') updateConv.run(idx, ref.id);
        else updateGroup.run(idx, ref.id);
      });
    });
  }

  /**
   * A new branch goes into its family's group, as the user's choice (so the lead agent does not sort it),
   * and so a branch of a task group's thread is a thread of it too (the branch dialog says so first). A new
   * topic (`topic`: no family of the one it came from) never joins a task group by itself: Other then.
   */
  placeBranch(convId: string, groupFrom = convId, topic = false): void {
    const found = this.familyGroupOf(groupFrom);
    const groupId = topic && found && this.getGroup(found)?.task ? null : found;
    transaction(this.db, () => {
      this.relocate([convId], groupId);
      if (!topic) {
        const famOrder = this.family(groupFrom)
          .map(
            (id) =>
              (this.db.prepare('SELECT sort_order FROM conversations WHERE id = ?').get(id) as { sort_order: number | null } | undefined)
                ?.sort_order,
          )
          .find((o): o is number => o !== null && o !== undefined);
        if (famOrder !== undefined) {
          this.db.prepare('UPDATE conversations SET sort_order = ? WHERE id = ?').run(famOrder, convId);
        }
      }
    });
  }

  /**
   * The lead agent sorted a conversation by its first message: it goes into `groupId` (`null`: stays
   * in the default group) unless it was sorted already — the user may have moved it meanwhile — or
   * the group is gone, or is a task group (only the user puts a thread in a task). Returns whether it moved.
   */
  sortIntoGroup(convId: string, groupId: string | null): boolean {
    if (this.deleted.has(convId)) return false;
    const resetOrder = sidebarMoveResetsSortOrder(groupId !== null);
    const sort = this.db.prepare(
      resetOrder
        ? `UPDATE conversations SET group_id = ?, group_source = 'auto', sort_order = NULL
           WHERE id = ? AND group_source IS NULL
             AND (? IS NULL OR EXISTS (SELECT 1 FROM conversation_groups WHERE id = ? AND task_since IS NULL))`
        : `UPDATE conversations SET group_id = ?, group_source = 'auto'
           WHERE id = ? AND group_source IS NULL
             AND (? IS NULL OR EXISTS (SELECT 1 FROM conversation_groups WHERE id = ? AND task_since IS NULL))`,
    );
    const along = this.db.prepare(
      resetOrder
        ? 'UPDATE conversations SET group_id = ?, sort_order = NULL WHERE id = ?'
        : 'UPDATE conversations SET group_id = ? WHERE id = ?',
    );
    const others = this.family(convId).filter((id) => id !== convId);
    return transaction(this.db, () => {
      if (!sort.run(groupId, convId, groupId, groupId).changes) return false;
      // A branch made while it was being sorted goes along (it keeps being the user's choice).
      for (const id of others) along.run(groupId, id);
      return true;
    });
  }

  /** The conversation was put in a group already (or left in "Other" on purpose), by the user or the lead agent. */
  isSorted(convId: string): boolean {
    const row = this.db.prepare('SELECT group_source FROM conversations WHERE id = ?').get(convId) as
      { group_source: string | null } | undefined;
    return Boolean(row?.group_source);
  }

  /** Titles of a group's most recent conversations (shown to the lead agent as examples of what is in it). */
  groupTitles(groupId: string, limit: number): string[] {
    return (
      this.db.prepare('SELECT title FROM conversations WHERE group_id = ? ORDER BY updated_at DESC LIMIT ?').all(groupId, limit) as {
        title: string;
      }[]
    ).map((r) => r.title);
  }

  /**
   * One conversation for each family of branched conversations (its oldest, which the family moves
   * with), the most recently used family first, at most `limit`: its title as it is now and its group
   * (`null`: "Other"). What the lead agent reads to suggest how to organize the sidebar's groups.
   */
  familyHeads(limit: number): { id: string; title: string; groupId: string | null }[] {
    const rows = this.db.prepare('SELECT id, title, created_at, updated_at, group_id, branch FROM conversations').all() as (Pick<
      ConversationRow,
      'id' | 'title' | 'created_at' | 'updated_at' | 'branch'
    > & { group_id: string | null })[];
    const live = rows.filter((r) => !this.deleted.has(r.id));
    const members = this.familyMembers().filter((m) => !this.deleted.has(m.id));
    const { top } = families(members);
    const byFamily = new Map<string, { head: (typeof live)[number]; latest: number }>();
    for (const r of byAge(live.map((r) => ({ ...r, createdAt: r.created_at })))) {
      const key = top.get(r.id) ?? r.id;
      const updated = this.cache.get(r.id)?.updatedAt ?? r.updated_at;
      const seen = byFamily.get(key);
      if (!seen) byFamily.set(key, { head: r, latest: updated });
      else seen.latest = Math.max(seen.latest, updated);
    }
    return [...byFamily.values()]
      .sort((a, b) => b.latest - a.latest)
      .slice(0, limit)
      .map(({ head }) => ({ id: head.id, title: this.cache.get(head.id)?.title ?? head.title, groupId: head.group_id }));
  }

  /**
   * The suggestions the user took for the sidebar's groups, all at once: the new groups made (each
   * after the others), the renamed ones renamed, and each conversation moved with its family, as the
   * user's choice. Checked by the caller (`checkReorganize()` in `grouping.ts`), with each new group's id.
   */
  reorganize(input: { create: ConversationGroup[]; rename: ConversationGroup[]; move: { convId: string; to: string | null }[] }): void {
    const create = this.db.prepare(
      `INSERT INTO conversation_groups (id, name, position, created_at)
       VALUES (?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM conversation_groups), ?)`,
    );
    const rename = this.db.prepare('UPDATE conversation_groups SET name = ? WHERE id = ?');
    const moved = input.move.map((m) => ({ to: m.to, ids: this.family(m.convId) }));
    const now = Date.now();
    transaction(this.db, () => {
      for (const g of input.create) create.run(g.id, g.name, now);
      for (const g of input.rename) rename.run(g.name, g.id);
      for (const f of moved) this.relocate(f.ids, f.to);
    });
  }

  // Task groups ----------------------------------------------------------------------

  /**
   * Makes a group a task group (`on`), keeping when it first became one, or a plain group again, which
   * deletes its cards and messages and takes its conversations out of the task (their purposes cleared);
   * its goal, default permission and default lead review are kept (`keptGoal`, `keptPermission`,
   * `keptLeadReview`). Its conversations, as threads of the task, get only the messages sent from now on.
   * `goal`: a new goal; none given keeps the one it had (the route refuses a task group without one).
   * `options.permission`: default file permission for new tasks; `options.leadReview`: default lead review
   * for new tasks; `options.review`: how its tasks go on once one finishes; `options.start`: how it was set
   * to start; each omitted keeps the one it had. Returns whether there was such a group.
   */
  setTaskGroup(
    id: string,
    on: boolean,
    goal?: string,
    now = Date.now(),
    options: {
      root?: string;
      extraRoots?: readonly string[];
      permission?: PermissionLevel;
      leadReview?: boolean;
      techDepth?: TechDepth | null;
      review?: TaskReview;
      start?: ProjectStart;
      budget?: BudgetLimit | null;
      attachments?: AttachmentData[];
      /** Optional lossless requirements brief (`project-brief.md`); non-empty upserts it, empty string removes it, preserving other attachments. */
      brief?: string;
      /** When true, clears any `project_goal_review` trigger flag atomically because the caller handles post-save planning or explicitly skipped review. */
      skipAdjustmentReview?: boolean;
    } = {},
  ): boolean {
    return transaction(this.db, () => {
      const was = this.getGroup(id);
      if (!was) return false;
      if (on && !was.task && !goal) goal = undefined;
      if (!on) {
        // A plain group again: its board's cards and its messages are deleted, and its chats leave the task
        // (what each handled cleared), as when it is deleted; its goal is kept, for the dialog to offer.
        this.db.prepare('DELETE FROM project_attachments WHERE group_id = ?').run(id);
        this.db.prepare('DELETE FROM project_adjustments WHERE group_id = ?').run(id);
        this.db.prepare('DELETE FROM project_brief_syntheses WHERE group_id = ?').run(id);
        this.db.prepare('DELETE FROM project_ask_messages WHERE group_id = ?').run(id);
        this.db.prepare('DELETE FROM project_ask_threads WHERE group_id = ?').run(id);
        this.db.prepare('DELETE FROM notifications WHERE group_id = ?').run(id);
        this.db.prepare('DELETE FROM task_cards WHERE group_id = ?').run(id);
        this.db.prepare('DELETE FROM task_messages WHERE group_id = ?').run(id);
        this.db.prepare('DELETE FROM task_dependencies WHERE group_id = ?').run(id);
        this.db.prepare('DELETE FROM task_openings WHERE group_id = ?').run(id);
        this.db.prepare('DELETE FROM project_links WHERE from_group_id = ? OR to_group_id = ?').run(id, id);
        this.db.prepare('DELETE FROM project_relays WHERE from_group_id = ? OR to_group_id = ?').run(id, id);
        const memberIds = (this.db.prepare('SELECT id FROM conversations WHERE group_id = ?').all(id) as { id: string }[]).map((r) => r.id);
        this.db.prepare(`UPDATE conversations SET ${LEFT_TASK} WHERE group_id = ?`).run(id);
        for (const cid of memberIds) {
          const cached = this.cache.get(cid);
          if (cached) delete cached.taskRole;
        }
        const nextPlainPos =
          ((
            this.db.prepare('SELECT MAX(position) AS m FROM conversation_groups WHERE task_since IS NULL AND id != ?').get(id) as {
              m: number | null;
            }
          ).m ?? -1) + 1;
        this.db
          .prepare(
            'UPDATE conversation_groups SET task_since = NULL, task_position = NULL, task_updated_at = NULL, task_plan = NULL, position = ? WHERE id = ?',
          )
          .run(nextPlainPos, id);
        return true;
      }
      const nextTaskPos = was.task
        ? null
        : (() => {
            const minTaskPos = (
              this.db.prepare('SELECT MIN(task_position) AS m FROM conversation_groups WHERE task_since IS NOT NULL').get() as {
                m: number | null;
              }
            ).m;
            return minTaskPos !== null ? minTaskPos - 1 : 0;
          })();
      this.db
        .prepare(
          'UPDATE conversation_groups SET task_since = COALESCE(task_since, ?), task_position = COALESCE(task_position, ?), task_updated_at = COALESCE(task_updated_at, ?), task_goal = COALESCE(?, task_goal) WHERE id = ?',
        )
        .run(now, nextTaskPos, now, nul(goal), id);
      if (options.skipAdjustmentReview) {
        this.db.prepare('UPDATE project_adjustments SET review_goal = 0 WHERE group_id = ?').run(id);
      }
      if (options.attachments !== undefined) {
        const files = identifiedFiles(id, options.attachments);
        const saved = this.storedFileList('project', id);
        const ids = [...files.keys()];
        if (saved.length !== ids.length || saved.some((f, i) => f.id !== ids[i])) {
          this.db.prepare('DELETE FROM project_attachments WHERE group_id = ?').run(id);
          this.addStoredFiles('project', id, files);
          this.db.prepare('UPDATE conversation_groups SET task_updated_at = MAX(task_updated_at, ?) WHERE id = ?').run(now, id);
        }
      }
      if (options.brief !== undefined) {
        this.writeProjectBrief(id, options.brief, now);
      }
      if (options.root) this.setTaskRoot(id, options.root);
      if (options.extraRoots !== undefined) this.setTaskExtraRoots(id, options.extraRoots);
      if (options.permission !== undefined) {
        this.db.prepare('UPDATE conversation_groups SET task_permission = ? WHERE id = ?').run(options.permission, id);
      }
      if (options.leadReview !== undefined) {
        this.db.prepare('UPDATE conversation_groups SET task_lead_review = ? WHERE id = ?').run(options.leadReview ? 1 : 0, id);
      }
      if (options.techDepth !== undefined) {
        this.db.prepare('UPDATE conversation_groups SET task_tech_depth = ? WHERE id = ?').run(options.techDepth, id);
      }
      if (options.review !== undefined) {
        this.db.prepare('UPDATE conversation_groups SET task_review = ? WHERE id = ?').run(options.review, id);
      }
      if (options.start !== undefined) {
        this.db.prepare('UPDATE conversation_groups SET task_start = ? WHERE id = ?').run(options.start, id);
      }
      if (options.budget !== undefined) {
        this.db
          .prepare('UPDATE conversation_groups SET task_budget = ? WHERE id = ?')
          .run(options.budget ? JSON.stringify(options.budget) : null, id);
      }
      if (!was.task) {
        const newest = this.newestTaskSeq(id);
        this.db.prepare('UPDATE conversations SET task_joined_seq = ?, task_read_seq = ? WHERE group_id = ?').run(newest, newest, id);
      }
      return true;
    });
  }

  /** Upserts or removes the saved requirements brief (`project-brief.md`), preserving other goal attachments. */
  private writeProjectBrief(id: string, brief: string, now: number): void {
    const trimmedBrief = brief.trim();
    this.db
      .prepare('DELETE FROM project_attachments WHERE group_id = ? AND folder IS NULL AND name = ? AND mime_type != ?')
      .run(id, PROJECT_BRIEF_FILENAME, FOLDER_MIME_TYPE);
    if (trimmedBrief) {
      const briefFile: AttachmentData = {
        name: PROJECT_BRIEF_FILENAME,
        mimeType: 'text/markdown',
        bytes: Buffer.from(trimmedBrief + '\n', 'utf8'),
      };
      this.addStoredFiles('project', id, identifiedFiles(id, [briefFile]));
      const files = this.storedFileList('project', id);
      const userFiles = files.filter((f) => !(f.name === PROJECT_BRIEF_FILENAME && f.mimeType !== FOLDER_MIME_TYPE));
      if (userFiles.length > ATTACHMENT_LIMITS.maxFiles) throw new HttpError(400, t().tooManyAttachments(ATTACHMENT_LIMITS.maxFiles));
      if (files.reduce((n, f) => n + f.size, 0) > ATTACHMENT_LIMITS.maxTotalBytes) {
        throw new HttpError(413, t().attachmentsTooLarge(ATTACHMENT_LIMITS.maxTotalBytes));
      }
    }
    this.db.prepare('UPDATE conversation_groups SET task_updated_at = MAX(task_updated_at, ?) WHERE id = ?').run(now, id);
  }

  /** A project's folder, set once (docs/architecture.md, "Project folders"). */
  setTaskRoot(id: string, root: string): void {
    this.db.prepare('UPDATE conversation_groups SET task_root = ? WHERE id = ?').run(root, id);
  }

  /** A project's extra folders (`task_extra_roots`), stored as a JSON array (NULL when empty). */
  setTaskExtraRoots(id: string, extraRoots: readonly string[]): void {
    this.db
      .prepare('UPDATE conversation_groups SET task_extra_roots = ? WHERE id = ?')
      .run(extraRoots.length ? JSON.stringify(extraRoots) : null, id);
  }

  /** Reserve the selected chats and save their ids as one transaction, before any opening message. */
  createPlanChats(groupId: string, chats: Conversation[], plan: StoredProjectPlan, maxDepends: number = TASK_LIMITS.dependsOn): void {
    transaction(this.db, () => {
      // Another tab may have accepted an adjustment adding this task since the initial proposal.
      const existing = new Set(this.taskThreads(groupId).map((thread) => projectTitleKey(thread.title)));
      const duplicate = chats.find((chat) => existing.has(projectTitleKey(chat.title)));
      if (duplicate) throw new HttpError(409, t().projectPlanTitleTaken(duplicate.title));
      this.insertPlannedChats(groupId, chats, plan.threads!, maxDepends);
      this.setTaskPlan(groupId, plan);
    });
    for (const chat of chats) this.cache.set(chat.id, chat);
    this.evictIdleCache(new Set(chats.map((c) => c.id)));
  }

  private insertPlannedChats(
    groupId: string,
    chats: Conversation[],
    threads: readonly PlannedThread[],
    maxDepends: number = TASK_LIMITS.dependsOn,
  ): void {
    for (const [index, chat] of chats.entries()) {
      this.insertConversation(chat);
      this.relocate([chat.id], groupId);
      const purpose = threads[index]!.purpose;
      if (purpose) this.setTaskPurpose(chat.id, purpose, 'agent');
    }
    // What each new chat depends on, by title: the other new ones first, then the project's execution tasks
    // (never discovery chats, which never enter task-review or release downstream openings). The new chats
    // depend on others, and nothing yet on them, so only a loop among them could form: `keptDepends()` breaks it.
    const byTitle = new Map(
      this.taskThreads(groupId)
        .filter((thread) => thread.role !== 'discovery')
        .map((thread) => [projectTitleKey(thread.title), thread.id]),
    );
    for (const chat of chats) byTitle.set(projectTitleKey(chat.title), chat.id);
    const kept = keptDepends(
      chats.map((chat, index) => ({ key: chat.id, dependsOn: threads[index]!.dependsOn ?? [] })),
      (title) => byTitle.get(projectTitleKey(title)),
      maxDepends,
    );
    for (const [index, chat] of chats.entries()) {
      const titles = kept[index]!;
      if (titles.length)
        this.replaceTaskDepends(
          chat.id,
          groupId,
          titles.map((title) => byTitle.get(projectTitleKey(title))!),
        );
    }
  }

  /** Bounded, redacted recent message excerpts for existing project threads, for lead planning and reviews. */
  threadExcerpts(threadIds: readonly string[]): Record<string, ThreadExcerptMessage[]> {
    const out: Record<string, ThreadExcerptMessage[]> = {};
    let total = 0;
    for (const id of threadIds.slice(-40)) {
      if (total >= THREAD_EXCERPT_LIMITS.totalChars) break;
      const conv = this.get(id);
      if (!conv?.messages.length) continue;
      const recent = threadExcerpt(conv.messages);
      if (!recent.length) continue;
      const kept: ThreadExcerptMessage[] = [];
      let hitBudget = false;
      for (let i = recent.length - 1; i >= 0; i--) {
        const entry = recent[i]!;
        const len = [...entry.text].length;
        if (total + len > THREAD_EXCERPT_LIMITS.totalChars) {
          hitBudget = true;
          break;
        }
        kept.unshift(entry);
        total += len;
      }
      if (kept.length) out[id] = kept;
      if (hitBudget) break;
    }
    return out;
  }

  /**
   * Cache-friendly recent message excerpts for global Ask-the-Lead snapshots: reads already-cached
   * conversations directly and queries only the newest user/agent text parts from SQLite for cold
   * conversations, so scanning highlights never hydrates full `Conversation` objects or evicts hot
   * chats from `this.cache`.
   */
  workspaceExcerpts(threadIds: readonly string[]): Record<string, ThreadExcerptMessage[]> {
    const out: Record<string, ThreadExcerptMessage[]> = {};
    let total = 0;
    const recentMsgStmt = this.stmt(
      `SELECT id, author_kind
       FROM messages
       WHERE conversation_id = ?
         AND (
           (author_kind = 'user' AND task_wake IS NULL AND auto_fix IS NULL AND NOT (COALESCE(event, 0) = 1 AND COALESCE(event_source, '') = 'job'))
           OR (author_kind = 'agent' AND status = 'done')
         )
       ORDER BY seq DESC
       LIMIT 12`,
    );
    const textPartsStmt = this.stmt(
      `SELECT text FROM message_parts WHERE message_id = ? AND type = 'text' AND text IS NOT NULL ORDER BY idx ASC`,
    );
    for (const id of threadIds.slice(0, 40)) {
      if (total >= THREAD_EXCERPT_LIMITS.totalChars) break;
      if (this.deleted.has(id)) continue;
      const cached = this.cache.get(id);
      let recent: ThreadExcerptMessage[];
      if (cached) {
        recent = cached.messages.length ? threadExcerpt(cached.messages) : [];
      } else {
        const rows = recentMsgStmt.all(id) as { id: string; author_kind: string }[];
        const picked: ThreadExcerptMessage[] = [];
        let used = 0;
        for (const row of rows) {
          if (picked.length >= THREAD_EXCERPT_LIMITS.messages) break;
          const parts = textPartsStmt.all(row.id) as { text: string }[];
          const raw = parts
            .map((p) => p.text)
            .join('\n')
            .replace(/\s+/g, ' ')
            .trim();
          if (!raw) continue;
          const clean = redactSecrets(raw);
          const chars = [...clean];
          const truncated = chars.length > THREAD_EXCERPT_LIMITS.messageChars;
          const text = truncated ? chars.slice(0, THREAD_EXCERPT_LIMITS.messageChars).join('') + '…' : clean;
          const textLen = truncated ? THREAD_EXCERPT_LIMITS.messageChars + 1 : chars.length;
          if (picked.length > 0 && used + textLen > THREAD_EXCERPT_LIMITS.threadChars) break;
          picked.unshift({ from: row.author_kind === 'user' ? 'user' : 'team', text });
          used += textLen;
          if (used >= THREAD_EXCERPT_LIMITS.threadChars) break;
        }
        recent = picked;
      }
      if (!recent.length) continue;
      const kept: ThreadExcerptMessage[] = [];
      let hitBudget = false;
      for (let i = recent.length - 1; i >= 0; i--) {
        const entry = recent[i]!;
        const len = [...entry.text].length;
        if (total + len > THREAD_EXCERPT_LIMITS.totalChars) {
          hitBudget = true;
          break;
        }
        kept.unshift(entry);
        total += len;
      }
      if (kept.length) out[id] = kept;
      if (hitBudget) break;
    }
    return out;
  }

  /**
   * Batched lightweight board statistics for up to N projects in 3 SQL queries (card counts by
   * status, unhandled user-directed project messages, and whether an adjustment proposal is pending),
   * avoiding `taskBoard()`'s per-project hydration and budget usage flushes.
   */
  workspaceProjectStats(groupIds: readonly string[]): Record<
    string,
    {
      todo: number;
      doing: number;
      blocked: number;
      done: number;
      pendingUserMessages?: number;
      hasAdjustmentProposal?: boolean;
    }
  > {
    const ids = [...new Set(groupIds)].slice(0, 20);
    if (!ids.length) return {};
    const out: Record<
      string,
      {
        todo: number;
        doing: number;
        blocked: number;
        done: number;
        pendingUserMessages?: number;
        hasAdjustmentProposal?: boolean;
      }
    > = {};
    for (const id of ids) out[id] = { todo: 0, doing: 0, blocked: 0, done: 0 };
    const placeholders = ids.map(() => '?').join(',');

    const cardRows = this.stmt(
      `SELECT group_id, status, COUNT(*) AS n FROM task_cards WHERE group_id IN (${placeholders}) GROUP BY group_id, status`,
    ).all(...ids) as { group_id: string; status: string; n: number }[];
    for (const row of cardRows) {
      const entry = out[row.group_id];
      if (!entry) continue;
      const n = Number(row.n) || 0;
      if (row.status === 'todo') entry.todo = n;
      else if (row.status === 'doing') entry.doing = n;
      else if (row.status === 'blocked') entry.blocked = n;
      else if (row.status === 'done') entry.done = n;
    }

    const msgRows = this.stmt(
      `SELECT group_id, COUNT(*) AS n FROM task_messages WHERE group_id IN (${placeholders}) AND to_user = 1 AND handled_at IS NULL GROUP BY group_id`,
    ).all(...ids) as { group_id: string; n: number }[];
    for (const row of msgRows) {
      const entry = out[row.group_id];
      const n = Number(row.n) || 0;
      if (entry && n > 0) entry.pendingUserMessages = n;
    }

    const adjRows = this.stmt(
      `SELECT group_id, plan FROM project_adjustments WHERE group_id IN (${placeholders}) AND plan IS NOT NULL`,
    ).all(...ids) as { group_id: string; plan: string }[];
    for (const row of adjRows) {
      const entry = out[row.group_id];
      if (!entry) continue;
      const stored = parseJson<StoredAdjustmentPlan | undefined>(row.plan, undefined);
      if (stored && !stored.launch?.complete && stored.state === 'proposed') {
        entry.hasAdjustmentProposal = true;
      }
    }

    return out;
  }

  /**
   * Bounded read-only drill-down details (brief, top Kanban cards, unhandled user messages, recent
   * project messages, and adjustment proposal reasons) for at most 2 question-matched projects so
   * multi-turn follow-up questions like "Tell me details about Project X" get rich context without
   * calling `taskBoard()` or hydrating cold conversations into `this.cache`.
   */
  workspaceProjectDetails(groupIds: readonly string[]): Record<
    string,
    {
      brief?: string;
      cards: { title: string; status: string; notes?: string }[];
      pendingMessages: { from: string; text: string }[];
      recentMessages: { from: string; to: string; text: string }[];
      adjustmentSummary?: string[];
    }
  > {
    const ids = [...new Set(groupIds)].slice(0, 2);
    if (!ids.length) return {};
    const cardsStmt = this.stmt(
      `SELECT title, status, notes
       FROM task_cards
       WHERE group_id = ?
       ORDER BY CASE status WHEN 'blocked' THEN 0 WHEN 'doing' THEN 1 WHEN 'todo' THEN 2 ELSE 3 END, position, created_at
       LIMIT 12`,
    );
    const pendingStmt = this.stmt(
      `SELECT from_name, from_title, text
       FROM task_messages
       WHERE group_id = ? AND to_user = 1 AND handled_at IS NULL
       ORDER BY seq DESC
       LIMIT 4`,
    );
    const recentStmt = this.stmt(
      `SELECT from_name, from_title, to_title, to_user, text
       FROM task_messages
       WHERE group_id = ? AND held IS NULL
       ORDER BY seq DESC
       LIMIT 4`,
    );
    const adjStmt = this.stmt(`SELECT plan FROM project_adjustments WHERE group_id = ? AND plan IS NOT NULL`);

    const out: Record<
      string,
      {
        brief?: string;
        cards: { title: string; status: string; notes?: string }[];
        pendingMessages: { from: string; text: string }[];
        recentMessages: { from: string; to: string; text: string }[];
        adjustmentSummary?: string[];
      }
    > = {};

    for (const id of ids) {
      const brief = this.projectBriefText(id);
      const cardRows = cardsStmt.all(id) as { title: string; status: string; notes: string | null }[];
      const cards = cardRows.map((r) => ({
        title: r.title,
        status: r.status,
        ...(r.notes?.trim() ? { notes: r.notes.trim() } : {}),
      }));
      const pendingRows = pendingStmt.all(id) as { from_name: string | null; from_title: string | null; text: string }[];
      const pendingMessages = pendingRows.reverse().map((r) => ({
        from: r.from_title || r.from_name || 'agent',
        text: r.text,
      }));
      const recentRows = recentStmt.all(id) as {
        from_name: string | null;
        from_title: string | null;
        to_title: string | null;
        to_user: number;
        text: string;
      }[];
      const recentMessages = recentRows.reverse().map((r) => ({
        from: r.from_title || r.from_name || 'user',
        to: r.to_user ? 'user' : r.to_title || 'project',
        text: r.text,
      }));
      const adjRow = adjStmt.get(id) as { plan: string } | undefined;
      let adjustmentSummary: string[] | undefined;
      if (adjRow?.plan) {
        const stored = parseJson<StoredAdjustmentPlan | undefined>(adjRow.plan, undefined);
        if (stored && !stored.launch?.complete && stored.state === 'proposed' && stored.items?.length) {
          adjustmentSummary = stored.items.slice(0, 4).map((it) => `${it.kind}: ${it.reason}`);
        }
      }
      out[id] = {
        ...(brief ? { brief } : {}),
        cards,
        pendingMessages,
        recentMessages,
        ...(adjustmentSummary?.length ? { adjustmentSummary } : {}),
      };
    }

    return out;
  }

  /** Highest unread named incoming agent message `seq` per target thread in `groupId`. */
  unreadAgentWakeSeqByThread(groupId: string): Record<string, number> {
    const rows = this.db
      .prepare(
        `SELECT m.to_conversation_id AS id, MAX(m.seq) AS maxSeq
         FROM task_messages m
         JOIN conversations c ON c.id = m.to_conversation_id AND c.group_id = m.group_id
         WHERE m.group_id = ?
           AND m.to_user = 0
           AND m.to_lead = 0
           AND m.held IS NULL
           AND m.from_conversation_id IS NOT NULL
           AND m.seq > COALESCE(c.task_read_seq, 0)
         GROUP BY m.to_conversation_id`,
      )
      .all(groupId) as { id: string; maxSeq: number }[];
    return Object.fromEntries(rows.filter((r) => !this.deleted.has(r.id)).map((r) => [r.id, r.maxSeq]));
  }

  /** Whether `groupId` has any unhandled user-directed project messages (`to_user = 1 AND handled_at IS NULL`). */
  hasPendingUserMessages(groupId: string): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM task_messages WHERE group_id = ? AND to_user = 1 AND handled_at IS NULL LIMIT 1').get(groupId),
    );
  }

  /** Whether any thread in `threads` has a pending schedule proposal waiting for the user on the board. */
  hasPendingScheduleProposals(threads: readonly TaskThread[]): boolean {
    return this.taskScheduleProposals(threads).length > 0;
  }

  /** The lead reviews recent board activity without loading the full user inbox, goal files or chat histories. */
  adjustmentBoard(id: string): AdjustmentBoard | undefined {
    const group = this.getGroup(id);
    if (!group?.task) return undefined;
    const threads = this.taskThreads(id);
    const threadIds = new Set(threads.map((th) => th.id));
    const openReplyWaits: { from: string; to: string }[] = [];
    for (const [from, targets] of this.openReplyWaitGraph(id, false)) {
      for (const to of targets) openReplyWaits.push({ from, to });
    }
    const summaries = this.threadRuntimeSummaries(threads.map((th) => th.id));
    const handedBackThreads: string[] = [];
    for (const th of threads) {
      if (summaries.get(th.id)?.handedBack) handedBackThreads.push(th.id);
    }
    const unreadAgentWakeSeq = this.unreadAgentWakeSeqByThread(id);
    const brief = this.projectBriefText(id);
    const linkedProjects = this.linkedProjectSummaries(id);
    return {
      groupId: id,
      name: group.name,
      goal: group.task.goal,
      ...(brief ? { brief } : {}),
      since: group.task.since,
      cards: this.taskCards(id, threadIds),
      threads,
      messages: this.taskMessages(id, ADJUSTMENT_MESSAGES),
      links: this.taskLinks(id, threads),
      ...(openReplyWaits.length ? { openReplyWaits } : {}),
      ...(handedBackThreads.length ? { handedBackThreads } : {}),
      ...(Object.keys(unreadAgentWakeSeq).length ? { unreadAgentWakeSeq } : {}),
      ...(linkedProjects.length ? { linkedProjects } : {}),
    };
  }

  storedAdjustments(id: string): StoredAdjustmentPlan | undefined {
    const row = this.db.prepare('SELECT plan FROM project_adjustments WHERE group_id = ?').get(id);
    return typeof row?.plan === 'string' ? parseJson<StoredAdjustmentPlan | undefined>(row.plan, undefined) : undefined;
  }

  adjustmentReviewedAt(id: string): number {
    return Number(this.db.prepare('SELECT reviewed_at FROM project_adjustments WHERE group_id = ?').get(id)?.reviewed_at ?? 0);
  }

  /** Outstanding edits to an active project's goal, including while a previously accepted batch is opening. */
  pendingGoalReviews(): string[] {
    return this.db
      .prepare('SELECT group_id FROM project_adjustments WHERE review_goal = 1')
      .all()
      .map((row) => String(row.group_id));
  }

  goalReviewPending(id: string): boolean {
    return this.db.prepare('SELECT review_goal FROM project_adjustments WHERE group_id = ?').get(id)?.review_goal === 1;
  }

  acceptedAdjustments(id: string): AdjustmentAcceptance | undefined {
    const value = this.db.prepare('SELECT last_acceptance FROM project_adjustments WHERE group_id = ?').get(id)?.last_acceptance;
    return typeof value === 'string' ? parseJson<AdjustmentAcceptance | undefined>(value, undefined) : undefined;
  }

  setAdjustments(id: string, plan: StoredAdjustmentPlan | null, consumeGoal = false): void {
    const accepted: AdjustmentAcceptance | undefined = plan?.launch?.complete
      ? { version: plan.version, selected: plan.launch.selected, ids: plan.launch.ids }
      : undefined;
    this.db
      .prepare(
        `INSERT INTO project_adjustments(group_id,reviewed_at,plan,last_acceptance) VALUES(?,?,?,?)
      ON CONFLICT(group_id) DO UPDATE SET reviewed_at = excluded.reviewed_at, plan = excluded.plan,
      review_goal = CASE WHEN ? THEN 0 ELSE review_goal END,
      last_acceptance = COALESCE(excluded.last_acceptance, last_acceptance)`,
      )
      .run(id, Date.now(), plan ? JSON.stringify(plan) : null, accepted ? JSON.stringify(accepted) : null, Number(consumeGoal));
  }

  /** The public adjustment plan of an active project (lightweight lookup without loading the full board). */
  adjustmentPlan(id: string): ProjectAdjustmentPlan | undefined {
    return this.getGroup(id)?.task ? this.publicAdjustments(id) : undefined;
  }

  private publicAdjustments(id: string): ProjectAdjustmentPlan | undefined {
    const stored = this.storedAdjustments(id);
    if (!stored || stored.launch?.complete) return undefined;
    const {
      targets,
      launch,
      remaining: _rem,
      promptRequest: _pr,
      automatic: _auto,
      forceProposed: _fp,
      crossProjectRelayId: _cpr,
      crossProjectThreadId: _cpt,
      resumes: _res,
      lang: _lang,
      ...plan
    } = stored;
    return launch ? { ...plan, retryIds: launch.selected } : plan;
  }

  /** Validate every selection against the same board before making any change. Commit its batch and receipt together. */
  reserveAdjustments(
    id: string,
    version: string,
    ids: readonly string[],
    chats: Conversation[],
    maxDepends: number = TASK_LIMITS.dependsOn,
  ): StoredAdjustmentPlan {
    const changed = () => new HttpError(409, t().projectPlanChanged);
    const saved = this.runTaskTx((pruned) => {
      const plan = this.storedAdjustments(id);
      const board = this.adjustmentBoard(id);
      if (!board || !plan?.items || plan.version !== version || plan.state !== 'proposed' || plan.launch) throw changed();
      const items = plan.items.filter((item) => ids.includes(item.id));
      if (!ids.length || items.length !== ids.length) throw changed();
      const stale = items.find((item) => adjustmentTarget(board, item) !== plan.targets?.[item.id]);
      if (stale) throw new HttpError(409, t().projectAdjustmentTargetChanged(stale.title), 'adjustment-target-changed');
      const additions = items.filter((item) => item.kind === 'add');
      if (additions.length !== chats.length) throw changed();
      const now = Date.now();
      let appliedGoal = false;
      for (const item of items) {
        if (item.kind === 'goal') {
          const nextGoal = item.goal.trim();
          if (!nextGoal || nextGoal.length > TASK_LIMITS.goalChars) throw changed();
          this.setTaskGoal(id, nextGoal);
          appliedGoal = true;
        }
        if (item.kind === 'brief') {
          const nextBrief = item.brief.trim();
          if (!nextBrief || nextBrief.length > PROJECT_BRIEF_LIMITS.briefChars) throw changed();
          this.writeProjectBrief(id, nextBrief, now);
        }
        if (item.kind === 'purpose') this.setTaskPurpose(item.threadId, item.purpose, 'user');
        if (item.kind === 'reopen') {
          const result = this.db
            .prepare(
              `UPDATE task_cards SET status = 'doing', updated_at = ?,
            position = (SELECT COALESCE(MAX(position), -1) + 1 FROM task_cards WHERE group_id = ?)
            WHERE group_id = ? AND id = ? AND status = 'done'`,
            )
            .run(now, id, id, item.cardId);
          if (!result.changes) throw changed();
        }
        if (item.kind === 'message') {
          const target = board.threads.find((th) => th.id === item.threadId);
          const isHandedBack = Boolean(board.handedBackThreads?.includes(item.threadId));
          const hasUnreadAgentWake = Boolean(board.unreadAgentWakeSeq?.[item.threadId]);
          if (
            !target ||
            !canTargetAdjustmentMessage(true, target.role === 'discovery', Boolean(target.held), isHandedBack, hasUnreadAgentWake)
          ) {
            throw changed();
          }
          // User explicitly selected and applied this nudge: recorded as a user-originated named board message.
          this.insertTaskMessageRow(id, { to: { threadId: target.id, title: target.title }, text: item.message }, now, pruned);
        }
      }
      this.insertPlannedChats(id, chats, additions, maxDepends);
      const next: StoredAdjustmentPlan = {
        ...plan,
        state: 'applying',
        error: undefined,
        launch: { selected: items.map((i) => i.id), ids: chats.map((c) => c.id) },
      };
      // Consume any `review_goal` flag fired by our own approved `goal` update in this transaction.
      this.setAdjustments(id, next, appliedGoal);
      return next;
    });
    for (const chat of chats) this.cache.set(chat.id, chat);
    this.evictIdleCache(new Set(chats.map((c) => c.id)));
    return saved;
  }

  /**
   * Atomically reserves and applies ONLY autonomously auto-applicable task adjustments (`canAutoApplyAdjustmentItem()`)
   * for a project running in `auto` task-review mode. Never writes the project goal or requirements brief, never
   * overwrites a user-owned task purpose (`by: 'agent'`), and records `message` nudges with lead-adjustment provenance
   * (`ADJUSTMENT_LEAD_SENDER` + project permission ceiling) rather than forging user-originated wakes.
   */
  reserveAutoAdjustments(
    id: string,
    version: string,
    ids: readonly string[],
    chats: Conversation[],
    maxDepends: number = TASK_LIMITS.dependsOn,
    leadPermission: Permission = 'read-only',
  ): StoredAdjustmentPlan {
    const changed = () => new HttpError(409, t().projectPlanChanged);
    const saved = this.runTaskTx((pruned) => {
      const group = this.getGroup(id);
      const plan = this.storedAdjustments(id);
      const board = this.adjustmentBoard(id);
      if (!group?.task || !board || !plan?.items || plan.version !== version || plan.state !== 'proposed' || plan.launch) {
        throw changed();
      }
      if (plan.forceProposed && !crossProjectRequestAutoApplies(group.task.review ?? 'auto')) throw changed();
      if (!shouldAutoApplyAdjustments(group.task.review, Boolean(plan.automatic), Boolean(plan.initial))) throw changed();
      const items = plan.items.filter((item) => ids.includes(item.id));
      if (!ids.length || items.length !== ids.length) throw changed();
      const stale = items.find((item) => adjustmentTarget(board, item) !== plan.targets?.[item.id]);
      if (stale) throw new HttpError(409, t().projectAdjustmentTargetChanged(stale.title), 'adjustment-target-changed');
      for (const item of items) {
        const purposeByUser = item.kind === 'purpose' && board.threads.find((th) => th.id === item.threadId)?.purposeBy === 'user';
        const relayIntent = item.kind === 'relay' ? item.intent : undefined;
        if (!canAutoApplyAdjustmentItem(item.kind, purposeByUser, relayIntent)) throw changed();
      }
      const additions = items.filter((item) => item.kind === 'add');
      if (additions.length !== chats.length) throw changed();
      const now = Date.now();
      for (const item of items) {
        if (item.kind === 'purpose') {
          if (!this.setTaskPurpose(item.threadId, item.purpose, 'agent')) throw changed();
        }
        if (item.kind === 'reopen') {
          const result = this.db
            .prepare(
              `UPDATE task_cards SET status = 'doing', updated_at = ?,
            position = (SELECT COALESCE(MAX(position), -1) + 1 FROM task_cards WHERE group_id = ?)
            WHERE group_id = ? AND id = ? AND status = 'done'`,
            )
            .run(now, id, id, item.cardId);
          if (!result.changes) throw changed();
        }
        if (item.kind === 'message') {
          const target = board.threads.find((th) => th.id === item.threadId);
          const isHandedBack = Boolean(board.handedBackThreads?.includes(item.threadId));
          const hasUnreadAgentWake = Boolean(board.unreadAgentWakeSeq?.[item.threadId]);
          if (
            !target ||
            !canTargetAdjustmentMessage(true, target.role === 'discovery', Boolean(target.held), isHandedBack, hasUnreadAgentWake)
          ) {
            throw changed();
          }
          // Recorded with lead-adjustment provenance (not user-originated) so wake caps, permission ceiling,
          // hand-back guards, and autonomous budget limits all remain enforced.
          this.insertTaskMessageRow(
            id,
            {
              from: { threadId: ADJUSTMENT_LEAD_SENDER, title: 'Lead member', name: 'Lead' },
              fromPermission: leadPermission,
              to: { threadId: target.id, title: target.title },
              text: item.message,
            },
            now,
            pruned,
          );
        }
      }
      this.insertPlannedChats(id, chats, additions, maxDepends);
      const remainingItems = plan.items.filter((item) => !ids.includes(item.id));
      const remainingTargets = remainingItems.length
        ? Object.fromEntries(remainingItems.map((item) => [item.id, plan.targets?.[item.id] ?? adjustmentTarget(board, item)]))
        : undefined;
      const next: StoredAdjustmentPlan = {
        ...plan,
        items,
        state: 'applying',
        error: undefined,
        launch: { selected: items.map((i) => i.id), ids: chats.map((c) => c.id) },
        ...(remainingItems.length && remainingTargets ? { remaining: { items: remainingItems, targets: remainingTargets } } : {}),
      };
      this.setAdjustments(id, next, false);
      return next;
    });
    for (const chat of chats) this.cache.set(chat.id, chat);
    this.evictIdleCache(new Set(chats.map((c) => c.id)));
    return saved;
  }

  /** The lead member's plan for a project's chats, while it is kept (`null` clears it). */
  setTaskPlan(id: string, plan: StoredProjectPlan | null): void {
    this.db.prepare('UPDATE conversation_groups SET task_plan = ? WHERE id = ?').run(plan ? JSON.stringify(plan) : null, id);
  }

  storedTaskPlan(id: string): StoredProjectPlan | undefined {
    const row = this.db.prepare('SELECT task_plan FROM conversation_groups WHERE id = ?').get(id) as
      { task_plan: string | null } | undefined;
    if (!row?.task_plan) return undefined;
    try {
      return JSON.parse(row.task_plan) as StoredProjectPlan;
    } catch {
      return undefined;
    }
  }

  taskPlan(id: string): ProjectPlan | undefined {
    const stored = this.storedTaskPlan(id);
    if (!stored || stored.launch?.complete) return undefined;
    const { launch, planRequest: _pr, resumes: _res, lang: _lang, ...plan } = stored;
    return launch && plan.state === 'proposed' ? { ...plan, retryStart: true } : plan;
  }

  /** Raw persisted brief synthesis record (including private restart-resume metadata). */
  storedBriefSynthesis(convId: string): StoredBriefSynthesis | undefined {
    const row = this.db.prepare('SELECT data FROM project_brief_syntheses WHERE conversation_id = ?').get(convId) as
      { data: string } | undefined;
    if (!row?.data) return undefined;
    try {
      return JSON.parse(row.data) as StoredBriefSynthesis;
    } catch {
      return undefined;
    }
  }

  /** Persisted background project brief synthesis for a discovery chat, when present. */
  briefSynthesis(convId: string): ProjectBriefSynthesis | undefined {
    const stored = this.storedBriefSynthesis(convId);
    if (!stored) return undefined;
    const { resumes: _res, lang: _lang, ...pub } = stored;
    return pub;
  }

  /** Persists or clears (`null`) a discovery chat's background project brief synthesis. */
  setBriefSynthesis(convId: string, synthesis: StoredBriefSynthesis | null): void {
    if (!synthesis) {
      this.db.prepare('DELETE FROM project_brief_syntheses WHERE conversation_id = ?').run(convId);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO project_brief_syntheses (conversation_id, group_id, data) VALUES (?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET group_id = excluded.group_id, data = excluded.data`,
      )
      .run(convId, synthesis.groupId, JSON.stringify(synthesis));
  }

  /** Lists persisted read-only `'synthesizing'` brief syntheses left behind by a server stop/crash. */
  interruptedBriefSyntheses(): StoredBriefSynthesis[] {
    const rows = this.db.prepare('SELECT data FROM project_brief_syntheses').all() as { data: string }[];
    const out: StoredBriefSynthesis[] = [];
    for (const row of rows) {
      const parsed = parseJson<StoredBriefSynthesis | undefined>(row.data, undefined);
      if (parsed?.state === 'synthesizing') out.push(parsed);
    }
    return out;
  }

  /** Lists persisted read-only `'planning'` adjustment reviews (with no `launch` yet) left behind by a stop/crash. */
  interruptedAdjustmentReviews(): { groupId: string; plan: StoredAdjustmentPlan }[] {
    const rows = this.db.prepare('SELECT group_id FROM project_adjustments WHERE plan IS NOT NULL').all() as { group_id: string }[];
    const out: { groupId: string; plan: StoredAdjustmentPlan }[] = [];
    for (const row of rows) {
      const id = String(row.group_id);
      const plan = this.storedAdjustments(id);
      if (plan && plan.state === 'planning' && !plan.launch) out.push({ groupId: id, plan });
    }
    return out;
  }

  /** Lists persisted read-only `'planning'` project task plans (with no `launch` yet) left behind by a stop/crash. */
  interruptedTaskPlans(): { groupId: string; plan: StoredProjectPlan }[] {
    const rows = this.db.prepare('SELECT id FROM conversation_groups WHERE task_plan IS NOT NULL AND task_since IS NOT NULL').all() as {
      id: string;
    }[];
    const out: { groupId: string; plan: StoredProjectPlan }[] = [];
    for (const { id } of rows) {
      const plan = this.storedTaskPlan(id);
      if (plan && plan.state === 'planning' && !plan.launch) out.push({ groupId: id, plan });
    }
    return out;
  }

  /**
   * Clears stored brief syntheses for `groupId` (`includeRunning: false` preserves active `'synthesizing'`
   * runs while clearing completed/failed drafts after a user save). Returns the cleared conversation IDs.
   */
  clearProjectBriefSyntheses(groupId: string, opts: { includeRunning?: boolean } = {}): string[] {
    const rows = this.db.prepare('SELECT conversation_id, data FROM project_brief_syntheses WHERE group_id = ?').all(groupId) as {
      conversation_id: string;
      data: string;
    }[];
    const cleared: string[] = [];
    for (const row of rows) {
      const parsed = parseJson<StoredBriefSynthesis | undefined>(row.data, undefined);
      if (!opts.includeRunning && parsed?.state === 'synthesizing') continue;
      this.db.prepare('DELETE FROM project_brief_syntheses WHERE conversation_id = ?').run(row.conversation_id);
      cleared.push(row.conversation_id);
    }
    return cleared;
  }

  /** In-progress (`state === 'synthesizing'`) background brief syntheses across active projects, newest first. */
  activeBriefSyntheses(): ActiveBriefSynthesis[] {
    const rows = this.db
      .prepare(
        `SELECT s.conversation_id, s.group_id, s.data, g.name AS group_name, c.title AS conv_title
         FROM project_brief_syntheses s
         JOIN conversations c ON c.id = s.conversation_id
         JOIN conversation_groups g ON g.id = s.group_id
         WHERE g.task_since IS NOT NULL`,
      )
      .all() as { conversation_id: string; group_id: string; data: string; group_name: string; conv_title: string }[];
    const active: (ActiveBriefSynthesis & { at: number })[] = [];
    for (const row of rows) {
      const parsed = parseJson<ProjectBriefSynthesis | undefined>(row.data, undefined);
      if (!parsed || parsed.state !== 'synthesizing') continue;
      active.push({
        version: parsed.version,
        conversationId: row.conversation_id,
        groupId: row.group_id,
        title: row.group_name || row.conv_title,
        at: parsed.at,
      });
    }
    active.sort((a, b) => b.at - a.at);
    return active.map(({ at: _at, ...item }) => item);
  }

  /**
   * The previous process cannot still be planning or starting chats.
   * When `deferResumable` is true (called during `Orchestrator` construction before `resumeInterrupted()`),
   * only non-resumable mutating launches (`applying` / `starting`, or plans with an existing `launch` receipt)
   * are settled immediately; read-only background runs (`workspaceAsk`, `projectAsk`, `sideFollowUp`,
   * `projectBrief`, and read-only `planning` plans/reviews) stay intact for `Orchestrator.resumeInterrupted()`
   * to automatically resume or mark failed according to `ServerLimits.restartResumes`.
   */
  recoverTaskPlans(opts: { deferResumable?: boolean } = {}): void {
    const defer = Boolean(opts.deferResumable);
    for (const row of this.db.prepare('SELECT group_id FROM project_adjustments WHERE plan IS NOT NULL').all()) {
      const id = String(row.group_id);
      const plan = this.storedAdjustments(id);
      if (!plan || plan.launch?.complete) continue;
      if (plan.state === 'applying' || (plan.state === 'planning' && (!defer || Boolean(plan.launch)))) {
        this.setAdjustments(id, { ...plan, state: plan.launch ? 'proposed' : 'failed', error: t().projectPlanInterrupted });
      }
    }
    const groups = this.db.prepare('SELECT id FROM conversation_groups WHERE task_plan IS NOT NULL AND task_since IS NOT NULL').all();
    for (const { id } of groups as { id: string }[]) {
      const plan = this.storedTaskPlan(id);
      if (!plan || plan.launch?.complete) continue;
      if (plan.state === 'starting' || (plan.state === 'planning' && (!defer || Boolean(plan.launch)))) {
        this.setTaskPlan(id, { ...plan, state: plan.launch ? 'proposed' : 'failed', error: t().projectPlanInterrupted });
      }
    }
    if (defer) return;
    const briefs = this.db.prepare('SELECT conversation_id, data FROM project_brief_syntheses').all() as {
      conversation_id: string;
      data: string;
    }[];
    for (const row of briefs) {
      const synth = parseJson<StoredBriefSynthesis | undefined>(row.data, undefined);
      if (synth?.state !== 'synthesizing') continue;
      this.setBriefSynthesis(row.conversation_id, {
        ...synth,
        state: 'failed',
        error: t().projectBriefInterrupted,
        at: Date.now(),
      });
    }
    const interruptedAt = Date.now();
    const askInterrupted = t().projectAskInterrupted;
    transaction(this.db, () => {
      const affected = this.db
        .prepare(`SELECT DISTINCT thread_id, group_id FROM project_ask_messages WHERE status = 'streaming'`)
        .all() as { thread_id: string; group_id: string }[];
      if (!affected.length) return;
      this.db
        .prepare(
          `UPDATE project_ask_messages
           SET status = 'error', error = COALESCE(error, ?)
           WHERE status = 'streaming'`,
        )
        .run(askInterrupted);
      const updateThread = this.db.prepare('UPDATE project_ask_threads SET updated_at = MAX(updated_at, ?) WHERE id = ?');
      const updateGroup = this.db.prepare(
        'UPDATE conversation_groups SET task_updated_at = MAX(COALESCE(task_updated_at, 0), ?) WHERE id = ? AND task_since IS NOT NULL',
      );
      const groupsSet = new Set<string>();
      for (const row of affected) {
        updateThread.run(interruptedAt, row.thread_id);
        groupsSet.add(row.group_id);
      }
      for (const groupId of groupsSet) updateGroup.run(interruptedAt, groupId);
    });
    const workspaceAskInterrupted = t().workspaceAskInterrupted;
    transaction(this.db, () => {
      const affected = this.db.prepare(`SELECT DISTINCT thread_id FROM workspace_ask_messages WHERE status = 'streaming'`).all() as {
        thread_id: string;
      }[];
      const res = this.db
        .prepare(
          `UPDATE workspace_ask_messages
           SET status = 'error', error = COALESCE(error, ?)
           WHERE status = 'streaming'`,
        )
        .run(workspaceAskInterrupted);
      if (Number(res.changes) > 0) {
        const updateThread = this.db.prepare('UPDATE workspace_ask_threads SET updated_at = MAX(updated_at, ?) WHERE id = ?');
        for (const row of affected) updateThread.run(interruptedAt, row.thread_id);
      }
    });
    const sideInterrupted = t().sideFollowUpInterrupted;
    this.db
      .prepare(
        `UPDATE side_follow_up_messages
         SET status = 'error', error = COALESCE(error, ?)
         WHERE role = 'agent' AND status = 'streaming'`,
      )
      .run(sideInterrupted);
  }

  /** A task group's goal, in the user's words. */
  setTaskGoal(id: string, goal: string): void {
    this.db.prepare('UPDATE conversation_groups SET task_goal = ? WHERE id = ?').run(goal, id);
  }

  /** The task group a conversation is a thread of; undefined when its group is not one (or it is in none). */
  taskGroupOf(convId: string): (ConversationGroup & { task: TaskGroupInfo }) | undefined {
    const groupId = this.groupOf(convId);
    const group = groupId ? this.getGroup(groupId) : undefined;
    return group?.task ? (group as ConversationGroup & { task: TaskGroupInfo }) : undefined;
  }

  /** A task group's threads, the oldest first: each one's title as it is now and its purpose in the task. */
  taskThreads(groupId: string): TaskThread[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.title, c.cwd, c.task_purpose, c.task_purpose_by, c.task_role, c.task_unshared,
                o.conversation_id IS NOT NULL AS held, o.last_error AS opening_error
         FROM conversations c
         LEFT JOIN task_openings o ON o.conversation_id = c.id
         WHERE c.group_id = ? ORDER BY c.created_at, c.id`,
      )
      .all(groupId) as {
      id: string;
      title: string;
      cwd: string;
      task_purpose: string | null;
      task_purpose_by: string | null;
      task_role: string | null;
      task_unshared: number | null;
      held: number;
      opening_error: string | null;
    }[];
    // Those working in the project's folder (docs/architecture.md, "Project folders"), which can share it.
    const root = (
      this.db.prepare('SELECT task_root FROM conversation_groups WHERE id = ?').get(groupId) as { task_root: string | null } | undefined
    )?.task_root;
    const kept = rows.filter((r) => !this.deleted.has(r.id));
    const depends = this.taskDepends(
      groupId,
      kept.map((r) => r.id),
    );
    const briefs = new Map<string, ProjectBriefSynthesis['state']>();
    for (const b of this.db.prepare('SELECT conversation_id, data FROM project_brief_syntheses WHERE group_id = ?').all(groupId) as {
      conversation_id: string;
      data: string;
    }[]) {
      const parsed = parseJson<ProjectBriefSynthesis | undefined>(b.data, undefined);
      if (parsed?.state === 'synthesizing' || parsed?.state === 'ready' || parsed?.state === 'failed') {
        briefs.set(b.conversation_id, parsed.state);
      }
    }
    return kept.map((r) => {
      const role = parseTaskRole(r.task_role);
      return {
        id: r.id,
        title: this.cache.get(r.id)?.title ?? r.title,
        ...(r.task_purpose
          ? { purpose: r.task_purpose, purposeBy: r.task_purpose_by === 'agent' ? ('agent' as const) : ('user' as const) }
          : {}),
        ...(role ? { role } : {}),
        ...(briefs.has(r.id) ? { briefSynthesisState: briefs.get(r.id) } : {}),
        ...(root && role !== 'discovery' && (this.cache.get(r.id)?.settings.cwd ?? r.cwd) === root
          ? { folder: true, ...(r.task_unshared === null ? {} : { unshared: r.task_unshared === 1 }) }
          : {}),
        ...(depends.get(r.id)?.length ? { dependsOn: depends.get(r.id) } : {}),
        ...(r.held ? { held: true as const, ...(r.opening_error ? { openingError: r.opening_error } : {}) } : {}),
      };
    });
  }

  /** Sets or clears a conversation's special project role (`'discovery'` or `null`). */
  setTaskRole(convId: string, role: TaskThreadRole | null): void {
    this.db.prepare('UPDATE conversations SET task_role = ? WHERE id = ?').run(role, convId);
    const cached = this.cache.get(convId);
    if (cached) {
      if (role) cached.taskRole = role;
      else delete cached.taskRole;
    }
  }

  /** Conversation ids currently acting as project requirements-clarification (`discovery`) threads. */
  discoveryIds(): string[] {
    return (
      this.db
        .prepare(
          `SELECT c.id FROM conversations c
           JOIN conversation_groups g ON g.id = c.group_id
           WHERE g.task_since IS NOT NULL AND c.task_role = 'discovery'`,
        )
        .all() as { id: string }[]
    ).map((r) => r.id);
  }

  /** What each of a project's tasks depends on: tasks of `ids` (the project's, in its order), in that order. */
  private taskDepends(groupId: string, ids: readonly string[]): Map<string, string[]> {
    const order = new Map(ids.map((id, index) => [id, index]));
    const rows = this.db.prepare('SELECT conversation_id, depends_on FROM task_dependencies WHERE group_id = ?').all(groupId) as {
      conversation_id: string;
      depends_on: string;
    }[];
    const depends = new Map<string, string[]>();
    for (const r of rows) {
      if (!order.has(r.conversation_id) || !order.has(r.depends_on)) continue;
      depends.set(r.conversation_id, [...(depends.get(r.conversation_id) ?? []), r.depends_on]);
    }
    for (const list of depends.values()) list.sort((a, b) => order.get(a)! - order.get(b)!);
    return depends;
  }

  /**
   * Sets the project tasks a task of `groupId` depends on, in place of those it did: checked by the caller
   * against `dependsProblem()` (src/shared/taskDepends.ts).
   */
  setTaskDepends(convId: string, groupId: string, dependsOn: readonly string[]): void {
    transaction(this.db, () => this.replaceTaskDepends(convId, groupId, dependsOn));
  }

  private replaceTaskDepends(convId: string, groupId: string, dependsOn: readonly string[]): void {
    this.db.prepare('DELETE FROM task_dependencies WHERE conversation_id = ?').run(convId);
    const add = this.db.prepare('INSERT OR IGNORE INTO task_dependencies (group_id, conversation_id, depends_on) VALUES (?, ?, ?)');
    for (const on of dependsOn) add.run(groupId, convId, on);
  }

  /** Whether a project's chat holds changes in its team's worktree it has not shared (`TaskThread.unshared`); undefined: not known. */
  taskUnshared(convId: string): boolean | undefined {
    const row = this.db.prepare('SELECT task_unshared FROM conversations WHERE id = ?').get(convId) as
      { task_unshared: number | null } | undefined;
    return row?.task_unshared === null || row === undefined ? undefined : row.task_unshared === 1;
  }

  /** A project's chat now holds changes it has not shared (a turn wrote in its worktree), or none (it shared them, or they went). */
  setTaskUnshared(convId: string, unshared: boolean): void {
    this.db.prepare('UPDATE conversations SET task_unshared = ? WHERE id = ?').run(unshared ? 1 : 0, convId);
  }

  /**
   * Sets a thread's purpose in its task (`''` clears it). An agent's never replaces the user's: returns
   * false then, and true once set.
   */
  setTaskPurpose(convId: string, purpose: string, by: 'user' | 'agent'): boolean {
    const set =
      by === 'user'
        ? this.db.prepare('UPDATE conversations SET task_purpose = ?, task_purpose_by = ? WHERE id = ?')
        : this.db.prepare(
            "UPDATE conversations SET task_purpose = ?, task_purpose_by = ? WHERE id = ? AND (task_purpose IS NULL OR task_purpose_by = 'agent')",
          );
    return set.run(purpose || null, purpose ? by : null, convId).changes > 0;
  }

  /** A task board's cards, column by column (`TASK_CARD_STATUSES`), each column in the order its cards came. */
  taskCards(groupId: string, knownThreads?: ReadonlySet<string>): TaskCard[] {
    const rows = this.stmt('SELECT * FROM task_cards WHERE group_id = ? ORDER BY position, created_at').all(
      groupId,
    ) as unknown as TaskCardRow[];
    const threads = knownThreads ?? new Set(this.taskThreads(groupId).map((t) => t.id));
    const cards = rows.map((r) => cardOfRow(r, threads));
    return TASK_CARD_STATUSES.flatMap((status) => cards.filter((c) => c.status === status));
  }

  /** Distinct thread IDs in `groupId` that still have at least one non-done task card. */
  unfinishedCardThreadIds(groupId: string, knownThreads?: ReadonlySet<string>): Set<string> {
    const rows = this.stmt(
      "SELECT DISTINCT conversation_id FROM task_cards WHERE group_id = ? AND status != 'done' AND conversation_id IS NOT NULL",
    ).all(groupId) as { conversation_id: string }[];
    const threads = knownThreads ?? new Set(this.taskThreads(groupId).map((t) => t.id));
    const out = new Set<string>();
    for (const r of rows) if (threads.has(r.conversation_id)) out.add(r.conversation_id);
    return out;
  }

  taskCard(groupId: string, id: string): TaskCard | undefined {
    const row = this.db.prepare('SELECT * FROM task_cards WHERE group_id = ? AND id = ?').get(groupId, id) as unknown as
      TaskCardRow | undefined;
    return row && cardOfRow(row, new Set(this.taskThreads(groupId).map((t) => t.id)));
  }

  /** A new card, at the end of its column; undefined when the board holds `maxCards` already. */
  addTaskCard(
    groupId: string,
    card: {
      title: string;
      notes?: string;
      status: TaskCardStatus;
      threadId?: string;
      source?: { threadId: string; messageId: string };
      evidence?: TaskCardEvidence;
      author: TaskAuthor;
    },
    now = Date.now(),
    maxCards: number = TASK_LIMITS.cards,
  ): TaskCard | undefined {
    const actor: TaskCardEvidenceActor = card.author.kind === 'agent' ? 'agent' : 'user';
    const evidence: TaskCardEvidence | undefined =
      card.status === 'done' && card.evidence
        ? { ...card.evidence, kind: canSetCardEvidence(actor, card.evidence.kind) ? card.evidence.kind : taskCardEvidenceKindFor(actor) }
        : card.status === 'done'
          ? {
              kind: taskCardEvidenceKindFor(actor),
              verifiedAt: now,
              verifiedBy: card.author.kind === 'agent' ? `@${card.author.name}` : 'user',
            }
          : undefined;
    return transaction(this.db, () => {
      const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM task_cards WHERE group_id = ?').get(groupId) as { n: number };
      if (n >= maxCards) return undefined;
      const id = this.newCardId();
      this.db
        .prepare(
          `INSERT INTO task_cards (id, group_id, title, notes, notes_by, status, conversation_id, source_thread_id, source_message_id, evidence, author, position, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM task_cards WHERE group_id = ?), ?, ?)`,
        )
        .run(
          id,
          groupId,
          card.title,
          nul(card.notes || undefined),
          nul(card.notes ? card.author.kind : undefined),
          card.status,
          nul(card.threadId),
          nul(card.source?.threadId),
          nul(card.source?.messageId),
          evidence ? JSON.stringify(evidence) : null,
          JSON.stringify(card.author),
          groupId,
          now,
          now,
        );
      return this.taskCard(groupId, id);
    });
  }

  /**
   * Changes a card: its title, notes, column (it goes to the end of its new one), thread (`null`:
   * nobody), or completion evidence. Undefined when the board has no such card. Notes `by` an agent
   * never replace the user's (`notesKept()`). Evidence trust is strictly enforced by `actor`: agents
   * can NEVER write `verified` or `approved` evidence, nor downgrade higher-trust evidence while a
   * card remains `done`.
   */
  updateTaskCard(
    groupId: string,
    id: string,
    change: {
      title?: string;
      notes?: string;
      status?: TaskCardStatus;
      threadId?: string | null;
      source?: { threadId: string; messageId: string };
      evidence?: TaskCardEvidence | null;
    },
    now = Date.now(),
    by: 'user' | 'agent' = 'user',
    evidenceActor?: TaskCardEvidenceActor,
  ): TaskCard | undefined {
    const actor: TaskCardEvidenceActor = evidenceActor ?? (by === 'agent' ? 'agent' : 'user');
    return transaction(this.db, () => {
      const card = this.taskCard(groupId, id);
      if (!card) return undefined;
      const nextStatus = change.status ?? card.status;
      const moved = change.status !== undefined && change.status !== card.status;
      const notes = change.notes === undefined || notesKept(card, by) ? card.notes : change.notes;
      let nextEvidence: TaskCardEvidence | undefined = card.evidence;
      if (nextStatus !== 'done') {
        nextEvidence = undefined;
      } else if (change.evidence === null) {
        nextEvidence = by === 'user' ? undefined : card.evidence;
      } else if (change.evidence !== undefined) {
        const coercedKind = canSetCardEvidence(actor, change.evidence.kind) ? change.evidence.kind : taskCardEvidenceKindFor(actor);
        const candidate: TaskCardEvidence = { ...change.evidence, kind: coercedKind };
        // Non-user actors never downgrade existing verified/approved evidence while the card stays done.
        if (actor !== 'user' && card.status === 'done' && evidenceRank(card.evidence?.kind) > evidenceRank(candidate.kind)) {
          nextEvidence = card.evidence;
        } else {
          nextEvidence = candidate;
        }
      } else if (moved && nextStatus === 'done') {
        nextEvidence = {
          kind: taskCardEvidenceKindFor(actor),
          verifiedAt: now,
          verifiedBy: actor === 'user' ? 'user' : actor,
        };
      }
      const evidenceJson = nextEvidence ? JSON.stringify(nextEvidence) : null;
      const prevEvidenceJson = card.evidence ? JSON.stringify(card.evidence) : null;
      if (
        !moved &&
        (change.title ?? card.title) === card.title &&
        (notes || undefined) === card.notes &&
        (change.threadId === undefined || (change.threadId ?? undefined) === card.threadId) &&
        evidenceJson === prevEvidenceJson
      )
        return card;
      const source = change.source ?? card.source;
      this.db
        .prepare(
          `UPDATE task_cards SET title = ?, notes = ?, notes_by = ?, status = ?, conversation_id = ?,
             source_thread_id = ?, source_message_id = ?, evidence = ?, updated_at = ?,
             position = CASE WHEN ? THEN (SELECT COALESCE(MAX(position), -1) + 1 FROM task_cards WHERE group_id = ?) ELSE position END
           WHERE group_id = ? AND id = ?`,
        )
        .run(
          change.title ?? card.title,
          nul(notes || undefined),
          nul(notes ? (notes === card.notes ? card.notesBy : by) : undefined),
          nextStatus,
          change.threadId === undefined ? nul(card.threadId) : change.threadId,
          nul(source?.threadId),
          nul(source?.messageId),
          evidenceJson,
          now,
          moved ? 1 : 0,
          groupId,
          groupId,
          id,
        );
      return this.taskCard(groupId, id);
    });
  }

  /**
   * Upgrades `done` cards assigned to `threadId` in `groupId` with system-verified or user-approved
   * evidence. Never downgrades an already `approved` card (and never accepts `agent` as an upgrader).
   */
  upgradeThreadCardsEvidence(
    groupId: string,
    threadId: string,
    actor: Exclude<TaskCardEvidenceActor, 'agent'>,
    detail: Omit<TaskCardEvidence, 'kind'>,
    now = Date.now(),
  ): number {
    const kind = taskCardEvidenceKindFor(actor);
    const nextRank = evidenceRank(kind);
    return transaction(this.db, () => {
      const cards = this.taskCards(groupId).filter((c) => c.status === 'done' && c.threadId === threadId);
      let updated = 0;
      const stmt = this.db.prepare('UPDATE task_cards SET evidence = ?, updated_at = ? WHERE group_id = ? AND id = ?');
      for (const card of cards) {
        const curRank = evidenceRank(card.evidence?.kind);
        // Never downgrade higher trust; allow enriching `verified` with a newer ref or checkPassed.
        if (curRank > nextRank) continue;
        const merged: TaskCardEvidence = {
          ...(card.evidence?.ref ? { ref: card.evidence.ref } : {}),
          ...(card.evidence?.checkPassed ? { checkPassed: true } : {}),
          ...detail,
          kind,
          verifiedAt: detail.verifiedAt ?? now,
        };
        stmt.run(JSON.stringify(merged), now, groupId, card.id);
        updated++;
      }
      return updated;
    });
  }

  deleteTaskCard(groupId: string, id: string): boolean {
    return this.db.prepare('DELETE FROM task_cards WHERE group_id = ? AND id = ?').run(groupId, id).changes > 0;
  }

  /** A card id no card has (`c_` and ten hex digits, short enough for an agent to copy). */
  private newCardId(): string {
    const taken = this.db.prepare('SELECT 1 FROM task_cards WHERE id = ?');
    for (;;) {
      const id = `c_${randomBytes(5).toString('hex')}`;
      if (!taken.get(id)) return id;
    }
  }

  /** The newest task message's place in a group (0: none yet). */
  newestTaskSeq(groupId: string): number {
    const row = this.db.prepare('SELECT MAX(seq) AS seq FROM task_messages WHERE group_id = ?').get(groupId) as { seq: number | null };
    return row.seq ?? 0;
  }

  /** Assigned on entry to history: a send to a chat or the user handling a request. Independent of wall clock changes. */
  private nextTaskHistoryOrder(groupId: string): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(history_order), 0) + 1 AS n FROM task_messages WHERE group_id = ?').get(groupId)!;
    return Number(row.n);
  }

  /** Runs a task-history transaction and deletes disk attachments for any pruned Ask-the-Project threads strictly after commit. */
  private runTaskTx<T>(fn: (pruned: { groupId: string; askId: string }[]) => T): T {
    const pruned: { groupId: string; askId: string }[] = [];
    const result = transaction(this.db, () => fn(pruned));
    for (const p of pruned) removeProjectAskAttachments(p.groupId, p.askId);
    return result;
  }

  /** Outstanding requests have no history order and are retained until handled. */
  private trimTaskHistory(groupId: string, pruned?: { groupId: string; askId: string }[]): void {
    this.db
      .prepare(
        `DELETE FROM task_messages WHERE seq IN (
           SELECT tm.seq FROM task_messages tm
           WHERE tm.group_id = ? AND tm.history_order IS NOT NULL
             AND NOT (
               tm.expect_reply = 1
               AND tm.reply_resolved_at IS NULL
               AND EXISTS (
                 SELECT 1 FROM conversations c1
                 WHERE c1.id = tm.from_conversation_id AND c1.group_id = tm.group_id
                   AND tm.seq > COALESCE(c1.task_joined_seq, 0)
               )
               AND EXISTS (
                 SELECT 1 FROM conversations c2
                 WHERE c2.id = tm.to_conversation_id AND c2.group_id = tm.group_id
                   AND tm.seq > COALESCE(c2.task_joined_seq, 0)
               )
             )
             AND NOT (
               tm.ask_id IS NOT NULL
               AND EXISTS (
                 SELECT 1 FROM project_ask_messages pam
                 WHERE pam.thread_id = tm.ask_id AND pam.status = 'streaming'
               )
             )
           ORDER BY tm.history_order DESC LIMIT -1 OFFSET ?)`,
      )
      .run(groupId, TASK_LIMITS.messagesKept);
    const orphaned = this.db
      .prepare(
        `SELECT id FROM project_ask_threads
         WHERE group_id = ?
           AND NOT EXISTS (SELECT 1 FROM task_messages tm WHERE tm.group_id = project_ask_threads.group_id AND tm.ask_id = project_ask_threads.id)`,
      )
      .all(groupId) as { id: string }[];
    if (orphaned.length) {
      this.db
        .prepare(
          `DELETE FROM project_ask_threads
           WHERE group_id = ?
             AND NOT EXISTS (SELECT 1 FROM task_messages tm WHERE tm.group_id = project_ask_threads.group_id AND tm.ask_id = project_ask_threads.id)`,
        )
        .run(groupId);
      if (pruned) {
        for (const row of orphaned) pruned.push({ groupId, askId: row.id });
      }
    }
  }

  /**
   * A project message. `held`: one of a task's for the other tasks, which waits for the user to approve its sender's work
   * (`TaskMessage.held`, `releaseTaskMessages()`): no task reads it nor is woken by it until then. One a task's reply sends
   * while it is sending (`holdSending()`) waits for that reply alike (`HELD_SENDING`, `releaseSending()`), so that no task
   * reads part of what a reply sends.
   */
  addTaskMessage(
    groupId: string,
    m: Pick<
      TaskMessage,
      | 'from'
      | 'fromPermission'
      | 'fromUnattended'
      | 'fromRefuseApprovals'
      | 'to'
      | 'toUser'
      | 'toLead'
      | 'askId'
      | 'text'
      | 'handoff'
      | 'expectReply'
      | 'replyCycle'
      | 'held'
    >,
    now = Date.now(),
  ): TaskMessage {
    return this.runTaskTx((pruned) => this.insertTaskMessageRow(groupId, m, now, pruned));
  }

  /** Inserts a single `task_messages` row inside the caller's active transaction (must not nest `transaction()`). */
  private insertTaskMessageRow(
    groupId: string,
    m: Pick<
      TaskMessage,
      | 'from'
      | 'fromPermission'
      | 'fromUnattended'
      | 'fromRefuseApprovals'
      | 'to'
      | 'toUser'
      | 'toLead'
      | 'askId'
      | 'text'
      | 'handoff'
      | 'expectReply'
      | 'replyCycle'
      | 'held'
    >,
    now = Date.now(),
    pruned?: { groupId: string; askId: string }[],
  ): TaskMessage {
    const id = randomUUID();
    const toLead = Boolean(m.toLead);
    const hold = m.from && !m.toUser && !toLead ? (m.held ? HELD_REVIEW : this.sending.has(m.from.threadId) ? HELD_SENDING : null) : null;
    const held = hold !== null;
    const handoffJson = m.handoff ? JSON.stringify(m.handoff) : null;
    // Snapshot the sender thread's permission at send time so later permission changes cannot retroactively escalate
    // an already-sent message (`wakePermissionCeiling()`). Fail-closed to `read-only` if the sender cannot be resolved.
    const fromPermission: Permission | undefined = m.from
      ? (m.fromPermission ?? this.permissionOf(m.from.threadId) ?? 'read-only')
      : undefined;
    const fromUnattended = m.from ? m.fromUnattended : undefined;
    const fromRefuseApprovals = m.from && m.fromRefuseApprovals ? 1 : 0;
    const expectReply = m.from && m.to && !m.toUser && !toLead && m.expectReply && !m.replyCycle ? 1 : 0;
    const replyCycle = m.from && m.to && !m.toUser && !toLead && m.replyCycle ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO task_messages (id, group_id, from_conversation_id, from_title, from_name, from_permission, from_unattended, from_refuse_approvals, to_conversation_id, to_title, to_user, to_lead, ask_id, text, handoff, expect_reply, reply_cycle, reply_resolved_at, created_at, history_order, held)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      )
      .run(
        id,
        groupId,
        nul(m.from?.threadId),
        nul(m.from?.title),
        nul(m.from?.name),
        nul(fromPermission),
        nul(fromUnattended),
        fromRefuseApprovals,
        toLead ? null : nul(m.to?.threadId),
        toLead ? null : nul(m.to?.title),
        !toLead && m.toUser ? 1 : 0,
        toLead ? 1 : 0,
        toLead ? nul(m.askId) : null,
        m.text,
        handoffJson,
        expectReply,
        replyCycle,
        now,
        // Held: out of the history (and its cap) until it goes out (`releaseTaskMessages()`), as requests until handled.
        (!toLead && m.toUser) || held ? null : this.nextTaskHistoryOrder(groupId),
        hold,
      );
    // Delivering a named-thread message from `from` to `to` answers any open `expect-reply` request `to` sent `from`.
    if (!m.toUser && !toLead && !held && m.from && m.to) {
      this.markExpectRepliesResolved(groupId, m.to.threadId, m.from.threadId, now);
    }
    const sent = messageOfRow(this.db.prepare('SELECT * FROM task_messages WHERE id = ?').get(id) as unknown as TaskMessageRow);
    if ((!m.toUser || toLead) && !held) this.trimTaskHistory(groupId, pruned);
    return sent;
  }

  /**
   * The messages a task held for the user's review go out (`from`: that task's; none: every task's of the project, as
   * when it stops reviewing them): each now the newest of the project's, after any the other tasks read meanwhile, so
   * that every one it is for reads it at its next turn. Returns how many went out.
   */
  releaseTaskMessages(groupId: string, from?: string, now = Date.now()): number {
    return this.runTaskTx((pruned) => {
      const rows = this.db
        .prepare(
          `SELECT * FROM task_messages WHERE group_id = ? AND held = ${HELD_REVIEW} ${from ? 'AND from_conversation_id = ?' : ''} ORDER BY seq`,
        )
        .all(...(from ? [groupId, from] : [groupId])) as unknown as (TaskMessageRow & { created_at: number })[];
      this.sendOut(rows, now, pruned);
      return rows.length;
    });
  }

  /**
   * A project chat's reply is sending: what the chat sends waits for it, read by no task (`addTaskMessage()`), until it is
   * done (`releaseSending()`, given what this returns) and no other reply of the chat sends.
   */
  holdSending(convId: string): SendingHold {
    this.sending.set(convId, (this.sending.get(convId) ?? 0) + 1);
    return { convId, done: false };
  }

  /** Whether a reply of a project chat is sending (`holdSending()`). */
  isSending(convId: string): boolean {
    return this.sending.has(convId);
  }

  /**
   * A reply is done sending (`hold`, done once however often it is told; none: every reply, at a new start): once no other
   * reply of its chat sends, what the chat held goes out together, each the newest of its project's
   * (`releaseTaskMessages()`), so that every task it is for reads it at its next turn. Those also held for the user's
   * review stay held. Returns the chats those that went out name (`to`), which they wake (`Orchestrator.doneSending()`).
   */
  releaseSending(hold?: SendingHold, now = Date.now()): string[] {
    if (hold) {
      if (hold.done) return [];
      hold.done = true;
      const others = (this.sending.get(hold.convId) ?? 1) - 1;
      if (others > 0) {
        this.sending.set(hold.convId, others);
        return [];
      }
      this.sending.delete(hold.convId);
    }
    return this.runTaskTx((pruned) => {
      const rows = this.db
        .prepare(`SELECT * FROM task_messages WHERE held = ${HELD_SENDING} ${hold ? 'AND from_conversation_id = ?' : ''} ORDER BY seq`)
        .all(...(hold ? [hold.convId] : [])) as unknown as (TaskMessageRow & { created_at: number })[];
      return this.sendOut(rows, now, pruned);
    });
  }

  /**
   * Held messages go out: each the newest of its project's, after any the tasks read meanwhile (a read cursor never passes
   * one); one whose reply is still sending waits for it instead (`HELD_SENDING`), as newest too. Returns the chats those
   * that went out name (`to`).
   */
  private sendOut(
    rows: readonly (TaskMessageRow & { created_at: number })[],
    now: number,
    pruned?: { groupId: string; askId: string }[],
  ): string[] {
    const remove = this.db.prepare('DELETE FROM task_messages WHERE seq = ?');
    const senderGroup = this.db.prepare('SELECT group_id FROM conversations WHERE id = ?');
    const insert = this.db.prepare(
      `INSERT INTO task_messages (id, group_id, from_conversation_id, from_title, from_name, from_permission, from_unattended, from_refuse_approvals, to_conversation_id, to_title, to_user, text, handoff, expect_reply, reply_cycle, reply_resolved_at, created_at, history_order, held)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const groups = new Set<string>();
    const named = new Set<string>();
    for (const r of rows) {
      // Drop held messages whose sender left this project or was deleted before delivery completes.
      if (r.from_conversation_id) {
        if (this.deleted.has(r.from_conversation_id)) {
          remove.run(r.seq);
          continue;
        }
        const cur = senderGroup.get(r.from_conversation_id) as { group_id: string | null } | undefined;
        if (!cur || cur.group_id !== r.group_id) {
          remove.run(r.seq);
          continue;
        }
      }
      const hold = r.from_conversation_id && this.sending.has(r.from_conversation_id) ? HELD_SENDING : null;
      // Remove the old held row first so releasing `HELD_SENDING -> NULL` does not see itself in the wait graph,
      // and run the cycle check for BOTH `HELD_REVIEW -> HELD_SENDING` and `-> NULL` transitions.
      remove.run(r.seq);
      let expectReply = r.expect_reply ?? 0;
      let replyCycle = r.reply_cycle ?? 0;
      if (expectReply === 1 && r.reply_resolved_at === null && r.from_conversation_id && r.to_conversation_id) {
        if (closesLoop(this.openReplyWaitGraph(r.group_id, true), r.from_conversation_id, r.to_conversation_id)) {
          expectReply = 0;
          replyCycle = 1;
        }
      }
      insert.run(
        r.id,
        r.group_id,
        r.from_conversation_id,
        r.from_title,
        r.from_name,
        r.from_permission,
        r.from_unattended,
        r.from_refuse_approvals ?? 0,
        r.to_conversation_id,
        r.to_title,
        r.text,
        r.handoff,
        expectReply,
        replyCycle,
        r.reply_resolved_at ?? null,
        now,
        hold === null ? this.nextTaskHistoryOrder(r.group_id) : null,
        hold,
      );
      if (hold !== null) continue;
      if (r.from_conversation_id && r.to_conversation_id) {
        this.markExpectRepliesResolved(r.group_id, r.to_conversation_id, r.from_conversation_id, now);
      }
      groups.add(r.group_id);
      if (r.to_conversation_id) named.add(r.to_conversation_id);
    }
    for (const groupId of groups) this.trimTaskHistory(groupId, pruned);
    return [...named];
  }

  /** Marks open `expect-reply` requests sent from `fromConvId` to `toConvId` as answered/resolved and cancels their timers. */
  private markExpectRepliesResolved(groupId: string, fromConvId: string, toConvId: string, now = Date.now()): void {
    const resolved = this.db
      .prepare(
        `UPDATE task_messages
         SET reply_resolved_at = ?
         WHERE group_id = ?
           AND from_conversation_id = ?
           AND to_conversation_id = ?
           AND expect_reply = 1
           AND reply_resolved_at IS NULL
           AND held IS NULL
         RETURNING seq`,
      )
      .all(now, groupId, fromConvId, toConvId) as { seq: number }[];
    for (const r of resolved) {
      this.durable.cancelTimerByKey(`reply-remind:${groupId}:${r.seq}`);
      this.durable.cancelTimerByKey(`reply-timeout:${groupId}:${r.seq}`);
    }
  }

  /** Explicitly resolves open `expect-reply` requests from `fromConvId` to `toConvId` (e.g. `[PASS]` on repair). */
  resolveExpectReplies(groupId: string, fromConvId: string, toConvId: string, now = Date.now()): void {
    this.markExpectRepliesResolved(groupId, fromConvId, toConvId, now);
  }

  /** Resolves all open, already-released outgoing `expect-reply` requests from `convId` in `groupId` (when the user steps in). */
  resolveExpectRepliesFrom(groupId: string, convId: string, now = Date.now()): void {
    const resolved = this.db
      .prepare(
        `UPDATE task_messages
         SET reply_resolved_at = ?
         WHERE group_id = ?
           AND from_conversation_id = ?
           AND expect_reply = 1
           AND reply_resolved_at IS NULL
           AND held IS NULL
         RETURNING seq`,
      )
      .all(now, groupId, convId) as { seq: number }[];
    for (const r of resolved) {
      this.durable.cancelTimerByKey(`reply-remind:${groupId}:${r.seq}`);
      this.durable.cancelTimerByKey(`reply-timeout:${groupId}:${r.seq}`);
    }
  }

  /** Open `expect-reply` rows eligible for reminder/timeout clocks (sent, unresolved, non-cycle, not yet timed out). */
  openReplyExpectations(groupId?: string): {
    groupId: string;
    seq: number;
    from: string;
    fromTitle: string;
    to: string;
    toTitle: string;
    createdAt: number;
  }[] {
    const rows = (
      groupId
        ? this.db
            .prepare(
              `SELECT m.group_id, m.seq, m.from_conversation_id, m.from_title, m.to_conversation_id, m.to_title, m.created_at
               FROM task_messages m
               JOIN conversations t ON t.id = m.to_conversation_id AND t.group_id = m.group_id
               WHERE m.group_id = ? AND m.expect_reply = 1 AND m.reply_cycle = 0 AND m.held IS NULL
                 AND m.reply_resolved_at IS NULL AND m.reply_timed_out_at IS NULL
                 AND m.from_conversation_id IS NOT NULL AND m.to_conversation_id IS NOT NULL
                 AND (t.task_role IS NULL OR t.task_role != 'discovery')
               ORDER BY m.seq ASC`,
            )
            .all(groupId)
        : this.db
            .prepare(
              `SELECT m.group_id, m.seq, m.from_conversation_id, m.from_title, m.to_conversation_id, m.to_title, m.created_at
               FROM task_messages m
               JOIN conversations t ON t.id = m.to_conversation_id AND t.group_id = m.group_id
               WHERE m.expect_reply = 1 AND m.reply_cycle = 0 AND m.held IS NULL
                 AND m.reply_resolved_at IS NULL AND m.reply_timed_out_at IS NULL
                 AND m.from_conversation_id IS NOT NULL AND m.to_conversation_id IS NOT NULL
                 AND (t.task_role IS NULL OR t.task_role != 'discovery')
               ORDER BY m.seq ASC`,
            )
            .all()
    ) as {
      group_id: string;
      seq: number;
      from_conversation_id: string;
      from_title: string | null;
      to_conversation_id: string;
      to_title: string | null;
      created_at: number;
    }[];
    return rows.map((r) => ({
      groupId: r.group_id,
      seq: r.seq,
      from: r.from_conversation_id,
      fromTitle: r.from_title ?? '',
      to: r.to_conversation_id,
      toTitle: r.to_title ?? '',
      createdAt: r.created_at,
    }));
  }

  /** Timed-out `expect-reply` rows whose sender has not yet been handed back (`reply_timeout_handed_at IS NULL`). */
  pendingReplyTimeouts(senderConvId?: string): {
    groupId: string;
    seq: number;
    from: string;
    to: string;
    toTitle: string;
    sentAt: number;
    timedOutAt: number;
  }[] {
    const rows = (
      senderConvId
        ? this.db
            .prepare(
              `SELECT group_id, seq, from_conversation_id, to_conversation_id, to_title, created_at, reply_timed_out_at
               FROM task_messages
               WHERE from_conversation_id = ? AND reply_timed_out_at IS NOT NULL
                 AND reply_timeout_handed_at IS NULL AND reply_resolved_at IS NULL
               ORDER BY reply_timed_out_at ASC, seq ASC`,
            )
            .all(senderConvId)
        : this.db
            .prepare(
              `SELECT group_id, seq, from_conversation_id, to_conversation_id, to_title, created_at, reply_timed_out_at
               FROM task_messages
               WHERE reply_timed_out_at IS NOT NULL AND reply_timeout_handed_at IS NULL AND reply_resolved_at IS NULL
                 AND from_conversation_id IS NOT NULL AND to_conversation_id IS NOT NULL
               ORDER BY reply_timed_out_at ASC, seq ASC`,
            )
            .all()
    ) as {
      group_id: string;
      seq: number;
      from_conversation_id: string;
      to_conversation_id: string;
      to_title: string | null;
      created_at: number;
      reply_timed_out_at: number;
    }[];
    return rows.map((r) => ({
      groupId: r.group_id,
      seq: r.seq,
      from: r.from_conversation_id,
      to: r.to_conversation_id,
      toTitle: r.to_title ?? '',
      sentAt: r.created_at,
      timedOutAt: r.reply_timed_out_at,
    }));
  }

  /** Timed-out open `expect-reply` rows for a group (or all groups), for RFC-003's attention digest. */
  timedOutReplyEvents(groupId?: string): {
    groupId: string;
    seq: number;
    from: string;
    to: string;
    toTitle: string;
    sentAt: number;
    timedOutAt: number;
  }[] {
    const rows = (
      groupId
        ? this.db
            .prepare(
              `SELECT group_id, seq, from_conversation_id, to_conversation_id, to_title, created_at, reply_timed_out_at
               FROM task_messages
               WHERE group_id = ? AND reply_timed_out_at IS NOT NULL AND reply_resolved_at IS NULL
                 AND from_conversation_id IS NOT NULL AND to_conversation_id IS NOT NULL
               ORDER BY reply_timed_out_at ASC, seq ASC`,
            )
            .all(groupId)
        : this.db
            .prepare(
              `SELECT group_id, seq, from_conversation_id, to_conversation_id, to_title, created_at, reply_timed_out_at
               FROM task_messages
               WHERE reply_timed_out_at IS NOT NULL AND reply_resolved_at IS NULL
                 AND from_conversation_id IS NOT NULL AND to_conversation_id IS NOT NULL
               ORDER BY reply_timed_out_at ASC, seq ASC`,
            )
            .all()
    ) as {
      group_id: string;
      seq: number;
      from_conversation_id: string;
      to_conversation_id: string;
      to_title: string | null;
      created_at: number;
      reply_timed_out_at: number;
    }[];
    return rows.map((r) => ({
      groupId: r.group_id,
      seq: r.seq,
      from: r.from_conversation_id,
      to: r.to_conversation_id,
      toTitle: r.to_title ?? '',
      sentAt: r.created_at,
      timedOutAt: r.reply_timed_out_at,
    }));
  }

  /** Fetch one raw `task_messages` row by `(groupId, seq)` to re-verify open reply expectation before acting on a timer. */
  taskMessageRow(groupId: string, seq: number): TaskMessageRow | undefined {
    return this.db.prepare('SELECT * FROM task_messages WHERE group_id = ? AND seq = ?').get(groupId, seq) as unknown as
      TaskMessageRow | undefined;
  }

  /**
   * Insert a zero-model server reminder message for an open `expect-reply` (RFC-002 §3.3.3):
   * - Copies ONLY the three permission/provenance columns (`from_permission`, `from_unattended`, `from_refuse_approvals`),
   *   keeping NULL as NULL (fail-closed in `pendingTaskWake()`).
   * - Sets `expect_reply = 0`, `reply_cycle = 0`, `held = NULL`, `reminder_of = origSeq`.
   * - NEVER calls `markExpectRepliesResolved()` (a reminder is not a reply and cannot close a reverse expectation).
   */
  postReplyReminder(groupId: string, origSeq: number, text: string, now = Date.now()): { seq: number; to: string } | undefined {
    const orig = this.taskMessageRow(groupId, origSeq);
    if (
      !orig ||
      orig.expect_reply !== 1 ||
      orig.reply_resolved_at !== null ||
      orig.held !== null ||
      orig.reply_timed_out_at != null ||
      !orig.from_conversation_id ||
      !orig.to_conversation_id
    ) {
      return undefined;
    }
    const id = `tm_${randomBytes(6).toString('hex')}`;
    return transaction(this.db, () => {
      const historyOrder = this.nextTaskHistoryOrder(groupId);
      const res = this.db
        .prepare(
          `INSERT INTO task_messages (
             id, group_id, from_conversation_id, from_title, from_name,
             from_permission, from_unattended, from_refuse_approvals,
             to_conversation_id, to_title, to_user, text, handoff,
             expect_reply, reply_cycle, reply_resolved_at, reminder_of,
             created_at, history_order, held
           )
           VALUES (?, ?, ?, ?, 'Harness Relay', ?, ?, ?, ?, ?, 0, ?, NULL, 0, 0, NULL, ?, ?, ?, NULL)`,
        )
        .run(
          id,
          groupId,
          orig.from_conversation_id,
          orig.from_title,
          orig.from_permission,
          orig.from_unattended,
          orig.from_refuse_approvals ?? 0,
          orig.to_conversation_id,
          orig.to_title,
          text,
          origSeq,
          now,
          historyOrder,
        );
      this.trimTaskHistory(groupId);
      return { seq: Number(res.lastInsertRowid), to: orig.to_conversation_id! };
    });
  }

  /** Idempotently mark an open `expect-reply` as timed out (`reply_timed_out_at`). Returns true on first transition. */
  markReplyTimedOut(groupId: string, seq: number, now = Date.now()): boolean {
    return (
      Number(
        this.db
          .prepare(
            `UPDATE task_messages
             SET reply_timed_out_at = ?
             WHERE group_id = ? AND seq = ? AND expect_reply = 1 AND reply_resolved_at IS NULL AND held IS NULL AND reply_timed_out_at IS NULL`,
          )
          .run(now, groupId, seq).changes,
      ) > 0
    );
  }

  /** Idempotently record that the sender was handed back for this timed-out `expect-reply`. */
  markReplyTimeoutHanded(groupId: string, seq: number, now = Date.now()): boolean {
    return (
      Number(
        this.db
          .prepare(
            `UPDATE task_messages
             SET reply_timeout_handed_at = ?
             WHERE group_id = ? AND seq = ? AND reply_timed_out_at IS NOT NULL AND reply_timeout_handed_at IS NULL`,
          )
          .run(now, groupId, seq).changes,
      ) > 0
    );
  }

  /** Persisted baseline timestamp when reply clocks were first enabled on this database (avoids instant mass timeouts on upgrade). */
  replyClockUpgradeAt(now = Date.now()): number {
    const row = this.db.prepare("SELECT value FROM app_settings WHERE key = 'reply_clock_upgrade_at'").get() as
      { value: string } | undefined;
    const parsed = row ? Number(row.value) : NaN;
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    this.db.prepare("INSERT OR IGNORE INTO app_settings (key, value) VALUES ('reply_clock_upgrade_at', ?)").run(String(now));
    return now;
  }

  /** Last task board view shown to `(convId, agentId)` for `<task_delta>` diffs. */
  agentTaskView(convId: string, agentId: string): { groupId: string; digest: string; view: TaskBoardView } | undefined {
    const row = this.db
      .prepare('SELECT group_id, digest, view FROM agent_task_views WHERE conversation_id = ? AND agent_id = ?')
      .get(convId, agentId) as { group_id: string; digest: string; view: string } | undefined;
    if (!row) return undefined;
    const parsed = parseJson<TaskBoardView | undefined>(row.view, undefined);
    return parsed ? { groupId: row.group_id, digest: row.digest, view: parsed } : undefined;
  }

  /** Save the task board view shown to `(convId, agentId)` (committed alongside `agent_seen` on turn success). */
  saveAgentTaskView(convId: string, agentId: string, groupId: string, digest: string, view: TaskBoardView, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO agent_task_views (conversation_id, agent_id, group_id, digest, view, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id, agent_id) DO UPDATE SET
           group_id = excluded.group_id, digest = excluded.digest, view = excluded.view, updated_at = excluded.updated_at`,
      )
      .run(convId, agentId, groupId, digest, JSON.stringify(view), now);
  }

  /** Whether a reply from `fromConvId` to `toConvId` is currently buffered in `HELD_SENDING` (e.g. parallel teammate). */
  hasSendingReply(groupId: string, fromConvId: string, toConvId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM task_messages
           WHERE group_id = ? AND from_conversation_id = ? AND to_conversation_id = ? AND to_user = 0 AND held = ${HELD_SENDING}
           LIMIT 1`,
        )
        .get(groupId, fromConvId, toConvId),
    );
  }

  /**
   * Open `expect-reply` wait-for graph for `groupId`: maps each waiting sender thread id to the active project
   * thread ids it awaits a reply from. `includeSending` also includes messages buffered in `HELD_SENDING` so
   * multi-block replies in the same turn cannot introduce a wait-for cycle.
   */
  openReplyWaitGraph(groupId: string, includeSending = false): Map<string, string[]> {
    const heldClause = includeSending ? `(m.held IS NULL OR m.held = ${HELD_SENDING})` : 'm.held IS NULL';
    const rows = this.db
      .prepare(
        `SELECT DISTINCT m.from_conversation_id AS sender, m.to_conversation_id AS target
         FROM task_messages m
         JOIN conversations f ON f.id = m.from_conversation_id AND f.group_id = m.group_id
         JOIN conversations t ON t.id = m.to_conversation_id AND t.group_id = m.group_id
         WHERE m.group_id = ?
           AND m.to_user = 0
           AND m.expect_reply = 1
           AND m.reply_resolved_at IS NULL
           AND m.seq > COALESCE(f.task_joined_seq, 0)
           AND m.seq > COALESCE(t.task_joined_seq, 0)
           AND (t.task_role IS NULL OR t.task_role != 'discovery')
           AND ${heldClause}`,
      )
      .all(groupId) as { sender: string; target: string }[];
    const graph = new Map<string, string[]>();
    for (const r of rows) {
      if (this.deleted.has(r.sender) || this.deleted.has(r.target) || r.sender === r.target) continue;
      const list = graph.get(r.sender) ?? [];
      list.push(r.target);
      graph.set(r.sender, list);
    }
    return graph;
  }

  /** Reverse of `openReplyWaitGraph()`: maps each target thread id to the active project thread ids awaiting its reply. */
  openReplyExpectationsFor(groupId: string): Map<string, string[]> {
    const rev = new Map<string, string[]>();
    for (const [sender, targets] of this.openReplyWaitGraph(groupId, false)) {
      for (const target of targets) {
        const list = rev.get(target) ?? [];
        list.push(sender);
        rev.set(target, list);
      }
    }
    return rev;
  }

  /** How many messages a task holds for the user's review (`TaskMessage.held`). */
  heldTaskMessages(groupId: string, from: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM task_messages WHERE group_id = ? AND from_conversation_id = ? AND held = ${HELD_REVIEW}`)
      .get(groupId, from) as { n: number };
    return row.n;
  }

  /**
   * The first message of a lead-planned (or user-deferred) chat that waits for the tasks it depends on (`TaskThread.held`),
   * kept until it is sent or discarded (`dropTaskOpening()`).
   */
  holdTaskOpening(groupId: string, convId: string, message: string, suggested: boolean, lang?: Lang, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO task_openings (conversation_id, group_id, message, suggested, lang, created_at, last_error, failed_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)
         ON CONFLICT(conversation_id) DO UPDATE SET
           message = excluded.message,
           suggested = excluded.suggested,
           lang = excluded.lang,
           last_error = NULL,
           failed_at = NULL`,
      )
      .run(convId, groupId, message, suggested ? 1 : 0, nul(lang), now);
  }

  /** Records why delivering a held opening failed, so the board and For me to handle surface it for retry. */
  recordTaskOpeningError(convId: string, error: string, now = Date.now()): void {
    this.db
      .prepare('UPDATE task_openings SET last_error = ?, failed_at = ? WHERE conversation_id = ?')
      .run(error.slice(0, 500), now, convId);
  }

  /** Clears a previous delivery error before retrying a held opening. */
  clearTaskOpeningError(convId: string): void {
    this.db.prepare('UPDATE task_openings SET last_error = NULL, failed_at = NULL WHERE conversation_id = ?').run(convId);
  }

  /** The projects with a chat whose first message waits (`holdTaskOpening()`). */
  taskOpeningGroups(): string[] {
    return (this.db.prepare('SELECT DISTINCT group_id FROM task_openings').all() as { group_id: string }[]).map((r) => r.group_id);
  }

  /**
   * Durably taints any pending `task_openings` rows in `groupId` that depend on `depConvId` with
   * unattended provenance, preserving the earliest `unattended_source` and OR-ing `refuse_approvals`.
   */
  taintTaskOpeningsDependingOn(groupId: string, depConvId: string, taint: { unattended: string; refuseApprovals?: boolean }): void {
    this.db
      .prepare(
        `UPDATE task_openings
            SET unattended_source = COALESCE(unattended_source, ?),
                refuse_approvals = MAX(refuse_approvals, ?)
          WHERE group_id = ?
            AND conversation_id IN (
              SELECT conversation_id FROM task_dependencies WHERE group_id = ? AND depends_on = ?
            )`,
      )
      .run(taint.unattended, taint.refuseApprovals ? 1 : 0, groupId, groupId, depConvId);
  }

  /**
   * The first messages a project's chats wait with, the oldest first (`holdTaskOpening()`), each with the language it
   * was planned in (`lang`, when known), which its sending speaks whatever started it.
   */
  taskOpenings(groupId: string): {
    convId: string;
    message: string;
    suggested: boolean;
    lang?: Lang;
    lastError?: string;
    failedAt?: number;
    unattended?: string;
    refuseApprovals?: boolean;
  }[] {
    const rows = this.db
      .prepare(
        'SELECT conversation_id, message, suggested, lang, last_error, failed_at, unattended_source, refuse_approvals FROM task_openings WHERE group_id = ? ORDER BY created_at, conversation_id',
      )
      .all(groupId) as {
      conversation_id: string;
      message: string;
      suggested: number;
      lang: string | null;
      last_error: string | null;
      failed_at: number | null;
      unattended_source: string | null;
      refuse_approvals: number;
    }[];
    return rows
      .filter((r) => !this.deleted.has(r.conversation_id))
      .map((r) => ({
        convId: r.conversation_id,
        message: r.message,
        suggested: r.suggested === 1,
        ...(r.lang === 'en' || r.lang === 'zh-TW' ? { lang: r.lang } : {}),
        ...(r.last_error ? { lastError: r.last_error } : {}),
        ...(r.failed_at !== null ? { failedAt: r.failed_at } : {}),
        ...(r.unattended_source ? { unattended: r.unattended_source } : {}),
        ...(r.refuse_approvals ? { refuseApprovals: true } : {}),
      }));
  }

  /** A single chat's pending held opening, if any. */
  taskOpening(convId: string):
    | {
        groupId: string;
        convId: string;
        message: string;
        suggested: boolean;
        lang?: Lang;
        lastError?: string;
        failedAt?: number;
        unattended?: string;
        refuseApprovals?: boolean;
      }
    | undefined {
    if (this.deleted.has(convId)) return undefined;
    const r = this.db
      .prepare(
        'SELECT group_id, conversation_id, message, suggested, lang, last_error, failed_at, unattended_source, refuse_approvals FROM task_openings WHERE conversation_id = ?',
      )
      .get(convId) as
      | {
          group_id: string;
          conversation_id: string;
          message: string;
          suggested: number;
          lang: string | null;
          last_error: string | null;
          failed_at: number | null;
          unattended_source: string | null;
          refuse_approvals: number;
        }
      | undefined;
    if (!r) return undefined;
    return {
      groupId: r.group_id,
      convId: r.conversation_id,
      message: r.message,
      suggested: r.suggested === 1,
      ...(r.lang === 'en' || r.lang === 'zh-TW' ? { lang: r.lang } : {}),
      ...(r.last_error ? { lastError: r.last_error } : {}),
      ...(r.failed_at !== null ? { failedAt: r.failed_at } : {}),
      ...(r.unattended_source ? { unattended: r.unattended_source } : {}),
      ...(r.refuse_approvals ? { refuseApprovals: true } : {}),
    };
  }

  /** The first message a chat waited with is sent (or the chat is gone): it waits no more. Whether it waited. */
  dropTaskOpening(convId: string): boolean {
    return this.db.prepare('DELETE FROM task_openings WHERE conversation_id = ?').run(convId).changes > 0;
  }

  /** Only messages addressed to the user can be handled. Repeated requests preserve the first timestamp. */
  handleTaskMessage(groupId: string, id: string, now = Date.now()): boolean {
    return this.runTaskTx((pruned) => {
      const row = this.db.prepare('SELECT handled_at FROM task_messages WHERE group_id = ? AND id = ? AND to_user = 1').get(groupId, id);
      if (!row) return false;
      if (row.handled_at === null) {
        this.db
          .prepare('UPDATE task_messages SET handled_at = ?, history_order = ? WHERE group_id = ? AND id = ?')
          .run(now, this.nextTaskHistoryOrder(groupId), groupId, id);
        this.trimTaskHistory(groupId, pruned);
      }
      return true;
    });
  }

  /** The board preview or all retained messages for search, in original send order. */
  taskMessages(groupId: string, limit: number | 'all' = TASK_LIMITS.messagesShown): TaskMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM task_messages WHERE group_id = ? ORDER BY seq DESC LIMIT ?')
      .all(groupId, limit === 'all' ? -1 : limit) as unknown as TaskMessageRow[];
    return this.hydrateTaskMessageAsks(groupId, rows.reverse().map(messageOfRow));
  }

  /** Lists recent and active Ask-the-Project Q&A threads ordered by `updated_at DESC`, immune to the 100-message preview cap. */
  private projectAskList(groupId: string, limit = 50): ProjectAskBoardItem[] {
    const rows = this.db
      .prepare(
        `SELECT t.id AS thread_id,
                t.message_id AS message_id,
                t.updated_at AS updated_at,
                (SELECT COUNT(*) FROM project_ask_messages m WHERE m.thread_id = t.id AND m.role = 'user') AS turns,
                (SELECT m2.status FROM project_ask_messages m2
                 WHERE m2.thread_id = t.id AND m2.role = 'agent'
                 ORDER BY m2.seq DESC LIMIT 1) AS latest_status,
                (SELECT m3.text FROM project_ask_messages m3
                 WHERE m3.thread_id = t.id AND m3.role = 'user'
                 ORDER BY m3.seq ASC LIMIT 1) AS first_text,
                (SELECT m4.attachments_json FROM project_ask_messages m4
                 WHERE m4.thread_id = t.id AND m4.role = 'user'
                 ORDER BY m4.seq ASC LIMIT 1) AS first_attachments_json
         FROM project_ask_threads t
         WHERE t.group_id = ?
         ORDER BY t.updated_at DESC
         LIMIT ?`,
      )
      .all(groupId, limit) as {
      thread_id: string;
      message_id: string;
      updated_at: number;
      turns: number;
      latest_status: ProjectAskMessageStatus | null;
      first_text: string | null;
      first_attachments_json: string | null;
    }[];
    return rows.map((r) => {
      const text = (r.first_text ?? '').trim();
      const attachments =
        !text && r.first_attachments_json ? parseJson<AttachmentPart[] | undefined>(r.first_attachments_json, undefined) : undefined;
      return {
        threadId: r.thread_id,
        messageId: r.message_id,
        question: text || attachments?.map((a) => a.name).join(', ') || '',
        status: r.latest_status ?? 'done',
        turns: Number(r.turns ?? 1),
        updatedAt: Number(r.updated_at),
      };
    });
  }

  /** Hydrates lightweight Ask-the-Project thread status summaries onto `toLead` project messages. */
  private hydrateTaskMessageAsks(groupId: string, messages: TaskMessage[]): TaskMessage[] {
    const askIds = [...new Set(messages.map((m) => m.askId).filter((id): id is string => Boolean(id)))];
    if (!askIds.length) return messages;
    const placeholders = askIds.map(() => '?').join(', ');
    const threads = this.db
      .prepare(
        `SELECT id, lead_provider, lead_name, updated_at
         FROM project_ask_threads
         WHERE group_id = ? AND id IN (${placeholders})`,
      )
      .all(groupId, ...askIds) as { id: string; lead_provider: Provider; lead_name: string; updated_at: number }[];
    if (!threads.length) return messages;
    const stats = this.db
      .prepare(
        `SELECT thread_id,
                SUM(CASE WHEN role = 'user' THEN 1 ELSE 0 END) AS turns,
                (SELECT m2.status FROM project_ask_messages m2
                 WHERE m2.thread_id = project_ask_messages.thread_id AND m2.role = 'agent'
                 ORDER BY m2.seq DESC LIMIT 1) AS latest_status,
                (SELECT m3.attachments_json FROM project_ask_messages m3
                 WHERE m3.thread_id = project_ask_messages.thread_id AND m3.role = 'user'
                 ORDER BY m3.seq ASC LIMIT 1) AS first_attachments_json
         FROM project_ask_messages
         WHERE group_id = ? AND thread_id IN (${placeholders})
         GROUP BY thread_id`,
      )
      .all(groupId, ...askIds) as {
      thread_id: string;
      turns: number;
      latest_status: ProjectAskMessageStatus | null;
      first_attachments_json: string | null;
    }[];
    const statById = new Map(stats.map((s) => [s.thread_id, s]));
    const summaryById = new Map<string, ProjectAskSummary>();
    for (const th of threads) {
      const st = statById.get(th.id);
      const attachments = st?.first_attachments_json
        ? parseJson<AttachmentPart[] | undefined>(st.first_attachments_json, undefined)
        : undefined;
      summaryById.set(th.id, {
        threadId: th.id,
        status: st?.latest_status ?? 'done',
        turns: Number(st?.turns ?? 1),
        leadProvider: th.lead_provider,
        leadName: th.lead_name,
        updatedAt: Number(th.updated_at),
        ...(attachments?.length ? { attachments } : {}),
      });
    }
    return messages.map((m) => {
      const ask = m.askId ? summaryById.get(m.askId) : undefined;
      return ask ? { ...m, ask } : m;
    });
  }

  /**
   * Creates a persisted read-only Ask-the-Project thread alongside its `You → Lead member` row in `task_messages`
   * and its initial user question + streaming agent placeholder message, atomically.
   */
  createProjectAsk(
    groupId: string,
    opts: {
      threadId?: string;
      question: string;
      attachments?: AttachmentPart[];
      leadProvider: Provider;
      leadName: string;
      lang?: Lang;
      now?: number;
    },
  ): { thread: ProjectAskThread; message: TaskMessage; agentMessageId: string } {
    const now = opts.now ?? Date.now();
    return this.runTaskTx((pruned) => {
      const threadId = opts.threadId ?? randomUUID();
      const userMsgId = randomUUID();
      const agentMsgId = randomUUID();
      const sent = this.insertTaskMessageRow(groupId, { toLead: true, askId: threadId, text: opts.question }, now, pruned);
      this.db
        .prepare(
          `INSERT INTO project_ask_threads (id, group_id, message_id, lead_provider, lead_name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(threadId, groupId, sent.id, opts.leadProvider, opts.leadName, now, now);
      this.db
        .prepare(
          `INSERT INTO project_ask_messages (id, thread_id, group_id, seq, role, text, attachments_json, status, error, suggested_tasks_json, created_at)
           VALUES (?, ?, ?, 1, 'user', ?, ?, 'done', NULL, NULL, ?)`,
        )
        .run(userMsgId, threadId, groupId, opts.question, opts.attachments?.length ? JSON.stringify(opts.attachments) : null, now);
      this.db
        .prepare(
          `INSERT INTO project_ask_messages (id, thread_id, group_id, seq, role, text, attachments_json, status, error, suggested_tasks_json, resumes, lang, created_at)
           VALUES (?, ?, ?, 2, 'agent', '', NULL, 'streaming', NULL, NULL, 0, ?, ?)`,
        )
        .run(agentMsgId, threadId, groupId, nul(opts.lang), now);
      const thread = this.projectAskThread(groupId, threadId)!;
      const summary: ProjectAskSummary = {
        threadId,
        status: 'streaming',
        turns: 1,
        leadProvider: opts.leadProvider,
        leadName: opts.leadName,
        ...(opts.attachments?.length ? { attachments: opts.attachments } : {}),
      };
      return { thread, message: { ...sent, ask: summary }, agentMessageId: agentMsgId };
    });
  }

  /**
   * Appends a follow-up question + streaming lead answer placeholder to an existing persisted Ask-the-Project thread.
   * Returns `'not-found'` if the thread does not belong to `groupId`, or `'busy'` if an answer is already streaming.
   */
  appendProjectAskTurn(
    groupId: string,
    threadId: string,
    opts: { question: string; attachments?: AttachmentPart[]; leadProvider: Provider; leadName: string; lang?: Lang; now?: number },
  ): { ok: true; thread: ProjectAskThread; agentMessageId: string } | { ok: false; reason: 'not-found' | 'busy' } {
    const now = opts.now ?? Date.now();
    return transaction(this.db, () => {
      const existing = this.db.prepare('SELECT id FROM project_ask_threads WHERE id = ? AND group_id = ?').get(threadId, groupId) as
        { id: string } | undefined;
      if (!existing) return { ok: false as const, reason: 'not-found' as const };
      const streaming = this.db
        .prepare(`SELECT 1 FROM project_ask_messages WHERE thread_id = ? AND status = 'streaming' LIMIT 1`)
        .get(threadId);
      if (streaming) return { ok: false as const, reason: 'busy' as const };
      const seqRow = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM project_ask_messages WHERE thread_id = ?').get(threadId) as {
        n: number;
      };
      const nextSeq = Number(seqRow.n);
      const userMsgId = randomUUID();
      const agentMsgId = randomUUID();
      this.db
        .prepare(
          `INSERT INTO project_ask_messages (id, thread_id, group_id, seq, role, text, attachments_json, status, error, suggested_tasks_json, created_at)
           VALUES (?, ?, ?, ?, 'user', ?, ?, 'done', NULL, NULL, ?)`,
        )
        .run(
          userMsgId,
          threadId,
          groupId,
          nextSeq + 1,
          opts.question,
          opts.attachments?.length ? JSON.stringify(opts.attachments) : null,
          now,
        );
      this.db
        .prepare(
          `INSERT INTO project_ask_messages (id, thread_id, group_id, seq, role, text, attachments_json, status, error, suggested_tasks_json, resumes, lang, created_at)
           VALUES (?, ?, ?, ?, 'agent', '', NULL, 'streaming', NULL, NULL, 0, ?, ?)`,
        )
        .run(agentMsgId, threadId, groupId, nextSeq + 2, nul(opts.lang), now);
      this.db
        .prepare(
          `UPDATE project_ask_threads SET lead_provider = ?, lead_name = ?, updated_at = MAX(updated_at + 1, ?) WHERE id = ? AND group_id = ?`,
        )
        .run(opts.leadProvider, opts.leadName, now, threadId, groupId);
      this.db
        .prepare(
          `UPDATE conversation_groups SET task_updated_at = MAX(COALESCE(task_updated_at, 0), ?) WHERE id = ? AND task_since IS NOT NULL`,
        )
        .run(now, groupId);
      const thread = this.projectAskThread(groupId, threadId)!;
      return { ok: true as const, thread, agentMessageId: agentMsgId };
    });
  }

  /**
   * Edits an earlier user question in a persisted Ask-the-Project thread, drops its previous answer and any
   * subsequent turns, preserves any attachments kept on the edited message, syncs the originating
   * `task_messages` row when editing the first question, and appends a fresh streaming lead placeholder.
   */
  editProjectAskTurn(
    groupId: string,
    threadId: string,
    opts: { messageId: string; question: string; leadProvider: Provider; leadName: string; lang?: Lang; now?: number },
  ):
    | {
        ok: true;
        thread: ProjectAskThread;
        agentMessageId: string;
        keptAttachments: AttachmentPart[];
        droppedAttachments: AttachmentPart[];
        taskMessageId: string;
        isFirstQuestion: boolean;
      }
    | { ok: false; reason: 'not-found' | 'busy' | 'empty' } {
    const now = opts.now ?? Date.now();
    return transaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT id, message_id FROM project_ask_threads WHERE id = ? AND group_id = ?')
        .get(threadId, groupId) as { id: string; message_id: string } | undefined;
      if (!existing) return { ok: false as const, reason: 'not-found' as const };
      const streaming = this.db
        .prepare(`SELECT 1 FROM project_ask_messages WHERE thread_id = ? AND group_id = ? AND status = 'streaming' LIMIT 1`)
        .get(threadId, groupId);
      if (streaming) return { ok: false as const, reason: 'busy' as const };
      const target = this.db
        .prepare('SELECT seq, role, attachments_json FROM project_ask_messages WHERE id = ? AND thread_id = ? AND group_id = ?')
        .get(opts.messageId, threadId, groupId) as { seq: number; role: string; attachments_json: string | null } | undefined;
      if (!target || target.role !== 'user') return { ok: false as const, reason: 'not-found' as const };
      const keptAttachments = target.attachments_json
        ? (parseJson<AttachmentPart[] | undefined>(target.attachments_json, undefined) ?? [])
        : [];
      if (!projectAskHasContent(Boolean(opts.question.trim()), keptAttachments.length > 0)) {
        return { ok: false as const, reason: 'empty' as const };
      }
      const seq = Number(target.seq);
      const droppedRows = this.db
        .prepare(
          'SELECT attachments_json FROM project_ask_messages WHERE thread_id = ? AND group_id = ? AND seq > ? AND attachments_json IS NOT NULL',
        )
        .all(threadId, groupId, seq) as { attachments_json: string }[];
      const keptIds = new Set(keptAttachments.map((a) => a.id));
      const droppedAttachments = droppedRows
        .flatMap((r) => parseJson<AttachmentPart[] | undefined>(r.attachments_json, undefined) ?? [])
        .filter((a) => !keptIds.has(a.id));
      const hasEarlierUser = Boolean(
        this.db
          .prepare(`SELECT 1 FROM project_ask_messages WHERE thread_id = ? AND group_id = ? AND role = 'user' AND seq < ? LIMIT 1`)
          .get(threadId, groupId, seq),
      );
      const isFirstQuestion = !hasEarlierUser;
      const agentMsgId = randomUUID();
      this.db.prepare('DELETE FROM project_ask_messages WHERE thread_id = ? AND group_id = ? AND seq > ?').run(threadId, groupId, seq);
      this.db
        .prepare('UPDATE project_ask_messages SET text = ?, created_at = ? WHERE id = ? AND thread_id = ? AND group_id = ?')
        .run(opts.question, now, opts.messageId, threadId, groupId);
      if (isFirstQuestion) {
        this.db
          .prepare('UPDATE task_messages SET text = ? WHERE id = ? AND group_id = ? AND to_lead = 1')
          .run(opts.question, existing.message_id, groupId);
      }
      this.db
        .prepare(
          `INSERT INTO project_ask_messages (id, thread_id, group_id, seq, role, text, attachments_json, status, error, suggested_tasks_json, resumes, lang, created_at)
           VALUES (?, ?, ?, ?, 'agent', '', NULL, 'streaming', NULL, NULL, 0, ?, ?)`,
        )
        .run(agentMsgId, threadId, groupId, seq + 1, nul(opts.lang), now);
      this.db
        .prepare(
          `UPDATE project_ask_threads SET lead_provider = ?, lead_name = ?, updated_at = MAX(updated_at + 1, ?) WHERE id = ? AND group_id = ?`,
        )
        .run(opts.leadProvider, opts.leadName, now, threadId, groupId);
      this.db
        .prepare(
          `UPDATE conversation_groups SET task_updated_at = MAX(COALESCE(task_updated_at, 0), ?) WHERE id = ? AND task_since IS NOT NULL`,
        )
        .run(now, groupId);
      const thread = this.projectAskThread(groupId, threadId)!;
      return {
        ok: true as const,
        thread,
        agentMessageId: agentMsgId,
        keptAttachments,
        droppedAttachments,
        taskMessageId: existing.message_id,
        isFirstQuestion,
      };
    });
  }

  /**
   * Atomically replaces a failed/stopped agent answer in an Ask-the-Project thread with a fresh
   * streaming placeholder (new ID, `resumes = 0`) at the exact same `seq`, preserving the preceding
   * user question, all attachments, and any other turns in the thread.
   */
  retryProjectAskTurn(
    groupId: string,
    threadId: string,
    opts: { messageId: string; leadProvider: Provider; leadName: string; lang?: Lang; now?: number },
  ):
    | {
        ok: true;
        thread: ProjectAskThread;
        agentMessageId: string;
        question: string;
        attachments: AttachmentPart[];
        taskMessageId: string;
        isFirstQuestion: boolean;
      }
    | { ok: false; reason: 'not-found' | 'busy' | 'not-retryable' } {
    const now = opts.now ?? Date.now();
    return transaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT id, message_id FROM project_ask_threads WHERE id = ? AND group_id = ?')
        .get(threadId, groupId) as { id: string; message_id: string } | undefined;
      if (!existing) return { ok: false as const, reason: 'not-found' as const };
      const streaming = this.db
        .prepare(`SELECT 1 FROM project_ask_messages WHERE thread_id = ? AND group_id = ? AND status = 'streaming' LIMIT 1`)
        .get(threadId, groupId);
      if (streaming) return { ok: false as const, reason: 'busy' as const };
      const target = this.db
        .prepare('SELECT seq, role, status FROM project_ask_messages WHERE id = ? AND thread_id = ? AND group_id = ?')
        .get(opts.messageId, threadId, groupId) as { seq: number; role: string; status: ProjectAskMessageStatus } | undefined;
      if (!target) return { ok: false as const, reason: 'not-found' as const };
      if (target.role !== 'agent' || (target.status !== 'error' && target.status !== 'aborted')) {
        return { ok: false as const, reason: 'not-retryable' as const };
      }
      const seq = Number(target.seq);
      const userRow = this.db
        .prepare(
          `SELECT seq, text, attachments_json FROM project_ask_messages
           WHERE thread_id = ? AND group_id = ? AND role = 'user' AND seq < ?
           ORDER BY seq DESC LIMIT 1`,
        )
        .get(threadId, groupId, seq) as { seq: number; text: string; attachments_json: string | null } | undefined;
      if (!userRow) return { ok: false as const, reason: 'not-retryable' as const };
      const attachments = userRow.attachments_json
        ? (parseJson<AttachmentPart[] | undefined>(userRow.attachments_json, undefined) ?? [])
        : [];
      if (!projectAskHasContent(Boolean(userRow.text.trim()), attachments.length > 0)) {
        return { ok: false as const, reason: 'not-retryable' as const };
      }
      const hasEarlierUser = Boolean(
        this.db
          .prepare(`SELECT 1 FROM project_ask_messages WHERE thread_id = ? AND group_id = ? AND role = 'user' AND seq < ? LIMIT 1`)
          .get(threadId, groupId, Number(userRow.seq)),
      );
      const agentMsgId = randomUUID();
      this.db
        .prepare('DELETE FROM project_ask_messages WHERE id = ? AND thread_id = ? AND group_id = ?')
        .run(opts.messageId, threadId, groupId);
      this.db
        .prepare(
          `INSERT INTO project_ask_messages (id, thread_id, group_id, seq, role, text, attachments_json, status, error, notices_json, suggested_tasks_json, resumes, lang, created_at)
           VALUES (?, ?, ?, ?, 'agent', '', NULL, 'streaming', NULL, NULL, NULL, 0, ?, ?)`,
        )
        .run(agentMsgId, threadId, groupId, seq, nul(opts.lang), now);
      this.db
        .prepare(
          `UPDATE project_ask_threads SET lead_provider = ?, lead_name = ?, updated_at = MAX(updated_at + 1, ?) WHERE id = ? AND group_id = ?`,
        )
        .run(opts.leadProvider, opts.leadName, now, threadId, groupId);
      this.db
        .prepare(
          `UPDATE conversation_groups SET task_updated_at = MAX(COALESCE(task_updated_at, 0), ?) WHERE id = ? AND task_since IS NOT NULL`,
        )
        .run(now, groupId);
      const thread = this.projectAskThread(groupId, threadId)!;
      return {
        ok: true as const,
        thread,
        agentMessageId: agentMsgId,
        question: userRow.text,
        attachments,
        taskMessageId: existing.message_id,
        isFirstQuestion: !hasEarlierUser,
      };
    });
  }

  /** Lists streaming Ask-the-Project agent messages left behind by a server stop/crash, ordered oldest first. */
  interruptedProjectAsks(): {
    groupId: string;
    threadId: string;
    agentMessageId: string;
    taskMessageId: string;
    isFirstQuestion: boolean;
    question: string;
    attachments: AttachmentPart[];
    resumes: number;
    lang?: Lang;
  }[] {
    const rows = this.db
      .prepare(
        `SELECT m.id, m.thread_id, m.group_id, m.seq, m.resumes, m.lang, t.message_id AS task_message_id
         FROM project_ask_messages m
         JOIN project_ask_threads t ON t.id = m.thread_id AND t.group_id = m.group_id
         WHERE m.role = 'agent' AND m.status = 'streaming'
         ORDER BY m.created_at ASC, m.seq ASC`,
      )
      .all() as {
      id: string;
      thread_id: string;
      group_id: string;
      seq: number;
      resumes: number;
      lang: string | null;
      task_message_id: string;
    }[];
    const userStmt = this.db.prepare(
      `SELECT seq, text, attachments_json FROM project_ask_messages
       WHERE thread_id = ? AND group_id = ? AND role = 'user' AND seq < ?
       ORDER BY seq DESC LIMIT 1`,
    );
    const earlierStmt = this.db.prepare(
      `SELECT 1 FROM project_ask_messages WHERE thread_id = ? AND group_id = ? AND role = 'user' AND seq < ? LIMIT 1`,
    );
    return rows.map((r) => {
      const user = userStmt.get(r.thread_id, r.group_id, Number(r.seq)) as
        { seq: number; text: string; attachments_json: string | null } | undefined;
      const attachments = user?.attachments_json ? (parseJson<AttachmentPart[] | undefined>(user.attachments_json, undefined) ?? []) : [];
      const isFirstQuestion = user ? !Boolean(earlierStmt.get(r.thread_id, r.group_id, Number(user.seq))) : false;
      return {
        groupId: r.group_id,
        threadId: r.thread_id,
        agentMessageId: r.id,
        taskMessageId: r.task_message_id,
        isFirstQuestion,
        question: user?.text ?? '',
        attachments,
        resumes: Number(r.resumes) || 0,
        ...(r.lang === 'en' || r.lang === 'zh-TW' ? { lang: r.lang } : {}),
      };
    });
  }

  /** Atomically increments `resumes` and appends a restart notice on a streaming Ask-the-Project agent message. */
  bumpProjectAskResume(groupId: string, threadId: string, messageId: string, notice: string, now = Date.now()): boolean {
    return transaction(this.db, () => {
      const row = this.db
        .prepare(
          `SELECT notices_json FROM project_ask_messages
           WHERE id = ? AND thread_id = ? AND group_id = ? AND role = 'agent' AND status = 'streaming'`,
        )
        .get(messageId, threadId, groupId) as { notices_json: string | null } | undefined;
      if (!row) return false;
      const prev = row.notices_json ? (parseJson<string[] | undefined>(row.notices_json, undefined) ?? []) : [];
      const res = this.db
        .prepare(
          `UPDATE project_ask_messages
           SET resumes = resumes + 1, notices_json = ?
           WHERE id = ? AND thread_id = ? AND group_id = ? AND status = 'streaming'`,
        )
        .run(JSON.stringify([...prev, notice]), messageId, threadId, groupId);
      if (Number(res.changes) === 0) return false;
      this.db
        .prepare('UPDATE project_ask_threads SET updated_at = MAX(updated_at + 1, ?) WHERE id = ? AND group_id = ?')
        .run(now, threadId, groupId);
      return true;
    });
  }

  /** Appends a recovery notice (retry/switch) to a streaming Ask-the-Project agent message. */
  appendProjectAskNotice(groupId: string, threadId: string, messageId: string, notice: string, now = Date.now()): boolean {
    return transaction(this.db, () => {
      const row = this.db
        .prepare(
          `SELECT notices_json FROM project_ask_messages
           WHERE id = ? AND thread_id = ? AND group_id = ? AND role = 'agent' AND status = 'streaming'`,
        )
        .get(messageId, threadId, groupId) as { notices_json: string | null } | undefined;
      if (!row) return false;
      const prev = row.notices_json ? (parseJson<string[] | undefined>(row.notices_json, undefined) ?? []) : [];
      const res = this.db
        .prepare(
          `UPDATE project_ask_messages
           SET notices_json = ?
           WHERE id = ? AND thread_id = ? AND group_id = ? AND status = 'streaming'`,
        )
        .run(JSON.stringify([...prev, notice]), messageId, threadId, groupId);
      if (Number(res.changes) === 0) return false;
      this.db
        .prepare('UPDATE project_ask_threads SET updated_at = MAX(updated_at + 1, ?) WHERE id = ? AND group_id = ?')
        .run(now, threadId, groupId);
      return true;
    });
  }

  /** Reads a persisted Ask-the-Project thread and all its messages in sequence order. */
  projectAskThread(groupId: string, threadId: string): ProjectAskThread | undefined {
    const row = this.db
      .prepare(
        'SELECT id, group_id, message_id, lead_provider, lead_name, created_at, updated_at FROM project_ask_threads WHERE id = ? AND group_id = ?',
      )
      .get(threadId, groupId) as
      | {
          id: string;
          group_id: string;
          message_id: string;
          lead_provider: Provider;
          lead_name: string;
          created_at: number;
          updated_at: number;
        }
      | undefined;
    if (!row) return undefined;
    const msgs = this.db
      .prepare(
        `SELECT id, seq, role, text, attachments_json, status, error, notices_json, suggested_tasks_json, suggested_adjustment_json, suggested_relays_json, created_at, duration_ms, cost_usd, input_tokens, output_tokens
           FROM project_ask_messages
           WHERE thread_id = ? AND group_id = ?
           ORDER BY seq ASC`,
      )
      .all(threadId, groupId) as {
      id: string;
      seq: number;
      role: 'user' | 'agent';
      text: string;
      attachments_json: string | null;
      status: ProjectAskMessageStatus;
      error: string | null;
      notices_json: string | null;
      suggested_tasks_json: string | null;
      suggested_adjustment_json: string | null;
      suggested_relays_json: string | null;
      created_at: number;
      duration_ms: number | null;
      cost_usd: number | null;
      input_tokens: number | null;
      output_tokens: number | null;
    }[];
    const messages: ProjectAskMessage[] = msgs.map((m) => {
      const attachments = m.attachments_json ? parseJson<AttachmentPart[] | undefined>(m.attachments_json, undefined) : undefined;
      const notices = m.notices_json ? parseJson<string[] | undefined>(m.notices_json, undefined) : undefined;
      const suggestedTasks = m.suggested_tasks_json
        ? parseJson<ProjectAskSuggestedTask[] | undefined>(m.suggested_tasks_json, undefined)
        : undefined;
      const suggestedAdjustment = m.suggested_adjustment_json
        ? parseJson<ProjectAskSuggestedAdjustment | undefined>(m.suggested_adjustment_json, undefined)
        : undefined;
      const suggestedRelays = m.suggested_relays_json
        ? parseJson<ProjectAskSuggestedRelay[] | undefined>(m.suggested_relays_json, undefined)
        : undefined;
      const hasMeta = m.duration_ms !== null || m.cost_usd !== null || m.input_tokens !== null || m.output_tokens !== null;
      const meta: MessageMeta | undefined = hasMeta
        ? {
            ...(m.duration_ms !== null ? { durationMs: m.duration_ms } : {}),
            ...(m.cost_usd !== null ? { costUsd: m.cost_usd } : {}),
            ...(m.input_tokens !== null ? { inputTokens: m.input_tokens } : {}),
            ...(m.output_tokens !== null ? { outputTokens: m.output_tokens } : {}),
          }
        : undefined;
      return {
        id: m.id,
        seq: m.seq,
        role: m.role,
        text: m.text,
        ...(attachments?.length ? { attachments } : {}),
        status: m.status,
        ...(m.error !== null ? { error: m.error } : {}),
        ...(notices?.length ? { notices } : {}),
        ...(suggestedTasks?.length ? { suggestedTasks } : {}),
        ...(suggestedAdjustment?.request ? { suggestedAdjustment } : {}),
        ...(suggestedRelays?.length ? { suggestedRelays } : {}),
        createdAt: m.created_at,
        ...(meta ? { meta } : {}),
      };
    });
    return {
      id: row.id,
      groupId: row.group_id,
      messageId: row.message_id,
      leadProvider: row.lead_provider,
      leadName: row.lead_name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messages,
    };
  }

  /** Finds a single persisted attachment descriptor strictly scoped to `(groupId, threadId)` in Ask-the-Project messages. */
  projectAskAttachment(groupId: string, threadId: string, attachmentId: string): AttachmentPart | undefined {
    const rows = this.db
      .prepare('SELECT attachments_json FROM project_ask_messages WHERE group_id = ? AND thread_id = ? AND attachments_json IS NOT NULL')
      .all(groupId, threadId) as { attachments_json: string }[];
    for (const row of rows) {
      const parts = parseJson<AttachmentPart[] | undefined>(row.attachments_json, undefined);
      const hit = parts?.find((p) => p.type === 'attachment' && p.id === attachmentId);
      if (hit) return hit;
    }
    return undefined;
  }

  /** Returns the current status of a specific message in an Ask-the-Project thread, if present. */
  projectAskMessageStatus(threadId: string, messageId: string): ProjectAskMessageStatus | undefined {
    const row = this.db.prepare('SELECT status FROM project_ask_messages WHERE id = ? AND thread_id = ?').get(messageId, threadId) as
      { status: ProjectAskMessageStatus } | undefined;
    return row?.status;
  }

  /** Returns completed (question, answer) pairs in an Ask-the-Project thread prior to `beforeAgentMessageId`. */
  projectAskHistory(groupId: string, threadId: string, beforeAgentMessageId?: string): ProjectAskHistoryEntry[] {
    const thread = this.projectAskThread(groupId, threadId);
    if (!thread) return [];
    const out: ProjectAskHistoryEntry[] = [];
    let pendingQ: { question: string; attachments?: AttachmentPart[] } | undefined;
    for (const m of thread.messages) {
      if (beforeAgentMessageId && m.id === beforeAgentMessageId) break;
      if (m.role === 'user') {
        const text = m.text.trim();
        const attachments = m.attachments?.length ? m.attachments : undefined;
        pendingQ = projectAskHasContent(Boolean(text), Boolean(attachments?.length))
          ? { question: text, ...(attachments ? { attachments } : {}) }
          : undefined;
      } else if (m.role === 'agent' && m.status === 'done' && m.text.trim() && pendingQ) {
        out.push({
          question: pendingQ.question,
          answer: m.text.trim(),
          ...(pendingQ.attachments ? { attachments: pendingQ.attachments } : {}),
        });
        pendingQ = undefined;
      } else if (m.role === 'agent') {
        pendingQ = undefined;
      }
    }
    return out;
  }

  /** Commits the final status/answer/error/suggestedTasks/meta of a streaming Ask-the-Project agent message. */
  finishProjectAskMessage(
    groupId: string,
    threadId: string,
    messageId: string,
    update: {
      status: Exclude<ProjectAskMessageStatus, 'streaming'>;
      text?: string;
      error?: string;
      suggestedTasks?: ProjectAskSuggestedTask[];
      suggestedAdjustment?: ProjectAskSuggestedAdjustment;
      suggestedRelays?: ProjectAskSuggestedRelay[];
      meta?: MessageMeta;
    },
    now = Date.now(),
  ): boolean {
    return transaction(this.db, () => {
      const res = this.db
        .prepare(
          `UPDATE project_ask_messages
           SET status = ?,
               text = COALESCE(?, text),
               error = ?,
               suggested_tasks_json = ?,
               suggested_adjustment_json = ?,
               suggested_relays_json = ?,
               duration_ms = COALESCE(?, duration_ms),
               cost_usd = COALESCE(?, cost_usd),
               input_tokens = COALESCE(?, input_tokens),
               output_tokens = COALESCE(?, output_tokens)
           WHERE id = ? AND thread_id = ? AND group_id = ? AND status = 'streaming'`,
        )
        .run(
          update.status,
          nul(update.text),
          nul(update.error),
          update.suggestedTasks?.length ? JSON.stringify(update.suggestedTasks) : null,
          update.suggestedAdjustment?.request ? JSON.stringify(update.suggestedAdjustment) : null,
          update.suggestedRelays?.length ? JSON.stringify(update.suggestedRelays) : null,
          nul(update.meta?.durationMs),
          nul(update.meta?.costUsd),
          nul(update.meta?.inputTokens),
          nul(update.meta?.outputTokens),
          messageId,
          threadId,
          groupId,
        );
      if (Number(res.changes) === 0) return false;
      this.db
        .prepare('UPDATE project_ask_threads SET updated_at = MAX(updated_at + 1, ?) WHERE id = ? AND group_id = ?')
        .run(now, threadId, groupId);
      this.db
        .prepare(
          `UPDATE conversation_groups SET task_updated_at = MAX(COALESCE(task_updated_at, 0), ?) WHERE id = ? AND task_since IS NOT NULL`,
        )
        .run(now, groupId);
      return true;
    });
  }

  /** Marks any streaming agent message in `threadId` as `'aborted'` (keeping any partial streamed text) and returns the updated thread. */
  stopProjectAskThread(groupId: string, threadId: string, now = Date.now(), partialText?: string): ProjectAskThread | undefined {
    return transaction(this.db, () => {
      const exists = this.db.prepare('SELECT 1 FROM project_ask_threads WHERE id = ? AND group_id = ?').get(threadId, groupId);
      if (!exists) return undefined;
      const res = this.db
        .prepare(
          `UPDATE project_ask_messages
           SET status = 'aborted',
               text = CASE WHEN ? IS NOT NULL AND length(?) > 0 THEN ? ELSE text END
           WHERE thread_id = ? AND group_id = ? AND role = 'agent' AND status = 'streaming'`,
        )
        .run(nul(partialText), nul(partialText), nul(partialText), threadId, groupId);
      if (Number(res.changes) > 0) {
        this.db
          .prepare('UPDATE project_ask_threads SET updated_at = MAX(updated_at + 1, ?) WHERE id = ? AND group_id = ?')
          .run(now, threadId, groupId);
        this.db
          .prepare(
            `UPDATE conversation_groups SET task_updated_at = MAX(COALESCE(task_updated_at, 0), ?) WHERE id = ? AND task_since IS NOT NULL`,
          )
          .run(now, groupId);
      }
      return this.projectAskThread(groupId, threadId);
    });
  }

  /**
   * Deletes one persisted Ask-the-Project thread along with its messages, linked `You → Lead member`
   * row in `task_messages`, and isolated attachment directory on disk.
   */
  deleteProjectAskThread(groupId: string, threadId: string): boolean {
    const removed = transaction(this.db, () => {
      const row = this.db.prepare('SELECT id, message_id FROM project_ask_threads WHERE id = ? AND group_id = ?').get(threadId, groupId) as
        { id: string; message_id: string } | undefined;
      if (!row) return false;
      this.db.prepare('DELETE FROM project_ask_messages WHERE thread_id = ? AND group_id = ?').run(threadId, groupId);
      this.db.prepare('DELETE FROM project_ask_threads WHERE id = ? AND group_id = ?').run(threadId, groupId);
      this.db.prepare('DELETE FROM task_messages WHERE group_id = ? AND (ask_id = ? OR id = ?)').run(groupId, threadId, row.message_id);
      return true;
    });
    if (removed) removeProjectAskAttachments(groupId, threadId);
    return removed;
  }

  // Global Ask-the-Lead background Q&A -------------------------------------------------------

  /** Lists all persisted global Ask-the-Lead threads ordered by newest `updatedAt` first. */
  workspaceAskList(): WorkspaceAskListItem[] {
    const rows = this.db
      .prepare(
        `SELECT
           t.id,
           t.created_at,
           t.updated_at,
           (SELECT text FROM workspace_ask_messages WHERE thread_id = t.id AND role = 'user' ORDER BY seq ASC LIMIT 1) AS first_text,
           (SELECT attachments_json FROM workspace_ask_messages WHERE thread_id = t.id AND role = 'user' ORDER BY seq ASC LIMIT 1) AS first_attachments_json,
           (SELECT COUNT(*) FROM workspace_ask_messages WHERE thread_id = t.id AND role = 'user') AS turns,
           (SELECT status FROM workspace_ask_messages WHERE thread_id = t.id AND role = 'agent' ORDER BY seq DESC LIMIT 1) AS latest_status
         FROM workspace_ask_threads t
         ORDER BY t.updated_at DESC, t.created_at DESC, t.id DESC`,
      )
      .all() as {
      id: string;
      created_at: number;
      updated_at: number;
      first_text: string | null;
      first_attachments_json: string | null;
      turns: number;
      latest_status: WorkspaceAskMessageStatus | null;
    }[];
    return rows.map((r) => {
      const firstAttachments = r.first_attachments_json
        ? parseJson<AttachmentPart[] | undefined>(r.first_attachments_json, undefined)
        : undefined;
      const question = r.first_text?.trim() || firstAttachments?.map((a) => a.name).join(', ') || '';
      return {
        id: r.id,
        question,
        status: r.latest_status ?? 'done',
        turns: Number(r.turns) || 1,
        createdAt: Number(r.created_at),
        updatedAt: Number(r.updated_at),
      };
    });
  }

  /** Reads one persisted global Ask-the-Lead thread by ID, or `undefined` if not found. */
  workspaceAskThreadById(threadId: string): WorkspaceAskThread | undefined {
    const row = this.db
      .prepare('SELECT id, lead_provider, lead_name, created_at, updated_at FROM workspace_ask_threads WHERE id = ?')
      .get(threadId) as { id: string; lead_provider: Provider; lead_name: string; created_at: number; updated_at: number } | undefined;
    if (!row) return undefined;
    const msgs = this.db
      .prepare(
        `SELECT id, seq, role, text, attachments_json, status, error, notices_json, routes_json, created_at, duration_ms, cost_usd, input_tokens, output_tokens
         FROM workspace_ask_messages
         WHERE thread_id = ?
         ORDER BY seq ASC`,
      )
      .all(threadId) as {
      id: string;
      seq: number;
      role: 'user' | 'agent';
      text: string;
      attachments_json: string | null;
      status: WorkspaceAskMessageStatus;
      error: string | null;
      notices_json: string | null;
      routes_json: string | null;
      created_at: number;
      duration_ms: number | null;
      cost_usd: number | null;
      input_tokens: number | null;
      output_tokens: number | null;
    }[];
    const messages: WorkspaceAskMessage[] = msgs.map((m) => {
      const attachments = m.attachments_json ? parseJson<AttachmentPart[] | undefined>(m.attachments_json, undefined) : undefined;
      const notices = m.notices_json ? parseJson<string[] | undefined>(m.notices_json, undefined) : undefined;
      const routes = m.routes_json ? parseJson<WorkspaceAskRoute[] | undefined>(m.routes_json, undefined) : undefined;
      const hasMeta = m.duration_ms !== null || m.cost_usd !== null || m.input_tokens !== null || m.output_tokens !== null;
      const meta: MessageMeta | undefined = hasMeta
        ? {
            ...(m.duration_ms !== null ? { durationMs: m.duration_ms } : {}),
            ...(m.cost_usd !== null ? { costUsd: m.cost_usd } : {}),
            ...(m.input_tokens !== null ? { inputTokens: m.input_tokens } : {}),
            ...(m.output_tokens !== null ? { outputTokens: m.output_tokens } : {}),
          }
        : undefined;
      return {
        id: m.id,
        seq: m.seq,
        role: m.role,
        text: m.text,
        ...(attachments?.length ? { attachments } : {}),
        status: m.status,
        ...(m.error !== null ? { error: m.error } : {}),
        ...(notices?.length ? { notices } : {}),
        ...(routes?.length ? { routes } : {}),
        createdAt: m.created_at,
        ...(meta ? { meta } : {}),
      };
    });
    return {
      id: row.id,
      leadProvider: row.lead_provider,
      leadName: row.lead_name,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      messages,
    };
  }

  /**
   * Reads the most recently updated persisted global Ask-the-Lead thread (preferring any streaming thread
   * when opening the panel), or an empty placeholder thread when no threads exist.
   */
  workspaceAskThread(fallbackLead: { provider: Provider; name: string }, threadId?: string): WorkspaceAskThread {
    if (threadId) {
      const found = this.workspaceAskThreadById(threadId);
      if (found) return found;
      return {
        leadProvider: fallbackLead.provider,
        leadName: fallbackLead.name,
        updatedAt: 0,
        messages: [],
      };
    }
    const streaming = this.db
      .prepare(
        `SELECT t.id
         FROM workspace_ask_threads t
         WHERE EXISTS (SELECT 1 FROM workspace_ask_messages m WHERE m.thread_id = t.id AND m.status = 'streaming')
         ORDER BY t.updated_at DESC, t.created_at DESC, t.id DESC
         LIMIT 1`,
      )
      .get() as { id: string } | undefined;
    const latest =
      streaming ??
      (this.db.prepare('SELECT id FROM workspace_ask_threads ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT 1').get() as
        { id: string } | undefined);
    if (latest) {
      const found = this.workspaceAskThreadById(latest.id);
      if (found) return found;
    }
    return {
      leadProvider: fallbackLead.provider,
      leadName: fallbackLead.name,
      updatedAt: 0,
      messages: [],
    };
  }

  /** Whether any global Ask-the-Lead background run (or one specific thread) is currently streaming. */
  workspaceAskRunning(threadId?: string): boolean {
    if (threadId) {
      return Boolean(
        this.db.prepare(`SELECT 1 FROM workspace_ask_messages WHERE thread_id = ? AND status = 'streaming' LIMIT 1`).get(threadId),
      );
    }
    return Boolean(this.db.prepare(`SELECT 1 FROM workspace_ask_messages WHERE status = 'streaming' LIMIT 1`).get());
  }

  /** Returns the current status of a specific message in global Ask-the-Lead, if present. */
  workspaceAskMessageStatus(messageId: string, threadId?: string): WorkspaceAskMessageStatus | undefined {
    const row = threadId
      ? (this.db.prepare('SELECT status FROM workspace_ask_messages WHERE id = ? AND thread_id = ?').get(messageId, threadId) as
          { status: WorkspaceAskMessageStatus } | undefined)
      : (this.db.prepare('SELECT status FROM workspace_ask_messages WHERE id = ?').get(messageId) as
          { status: WorkspaceAskMessageStatus } | undefined);
    return row?.status;
  }

  /** Resolves the owning `thread_id` of a global Ask-the-Lead message, if present. */
  workspaceAskThreadIdForMessage(messageId: string): string | undefined {
    const row = this.db.prepare('SELECT thread_id FROM workspace_ask_messages WHERE id = ?').get(messageId) as
      { thread_id: string } | undefined;
    return row?.thread_id;
  }

  /** Finds a single persisted attachment descriptor by ID in global Ask-the-Lead messages. */
  workspaceAskAttachment(attachmentId: string): AttachmentPart | undefined {
    const rows = this.db.prepare('SELECT attachments_json FROM workspace_ask_messages WHERE attachments_json IS NOT NULL').all() as {
      attachments_json: string;
    }[];
    for (const row of rows) {
      const parts = parseJson<AttachmentPart[] | undefined>(row.attachments_json, undefined);
      const hit = parts?.find((p) => p.type === 'attachment' && p.id === attachmentId);
      if (hit) return hit;
    }
    return undefined;
  }

  /** Returns completed (question, answer) pairs in one global Ask-the-Lead thread prior to `beforeAgentMessageId`. */
  workspaceAskHistory(threadId: string, beforeAgentMessageId?: string): WorkspaceAskHistoryEntry[] {
    const msgs = this.db
      .prepare('SELECT id, role, text, attachments_json, status FROM workspace_ask_messages WHERE thread_id = ? ORDER BY seq ASC')
      .all(threadId) as {
      id: string;
      role: 'user' | 'agent';
      text: string;
      attachments_json: string | null;
      status: WorkspaceAskMessageStatus;
    }[];
    const out: WorkspaceAskHistoryEntry[] = [];
    let pendingQ: { question: string; attachments?: AttachmentPart[] } | undefined;
    for (const m of msgs) {
      if (beforeAgentMessageId && m.id === beforeAgentMessageId) break;
      if (m.role === 'user') {
        const attachments = m.attachments_json ? parseJson<AttachmentPart[] | undefined>(m.attachments_json, undefined) : undefined;
        const text = m.text.trim();
        pendingQ = workspaceAskHasContent(Boolean(text), Boolean(attachments?.length))
          ? { question: text, ...(attachments?.length ? { attachments } : {}) }
          : undefined;
      } else if (m.role === 'agent' && m.status === 'done' && m.text.trim() && pendingQ) {
        out.push({
          question: pendingQ.question,
          answer: m.text.trim(),
          ...(pendingQ.attachments?.length ? { attachments: pendingQ.attachments } : {}),
        });
        pendingQ = undefined;
      } else if (m.role === 'agent') {
        pendingQ = undefined;
      }
    }
    return out;
  }

  /**
   * Creates a new persisted global Ask-the-Lead thread with its initial user question and streaming
   * agent placeholder atomically.
   */
  createWorkspaceAskThread(opts: {
    threadId?: string;
    question: string;
    attachments?: AttachmentPart[];
    leadProvider: Provider;
    leadName: string;
    lang?: Lang;
    now?: number;
  }): { thread: WorkspaceAskThread; agentMessageId: string } {
    const now = opts.now ?? Date.now();
    return transaction(this.db, () => {
      const threadId = opts.threadId ?? randomUUID();
      const userMsgId = randomUUID();
      const agentMsgId = randomUUID();
      this.db
        .prepare(
          `INSERT INTO workspace_ask_threads (id, lead_provider, lead_name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(threadId, opts.leadProvider, opts.leadName, now, now);
      this.db
        .prepare(
          `INSERT INTO workspace_ask_messages (id, thread_id, seq, role, text, attachments_json, status, error, routes_json, created_at)
           VALUES (?, ?, 1, 'user', ?, ?, 'done', NULL, NULL, ?)`,
        )
        .run(userMsgId, threadId, opts.question, opts.attachments?.length ? JSON.stringify(opts.attachments) : null, now);
      this.db
        .prepare(
          `INSERT INTO workspace_ask_messages (id, thread_id, seq, role, text, attachments_json, status, error, routes_json, resumes, lang, created_at)
           VALUES (?, ?, 2, 'agent', '', NULL, 'streaming', NULL, NULL, 0, ?, ?)`,
        )
        .run(agentMsgId, threadId, nul(opts.lang), now);
      const thread = this.workspaceAskThreadById(threadId)!;
      return { thread, agentMessageId: agentMsgId };
    });
  }

  /**
   * Appends a user question + streaming lead answer placeholder to a persisted global Ask-the-Lead thread
   * (or creates a brand-new thread when `threadId` is omitted). Returns `'not-found'` if `threadId` does not
   * exist, or `'busy'` if that thread already has a streaming answer.
   */
  appendWorkspaceAskTurn(opts: {
    threadId?: string;
    question: string;
    attachments?: AttachmentPart[];
    leadProvider: Provider;
    leadName: string;
    lang?: Lang;
    now?: number;
  }): { ok: true; thread: WorkspaceAskThread; agentMessageId: string } | { ok: false; reason: 'busy' | 'not-found' } {
    if (!opts.threadId) {
      const created = this.createWorkspaceAskThread(opts);
      return { ok: true as const, ...created };
    }
    const threadId = opts.threadId;
    const now = opts.now ?? Date.now();
    return transaction(this.db, () => {
      const existing = this.db.prepare('SELECT id FROM workspace_ask_threads WHERE id = ?').get(threadId) as { id: string } | undefined;
      if (!existing) return { ok: false as const, reason: 'not-found' as const };
      const streaming = this.db
        .prepare(`SELECT 1 FROM workspace_ask_messages WHERE thread_id = ? AND status = 'streaming' LIMIT 1`)
        .get(threadId);
      if (streaming) return { ok: false as const, reason: 'busy' as const };
      const seqRow = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM workspace_ask_messages WHERE thread_id = ?').get(threadId) as {
        n: number;
      };
      const nextSeq = Number(seqRow.n);
      const userMsgId = randomUUID();
      const agentMsgId = randomUUID();
      this.db
        .prepare(
          `UPDATE workspace_ask_threads
           SET lead_provider = ?, lead_name = ?, updated_at = MAX(updated_at + 1, ?)
           WHERE id = ?`,
        )
        .run(opts.leadProvider, opts.leadName, now, threadId);
      this.db
        .prepare(
          `INSERT INTO workspace_ask_messages (id, thread_id, seq, role, text, attachments_json, status, error, routes_json, created_at)
           VALUES (?, ?, ?, 'user', ?, ?, 'done', NULL, NULL, ?)`,
        )
        .run(userMsgId, threadId, nextSeq + 1, opts.question, opts.attachments?.length ? JSON.stringify(opts.attachments) : null, now);
      this.db
        .prepare(
          `INSERT INTO workspace_ask_messages (id, thread_id, seq, role, text, attachments_json, status, error, routes_json, resumes, lang, created_at)
           VALUES (?, ?, ?, 'agent', '', NULL, 'streaming', NULL, NULL, 0, ?, ?)`,
        )
        .run(agentMsgId, threadId, nextSeq + 2, nul(opts.lang), now);
      const thread = this.workspaceAskThreadById(threadId)!;
      return { ok: true as const, thread, agentMessageId: agentMsgId };
    });
  }

  /**
   * Edits an earlier user question in a persisted global Ask-the-Lead thread, drops its previous answer
   * and any subsequent turns in that thread, preserves any attachments kept on the edited message, and
   * appends a fresh streaming lead placeholder.
   */
  editWorkspaceAskTurn(opts: {
    threadId?: string;
    messageId: string;
    question: string;
    leadProvider: Provider;
    leadName: string;
    lang?: Lang;
    now?: number;
  }):
    | {
        ok: true;
        thread: WorkspaceAskThread;
        agentMessageId: string;
        keptAttachments: AttachmentPart[];
        droppedAttachments: AttachmentPart[];
      }
    | { ok: false; reason: 'busy' | 'notFound' | 'empty' } {
    const now = opts.now ?? Date.now();
    return transaction(this.db, () => {
      const target = opts.threadId
        ? (this.db
            .prepare('SELECT thread_id, seq, role, attachments_json FROM workspace_ask_messages WHERE id = ? AND thread_id = ?')
            .get(opts.messageId, opts.threadId) as
            { thread_id: string; seq: number; role: string; attachments_json: string | null } | undefined)
        : (this.db.prepare('SELECT thread_id, seq, role, attachments_json FROM workspace_ask_messages WHERE id = ?').get(opts.messageId) as
            { thread_id: string; seq: number; role: string; attachments_json: string | null } | undefined);
      if (!target || target.role !== 'user') return { ok: false as const, reason: 'notFound' as const };
      const threadId = target.thread_id;
      const streaming = this.db
        .prepare(`SELECT 1 FROM workspace_ask_messages WHERE thread_id = ? AND status = 'streaming' LIMIT 1`)
        .get(threadId);
      if (streaming) return { ok: false as const, reason: 'busy' as const };
      const keptAttachments = target.attachments_json
        ? (parseJson<AttachmentPart[] | undefined>(target.attachments_json, undefined) ?? [])
        : [];
      if (!workspaceAskHasContent(Boolean(opts.question.trim()), keptAttachments.length > 0)) {
        return { ok: false as const, reason: 'empty' as const };
      }
      const seq = Number(target.seq);
      const droppedRows = this.db
        .prepare('SELECT attachments_json FROM workspace_ask_messages WHERE thread_id = ? AND seq > ? AND attachments_json IS NOT NULL')
        .all(threadId, seq) as { attachments_json: string }[];
      const keptIds = new Set(keptAttachments.map((a) => a.id));
      const droppedAttachments = droppedRows
        .flatMap((r) => parseJson<AttachmentPart[] | undefined>(r.attachments_json, undefined) ?? [])
        .filter((a) => !keptIds.has(a.id));
      const agentMsgId = randomUUID();
      this.db.prepare('DELETE FROM workspace_ask_messages WHERE thread_id = ? AND seq > ?').run(threadId, seq);
      this.db
        .prepare('UPDATE workspace_ask_messages SET text = ?, created_at = ? WHERE id = ? AND thread_id = ?')
        .run(opts.question, now, opts.messageId, threadId);
      this.db
        .prepare(
          `UPDATE workspace_ask_threads
           SET lead_provider = ?, lead_name = ?, updated_at = MAX(updated_at + 1, ?)
           WHERE id = ?`,
        )
        .run(opts.leadProvider, opts.leadName, now, threadId);
      this.db
        .prepare(
          `UPDATE notifications SET read_at = ?
           WHERE read_at IS NULL AND conversation_id IS NULL AND group_id IS NULL AND kind IN ('workspaceAsk', 'workspaceAskError')`,
        )
        .run(now);
      this.db
        .prepare(
          `INSERT INTO workspace_ask_messages (id, thread_id, seq, role, text, attachments_json, status, error, routes_json, resumes, lang, created_at)
           VALUES (?, ?, ?, 'agent', '', NULL, 'streaming', NULL, NULL, 0, ?, ?)`,
        )
        .run(agentMsgId, threadId, seq + 1, nul(opts.lang), now);
      const thread = this.workspaceAskThreadById(threadId)!;
      return { ok: true as const, thread, agentMessageId: agentMsgId, keptAttachments, droppedAttachments };
    });
  }

  /**
   * Atomically replaces a failed/stopped agent answer in a global Ask-the-Lead thread with a fresh streaming
   * placeholder (new ID, `resumes = 0`) at the exact same `seq`, preserving the preceding user question,
   * all attachments, and any other turns in that thread.
   */
  retryWorkspaceAskTurn(opts: {
    threadId?: string;
    messageId: string;
    leadProvider: Provider;
    leadName: string;
    lang?: Lang;
    now?: number;
  }):
    | { ok: true; thread: WorkspaceAskThread; agentMessageId: string; question: string; attachments: AttachmentPart[] }
    | { ok: false; reason: 'busy' | 'notFound' | 'notRetryable' } {
    const now = opts.now ?? Date.now();
    return transaction(this.db, () => {
      const target = opts.threadId
        ? (this.db
            .prepare('SELECT thread_id, seq, role, status FROM workspace_ask_messages WHERE id = ? AND thread_id = ?')
            .get(opts.messageId, opts.threadId) as
            { thread_id: string; seq: number; role: string; status: WorkspaceAskMessageStatus } | undefined)
        : (this.db.prepare('SELECT thread_id, seq, role, status FROM workspace_ask_messages WHERE id = ?').get(opts.messageId) as
            { thread_id: string; seq: number; role: string; status: WorkspaceAskMessageStatus } | undefined);
      if (!target) return { ok: false as const, reason: 'notFound' as const };
      const threadId = target.thread_id;
      const streaming = this.db
        .prepare(`SELECT 1 FROM workspace_ask_messages WHERE thread_id = ? AND status = 'streaming' LIMIT 1`)
        .get(threadId);
      if (streaming) return { ok: false as const, reason: 'busy' as const };
      if (target.role !== 'agent' || (target.status !== 'error' && target.status !== 'aborted')) {
        return { ok: false as const, reason: 'notRetryable' as const };
      }
      const seq = Number(target.seq);
      const userRow = this.db
        .prepare(
          `SELECT text, attachments_json FROM workspace_ask_messages
           WHERE thread_id = ? AND role = 'user' AND seq < ?
           ORDER BY seq DESC LIMIT 1`,
        )
        .get(threadId, seq) as { text: string; attachments_json: string | null } | undefined;
      if (!userRow) return { ok: false as const, reason: 'notRetryable' as const };
      const attachments = userRow.attachments_json
        ? (parseJson<AttachmentPart[] | undefined>(userRow.attachments_json, undefined) ?? [])
        : [];
      if (!workspaceAskHasContent(Boolean(userRow.text.trim()), attachments.length > 0)) {
        return { ok: false as const, reason: 'notRetryable' as const };
      }
      const agentMsgId = randomUUID();
      this.db.prepare('DELETE FROM workspace_ask_messages WHERE id = ? AND thread_id = ?').run(opts.messageId, threadId);
      this.db
        .prepare(
          `UPDATE workspace_ask_threads
           SET lead_provider = ?, lead_name = ?, updated_at = MAX(updated_at + 1, ?)
           WHERE id = ?`,
        )
        .run(opts.leadProvider, opts.leadName, now, threadId);
      this.db
        .prepare(
          `UPDATE notifications SET read_at = ?
           WHERE read_at IS NULL AND conversation_id IS NULL AND group_id IS NULL AND kind IN ('workspaceAsk', 'workspaceAskError')`,
        )
        .run(now);
      this.db
        .prepare(
          `INSERT INTO workspace_ask_messages (id, thread_id, seq, role, text, attachments_json, status, error, notices_json, routes_json, resumes, lang, created_at)
           VALUES (?, ?, ?, 'agent', '', NULL, 'streaming', NULL, NULL, NULL, 0, ?, ?)`,
        )
        .run(agentMsgId, threadId, seq, nul(opts.lang), now);
      const thread = this.workspaceAskThreadById(threadId)!;
      return { ok: true as const, thread, agentMessageId: agentMsgId, question: userRow.text, attachments };
    });
  }

  /** Returns all streaming global Ask-the-Lead agent messages left behind by a server stop/crash. */
  interruptedWorkspaceAsks(): {
    threadId: string;
    agentMessageId: string;
    question: string;
    attachments: AttachmentPart[];
    resumes: number;
    lang?: Lang;
  }[] {
    const rows = this.db
      .prepare(
        `SELECT id, thread_id, seq, resumes, lang
         FROM workspace_ask_messages
         WHERE role = 'agent' AND status = 'streaming'
         ORDER BY created_at ASC, seq ASC`,
      )
      .all() as { id: string; thread_id: string; seq: number; resumes: number; lang: string | null }[];
    const userStmt = this.db.prepare(
      `SELECT text, attachments_json FROM workspace_ask_messages
       WHERE thread_id = ? AND role = 'user' AND seq < ?
       ORDER BY seq DESC LIMIT 1`,
    );
    return rows.map((row) => {
      const user = userStmt.get(row.thread_id, Number(row.seq)) as { text: string; attachments_json: string | null } | undefined;
      const attachments = user?.attachments_json ? (parseJson<AttachmentPart[] | undefined>(user.attachments_json, undefined) ?? []) : [];
      return {
        threadId: row.thread_id,
        agentMessageId: row.id,
        question: user?.text ?? '',
        attachments,
        resumes: Number(row.resumes) || 0,
        ...(row.lang === 'en' || row.lang === 'zh-TW' ? { lang: row.lang } : {}),
      };
    });
  }

  /** Legacy helper returning the first interrupted global Ask-the-Lead run, if any. */
  interruptedWorkspaceAsk():
    | { threadId: string; agentMessageId: string; question: string; attachments: AttachmentPart[]; resumes: number; lang?: Lang }
    | undefined {
    return this.interruptedWorkspaceAsks()[0];
  }

  /** Atomically increments `resumes` and appends a restart notice on a streaming global Ask-the-Lead agent message. */
  bumpWorkspaceAskResume(messageId: string, notice: string, now = Date.now()): boolean {
    return transaction(this.db, () => {
      const row = this.db
        .prepare(`SELECT thread_id, notices_json FROM workspace_ask_messages WHERE id = ? AND role = 'agent' AND status = 'streaming'`)
        .get(messageId) as { thread_id: string; notices_json: string | null } | undefined;
      if (!row) return false;
      const prev = row.notices_json ? (parseJson<string[] | undefined>(row.notices_json, undefined) ?? []) : [];
      const res = this.db
        .prepare(`UPDATE workspace_ask_messages SET resumes = resumes + 1, notices_json = ? WHERE id = ? AND status = 'streaming'`)
        .run(JSON.stringify([...prev, notice]), messageId);
      if (Number(res.changes) === 0) return false;
      this.db.prepare('UPDATE workspace_ask_threads SET updated_at = MAX(updated_at + 1, ?) WHERE id = ?').run(now, row.thread_id);
      return true;
    });
  }

  /** Appends a recovery notice (retry/switch) to a streaming global Ask-the-Lead agent message. */
  appendWorkspaceAskNotice(messageId: string, notice: string, now = Date.now()): boolean {
    return transaction(this.db, () => {
      const row = this.db
        .prepare(`SELECT thread_id, notices_json FROM workspace_ask_messages WHERE id = ? AND role = 'agent' AND status = 'streaming'`)
        .get(messageId) as { thread_id: string; notices_json: string | null } | undefined;
      if (!row) return false;
      const prev = row.notices_json ? (parseJson<string[] | undefined>(row.notices_json, undefined) ?? []) : [];
      const res = this.db
        .prepare(`UPDATE workspace_ask_messages SET notices_json = ? WHERE id = ? AND status = 'streaming'`)
        .run(JSON.stringify([...prev, notice]), messageId);
      if (Number(res.changes) === 0) return false;
      this.db.prepare('UPDATE workspace_ask_threads SET updated_at = MAX(updated_at + 1, ?) WHERE id = ?').run(now, row.thread_id);
      return true;
    });
  }

  /** Commits the final status/answer/error/routes/meta of a streaming global Ask-the-Lead agent message. */
  finishWorkspaceAskMessage(
    messageId: string,
    update: {
      status: Exclude<WorkspaceAskMessageStatus, 'streaming'>;
      text?: string;
      error?: string;
      routes?: WorkspaceAskRoute[];
      meta?: MessageMeta;
    },
    now = Date.now(),
  ): boolean {
    return transaction(this.db, () => {
      const owner = this.db.prepare(`SELECT thread_id FROM workspace_ask_messages WHERE id = ? AND status = 'streaming'`).get(messageId) as
        { thread_id: string } | undefined;
      if (!owner) return false;
      const res = this.db
        .prepare(
          `UPDATE workspace_ask_messages
           SET status = ?,
               text = COALESCE(?, text),
               error = ?,
               routes_json = ?,
               duration_ms = COALESCE(?, duration_ms),
               cost_usd = COALESCE(?, cost_usd),
               input_tokens = COALESCE(?, input_tokens),
               output_tokens = COALESCE(?, output_tokens)
           WHERE id = ? AND status = 'streaming'`,
        )
        .run(
          update.status,
          nul(update.text),
          nul(update.error),
          update.routes?.length ? JSON.stringify(update.routes) : null,
          nul(update.meta?.durationMs),
          nul(update.meta?.costUsd),
          nul(update.meta?.inputTokens),
          nul(update.meta?.outputTokens),
          messageId,
        );
      if (Number(res.changes) === 0) return false;
      this.db.prepare('UPDATE workspace_ask_threads SET updated_at = MAX(updated_at + 1, ?) WHERE id = ?').run(now, owner.thread_id);
      return true;
    });
  }

  /** Marks any streaming agent message in one global Ask-the-Lead thread as `'aborted'` (keeping partial text). */
  stopWorkspaceAskThread(threadId: string, now = Date.now(), partialText?: string): WorkspaceAskThread | undefined {
    return transaction(this.db, () => {
      const exists = this.db.prepare('SELECT 1 FROM workspace_ask_threads WHERE id = ?').get(threadId);
      if (!exists) return undefined;
      const res = this.db
        .prepare(
          `UPDATE workspace_ask_messages
           SET status = 'aborted',
               text = CASE WHEN ? IS NOT NULL AND length(?) > 0 THEN ? ELSE text END
           WHERE thread_id = ? AND role = 'agent' AND status = 'streaming'`,
        )
        .run(nul(partialText), nul(partialText), nul(partialText), threadId);
      if (Number(res.changes) > 0) {
        this.db.prepare('UPDATE workspace_ask_threads SET updated_at = MAX(updated_at + 1, ?) WHERE id = ?').run(now, threadId);
      }
      return this.workspaceAskThreadById(threadId);
    });
  }

  /** Marks any streaming agent message in global Ask-the-Lead as `'aborted'` (keeping partial text) and returns the updated thread. */
  stopWorkspaceAsk(fallbackLead: { provider: Provider; name: string }, now = Date.now(), partialText?: string): WorkspaceAskThread {
    return transaction(this.db, () => {
      const affected = this.db
        .prepare(`SELECT DISTINCT thread_id FROM workspace_ask_messages WHERE role = 'agent' AND status = 'streaming'`)
        .all() as { thread_id: string }[];
      const res = this.db
        .prepare(
          `UPDATE workspace_ask_messages
           SET status = 'aborted',
               text = CASE WHEN ? IS NOT NULL AND length(?) > 0 THEN ? ELSE text END
           WHERE role = 'agent' AND status = 'streaming'`,
        )
        .run(nul(partialText), nul(partialText), nul(partialText));
      if (Number(res.changes) > 0) {
        const upd = this.db.prepare('UPDATE workspace_ask_threads SET updated_at = MAX(updated_at + 1, ?) WHERE id = ?');
        for (const row of affected) upd.run(now, row.thread_id);
      }
      return this.workspaceAskThread(fallbackLead, affected[0]?.thread_id);
    });
  }

  /**
   * Deletes one persisted global Ask-the-Lead thread along with all its messages, returning any
   * attachment descriptors that the caller must remove from disk. Marks unread workspace-ask
   * notifications read when no threads remain.
   */
  deleteWorkspaceAskThread(
    threadId: string,
    now = Date.now(),
  ): { ok: true; attachments: AttachmentPart[]; remainingCount: number } | { ok: false; reason: 'not-found' } {
    return transaction(this.db, () => {
      const exists = this.db.prepare('SELECT 1 FROM workspace_ask_threads WHERE id = ?').get(threadId);
      if (!exists) return { ok: false as const, reason: 'not-found' as const };
      const attRows = this.db
        .prepare('SELECT attachments_json FROM workspace_ask_messages WHERE thread_id = ? AND attachments_json IS NOT NULL')
        .all(threadId) as { attachments_json: string }[];
      const attachments = attRows.flatMap((r) => parseJson<AttachmentPart[] | undefined>(r.attachments_json, undefined) ?? []);
      this.db.prepare('DELETE FROM workspace_ask_messages WHERE thread_id = ?').run(threadId);
      this.db.prepare('DELETE FROM workspace_ask_threads WHERE id = ?').run(threadId);
      const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM workspace_ask_threads').get() as { n: number };
      const remainingCount = Number(n);
      if (remainingCount === 0) {
        this.db
          .prepare(
            `UPDATE notifications SET read_at = ?
             WHERE read_at IS NULL AND conversation_id IS NULL AND group_id IS NULL AND kind IN ('workspaceAsk', 'workspaceAskError')`,
          )
          .run(now);
      }
      return { ok: true as const, attachments, remainingCount };
    });
  }

  /** Clears all persisted global Ask-the-Lead threads and messages unless any run is currently streaming. */
  clearWorkspaceAsk(
    fallbackLead: { provider: Provider; name: string },
    now = Date.now(),
  ): { ok: true; thread: WorkspaceAskThread } | { ok: false; reason: 'busy' } {
    return transaction(this.db, () => {
      const streaming = this.db.prepare(`SELECT 1 FROM workspace_ask_messages WHERE status = 'streaming' LIMIT 1`).get();
      if (streaming) return { ok: false as const, reason: 'busy' as const };
      this.db.prepare('DELETE FROM workspace_ask_messages').run();
      this.db.prepare('DELETE FROM workspace_ask_threads').run();
      this.db
        .prepare(
          `UPDATE notifications SET read_at = ?
           WHERE read_at IS NULL AND conversation_id IS NULL AND group_id IS NULL AND kind IN ('workspaceAsk', 'workspaceAskError')`,
        )
        .run(now);
      return { ok: true as const, thread: this.workspaceAskThread(fallbackLead) };
    });
  }

  /**
   * The messages for a thread after `after` (its own and those to every thread, not those it sent), the
   * newest `limit` of them, oldest first; and how many there were in all. Requirements-clarification
   * (`discovery`) chats are not execution tasks and never receive project messages.
   */
  taskMessagesFor(groupId: string, convId: string, after: number, limit: number): { messages: TaskMessage[]; total: number } {
    const roleRow = this.db.prepare('SELECT task_role FROM conversations WHERE id = ?').get(convId) as
      { task_role: string | null } | undefined;
    if (parseTaskRole(roleRow?.task_role) === 'discovery') return { messages: [], total: 0 };
    const where = `group_id = ? AND to_user = 0 AND to_lead = 0 AND held IS NULL AND seq > ? AND (to_conversation_id IS NULL OR to_conversation_id = ?)
                   AND (from_conversation_id IS NULL OR from_conversation_id != ?)`;
    const { n } = this.db.prepare(`SELECT COUNT(*) AS n FROM task_messages WHERE ${where}`).get(groupId, after, convId, convId) as {
      n: number;
    };
    const rows = this.db
      .prepare(`SELECT * FROM task_messages WHERE ${where} ORDER BY seq DESC LIMIT ?`)
      .all(groupId, after, convId, convId, limit) as unknown as TaskMessageRow[];
    return { messages: rows.reverse().map(messageOfRow), total: n };
  }

  /**
   * How many messages each thread of a project sent another by name, over every message kept (`TaskLink`), both
   * threads still in it (`threads`, the project's now), the pair that wrote first first: the board's map of tasks.
   */
  taskLinks(groupId: string, threads: readonly Pick<TaskThread, 'id'>[]): TaskLink[] {
    const ids = new Set(threads.map((thread) => thread.id));
    const rows = this.db
      .prepare(
        `SELECT from_conversation_id AS sender, to_conversation_id AS receiver, COUNT(*) AS n, MIN(created_at) AS first, MAX(created_at) AS last
         FROM task_messages WHERE group_id = ? AND from_conversation_id IS NOT NULL AND to_conversation_id IS NOT NULL
         GROUP BY from_conversation_id, to_conversation_id ORDER BY first, sender, receiver`,
      )
      .all(groupId) as { sender: string; receiver: string; n: number; first: number; last: number }[];
    return rows
      .filter((r) => r.sender !== r.receiver && ids.has(r.sender) && ids.has(r.receiver))
      .map((r) => ({ from: r.sender, to: r.receiver, count: r.n, first: r.first, last: r.last }));
  }

  /** Where a thread's agents start taking the task's messages, and the newest they took. */
  taskCursor(convId: string): { joined: number; read: number } {
    const row = this.db.prepare('SELECT task_joined_seq, task_read_seq FROM conversations WHERE id = ?').get(convId) as
      { task_joined_seq: number | null; task_read_seq: number | null } | undefined;
    return { joined: row?.task_joined_seq ?? 0, read: row?.task_read_seq ?? 0 };
  }

  /** A thread's agents took the task's messages up to `seq`. */
  markTaskRead(convId: string, seq: number): void {
    this.db.prepare('UPDATE conversations SET task_read_seq = MAX(COALESCE(task_read_seq, 0), ?) WHERE id = ?').run(seq, convId);
  }

  /** How many messages wait for each execution thread of a task (by its id): those for it since its agents last took theirs. */
  taskWaiting(groupId: string): Record<string, number> {
    const rows = this.db
      .prepare(
        `SELECT c.id, (SELECT COUNT(*) FROM task_messages m WHERE m.group_id = c.group_id AND m.to_user = 0 AND m.to_lead = 0 AND m.held IS NULL
                  AND m.seq > COALESCE(c.task_read_seq, 0)
                  AND (m.to_conversation_id IS NULL OR m.to_conversation_id = c.id)
                  AND (m.from_conversation_id IS NULL OR m.from_conversation_id != c.id)) AS n
         FROM conversations c WHERE c.group_id = ? AND (c.task_role IS NULL OR c.task_role != 'discovery')`,
      )
      .all(groupId) as { id: string; n: number }[];
    return Object.fromEntries(rows.filter((r) => r.n > 0 && !this.deleted.has(r.id)).map((r) => [r.id, r.n]));
  }

  /**
   * Whether a project message sent to this thread by name (not to every thread) waits for it: one its agents
   * have not taken yet, which starts its turn (`Orchestrator.wakeThread()`). Inspects all unread named messages
   * awaiting the thread so the wake authority ceiling (`wakePermissionCeiling()`) sees every unread agent sender's
   * snapshotted permission (failing closed to `read-only` when `from_permission` is null or unknown) and separately
   * tracks any unread named agent messages sent AFTER the newest unreceipted user board message (`newerAgentPermissions`)
   * so newer lower-permission agent messages cannot piggyback on an earlier user send.
   */
  pendingTaskWake(convId: string):
    | {
        request?: TaskRequest;
        senderPermissions: Permission[];
        newerAgentPermissions: Permission[];
        lowestSenderPermission?: Permission;
        unattended?: string;
        refuseApprovals: boolean;
        replyCycle: boolean;
        newerAgentReplyCycle: boolean;
      }
    | undefined {
    // The newest unread named user send authorizes one uncapped wake for messages at or before its seq.
    // Its receipt is saved in the same transaction as Relay's opening message, even if the subsequent CLI run fails.
    const rows = this.db
      .prepare(
        `SELECT m.id, m.seq, m.from_conversation_id AS fromId, m.from_permission AS fromPerm,
                m.from_unattended AS fromUnattended, m.from_refuse_approvals AS fromRefuseApprovals,
                m.reply_cycle AS replyCycle
       FROM task_messages m
       JOIN conversations c ON c.id = ? AND m.group_id = c.group_id
       WHERE (c.task_role IS NULL OR c.task_role != 'discovery')
         AND m.to_conversation_id = c.id AND m.to_lead = 0 AND m.held IS NULL AND m.seq > COALESCE(c.task_read_seq, 0)
       ORDER BY (m.from_conversation_id IS NULL) DESC, m.seq DESC`,
      )
      .all(convId) as {
      id: string;
      seq: number;
      fromId: string | null;
      fromPerm: string | null;
      fromUnattended: string | null;
      fromRefuseApprovals: number;
      replyCycle: number;
    }[];
    if (!rows.length) return undefined;
    const userRow = rows.find((r) => r.fromId === null);
    const req = userRow ? { scope: 'project-wake', id: userRow.id, digest: userRow.id } : undefined;
    const request = req && !this.taskReceipt(req) ? req : undefined;
    const senderPermissions: Permission[] = [];
    const newerAgentPermissions: Permission[] = [];
    let lowestSenderPermission: Permission | undefined;
    let unattended: string | undefined;
    let refuseApprovals = false;
    let replyCycle = false;
    let newerAgentReplyCycle = false;
    for (const r of rows) {
      if (r.fromId === null) continue;
      // Fail-closed: pre-migration rows (`from_permission IS NULL`) or unknown values are treated as `read-only`.
      const perm: Permission = isPermission(r.fromPerm) ? r.fromPerm : 'read-only';
      senderPermissions.push(perm);
      const newerThanUser = Boolean(request && userRow && r.seq > userRow.seq);
      if (newerThanUser) newerAgentPermissions.push(perm);
      if (r.replyCycle) {
        replyCycle = true;
        if (newerThanUser) newerAgentReplyCycle = true;
      }
      if (lowestSenderPermission === undefined || permissionAbove(lowestSenderPermission, perm)) lowestSenderPermission = perm;
      // Propagate unattended provenance for agent-originated wakes, and for any unread agent message sent AFTER
      // the newest unreceipted user board message so unattended runs cannot escape via cross-thread wakes.
      if (!request || newerThanUser) {
        if (r.fromUnattended && !unattended) unattended = r.fromUnattended;
        if (r.fromRefuseApprovals) {
          refuseApprovals = true;
          if (!unattended) unattended = r.fromId;
        }
      }
    }
    return {
      ...(request ? { request } : {}),
      senderPermissions,
      newerAgentPermissions,
      ...(lowestSenderPermission ? { lowestSenderPermission } : {}),
      ...(unattended ? { unattended } : {}),
      refuseApprovals,
      replyCycle,
      newerAgentReplyCycle,
    };
  }

  /**
   * The project chats a project message sent by name waits for (`pendingTaskWake()`): at startup, those Harness Relay
   * stopping kept from being woken (`Orchestrator.wakePending()`). `from`: the chat that sent the newest of them, when
   * a chat did, whose reply says the language it was written in.
   */
  pendingTaskWakeThreads(): { id: string; from?: string }[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, (SELECT m2.from_conversation_id FROM task_messages m2 WHERE m2.group_id = c.group_id
                  AND m2.to_conversation_id = c.id AND m2.to_lead = 0 AND m2.held IS NULL AND m2.seq > COALESCE(c.task_read_seq, 0)
                  ORDER BY m2.seq DESC LIMIT 1) AS from_id
         FROM conversations c
         WHERE (c.task_role IS NULL OR c.task_role != 'discovery')
           AND EXISTS (SELECT 1 FROM task_messages m WHERE m.group_id = c.group_id AND m.to_conversation_id = c.id
                  AND m.to_lead = 0 AND m.held IS NULL AND m.seq > COALESCE(c.task_read_seq, 0))`,
      )
      .all() as { id: string; from_id: string | null }[];
    return rows.filter((r) => !this.deleted.has(r.id)).map((r) => ({ id: r.id, ...(r.from_id ? { from: r.from_id } : {}) }));
  }

  /** A task group's board as the user sees it. */
  taskBoard(groupId: string): TaskBoard | undefined {
    const group = this.groupRow(groupId);
    if (!group || group.task_since === null) return undefined;
    const plan = this.taskPlan(groupId);
    const adjustmentPlan = this.publicAdjustments(groupId);
    const goalAttachments = this.storedFileList('project', groupId);
    const threads = this.taskThreads(groupId);
    const threadIds = new Set(threads.map((th) => th.id));
    return {
      ...(goalAttachments.length ? { goalAttachments } : {}),
      groupId,
      name: group.name,
      goal: group.task_goal ?? '',
      since: group.task_since,
      updatedAt: group.task_updated_at ?? group.task_since,
      threads,
      cards: this.taskCards(groupId, threadIds),
      messages: this.taskMessages(groupId),
      asks: this.projectAskList(groupId),
      links: this.taskLinks(groupId, threads),
      pendingForUser: (
        this.db
          .prepare('SELECT * FROM task_messages WHERE group_id = ? AND to_user = 1 AND handled_at IS NULL ORDER BY seq')
          .all(groupId) as unknown as TaskMessageRow[]
      ).map(messageOfRow),
      waiting: this.taskWaiting(groupId),
      automations: this.taskAutomations(groupId, threads),
      scheduleProposals: this.taskScheduleProposals(threads),
      ...(plan ? { plan } : {}),
      ...(adjustmentPlan ? { adjustmentPlan } : {}),
      ...(group.task_root ? { root: group.task_root } : {}),
      ...(group.task_root && parseExtraRoots(group.task_extra_roots) ? { extraRoots: parseExtraRoots(group.task_extra_roots) } : {}),
      ...(parsePermissionLevel(group.task_permission) ? { permission: parsePermissionLevel(group.task_permission) } : {}),
      ...(group.task_lead_review ? { leadReview: true } : {}),
      ...(parseTechDepth(group.task_tech_depth) ? { techDepth: parseTechDepth(group.task_tech_depth) } : {}),
      ...(parseTaskReview(group.task_review) === 'manual' ? { review: 'manual' as const } : {}),
      ...(parseProjectStart(group.task_start) ? { start: parseProjectStart(group.task_start) } : {}),
      ...(parseBudget(group.task_budget) ? { budget: parseBudget(group.task_budget) } : {}),
      budgetUsage: this.projectUsage(groupId),
    };
  }

  /**
   * Lightweight, strictly read-only project board slice for `attentionDigest()` and
   * `GET /api/notifications/summary`: fetches only `threads`, unhandled `pendingForUser` messages,
   * and `adjustmentPlan` — skipping cards, full messages, links, attachments, automations,
   * schedule proposals, and `projectUsage()` (which flushes dirty usage rows to SQLite).
   */
  taskBoardForAttention(groupId: string): Pick<TaskBoard, 'threads' | 'pendingForUser' | 'adjustmentPlan'> | undefined {
    const group = this.groupRow(groupId);
    if (!group || group.task_since === null) return undefined;
    const adjustmentPlan = this.publicAdjustments(groupId);
    const threads = this.taskThreads(groupId);
    return {
      threads,
      pendingForUser: (
        this.db
          .prepare('SELECT * FROM task_messages WHERE group_id = ? AND to_user = 1 AND handled_at IS NULL ORDER BY seq')
          .all(groupId) as unknown as TaskMessageRow[]
      ).map(messageOfRow),
      ...(adjustmentPlan ? { adjustmentPlan } : {}),
    };
  }

  // Cumulative budget usage queries ---------------------------------------------------------

  private usageRowToBudgetUsage(
    row:
      | {
          cost_usd: number | null;
          total_tokens: number | null;
          reported: number | null;
          unreported: number | null;
          unmetered?: number | null;
        }
      | undefined,
  ): BudgetUsage {
    if (!row) return emptyBudgetUsage();
    return {
      costUsd: roundUsd(Number(row.cost_usd ?? 0)),
      totalTokens: Math.max(0, Math.floor(Number(row.total_tokens ?? 0))),
      costReportedReplies: Math.max(0, Math.floor(Number(row.reported ?? 0))),
      costUnreportedReplies: Math.max(0, Math.floor(Number(row.unreported ?? 0))),
      unmeteredReplies: Math.max(0, Math.floor(Number(row.unmetered ?? 0))),
    };
  }

  /** Flush dirty conversations whose messages can contribute to `convId`'s usage (itself or scheduled spawns). */
  private flushDirtyForUsage(match: (convId: string, conv: Conversation | undefined) => boolean): void {
    if (!this.dirty.size) return;
    for (const id of [...this.dirty.keys()]) {
      const conv = this.cache.get(id);
      if (match(id, conv)) this.flush(id);
    }
  }

  /**
   * Cumulative recorded agent usage for one conversation, including messages in `newChat`
   * conversations spawned by its own schedule (`schedules.made_id`) without double counting
   * in-chat scheduled messages.
   */
  conversationUsage(convId: string): BudgetUsage {
    if (this.dirty.size) {
      const madeIds = new Set(
        (
          this.stmt('SELECT made_id FROM schedules WHERE conversation_id = ? AND made_id IS NOT NULL').all(convId) as {
            made_id: string;
          }[]
        ).map((r) => r.made_id),
      );
      this.flushDirtyForUsage(
        (id, conv) => id === convId || (madeIds.size > 0 && Boolean(conv?.messages.some((m) => m.scheduleId && madeIds.has(m.scheduleId)))),
      );
    }
    const row = this.stmt(
      `SELECT COALESCE(SUM(cost_usd), 0) AS cost_usd,
              COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0) AS total_tokens,
              SUM(CASE WHEN cost_usd IS NOT NULL THEN 1 ELSE 0 END) AS reported,
              SUM(CASE WHEN cost_usd IS NULL AND status != 'streaming' THEN 1 ELSE 0 END) AS unreported,
              SUM(CASE WHEN status != 'streaming' AND COALESCE(cost_usd, 0) <= 0 AND (COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)) <= 0 THEN 1 ELSE 0 END) AS unmetered
       FROM (
         SELECT id, cost_usd, input_tokens, output_tokens, status
         FROM messages
         WHERE author_kind = 'agent' AND conversation_id = ?
         UNION
         SELECT id, cost_usd, input_tokens, output_tokens, status
         FROM messages
         WHERE author_kind = 'agent'
           AND schedule_id IN (SELECT made_id FROM schedules WHERE conversation_id = ? AND made_id IS NOT NULL)
         UNION ALL
         SELECT id, cost_usd, input_tokens, output_tokens, status
         FROM side_follow_up_messages
         WHERE conversation_id = ? AND role = 'agent'
       )`,
    ).get(convId, convId, convId) as
      | {
          cost_usd: number | null;
          total_tokens: number | null;
          reported: number | null;
          unreported: number | null;
          unmetered: number | null;
        }
      | undefined;
    return this.usageRowToBudgetUsage(row);
  }

  /**
   * Cumulative recorded agent usage across all threads in a project (`groupId`), including
   * `newChat` conversations spawned by schedules owned by threads in that project.
   */
  projectUsage(groupId: string): BudgetUsage {
    if (this.dirty.size) {
      const groupThreadIds = new Set(
        (this.stmt('SELECT id FROM conversations WHERE group_id = ?').all(groupId) as { id: string }[]).map((r) => r.id),
      );
      const madeIds = new Set(
        (
          this.stmt(
            'SELECT s.made_id FROM schedules s JOIN conversations sc ON sc.id = s.conversation_id WHERE sc.group_id = ? AND s.made_id IS NOT NULL',
          ).all(groupId) as { made_id: string }[]
        ).map((r) => r.made_id),
      );
      this.flushDirtyForUsage(
        (id, conv) =>
          groupThreadIds.has(id) || (madeIds.size > 0 && Boolean(conv?.messages.some((m) => m.scheduleId && madeIds.has(m.scheduleId)))),
      );
    }
    const row = this.stmt(
      `SELECT COALESCE(SUM(cost_usd), 0) AS cost_usd,
              COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0) AS total_tokens,
              SUM(CASE WHEN cost_usd IS NOT NULL THEN 1 ELSE 0 END) AS reported,
              SUM(CASE WHEN cost_usd IS NULL AND status != 'streaming' THEN 1 ELSE 0 END) AS unreported,
              SUM(CASE WHEN status != 'streaming' AND COALESCE(cost_usd, 0) <= 0 AND (COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)) <= 0 THEN 1 ELSE 0 END) AS unmetered
       FROM (
         SELECT m.id, m.cost_usd, m.input_tokens, m.output_tokens, m.status
         FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         WHERE m.author_kind = 'agent' AND c.group_id = ?
         UNION
         SELECT m.id, m.cost_usd, m.input_tokens, m.output_tokens, m.status
         FROM messages m
         WHERE m.author_kind = 'agent'
           AND m.schedule_id IN (
             SELECT s.made_id
             FROM schedules s
             JOIN conversations sc ON sc.id = s.conversation_id
             WHERE sc.group_id = ? AND s.made_id IS NOT NULL
           )
         UNION ALL
         SELECT s.id, s.cost_usd, s.input_tokens, s.output_tokens, s.status
         FROM side_follow_up_messages s
         JOIN conversations c ON c.id = s.conversation_id
         WHERE c.group_id = ? AND s.role = 'agent'
       )`,
    ).get(groupId, groupId, groupId) as
      | {
          cost_usd: number | null;
          total_tokens: number | null;
          reported: number | null;
          unreported: number | null;
          unmetered: number | null;
        }
      | undefined;
    return this.usageRowToBudgetUsage(row);
  }

  /** Cumulative recorded agent usage across all runs produced by an automation (`schedules.made_id`). */
  scheduleUsage(scheduleId: string): BudgetUsage {
    if (this.dirty.size) this.flushAll();
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(cost_usd), 0) AS cost_usd,
                COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0) AS total_tokens,
                SUM(CASE WHEN cost_usd IS NOT NULL THEN 1 ELSE 0 END) AS reported,
                SUM(CASE WHEN cost_usd IS NULL AND status != 'streaming' THEN 1 ELSE 0 END) AS unreported,
                SUM(CASE WHEN status != 'streaming' AND COALESCE(cost_usd, 0) <= 0 AND (COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)) <= 0 THEN 1 ELSE 0 END) AS unmetered
         FROM messages
         WHERE schedule_id = ? AND author_kind = 'agent'`,
      )
      .get(scheduleId) as
      | {
          cost_usd: number | null;
          total_tokens: number | null;
          reported: number | null;
          unreported: number | null;
          unmetered: number | null;
        }
      | undefined;
    return this.usageRowToBudgetUsage(row);
  }

  /**
   * Rolling-window recorded usage for the autonomous safety net (`AUTONOMOUS_BUDGET_WINDOW_MS`, 24h):
   * - When `scheduleId` is provided: counts only agent replies produced by that automation (`schedule_id = ?`)
   *   since `sinceMs`, so long-running daily health briefs never freeze from lifetime accumulation.
   * - Otherwise (non-scheduled autonomous runs: project wakes, auto-explore, auto-fix, job wakes): counts only
   *   autonomous agent replies (`autonomous = 1`) in `convId` since `sinceMs`, excluding human interactive spend.
   */
  autonomousUsage(convId: string, sinceMs: number, scheduleId?: string): BudgetUsage {
    if (this.dirty.size) this.flushAll();
    const row = scheduleId
      ? (this.db
          .prepare(
            `SELECT COALESCE(SUM(cost_usd), 0) AS cost_usd,
                    COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0) AS total_tokens,
                    SUM(CASE WHEN cost_usd IS NOT NULL THEN 1 ELSE 0 END) AS reported,
                    SUM(CASE WHEN cost_usd IS NULL AND status != 'streaming' THEN 1 ELSE 0 END) AS unreported,
                    SUM(CASE WHEN status != 'streaming' AND COALESCE(cost_usd, 0) <= 0 AND (COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)) <= 0 THEN 1 ELSE 0 END) AS unmetered
             FROM messages
             WHERE schedule_id = ? AND author_kind = 'agent' AND created_at >= ?`,
          )
          .get(scheduleId, sinceMs) as
          | {
              cost_usd: number | null;
              total_tokens: number | null;
              reported: number | null;
              unreported: number | null;
              unmetered: number | null;
            }
          | undefined)
      : (this.db
          .prepare(
            `SELECT COALESCE(SUM(cost_usd), 0) AS cost_usd,
                    COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0) AS total_tokens,
                    SUM(CASE WHEN cost_usd IS NOT NULL THEN 1 ELSE 0 END) AS reported,
                    SUM(CASE WHEN cost_usd IS NULL AND status != 'streaming' THEN 1 ELSE 0 END) AS unreported,
                    SUM(CASE WHEN status != 'streaming' AND COALESCE(cost_usd, 0) <= 0 AND (COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)) <= 0 THEN 1 ELSE 0 END) AS unmetered
             FROM messages
             WHERE conversation_id = ? AND author_kind = 'agent' AND autonomous = 1 AND created_at >= ?`,
          )
          .get(convId, sinceMs) as
          | {
              cost_usd: number | null;
              total_tokens: number | null;
              reported: number | null;
              unreported: number | null;
              unmetered: number | null;
            }
          | undefined);
    return this.usageRowToBudgetUsage(row);
  }

  /** Find the owning conversation ID for an automation (`schedules.made_id`). */
  scheduleSourceByMadeId(scheduleId: string): string | undefined {
    const row = this.db.prepare('SELECT conversation_id FROM schedules WHERE made_id = ?').get(scheduleId) as
      { conversation_id: string } | undefined;
    return row?.conversation_id;
  }

  /** Find every conversation that has messages recorded under an automation (`messages.schedule_id`). */
  conversationsByScheduleId(scheduleId: string): string[] {
    if (this.dirty.size) this.flushAll();
    const rows = this.db.prepare('SELECT DISTINCT conversation_id FROM messages WHERE schedule_id = ?').all(scheduleId) as {
      conversation_id: string;
    }[];
    return rows.map((r) => r.conversation_id);
  }

  /** Automations saved on the project's tasks, in the tasks' order (live cache wins over disk). */
  private taskAutomations(groupId: string, threads: readonly TaskThread[]): TaskAutomation[] {
    if (!threads.length) return [];
    const stored = new Map<string, ConversationSchedule>();
    if (threads.some((th) => !this.cache.has(th.id))) {
      const rows = this.db
        .prepare('SELECT s.* FROM schedules s JOIN conversations c ON c.id = s.conversation_id WHERE c.group_id = ?')
        .all(groupId) as unknown as ScheduleRow[];
      for (const row of rows) {
        const parsed = toSchedule(row);
        if (parsed) stored.set(row.conversation_id, parsed);
      }
    }
    const out: TaskAutomation[] = [];
    for (const th of threads) {
      const live = this.cache.get(th.id);
      const s = live ? live.schedule : stored.get(th.id);
      if (!s) continue;
      out.push({
        threadId: th.id,
        threadTitle: th.title,
        text: s.text,
        ...(s.goal ? { goal: s.goal } : {}),
        repeat: s.repeat,
        timeZone: s.timeZone,
        enabled: s.enabled,
        ...(s.nextRunAt !== undefined ? { nextRunAt: s.nextRunAt } : {}),
        ...(s.lastRunAt !== undefined ? { lastRunAt: s.lastRunAt } : {}),
        ...(s.lastResult ? { lastResult: s.lastResult } : {}),
        ...(s.repeat.kind === 'event' && s.enabled && s.watches?.some((w) => w.error) ? { watchError: true } : {}),
      });
    }
    return out;
  }

  /** Pending proposed automations in the project's tasks, oldest first (live cache wins over disk). */
  private taskScheduleProposals(threads: readonly TaskThread[]): TaskScheduleProposal[] {
    if (!threads.length) return [];
    const byId = new Map(threads.map((th) => [th.id, th]));
    const out: TaskScheduleProposal[] = [];
    const uncachedIds: string[] = [];
    for (const th of threads) {
      const live = this.cache.get(th.id);
      if (!live) {
        uncachedIds.push(th.id);
        continue;
      }
      for (const msg of live.messages) {
        if (msg.status === 'streaming') continue;
        const part = msg.parts.find((p) => p.type === 'schedule');
        if (!part || part.type !== 'schedule' || part.status || !part.proposal.text) continue;
        const author = msg.author;
        const agentName = author.kind === 'agent' ? (live.agents.find((a) => a.id === author.agentId)?.name ?? msg.agentName) : undefined;
        out.push({
          threadId: th.id,
          threadTitle: th.title,
          messageId: msg.id,
          ...(agentName ? { agentName } : {}),
          createdAt: msg.createdAt,
          proposal: part.proposal,
        });
      }
    }
    if (uncachedIds.length) {
      // Query only uncached threads via messages_by_conversation → sqlite_autoindex_message_parts_1 (never scanning all message_parts).
      const seenMessages = new Set<string>();
      for (let i = 0; i < uncachedIds.length; i += 400) {
        const chunk = uncachedIds.slice(i, i + 400);
        const placeholders = chunk.map(() => '?').join(', ');
        const rows = this.db
          .prepare(
            `SELECT m.conversation_id, m.id AS message_id, m.author_kind,
                    COALESCE(a.name, m.agent_name) AS agent_name,
                    m.created_at, m.status, p.data
             FROM messages m
             CROSS JOIN message_parts p ON p.message_id = m.id
             LEFT JOIN conversation_agents a ON a.conversation_id = m.conversation_id AND a.agent_id = m.agent_id
             WHERE m.conversation_id IN (${placeholders}) AND p.type = 'schedule'
             ORDER BY m.created_at ASC, m.seq ASC, p.idx ASC`,
          )
          .all(...chunk) as {
          conversation_id: string;
          message_id: string;
          author_kind: string;
          agent_name: string | null;
          created_at: number;
          status: string;
          data: string | null;
        }[];
        for (const r of rows) {
          if (seenMessages.has(r.message_id)) continue;
          seenMessages.add(r.message_id);
          const th = byId.get(r.conversation_id);
          if (!th || r.status === 'streaming') continue;
          const d = parseJson<{ proposal?: unknown; status?: unknown }>(r.data, {});
          if (d.status === 'created' || d.status === 'dismissed') continue;
          const proposal = readProposal(d.proposal);
          if (!proposal || !proposal.text) continue;
          out.push({
            threadId: th.id,
            threadTitle: th.title,
            messageId: r.message_id,
            ...(r.author_kind === 'agent' && r.agent_name ? { agentName: r.agent_name } : {}),
            createdAt: r.created_at,
            proposal,
          });
        }
      }
    }
    return out.sort((a, b) => a.createdAt - b.createdAt || a.threadId.localeCompare(b.threadId) || a.messageId.localeCompare(b.messageId));
  }

  /** The conversations' working directories (all of each), each once, the most recently used first. */
  listCwds(): string[] {
    const rows = this.db.prepare('SELECT cwd, extra_cwds FROM conversations ORDER BY updated_at DESC, cwd').all() as {
      cwd: string;
      extra_cwds: string | null;
    }[];
    return [...new Set(rows.flatMap((r) => [r.cwd, ...extraCwdsOf(r.extra_cwds)]))];
  }

  // Search -------------------------------------------------------------------------

  /**
   * Conversations whose title or messages (what the user and the agents wrote) contain every word of
   * `query`, ignoring case: those whose title matches first, then the most recent.
   */
  search(query: string, limit = 50): SearchResult[] {
    const terms = searchTerms(query);
    if (!terms.length) return [];
    const termsLower = terms.map((t) => t.toLowerCase());
    try {
      this.flushAll(); // replies still streaming are searchable too
    } catch (err) {
      console.error('[store] could not save messages before searching:', err);
    }
    const like = terms.map((t) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    interface ConvSearchAcc {
      found: Set<string>;
      msgIds: Set<string>;
      bestText?: string;
      bestCount: number;
    }
    const byConv = new Map<string, ConvSearchAcc>();
    const recordHit = (convId: string, msgId: string, text: string) => {
      const lower = text.toLowerCase();
      let hitCount = 0;
      for (let i = 0; i < termsLower.length; i++) {
        if (lower.includes(termsLower[i]!)) hitCount++;
      }
      if (!hitCount) return;
      let acc = byConv.get(convId);
      if (!acc) {
        acc = { found: new Set(), msgIds: new Set(), bestCount: 0 };
        byConv.set(convId, acc);
      }
      acc.msgIds.add(msgId);
      for (let i = 0; i < termsLower.length; i++) {
        if (lower.includes(termsLower[i]!)) acc.found.add(termsLower[i]!);
      }
      // Keep the first part with the strictly highest number of matched words, never materializing all hit texts in RAM.
      if (hitCount > acc.bestCount) {
        acc.bestCount = hitCount;
        acc.bestText = text;
      }
    };
    const partIter = this.db
      .prepare(
        `SELECT m.conversation_id, m.id AS message_id, p.text FROM message_parts p JOIN messages m ON m.id = p.message_id
         WHERE p.type IN ('text', 'steps', 'ui', 'html-widget') AND m.author_kind IN ('user', 'agent') AND (${like.map(() => "p.text LIKE ? ESCAPE '\\'").join(' OR ')})
         ORDER BY m.conversation_id, m.seq, p.idx`,
      )
      .iterate(...like) as IterableIterator<{ conversation_id: string; message_id: string; text: string }>;
    for (const h of partIter) recordHit(h.conversation_id, h.message_id, h.text);
    // The lead agent's reviews too (their text is in `review`, not in parts): what they say, not their JSON.
    // Their column holds JSON, which escapes quotes and backslashes: the words are looked for as it writes them.
    const inJson = terms.map(
      (t) =>
        `%${JSON.stringify(t)
          .slice(1, -1)
          .replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
    );
    const reviewIter = this.db
      .prepare(
        `SELECT conversation_id, id AS message_id, review FROM messages
         WHERE review IS NOT NULL AND (${inJson.map(() => "review LIKE ? ESCAPE '\\'").join(' OR ')})`,
      )
      .iterate(...inJson) as IterableIterator<{ conversation_id: string; message_id: string; review: string }>;
    for (const r of reviewIter) {
      const text = reviewText(parseReview(r.review));
      if (text) recordHit(r.conversation_id, r.message_id, text);
    }
    const rows = this.stmt('SELECT id, title, updated_at, group_id, branch FROM conversations').all() as {
      id: string;
      title: string;
      updated_at: number;
      group_id: string | null;
      branch: string | null;
    }[];
    const titles = new Map(rows.map((r) => [r.id, this.cache.get(r.id)?.title ?? r.title]));
    const results: (SearchResult & { titleMatch: boolean })[] = [];
    for (const r of rows) {
      const live = this.cache.get(r.id);
      const title = live?.title ?? r.title;
      const branch = live ? live.branch : branchOf(r.branch).branch;
      const found = new Set(termsIn(title, terms).map((t) => t.toLowerCase()));
      const titleMatch = found.size === terms.length;
      const acc = byConv.get(r.id);
      if (acc) for (const term of acc.found) found.add(term);
      if (found.size < terms.length) continue;
      results.push({
        id: r.id,
        title,
        updatedAt: live?.updatedAt ?? r.updated_at,
        ...(r.group_id ? { groupId: r.group_id } : {}),
        ...(acc?.bestText ? { snippet: snippetAround(acc.bestText, terms) } : {}),
        matches: acc ? acc.msgIds.size : 0,
        ...(branch ? { branchFrom: titles.get(branch.fromId) ?? branch.fromTitle } : {}),
        titleMatch,
      });
    }
    return results
      .sort((a, b) => Number(b.titleMatch) - Number(a.titleMatch) || b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map(({ titleMatch: _titleMatch, ...r }) => r);
  }

  // Presets ------------------------------------------------------------------------

  listPresets(): TeamPreset[] {
    const rows = this.db.prepare('SELECT * FROM presets ORDER BY created_at').all() as {
      id: string;
      name: string;
      description: string | null;
      mode: Mode;
      rounds: number;
      max_hops: number;
      permission: Permission;
      checks: string | null;
    }[];
    const agentStmt = this.db.prepare(
      'SELECT agent_id, name, provider, role, model, effort, tools, account, limits, permission FROM preset_agents WHERE preset_id = ? ORDER BY position',
    );
    const user = rows.map<TeamPreset>((r) => ({
      id: r.id,
      name: r.name,
      description: opt(r.description),
      agents: (agentStmt.all(r.id) as unknown as AgentRow[]).map(toAgent),
      settings: { mode: r.mode, rounds: r.rounds, maxHops: r.max_hops, permission: r.permission, ...checkListOf(r.checks) },
    }));
    return [...builtinPresets(currentLang()), ...user];
  }

  savePreset(p: TeamPreset): void {
    transaction(this.db, () => {
      const s = p.settings;
      this.db
        .prepare(
          `INSERT INTO presets (id, name, description, mode, rounds, max_hops, permission, created_at, checks)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, mode = excluded.mode,
             rounds = excluded.rounds, max_hops = excluded.max_hops, permission = excluded.permission, checks = excluded.checks`,
        )
        .run(
          p.id,
          p.name,
          nul(p.description),
          s.mode,
          s.rounds,
          s.maxHops,
          s.permission,
          Date.now(),
          s.checks ? JSON.stringify(s.checks) : null,
        );
      this.db.prepare('DELETE FROM preset_agents WHERE preset_id = ?').run(p.id);
      const insert = this.db.prepare(
        `INSERT INTO preset_agents (preset_id, position, agent_id, name, provider, role, model, effort, tools, account, limits, permission)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      p.agents.forEach((a, i) =>
        insert.run(
          p.id,
          i,
          a.id,
          a.name,
          a.provider,
          a.role,
          nul(a.model),
          nul(a.effort),
          toolsJson(a),
          a.account || null,
          limitsJson(a),
          nul(a.permission),
        ),
      );
    });
  }

  deletePreset(id: string): void {
    this.db.prepare('DELETE FROM presets WHERE id = ?').run(id);
  }

  // Team checks' baselines (where the run of a conversation's latest result started from) -----------

  /** Keep where the run of a conversation's latest check result (`messageId`) started from, replacing the one before. */
  saveChecksBaseline(convId: string, messageId: string, baseline: unknown): void {
    if (this.deleted.has(convId)) return;
    this.db
      .prepare(
        `INSERT INTO check_baselines (conversation_id, message_id, data) VALUES (?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET message_id = excluded.message_id, data = excluded.data`,
      )
      .run(convId, messageId, JSON.stringify(baseline));
  }

  /** Where the run of this check result started from, when it is the conversation's latest one with a baseline. */
  checksBaseline<T>(convId: string, messageId: string): T | undefined {
    const row = this.db.prepare('SELECT message_id, data FROM check_baselines WHERE conversation_id = ?').get(convId) as
      { message_id: string; data: string } | undefined;
    if (!row || row.message_id !== messageId) return undefined;
    return parseJson<T | undefined>(row.data, undefined);
  }

  // Notification inbox (the sidebar's bell; recorded by src/server/inbox.ts) -------------------

  /**
   * Keeps a notification about a conversation or a project, unread; past `INBOX_KEPT`, the oldest go. Returns it,
   * or undefined when its conversation or project is gone (or the group is no longer a project).
   */
  addNotification(
    n: (
      | { conversationId: string; groupId?: undefined; workspaceAsk?: undefined }
      | { groupId: string; conversationId?: undefined; workspaceAsk?: undefined }
      | { workspaceAsk: true; conversationId?: undefined; groupId?: undefined }
    ) & {
      id: string;
      kind: AlertKind;
      agent?: string;
      text?: string;
      createdAt: number;
    },
  ): InboxItem | undefined {
    if (n.conversationId !== undefined) {
      if (this.deleted.has(n.conversationId)) return undefined;
    } else if (n.groupId !== undefined) {
      if (!this.getGroup(n.groupId)?.task) return undefined;
    } else if (!n.workspaceAsk || (n.kind !== 'workspaceAsk' && n.kind !== 'workspaceAskError')) {
      return undefined;
    }
    try {
      transaction(this.db, () => {
        this.db
          .prepare('INSERT INTO notifications (id, conversation_id, group_id, kind, agent, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(n.id, nul(n.conversationId), nul(n.groupId), n.kind, nul(n.agent), nul(n.text), n.createdAt);
        this.db
          .prepare('DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY created_at DESC, rowid DESC LIMIT ?)')
          .run(INBOX_KEPT);
      });
    } catch {
      // Its conversation or project is no longer in the database.
      return undefined;
    }
    return this.notifications().find((x) => x.id === n.id);
  }

  /** Every notification kept, the newest first, with its conversation's title or project's name now. */
  notifications(): InboxItem[] {
    const rows = this.db
      .prepare(
        `SELECT n.id, n.conversation_id, n.group_id, COALESCE(c.title, g.name, '') AS title,
                cg.name AS project_name, n.kind, n.agent, n.text, n.created_at, n.read_at
         FROM notifications n
         LEFT JOIN conversations c ON c.id = n.conversation_id
         LEFT JOIN conversation_groups g ON g.id = n.group_id
         LEFT JOIN conversation_groups cg ON cg.id = c.group_id AND cg.task_since IS NOT NULL
         WHERE c.id IS NOT NULL
            OR (g.id IS NOT NULL AND g.task_since IS NOT NULL)
            OR (n.conversation_id IS NULL AND n.group_id IS NULL AND n.kind IN ('workspaceAsk', 'workspaceAskError'))
         ORDER BY n.created_at DESC, n.rowid DESC`,
      )
      .all() as unknown as (NotificationRow & { project_name: string | null })[];
    return rows
      .filter((r) => (ALERT_KINDS as readonly string[]).includes(r.kind))
      .map((r) => {
        const convTitle = r.conversation_id !== null ? (this.cache.get(r.conversation_id)?.title ?? r.title) : r.title;
        const title = (r.kind === 'brief' || r.kind === 'briefError') && r.project_name ? r.project_name : convTitle;
        return {
          id: r.id,
          ...(r.conversation_id !== null ? { conversationId: r.conversation_id } : {}),
          ...(r.group_id !== null ? { groupId: r.group_id } : {}),
          title,
          kind: r.kind as AlertKind,
          ...(r.agent ? { agent: r.agent } : {}),
          ...(r.text ? { text: r.text } : {}),
          createdAt: r.created_at,
          read: r.read_at !== null,
        };
      });
  }

  /** How many are unread, in which conversations and projects, and the newest one's id. */
  notificationSummary(): InboxSummary {
    const kindPlaceholders = ALERT_KINDS.map(() => '?').join(', ');
    const unreadConv = this.db
      .prepare(
        `SELECT n.conversation_id, COUNT(*) AS n
         FROM notifications n JOIN conversations c ON c.id = n.conversation_id
         WHERE n.read_at IS NULL AND n.kind IN (${kindPlaceholders})
         GROUP BY n.conversation_id ORDER BY MAX(n.created_at) DESC`,
      )
      .all(...ALERT_KINDS) as { conversation_id: string; n: number }[];
    const unreadProj = this.db
      .prepare(
        `SELECT n.group_id, COUNT(*) AS n
         FROM notifications n JOIN conversation_groups g ON g.id = n.group_id
         WHERE n.read_at IS NULL AND n.kind IN (${kindPlaceholders}) AND g.task_since IS NOT NULL
         GROUP BY n.group_id ORDER BY MAX(n.created_at) DESC`,
      )
      .all(...ALERT_KINDS) as { group_id: string; n: number }[];
    const adjustments = this.db
      .prepare(
        `SELECT n.id, n.group_id, g.name AS title, n.text
         FROM notifications n JOIN conversation_groups g ON g.id = n.group_id
         WHERE n.read_at IS NULL AND n.kind = 'adjustments' AND g.task_since IS NOT NULL
         ORDER BY n.created_at DESC, n.rowid DESC`,
      )
      .all() as { id: string; group_id: string; title: string; text: string | null }[];
    const briefs = this.db
      .prepare(
        `SELECT n.id, n.conversation_id, c.group_id, COALESCE(g.name, c.title) AS title, n.kind, n.text
         FROM notifications n
         JOIN conversations c ON c.id = n.conversation_id
         JOIN conversation_groups g ON g.id = c.group_id
         WHERE n.read_at IS NULL AND n.kind IN ('brief', 'briefError') AND g.task_since IS NOT NULL
         ORDER BY n.created_at DESC, n.rowid DESC`,
      )
      .all() as {
      id: string;
      conversation_id: string;
      group_id: string;
      title: string;
      kind: 'brief' | 'briefError';
      text: string | null;
    }[];
    const wsAsks = this.db
      .prepare(
        `SELECT n.id, n.kind, n.agent, n.text
         FROM notifications n
         WHERE n.read_at IS NULL AND n.conversation_id IS NULL AND n.group_id IS NULL AND n.kind IN ('workspaceAsk', 'workspaceAskError')
         ORDER BY n.created_at DESC, n.rowid DESC`,
      )
      .all() as { id: string; kind: 'workspaceAsk' | 'workspaceAskError'; agent: string | null; text: string | null }[];
    const newest = this.db
      .prepare(
        `SELECT n.id FROM notifications n
         LEFT JOIN conversations c ON c.id = n.conversation_id
         LEFT JOIN conversation_groups g ON g.id = n.group_id
         WHERE n.kind IN (${kindPlaceholders})
           AND (c.id IS NOT NULL
             OR (g.id IS NOT NULL AND g.task_since IS NOT NULL)
             OR (n.conversation_id IS NULL AND n.group_id IS NULL AND n.kind IN ('workspaceAsk', 'workspaceAskError')))
         ORDER BY n.created_at DESC, n.rowid DESC LIMIT 1`,
      )
      .get(...ALERT_KINDS) as { id: string } | undefined;
    const projectAdjustments: InboxProjectAdjustment[] = adjustments.map((a) => ({
      id: a.id,
      groupId: a.group_id,
      title: a.title,
      ...(a.text ? { text: a.text } : {}),
    }));
    const projectBriefs: InboxProjectBrief[] = briefs.map((b) => ({
      id: b.id,
      conversationId: b.conversation_id,
      groupId: b.group_id,
      title: b.title,
      kind: b.kind,
      ...(b.text ? { text: b.text } : {}),
    }));
    const workspaceAsks: InboxWorkspaceAsk[] = wsAsks.map((w) => ({
      id: w.id,
      kind: w.kind,
      ...(w.agent ? { agent: w.agent } : {}),
      ...(w.text ? { text: w.text } : {}),
    }));
    const briefSynthesizing = this.activeBriefSyntheses();
    const workspaceAskRunning = this.workspaceAskRunning();
    return {
      unread: unreadConv.reduce((sum, r) => sum + r.n, 0) + unreadProj.reduce((sum, r) => sum + r.n, 0) + workspaceAsks.length,
      unreadIn: unreadConv.map((r) => r.conversation_id),
      ...(unreadProj.length ? { unreadProjects: unreadProj.map((r) => r.group_id) } : {}),
      ...(newest ? { newest: newest.id } : {}),
      ...(projectAdjustments.length ? { projectAdjustments } : {}),
      ...(projectBriefs.length ? { projectBriefs } : {}),
      ...(briefSynthesizing.length ? { briefSynthesizing } : {}),
      ...(workspaceAsks.length ? { workspaceAsks } : {}),
      ...(workspaceAskRunning ? { workspaceAskRunning: true } : {}),
    };
  }

  /** Marks notifications read (those named, those of one conversation or project, workspace-ask, or all); returns how many were unread. */
  readNotifications(which: InboxReadRequest, now = Date.now()): number {
    if ('all' in which) return Number(this.db.prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL').run(now).changes);
    if ('workspaceAsk' in which) {
      return Number(
        this.db
          .prepare(
            `UPDATE notifications SET read_at = ?
             WHERE read_at IS NULL AND conversation_id IS NULL AND group_id IS NULL AND kind IN ('workspaceAsk', 'workspaceAskError')`,
          )
          .run(now).changes,
      );
    }
    if ('conversationId' in which) {
      return Number(
        this.db.prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND conversation_id = ?').run(now, which.conversationId)
          .changes,
      );
    }
    if ('groupId' in which) {
      return Number(
        this.db.prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND group_id = ?').run(now, which.groupId).changes,
      );
    }
    return transaction(this.db, () => {
      const mark = this.db.prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND id = ?');
      return which.ids.reduce((n, id) => n + Number(mark.run(now, id).changes), 0);
    });
  }

  /** Marks only background project brief synthesis notifications (`brief`, `briefError`) for `convId` read. */
  readBriefNotifications(convId: string, now = Date.now()): number {
    return Number(
      this.db
        .prepare("UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND conversation_id = ? AND kind IN ('brief', 'briefError')")
        .run(now, convId).changes,
    );
  }

  /** Whether a specific global Ask-the-Lead notification is still unread (invalidates stale held/deferred pushes). */
  hasUnreadWorkspaceAsk(notificationId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM notifications
           WHERE id = ? AND read_at IS NULL AND conversation_id IS NULL AND group_id IS NULL
             AND kind IN ('workspaceAsk', 'workspaceAskError')`,
        )
        .get(notificationId),
    );
  }

  /** Removes every notification. */
  clearNotifications(): void {
    this.db.prepare('DELETE FROM notifications').run();
  }

  // RFC-003: alert_dedupe & read-only attention digest sources --------------------------------

  alertDedupe(conversationId: string, channel: 'run' | 'command'): AlertDedupe | undefined {
    const row = this.db
      .prepare('SELECT key, first_at, last_at, count FROM alert_dedupe WHERE conversation_id = ? AND channel = ?')
      .get(conversationId, channel) as { key: string; first_at: number; last_at: number; count: number } | undefined;
    return row ? { key: row.key, firstAt: row.first_at, lastAt: row.last_at, count: row.count } : undefined;
  }

  saveAlertDedupe(conversationId: string, channel: 'run' | 'command', rec: AlertDedupe | undefined): void {
    if (!rec) {
      this.db.prepare('DELETE FROM alert_dedupe WHERE conversation_id = ? AND channel = ?').run(conversationId, channel);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO alert_dedupe (conversation_id, channel, key, first_at, last_at, count)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id, channel) DO UPDATE SET
           key = excluded.key, first_at = excluded.first_at, last_at = excluded.last_at, count = excluded.count`,
      )
      .run(conversationId, channel, rec.key, rec.firstAt, rec.lastAt, rec.count);
  }

  /** Pending outbox items (read-only), optionally scoped to a set of conversation ids, for the attention digest. */
  pendingOutboxForAttention(convIds?: readonly string[]): {
    id: string;
    conversationId: string;
    title: string;
    summary: string;
    createdAt: number;
  }[] {
    if (convIds && !convIds.length) return [];
    const rows = (
      convIds
        ? this.db
            .prepare(
              `SELECT o.id, o.conversation_id, COALESCE(c.title, o.title) AS conv_title, o.title AS summary, o.created_at
               FROM outbox o LEFT JOIN conversations c ON c.id = o.conversation_id
               WHERE o.status = 'pending' AND o.conversation_id IN (SELECT value FROM json_each(?))
               ORDER BY o.created_at ASC`,
            )
            .all(JSON.stringify(convIds))
        : this.db
            .prepare(
              `SELECT o.id, o.conversation_id, COALESCE(c.title, o.title) AS conv_title, o.title AS summary, o.created_at
               FROM outbox o LEFT JOIN conversations c ON c.id = o.conversation_id
               WHERE o.status = 'pending'
               ORDER BY o.created_at ASC`,
            )
            .all()
    ) as { id: string; conversation_id: string; conv_title: string; summary: string; created_at: number }[];
    return rows.map((r) => ({
      id: r.id,
      conversationId: r.conversation_id,
      title: r.conv_title,
      summary: r.summary,
      createdAt: r.created_at,
    }));
  }

  /** Unread brief/briefError notifications (read-only), optionally scoped to a project group or its conversations. */
  unreadBriefsForAttention(scope?: { groupId: string; convIds: readonly string[] }): {
    id: string;
    conversationId?: string;
    groupId?: string;
    title: string;
    detail?: string;
    createdAt: number;
  }[] {
    const rows = (
      scope
        ? this.db
            .prepare(
              `SELECT n.id, n.conversation_id, n.group_id, COALESCE(c.title, g.name, '') AS title, n.text, n.created_at
               FROM notifications n
               LEFT JOIN conversations c ON c.id = n.conversation_id
               LEFT JOIN conversation_groups g ON g.id = n.group_id
               WHERE n.read_at IS NULL AND n.kind IN ('brief', 'briefError')
                 AND (n.group_id = ? OR n.conversation_id IN (SELECT value FROM json_each(?)))
               ORDER BY n.created_at ASC`,
            )
            .all(scope.groupId, JSON.stringify(scope.convIds))
        : this.db
            .prepare(
              `SELECT n.id, n.conversation_id, n.group_id, COALESCE(c.title, g.name, '') AS title, n.text, n.created_at
               FROM notifications n
               LEFT JOIN conversations c ON c.id = n.conversation_id
               LEFT JOIN conversation_groups g ON g.id = n.group_id
               WHERE n.read_at IS NULL AND n.kind IN ('brief', 'briefError')
               ORDER BY n.created_at ASC`,
            )
            .all()
    ) as {
      id: string;
      conversation_id: string | null;
      group_id: string | null;
      title: string;
      text: string | null;
      created_at: number;
    }[];
    return rows.map((r) => ({
      id: r.id,
      ...(r.conversation_id ? { conversationId: r.conversation_id } : {}),
      ...(r.group_id ? { groupId: r.group_id } : {}),
      title: r.title,
      ...(r.text ? { detail: r.text } : {}),
      createdAt: r.created_at,
    }));
  }

  // Long-term memory ------------------------------------------------------------------------

  /** Active lexical index mode for long-term memory recall (`fts5` or `scan` fallback). */
  memoryIndexMode(): 'fts5' | 'scan' {
    return this._memoryIndexMode;
  }

  /**
   * Probe SQLite FTS5 capability and ensure the derived `memories_fts` index is up to date.
   * Never throws: any error falls back to `'scan'` (full-table BM25) without blocking startup.
   */
  ensureMemoryIndex(opts?: { probe?: () => boolean; termsVersion?: number }): 'fts5' | 'scan' {
    const version = opts?.termsVersion ?? MEMORY_TERMS_VERSION;
    try {
      const enabled = opts?.probe
        ? opts.probe()
        : Boolean((this.db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS ok").get() as { ok: number } | undefined)?.ok);
      if (!enabled) {
        this._memoryIndexMode = 'scan';
        return 'scan';
      }
      this.db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(terms, tokenize = 'ascii')");
      const activeCount = Number((this.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE state = 'active'").get() as { n: number }).n);
      const indexedCount = Number((this.db.prepare('SELECT COUNT(*) AS n FROM memories_fts').get() as { n: number }).n);
      const missingTermsLen = Boolean(this.db.prepare("SELECT 1 FROM memories WHERE state = 'active' AND terms_len IS NULL LIMIT 1").get());
      const metaRaw = (this.db.prepare("SELECT value FROM app_settings WHERE key = 'memory_index'").get() as { value: string } | undefined)
        ?.value;
      const meta = parseJson<{ v?: number; rows?: number }>(metaRaw ?? null, {});
      if (meta.v !== version || meta.rows !== activeCount || indexedCount !== activeCount || missingTermsLen) {
        transaction(this.db, () => {
          this.db.prepare('DELETE FROM memories_fts').run();
          // Ensure every row has a stable `seq` key before populating FTS.
          const withoutSeq = this.db.prepare('SELECT id FROM memories WHERE seq IS NULL ORDER BY rowid').all() as { id: string }[];
          if (withoutSeq.length) {
            let nextSeq = Number((this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM memories').get() as { m: number }).m);
            const setSeq = this.db.prepare('UPDATE memories SET seq = ? WHERE id = ?');
            for (const r of withoutSeq) setSeq.run(++nextSeq, r.id);
          }
          const rows = this.db.prepare('SELECT id, seq, text, state FROM memories').all() as {
            id: string;
            seq: number;
            text: string;
            state: string;
          }[];
          const setLen = this.db.prepare('UPDATE memories SET terms_len = ? WHERE id = ?');
          const ins = this.db.prepare('INSERT INTO memories_fts (rowid, terms) VALUES (?, ?)');
          let active = 0;
          for (const r of rows) {
            const terms = memoryTerms(r.text);
            setLen.run(Math.max(1, terms.length), r.id);
            if (r.state === 'active') {
              ins.run(r.seq, terms.map(ftsToken).join(' '));
              active++;
            }
          }
          this.db
            .prepare(
              "INSERT INTO app_settings (key, value) VALUES ('memory_index', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            )
            .run(JSON.stringify({ v: version, rows: active }));
        });
      }
      this._memoryIndexMode = 'fts5';
      return 'fts5';
    } catch (err) {
      console.error('[memory] lexical index unavailable, recall scans:', err);
      this._memoryIndexMode = 'scan';
      return 'scan';
    }
  }

  /** Every note, whatever its state, the most recently changed first. */
  memoryNotes(): MemoryNote[] {
    return (this.db.prepare('SELECT * FROM memories ORDER BY updated_at DESC, rowid DESC').all() as unknown as MemoryRow[]).map(
      toMemoryNote,
    );
  }

  memoryNote(id: string): MemoryNote | undefined {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as MemoryRow | undefined;
    return row ? toMemoryNote(row) : undefined;
  }

  /** How many non-archived (`active` + `pending`) notes there are (counts toward `MEMORY_LIMITS.maxNotes`). */
  memoryCount(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE state != 'archived'").get() as { n: number }).n);
  }

  /** Active pinned notes holding in `cwds` / `groupId` (everywhere, one of `cwds`/`normalized_cwd`, or matching `group_id`), newest first. */
  pinnedNotes(cwds: readonly string[], groupId?: string): MemoryNote[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM memories
           WHERE state = 'active' AND pinned IS NOT NULL
             AND (
               ((cwd IS NULL OR cwd = '') AND (group_id IS NULL OR group_id = ''))
               OR cwd IN (SELECT value FROM json_each(?))
               OR normalized_cwd IN (SELECT value FROM json_each(?))
               OR (? IS NOT NULL AND group_id = ?)
             )
           ORDER BY updated_at DESC, rowid DESC`,
        )
        .all(JSON.stringify(cwds), JSON.stringify(cwds), nul(groupId), nul(groupId)) as unknown as MemoryRow[]
    ).map(toMemoryNote);
  }

  /** Lexical FTS5 candidates matching `match` (hex-encoded quoted OR query), matching `recallFor()` filters. */
  recallCandidates(
    match: string,
    cwds: readonly string[],
    convId: string | undefined,
    seenIds: readonly string[],
    limit: number,
    groupId?: string,
  ): MemoryNote[] {
    if (!match || this._memoryIndexMode !== 'fts5') return [];
    return (
      this.db
        .prepare(
          `SELECT m.* FROM memories_fts f JOIN memories m ON m.seq = f.rowid
           WHERE memories_fts MATCH ?
             AND m.state = 'active' AND m.pinned IS NULL
             AND (
               ((m.cwd IS NULL OR m.cwd = '') AND (m.group_id IS NULL OR m.group_id = ''))
               OR m.cwd IN (SELECT value FROM json_each(?))
               OR m.normalized_cwd IN (SELECT value FROM json_each(?))
               OR (? IS NOT NULL AND m.group_id = ?)
             )
             AND (? IS NULL OR m.conversation_id IS NULL OR m.conversation_id != ?)
             AND m.id NOT IN (SELECT value FROM json_each(?))
           ORDER BY m.updated_at DESC, m.rowid DESC
           LIMIT ?`,
        )
        .all(
          match,
          JSON.stringify(cwds),
          JSON.stringify(cwds),
          nul(groupId),
          nul(groupId),
          nul(convId),
          nul(convId),
          JSON.stringify(seenIds),
          limit,
        ) as unknown as MemoryRow[]
    ).map(toMemoryNote);
  }

  /** Full-corpus `n` and `avgdl` over the exact filter set of `recallCandidates()` (without MATCH). */
  corpusStats(
    cwds: readonly string[],
    convId: string | undefined,
    seenIds: readonly string[],
    groupId?: string,
  ): { n: number; avgdl: number } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(terms_len, 1)), 0) AS total FROM memories m
         WHERE m.state = 'active' AND m.pinned IS NULL
           AND (
             ((m.cwd IS NULL OR m.cwd = '') AND (m.group_id IS NULL OR m.group_id = ''))
             OR m.cwd IN (SELECT value FROM json_each(?))
             OR m.normalized_cwd IN (SELECT value FROM json_each(?))
             OR (? IS NOT NULL AND m.group_id = ?)
           )
           AND (? IS NULL OR m.conversation_id IS NULL OR m.conversation_id != ?)
           AND m.id NOT IN (SELECT value FROM json_each(?))`,
      )
      .get(JSON.stringify(cwds), JSON.stringify(cwds), nul(groupId), nul(groupId), nul(convId), nul(convId), JSON.stringify(seenIds)) as {
      n: number;
      total: number;
    };
    const n = Number(row.n);
    const total = Number(row.total);
    return { n, avgdl: n > 0 ? total / n : 1 };
  }

  /** Cached local embeddings for `noteIds` (P1 M1b). */
  memoryEmbeddingsByIds(noteIds: readonly string[]): Map<string, { model: string; dim: number; vector: number[]; textHash: string }> {
    const out = new Map<string, { model: string; dim: number; vector: number[]; textHash: string }>();
    if (!noteIds.length) return out;
    const rows = this.db
      .prepare('SELECT note_id, model, dim, vector, text_hash FROM memory_embeddings WHERE note_id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(noteIds)) as { note_id: string; model: string; dim: number; vector: string; text_hash: string }[];
    for (const r of rows) {
      const vec = parseJson<number[]>(r.vector, []);
      if (Array.isArray(vec) && vec.length === r.dim) {
        out.set(r.note_id, { model: r.model, dim: r.dim, vector: vec, textHash: r.text_hash });
      }
    }
    return out;
  }

  saveMemoryEmbedding(noteId: string, model: string, vector: readonly number[], textHash: string, at = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO memory_embeddings (note_id, model, dim, vector, text_hash, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(note_id) DO UPDATE SET
           model = excluded.model, dim = excluded.dim, vector = excluded.vector,
           text_hash = excluded.text_hash, updated_at = excluded.updated_at`,
      )
      .run(noteId, model, vector.length, JSON.stringify(vector), textHash, at);
  }

  pruneMismatchedEmbeddings(model: string, dim: number): number {
    return Number(this.db.prepare('DELETE FROM memory_embeddings WHERE model != ? OR dim != ?').run(model, dim).changes);
  }

  /** Pending memory notes plus active notes with a pending archive/pin proposal, for the attention digest. */
  pendingMemoryReviewSummary(): { count: number; oldestAt: number | undefined } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n,
                MIN(CASE WHEN state = 'pending' THEN updated_at ELSE proposed_at END) AS oldest
         FROM memories
         WHERE state = 'pending' OR (state = 'active' AND proposed_op IS NOT NULL)`,
      )
      .get() as { n: number; oldest: number | null };
    return { count: Number(row.n), oldestAt: row.oldest !== null ? Number(row.oldest) : undefined };
  }

  /** Saves a note, new or changed (the whole row), keeping `seq`, `terms_len`, `archived_at`, proposals, and FTS in sync. */
  saveMemoryNote(n: MemoryNote): void {
    const existing = this.db.prepare('SELECT seq, state, archived_at FROM memories WHERE id = ?').get(n.id) as
      { seq: number | null; state: string; archived_at: number | null } | undefined;
    const seq = existing?.seq ?? Number((this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM memories').get() as { m: number }).m) + 1;
    const terms = memoryTerms(n.text);
    const termsLen = Math.max(1, terms.length);
    const archivedAt =
      n.state === 'archived'
        ? (n.archivedAt ?? (existing?.state === 'archived' && existing.archived_at != null ? existing.archived_at : n.updatedAt))
        : null;
    const normalizedCwd = n.cwd ? (n.normalizedCwd ?? normalizeMemoryPath(n.cwd)) : undefined;
    this.db
      .prepare(
        `INSERT INTO memories (
           id, text, cwd, normalized_cwd, group_id, kind, expires_at, basis, state, pinned, author, replaces, conversation_id, message_id, reason,
           created_at, updated_at, used_at, seq, terms_len, archived_at,
           proposed_op, proposed_by, proposed_reason, proposed_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           text = excluded.text, cwd = excluded.cwd, normalized_cwd = excluded.normalized_cwd, group_id = excluded.group_id,
           kind = excluded.kind, expires_at = excluded.expires_at,
           basis = excluded.basis, state = excluded.state, pinned = excluded.pinned,
           author = excluded.author, replaces = excluded.replaces, conversation_id = excluded.conversation_id,
           message_id = excluded.message_id, reason = excluded.reason, updated_at = excluded.updated_at, used_at = excluded.used_at,
           seq = COALESCE(memories.seq, excluded.seq), terms_len = excluded.terms_len, archived_at = excluded.archived_at,
           proposed_op = excluded.proposed_op, proposed_by = excluded.proposed_by,
           proposed_reason = excluded.proposed_reason, proposed_at = excluded.proposed_at`,
      )
      .run(
        n.id,
        n.text,
        nul(n.cwd),
        nul(normalizedCwd),
        nul(n.groupId),
        nul(n.kind),
        nul(n.expiresAt),
        n.basis,
        n.state,
        nul(n.pinned),
        JSON.stringify(n.author),
        n.replaces?.length ? n.replaces.join(',') : null,
        // A conversation deleted meanwhile is not linked to.
        n.conversationId && !this.deleted.has(n.conversationId) ? n.conversationId : null,
        n.conversationId && !this.deleted.has(n.conversationId) ? nul(n.messageId) : null,
        nul(n.reason),
        n.createdAt,
        n.updatedAt,
        nul(n.usedAt),
        seq,
        termsLen,
        archivedAt,
        nul(n.proposal?.op),
        n.proposal ? JSON.stringify(n.proposal.by) : null,
        nul(n.proposal?.reason),
        nul(n.proposal?.at),
      );
    if (this._memoryIndexMode === 'fts5') {
      try {
        this.db.prepare('DELETE FROM memories_fts WHERE rowid = ?').run(seq);
        if (n.state === 'active') {
          this.db.prepare('INSERT INTO memories_fts (rowid, terms) VALUES (?, ?)').run(seq, terms.map(ftsToken).join(' '));
        }
        const activeCount = Number((this.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE state = 'active'").get() as { n: number }).n);
        this.db
          .prepare("INSERT INTO app_settings (key, value) VALUES ('memory_index', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
          .run(JSON.stringify({ v: MEMORY_TERMS_VERSION, rows: activeCount }));
      } catch (err) {
        console.error('[memory] lexical index update failed, falling back to scan:', err);
        this._memoryIndexMode = 'scan';
      }
    }
  }

  /** Several memory writes as one: all of them, or none when one fails. `fn` may not start a transaction itself. */
  memoryWrites<T>(fn: () => T): T {
    return transaction(this.db, fn);
  }

  deleteMemoryNote(id: string): boolean {
    const existing = this.db.prepare('SELECT seq FROM memories WHERE id = ?').get(id) as { seq: number | null } | undefined;
    const deleted = Number(this.db.prepare('DELETE FROM memories WHERE id = ?').run(id).changes) > 0;
    if (deleted && this._memoryIndexMode === 'fts5' && existing?.seq != null) {
      try {
        this.db.prepare('DELETE FROM memories_fts WHERE rowid = ?').run(existing.seq);
        const activeCount = Number((this.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE state = 'active'").get() as { n: number }).n);
        this.db
          .prepare("INSERT INTO app_settings (key, value) VALUES ('memory_index', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
          .run(JSON.stringify({ v: MEMORY_TERMS_VERSION, rows: activeCount }));
      } catch (err) {
        console.error('[memory] lexical index delete failed, falling back to scan:', err);
        this._memoryIndexMode = 'scan';
      }
    }
    return deleted;
  }

  /**
   * System-only expiry archival (P2 M6): archives active notes whose `expires_at <= now` so they flow
   * into M2's retention window (restorable by user, NEVER hard-deleted).
   */
  archiveExpiredMemoryNotes(now = Date.now()): number {
    return transaction(this.db, () => {
      const expired = this.db
        .prepare("SELECT id, seq FROM memories WHERE state = 'active' AND expires_at IS NOT NULL AND expires_at <= ?")
        .all(now) as { id: string; seq: number | null }[];
      if (!expired.length) return 0;
      const upd = this.db.prepare(
        "UPDATE memories SET state = 'archived', archived_at = ?, updated_at = ?, pinned = NULL, reason = COALESCE(reason, 'Expired') WHERE id = ? AND state = 'active'",
      );
      const delFts = this._memoryIndexMode === 'fts5' ? this.db.prepare('DELETE FROM memories_fts WHERE rowid = ?') : undefined;
      let count = 0;
      for (const r of expired) {
        if (Number(upd.run(now, now, r.id).changes) > 0) {
          count++;
          if (delFts && r.seq != null) {
            try {
              delFts.run(r.seq);
            } catch {
              /* ignore */
            }
          }
        }
      }
      if (count > 0 && this._memoryIndexMode === 'fts5') {
        const activeCount = Number((this.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE state = 'active'").get() as { n: number }).n);
        this.db
          .prepare("INSERT INTO app_settings (key, value) VALUES ('memory_index', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
          .run(JSON.stringify({ v: MEMORY_TERMS_VERSION, rows: activeCount }));
      }
      return count;
    });
  }

  /**
   * System-only retention purge: removes archived notes whose `archived_at <= cutoffMs` in one transaction,
   * syncing `memories_fts`. Never called by any agent or lead path.
   */
  purgeExpiredArchives(cutoffMs: number): number {
    return transaction(this.db, () => {
      const doomed = this.db
        .prepare("SELECT id, seq FROM memories WHERE state = 'archived' AND archived_at IS NOT NULL AND archived_at <= ?")
        .all(cutoffMs) as { id: string; seq: number | null }[];
      if (!doomed.length) return 0;
      const delRow = this.db.prepare("DELETE FROM memories WHERE id = ? AND state = 'archived'");
      const delFts = this._memoryIndexMode === 'fts5' ? this.db.prepare('DELETE FROM memories_fts WHERE rowid = ?') : undefined;
      let removed = 0;
      for (const r of doomed) {
        if (Number(delRow.run(r.id).changes) > 0) {
          removed++;
          if (delFts && r.seq != null) {
            try {
              delFts.run(r.seq);
            } catch {
              /* archived rows are absent from FTS; ignore */
            }
          }
        }
      }
      return removed;
    });
  }

  /** Notes given to an agent with a conversation's messages: when they last were. */
  touchMemoryNotes(ids: readonly string[], at = Date.now()): void {
    if (!ids.length) return;
    transaction(this.db, () => {
      const touch = this.db.prepare('UPDATE memories SET used_at = ? WHERE id = ?');
      for (const id of ids) touch.run(at, id);
    });
  }

  /** The conversations' titles, of those of `ids` that are still there. */
  conversationTitles(ids: readonly string[]): Record<string, string> {
    const out: Record<string, string> = {};
    const get = this.db.prepare('SELECT title FROM conversations WHERE id = ?');
    for (const id of new Set(ids)) {
      if (this.deleted.has(id)) continue;
      const title = this.cache.get(id)?.title ?? (get.get(id) as { title: string } | undefined)?.title;
      if (title !== undefined) out[id] = title;
    }
    return out;
  }

  /** The long-term memory's settings and last tidying, as kept (JSON under `memory` in app_settings). */
  memoryMeta(): string | undefined {
    return (this.db.prepare("SELECT value FROM app_settings WHERE key = 'memory'").get() as { value: string } | undefined)?.value;
  }

  saveMemoryMeta(json: string): void {
    this.db
      .prepare("INSERT INTO app_settings (key, value) VALUES ('memory', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(json);
  }

  // --- Memory tidy audit log (P1 M3) ------------------------------------------------------------

  recordMemoryTidyRun(r: MemoryTidyRunRecord): void {
    this.db
      .prepare(
        `INSERT INTO memory_tidy_runs (
           id, started_at, ended_at, auto, dry_run, scanned, rule_deduped, near_deduped, llm_called, applied, summary, error
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.id,
        r.startedAt,
        r.endedAt,
        r.auto ? 1 : 0,
        r.dryRun ? 1 : 0,
        r.scanned,
        r.ruleDeduped,
        r.nearDeduped,
        r.llmCalled ? 1 : 0,
        r.applied,
        nul(r.summary),
        nul(r.error),
      );
    // Keep audit table bounded to latest 200 runs.
    this.db
      .prepare(`DELETE FROM memory_tidy_runs WHERE id NOT IN (SELECT id FROM memory_tidy_runs ORDER BY started_at DESC LIMIT 200)`)
      .run();
  }

  memoryTidyRuns(limit = 20): MemoryTidyRunRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM memory_tidy_runs ORDER BY started_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(200, limit))) as {
      id: string;
      started_at: number;
      ended_at: number;
      auto: number;
      dry_run: number;
      scanned: number;
      rule_deduped: number;
      near_deduped: number;
      llm_called: number;
      applied: number;
      summary: string | null;
      error: string | null;
    }[];
    return rows.map((r) => ({
      id: r.id,
      startedAt: r.started_at,
      endedAt: r.ended_at,
      auto: Boolean(r.auto),
      dryRun: Boolean(r.dry_run),
      scanned: r.scanned,
      ruleDeduped: r.rule_deduped,
      nearDeduped: r.near_deduped,
      llmCalled: Boolean(r.llm_called),
      applied: r.applied,
      ...(r.summary ? { summary: r.summary } : {}),
      ...(r.error ? { error: r.error } : {}),
    }));
  }

  // --- Project working state ledger (P1 B1) -----------------------------------------------------

  projectLedger(groupId: string, includeArchived = false): ProjectLedgerEntry[] {
    const sql = includeArchived
      ? 'SELECT * FROM project_ledger WHERE group_id = ? ORDER BY updated_at DESC, rowid DESC'
      : "SELECT * FROM project_ledger WHERE group_id = ? AND state != 'archived' ORDER BY updated_at DESC, rowid DESC";
    const rows = this.db.prepare(sql).all(groupId) as {
      id: string;
      group_id: string;
      category: LedgerCategory;
      text: string;
      state: LedgerState;
      shared: number;
      author: string;
      conversation_id: string | null;
      message_id: string | null;
      created_at: number;
      updated_at: number;
    }[];
    return rows.map((r) => ({
      id: r.id,
      groupId: r.group_id,
      category: r.category,
      text: r.text,
      state: r.state,
      ...(r.shared ? { shared: true } : {}),
      author: memoryAuthorOf(r.author),
      ...(r.conversation_id ? { conversationId: r.conversation_id } : {}),
      ...(r.message_id ? { messageId: r.message_id } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  /** Only `active` ledger entries explicitly marked `shared = 1`, for linked projects' read-only surface. */
  sharedProjectLedger(groupId: string): ProjectLedgerEntry[] {
    return this.projectLedger(groupId).filter((e) => e.state === 'active' && e.shared === true);
  }

  projectLedgerEntry(id: string): ProjectLedgerEntry | undefined {
    const r = this.db.prepare('SELECT * FROM project_ledger WHERE id = ?').get(id) as
      | {
          id: string;
          group_id: string;
          category: LedgerCategory;
          text: string;
          state: LedgerState;
          shared: number;
          author: string;
          conversation_id: string | null;
          message_id: string | null;
          created_at: number;
          updated_at: number;
        }
      | undefined;
    if (!r) return undefined;
    return {
      id: r.id,
      groupId: r.group_id,
      category: r.category,
      text: r.text,
      state: r.state,
      ...(r.shared ? { shared: true } : {}),
      author: memoryAuthorOf(r.author),
      ...(r.conversation_id ? { conversationId: r.conversation_id } : {}),
      ...(r.message_id ? { messageId: r.message_id } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  saveProjectLedgerEntry(entry: ProjectLedgerEntry): void {
    this.db
      .prepare(
        `INSERT INTO project_ledger (id, group_id, category, text, state, shared, author, conversation_id, message_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           category = excluded.category, text = excluded.text, state = excluded.state, shared = excluded.shared,
           author = excluded.author, updated_at = excluded.updated_at`,
      )
      .run(
        entry.id,
        entry.groupId,
        entry.category,
        entry.text,
        entry.state,
        entry.shared ? 1 : 0,
        JSON.stringify(entry.author),
        entry.conversationId && !this.deleted.has(entry.conversationId) ? entry.conversationId : null,
        entry.conversationId && !this.deleted.has(entry.conversationId) ? nul(entry.messageId) : null,
        entry.createdAt,
        entry.updatedAt,
      );
  }

  deleteProjectLedgerEntry(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM project_ledger WHERE id = ?').run(id).changes) > 0;
  }

  /**
   * Promote every `pending` project working state ledger entry for `groupId` to `active` (leaving `active`
   * timestamps and `archived` entries untouched). Used when a project switches to `auto` task review.
   */
  approvePendingProjectLedger(groupId: string, now = Date.now()): number {
    return Number(
      this.db
        .prepare("UPDATE project_ledger SET state = 'active', updated_at = ? WHERE group_id = ? AND state = 'pending'")
        .run(now, groupId).changes,
    );
  }

  // --- Cross-project links & Lead-to-Lead relays ------------------------------------------------

  private mapProjectLinkRow(r: {
    id: string;
    from_group_id: string;
    to_group_id: string;
    relation: ProjectLinkRelation;
    note: string;
    created_at: number;
    updated_at: number;
  }): ProjectLink {
    return {
      id: r.id,
      fromGroupId: r.from_group_id,
      toGroupId: r.to_group_id,
      relation: r.relation,
      ...(r.note ? { note: r.note } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  projectLinks(groupId?: string): ProjectLink[] {
    const rows = (
      groupId
        ? this.db
            .prepare('SELECT * FROM project_links WHERE from_group_id = ? OR to_group_id = ? ORDER BY created_at ASC, rowid ASC')
            .all(groupId, groupId)
        : this.db.prepare('SELECT * FROM project_links ORDER BY created_at ASC, rowid ASC').all()
    ) as {
      id: string;
      from_group_id: string;
      to_group_id: string;
      relation: ProjectLinkRelation;
      note: string;
      created_at: number;
      updated_at: number;
    }[];
    return rows.map((r) => this.mapProjectLinkRow(r));
  }

  projectLinkById(id: string): ProjectLink | undefined {
    const r = this.db.prepare('SELECT * FROM project_links WHERE id = ?').get(id) as
      | {
          id: string;
          from_group_id: string;
          to_group_id: string;
          relation: ProjectLinkRelation;
          note: string;
          created_at: number;
          updated_at: number;
        }
      | undefined;
    return r ? this.mapProjectLinkRow(r) : undefined;
  }

  projectLinkBetween(a: string, b: string): ProjectLink | undefined {
    const r = this.db
      .prepare(
        'SELECT * FROM project_links WHERE (from_group_id = ? AND to_group_id = ?) OR (from_group_id = ? AND to_group_id = ?) LIMIT 1',
      )
      .get(a, b, b, a) as
      | {
          id: string;
          from_group_id: string;
          to_group_id: string;
          relation: ProjectLinkRelation;
          note: string;
          created_at: number;
          updated_at: number;
        }
      | undefined;
    return r ? this.mapProjectLinkRow(r) : undefined;
  }

  saveProjectLink(link: ProjectLink): ProjectLink {
    this.db
      .prepare(
        `INSERT INTO project_links (id, from_group_id, to_group_id, relation, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET relation = excluded.relation, note = excluded.note, updated_at = excluded.updated_at`,
      )
      .run(link.id, link.fromGroupId, link.toGroupId, link.relation, link.note ?? '', link.createdAt, link.updatedAt);
    return link;
  }

  deleteProjectLink(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM project_links WHERE id = ?').run(id).changes) > 0;
  }

  private mapProjectRelayRow(r: {
    id: string;
    thread_id: string;
    from_group_id: string;
    from_group_name: string;
    to_group_id: string;
    to_group_name: string;
    intent: CrossProjectIntent;
    origin: CrossProjectOrigin;
    source_thread_id: string | null;
    source_thread_title: string | null;
    source_agent_name: string | null;
    from_permission: Permission;
    hop: number;
    chain_json: string;
    text: string;
    status: CrossProjectStatus;
    reply_text: string | null;
    adjustment_version: string | null;
    hand_back_reason: CrossProjectHandBackReason | null;
    error: string | null;
    hidden: number;
    resumes?: number | null;
    lang?: string | null;
    created_at: number;
    updated_at: number;
    answered_at: number | null;
  }): CrossProjectRelay {
    const parsedChain = parseJson<string[]>(r.chain_json, []);
    return {
      id: r.id,
      threadId: r.thread_id,
      fromGroupId: r.from_group_id,
      fromGroupName: r.from_group_name,
      toGroupId: r.to_group_id,
      toGroupName: r.to_group_name,
      intent: r.intent,
      origin: r.origin,
      ...(r.source_thread_id ? { sourceThreadId: r.source_thread_id } : {}),
      ...(r.source_thread_title ? { sourceThreadTitle: r.source_thread_title } : {}),
      ...(r.source_agent_name ? { sourceAgentName: r.source_agent_name } : {}),
      fromPermission: r.from_permission,
      hop: r.hop,
      chain: Array.isArray(parsedChain) ? parsedChain.filter((x): x is string => typeof x === 'string') : [],
      text: r.text,
      status: r.status,
      ...(r.reply_text ? { replyText: r.reply_text } : {}),
      ...(r.adjustment_version ? { adjustmentVersion: r.adjustment_version } : {}),
      ...(r.hand_back_reason ? { handBackReason: r.hand_back_reason } : {}),
      ...(r.error ? { error: r.error } : {}),
      ...(r.hidden ? { hidden: r.hidden } : {}),
      ...(r.resumes ? { resumes: r.resumes } : {}),
      ...(r.lang === 'en' || r.lang === 'zh-TW' ? { lang: r.lang } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      ...(r.answered_at !== null ? { answeredAt: r.answered_at } : {}),
    };
  }

  projectRelays(groupId?: string, limit: number = CROSS_PROJECT_LIMITS.relaysShown): CrossProjectRelay[] {
    const rows = (
      groupId
        ? this.db
            .prepare(
              `SELECT * FROM (
                 SELECT * FROM project_relays WHERE from_group_id = ? OR to_group_id = ?
                 ORDER BY created_at DESC, id DESC LIMIT ?
               ) ORDER BY created_at ASC, id ASC`,
            )
            .all(groupId, groupId, limit)
        : this.db
            .prepare(
              `SELECT * FROM (
                 SELECT * FROM project_relays ORDER BY created_at DESC, id DESC LIMIT ?
               ) ORDER BY created_at ASC, id ASC`,
            )
            .all(limit)
    ) as Parameters<Store['mapProjectRelayRow']>[0][];
    return rows.map((r) => this.mapProjectRelayRow(r));
  }

  projectRelay(id: string): CrossProjectRelay | undefined {
    const r = this.db.prepare('SELECT * FROM project_relays WHERE id = ?').get(id) as
      Parameters<Store['mapProjectRelayRow']>[0] | undefined;
    return r ? this.mapProjectRelayRow(r) : undefined;
  }

  projectRelayThread(threadId: string): CrossProjectRelay[] {
    const rows = this.db
      .prepare('SELECT * FROM project_relays WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(threadId) as Parameters<Store['mapProjectRelayRow']>[0][];
    return rows.map((r) => this.mapProjectRelayRow(r));
  }

  /** Accurate counts of active/pending cross-project relays per project (not truncated to the display window). */
  projectRelayPendingCounts(): Map<string, { in: number; out: number }> {
    const counts = new Map<string, { in: number; out: number }>();
    const rows = this.db
      .prepare(
        `SELECT from_group_id, to_group_id FROM project_relays
         WHERE status IN ('pending_send', 'answering', 'handed_back', 'failed')`,
      )
      .all() as { from_group_id: string; to_group_id: string }[];
    for (const r of rows) {
      const from = counts.get(r.from_group_id) ?? { in: 0, out: 0 };
      from.out++;
      counts.set(r.from_group_id, from);
      const to = counts.get(r.to_group_id) ?? { in: 0, out: 0 };
      to.in++;
      counts.set(r.to_group_id, to);
    }
    return counts;
  }

  /** Lightweight map of project ID -> latest updated timestamp (`task_updated_at ?? task_since`). */
  projectUpdatedAtMap(): Map<string, number> {
    const rows = this.db
      .prepare('SELECT id, COALESCE(task_updated_at, task_since) AS updated_at FROM conversation_groups WHERE task_since IS NOT NULL')
      .all() as { id: string; updated_at: number }[];
    return new Map(rows.map((r) => [r.id, r.updated_at]));
  }

  saveProjectRelay(relay: CrossProjectRelay): void {
    this.db
      .prepare(
        `INSERT INTO project_relays (
           id, thread_id, from_group_id, from_group_name, to_group_id, to_group_name,
           intent, origin, source_thread_id, source_thread_title, source_agent_name,
           from_permission, hop, chain_json, text, status, reply_text, adjustment_version,
           hand_back_reason, error, hidden, resumes, lang, created_at, updated_at, answered_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           from_group_name = excluded.from_group_name,
           to_group_name = excluded.to_group_name,
           status = excluded.status,
           reply_text = excluded.reply_text,
           adjustment_version = excluded.adjustment_version,
           hand_back_reason = excluded.hand_back_reason,
           error = excluded.error,
           hidden = excluded.hidden,
           resumes = excluded.resumes,
           lang = excluded.lang,
           updated_at = excluded.updated_at,
           answered_at = excluded.answered_at`,
      )
      .run(
        relay.id,
        relay.threadId,
        relay.fromGroupId,
        relay.fromGroupName,
        relay.toGroupId,
        relay.toGroupName,
        relay.intent,
        relay.origin,
        nul(relay.sourceThreadId),
        nul(relay.sourceThreadTitle),
        nul(relay.sourceAgentName),
        relay.fromPermission,
        relay.hop,
        JSON.stringify(relay.chain),
        relay.text,
        relay.status,
        nul(relay.replyText),
        nul(relay.adjustmentVersion),
        nul(relay.handBackReason),
        nul(relay.error),
        relay.hidden ?? 0,
        relay.resumes ?? 0,
        nul(relay.lang),
        relay.createdAt,
        relay.updatedAt,
        nul(relay.answeredAt),
      );
    // Keep bounded history per project pair.
    this.db
      .prepare(
        `DELETE FROM project_relays
         WHERE ((from_group_id = ? AND to_group_id = ?) OR (from_group_id = ? AND to_group_id = ?))
           AND id NOT IN (
             SELECT id FROM project_relays
             WHERE (from_group_id = ? AND to_group_id = ?) OR (from_group_id = ? AND to_group_id = ?)
             ORDER BY created_at DESC, rowid DESC LIMIT ?
           )`,
      )
      .run(
        relay.fromGroupId,
        relay.toGroupId,
        relay.toGroupId,
        relay.fromGroupId,
        relay.fromGroupId,
        relay.toGroupId,
        relay.toGroupId,
        relay.fromGroupId,
        CROSS_PROJECT_LIMITS.relaysKept,
      );
  }

  lastSystemRelayAt(fromGroupId: string, toGroupId: string): number | undefined {
    const r = this.db
      .prepare("SELECT MAX(created_at) AS at FROM project_relays WHERE from_group_id = ? AND to_group_id = ? AND origin = 'system'")
      .get(fromGroupId, toGroupId) as { at: number | null } | undefined;
    return typeof r?.at === 'number' ? r.at : undefined;
  }

  interruptedCrossProjectRelays(): CrossProjectRelay[] {
    const rows = this.db.prepare("SELECT * FROM project_relays WHERE status = 'answering' ORDER BY created_at ASC").all() as Parameters<
      Store['mapProjectRelayRow']
    >[0][];
    return rows.map((r) => this.mapProjectRelayRow(r));
  }

  /** Builds read-only summaries of all projects explicitly linked to `groupId` (only active projects, only `active && shared` ledger). */
  linkedProjectSummaries(
    groupId: string,
    progressOf?: (projectId: string) => { done: number; total: number } | undefined,
  ): LinkedProjectSummary[] {
    const links = this.projectLinks(groupId);
    if (!links.length) return [];
    const relays = this.projectRelays(groupId, CROSS_PROJECT_LIMITS.relaysKept);
    const out: LinkedProjectSummary[] = [];
    for (const link of links) {
      const outgoing = link.fromGroupId === groupId;
      const otherId = outgoing ? link.toGroupId : link.fromGroupId;
      const other = this.getGroup(otherId);
      if (!other?.task) continue;
      const direction: 'outgoing' | 'incoming' | 'peer' = link.relation === 'peer' ? 'peer' : outgoing ? 'outgoing' : 'incoming';
      const pendingRelayCount = relays.filter(
        (r) =>
          ((r.fromGroupId === groupId && r.toGroupId === otherId) || (r.fromGroupId === otherId && r.toGroupId === groupId)) &&
          (r.status === 'pending_send' || r.status === 'answering' || r.status === 'handed_back' || r.status === 'failed'),
      ).length;
      const progress = progressOf?.(otherId);
      out.push({
        link,
        projectId: otherId,
        name: other.name,
        goal: other.task.goal,
        direction,
        ...(progress ? { progress } : {}),
        ...(other.task.permission ? { permission: other.task.permission } : {}),
        ...(other.task.review ? { review: other.task.review } : {}),
        sharedLedger: this.sharedProjectLedger(otherId),
        pendingRelayCount,
      });
    }
    return out;
  }

  // --- Restart-surviving expired approvals (P1 B11) ---------------------------------------------

  expiredApprovals(convIds?: readonly string[]): ExpiredApprovalRecord[] {
    const rows = convIds
      ? (this.db
          .prepare(
            `SELECT * FROM expired_approvals
             WHERE dismissed_at IS NULL AND conversation_id IN (SELECT value FROM json_each(?))
             ORDER BY expired_at DESC`,
          )
          .all(JSON.stringify(convIds)) as {
          id: string;
          conversation_id: string;
          message_id: string;
          part_idx: number;
          tool_name: string;
          summary: string;
          created_at: number;
          expired_at: number;
          dismissed_at: number | null;
        }[])
      : (this.db.prepare('SELECT * FROM expired_approvals WHERE dismissed_at IS NULL ORDER BY expired_at DESC').all() as {
          id: string;
          conversation_id: string;
          message_id: string;
          part_idx: number;
          tool_name: string;
          summary: string;
          created_at: number;
          expired_at: number;
          dismissed_at: number | null;
        }[]);
    return rows.map((r) => ({
      id: r.id,
      conversationId: r.conversation_id,
      messageId: r.message_id,
      partIdx: r.part_idx,
      toolName: r.tool_name,
      summary: r.summary,
      createdAt: r.created_at,
      expiredAt: r.expired_at,
      ...(r.dismissed_at !== null ? { dismissedAt: r.dismissed_at } : {}),
    }));
  }

  expiredApproval(id: string): ExpiredApprovalRecord | undefined {
    const r = this.db.prepare('SELECT * FROM expired_approvals WHERE id = ?').get(id) as
      | {
          id: string;
          conversation_id: string;
          message_id: string;
          part_idx: number;
          tool_name: string;
          summary: string;
          created_at: number;
          expired_at: number;
          dismissed_at: number | null;
        }
      | undefined;
    if (!r) return undefined;
    return {
      id: r.id,
      conversationId: r.conversation_id,
      messageId: r.message_id,
      partIdx: r.part_idx,
      toolName: r.tool_name,
      summary: r.summary,
      createdAt: r.created_at,
      expiredAt: r.expired_at,
      ...(r.dismissed_at !== null ? { dismissedAt: r.dismissed_at } : {}),
    };
  }

  dismissExpiredApproval(id: string, at = Date.now()): boolean {
    return (
      Number(this.db.prepare('UPDATE expired_approvals SET dismissed_at = ? WHERE id = ? AND dismissed_at IS NULL').run(at, id).changes) > 0
    );
  }

  dismissExpiredApprovalsForConversation(convId: string, at = Date.now()): number {
    return Number(
      this.db.prepare('UPDATE expired_approvals SET dismissed_at = ? WHERE conversation_id = ? AND dismissed_at IS NULL').run(at, convId)
        .changes,
    );
  }

  // --- Detached background jobs surviving server restart (P2 B13) --------------------------------

  saveBackgroundJob(rec: DetachedJobRecord): void {
    this.db
      .prepare(
        `INSERT INTO background_jobs (
           id, conversation_id, message_id, agent_id, name, pid, status_file, output_file, cwd,
           wake, detached, started_at, status, exit_code, ended_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           pid = excluded.pid, status = excluded.status, exit_code = excluded.exit_code, ended_at = excluded.ended_at`,
      )
      .run(
        rec.id,
        rec.conversationId,
        rec.messageId,
        rec.agentId,
        rec.name,
        nul(rec.pid),
        rec.statusFile,
        rec.outputFile,
        rec.cwd,
        rec.wake ? 1 : 0,
        rec.detached ? 1 : 0,
        rec.startedAt,
        rec.status,
        nul(rec.exitCode),
        nul(rec.endedAt),
      );
  }

  runningBackgroundJobs(detachedOnly = false): DetachedJobRecord[] {
    const sql = detachedOnly
      ? "SELECT * FROM background_jobs WHERE status = 'running' AND detached = 1 ORDER BY started_at ASC"
      : "SELECT * FROM background_jobs WHERE status = 'running' ORDER BY started_at ASC";
    const rows = this.db.prepare(sql).all() as {
      id: string;
      conversation_id: string;
      message_id: string;
      agent_id: string;
      name: string;
      pid: number | null;
      status_file: string;
      output_file: string;
      cwd: string;
      wake: number;
      detached: number;
      started_at: number;
      status: string;
      exit_code: number | null;
      ended_at: number | null;
    }[];
    return rows.map((r) => ({
      id: r.id,
      conversationId: r.conversation_id,
      messageId: r.message_id,
      agentId: r.agent_id,
      name: r.name,
      ...(r.pid !== null ? { pid: r.pid } : {}),
      statusFile: r.status_file,
      outputFile: r.output_file,
      cwd: r.cwd,
      wake: Boolean(r.wake),
      detached: Boolean(r.detached),
      startedAt: r.started_at,
      status: r.status,
      ...(r.exit_code !== null ? { exitCode: r.exit_code } : {}),
      ...(r.ended_at !== null ? { endedAt: r.ended_at } : {}),
    }));
  }

  updateBackgroundJobStatus(id: string, status: string, exitCode?: number, endedAt = Date.now()): void {
    this.db
      .prepare('UPDATE background_jobs SET status = ?, exit_code = ?, ended_at = ? WHERE id = ?')
      .run(status, nul(exitCode), endedAt, id);
  }

  // Suggestions to explore (Labs; src/server/suggestions.ts) ----------------------------------

  /** Every suggestion kept, the newest first. */
  suggestions(): Suggestion[] {
    return (this.db.prepare('SELECT * FROM suggestions ORDER BY created_at DESC, rowid DESC').all() as unknown as SuggestionRow[]).map(
      toSuggestion,
    );
  }

  suggestion(id: string): Suggestion | undefined {
    const row = this.db.prepare('SELECT * FROM suggestions WHERE id = ?').get(id) as SuggestionRow | undefined;
    return row ? toSuggestion(row) : undefined;
  }

  /** Saves a suggestion, new or changed; past `SUGGESTION_LIMITS.kept`, the oldest answered ones go. */
  saveSuggestion(s: Suggestion, kept: number = SUGGESTION_LIMITS.kept): void {
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO suggestions (id, topic, why, prompt, sources, state, auto, conversation_id, cwd, reason, created_at, answered_at, read_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             topic = excluded.topic, why = excluded.why, prompt = excluded.prompt, sources = excluded.sources, state = excluded.state,
             auto = excluded.auto, conversation_id = excluded.conversation_id, cwd = excluded.cwd, reason = excluded.reason,
             answered_at = excluded.answered_at, read_at = excluded.read_at`,
        )
        .run(
          s.id,
          s.topic,
          s.why,
          s.prompt,
          JSON.stringify(s.sources),
          s.state,
          s.auto ? 1 : 0,
          nul(s.conversationId),
          nul(s.cwd),
          nul(s.reason),
          s.createdAt,
          nul(s.answeredAt),
          s.read ? (s.answeredAt ?? s.createdAt) : null,
        );
      this.db
        .prepare(
          `DELETE FROM suggestions WHERE state != 'waiting' AND id NOT IN
             (SELECT id FROM suggestions ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
        )
        .run(kept);
    });
  }

  deleteSuggestion(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM suggestions WHERE id = ?').run(id).changes) > 0;
  }

  /** Marks suggestions seen (these, or all); returns how many were not. */
  readSuggestions(ids: readonly string[] | 'all', now = Date.now()): number {
    if (ids === 'all') return Number(this.db.prepare('UPDATE suggestions SET read_at = ? WHERE read_at IS NULL').run(now).changes);
    return transaction(this.db, () => {
      const mark = this.db.prepare('UPDATE suggestions SET read_at = ? WHERE read_at IS NULL AND id = ?');
      return ids.reduce((n, id) => n + Number(mark.run(now, id).changes), 0);
    });
  }

  /** A session a CLI reported for a run of Harness Relay's (`sessionLog`): kept to leave it out of the user's own. */
  recordCliSession(provider: Provider, sessionId: string, at = Date.now()): void {
    if (!sessionId) return;
    this.db
      .prepare('INSERT INTO cli_sessions (provider, session_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
      .run(provider, sessionId, at);
  }

  /** Whether a CLI's session was one of Harness Relay's runs. */
  relayRanSession(provider: Provider, sessionId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM cli_sessions WHERE provider = ? AND session_id = ?').get(provider, sessionId));
  }

  /** Since when Harness Relay has kept its runs' sessions (`cli_sessions`): the first start of a version that does. */
  cliSessionsSince(): number {
    const row = this.db.prepare("SELECT value FROM app_settings WHERE key = 'cli_sessions_since'").get() as { value: string } | undefined;
    const at = Number(row?.value);
    return Number.isFinite(at) && at > 0 ? at : Date.now();
  }

  /** Forgets the sessions of runs older than `before` (a session no pass reads any more). */
  pruneCliSessions(before: number): void {
    this.db.prepare('DELETE FROM cli_sessions WHERE created_at < ?').run(before);
  }

  /** The suggestions' settings and last pass, as kept (JSON under `suggestions` in app_settings). */
  suggestionsMeta(): string | undefined {
    return (this.db.prepare("SELECT value FROM app_settings WHERE key = 'suggestions'").get() as { value: string } | undefined)?.value;
  }

  saveSuggestionsMeta(json: string): void {
    this.db
      .prepare("INSERT INTO app_settings (key, value) VALUES ('suggestions', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(json);
  }

  /**
   * Read-only behavioral signals aggregated from SQLite to evaluate AI collaboration coaching
   * milestones and just-in-time workflow nudges (`src/shared/coaching.ts`, `GET /api/coaching`).
   */
  coachingSignals(conversationId?: string): CoachingSignals {
    if (this.dirty.size) {
      for (const id of [...this.dirty.keys()]) this.flush(id);
    }
    const row = this.stmt(
      `SELECT
        (SELECT COUNT(DISTINCT conversation_id) FROM messages WHERE author_kind = 'agent' AND status = 'done') AS completed_chats,
        (SELECT COUNT(DISTINCT m.conversation_id)
           FROM messages m
           JOIN conversations c ON c.id = m.conversation_id
          WHERE m.author_kind = 'agent' AND m.status = 'done' AND c.permission IN ('edit', 'full')) AS editable_completed_chats,
        (SELECT COUNT(DISTINCT m.conversation_id)
           FROM message_parts p
           JOIN messages m ON m.id = p.message_id
          WHERE p.type = 'attachment') AS chats_with_attachments,
        (SELECT COUNT(DISTINCT mc.message_id)
           FROM message_changes mc
           JOIN messages m ON m.id = mc.message_id
          WHERE m.author_kind = 'agent' AND m.status = 'done') AS replies_with_file_changes,
        (SELECT COUNT(*) FROM (
           SELECT conversation_id
             FROM messages
            WHERE author_kind = 'agent' AND status = 'done' AND agent_id IS NOT NULL
            GROUP BY conversation_id
           HAVING COUNT(DISTINCT agent_id) >= 2
        )) AS multi_member_chats,
        (SELECT COUNT(DISTINCT conversation_id)
           FROM messages
          WHERE author_kind = 'system'
            AND status = 'done'
            AND review IS NOT NULL
            AND json_valid(review)
            AND json_extract(review, '$.status') = 'ready') AS reviewed_chats,
        (SELECT COUNT(*) FROM conversations WHERE branch IS NOT NULL AND branch != '') AS branched_chats,
        (SELECT COUNT(*) FROM side_follow_up_threads) AS side_follow_up_count,
        (SELECT COUNT(*) FROM memories WHERE state = 'active') AS memory_count,
        (SELECT COUNT(*)
           FROM memories
          WHERE state = 'active'
            AND (pinned = 'user' OR (json_valid(author) AND json_extract(author, '$.kind') = 'user'))) AS user_memory_count,
        (SELECT COUNT(*) FROM presets) AS custom_template_count,
        (SELECT COUNT(*) FROM schedules) AS schedule_count,
        (SELECT COUNT(*) FROM conversation_groups WHERE task_since IS NOT NULL) AS project_count`,
    ).get() as Record<string, number>;

    // Evaluate standalone long-chat coherence: only count non-project, non-schedule chats with >= 8 user turns
    // whose turns actually form a coherent, related multi-step thread (not 8 unrelated scratchpad questions).
    const candidateRows = this.stmt(
      `SELECT m.conversation_id AS id
         FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         LEFT JOIN conversation_groups g ON g.id = c.group_id
        WHERE m.author_kind = 'user'
          AND (g.task_since IS NULL)
          AND NOT EXISTS (SELECT 1 FROM schedules sc WHERE sc.conversation_id = c.id)
        GROUP BY m.conversation_id
       HAVING COUNT(*) >= ?`,
    ).all(COACHING_SPLIT_PROJECT_MIN_TURNS) as { id: string }[];

    const userTurnsStmt = this.stmt(
      `SELECT COALESCE(
                (SELECT GROUP_CONCAT(p.text, ' ')
                   FROM message_parts p
                  WHERE p.message_id = m.id AND p.type = 'text'),
                ''
              ) AS text
         FROM messages m
        WHERE m.conversation_id = ? AND m.author_kind = 'user'
        ORDER BY m.seq ASC`,
    );

    let longStandaloneChats = 0;
    for (const cand of candidateRows) {
      const turns = (userTurnsStmt.all(cand.id) as { text: string }[]).map((r) => r.text);
      if (isCoherentMultiStepChat(turns)) longStandaloneChats += 1;
    }

    let currentChatUserTurns: number | undefined;
    let currentChatInProject: boolean | undefined;
    let currentChatCoherent: boolean | undefined;
    if (conversationId) {
      const convRow = this.stmt(
        `SELECT CASE WHEN g.task_since IS NOT NULL THEN 1 ELSE 0 END AS in_project
           FROM conversations c
           LEFT JOIN conversation_groups g ON g.id = c.group_id
          WHERE c.id = ?`,
      ).get(conversationId) as { in_project: number } | undefined;
      if (convRow) {
        const turns = (userTurnsStmt.all(conversationId) as { text: string }[]).map((r) => r.text);
        currentChatUserTurns = turns.length;
        currentChatInProject = Boolean(convRow.in_project);
        currentChatCoherent = isCoherentMultiStepChat(turns);
      }
    }

    return {
      completedChats: Number(row?.completed_chats ?? 0),
      editableCompletedChats: Number(row?.editable_completed_chats ?? 0),
      chatsWithAttachments: Number(row?.chats_with_attachments ?? 0),
      repliesWithFileChanges: Number(row?.replies_with_file_changes ?? 0),
      multiMemberChats: Number(row?.multi_member_chats ?? 0),
      reviewedChats: Number(row?.reviewed_chats ?? 0),
      branchedChats: Number(row?.branched_chats ?? 0),
      sideFollowUpCount: Number(row?.side_follow_up_count ?? 0),
      longStandaloneChats,
      memoryCount: Number(row?.memory_count ?? 0),
      userMemoryCount: Number(row?.user_memory_count ?? 0),
      customTemplateCount: Number(row?.custom_template_count ?? 0),
      scheduleCount: Number(row?.schedule_count ?? 0),
      projectCount: Number(row?.project_count ?? 0),
      ...(currentChatUserTurns !== undefined ? { currentChatUserTurns } : {}),
      ...(currentChatInProject !== undefined ? { currentChatInProject } : {}),
      ...(currentChatCoherent !== undefined ? { currentChatCoherent } : {}),
    };
  }

  // --- Experience distillation (periodic skill dreaming) ---------------------------------------

  experienceMeta(): string | undefined {
    return (this.db.prepare("SELECT value FROM app_settings WHERE key = 'experience_distillation'").get() as { value: string } | undefined)
      ?.value;
  }

  saveExperienceMeta(json: string): void {
    this.db
      .prepare(
        "INSERT INTO app_settings (key, value) VALUES ('experience_distillation', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(json);
  }

  experienceWrites<T>(fn: () => T): T {
    return transaction(this.db, fn);
  }

  distilledSkills(): DistilledSkill[] {
    const rows = this.db.prepare('SELECT * FROM experience_skills ORDER BY updated_at DESC').all() as unknown as DistilledSkillRow[];
    return rows.map(toDistilledSkill);
  }

  distilledSkill(id: string): DistilledSkill | undefined {
    const row = this.db.prepare('SELECT * FROM experience_skills WHERE id = ?').get(id) as unknown as DistilledSkillRow | undefined;
    return row ? toDistilledSkill(row) : undefined;
  }

  distilledSkillByPath(skillPath: string): DistilledSkill | undefined {
    const row = this.db.prepare('SELECT * FROM experience_skills WHERE skill_path = ?').get(skillPath) as unknown as
      DistilledSkillRow | undefined;
    return row ? toDistilledSkill(row) : undefined;
  }

  saveDistilledSkill(s: DistilledSkill): void {
    const normCwd = s.scope === 'project' && s.cwd ? (s.normalizedCwd ?? normalizeMemoryPath(s.cwd)) : undefined;
    this.db
      .prepare(
        `INSERT INTO experience_skills (
          id, slug, name, description, when_to_use, do_not_use_when, body, scope, cwd, normalized_cwd,
          state, skill_path, content_hash, user_edited, evidence_count, evidence_json, shadow_eval_json,
          telemetry_json, proposal_json, current_version, declined_reason, created_at, updated_at, archived_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          slug = excluded.slug,
          name = excluded.name,
          description = excluded.description,
          when_to_use = excluded.when_to_use,
          do_not_use_when = excluded.do_not_use_when,
          body = excluded.body,
          scope = excluded.scope,
          cwd = excluded.cwd,
          normalized_cwd = excluded.normalized_cwd,
          state = excluded.state,
          skill_path = excluded.skill_path,
          content_hash = excluded.content_hash,
          user_edited = excluded.user_edited,
          evidence_count = excluded.evidence_count,
          evidence_json = excluded.evidence_json,
          shadow_eval_json = excluded.shadow_eval_json,
          telemetry_json = excluded.telemetry_json,
          proposal_json = excluded.proposal_json,
          current_version = excluded.current_version,
          declined_reason = excluded.declined_reason,
          updated_at = excluded.updated_at,
          archived_at = excluded.archived_at`,
      )
      .run(
        s.id,
        s.slug,
        s.name,
        s.description,
        s.whenToUse,
        s.doNotUseWhen,
        s.body,
        s.scope,
        nul(s.scope === 'project' ? s.cwd : undefined),
        nul(normCwd),
        s.state,
        nul(s.skillPath),
        nul(s.contentHash),
        s.userEdited ? 1 : 0,
        s.evidenceCount,
        JSON.stringify(s.evidenceSources ?? []),
        nul(s.shadowEval ? JSON.stringify(s.shadowEval) : undefined),
        JSON.stringify(s.telemetry ?? { attachedCount: 0, usedCount: 0, dismissedCount: 0 }),
        nul(s.proposal ? JSON.stringify(s.proposal) : undefined),
        s.currentVersion,
        nul(s.declinedReason),
        s.createdAt,
        s.updatedAt,
        nul(s.archivedAt),
      );
  }

  deleteDistilledSkill(id: string): void {
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM experience_skill_versions WHERE skill_id = ?').run(id);
      this.db.prepare('DELETE FROM experience_skills WHERE id = ?').run(id);
    });
  }

  distilledSkillVersions(skillId: string, limit = 15): DistilledSkillVersion[] {
    const rows = this.db
      .prepare('SELECT * FROM experience_skill_versions WHERE skill_id = ? ORDER BY version DESC LIMIT ?')
      .all(skillId, limit) as unknown as DistilledSkillVersionRow[];
    return rows.map(toDistilledSkillVersion);
  }

  allDistilledSkillVersions(limitPerSkill = 15): Record<string, DistilledSkillVersion[]> {
    const rows = this.db
      .prepare('SELECT * FROM experience_skill_versions ORDER BY skill_id, version DESC')
      .all() as unknown as DistilledSkillVersionRow[];
    const out: Record<string, DistilledSkillVersion[]> = {};
    for (const r of rows) {
      const list = out[r.skill_id] ?? [];
      if (list.length < limitPerSkill) {
        list.push(toDistilledSkillVersion(r));
        out[r.skill_id] = list;
      }
    }
    return out;
  }

  saveDistilledSkillVersion(v: DistilledSkillVersion): void {
    this.db
      .prepare(
        `INSERT INTO experience_skill_versions (
          id, skill_id, version, name, description, when_to_use, do_not_use_when, body, content_hash, author, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        v.id,
        v.skillId,
        v.version,
        v.name,
        v.description,
        v.whenToUse,
        v.doNotUseWhen,
        v.body,
        v.contentHash,
        v.author,
        nul(v.reason),
        v.createdAt,
      );
  }

  pruneDistilledSkillVersions(skillId: string, keep: number): void {
    this.db
      .prepare(
        `DELETE FROM experience_skill_versions
         WHERE skill_id = ?
           AND id NOT IN (SELECT id FROM experience_skill_versions WHERE skill_id = ? ORDER BY version DESC LIMIT ?)`,
      )
      .run(skillId, skillId, keep);
  }

  experiencePatterns(): ExperiencePattern[] {
    const rows = this.db.prepare('SELECT * FROM experience_patterns ORDER BY last_seen_at DESC').all() as unknown as ExperiencePatternRow[];
    return rows.map(toExperiencePattern);
  }

  experiencePattern(id: string): ExperiencePattern | undefined {
    const row = this.db.prepare('SELECT * FROM experience_patterns WHERE id = ?').get(id) as unknown as ExperiencePatternRow | undefined;
    return row ? toExperiencePattern(row) : undefined;
  }

  saveExperiencePattern(p: ExperiencePattern): void {
    const normCwd = p.scope === 'project' && p.cwd ? (p.normalizedCwd ?? normalizeMemoryPath(p.cwd)) : undefined;
    this.db
      .prepare(
        `INSERT INTO experience_patterns (
          id, title, summary, scope, cwd, normalized_cwd, evidence_count, evidence_json, state, created_at, updated_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          summary = excluded.summary,
          scope = excluded.scope,
          cwd = excluded.cwd,
          normalized_cwd = excluded.normalized_cwd,
          evidence_count = excluded.evidence_count,
          evidence_json = excluded.evidence_json,
          state = excluded.state,
          updated_at = excluded.updated_at,
          last_seen_at = excluded.last_seen_at`,
      )
      .run(
        p.id,
        p.title,
        p.summary,
        p.scope,
        nul(p.scope === 'project' ? p.cwd : undefined),
        nul(normCwd),
        p.evidenceCount,
        JSON.stringify(p.evidenceSources ?? []),
        p.state,
        p.createdAt,
        p.updatedAt,
        p.lastSeenAt,
      );
  }

  deleteExperiencePattern(id: string): void {
    this.db.prepare('DELETE FROM experience_patterns WHERE id = ?').run(id);
  }

  experienceDreamRuns(limit = 20): ExperienceDreamRun[] {
    const rows = this.db
      .prepare('SELECT * FROM experience_dream_runs ORDER BY started_at DESC LIMIT ?')
      .all(limit) as unknown as ExperienceDreamRunRow[];
    return rows.map(toExperienceDreamRun);
  }

  recordExperienceDreamRun(r: ExperienceDreamRun): void {
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO experience_dream_runs (
            id, started_at, ended_at, auto, dry_run, scanned_chats, scanned_outside, scanned_memories,
            observed, created, auto_refined, proposed_refines, retired, shadow_blocked, summary, error
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          r.id,
          r.startedAt,
          r.endedAt,
          r.auto ? 1 : 0,
          r.dryRun ? 1 : 0,
          r.scannedChats,
          r.scannedOutside,
          r.scannedMemories,
          r.observed,
          r.created,
          r.autoRefined,
          r.proposedRefines,
          r.retired,
          r.shadowBlocked,
          nul(r.summary),
          nul(r.error),
        );
      this.db
        .prepare(
          'DELETE FROM experience_dream_runs WHERE id NOT IN (SELECT id FROM experience_dream_runs ORDER BY started_at DESC LIMIT 60)',
        )
        .run();
    });
  }

  experienceDigests(limit = 80): ExperienceEpisodeDigest[] {
    const rows = this.db
      .prepare('SELECT * FROM experience_digests ORDER BY source_updated DESC LIMIT ?')
      .all(limit) as unknown as ExperienceDigestRow[];
    return rows.map(toExperienceDigest);
  }

  saveExperienceDigest(d: ExperienceEpisodeDigest): void {
    const normCwd = d.cwd ? (d.normalizedCwd ?? normalizeMemoryPath(d.cwd)) : undefined;
    this.db
      .prepare(
        `INSERT INTO experience_digests (
          source_key, source_kind, source_id, title, cwd, normalized_cwd, digest_text, source_updated, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_key) DO UPDATE SET
          title = excluded.title,
          cwd = excluded.cwd,
          normalized_cwd = excluded.normalized_cwd,
          digest_text = excluded.digest_text,
          source_updated = excluded.source_updated`,
      )
      .run(d.sourceKey, d.sourceKind, d.sourceId, d.title, nul(d.cwd), nul(normCwd), d.digestText, d.sourceUpdated, d.createdAt);
    this.db
      .prepare(
        'DELETE FROM experience_digests WHERE source_key NOT IN (SELECT source_key FROM experience_digests ORDER BY source_updated DESC LIMIT 300)',
      )
      .run();
  }

  /** Pending distilled skills and proposals waiting for user confirmation in Notifications -> Needs attention. */
  pendingSkillReviewItems(): AttentionSkillReviewSource[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM experience_skills
         WHERE state = 'pending' OR (state = 'active' AND proposal_json IS NOT NULL)
         ORDER BY updated_at ASC`,
      )
      .all() as unknown as DistilledSkillRow[];
    return rows.map((r) => {
      const s = toDistilledSkill(r);
      const proposalKind: 'new' | 'refine' | 'retire' = s.state === 'pending' ? 'new' : s.proposal?.op === 'retire' ? 'retire' : 'refine';
      const scopeTag = s.scope === 'project' && s.cwd ? `[${s.cwd.split(/[\\/]/).filter(Boolean).pop() ?? s.cwd}] ` : '';
      const detail =
        proposalKind === 'new'
          ? `${scopeTag}${s.description}`
          : `${scopeTag}${s.proposal?.reason || s.proposal?.description || s.description}`;
      return {
        id: s.id,
        name: s.name,
        proposalKind,
        scope: s.scope,
        ...(s.cwd ? { cwd: s.cwd } : {}),
        detail,
        at: s.proposal?.at ?? s.updatedAt,
      };
    });
  }
}

interface DistilledSkillRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  when_to_use: string;
  do_not_use_when: string;
  body: string;
  scope: string;
  cwd: string | null;
  normalized_cwd: string | null;
  state: string;
  skill_path: string | null;
  content_hash: string | null;
  user_edited: number;
  evidence_count: number;
  evidence_json: string;
  shadow_eval_json: string | null;
  telemetry_json: string;
  proposal_json: string | null;
  current_version: number;
  declined_reason: string | null;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
}

const DISTILLED_SKILL_STATES: readonly DistilledSkillState[] = ['pending', 'active', 'archived', 'declined'];

function toDistilledSkill(r: DistilledSkillRow): DistilledSkill {
  const evidence = parseJson<unknown>(r.evidence_json, []);
  const telemetryRaw = parseJson<Partial<DistilledSkillTelemetry>>(r.telemetry_json, {});
  const shadowEval = r.shadow_eval_json ? parseJson<ShadowEvalResult | undefined>(r.shadow_eval_json, undefined) : undefined;
  const proposal = r.proposal_json ? parseJson<DistilledSkillProposal | undefined>(r.proposal_json, undefined) : undefined;
  const scope: ExperienceScope = r.scope === 'project' ? 'project' : 'global';
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    whenToUse: r.when_to_use,
    doNotUseWhen: r.do_not_use_when,
    body: r.body,
    scope,
    ...(scope === 'project' && r.cwd ? { cwd: r.cwd } : {}),
    ...(scope === 'project' && r.normalized_cwd ? { normalizedCwd: r.normalized_cwd } : {}),
    state: (DISTILLED_SKILL_STATES as readonly string[]).includes(r.state) ? (r.state as DistilledSkillState) : 'archived',
    ...(r.skill_path ? { skillPath: r.skill_path } : {}),
    ...(r.content_hash ? { contentHash: r.content_hash } : {}),
    userEdited: Boolean(r.user_edited),
    evidenceCount: Number(r.evidence_count ?? 0),
    evidenceSources: Array.isArray(evidence) ? (evidence as ExperienceEvidenceSource[]) : [],
    ...(shadowEval ? { shadowEval } : {}),
    telemetry: {
      attachedCount: Number(telemetryRaw.attachedCount ?? 0),
      usedCount: Number(telemetryRaw.usedCount ?? 0),
      dismissedCount: Number(telemetryRaw.dismissedCount ?? 0),
      ...(typeof telemetryRaw.lastAttachedAt === 'number' ? { lastAttachedAt: telemetryRaw.lastAttachedAt } : {}),
      ...(typeof telemetryRaw.lastUsedAt === 'number' ? { lastUsedAt: telemetryRaw.lastUsedAt } : {}),
      ...(typeof telemetryRaw.lastDismissedAt === 'number' ? { lastDismissedAt: telemetryRaw.lastDismissedAt } : {}),
    },
    ...(proposal ? { proposal } : {}),
    currentVersion: Number(r.current_version ?? 1),
    ...(r.declined_reason ? { declinedReason: r.declined_reason } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    ...(r.archived_at !== null ? { archivedAt: r.archived_at } : {}),
  };
}

interface DistilledSkillVersionRow {
  id: string;
  skill_id: string;
  version: number;
  name: string;
  description: string;
  when_to_use: string;
  do_not_use_when: string;
  body: string;
  content_hash: string;
  author: string;
  reason: string | null;
  created_at: number;
}

function toDistilledSkillVersion(r: DistilledSkillVersionRow): DistilledSkillVersion {
  const author = r.author === 'user' || r.author === 'rollback' ? r.author : 'lead';
  return {
    id: r.id,
    skillId: r.skill_id,
    version: r.version,
    name: r.name,
    description: r.description,
    whenToUse: r.when_to_use,
    doNotUseWhen: r.do_not_use_when,
    body: r.body,
    contentHash: r.content_hash,
    author,
    ...(r.reason ? { reason: r.reason } : {}),
    createdAt: r.created_at,
  };
}

interface ExperiencePatternRow {
  id: string;
  title: string;
  summary: string;
  scope: string;
  cwd: string | null;
  normalized_cwd: string | null;
  evidence_count: number;
  evidence_json: string;
  state: string;
  created_at: number;
  updated_at: number;
  last_seen_at: number;
}

const EXPERIENCE_PATTERN_STATES: readonly ExperiencePatternState[] = ['observing', 'promoted', 'dismissed'];

function toExperiencePattern(r: ExperiencePatternRow): ExperiencePattern {
  const evidence = parseJson<unknown>(r.evidence_json, []);
  const scope: ExperienceScope = r.scope === 'project' ? 'project' : 'global';
  return {
    id: r.id,
    title: r.title,
    summary: r.summary,
    scope,
    ...(scope === 'project' && r.cwd ? { cwd: r.cwd } : {}),
    ...(scope === 'project' && r.normalized_cwd ? { normalizedCwd: r.normalized_cwd } : {}),
    evidenceCount: Number(r.evidence_count ?? 1),
    evidenceSources: Array.isArray(evidence) ? (evidence as ExperienceEvidenceSource[]) : [],
    state: (EXPERIENCE_PATTERN_STATES as readonly string[]).includes(r.state) ? (r.state as ExperiencePatternState) : 'dismissed',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    lastSeenAt: r.last_seen_at,
  };
}

interface ExperienceDreamRunRow {
  id: string;
  started_at: number;
  ended_at: number;
  auto: number;
  dry_run: number;
  scanned_chats: number;
  scanned_outside: number;
  scanned_memories: number;
  observed: number;
  created: number;
  auto_refined: number;
  proposed_refines: number;
  retired: number;
  shadow_blocked: number;
  summary: string | null;
  error: string | null;
}

function toExperienceDreamRun(r: ExperienceDreamRunRow): ExperienceDreamRun {
  return {
    id: r.id,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    auto: Boolean(r.auto),
    dryRun: Boolean(r.dry_run),
    scannedChats: r.scanned_chats,
    scannedOutside: r.scanned_outside,
    scannedMemories: r.scanned_memories,
    observed: r.observed,
    created: r.created,
    autoRefined: r.auto_refined,
    proposedRefines: r.proposed_refines,
    retired: r.retired,
    shadowBlocked: r.shadow_blocked,
    ...(r.summary ? { summary: r.summary } : {}),
    ...(r.error ? { error: r.error } : {}),
  };
}

interface ExperienceDigestRow {
  source_key: string;
  source_kind: string;
  source_id: string;
  title: string;
  cwd: string | null;
  normalized_cwd: string | null;
  digest_text: string;
  source_updated: number;
  created_at: number;
}

function toExperienceDigest(r: ExperienceDigestRow): ExperienceEpisodeDigest {
  return {
    sourceKey: r.source_key,
    sourceKind: r.source_kind === 'outside' ? 'outside' : 'chat',
    sourceId: r.source_id,
    title: r.title,
    ...(r.cwd ? { cwd: r.cwd } : {}),
    ...(r.normalized_cwd ? { normalizedCwd: r.normalized_cwd } : {}),
    digestText: r.digest_text,
    sourceUpdated: r.source_updated,
    createdAt: r.created_at,
  };
}

interface SuggestionRow {
  id: string;
  topic: string;
  why: string;
  prompt: string;
  sources: string;
  state: string;
  auto: number;
  conversation_id: string | null;
  cwd: string | null;
  reason: string | null;
  created_at: number;
  answered_at: number | null;
  read_at: number | null;
}

const SUGGESTION_STATES: readonly SuggestionState[] = ['waiting', 'explored', 'declined'];

/** A suggestion as kept: an unknown state counts as declined (a newer build's), sources that are not a list as none. */
function toSuggestion(r: SuggestionRow): Suggestion {
  const sources = parseJson<unknown>(r.sources, []);
  return {
    id: r.id,
    topic: r.topic,
    why: r.why,
    prompt: r.prompt,
    sources: Array.isArray(sources) ? (sources as SuggestionSource[]) : [],
    state: (SUGGESTION_STATES as readonly string[]).includes(r.state) ? (r.state as SuggestionState) : 'declined',
    ...(r.auto ? { auto: true } : {}),
    ...(r.conversation_id ? { conversationId: r.conversation_id } : {}),
    ...(r.cwd ? { cwd: r.cwd } : {}),
    ...(r.reason ? { reason: r.reason } : {}),
    createdAt: r.created_at,
    ...(r.answered_at !== null ? { answeredAt: r.answered_at } : {}),
    read: r.read_at !== null,
  };
}
