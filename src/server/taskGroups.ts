import { createHash } from 'node:crypto';
import {
  PERMISSION_ORDER,
  TASK_CARD_STATUSES,
  TASK_LIMITS,
  effectiveMemberPermission,
  permissionAbove,
  projectRootsOf,
  type AgentConfig,
  type ChatMessage,
  type Conversation,
  type Permission,
  type TaskCardStatus,
  type TaskBlockMiss,
  type TaskMessageHandoff,
  type TaskMessageRefusal,
  type TaskPartAction,
  type TaskStallReason,
  type TaskUndone,
  type TaskReview,
  type TechDepth,
} from '../shared/types';
import { findThread, isUndone, messageTarget, threadKey, toNobody, type TaskOp } from '../shared/task';
import { closesLoop } from '../shared/taskDepends';
import { taskDelta, type TaskBoardView } from '../shared/taskWake';
import { renderProjectLedgerBlock } from '../shared/projectLedger';
import { projectChatSharesWork } from '../shared/projectDiscovery';
import { renderLinkedProjectsBlock } from '../shared/crossProject';
import { HttpError } from './errors';
import { isApprovedTaskNote, t } from './i18n';
import { TASK_LEFT, taskContext, taskDeltaSection, taskMessagesSection } from './prompt';
import { redactKeyFormats, redactValues } from './redact';
import { notesKept, type Store } from './store';

/*
 * Task groups (docs/architecture.md, "Task groups"): a sidebar group the user made a task group. Its
 * conversations are the task's threads: their agents are told the task's goal, its other threads and its
 * board, and write to it with blocks in their replies (`src/shared/task.ts`); messages between threads
 * wait for each receiving thread's next turn, one sent to a thread by name starting it (`Orchestrator.wakeThread()`).
 * Here: what the HTTP API takes, what a reply's blocks do,
 * and what a member's turn is told.
 */

/** A text field the user typed: trimmed, at most `max` characters; `required` refuses an empty one. */
export function taskText(value: unknown, field: string, max: number, required = false): string {
  if (value === undefined || value === null) {
    if (required) throw new HttpError(400, t().invalidField(field));
    return '';
  }
  if (typeof value !== 'string') throw new HttpError(400, t().invalidField(field));
  const text = value.trim();
  if (required && !text) throw new HttpError(400, t().invalidField(field));
  if (text.length > max) throw new HttpError(400, t().taskTooLong(max));
  return text;
}

export function cardStatus(value: unknown): TaskCardStatus {
  if (typeof value === 'string' && (TASK_CARD_STATUSES as readonly string[]).includes(value)) return value as TaskCardStatus;
  throw new HttpError(400, t().invalidField('status'));
}

/** A thread of the task group named by the request (`null`: nobody); 400 when it is not one of its threads. */
export function threadOf(store: Store, groupId: string, value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !store.taskThreads(groupId).some((th) => th.id === value)) {
    throw new HttpError(400, t().invalidField(field));
  }
  return value;
}

/**
 * How many turns in a row the chat started by itself for its project messages (`ChatMessage.taskWake`): its
 * latest user messages that Relay sent so, back to one of the user's own (or one they sent from the board).
 * Other Relay-generated turns (`autoFix`, background job wakes, schedules/webhooks, lead-written openings)
 * are passed over so they can never reset the cap without a real human message.
 */
export function wakesInARow(messages: readonly ChatMessage[]): number {
  let n = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.author.kind !== 'user' || m.autoFix || m.eventSource === 'job' || m.scheduled || m.suggested) continue;
    if (!m.taskWake || 'byUser' in m.taskWake) break;
    n++;
  }
  return n;
}

/**
 * Whether the user stopped the chat's latest reply (and has written nothing since): its project messages then wait for
 * them. A reply cut off when Harness Relay stopped (`interrupted`) is not the user's Stop.
 */
export function stoppedLast(messages: readonly ChatMessage[]): boolean {
  const last = messages.findLast((m) => m.author.kind !== 'system');
  return last?.author.kind === 'agent' && last.status === 'aborted' && !last.interrupted;
}

/**
 * Cross-thread wake authority ceiling (`Orchestrator.wakeThread()`, `wake_permission_allowed` in `bend/projects.bend`):
 * an agent-originated wake (`!byUser`) is allowed only when the receiver's file permission is not strictly higher than
 * any unread named agent sender's permission (`read-only < edit < full`). A user-originated board message (`byUser`)
 * authorizes waking for messages at or before it, but NEVER authorizes unread named agent messages sent AFTER that
 * user message (`newerAgentPermissions`): a newer lower-permission agent message cannot piggyback on an earlier user
 * board message.
 */
export function wakePermissionCeiling(
  receiver: Permission,
  senderPermissions: readonly Permission[],
  byUser: boolean,
  newerAgentPermissions: readonly Permission[] = [],
): { allowed: boolean; lowestSender?: Permission } {
  const checked = byUser ? newerAgentPermissions : senderPermissions;
  let lowestSender: Permission | undefined;
  for (const p of checked) {
    if (lowestSender === undefined || permissionAbove(lowestSender, p)) lowestSender = p;
  }
  if (lowestSender === undefined) return { allowed: true };
  return { allowed: !permissionAbove(receiver, lowestSender), lowestSender };
}

/**
 * What `expect-reply="yes"` on a `<task-message>` does (`expect_reply_outcome` in `bend/projects.bend`):
 * ignored unless addressed to a specific other thread (`toNamedThread`); if recording the wait edge would close a
 * cycle in the open wait-for graph (`closesWaitLoop`), the message is delivered without opening a cyclic wait edge
 * and marked `replyCycle` so waking the recipient hands it back to the user (`task-reply-cycle`).
 */
