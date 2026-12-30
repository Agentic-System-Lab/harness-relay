import { describe, expect, it } from 'vitest';
import { families, familyOf } from '../src/shared/family';
import type { ConversationGroup, ConversationSummary } from '../src/shared/types';
import {
  applyReorder,
  compareConversationFamilies,
  comparePinnedEntries,
  parsePinnedRefKey,
  pinnedRefKey,
  reorderByDrop,
  sidebarCanStepMove,
  sidebarDropAction,
  sidebarMoveResetsSortOrder,
  sidebarPinEffect,
  sidebarReorderAcceptsItem,
  stepReorder,
} from '../src/shared/sidebarOrder';
import {
  ancestorsOf,
  branchCount,
  descendants,
  familyIds,
  familySizes,
  foldedNow,
  groupPinnedAt,
  groupSections,
  groupStatus,
  moveFamily,
  pendingPinTime,
  pendingTopPinPosition,
  pinnedAt,
  pinnedConversations,
  pinnedItems,
  revealIn,
  searchThreadBucket,
  searchThreadSections,
  settleMoves,
  undoMoves,
  type ConvNode,
  HEALTH_NAMES_KEY,
  readHealthNames,
  readyCount,
  writeHealthNames,
} from '../src/web/sidebar';
import { convStatus } from '../src/web/util';

const conv = (extra: Partial<ConversationSummary>): ConversationSummary => ({
  id: 'c',
  title: 't',
  createdAt: 100,
  updatedAt: 100,
  agents: [],
  running: false,
  ...extra,
});

describe('sidebar status', () => {
  it('puts what needs the user first, then replying', () => {
    expect(convStatus(conv({ running: true, waiting: true }), 0)).toBe('waiting');
    expect(convStatus(conv({ confirmTeam: true, lastStatus: 'done' }), 100)).toBe('confirm');
    expect(convStatus(conv({ confirmTeam: true, waiting: true }), 0)).toBe('waiting');
    expect(convStatus(conv({ running: true, lastStatus: 'done' }), 100)).toBe('running');
    // A tracked goal held up needs the user, after a question and before a new reply; not while it runs.
    expect(convStatus(conv({ blocked: true, lastStatus: 'done' }), 100)).toBe('blocked');
    expect(convStatus(conv({ blocked: true, asking: true, lastStatus: 'done' }), 100)).toBe('answer');
    expect(convStatus(conv({ blocked: true, running: true }), 100)).toBe('running');
    // A team Relay stopped at one of its limits and handed back: after the other needs, before a new reply; not while it runs.
    expect(convStatus(conv({ handedBack: true, lastStatus: 'done' }), 0)).toBe('handback');
    expect(convStatus(conv({ handedBack: true, blocked: true, lastStatus: 'done' }), 0)).toBe('blocked');
    expect(convStatus(conv({ handedBack: true, running: true }), 0)).toBe('running');
    expect(convStatus(conv({ asking: true, lastStatus: 'done' }), 100)).toBe('answer');
    expect(convStatus(conv({ asking: true, waiting: true }), 0)).toBe('waiting');
  });

  it('marks finished replies the user has not seen yet', () => {
    expect(convStatus(conv({ lastStatus: 'done' }), 50)).toBe('unread');
    expect(convStatus(conv({ lastStatus: 'error' }), undefined)).toBe('error');
    expect(convStatus(conv({ lastStatus: 'done' }), 100)).toBeUndefined();
    expect(convStatus(conv({ lastStatus: 'aborted' }), 50)).toBeUndefined();
    expect(convStatus(conv({}), 0)).toBeUndefined();
  });
});

