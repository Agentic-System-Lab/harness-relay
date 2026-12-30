// Pure shared logic for sidebar pinning (conversations, groups, projects) and drag-and-drop / menu reordering.
// Every state-machine & scope-isolation gate here mirrors `bend/features.bend` and is exhaustively cross-checked
// in `test/bend-verify.test.ts`.

import type {
  PinnedItemKind,
  PinnedItemRef,
  SidebarDragKind,
  SidebarDropEdge,
  SidebarDropOutcome,
  SidebarDropZone,
  SidebarPinEffect,
  SidebarStepDirection,
} from './types';

/** Canonical string key for a pinned item (`conversation:<id>` or `group:<id>`). */
export function pinnedRefKey(ref: PinnedItemRef): string {
  return `${ref.kind}:${ref.id}`;
}

/** Parses a canonical pinned key produced by `pinnedRefKey()`, returning undefined when malformed. */
export function parsePinnedRefKey(key: string): PinnedItemRef | undefined {
  const sep = key.indexOf(':');
  if (sep <= 0) return undefined;
  const kind = key.slice(0, sep);
  const id = key.slice(sep + 1);
  if ((kind !== 'conversation' && kind !== 'group') || !id) return undefined;
  return { kind: kind as PinnedItemKind, id };
}

/**
 * Effect of toggling pin on an item (`bend/features.bend`: `sidebar_pin_effect`):
 * - Pinning an already-pinned item is a no-op (keeps its `pinnedAt` and `pinPosition`).
 * - Pinning an unpinned item prepends it to the top of Pinned.
 * - Unpinning a pinned item clears both `pinnedAt` and `pinPosition`; unpinning an unpinned item is a no-op.
 */
export function sidebarPinEffect(alreadyPinned: boolean, pinOn: boolean): SidebarPinEffect {
  if (pinOn) return alreadyPinned ? 'noop' : 'prepend-top';
  return alreadyPinned ? 'clear' : 'noop';
}

/**
 * Whether an id in a reorder payload is accepted (`bend/features.bend`: `sidebar_reorder_accepts_item`):
 * strictly rejects any id outside the target scope (e.g. unpinned item, wrong group kind, chat in another group)
 * and any duplicate id.
 */
export function sidebarReorderAcceptsItem(inTargetScope: boolean, alreadySeen: boolean): boolean {
  return inTargetScope && !alreadySeen;
}

/**
 * Whether moving a conversation family resets its manual `sort_order` (`bend/features.bend`: `sidebar_move_resets_sort_order`):
 * only when moving to a different group, so it lands cleanly at the top of its destination without colliding
 * with unrelated positions.
 */
export function sidebarMoveResetsSortOrder(changedGroup: boolean): boolean {
  return changedGroup;
}

/**
 * Whether a keyboard/touch step-move button (`Move up` / `Move down`) is offered for an item at `index`
 * in a list of `length` items (`bend/features.bend`: `sidebar_can_step_move`).
 * A single-item list (length <= 1) never offers either direction.
 */
export function sidebarCanStepMove(index: number, length: number, direction: SidebarStepDirection): boolean {
  if (index < 0 || index >= length || length <= 1) return false;
  return direction === 'up' ? index > 0 : index < length - 1;
}

/**
 * Resolves what a sidebar drag-and-drop gesture should do (`bend/features.bend`: `sidebar_drop_action`):
 * - `project` drags ONLY reorder inside `projects` (ignored everywhere else).
 * - `group` drags ONLY reorder inside `groups` (ignored everywhere else).
 * - `pinned-group` drags ONLY reorder inside `pinned` (ignored everywhere else).
 * - `pinned-conv` drags reorder inside `pinned`, or move groups outside `pinned` (confirming across project boundaries).
 * - `conversation` drags NEVER drop into `pinned`; within the same section they reorder conversations without confirmation;
 *   across sections they move groups, requiring confirmation whenever a project is entered or left.
 */
export function sidebarDropAction(
  dragKind: SidebarDragKind,
  targetZone: SidebarDropZone,
  sameSection: boolean,
  involvesProject: boolean,
): SidebarDropOutcome {
  if (dragKind === 'project') return targetZone === 'projects' ? 'reorder-projects' : 'ignore';
  if (dragKind === 'group') return targetZone === 'groups' ? 'reorder-groups' : 'ignore';
  if (dragKind === 'pinned-group') return targetZone === 'pinned' ? 'reorder-pinned' : 'ignore';
  if (dragKind === 'pinned-conv') {
    if (targetZone === 'pinned') return 'reorder-pinned';
    if (sameSection) return 'ignore';
    return involvesProject ? 'confirm-project-move' : 'move-group';
  }
  // dragKind === 'conversation'
  if (targetZone === 'pinned') return 'ignore';
  if (sameSection) return 'reorder-conversations';
  return involvesProject ? 'confirm-project-move' : 'move-group';
}