export function expectReplyOutcome(toNamedThread: boolean, closesWaitLoop: boolean): 'ignored' | 'cycle' | 'open' {
  if (!toNamedThread) return 'ignored';
  return closesWaitLoop ? 'cycle' : 'open';
}

/**
 * Whether a cross-thread wake is blocked by a reply-wait cycle (`wake_reply_cycle_hands_back` in `bend/projects.bend`):
 * an agent-originated wake (`!byUser`) is handed back whenever any unread named message carries `replyCycle`, and a
 * newer agent `replyCycle` message sent after an unreceipted user board message cannot piggyback on `byUser`.
 */
export function wakeReplyCycleBlocked(byUser: boolean, hasReplyCycle: boolean, hasNewerAgentReplyCycle: boolean): boolean {
  return byUser ? hasNewerAgentReplyCycle : hasReplyCycle;
}

/** Whether a string is a valid `Permission` (`read-only | edit | full`). */
export function isPermission(v: unknown): v is Permission {
  return typeof v === 'string' && (PERMISSION_ORDER as readonly string[]).includes(v);
}

/**
 * Whether a task's project message is held until the user approves its sender's work (`TaskMessage.held`): in a
 * project whose tasks the user reviews (`TaskReview` `manual`), every message to another task or to every task;
 * never one to the user, which is theirs already, and never one from a discovery (requirements clarification) chat,
 * which never enters task-review (`holds_task_message` / `task_holds_message` in `bend/projects.bend`).
 */
export function holdsTaskMessage(review: TaskReview | undefined, toUser: boolean, discovery = false): boolean {
  return !discovery && review === 'manual' && !toUser;
}

/**
 * What a project task's run ending does (`Orchestrator.taskRunEnded()`), once nothing else started after it and the run
 * was not stopped: nothing for a discovery (requirements clarification) chat, while it is not settled, or when it is
 * handed back already; else, where the user reviews the tasks, a hand-back for their review (`task-review`); in auto
 * mode, if the task works in the project folder with unshared worktree changes and downstream held tasks wait on it,
 * a hand-back (`task-unshared`) so downstream tasks do not start on stale files; otherwise the tasks that wait for it
 * may start (`run_end_step` / `task_run_end_step` / `task_run_end_step_unshared` in `bend/projects.bend`).
 */
export function runEndStep(
  review: TaskReview | undefined,
  settled: boolean,
  handedBack: boolean,
  discovery = false,
  unsharedBlocksAuto = false,
): 'none' | 'review' | 'release' | 'unshared' {
  if (discovery || !settled || handedBack) return 'none';
  if (review === 'manual') return 'review';
  return unsharedBlocksAuto ? 'unshared' : 'release';
}

/**
 * Whether a project's task counts as finished for the tasks that depend on it: settled, and not handed back to the user
 * (in a project they review, until they approve it) (`task_finished` in `bend/projects.bend`).
 */
export function taskDone(settled: boolean, handedBack: boolean): boolean {
  return settled && !handedBack;
}

/**
 * Whether a lead-planned (or user-deferred) chat's first message goes out (`Orchestrator.openPlannedChat()`,
 * `releaseOpenings()`): when no task it depends on is unfinished, or the user starts it now (`opening_starts` in
 * `bend/projects.bend`).
 */
export function openingGoes(waitsForDepends: boolean, byUser: boolean): boolean {
  return byUser || !waitsForDepends;
}

/**
 * Whether a held opening attempts delivery during automatic `releaseOpenings()` (`opening_auto_starts` in
 * `bend/projects.bend`): user-initiated starts always proceed; automatic releases proceed only when all dependencies
 * are finished and either there is no recorded failure or `retryFailed` is explicitly requested (e.g. on server startup).
 */
export function openingAutoGoes(waitsForDepends: boolean, hasFailedError: boolean, retryFailed: boolean, byUser: boolean): boolean {
  if (byUser) return true;
  if (waitsForDepends) return false;
  return retryFailed || !hasFailedError;
}

/**
 * Whether a silent or stopped background job ending must re-check `taskRunEnded()` (`job_end_checks_task` in
 * `bend/projects.bend`): only when no team run is active, no other background jobs remain running for this chat,
 * and the job end did not itself wake the team.
 */
export function jobEndChecksTask(replying: boolean, remainingJobs: number, woke: boolean): boolean {
  return !replying && remainingJobs === 0 && !woke;
}

/**
 * Why an idle task is stalling downstream held tasks or unanswered `expect-reply` senders
 * (`task_stalled_blocker` / `task_stalled_with_replies` in `bend/projects.bend`), or undefined when nobody waits
 * on it, it is actively running/queued, it already surfaces via a user decision/hand-back, or it is itself held
 * waiting upstream.
 */
export function taskStallReason(o: {
  hasDependents: boolean;
  hasAwaitingReplies?: boolean;
  held: boolean;
  running: boolean;
  queued: boolean;
  needsUser: boolean;
  handedBack: boolean;
  runningJobs: number;
  lastReplyStatus?: 'streaming' | 'done' | 'error' | 'aborted';
  stoppedLast: boolean;
  heldByStop: boolean;
  hasAnyAgentReply: boolean;
}): TaskStallReason | undefined {
  const awaiting = Boolean(o.hasAwaitingReplies);
  if ((!o.hasDependents && !awaiting) || o.held || o.running || o.queued || o.needsUser || o.handedBack || o.runningJobs > 0)
    return undefined;
  if (o.lastReplyStatus === 'error') return 'error';
  if (o.lastReplyStatus === 'aborted' || o.stoppedLast || o.heldByStop) return 'stopped';
  if (!o.hasAnyAgentReply) return 'not-started';
  if (awaiting) return 'awaiting-reply';
  return undefined;
}

