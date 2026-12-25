import { PROJECT_ASK_TARGET, type ProjectMessageTargetKind } from './types';

/*
 * Pure invariants for Ask the Project (read-only lead member Q&A & task routing on the project board).
 * Mirrors `default_message_target`, `composer_broadcast_idle_hint`, `composer_submit_wakes_task`,
 * `ask_route_target_allowed`, `ask_route_wakes_task`, `ask_adjustment_starts_review`,
 * `task_message_visible_to_thread`, `project_ask_commit_allowed`, and `project_ask_can_send` in `bend/projects.bend`.
 */

/** Classifies a raw composer `<select>` value into its semantic recipient kind. */
export function messageTargetKind(to: string): ProjectMessageTargetKind {
  if (to === PROJECT_ASK_TARGET) return 'ask-lead';
  return to ? 'named-task' : 'all-tasks';
}

/**
 * Default recipient in the project message composer (`default_message_target` in `bend/projects.bend`):
 * always defaults to asking the lead member about the whole project (read-only), whether tasks are active,
 * idle, or not yet created, so questions on the project page never silently broadcast or wake tasks by accident.
 */
export function defaultProjectMessageTarget(_hasTasks: boolean, _anyTaskActive: boolean): ProjectMessageTargetKind {
  return 'ask-lead';
}

/**
 * Whether the composer should show the idle-broadcast warning hint (`composer_broadcast_idle_hint` in
 * `bend/projects.bend`): true iff the user selected "All tasks" while no task is currently active,
 * explaining that the broadcast waits for each task's next turn and will not trigger an immediate reply.
 */
export function composerShowsIdleBroadcastHint(target: ProjectMessageTargetKind, anyTaskActive: boolean): boolean {
  return target === 'all-tasks' && !anyTaskActive;
}

/**
 * Whether submitting the project message composer may wake an execution task (`composer_submit_wakes_task` in
 * `bend/projects.bend`): only a named message targeting an existing task wakes it; asking the lead member
 * (`ask-lead`) and broadcasting to all tasks (`all-tasks`) NEVER wake any task.
 */
export function composerSubmitWakesTask(target: ProjectMessageTargetKind, recipientExists: boolean): boolean {
  return target === 'named-task' && recipientExists;
}

/**
 * Whether a task may appear as a follow-up routing suggestion in an Ask-the-Project reply
 * (`ask_route_target_allowed` in `bend/projects.bend`): only an existing, non-discovery execution task
 * in the same project.
 */
export function canRouteAskToTask(exists: boolean, isDiscovery: boolean): boolean {
  return exists && !isDiscovery;
}

/**
 * Whether a suggested route from Ask the Project may wake an execution task (`ask_route_wakes_task` in
 * `bend/projects.bend`): only when the user explicitly confirms sending to that task AND the target is an
 * existing, non-discovery execution task in the same project.
 */
export function askRouteWakesTask(userConfirmed: boolean, exists: boolean, isDiscovery: boolean): boolean {
  return userConfirmed && canRouteAskToTask(exists, isDiscovery);
}

/**
 * Whether a suggested Project Adjustment review from Ask the Project may start
 * (`ask_adjustment_starts_review` in `bend/projects.bend`): only when the user explicitly clicks to start it,
 * the lead reply provided a valid adjustment suggestion, and no adjustment review/apply/retry is active.
 */
export function askAdjustmentStartsReview(userConfirmed: boolean, hasSuggestion: boolean, adjustmentBusyOrRetry: boolean): boolean {
  return userConfirmed && hasSuggestion && !adjustmentBusyOrRetry;
}

/**
 * Whether a `task_messages` row is visible to (delivered to or counted as waiting for) a project task thread
 * (`task_message_visible_to_thread` in `bend/projects.bend`). User-addressed (`toUser`) and lead-addressed
 * (`toLead`) messages, held messages, and self-sent messages are NEVER delivered to execution tasks.
 */
export function taskMessageVisibleToThread(
  toUser: boolean,
  toLead: boolean,
  held: boolean,
  isSelf: boolean,
  isBroadcast: boolean,
  targetsThread: boolean,
): boolean {
  return !toUser && !toLead && !held && !isSelf && (isBroadcast || targetsThread);
}

/**
 * Whether a background Ask-the-Project run may commit its answer or error into SQLite
 * (`project_ask_commit_allowed` in `bend/projects.bend`).
 */
export function projectAskCommitAllowed(
  isCurrentRun: boolean,
  notClosingOrDeleting: boolean,
  groupIsProject: boolean,
  msgStillStreaming: boolean,
): boolean {
  return isCurrentRun && notClosingOrDeleting && groupIsProject && msgStillStreaming;
}

/**
 * Whether a follow-up question may be started on an existing persisted Ask-the-Project thread
 * (`project_ask_can_send` in `bend/projects.bend`).
 */
export function projectAskCanSend(
  threadExists: boolean,
  sameProject: boolean,
  isStreaming: boolean,
  leadPaused: boolean,
  closingOrDeleting: boolean,
): boolean {
  return threadExists && sameProject && !isStreaming && !leadPaused && !closingOrDeleting;
}
