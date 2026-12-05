/*
 * The project board's map of tasks (src/web/taskMap.ts): which relations it draws between tasks, where it puts
 * each task (layers, the order in each, waypoints for the lines that pass a layer), the lines' shapes and arrows from
 * the tasks' boxes, the map's own box scrolling (the sides past which there is more, a selected task shown whole), the
 * view remembered in this browser, and which tasks say they hold changes not shared with the project.
 */
import { describe, expect, it } from 'vitest';
import type { ConversationSummary, TaskCard, TaskLink } from '../src/shared/types';
import {
  ARROW,
  MAP_SIZES,
  TASK_VIEW_KEY,
  arrowPath,
  hasUnshared,
  isWaypoint,
  lastTaskView,
  mapLines,
  moreToSee,
  relationsOf,
  rememberTaskView,
  scrollToShow,
  taskMapLayout,
  taskRelations,
  type Box,
  type MapEdge,
  type TaskRelation,
} from '../src/web/taskMap';

const thread = (id: string, over: Partial<ConversationSummary> = {}): Pick<ConversationSummary, 'id' | 'createdAt' | 'branchFrom'> => ({
  id,
  createdAt: Number(id.replace(/\D/g, '')) || 1,
  ...over,
});
const link = (from: string, to: string, count: number, first: number, last = first): TaskLink => ({ from, to, count, first, last });
const card = (id: string, over: Partial<TaskCard>): TaskCard => ({
  id,
  title: id,
  status: 'todo',
  author: { kind: 'user' },
  createdAt: 1,
  updatedAt: 1,
  ...over,
});
const agent = (threadId: string) => ({ kind: 'agent' as const, name: 'Ann', threadId });
/** Messages only, `from` to `to`, at `first`. */
const rel = (from: string, to: string, first: number, over: Partial<TaskRelation> = {}): TaskRelation => ({
  from,
  to,
  messages: 1,
  cards: 0,
  branch: false,
  depends: false,
  first,
  last: first,
  ...over,
});

/** How many pairs of lines cross between two neighbouring layers (lines between them only). */
function crossings(layers: string[][], edges: MapEdge[]): number {
  let n = 0;
  for (let i = 0; i + 1 < layers.length; i++) {
    const at = (id: string, layer: number) => layers[layer]!.indexOf(id);
    const segments: [number, number][] = [];
    for (const e of edges) {
      const chain = [e.from, ...(e.via ?? []), e.to];
      for (let k = 1; k < chain.length; k++) {
        const [a, b] = [at(chain[k - 1]!, i), at(chain[k]!, i + 1)];
        if (a >= 0 && b >= 0) segments.push([a, b]);
      }
    }
    for (const [a, b] of segments) for (const [c, d] of segments) if (a < c && b > d) n++;
  }
  return n;
}

