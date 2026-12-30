// The sidebar's pure logic: sorting conversations into groups, each family of branched conversations
// as a tree, and what a collapsed group or family shows.

import { byAge, families, familyOf, type FamilyMember } from '../shared/family';
import { applyReorder, compareConversationFamilies, comparePinnedEntries, pinnedRefKey } from '../shared/sidebarOrder';
import type { ConversationGroup, ConversationSummary, PinnedItemRef } from '../shared/types';
import type { ConvStatus } from './locales/zh-TW';
import { convStatus } from './util';

/** The drag-and-drop data type that carries a conversation id. */
export const DRAG_TYPE = 'application/x-relay-conversation';
/** The drag-and-drop data type that carries a pinned item reference (`conversation:<id>` or `group:<id>`). */
export const DRAG_PINNED_TYPE = 'application/x-relay-pinned';
/** The drag-and-drop data type that carries a project group id. */
export const DRAG_PROJECT_TYPE = 'application/x-relay-project';
/** The drag-and-drop data type that carries a plain group id. */
export const DRAG_GROUP_TYPE = 'application/x-relay-group';

/** The key of the default group ("Other") in the sidebar's state (collapsed groups, drop targets). */
export const OTHER_KEY = 'other';

/** How deep branches are indented; deeper ones are not indented further. */
export const MAX_INDENT = 3;

/** A conversation in the sidebar's tree, under the one it was branched from. */
export interface ConvNode {
  /** The conversation's id, or a deleted one's. */
  id: string;
  /** Absent: a deleted conversation, which keeps its place while there are conversations below it. */
  conv?: ConversationSummary;
  /** The conversation's title; a deleted one's (see `deletedTitles()`; may be empty). */
  title: string;
  /** The conversations branched from it, oldest first. */
  children: ConvNode[];
}

export interface GroupSection {
  /** null: the default group, "Other". */
  group: ConversationGroup | null;
  /** Its conversations, newest first (the order they come in). */
  conversations: ConversationSummary[];
  /** The same conversations, one tree per family: unordered families newest first, then manually ordered families. */
  trees: ConvNode[];
}

const memberOf = (c: ConversationSummary): FamilyMember => ({
  id: c.id,
  createdAt: c.createdAt,
  ...(c.branchFrom && !c.branchFrom.independent
    ? { fromId: c.branchFrom.id, ...(c.branchFrom.via ? { via: c.branchFrom.via.map((v) => v.id) } : {}) }
    : {}),
});

const familiesOf = (conversations: ConversationSummary[]) => families(conversations.map(memberOf));

/**
 * The titles of deleted conversations with conversations below them: the one it had when it was
 * deleted, where a conversation further down remembers it, else its title when the newest of the
 * conversations branched from it was made.
 */
function deletedTitles(conversations: ConversationSummary[]): Map<string, string> {
  const titles = new Map<string, string>();
  // Oldest first: the newest one's title stays.
  for (const c of byAge(conversations)) if (c.branchFrom) titles.set(c.branchFrom.id, c.branchFrom.title);
  for (const c of conversations) for (const v of c.branchFrom?.via ?? []) titles.set(v.id, v.title);
  return titles;
}

/** The key of a section in the sidebar's state. */
export const sectionKey = (s: Pick<GroupSection, 'group'>) => s.group?.id ?? OTHER_KEY;

/**
 * The user's groups in their order, then "Other": each with its conversations, newest first (the
 * order they come in), and the same as trees. A family of branched conversations is in the group of
 * its oldest conversation, with each one under the conversation it was branched from; a deleted one
 * keeps its place, by its title, while there are conversations below it. `moves` are moves the
 * server has not confirmed yet; `orders` are optimistic per-section tree-id orders in flight;
 * a conversation whose group is gone is in "Other".
 */
