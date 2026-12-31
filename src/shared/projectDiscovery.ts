import type { ChatMessage, Permission, PermissionLevel } from './types';

/*
 * Shared invariants for project requirements-clarification (`taskRole: 'discovery'`) chats.
 * Mirrored in `bend/projects.bend`, proved in `LAWS.bend` / `PROOF.bend`, and cross-checked in
 * `test/bend-verify.test.ts`. Both server (`Orchestrator`) and client (`ChatView`,
 * `ProjectBriefDialog`, `TaskBoard`, `TaskDialogs`, `followUpSources`) import these helpers so
 * every entry point applies the exact same rule.
 */

export type DiscoveryMessageLike = Pick<
  ChatMessage,
  | 'author'
  | 'status'
  | 'passed'
  | 'parts'
  | 'scheduled'
  | 'eventSource'
  | 'autoFix'
  | 'suggested'
  | 'openingSource'
  | 'taskWake'
  | 'uiReply'
  | 'cardAnswer'
>;

/**
 * Whether `m` is a genuine human user reply in a requirements-clarification chat (typed text,
 * uploaded attachment, interactive `uiReply`, or `cardAnswer`), excluding Relay-generated openings
 * (`suggested` / `openingSource`), automations (`scheduled`), background jobs (`eventSource: 'job'`),
 * automatic check fixes (`autoFix`), and project-board task wakes (`taskWake`).
 */
export function isDiscoveryUserAnswer(m: DiscoveryMessageLike): boolean {
  if (m.author.kind !== 'user') return false;
  if (m.scheduled || m.eventSource === 'job' || m.autoFix || m.suggested || m.openingSource || m.taskWake) return false;
  return Boolean(
    m.uiReply || m.cardAnswer || m.parts.some((p) => (p.type === 'text' ? p.text.trim().length > 0 : p.type === 'attachment')),
  );
}

/** Whether the lead member has completed at least one non-passing reply in the clarification chat. */
export function hasDiscoveryLeadReply(messages: readonly Pick<ChatMessage, 'author' | 'status' | 'passed'>[]): boolean {
  return messages.some((m) => m.author.kind === 'agent' && m.status === 'done' && !m.passed);
}

/**
 * Whether the user has answered the lead member's questions in a clarification chat:
 * requires at least one genuine user answer (`isDiscoveryUserAnswer()`) strictly AFTER a
 * completed non-passing lead member reply (`author.kind === 'agent' && status === 'done' && !passed`).
 *
 * Once answered, subsequent lead confirmations or follow-ups do not re-lock the chat.
 */
export function hasUserAnsweredDiscoveryLead(messages: readonly DiscoveryMessageLike[]): boolean {
  let seenLeadReply = false;
  for (const m of messages) {
    if (m.author.kind === 'agent' && m.status === 'done' && !m.passed) {
      seenLeadReply = true;
      continue;
    }
    if (seenLeadReply && isDiscoveryUserAnswer(m)) return true;
  }
  return false;
}

/**
 * Whether starting a new (or forced) background brief synthesis is allowed for a conversation.
 * Mirrors `discovery_can_start_synthesis` in `bend/projects.bend`.
 */
export function discoveryCanStartSynthesis(isDiscovery: boolean, running: boolean, userAnsweredLead: boolean): boolean {
  return isDiscovery && !running && userAnsweredLead;
}

/**
 * Whether the clarification bar's primary button above the composer is enabled:
 * always requires an active discovery chat and live connection; when no synthesis state already
 * exists, requires the chat to be idle AND the user to have answered the lead member's questions.
 * Mirrors `discovery_bar_action_allowed` in `bend/projects.bend`.
 */
export function discoveryBarActionAllowed(
  isDiscovery: boolean,
  connected: boolean,
  running: boolean,
  userAnsweredLead: boolean,
  hasExistingSynthesis: boolean,
): boolean {
  return isDiscovery && connected && (hasExistingSynthesis || (!running && userAnsweredLead));
}