/** Whether moving a conversation to `to` (`null`: "Other") takes it into or out of a task group. */
export function changesTask(store: Store, convId: string, to: string | null): boolean {
  const from = store.familyGroupOf(convId);
  if (from === to) return false;
  return Boolean((from && store.getGroup(from)?.task) || (to && store.getGroup(to)?.task));
}

/**
 * Whether a reply's task block is applied (`applyTaskOps()`, `block_fate` in `bend/projects.bend`): only from a reply that
 * finished, taken as a block (not a stray, `splitTask()`) and within the blocks a reply may hold (shares aside); otherwise
 * it is said not applied, and its writer asked to write it again or told (`asksAgain()`, `stillUndone()`).
 */
export function blockApplied(finished: boolean, wellFormed: boolean, withinBlocks: boolean): boolean {
  return finished && wellFormed && withinBlocks;
}

/**
 * Whether a project message whose block is applied is sent (`applyTaskOps()`, `message_fate` in `bend/projects.bend`):
 * whole, when it has text, names a task of the project other than its own (or every task, or the user) and is within the
 * characters a message holds; otherwise refused whole, never cut.
 */
export function messageSent(hasText: boolean, addressed: boolean, withinChars: boolean): boolean {
  return hasText && addressed && withinChars;
}

/**
 * The blocks of a reply not sent or applied that its member is told of at its next turn (`still_undone` in
 * `bend/projects.bend`): once it was asked again in the same reply (`asked`) and that run finished (`repaired`), only
 * those it wrote then and were not done either (`again`), the first ones having been named to it; otherwise every one its
 * reply's own blocks had (`first`), a reply that did not finish among them, and those the run that asked wrote before it
 * failed (`again`, each not applied). So no block goes undone without its writer hearing why.
 */
export function stillUndone<T>(asked: boolean, repaired: boolean, first: readonly T[], again: readonly T[]): readonly T[] {
  return asked && repaired ? again : [...first, ...again];
}

/**
 * The lines of a reply's card that go when its writer, asked again for its blocks not done (`first`), answered [PASS] alone
 * (`passedAlone`): those of tags not taken as blocks (`malformed`), which it says it only mentioned. A block refused or not
 * applied for another reason keeps its line, whatever it answered.
 */
export function withdrawnOnPass<T extends TaskPartAction>(first: readonly T[], passedAlone: boolean): T[] {
  return passedAlone ? first.filter((a) => a.kind === 'unapplied' && a.reason === 'malformed') : [];
}

/**
 * What a block's line is about, as a later block writes it again: a message by whom it goes to, a card by its id (`new`:
 * one with none), a purpose, a share; `?` where that is not known (a task or a card the project lacks, an address or an id
 * not read).
 */
function blockKey(a: TaskPartAction): string {
  switch (a.kind) {
    case 'message':
      if (a.reason === 'unknown-thread' || a.reason === 'self') return 'message:?';
      return a.toUser ? 'message:user' : a.to !== undefined ? `message:${threadKey(a.to)}` : 'message:all';
    case 'unapplied':
      if (a.block === 'card') return a.id ? `card:${a.id}` : a.why === 'open' || a.why === 'no-id' ? 'card:?' : 'card:new';
      if (a.block !== 'message') return a.block;
      return a.toUser ? 'message:user' : a.to !== undefined ? `message:${threadKey(a.to)}` : a.why === 'open' ? 'message:?' : 'message:all';
    case 'card':
      if (a.skipped === 'unknown-card') return 'card:?';
      return a.op === 'updated' && a.id ? `card:${a.id}` : 'card:new';
    default:
      return a.kind;
  }
}

/**
 * The project blocks a task's replies for its project (`groupId`) did not send or apply (`isUndone()`) since the user last
 * approved its work (its review note `approved`, or its text, `isApprovedTaskNote()`), and that were not written again:
 * what approving its work goes on without, which its review note says, wherever the user approves it.
 *
 * A block not done stays counted until it is written again, and only a run told of it writes it again: the run asking
 * its reply for it again (from its card's `againFrom`), and its writer's next reply in the chat (told of it then, its
 * session holding the reply). A later reply, another member's, or a reply for another project never does; once its
 * writer's next reply is over, a block not written again stays counted. In a run told of it, a block writes again at most
 * one, of the same kind and about the same (`blockKey()`): a message to the same task (or to every task, or to the user),
 * a card by its id, a new card, the purpose, a share. One about what was not known (`?`: a task or a card the project
 * lacks, an address or an id not read) is written again by a done block of its kind about something named: never a
 * message to every task or to the user, which cannot tell it was the one meant. A run's own blocks never stand for one
 * another; written again and still not done, a block counts once. Where it cannot tell, it counts one more rather than
 * one less.
 */