describe('the relations between a project’s tasks', () => {
  const threads = ['t1', 't2', 't3', 't4'].map((id) => thread(id));

  it('counts the messages sent by name, one relation for each way between two tasks, the earliest first', () => {
    const relations = taskRelations(threads, [link('t2', 't3', 2, 50, 70), link('t1', 't2', 3, 10, 40), link('t2', 't1', 1, 20)], []);
    expect(relations).toEqual([
      { from: 't1', to: 't2', messages: 3, cards: 0, branch: false, depends: false, first: 10, last: 40 },
      { from: 't2', to: 't1', messages: 1, cards: 0, branch: false, depends: false, first: 20, last: 20 },
      { from: 't2', to: 't3', messages: 2, cards: 0, branch: false, depends: false, first: 50, last: 70 },
    ]);
  });

  it('counts a card a task’s members added or last changed for another task, once for each of them: its author as of when it was added, another as of its last change', () => {
    const cards = [
      // Added by t1's members for t2, then changed by t3's: both reached t2.
      card('c1', { threadId: 't2', author: agent('t1'), source: { threadId: 't3', messageId: 'm' }, createdAt: 5, updatedAt: 9 }),
      // Added and changed by t1's members, for t2: one card.
      card('c2', { threadId: 't2', author: agent('t1'), source: { threadId: 't1', messageId: 'm' }, createdAt: 6, updatedAt: 7 }),
      // Its own, the user's, nobody's, or a task's no longer in the project: none.
      card('c3', { threadId: 't2', author: agent('t2') }),
      card('c4', { threadId: 't2' }),
      card('c5', { author: agent('t1') }),
      card('c6', { threadId: 't2', author: agent('gone') }),
    ];
    expect(taskRelations(threads, [link('t1', 't2', 1, 1)], cards)).toEqual([
      { from: 't1', to: 't2', messages: 1, cards: 2, branch: false, depends: false, first: 1, last: 6 },
      // t3 changed it after it was added: never as early as t1's adding it.
      { from: 't3', to: 't2', messages: 0, cards: 1, branch: false, depends: false, first: 9, last: 9 },
    ]);
    // The user's later change of a card (moved to Done, renamed: its updatedAt) moves no author's line.
    const moved = cards.map((c) => (c.id === 'c1' ? c : { ...c, updatedAt: 1000 }));
    expect(taskRelations(threads, [link('t1', 't2', 1, 1)], moved)).toEqual(taskRelations(threads, [link('t1', 't2', 1, 1)], cards));
  });

  it('draws what each task depends on, from the task it depends on, as of when it was made, and only between tasks of the project', () => {
    const made = [thread('t1'), thread('t2', { createdAt: 20 }), thread('t3', { createdAt: 30 })];
    const depends = new Map([
      ['t2', ['t1']],
      ['t3', ['t1', 't2', 'gone', 't3']],
    ]);
    expect(taskRelations(made, [link('t1', 't2', 2, 25)], [], depends)).toEqual([
      { from: 't1', to: 't2', messages: 2, cards: 0, branch: false, depends: true, first: 20, last: 25 },
      { from: 't1', to: 't3', messages: 0, cards: 0, branch: false, depends: true, first: 30, last: 30 },
      { from: 't2', to: 't3', messages: 0, cards: 0, branch: false, depends: true, first: 30, last: 30 },
    ]);
  });

  it('draws a branch from the chat it came from, but not one that started a topic of its own', () => {
    const branched = [
      thread('t1'),
      thread('t2', { createdAt: 30, branchFrom: { id: 't1', title: 'T1' } }),
      thread('t3', { createdAt: 40, branchFrom: { id: 't1', title: 'T1', independent: true } }),
      thread('t4', { createdAt: 50, branchFrom: { id: 'elsewhere', title: 'Out' } }),
    ];
    expect(taskRelations(branched, [], [])).toEqual([
      { from: 't1', to: 't2', messages: 0, cards: 0, branch: true, depends: false, first: 30, last: 30 },
    ]);
  });

  it('leaves out a task no longer in the project, and a task’s messages to itself', () => {
    expect(taskRelations(threads, [link('t1', 'gone', 4, 1), link('gone', 't1', 1, 1), link('t1', 't1', 2, 1)], [])).toEqual([]);
  });

  it('lists one task’s relations each way, the latest first, but not a dependency alone', () => {
    const relations = [
      rel('a', 'b', 1, { last: 5 }),
      rel('a', 'c', 2, { last: 9 }),
      rel('c', 'a', 3),
      rel('b', 'c', 4),
      rel('d', 'a', 5, { messages: 0, depends: true }),
      rel('a', 'e', 6, { messages: 0, depends: true, cards: 1 }),
    ];
    expect(relationsOf('a', relations)).toEqual({ sends: [relations[1], relations[5], relations[0]], receives: [relations[2]] });
    expect(relationsOf('z', relations)).toEqual({ sends: [], receives: [] });
  });
});

