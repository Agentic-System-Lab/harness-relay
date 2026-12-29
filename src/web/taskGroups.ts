import { computeProjectProgress } from '../shared/projectProgress';
import {
  PROJECT_STARTS,
  TASK_CARD_STATUSES,
  type ConversationGroup,
  type ConversationSummary,
  type HandBackReason,
  type Lang,
  type ProjectProgressSummary,
  type ProjectProgressThreadInput,
  type ProjectStart,
  type TaskAutomation,
  type TaskBoard,
  type TaskCard,
  type TaskCardStatus,
  type TaskThread,
} from '../shared/types';
import type { Messages } from './i18n';
import type { ConvStatus } from './locales/zh-TW';
import { formatWhen, scheduleTrouble, shownZone } from './schedule';
import { familyIds } from './sidebar';
import { convStatus } from './util';

/*
 * Task groups in the page (docs/architecture.md, "Task groups"): what a move into or out of one warns
 * about, and the board's columns and threads. Pure, for the sidebar (`SidebarGroups.tsx`) and the board
 * (`TaskBoard.tsx`).
 */

/**
 * The project's folder a chat works in (docs/architecture.md, "Project folders"): its project's root, when that is
 * its working directory, as the sidebar's list and groups say (`undefined` until they have loaded). Its team then
 * works in its own worktree of it, which it shares with the project rather than applies.
 */
export function chatProjectFolder(
  conv: { id: string; settings: { cwd: string } } | undefined,
  conversations: readonly Pick<ConversationSummary, 'id' | 'groupId'>[] | undefined,
  groups: readonly ConversationGroup[] | undefined,
): string | undefined {
  if (!conv) return undefined;
  const groupId = conversations?.find((c) => c.id === conv.id)?.groupId;
  const root = groupId ? groups?.find((g) => g.id === groupId)?.task?.root : undefined;
  return root && conv.settings.cwd === root ? root : undefined;
}

/** A move that takes a chat into or out of a task group: what its warning says (`TaskMoveDialog`). */
export interface TaskMove {
  convId: string;
  /** Its title, and how many conversations move with it (its family of branches, itself included). */
  title: string;
  family: number;
  /** The group it goes to (`null`: "Other"). */
  to: string | null;
  /** The task group it leaves, and the one it joins (both for a move from one task group to another). */
  leaves?: ConversationGroup;
  joins?: ConversationGroup;
  /** Agents of its family are at work: what changes reaches them from their next turn. */
  running: boolean;
}

/**
 * What moving `convId` (and its family) to `to` changes in task groups: undefined when it neither leaves
 * nor joins one (a plain move, without a warning). `from`: the group it shows in now.
 */
export function taskMove(
  conversations: readonly ConversationSummary[],
  groups: readonly ConversationGroup[],
  convId: string,
  from: string | null,
  to: string | null,
): TaskMove | undefined {
  if (from === to) return undefined;
  const leaves = from ? groups.find((g) => g.id === from && g.task) : undefined;
  const joins = to ? groups.find((g) => g.id === to && g.task) : undefined;
  if (!leaves && !joins) return undefined;
  const ids = familyIds([...conversations], convId);
  const family = conversations.filter((c) => ids.includes(c.id));
  return {
    convId,
    title: conversations.find((c) => c.id === convId)?.title ?? '',
    family: Math.max(1, family.length),
    to,
    ...(leaves ? { leaves } : {}),
    ...(joins ? { joins } : {}),
    running: family.some((c) => c.running),
  };
}