export function outstandingBlocks(messages: readonly ChatMessage[], groupId: string): number {
  const from = messages.findLastIndex(
    (m) => m.author.kind === 'system' && m.parts.some((p) => p.type === 'text' && (p.approved || isApprovedTaskNote(p.text))),
  );
  // Those no run told of them is left to write again, and, for each member, those its next reply may.
  let kept = 0;
  const told = new Map<string, string[]>();
  for (const m of messages.slice(from + 1)) {
    if (m.author.kind !== 'agent') continue;
    const writer = m.author.agentId;
    // Its writer's last reply's blocks not done: this reply is the one told of them.
    const earlier = told.get(writer) ?? [];
    const part = m.parts.find((p) => p.type === 'task');
    const actions = part?.type === 'task' && part.groupId === groupId ? part.actions : [];
    const at = part?.type === 'task' ? Math.min(part.againFrom ?? actions.length, actions.length) : actions.length;
    const first = actions.slice(0, at);
    const again = actions.slice(at);
    writtenAgain(first, [earlier]);
    const own = first.filter(isUndone).map(blockKey);
    // The run asking it again: its reply's first blocks first, then what its writer's last reply left.
    writtenAgain(again, [own, earlier]);
    kept += earlier.length;
    told.set(writer, [...own, ...again.filter(isUndone).map(blockKey)]);
  }
  for (const left of told.values()) kept += left.length;
  return kept;
}

/**
 * Takes off `left` (lists searched in order, the last of each first) the blocks a run told of them writes again
 * (`outstandingBlocks()`): one for each block of `run`, about the same, or, done and about something named, one of its
 * kind about what was not known.
 */
function writtenAgain(run: readonly TaskPartAction[], left: readonly string[][]): void {
  const take = (key: string) => {
    for (const keys of left) {
      const i = keys.lastIndexOf(key);
      if (i >= 0) {
        keys.splice(i, 1);
        return true;
      }
    }
    return false;
  };
  for (const a of run) {
    const key = blockKey(a);
    if (take(key) || isUndone(a)) continue;
    // A task's name may hold a colon: the kind is what goes before the first.
    const colon = key.indexOf(':');
    if (colon > 0 && key.slice(colon + 1) !== '?' && key !== 'message:all' && key !== 'message:user') take(`${key.slice(0, colon)}:?`);
  }
}

/** The blocks of a reply's card that were not sent or applied (`TaskUndone`, `isUndone()`). */
export function undoneOf(actions: readonly TaskPartAction[]): TaskUndone[] {
  return actions.filter(isUndone);
}

/**
 * Whether a chat's team shares its work with its project's folder (`<task-share>`, `Orchestrator.shareWork()`): it works
 * in the project's folder (in a worktree of its own), and may write. Only then is a member told to put a longer result
 * in a shared file.
 */
export function sharesWithProject(
  store: Store,
  conv: Pick<Conversation, 'id' | 'settings' | 'taskRole'>,
  member?: Pick<AgentConfig, 'permission'>,
): boolean {
  return projectChatSharesWork(
    conv.taskRole === 'discovery',
    projectFolderOf(store, conv) !== undefined,
    effectiveMemberPermission(conv.settings.permission, member?.permission),
  );
}

/** How a message block not applied was addressed, as its line on the reply's card says it. */
function addressOf(to: string | undefined): { to?: string; toUser?: true } {
  if (to === undefined) return {};
  const target = messageTarget(to);
  return target === 'user' ? { toUser: true } : target === 'all' ? {} : { to };
}

/** A block not applied (`blockApplied()`): its line on the reply's card, with what it said, secrets blanked. */
function unapplied(op: TaskOp, reason: TaskBlockMiss, blank: (text: string) => { text: string; hidden: number }): TaskPartAction {
  if (op.kind === 'stray')
    return {
      kind: 'unapplied',
      block: op.block,
      reason,
      ...(op.why ? { why: op.why } : {}),
      ...addressOf(op.to),
      ...(op.id ? { id: op.id } : {}),
      text: '',
    };
  const blanked = blank(op.kind === 'card' ? op.title || op.id || '' : op.text);
  return {
    kind: 'unapplied',
    block: op.kind,
    reason,
    ...(op.kind === 'message' ? addressOf(op.to) : {}),
    ...(op.kind === 'card' && op.id ? { id: op.id } : {}),
    text: blanked.text,
    ...(blanked.hidden ? { hidden: blanked.hidden } : {}),
  };
}

/**
 * A block's line with every value it holds blanked, the task and the card its writer named too (`to`, `thread`, `id`,
 * kept as written when no such one is found, and a card's title when it has only its id): the line reaches the other
 * tasks too (`undoneLine()`), and their prompts. A value blanked already has nothing more to blank, and one the line holds
 * twice (a card's id as its title) counts once.
 */
function blankNamed(a: TaskPartAction, blank: (text: string) => { text: string; hidden: number }): TaskPartAction {
  const named = { ...a } as TaskPartAction &
    Partial<Record<'to' | 'thread' | 'id' | 'title' | 'notes' | 'text', string>> & { hidden?: number };
  let hidden = 0;
  const counted = new Set<string>();
  for (const key of ['to', 'thread', 'id', 'title', 'notes', 'text'] as const) {
    const value = named[key];
    if (typeof value !== 'string') continue;
    const blanked = blank(value);
    if (!blanked.hidden) continue;
    named[key] = blanked.text;
    if (!counted.has(value)) hidden += blanked.hidden;
    counted.add(value);
  }
  return hidden ? ({ ...named, hidden: (named.hidden ?? 0) + hidden } as TaskPartAction) : a;
}

/** Text as one line: its runs of white space one space, trimmed (as a card's title and notes and a purpose are kept). */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Server-only extraction of the latest real human user words from `messages` for cross-thread handoffs (P1 B4).
 * Strictly ignores agent replies and system-generated user turns (`autoFix`, `scheduled`, `suggested`, `job`, agent `taskWake`),
 * masks secrets via `redactKeyFormats` + `redactValues`, and bounds length to `TASK_LIMITS.handoffFieldChars`.
 * Agents can NEVER forge or supply this field (rejects N16).
 */