describe('the map’s layout', () => {
  it('puts each task after those that reached it, and lists apart the tasks that reached none', () => {
    const layout = taskMapLayout(['a', 'b', 'c', 'd'], [rel('a', 'b', 1), rel('b', 'c', 2)]);
    expect(layout.layers).toEqual([['a'], ['b'], ['c']]);
    expect(layout.unlinked).toEqual(['d']);
    expect(layout.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['a>b', 'b>c']);
  });

  it('draws one line for two tasks that reached each other, from the one that reached the other first', () => {
    const there = rel('a', 'b', 20);
    const back = rel('b', 'a', 10);
    const { layers, edges } = taskMapLayout(['a', 'b'], [back, there]);
    expect(edges).toEqual([{ from: 'b', to: 'a', forward: back, back: there }]);
    expect(layers).toEqual([['b'], ['a']]);
  });

  it('draws a branch from the chat it came from, even after a message the other way', () => {
    const message = rel('b', 'a', 1);
    const branch = rel('a', 'b', 5, { messages: 0, branch: true });
    expect(taskMapLayout(['a', 'b'], [message, branch]).edges).toEqual([{ from: 'a', to: 'b', forward: branch, back: message }]);
  });

  it('draws a dependency from the task depended on, even after a branch and a message the other way', () => {
    const message = rel('b', 'a', 1);
    const branch = rel('b', 'a', 2, { messages: 0, branch: true });
    const depends = rel('a', 'b', 9, { messages: 0, depends: true });
    expect(taskMapLayout(['a', 'b'], [message, depends]).edges).toEqual([{ from: 'a', to: 'b', forward: depends, back: message }]);
    expect(taskMapLayout(['a', 'b'], [branch, depends]).edges).toEqual([{ from: 'a', to: 'b', forward: depends, back: branch }]);
  });

  it('places the dependencies first and never turns one: a message that would close a loop with them is turned instead', () => {
    // a → b → c by messages, then a depends on c (c → a): the line b → c is the one turned.
    const ab = rel('a', 'b', 1);
    const bc = rel('b', 'c', 2);
    const ca = rel('c', 'a', 3, { messages: 0, depends: true });
    const { layers, edges } = taskMapLayout(['a', 'b', 'c'], [ab, bc, ca]);
    expect(edges.map((e) => `${e.from}>${e.to}`).sort()).toEqual(['a>b', 'c>a', 'c>b']);
    expect(edges.find((e) => e.from === 'c' && e.to === 'a')!.forward).toBe(ca);
    const turned = edges.find((e) => e.from === 'c' && e.to === 'b')!;
    expect(turned.forward).toBeUndefined();
    expect(turned.back).toBe(bc);
    // c → b passes a's layer through a gap.
    expect(layers.map((ids) => ids.filter((id) => !isWaypoint(id)))).toEqual([['c'], ['a'], ['b']]);
    expect(turned.via).toHaveLength(1);
  });

  it('draws the line that would close a loop the other way, so every line goes to a later layer', () => {
    const relations = [rel('a', 'b', 1), rel('b', 'c', 2), rel('c', 'a', 3)];
    const { layers, edges } = taskMapLayout(['a', 'b', 'c'], relations);
    const layerOf = (id: string) => layers.findIndex((ids) => ids.includes(id));
    const closing = edges.find((e) => e.from === 'a' && e.to === 'c')!;
    expect(closing.back).toBe(relations[2]);
    expect(closing.forward).toBeUndefined();
    for (const e of edges) expect(layerOf(e.from)).toBeLessThan(layerOf(e.to));
  });

  it('moves a task that only reached others up to just before the first of them', () => {
    // x reached only d, which comes after a → b → c: x goes in c's layer, not in a's.
    const { layers } = taskMapLayout(['a', 'b', 'c', 'd', 'x'], [rel('a', 'b', 1), rel('b', 'c', 2), rel('c', 'd', 3), rel('x', 'd', 4)]);
    expect(layers).toEqual([['a'], ['b'], ['c', 'x'], ['d']]);
  });

  it('passes a line through a waypoint in each layer between its tasks', () => {
    const { layers, edges } = taskMapLayout(['a', 'b', 'c', 'd'], [rel('a', 'b', 1), rel('b', 'c', 2), rel('c', 'd', 3), rel('a', 'd', 4)]);
    const long = edges.find((e) => e.from === 'a' && e.to === 'd')!;
    expect(long.via).toHaveLength(2);
    expect(long.via!.every(isWaypoint)).toBe(true);
    expect(layers[1]).toContain(long.via![0]);
    expect(layers[2]).toContain(long.via![1]);
    expect(edges.filter((e) => e !== long).every((e) => !e.via)).toBe(true);
    expect(['a', 'b', 'c', 'd'].some(isWaypoint)).toBe(false);
  });

  it('orders each layer so that lines do not cross where they need not, the same way each time', () => {
    // In the project's order, a1 → b2 and a2 → b1 would cross.
    const relations = [rel('a1', 'b2', 1), rel('a2', 'b1', 2), rel('a3', 'b3', 3)];
    const order = ['a1', 'a2', 'a3', 'b1', 'b2', 'b3'];
    const layout = taskMapLayout(order, relations);
    expect(crossings(layout.layers, layout.edges)).toBe(0);
    expect(taskMapLayout(order, relations)).toEqual(layout);
  });

  it('keeps the project’s order among tasks with nothing to choose between them', () => {
    expect(taskMapLayout(['a', 'b', 'c'], [rel('a', 'c', 1), rel('b', 'c', 2)]).layers).toEqual([['a', 'b'], ['c']]);
  });

  it('has nothing to draw without relations, or with relations of tasks no longer in it', () => {
    expect(taskMapLayout(['a', 'b'], [])).toEqual({ layers: [], unlinked: ['a', 'b'], edges: [] });
    expect(taskMapLayout(['a'], [rel('a', 'gone', 1)])).toEqual({ layers: [], unlinked: ['a'], edges: [] });
  });
});