/**
 * Whether a project's initial task planning (`POST /api/groups/:id/task/plan`) is blocked while
 * requirements clarification awaits the user's answer to the lead member's questions.
 *
 * Mirrors `project_clarification_blocks_plan` in `bend/projects.bend`:
 * - Once the project already has execution tasks (`hasExecTasks`), initial clarification is past.
 * - Once the user has answered the lead member in any discovery chat (`anyDiscoveryAnswered`),
 *   planning is allowed.
 * - Otherwise, if the project starts in clarify mode (`startClarify`) or has an unanswered
 *   discovery chat (`hasDiscovery`), planning is blocked until the user answers.
 */
export function projectClarificationBlocksPlan(o: {
  startClarify: boolean;
  hasExecTasks: boolean;
  hasDiscovery: boolean;
  anyDiscoveryAnswered: boolean;
}): boolean {
  if (o.hasExecTasks || o.anyDiscoveryAnswered) return false;
  return o.startClarify || o.hasDiscovery;
}

/**
 * Whether the composer should show the follow-up routing bar ("@X answers next · Ask the whole team").
 * A project requirements-clarification chat with its sole lead member has no team to switch to, so
 * the bar is omitted there. Mirrors `discovery_shows_follow_up_route` in `bend/projects.bend`.
 */
export function discoveryShowsFollowUpRoute(isDiscovery: boolean, agentCount: number): boolean {
  return !(isDiscovery && agentCount <= 1);
}

/**
 * Display mode of the requirements-clarification bar above a discovery chat composer.
 * Active brief synthesis states always take precedence; otherwise a pending project task plan
 * (`planning`, `starting`, `proposed`) replaces the initial "Finalize goal & plan tasks" CTA so
 * users are not misled into clicking it again after already finalizing.
 * Mirrors `discovery_bar_mode` in `bend/projects.bend`.
 */
export type DiscoveryBarMode =
  'synthesizing' | 'ready' | 'failed' | 'plan-planning' | 'plan-starting' | 'plan-proposed' | 'with-tasks' | 'initial';

export function discoveryBarMode(o: {
  synthState?: 'synthesizing' | 'ready' | 'failed';
  planState?: 'planning' | 'proposed' | 'starting' | 'failed';
  hasExecutionTasks: boolean;
}): DiscoveryBarMode {
  if (o.synthState === 'synthesizing') return 'synthesizing';
  if (o.synthState === 'ready') return 'ready';
  if (o.synthState === 'failed') return 'failed';
  if (o.planState === 'planning') return 'plan-planning';
  if (o.planState === 'starting') return 'plan-starting';
  if (o.planState === 'proposed') return 'plan-proposed';
  if (o.hasExecutionTasks) return 'with-tasks';
  return 'initial';
}

/**
 * Action taken by `Orchestrator.startProjectClarification()` when starting or re-entering requirements
 * clarification for a project: when a discovery chat already exists in the project, it ALWAYS reuses that
 * chat instead of creating a duplicate (`reuse-follow-up` when pivoting from a proposed plan with context,
 * `reuse-only` otherwise); only a project with no discovery chat creates a new one (`create-new`).
 * Mirrors `discovery_clarify_action` in `bend/projects.bend`.
 */
export type DiscoveryClarifyAction = 'create-new' | 'reuse-only' | 'reuse-follow-up';

export function discoveryClarifyAction(o: {
  hasExistingDiscovery: boolean;
  fromPlan: boolean;
  hasPlanContext: boolean;
}): DiscoveryClarifyAction {
  if (!o.hasExistingDiscovery) return 'create-new';
  return o.fromPlan && o.hasPlanContext ? 'reuse-follow-up' : 'reuse-only';
}