export function extractLatestUserWords(messages: readonly ChatMessage[], known: readonly string[] = []): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.author.kind !== 'user') continue;
    if (m.autoFix || m.scheduled || m.suggested || m.eventSource === 'job') continue;
    if (m.taskWake && !('byUser' in m.taskWake)) continue;
    const raw = m.parts
      .map((p) => (p.type === 'text' ? p.text : ''))
      .join('\n')
      .trim();
    if (!raw) continue;
    const masked = redactValues(redactKeyFormats(raw).text, known).text;
    const cleaned = masked.replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    return cleaned.length > TASK_LIMITS.handoffFieldChars ? `${cleaned.slice(0, TASK_LIMITS.handoffFieldChars - 1).trimEnd()}…` : cleaned;
  }
  return undefined;
}

/**
 * Applies a reply's task blocks for the thread `conv` of its task group: messages sent, cards made or changed, the
 * thread's purpose said. Returns what each block did, for the reply's card: every block has its line, done or not and
 * why; undefined when the conversation is not a thread of a task group (the blocks then stay in the text). A block is
 * applied only as `blockApplied()` says: none from a reply that did not finish (`finished`), no stray, none past
 * `TASK_LIMITS.blocksPerReply` (shares, which make one, aside); each such is said not applied (`unapplied`). Each block is
 * applied on its own: one that fails to be written is said not applied (`failed`), the others as they went. A share
 * applied is the orchestrator's (`Orchestrator.shareWork()`).
 */