describe('the map’s box', () => {
  const scrolled = (scrollLeft: number, scrollTop: number) => ({
    scrollLeft,
    scrollTop,
    scrollWidth: 800,
    scrollHeight: 900,
    clientWidth: 300,
    clientHeight: 400,
  });

  it('has more past a side only where it scrolls that way, but for a pixel’s rounding', () => {
    expect(moreToSee(scrolled(0, 0))).toEqual({ left: false, right: true, top: false, bottom: true });
    expect(moreToSee(scrolled(250, 300))).toEqual({ left: true, right: true, top: true, bottom: true });
    expect(moreToSee(scrolled(499.5, 500))).toEqual({ left: true, right: false, top: true, bottom: false });
    expect(moreToSee(scrolled(1, 0.5))).toEqual({ left: false, right: true, top: false, bottom: true });
    // A map that fits: nothing anywhere.
    const fits = { scrollLeft: 0, scrollTop: 0, scrollWidth: 300, scrollHeight: 200, clientWidth: 300, clientHeight: 200 };
    expect(moreToSee(fits)).toEqual({ left: false, right: false, top: false, bottom: false });
  });

  it('scrolls to show a selected task whole, as little as it takes, nowhere when it shows already', () => {
    const task = (left: number, top: number, width = 160, height = 60): Box => ({ left, top, right: left + width, bottom: top + height });
    // Shown already: where it is.
    expect(scrollToShow(scrolled(100, 100), task(150, 200))).toEqual({ left: 100, top: 100 });
    // Past the right and below: its right and bottom edges come in, clear of the sides' fades.
    const room = MAP_SIZES.fade + 8;
    expect(scrollToShow(scrolled(0, 0), task(500, 600))).toEqual({ left: 500 + 160 + room - 300, top: 600 + 60 + room - 400 });
    // Before the left and above: its left and top edges come in.
    expect(scrollToShow(scrolled(400, 500), task(200, 100))).toEqual({ left: 200 - room, top: 100 - room });
    // Shown, but under a side's fade: out from under it.
    expect(scrollToShow(scrolled(100, 100), task(100 + 300 - 160 - 10, 200))).toEqual({ left: 100 + room - 10, top: 100 });
    // Larger than the box shows: from its top left.
    expect(scrollToShow(scrolled(0, 0), task(100, 300, 400, 500))).toEqual({ left: 100 - room, top: 300 - room });
    // Never past what the box holds.
    expect(scrollToShow(scrolled(300, 300), task(4, 4))).toEqual({ left: 0, top: 0 });
    expect(scrollToShow(scrolled(0, 0), task(700, 880, 100, 20))).toEqual({ left: 500, top: 500 });
    expect(scrollToShow(scrolled(0, 0), task(10, 10), 0)).toEqual({ left: 0, top: 0 });
  });
});

