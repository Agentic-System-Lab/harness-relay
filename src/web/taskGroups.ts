import { TASK_CARD_STATUSES, type ConversationGroup, type ConversationSummary, type TaskCard, type TaskCardStatus } from '../shared/types';
import { familyIds } from './sidebar';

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

/** The board's columns, in order, each with its cards in the order the server gave them. */
export function boardColumns(cards: readonly TaskCard[]): { status: TaskCardStatus; cards: TaskCard[] }[] {
  return TASK_CARD_STATUSES.map((status) => ({ status, cards: cards.filter((c) => c.status === status) }));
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

/** How many cards are done, of all, for the board's head ("3 / 7 done"). */
export function boardProgress(cards: readonly TaskCard[]): { done: number; total: number } {
  return { done: cards.filter((c) => c.status === 'done').length, total: cards.length };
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