describe('sidebar groups', () => {
  const groups = [
    { id: 'g1', name: 'Frontend' },
    { id: 'g2', name: 'Docs' },
  ];
  const list = [conv({ id: 'a', groupId: 'g2' }), conv({ id: 'b' }), conv({ id: 'c', groupId: 'gone' }), conv({ id: 'd', groupId: 'g2' })];
  const ids = (sections: ReturnType<typeof groupSections>) =>
    sections.map((s) => [s.group?.id ?? 'other', s.conversations.map((c) => c.id)]);

  it('lists the groups in order, then Other, with conversations of missing groups in Other', () => {
    expect(ids(groupSections(list, groups))).toEqual([
      ['g1', []],
      ['g2', ['a', 'd']],
      ['other', ['b', 'c']],
    ]);
    // Always an Other group, even with no groups at all.
    expect(ids(groupSections([], []))).toEqual([['other', []]]);
  });

  it('shows moves the server has not reported yet, and forgets them once it has', () => {
    const moves = { a: 'g1', b: 'g1' };
    expect(ids(groupSections(list, groups, moves))).toEqual([
      ['g1', ['a', 'b']],
      ['g2', ['d']],
      ['other', ['c']],
    ]);
    expect(settleMoves(moves, list)).toEqual(moves);
    const after = list.map((c) => (c.id === 'a' ? { ...c, groupId: 'g1' } : c));
    expect(settleMoves(moves, after)).toEqual({ b: 'g1' });
    // A deleted conversation's move is dropped; nothing settled keeps the same object.
    expect(settleMoves({ x: null }, list)).toEqual({});
    const same = { b: 'g2' };
    expect(settleMoves(same, list)).toBe(same);
  });

  it('shows the most urgent state of a collapsed group', () => {
    expect(groupStatus([conv({ lastStatus: 'done' }), conv({ running: true }), conv({ waiting: true })], {})).toBe('waiting');
    expect(groupStatus([conv({ lastStatus: 'done' }), conv({ lastStatus: 'error' })], { c: 0 })).toBe('error');
    expect(groupStatus([conv({ running: true }), conv({ blocked: true, lastStatus: 'done' })], {})).toBe('blocked');
    expect(groupStatus([conv({ running: true }), conv({ handedBack: true, lastStatus: 'done' })], {})).toBe('handback');
    expect(groupStatus([conv({ handedBack: true, lastStatus: 'done' }), conv({ blocked: true, lastStatus: 'done' })], {})).toBe('blocked');
    expect(groupStatus([conv({ lastStatus: 'done' })], { c: 100 })).toBeUndefined();
    expect(groupStatus([], {})).toBeUndefined();
  });
});

describe('pinned conversations in the sidebar', () => {
  const list = [
    conv({ id: 'a', updatedAt: 500, pinnedAt: 10 }),
    conv({ id: 'b', updatedAt: 400 }),
    conv({ id: 'c', updatedAt: 300, pinnedAt: 30, groupId: 'g1' }),
    conv({ id: 'd', updatedAt: 200, pinnedAt: 30, branchFrom: { id: 'c', title: 'c' } }),
  ];
  const ids = (cs: ConversationSummary[]) => cs.map((c) => c.id);

  it('lists the pinned ones, the one pinned last first, whatever was active last, each on its own', () => {
    // c and d pinned at the same time: by id. d is listed on its own, apart from c it was branched from.
    expect(ids(pinnedConversations(list))).toEqual(['c', 'd', 'a']);
    expect(pinnedConversations([conv({ id: 'x' })])).toEqual([]);
    // Each also stays in its group.
    expect(groupSections(list, [{ id: 'g1', name: 'G' }]).map((s) => s.conversations.map((c) => c.id))).toEqual([
      ['c', 'd'],
      ['a', 'b'],
    ]);
  });

  it('shows pending pins and unpins over the server’s conversation list', () => {
    const pins = { b: 50, a: null };
    expect(pinnedAt(list[0]!, pins)).toBeUndefined();
    expect(pinnedAt(list[1]!, pins)).toBe(50);
    expect(pinnedAt(list[2]!, pins)).toBe(30);
    expect(ids(pinnedConversations(list, pins))).toEqual(['b', 'c', 'd']);
  });

  it("takes a pin not reported yet to be the latest, whatever this device's clock says", () => {
    // A clock behind the server's: still after every pin known, pending ones too.
    expect(pendingPinTime(list, {}, 5)).toBe(31);
    expect(pendingPinTime(list, { b: 50 }, 5)).toBe(51);
    expect(ids(pinnedConversations(list, { b: pendingPinTime(list, {}, 5) }))).toEqual(['b', 'c', 'd', 'a']);
    // A clock ahead: its own time.
    expect(pendingPinTime(list, {}, 1000)).toBe(1001);
    expect(pendingPinTime([], {}, 7)).toBe(8);
  });
});

