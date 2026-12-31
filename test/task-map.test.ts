/*
 * The project board's map of tasks (src/web/taskMap.ts): which relations it draws between tasks, where it puts
 * each task (layers, the order in each, waypoints for the lines that pass a layer), the lines' shapes and arrows from
 * the tasks' boxes, the map's own box scrolling (the sides past which there is more, a selected task shown whole), and
 * which tasks say they hold changes not shared with the project.
 */
import { describe, expect, it } from 'vitest';
import type { ConversationSummary, TaskCard, TaskLink } from '../src/shared/types';
import {
  ARROW,
  MAP_COMPACT_THRESHOLD,
  MAP_SIZES,
  MAP_ZOOM,
  arrowPath,
  clampZoom,
  classifyMapTask,
  classifyMapThread,
  countMapFilters,
  defaultMapDensity,
  effectiveMapCompact,
  filterMapTaskIds,
  fitZoom,
  hasUnshared,
  isSemanticCompact,
  isWaypoint,
  mapDetailsMode,
  mapEdgeKey,
  mapEdgeVisual,
  mapFocusTarget,
  mapFullscreenEscapeAction,
  mapLines,
  mapNodeDimmed,
  mapTaskFinished,
  mapTaskNeedsAttention,
  mapTaskVisible,
  moreToSee,
  refineFitZoom,
  relationsOf,
  resolveMapDensity,
  resolveMapFocus,
  scrollToShow,
  taskLineage,
  taskMapLayout,
  taskRelations,
  zoomPercent,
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
    // Discovery chats never share worktree changes into the project folder.
    expect(hasUnshared({ role: 'discovery', folder: true, unshared: true })).toBe(false);
    expect(hasUnshared(undefined)).toBe(false);
  });
});

describe('density, zoom, and fit-to-view helpers', () => {
  it('defaults to detailed on small graphs and compact once linked tasks reach the threshold', () => {
    expect(defaultMapDensity(0)).toBe('detailed');
    expect(defaultMapDensity(MAP_COMPACT_THRESHOLD - 1)).toBe('detailed');
    expect(defaultMapDensity(MAP_COMPACT_THRESHOLD)).toBe('compact');
    expect(defaultMapDensity(18)).toBe('compact');
  });

  it('clamps zoom scales into bounds, formats percentages, and detects semantic-compact zoom', () => {
    expect(clampZoom(0.1)).toBe(MAP_ZOOM.min);
    expect(clampZoom(2.5)).toBe(MAP_ZOOM.max);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(0.754)).toBe(0.75);
    expect(zoomPercent(0.68)).toBe(68);
    expect(isSemanticCompact(0.68)).toBe(true);
    expect(isSemanticCompact(0.69)).toBe(false);
  });

  it('computes fitZoom so the entire canvas fits inside the viewport without scaling above 100%, stays 100% when already fitting, and clamps semantic-compact refinements against hysteresis', () => {
    // Already fits (including exact match): returns 100% with no spurious shrink.
    expect(fitZoom(400, 300, 800, 600)).toBe(1);
    expect(fitZoom(800, 560, 800, 560)).toBe(1);
    // Wider than the viewport: floors to whole percent so it does not overflow by 1px.
    expect(fitZoom(1200, 400, 616, 560, 16)).toBe(0.5);
    // Very large graph: respects minimum zoom floor.
    expect(fitZoom(5000, 4000, 500, 400)).toBe(MAP_ZOOM.min);
    // Invalid sizes fall back to 1.
    expect(fitZoom(0, 400, 800, 600)).toBe(1);
    // Second-pass refinement after crossing into semantic-compact never oscillates back above semanticCompact.
    expect(refineFitZoom(0.64, 700, 300, 800, 350)).toBe(MAP_ZOOM.semanticCompact);
    expect(refineFitZoom(0.64, 1200, 300, 616, 560)).toBe(0.5);
    expect(refineFitZoom(0.85, 700, 300, 800, 350)).toBe(1);
  });

  it('resolves user density overrides and semantic zoom compaction', () => {
    expect(resolveMapDensity(3, null)).toBe('detailed');
    expect(resolveMapDensity(3, 'compact')).toBe('compact');
    expect(resolveMapDensity(10, 'detailed')).toBe('detailed');
    expect(effectiveMapCompact(3, 'detailed', 0.65)).toBe(true);
    expect(effectiveMapCompact(3, 'detailed', 0.85)).toBe(false);
    expect(effectiveMapCompact(10, null, 1)).toBe(true);
  });
});

