import {
  PROJECT_ASK_TARGET,
  type ProjectAskBoardItem,
  type ProjectAskButtonStatus,
  type ProjectAskEntryKind,
  type ProjectAskListItem,
  type ProjectAskMessageStatus,
  type ProjectAskOpenTarget,
  type ProjectAskScenario,
  type ProjectAskThread,
  type ProjectMessageSort,
  type ProjectMessageTargetKind,
  type ProjectProgressPhase,
  type TaskMessage,
} from './types';

/*
 * Pure invariants for Ask the Project (read-only lead member Q&A & task routing on the project board)
 * and Project Messages time sorting.
 * Mirrors `default_message_target`, `composer_broadcast_idle_hint`, `composer_submit_wakes_task`,
 * `project_ask_auto_opens_panel`, `ask_route_target_allowed`, `ask_route_wakes_task`,
 * `ask_adjustment_starts_review`, `task_message_visible_to_thread`, `project_ask_commit_allowed`,
 * `project_ask_can_send`, `project_ask_has_content`, `project_ask_can_edit`,
 * `project_ask_uploads_allowed`, `project_ask_toolless`, `default_message_sort`,
 * `project_message_time_order`, `project_ask_apply_delta`, and `project_ask_merge_message`
 * in `bend/projects.bend`.
 */

export type MessageOrderCmp = 'lt' | 'eq' | 'gt';
export type ProjectAskMergeChoice = 'keep-prev' | 'take-next' | 'take-next-keep-prev-text';

/** Default Project Messages time sort order (`default_message_sort` in `bend/projects.bend`): always newest first. */
export function defaultProjectMessageSort(): ProjectMessageSort {
  return 'newest';
}

/**
 * Three-way ordering decision for Project Messages sorted by time
 * (`project_message_time_order` in `bend/projects.bend`):
 * - `'newest'` (default): higher `createdAt` sorts before lower `createdAt`; equal timestamps break ties by higher `seq`.
 * - `'oldest'`: lower `createdAt` sorts before higher `createdAt`; equal timestamps break ties by lower `seq`.
 */
export function projectMessageTimeOrder(sort: ProjectMessageSort, tsCmp: MessageOrderCmp, seqCmp: MessageOrderCmp): MessageOrderCmp {
  const base = tsCmp !== 'eq' ? tsCmp : seqCmp;
  if (sort === 'oldest') return base;
  return base === 'gt' ? 'lt' : base === 'lt' ? 'gt' : 'eq';
}

/** Comparator sorting project messages by time (`'newest'` default: `createdAt DESC, seq DESC`; `'oldest'`: `createdAt ASC, seq ASC`). */
export function compareProjectMessagesByTime(
  a: Pick<TaskMessage, 'createdAt' | 'seq'>,
  b: Pick<TaskMessage, 'createdAt' | 'seq'>,
  sort: ProjectMessageSort = 'newest',
): number {
  const tsCmp: MessageOrderCmp = a.createdAt > b.createdAt ? 'gt' : a.createdAt < b.createdAt ? 'lt' : 'eq';
  const seqCmp: MessageOrderCmp = a.seq > b.seq ? 'gt' : a.seq < b.seq ? 'lt' : 'eq';
  const ord = projectMessageTimeOrder(sort, tsCmp, seqCmp);
  return ord === 'lt' ? -1 : ord === 'gt' ? 1 : 0;
}

/** Comparator sorting project messages from newest (most recent) to oldest (`createdAt DESC`, tie-breaker `seq DESC`). */
export function compareProjectMessagesNewestFirst(
  a: Pick<TaskMessage, 'createdAt' | 'seq'>,
  b: Pick<TaskMessage, 'createdAt' | 'seq'>,
): number {
  return compareProjectMessagesByTime(a, b, 'newest');
}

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
 * Whether submitting the project page's message composer directly opens the lead member's answer
 * panel (`project_ask_auto_opens_panel` in `bend/projects.bend`):
 * opens immediately ONLY when asking the lead member (`'ask-lead'`) succeeded while still on the
 * same project visit, for the same project, with a non-empty ask thread id.
 */