/**
 * Whether the chat composer and reply-triggering message actions (retry / edit-and-resend / use-step)
 * are shown for a conversation. Once a project requirements-clarification (`discovery`) chat reaches
 * `'with-tasks'` (execution tasks already exist) and has no active turn or held workspace (`!active`),
 * the chat is a completed read-only record whose follow-up changes belong in Project adjustments, so
 * the composer and re-run controls are omitted.
 * Mirrors `discovery_shows_composer` in `bend/projects.bend`.
 */
export function discoveryShowsComposer(isDiscovery: boolean, mode: DiscoveryBarMode, active: boolean): boolean {
  if (!isDiscovery) return true;
  if (mode !== 'with-tasks') return true;
  return active;
}

/**
 * Whether a project requirements-clarification (`discovery`) chat is finished as a completed read-only record
 * (matching `ChatView`'s "Requirements clarified" banner): true iff it is a discovery chat in `'with-tasks'`
 * mode (execution tasks exist, with no active brief synthesis or pending initial plan) and has no active run,
 * queued message, or pending user decision (`!active`).
 * Exact dual of `discoveryShowsComposer()`. Mirrors `discovery_is_completed` in `bend/projects.bend`.
 */
export function discoveryIsCompleted(isDiscovery: boolean, mode: DiscoveryBarMode, active: boolean): boolean {
  return isDiscovery && mode === 'with-tasks' && !active;
}

/**
 * Default permission level for a newly created project requirements-clarification (`discovery`) chat:
 * defaults to "Approve for me" (`'auto'`, i.e. Edit + lead-reviewed approvals in an isolated project
 * worktree) so routine inspection commands do not interrupt the user, while:
 * - falling back to `'read-only'` whenever edit mode is refused on the workspace folders (`editRefused`),
 * - never exceeding the project's configured permission level (preserving explicit `'read-only'` or `'edit'`),
 * - capping `'full'` projects at `'auto'` so clarification chats never start with unsandboxed full access.
 *
 * Mirrors `discovery_permission_level` in `bend/projects.bend`.
 */
export function discoveryPermissionLevel(projectPermission: PermissionLevel | undefined, editRefused: boolean): PermissionLevel {
  if (editRefused) return 'read-only';
  if (projectPermission === 'read-only') return 'read-only';
  if (projectPermission === 'edit') return 'edit';
  return 'auto';
}

/**
 * Whether a project chat's team may share worktree changes into the project folder (`<task-share>`,
 * `Orchestrator.shareWork()`): requires a non-discovery execution task working in the project folder
 * with write permission (`effectivePermission !== 'read-only'`).
 * Mirrors `project_chat_shares_work` in `bend/projects.bend`.
 */
export function projectChatSharesWork(isDiscovery: boolean, hasProjectFolder: boolean, effectivePermission: Permission): boolean {
  return !isDiscovery && hasProjectFolder && effectivePermission !== 'read-only';
}

/**
 * Whether a writable conversation must run in its own isolated team worktree rather than writing
 * directly to the user's working directory: always true for suggestion explorations, project chats
 * using a project folder, and requirements-clarification (`discovery`) chats (including folderless
 * projects whose `cwd` is `defaultCwd`).
 * Mirrors `chat_requires_own_worktree` in `bend/projects.bend`.
 */
export function chatRequiresOwnWorktree(isSuggestion: boolean, hasProjectFolder: boolean, isDiscovery: boolean): boolean {
  return isSuggestion || hasProjectFolder || isDiscovery;
}

/**
 * Whether `Orchestrator.applyAgentWork()` may apply worktree changes directly into the working
 * directory: refused for requirements-clarification (`discovery`) chats (for both team and per-agent
 * worktrees, whether foldered or folderless) and refused for a project folder's team worktree (which
 * reaches the project folder only through `shareWork()`).
 * Mirrors `chat_allows_apply_work` in `bend/projects.bend`.
 */
export function chatAllowsApplyWork(isDiscovery: boolean, isTeamWorktree: boolean, hasProjectFolder: boolean): boolean {
  if (isDiscovery) return false;
  if (isTeamWorktree && hasProjectFolder) return false;
  return true;
}
