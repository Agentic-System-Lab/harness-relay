import { PROJECT_ASK_TARGET, type ProjectMessageTargetKind } from './types';

/*
 * Pure invariants for Ask the Project (read-only lead member Q&A & task routing on the project board).
 * Mirrors `default_message_target`, `composer_broadcast_idle_hint`, `composer_submit_wakes_task`,
 * `ask_route_target_allowed`, and `ask_route_wakes_task` in `bend/projects.bend`.
 */

/** Classifies a raw composer `<select>` value into its semantic recipient kind. */
export function messageTargetKind(to: string): ProjectMessageTargetKind {
  if (to === PROJECT_ASK_TARGET) return 'ask-lead';
  return to ? 'named-task' : 'all-tasks';
}

/**
 * Default recipient in the project message composer (`default_message_target` in `bend/projects.bend`):
 * when the project has tasks and none of them is currently active (e.g., all tasks idle or project completed),
 * default to asking the lead member (read-only) so a user asking about the project gets an immediate answer
 * instead of silently dropping a broadcast into idle tasks. While tasks are actively running, default to
 * broadcasting to all tasks (read on their next turn).
 */
export function defaultProjectMessageTarget(hasTasks: boolean, anyTaskActive: boolean): ProjectMessageTargetKind {
  if (hasTasks && !anyTaskActive) return 'ask-lead';
  return 'all-tasks';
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