export function projectAskAutoOpensPanel(
  target: ProjectMessageTargetKind,
  succeeded: boolean,
  sameSession: boolean,
  sameProject: boolean,
  hasAskId: boolean,
): boolean {
  return target === 'ask-lead' && succeeded && sameSession && sameProject && hasAskId;
}

/**
 * Resolves the `ProjectAskThread` to auto-open in the lead answer panel right after submitting an
 * Ask-the-Project question on the project page, returning `null` whenever `projectAskAutoOpensPanel()`
 * does not hold.
 */
export function resolveAutoOpenProjectAsk(
  target: ProjectMessageTargetKind,
  response: { thread?: ProjectAskThread } | null | undefined,
  sameSession: boolean,
  currentGroupId: string,
): ProjectAskThread | null {
  const thread = response?.thread;
  const askId = thread?.id?.trim() ?? '';
  const sameProject = Boolean(thread && thread.groupId === currentGroupId);
  if (!projectAskAutoOpensPanel(target, Boolean(thread), sameSession, sameProject, askId.length > 0)) return null;
  return thread!;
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
 * Whether a suggested cross-project relay from Ask the Project may be dispatched (`ask_relay_dispatches` in
 * `bend/projects.bend`): only when the user explicitly clicks the action button, the target project is still
 * explicitly linked, and the relay message is non-empty. Never dispatches automatically during read-only Q&A.
 */
export function askRelayDispatches(userConfirmed: boolean, targetLinked: boolean, hasMessage: boolean): boolean {
  return userConfirmed && targetLinked && hasMessage;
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
 * Whether a `task_messages` row is visible to (delivered to, waking, or counted as waiting for) a specific
 * project thread (`task_message_visible_to_recipient` in `bend/projects.bend`). Requirements-clarification
 * (`discovery`) chats are not execution tasks and NEVER receive project messages.
 */
export function taskMessageVisibleToRecipient(
  recipientIsDiscovery: boolean,
  toUser: boolean,
  toLead: boolean,
  held: boolean,
  isSelf: boolean,
  isBroadcast: boolean,
  targetsThread: boolean,
): boolean {
  if (recipientIsDiscovery) return false;
  return taskMessageVisibleToThread(toUser, toLead, held, isSelf, isBroadcast, targetsThread);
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

/**
 * Pure content gate (`project_ask_has_content` in `bend/projects.bend`):
 * an Ask-the-Project question (new, follow-up, or edit) is non-empty when it has text OR attached files/folders.
 */
export function projectAskHasContent(hasText: boolean, hasAttachments: boolean): boolean {
  return hasText || hasAttachments;
}

/**
 * Pure edit-and-resend gate (`project_ask_can_edit` in `bend/projects.bend`):
 * an existing Ask-the-Project user question may be edited and re-asked ONLY when the thread exists in the
 * same project, the target message is a user message in that thread, no answer is streaming, the lead
 * member is not paused, the server/project is not closing or deleting, and the edited message has content
 * (non-empty text or preserved attachments).
 */
export function projectAskCanEdit(
  threadExists: boolean,
  sameProject: boolean,
  targetIsUser: boolean,
  isStreaming: boolean,
  leadPaused: boolean,
  closingOrDeleting: boolean,
  hasContent: boolean,
): boolean {
  return threadExists && sameProject && targetIsUser && !isStreaming && !leadPaused && !closingOrDeleting && hasContent;
}

/**
 * Pure attachment-isolation gate (`project_ask_uploads_allowed` in `bend/projects.bend`):
 * ONLY an Ask-the-Project run targeting the exact owning project and thread that actually has user uploads
 * may receive a staged read-only copy of that thread's uploads. Every other run (conversations, execution
 * tasks, global Ask-the-Lead, other projects, other ask threads, and attachment-free project asks) is denied.
 */
export function projectAskUploadsAllowed(
  isProjectAsk: boolean,
  sameProject: boolean,
  sameThread: boolean,
  hasAttachments: boolean,
): boolean {
  return isProjectAsk && sameProject && sameThread && hasAttachments;
}

/**
 * Pure toolless-run gate (`project_ask_toolless` in `bend/projects.bend`):
 * an Ask-the-Project run uses toolless mode on a sub-model CLI ONLY when there is no project folder,
 * no project goal attachments, and no user-uploaded ask attachments to inspect.
 */
export function projectAskToolless(isSubModelCli: boolean, hasProjectFolder: boolean, hasGoalFiles: boolean, hasUploads: boolean): boolean {
  return isSubModelCli && !hasProjectFolder && !hasGoalFiles && !hasUploads;
}

/**
 * Whether a live SSE text delta may update a message inside a `ProjectAskThread`
 * (`project_ask_apply_delta` in `bend/projects.bend`): ONLY when the message is still
 * `'streaming'` and its ID matches. Terminal messages (`done`, `error`, `aborted`) are never mutated.
 */
export function projectAskApplyDelta(status: ProjectAskMessageStatus, idMatches: boolean): boolean {
  return status === 'streaming' && idMatches;
}

/**
 * Monotonic merge rule for a single `ProjectAskMessage` across HTTP/SSE snapshots
 * (`project_ask_merge_message` in `bend/projects.bend`):
 * - Never regress a terminal message (`done`, `error`, `aborted`) back to `'streaming'`.
 * - Never shorten live streamed text while both snapshots are `'streaming'`.
 */
export function projectAskMergeMessage(
  prevStatus: ProjectAskMessageStatus,
  nextStatus: ProjectAskMessageStatus,
  prevTextLonger: boolean,
): ProjectAskMergeChoice {
  if (prevStatus !== 'streaming' && nextStatus === 'streaming') return 'keep-prev';
  if (prevStatus === 'streaming' && nextStatus === 'streaming' && prevTextLonger) return 'take-next-keep-prev-text';
  return 'take-next';
}

/** Applies a live SSE text delta to the matching streaming agent message in `thread`, if any. */
export function applyProjectAskDelta(
  thread: ProjectAskThread | null | undefined,
  messageId: string,
  text: string,
): ProjectAskThread | null | undefined {
  if (!thread) return thread;
  let changed = false;
  const messages = thread.messages.map((m) => {
    if (!projectAskApplyDelta(m.status, m.id === messageId)) return m;
    if (m.text === text) return m;
    changed = true;
    return { ...m, text };
  });
  return changed ? { ...thread, messages } : thread;
}

/**
 * Monotonically merges an HTTP/SSE `ProjectAskThread` snapshot into the current client state so a
 * slower response can never overwrite newer live SSE deltas or regress a completed/stopped/errored
 * message back to `'streaming'`.
 */
export function mergeProjectAskThread(prev: ProjectAskThread | null | undefined, next: ProjectAskThread): ProjectAskThread {
  if (!prev || prev.id !== next.id || prev.groupId !== next.groupId) return next;
  if (next.updatedAt < prev.updatedAt) return prev;
  const prevById = new Map(prev.messages.map((m) => [m.id, m]));
  const merged = next.messages.map((m) => {
    const old = prevById.get(m.id);
    if (!old) return m;
    const choice = projectAskMergeMessage(old.status, m.status, old.text.length > m.text.length);
    if (choice === 'keep-prev') return old;
    if (choice === 'take-next-keep-prev-text') return { ...m, text: old.text };
    return m;
  });
  return {
    ...next,
    updatedAt: Math.max(prev.updatedAt, next.updatedAt),
    messages: merged,
  };
}

export type ProjectAskTerminalStatus = 'none' | 'done' | 'error' | 'aborted';

/**
 * Pure unread gate for a project's Ask-the-Lead history (`project_ask_is_unread` in `bend/projects.bend`):
 * unread iff a terminal ask exists, its `updatedAt` is strictly newer than the browser's stored seen
 * timestamp, and the user is not currently viewing it in the open side panel.
 */
export function projectAskIsUnread(hasTerminal: boolean, updatedAfterSeen: boolean, viewingNow: boolean): boolean {
  return hasTerminal && updatedAfterSeen && !viewingNow;
}

/**
 * Pure monotonic seen-timestamp advancement gate (`project_ask_seen_advances` in `bend/projects.bend`).
 */
export function projectAskSeenAdvances(nextUpdatedAt: number, prevSeenAt: number): boolean {
  return Number.isFinite(nextUpdatedAt) && nextUpdatedAt > prevSeenAt;
}

/**
 * Header Ask-the-Lead button status indicator (`project_ask_button_status` in `bend/projects.bend`):
 * - Any live streaming ask takes priority (`'streaming'`).
 * - Otherwise an unread terminal answer while not currently viewed surfaces `'unread-done'` or
 *   `'unread-error'`, never for `'aborted'` or `'none'`.
 */
export function projectAskButtonStatus(
  hasStreaming: boolean,
  latestTerminal: ProjectAskTerminalStatus,
  unread: boolean,
  viewingLatest: boolean,
): ProjectAskButtonStatus {
  if (hasStreaming) return 'streaming';
  if (!unread || viewingLatest) return 'idle';
  if (latestTerminal === 'done') return 'unread-done';
  if (latestTerminal === 'error') return 'unread-error';
  return 'idle';
}

/**
 * Target opened when clicking the project header "Ask lead" button (`project_ask_header_open_target` in `bend/projects.bend`):
 * active streaming ask first, else most recently updated ask thread, else blank new-question mode.
 */
export function projectAskHeaderOpenTarget(hasStreaming: boolean, hasHistory: boolean): ProjectAskOpenTarget {
  if (hasStreaming) return 'streaming';
  if (hasHistory) return 'latest';
  return 'new';
}

/**
 * Context-aware starter chip scenario classifier (`project_ask_scenario` in `bend/projects.bend`).
 */
export function projectAskScenario(phase: ProjectProgressPhase, hasTrouble: boolean, isComplete: boolean): ProjectAskScenario {
  if (phase === 'clarifying') return 'clarifying';
  if (phase === 'planning' || phase === 'plan-review' || phase === 'no-tasks') return 'planning';
  if (hasTrouble) return 'trouble';
  if (isComplete) return 'complete';
  return 'active';
}

/**
 * Whether Project Progress surfaces the contextual "Ask lead to diagnose" shortcut
 * (`project_ask_shows_diagnose` in `bend/projects.bend`): only when execution tasks are active and
 * there is a concrete blocker/stall/failure signal.
 */
export function projectAskShowsDiagnose(phase: ProjectProgressPhase, hasTrouble: boolean): boolean {
  return phase === 'active' && hasTrouble;
}

/**
 * Every Ask-the-Project entry point is strictly read-only and NEVER wakes execution tasks
 * (`project_ask_entry_wakes_task` in `bend/projects.bend`).
 */
export function projectAskEntryWakesTask(_entry: ProjectAskEntryKind): false {
  return false;
}

/**
 * Derives the sorted Ask-the-Project history list, header button status, and preferred header open target
 * from `TaskBoard.asks` (when supplied, immune to the 100-message preview cap) or `TaskBoard.messages`,
 * combined with the browser's persisted per-project seen timestamp.
 */
export function summarizeProjectAsks(
  messages: readonly TaskMessage[],
  seenAt: number,
  openAskId: string | null,
  boardAsks?: readonly ProjectAskBoardItem[],
): {
  threads: ProjectAskListItem[];
  streamingThreadId: string | null;
  latestThreadId: string | null;
  latestTerminalUpdatedAt: number | null;
  buttonStatus: ProjectAskButtonStatus;
  headerOpenTarget: ProjectAskOpenTarget;
  headerTargetId: string | null;
} {
  const seenIds = new Set<string>();
  const raw: { item: ProjectAskListItem; seq: number }[] = [];
  if (boardAsks && boardAsks.length > 0) {
    for (let i = 0; i < boardAsks.length; i++) {
      const a = boardAsks[i]!;
      if (seenIds.has(a.threadId)) continue;
      seenIds.add(a.threadId);
      const isTerminalReadable = a.status === 'done' || a.status === 'error';
      const unread = projectAskIsUnread(isTerminalReadable, a.updatedAt > seenAt, openAskId === a.threadId);
      raw.push({ seq: boardAsks.length - i, item: { ...a, unread } });
    }
  } else {
    for (const m of messages) {
      if (!m.toLead || !m.askId || !m.ask || seenIds.has(m.askId)) continue;
      seenIds.add(m.askId);
      const updatedAt = m.ask.updatedAt ?? m.createdAt;
      const isTerminalReadable = m.ask.status === 'done' || m.ask.status === 'error';
      const unread = projectAskIsUnread(isTerminalReadable, updatedAt > seenAt, openAskId === m.askId);
      raw.push({
        seq: m.seq,
        item: {
          threadId: m.askId,
          messageId: m.id,
          question: m.text.trim() || m.ask.attachments?.map((a) => a.name).join(', ') || '',
          status: m.ask.status,
          turns: m.ask.turns,
          updatedAt,
          unread,
        },
      });
    }
  }
  raw.sort((a, b) => b.item.updatedAt - a.item.updatedAt || b.seq - a.seq);
  const threads = raw.map((r) => r.item);
  const streamingItem = threads.find((th) => th.status === 'streaming');
  const latestItem = threads[0];
  // Prefer the most recent readable terminal ask (`done` or `error`) so an aborted newer ask never masks
  // an unread older answer that still displays an unread dot in the history switcher.
  const latestReadableTerminal = threads.find((th) => th.status === 'done' || th.status === 'error');
  const latestTerminalStatus: ProjectAskTerminalStatus = latestReadableTerminal
    ? (latestReadableTerminal.status as Exclude<ProjectAskTerminalStatus, 'none'>)
    : threads.some((th) => th.status === 'aborted')
      ? 'aborted'
      : 'none';
  const latestTerminalUnread = latestReadableTerminal ? projectAskIsUnread(true, latestReadableTerminal.updatedAt > seenAt, false) : false;
  const viewingLatest = Boolean(latestReadableTerminal && openAskId === latestReadableTerminal.threadId);
  const buttonStatus = projectAskButtonStatus(Boolean(streamingItem), latestTerminalStatus, latestTerminalUnread, viewingLatest);
  const headerOpenTarget = projectAskHeaderOpenTarget(Boolean(streamingItem), threads.length > 0);
  const headerTargetId =
    headerOpenTarget === 'streaming'
      ? (streamingItem?.threadId ?? null)
      : headerOpenTarget === 'latest'
        ? (latestItem?.threadId ?? null)
        : null;
  return {
    threads,
    streamingThreadId: streamingItem?.threadId ?? null,
    latestThreadId: latestItem?.threadId ?? null,
    latestTerminalUpdatedAt: latestReadableTerminal?.updatedAt ?? null,
    buttonStatus,
    headerOpenTarget,
    headerTargetId,
  };
}

/**
 * Whether deleting an Ask-the-Project thread is permitted: only when the thread exists and belongs to the
 * requested project (`sameProject`). Mirrors `project_ask_delete_allowed` in `bend/projects.bend`.
 */
export function projectAskDeleteAllowed(exists: boolean, sameProject: boolean): boolean {
  return exists && sameProject;
}