/**
 * Applies a requested order to `currentIds` via in-place slot permutation:
 * - Only ids currently in `currentIds` are accepted (never adds unknown/out-of-scope items).
 * - Duplicate ids in `requestedIds` are ignored after their first occurrence.
 * - Any id present in `currentIds` but omitted from `requestedIds` (e.g. created concurrently in another tab)
 *   stays in its existing slot while the mentioned items are permuted across their slots.
 */
export function applyReorder(currentIds: readonly string[], requestedIds: readonly string[]): string[] {
  const present = new Set(currentIds);
  const seen = new Set<string>();
  const accepted: string[] = [];
  for (const id of requestedIds) {
    if (sidebarReorderAcceptsItem(present.has(id), seen.has(id))) {
      seen.add(id);
      accepted.push(id);
    }
  }
  if (accepted.length <= 1) return [...currentIds];
  let cursor = 0;
  return currentIds.map((id) => (seen.has(id) ? accepted[cursor++]! : id));
}

/**
 * Computes the new list order after dragging `draggedId` before or after `targetId`.
 * Returns `undefined` if either id is missing, they are the same, or the resulting order is unchanged.
 */
export function reorderByDrop(ids: readonly string[], draggedId: string, targetId: string, edge: SidebarDropEdge): string[] | undefined {
  if (draggedId === targetId) return undefined;
  const fromIdx = ids.indexOf(draggedId);
  const targetIdx = ids.indexOf(targetId);
  if (fromIdx < 0 || targetIdx < 0) return undefined;
  const without = ids.filter((id) => id !== draggedId);
  const insertBase = without.indexOf(targetId);
  const insertAt = edge === 'before' ? insertBase : insertBase + 1;
  const next = [...without.slice(0, insertAt), draggedId, ...without.slice(insertAt)];
  if (next.every((id, i) => id === ids[i])) return undefined;
  return next;
}

/**
 * Moves `id` one slot up or down in `ids`, returning `undefined` when out of bounds or unchanged.
 */
export function stepReorder(ids: readonly string[], id: string, direction: SidebarStepDirection): string[] | undefined {
  const idx = ids.indexOf(id);
  if (!sidebarCanStepMove(idx, ids.length, direction)) return undefined;
  const swapWith = direction === 'up' ? idx - 1 : idx + 1;
  const next = [...ids];
  next[idx] = ids[swapWith]!;
  next[swapWith] = ids[idx]!;
  return next;
}

export interface PinnedSortable {
  kind: PinnedItemKind;
  id: string;
  pinnedAt: number;
  pinPosition?: number;
}

/**
 * Total order comparator for items in the sidebar's Pinned section:
 * 1. Explicit `pinPosition` ascending when present (lower comes first; items with an explicit position
 *    come before legacy items lacking one).
 * 2. `pinnedAt` descending (most recently pinned first).
 * 3. Deterministic tie-breaker on `kind` then `id`.
 */
export function comparePinnedEntries(a: PinnedSortable, b: PinnedSortable): number {
  const aHas = a.pinPosition !== undefined;
  const bHas = b.pinPosition !== undefined;
  if (aHas && bHas && a.pinPosition !== b.pinPosition) return a.pinPosition! - b.pinPosition!;
  if (aHas !== bHas) return aHas ? -1 : 1;
  if (a.pinnedAt !== b.pinnedAt) return b.pinnedAt - a.pinnedAt;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export interface FamilySortable {
  key: string;
  sortOrder?: number;
  latestUpdatedAt: number;
}

/**
 * Total order comparator for top-level conversation families within a sidebar section (group, project, or Chats):
 * 1. Unordered (freshly created or newly moved) families (`sortOrder === undefined`) appear FIRST, newest activity first,
 *    so new chats are always immediately visible at the top.
 * 2. Manually ordered families (`sortOrder !== undefined`) follow in `sortOrder` ascending order.
 * 3. Deterministic tie-breaker on `latestUpdatedAt` descending then `key` ascending.
 */
export function compareConversationFamilies(a: FamilySortable, b: FamilySortable): number {
  const aOrdered = a.sortOrder !== undefined;
  const bOrdered = b.sortOrder !== undefined;
  if (aOrdered !== bOrdered) return aOrdered ? 1 : -1;
  if (aOrdered && bOrdered && a.sortOrder !== b.sortOrder) return a.sortOrder! - b.sortOrder!;
  if (a.latestUpdatedAt !== b.latestUpdatedAt) return b.latestUpdatedAt - a.latestUpdatedAt;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}