/** A task's threads: the conversations of its group, the oldest first. */
export function taskThreads(conversations: readonly ConversationSummary[], groupId: string): ConversationSummary[] {
  return conversations.filter((c) => c.groupId === groupId).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

/**
 * What a thread waits for the user to do: an approval, a team to confirm, a question, a tracked goal held up,
 * a team Harness Relay stopped at one of its limits and handed back.
 */
export type TaskDecision = Extract<ConvStatus, 'waiting' | 'confirm' | 'answer' | 'blocked' | 'handoff' | 'handback'>;

/** The decision a thread waits for, as its row and the sidebar say it (`convStatus()`), or none. */
export function taskDecision(status: ConvStatus | undefined): TaskDecision | undefined {
  return status === 'waiting' ||
    status === 'confirm' ||
    status === 'answer' ||
    status === 'blocked' ||
    status === 'handoff' ||
    status === 'handback'
    ? status
    : undefined;
}

/** Whether a project's task waits for the user's review of its finished work (`HandBackReason` `task-review`). */
export function awaitsReview(conv: Pick<ConversationSummary, 'handedBack' | 'handBackReason' | 'running'>): boolean {
  return Boolean(conv.handedBack && !conv.running && conv.handBackReason === 'task-review');
}

/** Whether a project's task waits for its unshared worktree changes to be shared (`HandBackReason` `task-unshared`). */
export function awaitsShare(conv: Pick<ConversationSummary, 'handedBack' | 'handBackReason' | 'running'>): boolean {
  return Boolean(conv.handedBack && !conv.running && conv.handBackReason === 'task-unshared');
}

/** Why a task with a held opening (`TaskThread.held`) has not started yet, as its row says it. */
export type HeldStatus = {
  kind: 'failed' | 'review' | 'unshared' | 'stalled' | 'waiting' | 'ready';
  /** For `review`: tasks waiting for review; `unshared`: waiting to share; `stalled`: stalled blockers; `waiting`: unfinished deps. */
  titles: string[];
  /** Kept for compatibility with `kind === 'review'`. */
  review: boolean;
  /** For `failed`: why the last opening delivery attempt failed. */
  error?: string;
};

/**
 * What a task that waits to start (`TaskThread.held`) waits for, as its row says it:
 * - `failed`: all deps finished (or user retried) but delivering the opening failed (`openingError`).
 * - `review`: at least one unfinished dependency waits for the user's review (`task-review`).
 * - `unshared`: at least one unfinished dependency finished with unshared worktree changes (`task-unshared`).
 * - `stalled`: at least one unfinished dependency is idle in a stalled state (`error` / `stopped` / `not-started`).
 * - `waiting`: unfinished dependencies are running or waiting further upstream.
 * - `ready`: all dependencies are already finished (never renders an empty title list).
 * Undefined when it does not wait.
 */
export function heldBy(
  thread: Pick<TaskThread, 'held' | 'dependsOn' | 'waitsFor' | 'openingError'> | undefined,
  tasks: readonly Pick<ConversationSummary, 'id' | 'title' | 'handedBack' | 'handBackReason' | 'running'>[],
  boardThreads: readonly Pick<TaskThread, 'id' | 'stalled'>[] = [],
): HeldStatus | undefined {
  if (!thread?.held) return undefined;
  if (thread.openingError) return { kind: 'failed', review: false, titles: [], error: thread.openingError };
  const deps = (thread.waitsFor ?? thread.dependsOn ?? []).flatMap((id) => tasks.find((task) => task.id === id) ?? []);
  const reviewing = deps.filter(awaitsReview);
  if (reviewing.length) return { kind: 'review', review: true, titles: reviewing.map((task) => task.title) };
  const unshared = deps.filter(awaitsShare);
  if (unshared.length) return { kind: 'unshared', review: false, titles: unshared.map((task) => task.title) };
  const stalledIds = new Set(boardThreads.filter((th) => th.stalled).map((th) => th.id));
  const stalled = deps.filter((task) => stalledIds.has(task.id));
  if (stalled.length) return { kind: 'stalled', review: false, titles: stalled.map((task) => task.title) };
  if (deps.length) return { kind: 'waiting', review: false, titles: deps.map((task) => task.title) };
  return { kind: 'ready', review: false, titles: [] };
}

/**
 * Whether a thread's row offers to read its waiting project messages now: idle, with nothing queued, and no
 * decision of the user's outstanding but a team handed back at a limit, which reading them goes on from (the
 * user starting it, as Let the team continue would).
 */
export function offersReadNow(
  conv: Pick<ConversationSummary, 'running' | 'hasQueuedMessages'>,
  waiting: number,
  decision: TaskDecision | undefined,
): boolean {
  return waiting > 0 && !conv.running && !conv.hasQueuedMessages && (!decision || decision === 'handback');
}

/**
 * Whether a thread's work is over, as its row and its box on the map say it: cards are assigned to it and every
 * one is done, its last turn did not fail, and it is not at work, has nothing queued and waits for no decision of
 * the user's. The project messages still waiting for it then wait for its next turn (or Read pending messages now),
 * not for work it is behind on, so they are told quietly (`waitingLater`) rather than as something to act on
 * (`waiting`). A failed last turn, seen or not, keeps them as they were: its work may not be over.
 */
export function taskFinished(
  conv: Pick<ConversationSummary, 'running' | 'hasQueuedMessages' | 'lastStatus'>,
  cards: readonly Pick<TaskCard, 'status'>[],
  decision: TaskDecision | undefined,
): boolean {
  return (
    cards.length > 0 &&
    cards.every((card) => card.status === 'done') &&
    !conv.running &&
    !conv.hasQueuedMessages &&
    conv.lastStatus !== 'error' &&
    !decision
  );
}

/**
 * Whether a project task's chat offers to read its pending project messages directly on its active
 * `task-wakes`, `task-permission`, or `task-reply-cycle` hand-back note: idle, connected, with a team, folder not held,
 * nothing queued and no other user decision waiting (matching the server's `readTaskMessages()` gate).
 */
export function offersChatReadNow(o: {
  inProject: boolean;
  connected: boolean;
  hasTeam: boolean;
  running: boolean;
  commandRunning: boolean;
  held: boolean;
  queued: boolean;
  paused: boolean;
  awaitingConfirm: boolean;
  waitingApproval: boolean;
  blocked: boolean;
  reason: HandBackReason | undefined;
}): boolean {
  return (
    (o.reason === 'task-wakes' || o.reason === 'task-permission' || o.reason === 'task-reply-cycle') &&
    o.inProject &&
    o.connected &&
    o.hasTeam &&
    !o.running &&
    !o.commandRunning &&
    !o.held &&
    !o.queued &&
    !o.paused &&
    !o.awaitingConfirm &&
    !o.waitingApproval &&
    !o.blocked
  );
}

/** The threads that wait for the user's decision, in the threads' order: listed first in the board's For me to handle. */
export function decisionThreads(threads: readonly ConversationSummary[]): { conv: ConversationSummary; status: TaskDecision }[] {
  return threads.flatMap((conv) => {
    const status = taskDecision(convStatus(conv, undefined));
    return status ? [{ conv, status }] : [];
  });
}

export const CARD_SORTS = ['board', 'updated', 'created', 'title'] as const;
export type CardSort = (typeof CARD_SORTS)[number];

/** Filter and sort each column independently. Equal sort keys retain the board's original order. */
export function boardColumns(
  cards: readonly TaskCard[],
  view?: {
    query: string;
    sort: CardSort;
    editing?: ReadonlyMap<string, TaskCardStatus>;
    lang: Lang;
    threads: readonly ConversationSummary[];
    titleOf: (threadId: string | undefined) => string | undefined;
  },
): { status: TaskCardStatus; cards: TaskCard[]; total: number }[] {
  const phrase = view?.query.trim().toLocaleLowerCase(view.lang);
  const teams = new Map(view?.threads.map((thread) => [thread.id, thread.agents]));
  const collator = view?.sort === 'title' ? new Intl.Collator(view.lang, { numeric: true, sensitivity: 'base' }) : undefined;
  return TASK_CARD_STATUSES.map((status) => {
    const all = cards.filter((card) => (view?.editing?.get(card.id) ?? card.status) === status);
    const shown =
      view && phrase
        ? all.filter((card) => {
            if (view.editing?.has(card.id)) return true;
            const agents = card.threadId ? teams.get(card.threadId) : undefined;
            return [
              card.title,
              card.notes,
              view.titleOf(card.threadId),
              card.author.kind === 'agent' ? `@${card.author.name}` : undefined,
              ...(agents?.map((agent) => `@${agent.name}`) ?? []),
            ].some((field) => field?.toLocaleLowerCase(view.lang).includes(phrase));
          })
        : all;
    if (collator) shown.sort((left, right) => collator.compare(left.title, right.title));
    if (view?.sort === 'updated') shown.sort((left, right) => right.updatedAt - left.updatedAt);
    if (view?.sort === 'created') shown.sort((left, right) => right.createdAt - left.createdAt);
    return { status, cards: shown, total: all.length };
  });
}

/**
 * How many cards a board column shows before the rest scroll inside it (design §10.8): two and a half on a
 * desktop (`DESKTOP`), one and a half on phones and tablets; the half card says there are more.
 */
export const COLUMN_CARDS = { desktop: 2.5, other: 1.5 } as const;

/** A desktop, for the board's columns: a mouse that hovers, and wider than where the sidebar becomes a drawer (820). */
export const DESKTOP = '(hover: hover) and (pointer: fine) and (min-width: 821px)';

/**
 * The height a column's cards show before the rest scroll: down to the middle of the card shown in half, from
 * each card's top and height in the list. Undefined when they all fit.
 */
export function columnCardsHeight(cards: readonly { top: number; height: number }[], visible: number): number | undefined {
  const whole = Math.floor(visible);
  const half = cards[whole];
  if (!half) return undefined;
  return Math.ceil(half.top + half.height * (visible - whole));
}

/**
 * The one height every column's cards show before the rest scroll: the lowest of the columns' own
 * (`columnCardsHeight()`), so that the columns that scroll end on one line and none shows more than its
 * share. Undefined when no column has more cards than that.
 */
export function boardCardsHeight(columns: readonly (readonly { top: number; height: number }[])[], visible: number): number | undefined {
  const heights = columns.map((cards) => columnCardsHeight(cards, visible)).filter((h): h is number => h !== undefined);
  return heights.length ? Math.min(...heights) : undefined;
}

/** Project-wide card counts, independently of what is visible on the board. */
export function boardProgress(cards: readonly TaskCard[]) {
  const counts: Record<TaskCardStatus, number> = { todo: 0, doing: 0, blocked: 0, done: 0 };
  for (const card of cards) counts[card.status]++;
  return { counts, total: cards.length };
}

/**
 * Hierarchical project progress for the board overview (`TaskBoard.tsx`): merges the board snapshot's server
 * thread state (`held`, `stalled`, `finished`, `role`) with live sidebar `ConversationSummary` state so newly
 * created, running, waiting, or awaiting-review tasks are reflected immediately without false 100%.
 */
export function projectProgress(
  board: Pick<TaskBoard, 'threads' | 'cards' | 'plan' | 'adjustmentPlan'>,
  threads: readonly ConversationSummary[],
): ProjectProgressSummary {
  const convById = new Map(threads.map((c) => [c.id, c]));
  const boardById = new Map(board.threads.map((th) => [th.id, th]));
  const seenIds = new Set<string>();
  const inputs: ProjectProgressThreadInput[] = [];
  const add = (id: string) => {
    if (seenIds.has(id)) return;
    seenIds.add(id);
    const th = boardById.get(id);
    const conv = convById.get(id);
    const isDiscovery = (th?.role ?? conv?.taskRole) === 'discovery';
    const status = conv ? convStatus(conv, undefined) : undefined;
    inputs.push({
      id,
      isDiscovery,
      held: Boolean(th?.held),
      openingError: Boolean(th?.openingError),
      stalled: Boolean(th?.stalled),
      ...(th?.finished !== undefined ? { finished: th.finished } : {}),
      running: Boolean(conv?.running),
      hasQueuedMessages: Boolean(conv?.hasQueuedMessages),
      hasDecision: Boolean(taskDecision(status)),
      ...(conv?.lastStatus ? { lastStatus: conv.lastStatus } : {}),
    });
  };
  for (const th of board.threads) add(th.id);
  for (const conv of threads) add(conv.id);
  return computeProjectProgress({
    threads: inputs,
    cards: board.cards,
    planState: board.plan?.state,
    adjustmentState: board.adjustmentPlan?.state,
  });
}

/** Attention order for cards assigned to one task: blocked and in-progress surface ahead of todo and done. */
const CARD_ATTENTION_ORDER: Record<TaskCardStatus, number> = { blocked: 0, doing: 1, todo: 2, done: 3 };

/**
 * Cards assigned to each task (`card.threadId`), ordered so blocked and in-progress cards surface first
 * while preserving the board's original order within the same status. Unassigned cards are omitted.
 */
export function cardsByThread(cards: readonly TaskCard[]): Map<string, TaskCard[]> {
  const grouped = new Map<string, TaskCard[]>();
  for (const card of cards) {
    if (!card.threadId) continue;
    let list = grouped.get(card.threadId);
    if (!list) grouped.set(card.threadId, (list = []));
    list.push(card);
  }
  for (const list of grouped.values()) {
    list.sort((a, b) => CARD_ATTENTION_ORDER[a.status] - CARD_ATTENTION_ORDER[b.status]);
  }
  return grouped;
}

/**
 * How many cards to preview before collapsing the rest: never collapses a single remaining item into "+1"
 * (when `total <= max`, shows all; otherwise shows `max - 1` so the overflow count is at least 2).
 */
export function previewCardCount(total: number, max: number): number {
  return total <= max ? total : Math.max(1, max - 1);
}

/**
 * Which start options `TaskGroupDialog` offers: converting a group that already contains conversations
 * never auto-starts or opens a fresh blank clarification chat without reviewing existing chats
 * (`review` and `manual` only); a new project or an empty group offers all four (`PROJECT_STARTS`).
 */
export function projectStartOptions(hasExistingChats: boolean): readonly ProjectStart[] {
  return hasExistingChats ? (['review', 'manual'] as const) : PROJECT_STARTS;
}

/** Normalizes a selected project start mode against whether the group already contains conversations. */
export function normalizeProjectStart(start: ProjectStart, hasExistingChats: boolean): ProjectStart {
  return hasExistingChats && (start === 'auto' || start === 'clarify') ? 'review' : start;
}

/** The name of the task group a conversation is a thread of (the sidebar's list says its group); undefined when none. */
export function taskGroupName(
  conversations: readonly ConversationSummary[],
  groups: readonly ConversationGroup[],
  convId: string,
): string | undefined {
  const groupId = conversations.find((c) => c.id === convId)?.groupId;
  return groupId ? groups.find((g) => g.id === groupId && g.task)?.name : undefined;
}

/** Concise status label for a project overview automation card: problem, next run, listening/manual, finished, or paused. */
export function taskAutomationState(item: TaskAutomation, t: Messages, lang: string): string {
  if (item.watchError && item.enabled) return t.schedule.sidebar.watchError;
  if (scheduleTrouble(item) && item.lastResult && item.lastResult !== 'sent' && item.lastResult !== 'queued') {
    return t.schedule.sidebar.problem(t.schedule.results[item.lastResult]);
  }
  if (item.repeat.kind === 'manual') return item.enabled ? t.schedule.manualState : t.schedule.paused;
  if (item.repeat.kind === 'event') return item.enabled ? t.taskGroup.automationActive : t.schedule.paused;
  if (item.enabled && item.nextRunAt !== undefined) {
    return t.schedule.next(formatWhen(item.nextRunAt, lang, shownZone(item)));
  }
  if (item.repeat.kind === 'once' && item.lastRunAt !== undefined && item.lastRunAt >= item.repeat.at) {
    return t.schedule.finished;
  }
  return t.schedule.paused;
}

/**
 * What New project does first with the group an earlier try made (`NewProjectDraft.made`): makes one when none was
 * made, renames the one made to the name now typed when it changed since, else keeps it as it is.
 */
export function projectGroupStep(made: { id: string; name: string } | undefined, name: string): 'create' | 'rename' | 'keep' {
  if (!made) return 'create';
  return made.name === name ? 'keep' : 'rename';
}

/**
 * Whether a failed New project try forgets the group it made, so that the next makes another: only when that group
 * is gone (404 with no code, deleted meanwhile); never when the folder it asked to create was not created
 * (`cwd-missing`, the user said no), which the next try asks about again with the same group.
 */
export function forgetsMadeGroup(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown } | null;
  return e?.status === 404 && e.code === undefined;
}