export function groupSections(
  conversations: ConversationSummary[],
  groups: ConversationGroup[],
  moves: Record<string, string | null> = {},
  orders: Record<string, readonly string[]> = {},
): GroupSection[] {
  const sections: GroupSection[] = [
    ...groups.map((g) => ({ group: g, conversations: [], trees: [] })),
    { group: null, conversations: [], trees: [] },
  ];
  const byId = new Map(groups.map((g, i) => [g.id, sections[i]!]));
  const other = sections[sections.length - 1]!;
  const fam = familiesOf(conversations);
  const titles = deletedTitles(conversations);
  const byFamily = new Map<string, ConversationSummary[]>();
  for (const c of conversations) {
    const key = fam.top.get(c.id)!;
    const list = byFamily.get(key);
    if (list) list.push(c);
    else byFamily.set(key, [c]);
  }
  const placed = new Map<string, GroupSection>();
  const familyEntries = [...byFamily].map(([key, list]) => {
    const ordered = byAge(list);
    const oldest = ordered[0]!;
    const moved = oldest.id in moves;
    const groupId = moved ? moves[oldest.id] : oldest.groupId;
    const sortOrder = moved && groupId !== (oldest.groupId ?? null) ? undefined : ordered.find((m) => m.sortOrder !== undefined)?.sortOrder;
    return {
      key,
      list,
      groupId: groupId ?? null,
      sortOrder,
      latestUpdatedAt: Math.max(...list.map((c) => c.updatedAt)),
    };
  });
  familyEntries.sort(compareConversationFamilies);
  for (const entry of familyEntries) {
    const section = (entry.groupId ? byId.get(entry.groupId) : undefined) ?? other;
    const gone = [...fam.deleted].filter((d) => fam.top.get(d) === entry.key);
    section.trees.push(familyTree(entry.key, entry.list, gone, fam.parent, titles));
    placed.set(entry.key, section);
  }
  for (const c of conversations) placed.get(fam.top.get(c.id)!)!.conversations.push(c);
  for (const section of sections) {
    const optimistic = orders[sectionKey(section)];
    if (optimistic?.length && section.trees.length > 1) {
      const byTreeId = new Map(section.trees.map((t) => [t.id, t]));
      const nextIds = applyReorder(
        section.trees.map((t) => t.id),
        optimistic,
      );
      section.trees = nextIds.map((id) => byTreeId.get(id)!);
    }
  }
  return sections;
}

