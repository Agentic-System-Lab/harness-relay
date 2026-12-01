/*
 * Task groups in the page (src/web/taskGroups.ts, src/web/route.ts): which moves warn and what about,
 * the board's columns and threads, the board's own route, and which chat works in its project's folder.
 */
import { describe, expect, it } from 'vitest';
import type { ConversationGroup, ConversationSummary, TaskCard } from '../src/shared/types';
import { hashFor, routeFromHash } from '../src/web/route';
import {
  boardCardsHeight,
  boardColumns,
  boardProgress,
  chatProjectFolder,
  columnCardsHeight,
  taskGroupName,
  taskMove,
  taskThreads,
} from '../src/web/taskGroups';
import { segments, shownSegments } from '../src/web/chat';

const conv = (id: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id,
  title: id.toUpperCase(),
  createdAt: Number(id.replace(/\D/g, '')) || 1,
  updatedAt: 1,
  agents: [],
  running: false,
  ...over,
});

const groups: ConversationGroup[] = [
  { id: 'task', name: 'Launch', task: { goal: 'Ship', since: 1 } },
  { id: 'other-task', name: 'Docs', task: { goal: '', since: 1 } },
  { id: 'plain', name: 'Plain' },
];

describe('moves that warn', () => {
  const list = [
    conv('c1', { groupId: 'task' }),
    conv('c2', { groupId: 'task', branchFrom: { id: 'c1', title: 'C1' }, running: true }),
    conv('c3'),
    conv('c4', { groupId: 'plain' }),
  ];

  it('warns of nothing for a move between plain groups', () => {
    expect(taskMove(list, groups, 'c3', null, 'plain')).toBeUndefined();
    expect(taskMove(list, groups, 'c4', 'plain', null)).toBeUndefined();
    expect(taskMove(list, groups, 'c1', 'task', 'task')).toBeUndefined();
  });

  it('says which task group a move joins or leaves, with the branches that go along and whether they are at work', () => {
    expect(taskMove(list, groups, 'c3', null, 'task')).toEqual({
      convId: 'c3',
      title: 'C3',
      family: 1,
      to: 'task',
      joins: groups[0],
      running: false,
    });
    expect(taskMove(list, groups, 'c1', 'task', null)).toEqual({
      convId: 'c1',
      title: 'C1',
      family: 2,
      to: null,
      leaves: groups[0],
      running: true,
    });
    const across = taskMove(list, groups, 'c1', 'task', 'other-task')!;
    expect(across.leaves?.id).toBe('task');
    expect(across.joins?.id).toBe('other-task');
  });

  it('names the task group a chat is a thread of, for the branch dialog', () => {
    expect(taskGroupName(list, groups, 'c1')).toBe('Launch');
    expect(taskGroupName(list, groups, 'c4')).toBeUndefined();
    expect(taskGroupName(list, groups, 'c3')).toBeUndefined();
  });

  it('keeps a [PASS] reply’s task card on screen', () => {
    const segs = segments([
      { type: 'text', text: '[PASS]' },
      { type: 'task', groupId: 'task', name: 'Launch', actions: [{ kind: 'message', text: 'hi', status: 'sent' }] },
    ]);
    expect(shownSegments(segs, true, false).shown.map((s) => s.kind)).toEqual(['task']);
  });

  it('lists a task’s threads, the oldest first', () => {
    expect(taskThreads(list, 'task').map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(taskThreads(list, 'plain').map((c) => c.id)).toEqual(['c4']);
  });
});

describe('the board', () => {
  const card = (id: string, status: TaskCard['status']): TaskCard => ({
    id,
    title: id,
    status,
    author: { kind: 'user' },
    createdAt: 1,
    updatedAt: 1,
  });

  it('puts each card in its column, the columns in order', () => {
    const columns = boardColumns([card('a', 'done'), card('b', 'todo'), card('c', 'done'), card('d', 'blocked')]);
    expect(columns.map((c) => [c.status, c.cards.map((x) => x.id)])).toEqual([
      ['todo', ['b']],
      ['doing', []],
      ['blocked', ['d']],
      ['done', ['a', 'c']],
    ]);
    expect(boardProgress([card('a', 'done'), card('b', 'todo')])).toEqual({ done: 1, total: 2 });
  });

  it('has a route of its own, which round-trips', () => {
    expect(routeFromHash('#/task/abc-123')).toEqual({ page: 'task', id: 'abc-123' });
    expect(hashFor({ page: 'task', id: 'a b' })).toBe('#/task/a%20b');
    expect(routeFromHash(hashFor({ page: 'task', id: 'a b' }))).toEqual({ page: 'task', id: 'a b' });
    expect(routeFromHash('#/task/')).toEqual({ page: 'home' });
    expect(routeFromHash('#/task/%E0%A4%A')).toEqual({ page: 'home' });
  });

  it('starts New chat in a project from its own route, which round-trips', () => {
    expect(routeFromHash('#/new/abc-123')).toEqual({ page: 'new', group: 'abc-123' });
    expect(hashFor({ page: 'new', group: 'a b' })).toBe('#/new/a%20b');
    expect(routeFromHash(hashFor({ page: 'new', group: 'a b' }))).toEqual({ page: 'new', group: 'a b' });
    expect(hashFor({ page: 'new' })).toBe('#/new');
    expect(routeFromHash('#/new/')).toEqual({ page: 'home' });
    expect(routeFromHash('#/new/%E0%A4%A')).toEqual({ page: 'new' });
  });
});

describe("the board's column heights", () => {
  /** Cards of these heights, 8 apart, from the list's top. */
  const cards = (...heights: number[]) => {
    let top = 0;
    return heights.map((height) => {
      const card = { top, height };
      top += height + 8;
      return card;
    });
  };

  it('shows a column down to the middle of the card shown in half, and all of a column with no more', () => {
    expect(columnCardsHeight(cards(100, 200, 80, 90), 2.5)).toBe(100 + 8 + 200 + 8 + 40);
    expect(columnCardsHeight(cards(100, 200, 81), 2.5)).toBe(357); // rounded up, never cut short
    expect(columnCardsHeight(cards(100, 200), 2.5)).toBeUndefined();
    expect(columnCardsHeight(cards(100, 60), 1.5)).toBe(100 + 8 + 30);
    expect(columnCardsHeight(cards(100), 1.5)).toBeUndefined();
  });

  it('gives every column one height, the lowest of theirs, so the ones that scroll end on one line and none shows more than its share', () => {
    const tall = cards(200, 220, 180);
    const short = cards(120, 120, 120, 120);
    expect(boardCardsHeight([tall, short, cards(90)], 2.5)).toBe(columnCardsHeight(short, 2.5));
    expect(boardCardsHeight([tall, [], cards(90)], 2.5)).toBe(columnCardsHeight(tall, 2.5));
    expect(boardCardsHeight([cards(100, 100), []], 2.5)).toBeUndefined();
  });
});

describe('a chat in its project’s folder', () => {
  const withRoot: ConversationGroup[] = [{ id: 'p', name: 'Game', task: { goal: 'Ship', since: 1, root: '/work/game' } }, ...groups];
  const list = [conv('c1', { groupId: 'p' }), conv('c2', { groupId: 'task' }), conv('c3')];

  it('works there when its project’s folder is its working directory, as the sidebar’s list says', () => {
    expect(chatProjectFolder({ id: 'c1', settings: { cwd: '/work/game' } }, list, withRoot)).toBe('/work/game');
    // Its own folder (a chat from before the project had one), a project without a folder, no project.
    expect(chatProjectFolder({ id: 'c1', settings: { cwd: '/work/other' } }, list, withRoot)).toBeUndefined();
    expect(chatProjectFolder({ id: 'c2', settings: { cwd: '/work/game' } }, list, withRoot)).toBeUndefined();
    expect(chatProjectFolder({ id: 'c3', settings: { cwd: '/work/game' } }, list, withRoot)).toBeUndefined();
    // Until the list and groups have loaded.
    expect(chatProjectFolder({ id: 'c1', settings: { cwd: '/work/game' } }, undefined, withRoot)).toBeUndefined();
    expect(chatProjectFolder(undefined, list, withRoot)).toBeUndefined();
  });
});