/** Maximum number of visible lines for a project's goal on the project page before folding behind "Show full goal". */
export const PROJECT_GOAL_FOLD_LINES = 5;

/**
 * Whether a rendered project goal exceeds `maxLines` lines (with a small subpixel rounding tolerance
 * so an exact 5-line goal stays unfolded).
 */
export function projectGoalExceedsLines(scrollHeight: number, lineHeight: number, maxLines = PROJECT_GOAL_FOLD_LINES): boolean {
  if (!(scrollHeight > 0 && lineHeight > 0 && maxLines > 0)) return false;
  const limit = lineHeight * maxLines;
  const tolerance = Math.max(2, lineHeight * 0.25);
  return scrollHeight > limit + tolerance;
}

/** Whether the project goal on the project page is currently folded (`bend/projects.bend`: `project_goal_folds`). */
export function projectGoalFolds(hasGoal: boolean, overflows: boolean, opened: boolean): boolean {
  return hasGoal && overflows && !opened;
}

/** Whether the project goal shows its "Show full goal" / "Show less" toggle (`bend/projects.bend`: `project_goal_shows_toggle`). */
export function projectGoalShowsToggle(hasGoal: boolean, overflows: boolean): boolean {
  return hasGoal && overflows;
}

/**
 * Vertical scroll alignment when jumping to the Project adjustments panel (`#<id>-adjustments`):
 * center the panel in the visible scrollport whenever it fits across phone, tablet, and desktop,
 * and fall back to `'start'` only when the panel itself is taller than the available scrollport
 * (or dimensions are non-positive) so its heading and primary controls are never clipped above the top edge.
 * Mirrors `adjustment_jump_align` in `bend/projects.bend`.
 */