export function applyTaskOps(
  store: Store,
  conv: Conversation,
  agent: AgentConfig,
  ops: readonly TaskOp[],
  now = Date.now(),
  known: readonly string[] = [],
  messageId?: string,
  finished = true,
  provenance?: { permission?: Permission; unattended?: string; refuseApprovals?: boolean },
  maxCards: number = TASK_LIMITS.cards,
): { groupId: string; name: string; actions: TaskPartAction[] } | undefined {
  const group = store.taskGroupOf(conv.id);
  if (!group) return undefined;
  const source = messageId ? { threadId: conv.id, messageId } : undefined;
  // What an agent writes for the other threads (to their prompts, maybe another maker's model, and the
  // board) with secrets blanked first: keys in their makers' formats, and the values this thread knows
  // are secret (`known`: its `.env` files, its run's environment, its folder's saved secrets). A password
  // made up for a test passes; `hidden` says how many were blanked.
  const blank = (text: string) => {
    const formats = redactKeyFormats(text);
    const values = redactValues(formats.text, known);
    return { text: values.text, hidden: formats.hidden + values.hidden };
  };
  const hiddenOf = (n: number) => (n ? { hidden: n } : {});
  const threads = store.taskThreads(group.id);
  const self = threads.find((th) => th.id === conv.id) ?? { id: conv.id, title: conv.title };
  const serverUserWords = extractLatestUserWords(conv.messages, known);
  // In a project whose tasks the user reviews, what a task tells the other tasks waits for the user to approve its work.
  // Discovery chats never enter task-review, so their messages are never held indefinitely.
  const held = holdsTaskMessage(group.task.review, false, conv.taskRole === 'discovery') ? { held: true as const } : {};
  // One block applied: what its line says. Each write is whole on its own (`Store`).
  const apply = (op: Exclude<TaskOp, { kind: 'share' } | { kind: 'stray' }>): TaskPartAction => {
    if (op.kind === 'message') {
      const blanked = blank(op.text);
      // Whole: one longer than a message holds is refused, never cut (`messageSent()`); as long as its writer wrote it
      // (a secret blanked may be longer or shorter than it was).
      const text = blanked.text;
      let totalHidden = blanked.hidden;
      let handoff: TaskMessageHandoff | undefined;
      if (op.handoff) {
        const cleanField = (v: string | undefined) => {
          if (!v) return undefined;
          const b = blank(v);
          totalHidden += b.hidden;
          const cleaned = oneLine(b.text).slice(0, TASK_LIMITS.handoffFieldChars);
          return cleaned || undefined;
        };
        const owner = cleanField(op.handoff.owner);
        const criteria = cleanField(op.handoff.criteria);
        const scope = cleanField(op.handoff.scope);
        const risks = cleanField(op.handoff.risks);
        const artifact = cleanField(op.handoff.artifact);
        if (owner || criteria || scope || risks || artifact) {
          // Agents can never set `artifactVerified`, `changedFiles`, or `userWords`: those come only from the server.
          handoff = {
            ...(owner ? { owner } : {}),
            ...(criteria ? { criteria } : {}),
            ...(scope ? { scope } : {}),
            ...(risks ? { risks } : {}),
            ...(artifact ? { artifact } : {}),
          };
        }
      }
      const hidden = hiddenOf(totalHidden);
      const target = messageTarget(op.to);
      const to =
        target === 'thread'
          ? findThread(
              threads.filter((th) => th.role !== 'discovery'),
              op.to!,
            )
          : undefined;
      const addressed = target !== 'thread' || (to !== undefined && to.id !== conv.id);
      const recipient =
        target === 'user'
          ? { toUser: true as const }
          : to
            ? { to: to.title }
            : op.to !== undefined && target === 'thread'
              ? { to: op.to }
              : {};
      const withinChars = op.text.length <= TASK_LIMITS.messageChars;
      if (!messageSent(Boolean(text), addressed, withinChars)) {
        const reason: TaskMessageRefusal = !text
          ? 'empty'
          : target === 'thread' && !to
            ? 'unknown-thread'
            : !addressed
              ? 'self'
              : 'too-long';
        return {
          kind: 'message',
          ...recipient,
          text,
          ...(handoff ? { handoff } : {}),
          status: 'skipped',
          reason,
          // Its length too when over, whatever refused it first: written again, it must fit as well.
          ...(withinChars ? {} : { chars: op.text.length }),
          ...hidden,
        };
      }
      // Held until the user approves this task's work, where they review the tasks; never one to the user.
      const hold = target === 'user' ? {} : held;
      const replyMode = op.expectReply
        ? expectReplyOutcome(
            Boolean(to && target === 'thread'),
            Boolean(to && closesLoop(store.openReplyWaitGraph(group.id, true), conv.id, to.id)),
          )
        : 'ignored';
      const expectReply = replyMode === 'open' ? { expectReply: true as const } : {};
      const replyCycle = replyMode === 'cycle' ? { replyCycle: true as const } : {};
      const storedHandoff = target === 'thread' && to && serverUserWords ? { ...(handoff ?? {}), userWords: serverUserWords } : handoff;
      store.addTaskMessage(
        group.id,
        {
          from: { threadId: conv.id, title: self.title, name: agent.name },
          fromPermission: provenance?.permission ?? effectiveMemberPermission(conv.settings.permission, agent.permission),
          ...(provenance?.unattended ? { fromUnattended: provenance.unattended } : {}),
          ...(provenance?.refuseApprovals ? { fromRefuseApprovals: true } : {}),
          ...(to ? { to: { threadId: to.id, title: to.title } } : {}),
          ...(target === 'user' ? { toUser: true as const } : {}),
          text,
          ...(storedHandoff ? { handoff: storedHandoff } : {}),
          ...expectReply,
          ...replyCycle,
          ...hold,
        },
        now,
      );
      return {
        kind: 'message',
        ...recipient,
        text,
        ...(handoff ? { handoff } : {}),
        status: 'sent',
        ...hidden,
        ...hold,
        ...expectReply,
        ...replyCycle,
      };
    }
    if (op.kind === 'purpose') {
      const blanked = blank(op.text);
      const text = blanked.text.replace(/\s+/g, ' ').trim();
      // Whole, as a message: one longer than a purpose holds, as written, is not applied, never cut.
      const written = oneLine(op.text).length;
      if (written > TASK_LIMITS.purposeChars)
        return { kind: 'purpose', text, skipped: 'too-long', chars: written, ...hiddenOf(blanked.hidden) };
      else if (!text) return { kind: 'purpose', text: '', skipped: 'empty' };
      else if (!store.setTaskPurpose(conv.id, text, 'agent')) return { kind: 'purpose', text, skipped: 'user' };
      else return { kind: 'purpose', text, ...hiddenOf(blanked.hidden) };
    }
    // A card: its thread as the block names it (this one by default for a new card).
    const blankedTitle = blank(op.title);
    const title = blankedTitle.text.replace(/\s+/g, ' ').trim();
    const blankedNotes = blank(op.notes ?? '');
    const notes = blankedNotes.text.replace(/\s+/g, ' ').trim();
    const hidden = (named: boolean) => hiddenOf((named ? blankedTitle.hidden : 0) + (notes ? blankedNotes.hidden : 0));
    // Whole, as a message: a title or notes longer, as written, than a card holds is not applied, never cut.
    const writtenTitle = oneLine(op.title).length;
    const writtenNotes = oneLine(op.notes ?? '').length;
    const long =
      writtenTitle > TASK_LIMITS.cardTitleChars
        ? ('title' as const)
        : writtenNotes > TASK_LIMITS.cardNotesChars
          ? ('notes' as const)
          : undefined;
    if (long) {
      return {
        kind: 'card',
        ...(op.id ? { id: op.id } : {}),
        title: title || op.id || '',
        op: op.id ? 'updated' : 'created',
        status: op.status ?? 'todo',
        skipped: 'too-long',
        field: long,
        chars: long === 'title' ? writtenTitle : writtenNotes,
        ...(long === 'notes' ? { notes } : {}),
        ...hidden(true),
      };
    }
    let threadId: string | null | undefined;
    if (op.thread !== undefined) {
      if (toNobody(op.thread)) threadId = null;
      else {
        const th = findThread(threads, op.thread);
        if (!th) {
          return {
            kind: 'card',
            ...(op.id ? { id: op.id } : {}),
            title: title || op.id || '',
            op: op.id ? 'updated' : 'created',
            status: op.status ?? 'todo',
            thread: op.thread,
            skipped: 'unknown-thread',
          };
        }
        threadId = th.id;
      }
    }
    const titleOf = (id: string | undefined) => (id ? threads.find((th) => th.id === id)?.title : undefined);
    if (op.id) {
      const card = store.taskCard(group.id, op.id);
      if (!card) {
        return {
          kind: 'card',
          id: op.id,
          title: title || op.id,
          op: 'updated',
          status: op.status ?? 'todo',
          skipped: 'unknown-card',
          ...hidden(Boolean(title)),
        };
      }
      // The user's notes stay: only the user changes them.
      const kept = Boolean(notes) && notesKept(card, 'agent');
      // Agent completion claims are strictly `self-reported`; agents can never forge `verified` or `approved`.
      const selfEvidence =
        op.status === 'done'
          ? {
              kind: 'self-reported' as const,
              ...(notes && !kept ? { summary: notes } : {}),
              verifiedAt: now,
              verifiedBy: `@${agent.name}`,
            }
          : undefined;
      const changed = store.updateTaskCard(
        group.id,
        card.id,
        {
          ...(title ? { title } : {}),
          ...(notes && !kept ? { notes } : {}),
          ...(op.status ? { status: op.status } : {}),
          ...(threadId !== undefined ? { threadId } : {}),
          ...(source ? { source } : {}),
          ...(selfEvidence ? { evidence: selfEvidence } : {}),
        },
        now,
        'agent',
        'agent',
      )!;
      const on = titleOf(changed.threadId);
      return {
        kind: 'card',
        id: changed.id,
        title: changed.title,
        op: 'updated',
        status: changed.status,
        ...(on ? { thread: on } : {}),
        ...(notes && !kept ? { notes } : {}),
        ...(kept ? { notesKept: true } : {}),
        ...hidden(Boolean(title)),
      };
    }
    if (!title) {
      return { kind: 'card', title: '', op: 'created', status: op.status ?? 'todo', skipped: 'empty' };
    }
    const status = op.status ?? 'todo';
    const made = store.addTaskCard(
      group.id,
      {
        title,
        ...(notes ? { notes } : {}),
        status,
        ...(threadId === undefined ? { threadId: conv.id } : threadId ? { threadId } : {}),
        ...(source ? { source } : {}),
        ...(status === 'done'
          ? {
              evidence: {
                kind: 'self-reported',
                ...(notes ? { summary: notes } : {}),
                verifiedAt: now,
                verifiedBy: `@${agent.name}`,
              },
            }
          : {}),
        author: { kind: 'agent', name: agent.name, threadId: conv.id },
      },
      now,
      maxCards,
    );
    if (!made) {
      return { kind: 'card', title, op: 'created', status: op.status ?? 'todo', skipped: 'full' };
    }
    const on = titleOf(made.threadId);
    return {
      kind: 'card',
      id: made.id,
      title: made.title,
      op: 'created',
      status: made.status,
      ...(on ? { thread: on } : {}),
      ...(notes ? { notes } : {}),
      ...hidden(true),
    };
  };
  const actions: TaskPartAction[] = [];
  let counted = 0;
  for (const op of ops) {
    // Shares make one share, and a stray is no block: neither counts against the blocks a reply may hold.
    const withinBlocks = op.kind === 'share' || op.kind === 'stray' || counted++ < TASK_LIMITS.blocksPerReply;
    if (!blockApplied(finished, op.kind !== 'stray', withinBlocks)) {
      actions.push(unapplied(op, !finished ? 'unfinished' : op.kind === 'stray' ? 'malformed' : 'too-many', blank));
      continue;
    }
    // A share is the orchestrator's (`Orchestrator.shareWork()`): it records and checks the chat's folder.
    if (op.kind === 'share' || op.kind === 'stray') continue;
    // A block Harness Relay failed to apply is said so alone: those before it were applied, and say so; those after it
    // are tried as well.
    try {
      actions.push(apply(op));
    } catch (err) {
      console.warn('[taskGroups] a project block was not applied:', (err as Error).message);
      actions.push(unapplied(op, 'failed', blank));
    }
  }
  // Every value on a line is blanked, the task and card its writer named too: a line reaches the other tasks.
  return { groupId: group.id, name: group.name, actions: actions.map((a) => blankNamed(a, blank)) };
}