describe('sidebar families of branched conversations', () => {
  const groups = [{ id: 'g1', name: 'Research' }];
  /** Made at `createdAt`, last active at `updatedAt`, branched from `from`. */
  const at = (id: string, createdAt: number, updatedAt: number, from?: string, extra: Partial<ConversationSummary> = {}) =>
    conv({ id, title: id, createdAt, updatedAt, ...(from ? { branchFrom: { id: from, title: `${from} then` } } : {}), ...extra });
  /** A tree as text: each node's id (a deleted one's as `(id: title)`), its children in brackets. */
  const shape = (n: ConvNode): string =>
    (n.conv ? n.id : `(${n.id}: ${n.title})`) + (n.children.length ? `[${n.children.map(shape).join(' ')}]` : '');
  const trees = (sections: ReturnType<typeof groupSections>) => sections.map((s) => [s.group?.id ?? 'other', s.trees.map(shape)]);

  // Newest first, as the server lists them.
  const list = [
    at('b2', 30, 90, 'root'),
    at('solo', 5, 80),
    at('b1', 20, 70, 'root'),
    at('b1a', 40, 60, 'b1'),
    at('root', 10, 10, undefined, { groupId: 'g1' }),
  ];

  it('puts each conversation under the one it was branched from, oldest first, in the group of the oldest', () => {
    expect(trees(groupSections(list, groups))).toEqual([
      ['g1', ['root[b1[b1a] b2]']],
      ['other', ['solo']],
    ]);
    // The flat list keeps the order they came in; it is what a group counts.
    expect(groupSections(list, groups)[0]!.conversations.map((c) => c.id)).toEqual(['b2', 'b1', 'b1a', 'root']);
  });

  it('orders families by their latest activity, whichever of their conversations it was in', () => {
    const later = list.map((c) => (c.id === 'b2' ? { ...c, updatedAt: 1 } : c.id === 'b1a' ? { ...c, updatedAt: 85 } : c));
    expect(trees(groupSections(later, []))).toEqual([['other', ['root[b1[b1a] b2]', 'solo']]]);
    const quiet = list.map((c) => (['b2', 'b1a', 'b1'].includes(c.id) ? { ...c, updatedAt: 1 } : c));
    expect(trees(groupSections(quiet, []))).toEqual([['other', ['solo', 'root[b1[b1a] b2]']]]);
  });

  it('keeps branches of a deleted conversation together under its title', () => {
    const orphans = [at('x2', 30, 30, 'gone'), at('x1', 20, 20, 'gone'), at('x1a', 25, 25, 'x1'), at('y', 5, 5, 'other-gone')];
    const [other] = groupSections(orphans, []);
    expect(other!.trees.map(shape)).toEqual(['(gone: gone then)[x1[x1a] x2]', '(other-gone: other-gone then)[y]']);
    // The title the deleted one had when its newest branch was made.
    const renamed = [at('x2', 30, 30, 'gone'), { ...at('x1', 20, 20, 'gone'), branchFrom: { id: 'gone', title: 'first name' } }];
    expect(groupSections(renamed, [])[0]!.trees.map(shape)).toEqual(['(gone: gone then)[x1 x2]']);
    // A family of a deleted conversation is in the group of its oldest one.
    const moved = [at('x2', 30, 30, 'gone', { groupId: 'g1' }), at('x1', 20, 20, 'gone')];
    expect(trees(groupSections(moved, groups))).toEqual([
      ['g1', []],
      ['other', ['(gone: gone then)[x1 x2]']],
    ]);
  });

  it('moves a whole family at once while the server has not answered', () => {
    const ids = familyIds(list, 'b1a');
    expect(ids).toEqual(['root', 'b1', 'b2', 'b1a']);
    expect(familyIds(list, 'solo')).toEqual(['solo']);
    const moves = Object.fromEntries(ids.map((id) => [id, null]));
    expect(trees(groupSections(list, groups, moves))).toEqual([
      ['g1', []],
      ['other', ['root[b1[b1a] b2]', 'solo']],
    ]);
  });

  it('counts what was branched from a conversation, and what a hidden family shows', () => {
    const root = groupSections(list, groups)[0]!.trees[0]!;
    expect(descendants(root).map((c) => c.id)).toEqual(['b1', 'b2', 'b1a']);
    expect(branchCount(list, 'root')).toBe(3);
    expect(branchCount(list, 'b1')).toBe(1);
    expect(branchCount(list, 'solo')).toBe(0);
    const busy = list.map((c) => (c.id === 'b1a' ? { ...c, waiting: true } : c));
    expect(groupStatus(descendants(groupSections(busy, groups)[0]!.trees[0]!), {})).toBe('waiting');
  });

  it('keeps a deleted conversation in the middle of a family in its place, by its title', () => {
    // A → B (deleted) → C, D; C → E. Then A deleted too.
    const via = (id: string, title: string) => ({ id, title });
    const middle = [
      at('E', 50, 50, 'C'),
      { ...at('D', 40, 40), branchFrom: { id: 'B', title: 'B then', via: [via('A', 'A then')] } },
      { ...at('C', 30, 30), branchFrom: { id: 'B', title: 'B first', via: [via('A', 'A then')] } },
      at('A', 10, 10, undefined, { groupId: 'g1' }),
    ];
    expect(trees(groupSections(middle, groups))).toEqual([
      ['g1', ['A[(B: B then)[C[E] D]]']],
      ['other', []],
    ]);
    expect(familyIds(middle, 'E')).toEqual(['A', 'C', 'D', 'E']);
    expect(branchCount(middle, 'A')).toBe(3);
    expect(ancestorsOf(middle, 'E')).toEqual(['C', 'B', 'A']);
    const topGone = middle
      .filter((c) => c.id !== 'A')
      .map((c) => (c.branchFrom?.via ? { ...c, branchFrom: { ...c.branchFrom, via: [via('A', 'A at last')] } } : c));
    expect(trees(groupSections(topGone, []))).toEqual([['other', ['(A: A at last)[(B: B then)[C[E] D]]']]]);
    expect(familySizes(topGone)).toEqual(
      new Map([
        ['E', 3],
        ['D', 3],
        ['C', 3],
      ]),
    );
  });

  it('opens what hides the conversation that is opened, and forgets hidden branches no longer there', () => {
    const folded = new Set(['b1', 'root', 'solo', 'gone']);
    expect(ancestorsOf(list, 'b1a')).toEqual(['b1', 'root']);
    expect(revealIn(folded, list, 'b1a')).toEqual(new Set(['solo', 'gone']));
    const open = new Set(['solo']);
    expect(revealIn(open, list, 'b1a')).toBe(open);
    expect(revealIn(folded, list, 'missing')).toBe(folded);
    // Only nodes with conversations below them can hide any.
    expect(foldedNow(folded, list)).toEqual(new Set(['b1', 'root']));
  });

  it('moves the whole family of any of its conversations, and undoes just that', () => {
    const before = { solo: 'g1', b2: 'g9' };
    const { moves, ids } = moveFamily(before, list, 'b2', null);
    expect(ids).toEqual(['root', 'b1', 'b2', 'b1a']);
    expect(moves).toEqual({ solo: 'g1', root: null, b1: null, b2: null, b1a: null });
    // Placed by the oldest, whichever one was moved.
    expect(trees(groupSections(list, groups, moves))).toEqual([
      ['g1', ['solo']],
      ['other', ['root[b1[b1a] b2]']],
    ]);
    expect(undoMoves({ ...moves, other: 'g1' }, ids, before)).toEqual({ solo: 'g1', b2: 'g9', other: 'g1' });
    expect(familySizes(list).get('b1a')).toBe(4);
    expect(familySizes(list).get('solo')).toBe(1);
  });

  it('never loops, even on a loop that branching cannot make', () => {
    const members = [
      { id: 'a', createdAt: 1, fromId: 'c' },
      { id: 'b', createdAt: 2, fromId: 'a' },
      { id: 'c', createdAt: 3, fromId: 'b' },
      { id: 'self', createdAt: 4, fromId: 'self' },
    ];
    const { parent, top } = families(members);
    expect(new Set(['a', 'b', 'c'].map((id) => top.get(id))).size).toBe(1);
    expect(['a', 'b', 'c'].filter((id) => parent.get(id) === undefined)).toHaveLength(1);
    expect(top.get('self')).toBe('self');
    expect(parent.get('self')).toBeUndefined();
    expect(familyOf(members, 'b')).toEqual(['a', 'b', 'c']);
    expect(familyOf(members, 'missing')).toEqual([]);
    const loop = members.map((m) => conv({ id: m.id, createdAt: m.createdAt, branchFrom: { id: m.fromId, title: '' } }));
    expect(groupSections(loop, [])[0]!.trees).toHaveLength(2);
    expect(branchCount(loop, 'a') + branchCount(loop, 'b') + branchCount(loop, 'c')).toBe(3);
  });
});