describe('the map’s lines', () => {
  const box = (left: number, top: number, width = 100, height = 60): Box => ({ left, top, right: left + width, bottom: top + height });

  it('curves from the right of the upstream task to the left of the downstream one, its arrows into each that received', () => {
    const boxes = new Map([
      ['a', box(0, 0)],
      ['b', box(200, 0)],
    ]);
    const [one] = mapLines(boxes, [{ from: 'a', to: 'b', forward: rel('a', 'b', 1) }]);
    expect(one).toEqual({
      from: 'a',
      to: 'b',
      d: `M100 30 C146.5 30 146.5 30 ${200 - ARROW} 30`,
      arrows: [{ x: 200, y: 30, dir: 1 }],
      weight: 1,
      dashed: false,
      dotted: false,
    });
    const [both] = mapLines(boxes, [{ from: 'a', to: 'b', forward: rel('a', 'b', 1), back: rel('b', 'a', 2) }]);
    expect(both!.d.startsWith(`M${100 + ARROW} 30 `)).toBe(true);
    expect(both!.arrows).toEqual([
      { x: 200, y: 30, dir: 1 },
      { x: 100, y: 30, dir: -1 },
    ]);
  });

  it('shares a task’s side between its lines, in the order of where they go', () => {
    const boxes = new Map([
      ['a', box(0, 0, 100, 90)],
      ['low', box(200, 200)],
      ['high', box(200, -200)],
    ]);
    const lines = mapLines(boxes, [
      { from: 'a', to: 'low', forward: rel('a', 'low', 1) },
      { from: 'a', to: 'high', forward: rel('a', 'high', 2) },
    ]);
    // The line going up leaves from higher on the side.
    expect(lines.map((l) => l.d.split(' ').slice(0, 2).join(' '))).toEqual(['M100 60', 'M100 30']);
  });

  it('runs a line straight across each waypoint, level where it meets it', () => {
    const boxes = new Map([
      ['a', box(0, 0)],
      ['w', box(200, 100, 100, 8)],
      ['b', box(400, 0)],
    ]);
    const [line] = mapLines(boxes, [{ from: 'a', to: 'b', forward: rel('a', 'b', 1), via: ['w'] }]);
    expect(line!.d).toBe(`M100 30 C150 30 150 104 200 104 H300 C346.5 104 346.5 30 ${400 - ARROW} 30`);
  });

  it('is thicker the more went between two tasks, and dashed when nothing but a branch did', () => {
    const boxes = new Map([
      ['a', box(0, 0)],
      ['b', box(200, 0)],
    ]);
    const weight = (forward: Partial<TaskRelation>, back?: Partial<TaskRelation>) =>
      mapLines(boxes, [{ from: 'a', to: 'b', forward: rel('a', 'b', 1, forward), ...(back ? { back: rel('b', 'a', 1, back) } : {}) }])[0]!;
    expect(weight({ messages: 2 }).weight).toBe(1);
    expect(weight({ messages: 1, cards: 1 }, { messages: 1 }).weight).toBe(2);
    expect(weight({ messages: 9, branch: true }).weight).toBe(3);
    expect(weight({ messages: 0, branch: true }).dashed).toBe(true);
    expect(weight({ messages: 0, branch: true }, { messages: 1 }).dashed).toBe(false);
  });

  it('is dotted when one task depends on the other and nothing went between them yet, and not once something did', () => {
    const boxes = new Map([
      ['a', box(0, 0)],
      ['b', box(200, 0)],
    ]);
    const line = (forward: Partial<TaskRelation>, back?: Partial<TaskRelation>) =>
      mapLines(boxes, [{ from: 'a', to: 'b', forward: rel('a', 'b', 1, forward), ...(back ? { back: rel('b', 'a', 1, back) } : {}) }])[0]!;
    const waiting = line({ messages: 0, depends: true });
    expect([waiting.dotted, waiting.dashed, waiting.weight]).toEqual([true, false, 1]);
    // Its arrow points to the task that waits.
    expect(waiting.arrows).toHaveLength(1);
    expect(line({ messages: 2, depends: true }).dotted).toBe(false);
    expect(line({ messages: 0, depends: true }, { messages: 1 }).dotted).toBe(false);
    expect(line({ messages: 0, depends: true }, { messages: 0, cards: 1 }).dotted).toBe(false);
    const branched = line({ messages: 0, depends: true, branch: true });
    expect([branched.dotted, branched.dashed]).toEqual([false, true]);
  });

  it('draws nothing for a line whose task is not on the page', () => {
    expect(mapLines(new Map([['a', box(0, 0)]]), [{ from: 'a', to: 'b' }])).toEqual([]);
  });

  it('draws an arrowhead with its tip on the task’s edge', () => {
    expect(arrowPath({ x: 50, y: 10, dir: 1 })).toBe(`M50 10 L${50 - ARROW} 6 L${50 - ARROW} 14 Z`);
    expect(arrowPath({ x: 50, y: 10, dir: -1 })).toBe(`M50 10 L${50 + ARROW} 6 L${50 + ARROW} 14 Z`);
  });
});