/**
 * The project's folder a chat works in (docs/architecture.md, "Project folders"): its project's root, when that is
 * its working directory. Its team then never writes there: it works in its own worktree of it, which it shares.
 */
export function projectFolderOf(store: Store, conv: Pick<Conversation, 'id' | 'settings'>): string | undefined {
  const root = store.taskGroupOf(conv.id)?.task?.root;
  return root && conv.settings.cwd === root ? root : undefined;
}

/**
 * All folders of the project a chat works in (`root`, then `extraRoots`), when the chat works in the project's
 * primary folder (`conv.settings.cwd === root`). Empty otherwise.
 */
export function projectFoldersOf(store: Store, conv: Pick<Conversation, 'id' | 'settings'>): string[] {
  const task = store.taskGroupOf(conv.id)?.task;
  if (!task?.root || conv.settings.cwd !== task.root) return [];
  return projectRootsOf(task);
}

/** How a member's `seen` keeps the task group it heard last (`task:<group>:<digest>`) and the task's messages it took (`task-read:<group>:<seq>`). */
export const TASK_SEEN = 'task:';
export const TASK_READ_SEEN = 'task-read:';

/** What a member's turn is told of its task group (`TurnInfo.task`, `TurnInfo.taskMessages`), and the `seen` keys that record it. */
export interface TaskNow {
  task?: string;
  taskMessages?: string;
  /** Number of project messages delivered in this turn (for `<wake messages="N"/>`). */
  messageCount?: number;
  /** The member's `seen` without its older task keys, and with these. */
  keys: string[];
  /** The newest message given: the thread's agents took the task's messages up to it, once the turn ends well. */
  readSeq?: number;
  /** Snapshot to commit into `agent_task_views` once the turn succeeds (never on failure). */
  viewCommit?: { groupId: string; digest: string; view: TaskBoardView };
  /** Active sender threads whose delivered messages in this turn requested a reply (`expect-reply="yes"`) and remain unanswered. */
  expectingReplies?: { threadId: string; title: string }[];
}

/**
 * What a member of `conv` is told of its task group in this turn, given what its session last heard
 * (`seen`): the task as it is now when it changed since (or an incremental `<task_delta>` when the
 * session already saw an earlier digest and <= 10 board rows changed), and the task's messages for this
 * thread that came since it last took them (at most `TASK_LIMITS.messagesPerTurn`, the newest).
 */