describe("the CLIs' health at the sidebar's foot", () => {
  it('counts the CLIs that are ready', () => {
    expect(readyCount(['ok', 'warn', 'ok', 'off'])).toEqual({ ready: 2, total: 4 });
    expect(readyCount([])).toEqual({ ready: 0, total: 0 });
  });

  it('shows the dots alone unless this browser asked for the names, and copes with no storage', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(readHealthNames(storage)).toBe(false);
    writeHealthNames(true, storage);
    expect(store.get(HEALTH_NAMES_KEY)).toBe('1');
    expect(readHealthNames(storage)).toBe(true);
    writeHealthNames(false, storage);
    expect(readHealthNames(storage)).toBe(false);
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readHealthNames(broken)).toBe(false);
    expect(() => writeHealthNames(true, broken)).not.toThrow();
    expect(readHealthNames(undefined)).toBe(false);
  });
});

describe('search modal quick-switch thread sections', () => {
  it('classifies each conversation into at most one quick-switch section by status priority', () => {
    expect(searchThreadBucket(conv({ waiting: true, running: true }), 0)).toEqual({ key: 'needsReply', status: 'waiting' });
    expect(searchThreadBucket(conv({ confirmTeam: true, running: true }), 0)).toEqual({ key: 'needsReply', status: 'confirm' });
    expect(searchThreadBucket(conv({ asking: true, lastStatus: 'done' }), 100)).toEqual({ key: 'needsReply', status: 'answer' });
    expect(searchThreadBucket(conv({ blocked: true, lastStatus: 'done' }), 100)).toEqual({ key: 'needsReply', status: 'blocked' });
    expect(searchThreadBucket(conv({ handedBack: true, lastStatus: 'done' }), 100)).toEqual({ key: 'needsReply', status: 'handback' });
    // Stale idle-only flags while running still belong in running, not needsReply.
    expect(searchThreadBucket(conv({ asking: true, running: true }), 0)).toEqual({ key: 'running', status: 'running' });
    expect(searchThreadBucket(conv({ blocked: true, running: true }), 0)).toEqual({ key: 'running', status: 'running' });
    expect(searchThreadBucket(conv({ handedBack: true, running: true }), 0)).toEqual({ key: 'running', status: 'running' });
    expect(searchThreadBucket(conv({ running: true, lastStatus: 'done' }), 0)).toEqual({ key: 'running', status: 'running' });
    // Unseen finished replies (done or error) belong in unread; opening them clears them.
    expect(searchThreadBucket(conv({ lastStatus: 'done' }), 50)).toEqual({ key: 'unread', status: 'unread' });
    expect(searchThreadBucket(conv({ lastStatus: 'error' }), undefined)).toEqual({ key: 'unread', status: 'error' });
    expect(searchThreadBucket(conv({ lastStatus: 'done' }), 100)).toBeUndefined();
    expect(searchThreadBucket(conv({ lastStatus: 'error' }), 100)).toBeUndefined();
    expect(searchThreadBucket(conv({ lastStatus: 'aborted' }), 50)).toBeUndefined();
    expect(searchThreadBucket(conv({}), 0)).toBeUndefined();
  });

  it('groups conversations into In progress, Needs your reply and New replies, omitting empty sections and sorting each', () => {
    const list = [
      conv({ id: 'idle', updatedAt: 900, lastStatus: 'done' }),
      conv({ id: 'run-old', updatedAt: 100, running: true }),
      conv({ id: 'run-tie-b', updatedAt: 500, running: true }),
      conv({ id: 'run-tie-a', updatedAt: 500, running: true }),
      conv({ id: 'unread-err-old', updatedAt: 150, lastStatus: 'error' }),
      conv({ id: 'unread-new', updatedAt: 400, lastStatus: 'done' }),
      conv({ id: 'handback', updatedAt: 600, handedBack: true, lastStatus: 'done' }),
      conv({ id: 'blocked', updatedAt: 550, blocked: true, lastStatus: 'done' }),
      conv({ id: 'answer', updatedAt: 300, asking: true, lastStatus: 'done' }),
      conv({ id: 'confirm', updatedAt: 250, confirmTeam: true }),
      conv({ id: 'waiting-old', updatedAt: 150, waiting: true, running: true }),
      conv({ id: 'waiting-new', updatedAt: 450, waiting: true }),
    ];
    const sections = searchThreadSections(list, { idle: 900, 'unread-err-old': 50, 'unread-new': 50 });
    expect(sections.map((s) => [s.key, s.items.map((i) => `${i.conv.id}:${i.status}`)])).toEqual([
      ['running', ['run-tie-a:running', 'run-tie-b:running', 'run-old:running']],
      [
        'needsReply',
        ['waiting-new:waiting', 'waiting-old:waiting', 'confirm:confirm', 'answer:answer', 'blocked:blocked', 'handback:handback'],
      ],
      ['unread', ['unread-new:unread', 'unread-err-old:error']],
    ]);
    // Running always precedes Needs your reply and New replies regardless of which subset is present.
    expect(searchThreadSections([conv({ id: 'a', asking: true }), conv({ id: 'r', running: true })], {}).map((s) => s.key)).toEqual([
      'running',
      'needsReply',
    ]);
    expect(
      searchThreadSections([conv({ id: 'u', updatedAt: 200, lastStatus: 'done' }), conv({ id: 'r', running: true })], { u: 50 }).map(
        (s) => s.key,
      ),
    ).toEqual(['running', 'unread']);
    expect(
      searchThreadSections([conv({ id: 'u', updatedAt: 200, lastStatus: 'done' }), conv({ id: 'a', asking: true })], { u: 50 }).map(
        (s) => s.key,
      ),
    ).toEqual(['needsReply', 'unread']);
    // Empty sections are omitted; all-idle returns empty array.
    expect(searchThreadSections([conv({ id: 'r', running: true })], {}).map((s) => s.key)).toEqual(['running']);
    expect(searchThreadSections([conv({ id: 'seen', updatedAt: 100, lastStatus: 'done' })], { seen: 100 })).toEqual([]);
  });
});