describe('full upstream and downstream lineage', () => {
  it('traces transitive ancestors and descendants, separating direct 1-hop edges from 2-hop+ chain edges and excluding bypassing shortcuts', () => {
    // A -> B -> C -> D, plus a shortcut A -> C that bypasses B, and a sibling branch B -> E.
    const edges: MapEdge[] = [
      { from: 'a', to: 'b', forward: rel('a', 'b', 1) },
      { from: 'b', to: 'c', forward: rel('b', 'c', 2) },
      { from: 'c', to: 'd', forward: rel('c', 'd', 3) },
      { from: 'a', to: 'c', forward: rel('a', 'c', 4) },
      { from: 'b', to: 'e', forward: rel('b', 'e', 5) },
    ];
    const fromB = taskLineage('b', edges);
    expect([...fromB.upstream]).toEqual(['a']);
    expect([...fromB.downstream].sort()).toEqual(['c', 'd', 'e']);
    expect([...fromB.direct].sort()).toEqual(['a', 'c', 'e']);
    expect([...fromB.nodes].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect([...fromB.directEdges].sort()).toEqual([mapEdgeKey('a', 'b'), mapEdgeKey('b', 'c'), mapEdgeKey('b', 'e')]);
    // c -> d is part of B's downstream chain; shortcut a -> c bypasses B so it is NOT highlighted.
    expect([...fromB.chainEdges]).toEqual([mapEdgeKey('c', 'd')]);

    // Focusing D walks all the way back to A through C and B (and includes A -> C since C is an ancestor of D).
    const fromD = taskLineage('d', edges);
    expect([...fromD.upstream].sort()).toEqual(['a', 'b', 'c']);
    expect([...fromD.downstream]).toEqual([]);
    expect([...fromD.direct]).toEqual(['c']);
    expect([...fromD.directEdges]).toEqual([mapEdgeKey('c', 'd')]);
    expect([...fromD.chainEdges].sort()).toEqual([mapEdgeKey('a', 'b'), mapEdgeKey('a', 'c'), mapEdgeKey('b', 'c')]);
  });

  it('handles bidirectional/back-only edges, disconnected components, and cyclic raw inputs defensively without including focus in upstream/downstream', () => {
    const edges: MapEdge[] = [
      { from: 'a', to: 'b', back: rel('b', 'a', 1) },
      { from: 'b', to: 'a', forward: rel('b', 'a', 2) },
      { from: 'x', to: 'y', forward: rel('x', 'y', 3) },
    ];
    const fromA = taskLineage('a', edges);
    expect(fromA.upstream.has('a')).toBe(false);
    expect(fromA.downstream.has('a')).toBe(false);
    expect(fromA.nodes.has('b')).toBe(true);
    expect(fromA.nodes.has('x')).toBe(false);
    expect(fromA.nodes.has('y')).toBe(false);
  });

  it('returns only the focused task when it has no edges', () => {
    const solo = taskLineage('x', []);
    expect([...solo.nodes]).toEqual(['x']);
    expect(solo.upstream.size).toBe(0);
    expect(solo.downstream.size).toBe(0);
    expect(solo.directEdges.size).toBe(0);
    expect(solo.chainEdges.size).toBe(0);
  });

  it('maps edge roles, node roles, focus visibility, fullscreen details modes, and Escape actions accurately', () => {
    expect(mapEdgeVisual('direct')).toBe('on');
    expect(mapEdgeVisual('chain')).toBe('chain');
    expect(mapEdgeVisual('shortcut-bypass')).toBe('off');
    expect(mapEdgeVisual('unrelated')).toBe('off');
    expect(mapNodeDimmed('focus')).toBe(false);
    expect(mapNodeDimmed('direct')).toBe(false);
    expect(mapNodeDimmed('extended')).toBe(false);
    expect(mapNodeDimmed('unrelated')).toBe(true);

    const visible = new Set(['b', 'c']);
    expect(mapFocusTarget(true, false, false, false)).toBe('none');
    expect(resolveMapFocus('a', null, visible)).toBeNull();
    expect(resolveMapFocus('a', 'b', visible)).toBe('b');
    expect(resolveMapFocus('b', 'c', visible)).toBe('b');

    expect(mapDetailsMode(false, false, false)).toBe('hidden');
    expect(mapDetailsMode(false, false, true)).toBe('modal-drawer');
    expect(mapDetailsMode(true, false, true)).toBe('side-by-side');
    expect(mapDetailsMode(true, true, true)).toBe('modal-sheet');
    expect(mapFullscreenEscapeAction(false, true)).toBe('close-details');
    expect(mapFullscreenEscapeAction(false, false)).toBe('close-fullscreen');
    expect(mapFullscreenEscapeAction(true, true)).toBe('close-fullscreen');
  });
});

describe('status quick filters and isolation precedence', () => {
  const states = [
    { id: 'done', finished: true, attention: false },
    { id: 'doing', finished: false, attention: false },
    { id: 'stuck', finished: false, attention: true },
  ];

  it('filters all, active (unfinished), and needs-attention tasks with accurate counts, and lets isolation override status filters', () => {
    expect(countMapFilters(states)).toEqual({ all: 3, active: 2, attention: 1 });
    expect([...filterMapTaskIds(states, 'all')]).toEqual(['done', 'doing', 'stuck']);
    expect([...filterMapTaskIds(states, 'active')]).toEqual(['doing', 'stuck']);
    expect([...filterMapTaskIds(states, 'attention')]).toEqual(['stuck']);
    // Isolation overrides even the Attention filter so finished upstream tasks stay visible in the isolated chain.
    expect([...filterMapTaskIds(states, 'attention', new Set(['done', 'doing']))]).toEqual(['done', 'doing']);
    expect(mapTaskVisible('in-chain', 'attention', true, false)).toBe(true);
    expect(mapTaskVisible('outside-chain', 'all', false, true)).toBe(false);
  });

  it('classifies completed discovery chats as finished and not needing attention, while keeping active discovery chats visible', () => {
    // Completed discovery chat (execution tasks exist, idle, no active synthesis/plan):
    // always finished and never needs attention, even with a historical error or stale flags.
    const completedDisc = classifyMapTask({
      completedDiscovery: true,
      doneCards: false,
      doneByThread: false,
      held: false,
      openingError: false,
      stalled: false,
      unshared: false,
      hasDecision: false,
      lastError: true,
      hasBlockedCard: false,
      hasActionableWaiting: true,
      discoveryBriefNeedsUser: false,
    });
    expect(completedDisc).toEqual({ finished: true, attention: false });
    expect(mapTaskFinished(true, false, true, true, true)).toBe(true);
    expect(mapTaskNeedsAttention(true, true)).toBe(false);

    // Still-clarifying discovery chat (before execution tasks exist): stays Active, and surfaces in Needs attention
    // when awaiting user answer or when brief synthesis is ready/failed.
    const clarifyingIdle = classifyMapTask({
      completedDiscovery: false,
      doneCards: false,
      doneByThread: false,
      held: false,
      openingError: false,
      stalled: false,
      unshared: false,
      hasDecision: false,
      lastError: false,
      hasBlockedCard: false,
      hasActionableWaiting: false,
      discoveryBriefNeedsUser: false,
    });
    expect(clarifyingIdle).toEqual({ finished: false, attention: false });

    const clarifyingReadyBrief = classifyMapTask({
      completedDiscovery: false,
      doneCards: false,
      doneByThread: false,
      held: false,
      openingError: false,
      stalled: false,
      unshared: false,
      hasDecision: false,
      lastError: false,
      hasBlockedCard: false,
      hasActionableWaiting: false,
      discoveryBriefNeedsUser: true,
    });
    expect(clarifyingReadyBrief).toEqual({ finished: false, attention: true });

    // End-to-end filter counts with a completed discovery chat alongside one active/attention execution task:
    const mixed = [
      { id: 'disc', ...completedDisc },
      {
        id: 'exec-done',
        ...classifyMapTask({
          completedDiscovery: false,
          doneCards: true,
          doneByThread: true,
          held: false,
          openingError: false,
          stalled: false,
          unshared: false,
          hasDecision: false,
          lastError: false,
          hasBlockedCard: false,
          hasActionableWaiting: false,
        }),
      },
      {
        id: 'exec-work',
        ...classifyMapTask({
          completedDiscovery: false,
          doneCards: false,
          doneByThread: false,
          held: false,
          openingError: false,
          stalled: false,
          unshared: true,
          hasDecision: false,
          lastError: false,
          hasBlockedCard: false,
          hasActionableWaiting: false,
        }),
      },
    ];
    expect(countMapFilters(mixed)).toEqual({ all: 3, active: 1, attention: 1 });
    expect([...filterMapTaskIds(mixed, 'all')]).toEqual(['disc', 'exec-done', 'exec-work']);
    expect([...filterMapTaskIds(mixed, 'active')]).toEqual(['exec-work']);
    expect([...filterMapTaskIds(mixed, 'attention')]).toEqual(['exec-work']);
  });

  it('kills single-signal mutations in classifyMapTask for doneByThread and every attention input', () => {
    const clean = {
      completedDiscovery: false,
      doneCards: false,
      doneByThread: false,
      held: false,
      openingError: false,
      stalled: false,
      unshared: false,
      hasDecision: false,
      lastError: false,
      hasBlockedCard: false,
      hasActionableWaiting: false,
      discoveryBriefNeedsUser: false,
    };
    expect(classifyMapTask(clean)).toEqual({ finished: false, attention: false });
    // doneByThread alone (without doneCards) marks an execution task finished when unblocked.
    expect(classifyMapTask({ ...clean, doneByThread: true })).toEqual({ finished: true, attention: false });
    expect(classifyMapTask({ ...clean, doneByThread: true, held: true })).toEqual({ finished: false, attention: false });
    // Each attention signal on its own triggers attention when not a completed discovery chat,
    // and is suppressed when completedDiscovery is true.
    for (const key of [
      'hasDecision',
      'lastError',
      'openingError',
      'stalled',
      'unshared',
      'hasBlockedCard',
      'hasActionableWaiting',
      'discoveryBriefNeedsUser',
    ] as const) {
      expect(classifyMapTask({ ...clean, [key]: true }).attention, `${key} active`).toBe(true);
      expect(classifyMapTask({ ...clean, completedDiscovery: true, [key]: true }), `${key} completed discovery`).toEqual({
        finished: true,
        attention: false,
      });
    }
  });

  it('classifies project threads via classifyMapThread with ChatView parity across stale flags, active turns, synthesis, and plans', () => {
    const baseConv = (id: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
      id,
      title: id,
      createdAt: 1,
      updatedAt: 1,
      agents: [{ name: 'Lead', provider: 'claude' }],
      running: false,
      ...over,
    });

    // Completed discovery chat: finished & no attention even with stale handedBack, blocked, asking, lastStatus: 'error', or legacy waiting.
    for (const stale of [
      {},
      { handedBack: true, handBackReason: 'budget' as const },
      { blocked: true },
      { asking: true },
      { lastStatus: 'error' as const },
    ]) {
      expect(
        classifyMapThread({
          conv: baseConv('disc', { taskRole: 'discovery', ...stale }),
          meta: { role: 'discovery' },
          seenAt: 1,
          cards: [],
          waitingCount: 34,
          hasExecutionTasks: true,
        }),
        JSON.stringify(stale),
      ).toEqual({ id: 'disc', finished: true, attention: false });
    }

    // Live activity (running / waiting approval / queued) keeps a 'with-tasks' discovery chat active.
    expect(
      classifyMapThread({
        conv: baseConv('disc', { taskRole: 'discovery', running: true }),
        meta: { role: 'discovery' },
        seenAt: 1,
        cards: [],
        waitingCount: 0,
        hasExecutionTasks: true,
      }),
    ).toEqual({ id: 'disc', finished: false, attention: false });
    expect(
      classifyMapThread({
        conv: baseConv('disc', { taskRole: 'discovery', waiting: true }),
        meta: { role: 'discovery' },
        seenAt: 1,
        cards: [],
        waitingCount: 0,
        hasExecutionTasks: true,
      }),
    ).toEqual({ id: 'disc', finished: false, attention: true });

    // Active brief synthesis or pending initial plan keeps discovery out of completed state (matching ChatView).
    expect(
      classifyMapThread({
        conv: baseConv('disc', { taskRole: 'discovery' }),
        meta: { role: 'discovery', briefSynthesisState: 'synthesizing' },
        seenAt: 1,
        cards: [],
        waitingCount: 0,
        hasExecutionTasks: true,
      }),
    ).toEqual({ id: 'disc', finished: false, attention: false });
    expect(
      classifyMapThread({
        conv: baseConv('disc', { taskRole: 'discovery' }),
        meta: { role: 'discovery', briefSynthesisState: 'ready' },
        seenAt: 1,
        cards: [],
        waitingCount: 0,
        hasExecutionTasks: true,
      }),
    ).toEqual({ id: 'disc', finished: false, attention: true });
    expect(
      classifyMapThread({
        conv: baseConv('disc', { taskRole: 'discovery' }),
        meta: { role: 'discovery', briefSynthesisState: 'failed' },
        seenAt: 1,
        cards: [],
        waitingCount: 0,
        hasExecutionTasks: true,
      }),
    ).toEqual({ id: 'disc', finished: false, attention: true });
    expect(
      classifyMapThread({
        conv: baseConv('disc', { taskRole: 'discovery' }),
        meta: { role: 'discovery' },
        seenAt: 1,
        cards: [],
        waitingCount: 0,
        hasExecutionTasks: true,
        planState: 'proposed',
      }),
    ).toEqual({ id: 'disc', finished: false, attention: false });

    // Pre-execution discovery chat awaiting the user's answer stays in both Active and Needs attention.
    expect(
      classifyMapThread({
        conv: baseConv('disc', { taskRole: 'discovery', asking: true }),
        meta: { role: 'discovery' },
        seenAt: 1,
        cards: [],
        waitingCount: 0,
        hasExecutionTasks: false,
      }),
    ).toEqual({ id: 'disc', finished: false, attention: true });

    // Cardless execution task finished by server `meta.finished` is finished (not Active, not Attention).
    expect(
      classifyMapThread({
        conv: baseConv('exec', { lastStatus: 'done' }),
        meta: { finished: true },
        seenAt: 1,
        cards: [],
        waitingCount: 0,
        hasExecutionTasks: true,
      }),
    ).toEqual({ id: 'exec', finished: true, attention: false });
  });
});