/** One family as a tree, from its top `key`: its conversations, and the deleted ones (`gone`) among them. */
function familyTree(
  key: string,
  list: ConversationSummary[],
  gone: string[],
  parent: Map<string, string | undefined>,
  titles: Map<string, string>,
): ConvNode {
  const nodes = new Map<string, ConvNode>();
  for (const c of list) nodes.set(c.id, { id: c.id, conv: c, title: c.title, children: [] });
  for (const id of gone) nodes.set(id, { id, title: titles.get(id) ?? '', children: [] });
  const root = nodes.get(key)!;
  for (const [id, node] of nodes) {
    if (id === key) continue;
    const from = parent.get(id);
    (from !== undefined ? (nodes.get(from) ?? root) : root).children.push(node);
  }
  // A deleted conversation is placed by the oldest conversation below it, made after it.
  const ages = new Map<ConvNode, number>();
  const age = (n: ConvNode): number => {
    if (n.conv) return n.conv.createdAt;
    if (!ages.has(n)) ages.set(n, Math.min(Infinity, ...n.children.map(age)));
    return ages.get(n)!;
  };
  const order = (n: ConvNode) => {
    n.children.sort((a, b) => age(a) - age(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    n.children.forEach(order);
  };
  order(root);
  return root;
}

/** The conversations under a node of the tree, nearest first. */
export function descendants(node: ConvNode): ConversationSummary[] {
  const out: ConversationSummary[] = [];
  const queue = [...node.children];
  for (let n = queue.shift(); n; n = queue.shift()) {
    if (n.conv) out.push(n.conv);
    queue.push(...n.children);
  }
  return out;
}

/** The conversations in the same family as `id` (itself included): they move between groups together. */
export function familyIds(conversations: ConversationSummary[], id: string): string[] {
  return familyOf(conversations.map(memberOf), id);
}

/** How many conversations are in each conversation's family (itself included). */
export function familySizes(conversations: ConversationSummary[]): Map<string, number> {
  const { top } = familiesOf(conversations);
  const count = new Map<string, number>();
  for (const c of conversations) count.set(top.get(c.id)!, (count.get(top.get(c.id)!) ?? 0) + 1);
  return new Map(conversations.map((c) => [c.id, count.get(top.get(c.id)!)!]));
}

/** How many conversations are below `id`: branched from it, from those, and so on (also past deleted ones). */
export function branchCount(conversations: ConversationSummary[], id: string): number {
  const { parent } = familiesOf(conversations);
  const children = new Map<string, string[]>();
  for (const [child, from] of parent) if (from !== undefined) children.set(from, [...(children.get(from) ?? []), child]);
  const members = new Set(conversations.map((c) => c.id));
  const seen = new Set<string>();
  let n = 0;
  for (let queue = [...(children.get(id) ?? [])], next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (seen.has(next)) continue;
    seen.add(next);
    if (members.has(next)) n++;
    queue.push(...(children.get(next) ?? []));
  }
  return n;
}

/** The tree nodes above `id`, nearest first (deleted ones too). */
export function ancestorsOf(conversations: ConversationSummary[], id: string): string[] {
  const { parent } = familiesOf(conversations);
  const out: string[] = [];
  for (let up = parent.get(id); up !== undefined && !out.includes(up); up = parent.get(up)) out.push(up);
  return out;
}

/**
 * Hidden branches with `id` shown: the nodes above it no longer hide it (the same set when none did),
 * so a conversation that is opened is in view.
 */
export function revealIn(folded: Set<string>, conversations: ConversationSummary[], id: string): Set<string> {
  const hiding = ancestorsOf(conversations, id).filter((a) => folded.has(a));
  if (!hiding.length) return folded;
  const next = new Set(folded);
  for (const a of hiding) next.delete(a);
  return next;
}

/** Hidden branches of nodes still in the sidebar: the others are forgotten. */
export function foldedNow(folded: Set<string>, conversations: ConversationSummary[]): Set<string> {
  const { parent } = familiesOf(conversations);
  const parents = new Set([...parent.values()].filter((p): p is string => p !== undefined));
  return new Set([...folded].filter((id) => parents.has(id)));
}

/**
 * `moves` with the family of `id` moving to `groupId`, as the server moves it; `ids` are the
 * conversations that move, for `undoMoves`.
 */
export function moveFamily(
  moves: Record<string, string | null>,
  conversations: ConversationSummary[],
  id: string,
  groupId: string | null,
): { moves: Record<string, string | null>; ids: string[] } {
  const ids = familyIds(conversations, id);
  return { moves: { ...moves, ...Object.fromEntries(ids.map((m) => [m, groupId])) }, ids };
}

/** The move of `ids` failed: what `before` had for them comes back (nothing, where it had nothing). */
export function undoMoves(
  moves: Record<string, string | null>,
  ids: string[],
  before: Record<string, string | null>,
): Record<string, string | null> {
  const next = { ...moves };
  for (const id of ids) {
    if (id in before) next[id] = before[id]!;
    else delete next[id];
  }
  return next;
}

/** Moves the server now reports are dropped from `moves` (returns the same object when nothing changed). */
export function settleMoves(moves: Record<string, string | null>, conversations: ConversationSummary[]): Record<string, string | null> {
  const left = Object.entries(moves).filter(([id, groupId]) => {
    const c = conversations.find((x) => x.id === id);
    return c !== undefined && (c.groupId ?? null) !== groupId;
  });
  return left.length === Object.keys(moves).length ? moves : Object.fromEntries(left);
}

/**
 * Pins and unpins not yet reported back by the server, by id: when it was pinned, or `null`
 * for unpinned. The sidebar shows them meanwhile.
 */
export type PendingPins = Record<string, number | null>;

/** When the conversation was pinned, as the sidebar shows it (`pins` first); undefined: not pinned. */
export function pinnedAt(c: ConversationSummary, pins: PendingPins = {}): number | undefined {
  if (c.id in pins) return pins[c.id] ?? undefined;
  return c.pinnedAt;
}

/** When the group or project was pinned, as the sidebar shows it (`groupPins` first); undefined: not pinned. */
export function groupPinnedAt(g: ConversationGroup, groupPins: PendingPins = {}): number | undefined {
  if (g.id in groupPins) return groupPins[g.id] ?? undefined;
  return g.pinnedAt;
}

/**
 * The pinned conversations, ordered by explicit `pinPosition` (then newest pinned first, then id),
 * each on its own: a branch is listed without the conversations around it.
 */
export function pinnedConversations(conversations: ConversationSummary[], pins: PendingPins = {}): ConversationSummary[] {
  const existingPositions = conversations
    .filter((c) => !(c.id in pins) && c.pinnedAt !== undefined && c.pinPosition !== undefined)
    .map((c) => c.pinPosition!);
  const minPos = existingPositions.length ? Math.min(...existingPositions) : undefined;
  return conversations
    .flatMap((c) => {
      const at = pinnedAt(c, pins);
      if (at === undefined) return [];
      const pendingNew = c.id in pins && c.pinnedAt === undefined;
      const pinPosition = pendingNew ? (minPos !== undefined ? minPos - 1 : undefined) : c.pinPosition;
      return [{ kind: 'conversation' as const, id: c.id, c, pinnedAt: at, ...(pinPosition !== undefined ? { pinPosition } : {}) }];
    })
    .sort(comparePinnedEntries)
    .map(({ c }) => c);
}

/** One item in the sidebar's Pinned section: either a conversation or a group/project. */
export type PinnedEntry =
  | { kind: 'conversation'; id: string; conv: ConversationSummary; pinnedAt: number; pinPosition?: number }
  | { kind: 'group'; id: string; group: ConversationGroup; pinnedAt: number; pinPosition?: number };

/**
 * All pinned items (conversations, plain groups, and projects together), ordered by `pinPosition`
 * (then newest pinned first, then kind/id). Optional `orderOverride` applies an optimistic drag/menu
 * reorder while waiting for the server.
 */
export function pinnedItems(
  conversations: ConversationSummary[],
  groups: ConversationGroup[],
  pins: PendingPins = {},
  groupPins: PendingPins = {},
  orderOverride?: readonly PinnedItemRef[],
): PinnedEntry[] {
  const existingPositions: number[] = [];
  for (const c of conversations) {
    if (!(c.id in pins) && c.pinnedAt !== undefined && c.pinPosition !== undefined) existingPositions.push(c.pinPosition);
  }
  for (const g of groups) {
    if (!(g.id in groupPins) && g.pinnedAt !== undefined && g.pinPosition !== undefined) existingPositions.push(g.pinPosition);
  }
  const minPos = existingPositions.length ? Math.min(...existingPositions) : undefined;
  const entries: PinnedEntry[] = [];
  for (const c of conversations) {
    const at = pinnedAt(c, pins);
    if (at === undefined) continue;
    const pendingNew = c.id in pins && c.pinnedAt === undefined;
    const pinPosition = pendingNew ? (minPos !== undefined ? minPos - 1 : undefined) : c.pinPosition;
    entries.push({ kind: 'conversation', id: c.id, conv: c, pinnedAt: at, ...(pinPosition !== undefined ? { pinPosition } : {}) });
  }
  for (const g of groups) {
    const at = groupPinnedAt(g, groupPins);
    if (at === undefined) continue;
    const pendingNew = g.id in groupPins && g.pinnedAt === undefined;
    const pinPosition = pendingNew ? (minPos !== undefined ? minPos - 1 : undefined) : g.pinPosition;
    entries.push({ kind: 'group', id: g.id, group: g, pinnedAt: at, ...(pinPosition !== undefined ? { pinPosition } : {}) });
  }
  entries.sort(comparePinnedEntries);
  if (orderOverride?.length && entries.length > 1) {
    const byKey = new Map(entries.map((e) => [pinnedRefKey({ kind: e.kind, id: e.id }), e]));
    const nextKeys = applyReorder(
      entries.map((e) => pinnedRefKey({ kind: e.kind, id: e.id })),
      orderOverride.map(pinnedRefKey),
    );
    return nextKeys.map((k) => byKey.get(k)!);
  }
  return entries;
}

/**
 * Next optimistic `pinPosition` at the top of the Pinned section across conversations and groups
 * (undefined when no existing pinned item has an explicit `pinPosition`).
 */
export function pendingTopPinPosition(conversations: ConversationSummary[], groups: ConversationGroup[] = []): number | undefined {
  const positions: number[] = [];
  for (const c of conversations) if (c.pinnedAt !== undefined && c.pinPosition !== undefined) positions.push(c.pinPosition);
  for (const g of groups) if (g.pinnedAt !== undefined && g.pinPosition !== undefined) positions.push(g.pinPosition);
  return positions.length ? Math.min(...positions) - 1 : undefined;
}

/**
 * When a pin made now is taken to be, until the server reports its own time: after every pin the
 * sidebar knows of, so that it is listed first whatever this device's clock says.
 */
export function pendingPinTime(
  conversations: ConversationSummary[],
  pins: PendingPins = {},
  now = Date.now(),
  groups: ConversationGroup[] = [],
  groupPins: PendingPins = {},
): number {
  return Math.max(now, ...conversations.map((c) => pinnedAt(c, pins) ?? 0), ...groups.map((g) => groupPinnedAt(g, groupPins) ?? 0)) + 1;
}

/** Most urgent first. */
const URGENCY: ConvStatus[] = ['waiting', 'confirm', 'answer', 'blocked', 'handoff', 'handback', 'running', 'error', 'unread'];

/** What a collapsed group shows about its conversations: the most urgent of their states. */
export function groupStatus(conversations: ConversationSummary[], seen: Record<string, number>): ConvStatus | undefined {
  let best: number | undefined;
  for (const c of conversations) {
    const s = convStatus(c, seen[c.id]);
    const i = s ? URGENCY.indexOf(s) : -1;
    if (i >= 0 && (best === undefined || i < best)) best = i;
  }
  return best === undefined ? undefined : URGENCY[best];
}

/** The three quick-switch sections shown in the search dialog before a query is typed, in display order. */
export type SearchThreadSectionKey = 'running' | 'needsReply' | 'unread';

export interface SearchThreadItem {
  conv: ConversationSummary;
  status: ConvStatus;
}

export interface SearchThreadSection {
  key: SearchThreadSectionKey;
  items: SearchThreadItem[];
}

export const SEARCH_SECTION_ORDER: readonly SearchThreadSectionKey[] = ['running', 'needsReply', 'unread'];

/**
 * Which quick-switch section of the search dialog a conversation belongs to before typing a query:
 * - `running`: agents are currently replying (`running`)
 * - `needsReply`: needs the user (`waiting`, `confirm`, `answer`, `blocked`, `handback`)
 * - `unread`: finished with a new reply or error not yet opened (`unread`, `error`)
 * Idle, already-seen conversations return undefined. Each conversation belongs to at most one section,
 * following `convStatus()` priority.
 */
export function searchThreadBucket(
  c: ConversationSummary,
  seenAt: number | undefined,
): { key: SearchThreadSectionKey; status: ConvStatus } | undefined {
  const status = convStatus(c, seenAt);
  if (!status) return undefined;
  if (status === 'running') return { key: 'running', status };
  if (status === 'unread' || status === 'error') return { key: 'unread', status };
  return { key: 'needsReply', status };
}

/**
 * Active and unread conversations grouped into quick-switch sections for the search dialog, in display
 * order (`running`, `needsReply`, `unread`). Empty sections are omitted. Within `needsReply`, more urgent
 * states come first (as `URGENCY`), then newest updated; within `running` and `unread`, newest updated
 * comes first (id breaks ties).
 */
export function searchThreadSections(conversations: ConversationSummary[], seen: Record<string, number>): SearchThreadSection[] {
  const buckets: Record<SearchThreadSectionKey, SearchThreadItem[]> = {
    running: [],
    needsReply: [],
    unread: [],
  };
  for (const conv of conversations) {
    const match = searchThreadBucket(conv, seen[conv.id]);
    if (match) buckets[match.key].push({ conv, status: match.status });
  }
  const byRecency = (a: SearchThreadItem, b: SearchThreadItem) =>
    b.conv.updatedAt - a.conv.updatedAt || (a.conv.id < b.conv.id ? -1 : a.conv.id > b.conv.id ? 1 : 0);
  buckets.needsReply.sort((a, b) => URGENCY.indexOf(a.status) - URGENCY.indexOf(b.status) || byRecency(a, b));
  buckets.unread.sort(byRecency);
  buckets.running.sort(byRecency);
  return SEARCH_SECTION_ORDER.flatMap((key) => (buckets[key].length ? [{ key, items: buckets[key] }] : []));
}

const COLLAPSED_GROUPS = 'relay:collapsedGroups';
const COLLAPSED_BRANCHES = 'relay:collapsedBranches';
const EXPANDED_PINNED_GROUPS = 'relay:expandedPinnedGroups';

function readKeys(key: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeKeys(key: string, keys: Set<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...keys]));
  } catch {
    /* storage unavailable */
  }
}