describe('pinned projects, groups and mixed pinned ordering', () => {
  const proj: ConversationGroup = { id: 'p1', name: 'Launch', pinnedAt: 20, pinPosition: 1, task: { goal: 'Ship', since: 100 } };
  const grp: ConversationGroup = { id: 'g1', name: 'Design', pinnedAt: 30, pinPosition: 0 };
  const unpinnedGrp: ConversationGroup = { id: 'g2', name: 'Archive' };
  const c1 = conv({ id: 'c1', title: 'Spec', pinnedAt: 10, pinPosition: 2 });
  const c2 = conv({ id: 'c2', title: 'Notes' });

  it('orders mixed pinned items by pinPosition, then pinnedAt descending, and applies optimistic pins and overrides', () => {
    const list = pinnedItems([c1, c2], [proj, grp, unpinnedGrp]);
    expect(list.map((e) => `${e.kind}:${e.id}`)).toEqual(['group:g1', 'group:p1', 'conversation:c1']);

    // Newly pinned item optimistically prepends to the top even when existing items have explicit pinPosition.
    const withPendingConv = pinnedItems([c1, c2], [proj, grp, unpinnedGrp], { c2: pendingPinTime([c1, c2], {}, 5, [proj, grp]) });
    expect(withPendingConv.map((e) => `${e.kind}:${e.id}`)).toEqual(['conversation:c2', 'group:g1', 'group:p1', 'conversation:c1']);

    const withPendingGroup = pinnedItems([c1, c2], [proj, grp, unpinnedGrp], {}, { g2: pendingPinTime([c1, c2], {}, 5, [proj, grp]) });
    expect(withPendingGroup.map((e) => `${e.kind}:${e.id}`)).toEqual(['group:g2', 'group:g1', 'group:p1', 'conversation:c1']);

    // Optimistic unpin hides immediately; groupPinnedAt reflects pending override.
    expect(groupPinnedAt(proj, { p1: null })).toBeUndefined();
    expect(groupPinnedAt(unpinnedGrp, { g2: 99 })).toBe(99);
    expect(pinnedItems([c1, c2], [proj, grp], {}, { p1: null }).map((e) => `${e.kind}:${e.id}`)).toEqual(['group:g1', 'conversation:c1']);

    // Optimistic drag reorder override reorders in place without losing unmentioned items.
    const reordered = pinnedItems([c1, c2], [proj, grp], {}, {}, [
      { kind: 'conversation', id: 'c1' },
      { kind: 'group', id: 'g1' },
      { kind: 'group', id: 'p1' },
    ]);
    expect(reordered.map((e) => `${e.kind}:${e.id}`)).toEqual(['conversation:c1', 'group:g1', 'group:p1']);
    expect(pendingTopPinPosition([c1], [proj, grp])).toBe(-1);
    expect(pendingTopPinPosition([conv({ id: 'legacy', pinnedAt: 10 })], [])).toBeUndefined();
  });
});