export function adjustmentJumpAlign(panelHeight: number, viewHeight: number): 'center' | 'start' {
  return panelHeight > 0 && viewHeight > 0 && panelHeight <= viewHeight ? 'center' : 'start';
}

/**
 * Whether an initial adjustments-route jump should keep re-centering the panel on async layout shifts
 * (`ResizeObserver`): only while the panel stays visible and the user has not yet scrolled, touched,
 * clicked, or pressed a key. Mirrors `adjustment_jump_follows_resize` in `bend/projects.bend`.
 */
export function adjustmentJumpFollowsResize(panelHidden: boolean, userInteracted: boolean): boolean {
  return !panelHidden && !userInteracted;
}

/**
 * Whether `PendingProjectMessages` shows every pending `to-user` message instead of the first `previewCount`:
 * true when the user clicked Show more, or when a deep-linked `targetSeq` sits beyond the preview slice so
 * jumping from the notification inbox always reveals and highlights the targeted item.
 * Mirrors `pending_messages_expanded` in `bend/projects.bend`.
 */
export function pendingMessagesExpanded(
  messages: readonly { seq: number }[],
  targetSeq: number | undefined,
  userExpanded: boolean,
  previewCount = 3,
): boolean {
  if (userExpanded) return true;
  if (targetSeq === undefined) return false;
  const idx = messages.findIndex((m) => m.seq === targetSeq);
  return idx >= previewCount;
}