export function taskNow(
  store: Store,
  conv: Conversation,
  seen: ReadonlySet<string>,
  member?: Pick<AgentConfig, 'permission'> & { id?: string },
  maxWakes?: number,
  techDepth?: TechDepth,
): TaskNow | undefined {
  const group = store.taskGroupOf(conv.id);
  const ours = [...seen].filter((k) => k.startsWith(TASK_SEEN) || k.startsWith(TASK_READ_SEEN));
  if (!group) {
    // Told once that it left: its keys go, so that a later task group starts afresh.
    return ours.some((k) => k.startsWith(TASK_SEEN)) ? { task: TASK_LEFT, keys: [] } : undefined;
  }
  const threads = store.taskThreads(group.id);
  const cards = store.taskCards(group.id);
  const self = threads.find((th) => th.id === conv.id) ?? { id: conv.id, title: conv.title };
  const root = group.task.root;
  const extraRoots = group.task.extraRoots;
  const inIt = projectFolderOf(store, conv) !== undefined;
  const folders = root
    ? {
        root,
        ...(extraRoots?.length ? { extraRoots } : {}),
        ...(inIt ? { inIt: true } : {}),
        ...(inIt && !sharesWithProject(store, conv, member) ? { readOnly: true } : {}),
      }
    : undefined;
  const ledgerBlock = renderProjectLedgerBlock(store.projectLedger(group.id));
  const linkedProjectsBlock = renderLinkedProjectsBlock(store.linkedProjectSummaries(group.id));
  const context = taskContext({
    name: group.name,
    goal: group.task.goal,
    self,
    threads,
    cards,
    ...(folders ? { folders } : {}),
    review: group.task.review,
    ...(ledgerBlock ? { ledgerBlock } : {}),
    ...(linkedProjectsBlock ? { linkedProjectsBlock } : {}),
    ...(maxWakes !== undefined ? { maxWakes } : {}),
    ...(techDepth ? { techDepth } : {}),
  });
  const digest = createHash('sha256').update(context).digest('hex').slice(0, 16);
  const key = `${TASK_SEEN}${group.id}:${digest}`;
  const goalDigest = createHash('sha256')
    .update(
      JSON.stringify({ name: group.name, goal: group.task.goal, folders, review: group.task.review, ledgerBlock, linkedProjectsBlock }),
    )
    .digest('hex')
    .slice(0, 16);
  const nextView: TaskBoardView = {
    goalDigest,
    cards: Object.fromEntries(
      cards.map((c) => [c.id, { status: c.status, title: c.title, ...(c.threadId ? { thread: c.threadId } : {}), v: c.updatedAt }]),
    ),
    threads: Object.fromEntries(
      threads.map((th) => [
        th.id,
        {
          title: th.title,
          ...(th.stalled ? { stalled: th.stalled } : {}),
          ...(th.finished ? { finished: true } : {}),
          ...(th.dependsOn?.length ? { dependsOn: [...th.dependsOn] } : {}),
        },
      ]),
    ),
    pendingForUser: store.hasPendingUserMessages(group.id) ? 1 : 0,
  };

  const readPrefix = `${TASK_READ_SEEN}${group.id}:`;
  const readKey = ours.find((k) => k.startsWith(readPrefix));
  const cursor = store.taskCursor(conv.id);
  // From where this member took them last, or (a new session, or new to this task) from when the thread joined.
  const after = readKey ? Math.max(Number(readKey.slice(readPrefix.length)) || 0, cursor.joined) : cursor.joined;
  const { messages, total } = store.taskMessagesFor(group.id, conv.id, after, TASK_LIMITS.messagesPerTurn);
  const fresh = !seen.has(key);
  if (!fresh && !messages.length) return undefined;

  let taskBlock: string | undefined;
  if (fresh) {
    taskBlock = context;
    if (member?.id) {
      const prev = store.agentTaskView(conv.id, member.id);
      if (prev && prev.groupId === group.id && seen.has(`${TASK_SEEN}${group.id}:${prev.digest}`)) {
        const diff = taskDelta(prev.view, nextView, conv.id, 10);
        if (diff !== 'full' && diff.length > 0) {
          taskBlock = taskDeltaSection(diff);
        }
      }
    }
  }

  const readSeq = messages.length ? messages[messages.length - 1]!.seq : after;
  const openSenders = store.openReplyExpectationsFor(group.id).get(conv.id) ?? [];
  const expectingSeen = new Set<string>();
  const expectingReplies: { threadId: string; title: string }[] = [];
  if (messages.length && openSenders.length) {
    // Include senders whose `expect-reply` arrived in this turn first, then any still-open earlier senders
    // (e.g. Alpha waiting on Beta after Gamma answered Beta's delegated request).
    for (const m of messages) {
      if (!m.expectReply || !m.from || m.to?.threadId !== conv.id) continue;
      const id = m.from.threadId;
      if (!openSenders.includes(id) || expectingSeen.has(id)) continue;
      const live = threads.find((th) => th.id === id);
      if (!live) continue;
      expectingSeen.add(id);
      expectingReplies.push({ threadId: id, title: live.title });
    }
    for (const id of openSenders) {
      if (expectingSeen.has(id)) continue;
      const live = threads.find((th) => th.id === id);
      if (!live) continue;
      expectingSeen.add(id);
      expectingReplies.push({ threadId: id, title: live.title });
    }
  }
  return {
    ...(taskBlock ? { task: taskBlock } : {}),
    ...(messages.length
      ? { taskMessages: taskMessagesSection(messages, total - messages.length), readSeq, messageCount: messages.length }
      : {}),
    ...(expectingReplies.length ? { expectingReplies } : {}),
    ...(fresh ? { viewCommit: { groupId: group.id, digest, view: nextView } } : {}),
    keys: [key, `${readPrefix}${readSeq}`],
  };
}