describe('sidebar manual ordering helpers', () => {
  it('places unordered new conversations above manually ordered ones, and respects optimistic section order', () => {
    const groups: ConversationGroup[] = [{ id: 'g1', name: 'Work' }];
    const list = [
      conv({ id: 'fresh', updatedAt: 50, groupId: 'g1' }),
      conv({ id: 'first', updatedAt: 100, groupId: 'g1', sortOrder: 0 }),
      conv({ id: 'second', updatedAt: 500, groupId: 'g1', sortOrder: 1 }),
    ];
    expect(groupSections(list, groups)[0]!.trees.map((t) => t.id)).toEqual(['fresh', 'first', 'second']);
    // Optimistic order applies immediately while waiting for the server.
    expect(groupSections(list, groups, {}, { g1: ['second', 'first', 'fresh'] })[0]!.trees.map((t) => t.id)).toEqual([
      'second',
      'first',
      'fresh',
    ]);
    // Moving a conversation optimistically to another group clears its old sortOrder so it lands at top.
    const movedList = [conv({ id: 'a', updatedAt: 100, groupId: 'g1', sortOrder: 5 }), conv({ id: 'b', updatedAt: 200, sortOrder: 0 })];
    expect(groupSections(movedList, groups, { a: null })[1]!.trees.map((t) => t.id)).toEqual(['a', 'b']);
  });

  it('permutes slots in place without losing omitted items or admitting out-of-scope / duplicate ids', () => {
    expect(applyReorder(['d', 'a', 'b', 'c'], ['b', 'a', 'c'])).toEqual(['d', 'b', 'a', 'c']);
    expect(applyReorder(['a', 'b', 'c'], ['c', 'ghost', 'c', 'a'])).toEqual(['c', 'b', 'a']);
    expect(applyReorder(['a', 'b'], ['only-one'])).toEqual(['a', 'b']);
    expect(reorderByDrop(['a', 'b', 'c'], 'c', 'a', 'before')).toEqual(['c', 'a', 'b']);
    expect(reorderByDrop(['a', 'b', 'c'], 'a', 'b', 'after')).toEqual(['b', 'a', 'c']);
    expect(reorderByDrop(['a', 'b', 'c'], 'a', 'b', 'before')).toBeUndefined();
    expect(reorderByDrop(['a', 'b'], 'a', 'a', 'after')).toBeUndefined();
    expect(stepReorder(['a', 'b', 'c'], 'b', 'up')).toEqual(['b', 'a', 'c']);
    expect(stepReorder(['a', 'b', 'c'], 'b', 'down')).toEqual(['a', 'c', 'b']);
    expect(stepReorder(['a', 'b'], 'a', 'up')).toBeUndefined();
    expect(stepReorder(['a'], 'a', 'down')).toBeUndefined();
    expect(sidebarCanStepMove(0, 1, 'up')).toBe(false);
    expect(sidebarCanStepMove(0, 1, 'down')).toBe(false);
    expect(parsePinnedRefKey(pinnedRefKey({ kind: 'group', id: 'g:1' }))).toEqual({ kind: 'group', id: 'g:1' });
    expect(parsePinnedRefKey('bad')).toBeUndefined();
    expect(parsePinnedRefKey('other:x')).toBeUndefined();
    expect(comparePinnedEntries({ kind: 'conversation', id: 'a', pinnedAt: 10 }, { kind: 'group', id: 'b', pinnedAt: 10 })).toBeLessThan(0);
    expect(compareConversationFamilies({ key: 'a', latestUpdatedAt: 10 }, { key: 'b', latestUpdatedAt: 10 })).toBeLessThan(0);
    expect(sidebarPinEffect(true, true)).toBe('noop');
    expect(sidebarReorderAcceptsItem(false, false)).toBe(false);
    expect(sidebarMoveResetsSortOrder(true)).toBe(true);
    expect(sidebarDropAction('project', 'groups', false, false)).toBe('ignore');
  });
});