describe('the view the board’s tasks show in', () => {
  const storage = () => {
    const saved = new Map<string, string>();
    return { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), saved };
  };

  it('is the map until the list is chosen, and then the list in this browser', () => {
    const store = storage();
    expect(lastTaskView(store)).toBe('map');
    rememberTaskView('list', store);
    expect(store.saved.get(TASK_VIEW_KEY)).toBe('list');
    expect(lastTaskView(store)).toBe('list');
    rememberTaskView('map', store);
    expect(lastTaskView(store)).toBe('map');
  });

  it('is the map when the browser keeps nothing, or something else', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(lastTaskView(broken)).toBe('map');
    expect(() => rememberTaskView('list', broken)).not.toThrow();
    expect(lastTaskView(undefined)).toBe('map');
    const odd = storage();
    odd.setItem(TASK_VIEW_KEY, 'grid');
    expect(lastTaskView(odd)).toBe('map');
  });
});

describe('unshared changes', () => {
  it("marks a task, on its box and its row, only while its team in the project's folder holds changes not shared", () => {
    expect(hasUnshared({ folder: true, unshared: true })).toBe(true);
    // Shared, or nothing to share.
    expect(hasUnshared({ folder: true, unshared: false })).toBe(false);
    // Not known yet (a chat from before it was kept): its row still offers Share, but says nothing it does not know.
    expect(hasUnshared({ folder: true })).toBe(false);
    // Not in the project's folder: nothing of its can be shared with the project.
    expect(hasUnshared({ unshared: true })).toBe(false);
    expect(hasUnshared({ folder: false, unshared: true })).toBe(false);
    expect(hasUnshared(undefined)).toBe(false);
  });
});