/** Groups the user collapsed in this browser. */
export const readCollapsedGroups = () => readKeys(COLLAPSED_GROUPS);
export const writeCollapsedGroups = (keys: Set<string>) => writeKeys(COLLAPSED_GROUPS, keys);

/** Pinned groups/projects the user explicitly expanded inside the Pinned section (default collapsed to keep Pinned compact). */
export const readExpandedPinnedGroups = () => readKeys(EXPANDED_PINNED_GROUPS);
export const writeExpandedPinnedGroups = (keys: Set<string>) => writeKeys(EXPANDED_PINNED_GROUPS, keys);

/** Conversations whose branches the user hid in this browser (by the tree node's id). */
export const readCollapsedBranches = () => readKeys(COLLAPSED_BRANCHES);
export const writeCollapsedBranches = (keys: Set<string>) => writeKeys(COLLAPSED_BRANCHES, keys);

/** The CLIs' health at the sidebar's foot: how many of those shown are ready (their dot green). */
export function readyCount(states: readonly ('ok' | 'paused' | 'warn' | 'off')[]): { ready: number; total: number } {
  return { ready: states.filter((s) => s === 'ok').length, total: states.length };
}

/** Where the sidebar keeps whether the CLIs' names are shown beside their dots (this browser only). */
export const HEALTH_NAMES_KEY = 'relay:health-names';

/** Whether to show the CLIs' names: off (dots only) unless this browser turned them on. */
export function readHealthNames(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
  try {
    return storage?.getItem(HEALTH_NAMES_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeHealthNames(on: boolean, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(HEALTH_NAMES_KEY, on ? '1' : '0');
  } catch {
    // storage unavailable: kept until a reload
  }
}
