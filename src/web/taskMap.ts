import type { DependsGraph } from '../shared/taskDepends';
import type { ConversationSummary, TaskCard, TaskLink, TaskThread } from '../shared/types';

/*
 * The project board's map of tasks (`components/TaskMap.tsx`, design 10.8): how a project's tasks reach each
 * other, drawn as a graph. What it draws is the board's own: the messages a task sent another by name
 * (`TaskBoard.links`, over every message the project keeps), the cards a task's members wrote that another task
 * handles, the chats branched from another chat of the project, and the tasks each one depends on
 * (`TaskThread.dependsOn`, the user's or the lead member's plan's), drawn as soon as they are said. Pure: the relations, where each task goes
 * (in columns, the tasks that reached others left of those they reached; or in one column on a narrow screen,
 * the lines beside it in lanes), and the lines' shapes from where the page put the tasks.
 */

/** What went one way between two tasks of a project. */
export interface TaskRelation {
  /** The task it came from, and the task it reached. */
  from: string;
  to: string;
  /** Messages `from` sent `to` by name. */
  messages: number;
  /** Cards `from`'s members added or last changed that `to` handles. */
  cards: number;
  /** `to` was branched from `from`. */
  branch: boolean;
  /** `to` depends on `from` (`TaskThread.dependsOn`). */
  depends: boolean;
  /** When the first and the latest of it happened. */
  first: number;
  last: number;
}

/**
 * Whether a task's team holds changes not shared with the project yet: its row in the list says so beside Share with
 * the project, and its box in the map with a short mark. Only a task in the project's folder has any, and only once it
 * is known (`unshared` absent: a chat from before it was kept, which the row still offers to share).
 */
export function hasUnshared(thread: Pick<TaskThread, 'folder' | 'unshared'> | undefined): boolean {
  return Boolean(thread?.folder && thread.unshared);
}

/**
 * Every relation between the project's tasks (`threads`, the chats in it now), one for each way between two of
 * them, the earliest first: the messages sent by name (`links`), the cards one task's members wrote for another
 * (added or last changed: `TaskCard.author`, `TaskCard.source`, as of when the card was added: a later change of
 * the user's moves no line), a chat branched from another (not one that started an independent topic), and what
 * each task depends on (`depends`, as of when the task was made).
 */
export function taskRelations(
  threads: readonly Pick<ConversationSummary, 'id' | 'createdAt' | 'branchFrom'>[],
  links: readonly TaskLink[],
  cards: readonly TaskCard[],
  depends: DependsGraph = new Map(),
): TaskRelation[] {
  const order = new Map(threads.map((thread, index) => [thread.id, index]));
  const relations = new Map<string, TaskRelation>();
  const add = (from: string, to: string, first: number, last: number, change: (relation: TaskRelation) => void) => {
    if (from === to || !order.has(from) || !order.has(to)) return;
    const key = `${from}\n${to}`;
    let relation = relations.get(key);
    if (!relation) relations.set(key, (relation = { from, to, messages: 0, cards: 0, branch: false, depends: false, first, last }));
    relation.first = Math.min(relation.first, first);
    relation.last = Math.max(relation.last, last);
    change(relation);
  };
  for (const link of links) add(link.from, link.to, link.first, link.last, (r) => (r.messages += link.count));
  for (const card of cards) {
    if (!card.threadId) continue;
    // Its author wrote it when it was added; another task that changed it since, when it last changed (the
    // nearest time the board has: the user's later moves change it too, never to before that task's change).
    const author = card.author.kind === 'agent' ? card.author.threadId : undefined;
    if (author) add(author, card.threadId, card.createdAt, card.createdAt, (r) => r.cards++);
    const changer = card.source?.threadId;
    if (changer && changer !== author) add(changer, card.threadId, card.updatedAt, card.updatedAt, (r) => r.cards++);
  }
  for (const thread of threads) {
    const parent = thread.branchFrom;
    if (parent && !parent.independent) add(parent.id, thread.id, thread.createdAt, thread.createdAt, (r) => (r.branch = true));
    for (const on of depends.get(thread.id) ?? []) add(on, thread.id, thread.createdAt, thread.createdAt, (r) => (r.depends = true));
  }
  const rank = (id: string) => order.get(id)!;
  return [...relations.values()].sort((a, b) => a.first - b.first || rank(a.from) - rank(b.from) || rank(a.to) - rank(b.to));
}

/**
 * The relations of one task: what it sent or wrote for others, and what reached it, the latest first; a
 * dependency alone is none of them (the task's own `dependsOn` says it).
 */
export function relationsOf(id: string, relations: readonly TaskRelation[]): { sends: TaskRelation[]; receives: TaskRelation[] } {
  const latest = (a: TaskRelation, b: TaskRelation) => b.last - a.last;
  const went = relations.filter((r) => r.messages || r.cards || r.branch);
  return {
    sends: went.filter((r) => r.from === id).sort(latest),
    receives: went.filter((r) => r.to === id).sort(latest),
  };
}

/** A line of the map: two tasks that reached each other, `from` drawn upstream of `to`, and what went each way. */
export interface MapEdge {
  from: string;
  to: string;
  /** What went from `from` to `to` (an arrow into `to`), and what went back (an arrow into `from`). */
  forward?: TaskRelation;
  back?: TaskRelation;
  /** The waypoints it goes through, in the layers between its two tasks, upstream first (in columns only). */
  via?: string[];
}

/** A waypoint's id begins with this: no task's does. */
export const WAYPOINT = '\u0000';

/** Whether an id in a layer is a waypoint of a line, not a task. */
export const isWaypoint = (id: string) => id.startsWith(WAYPOINT);

export interface MapLayout {
  /**
   * The tasks that reached another or were reached, in layers, upstream first: each layer a column on a wide screen.
   * Among them, the waypoints of the lines that pass a layer (`isWaypoint()`), for the columns only.
   */
  layers: string[][];
  /** The tasks no other task reached and that reached none, in the project's order. */
  unlinked: string[];
  edges: MapEdge[];
}

/**
 * Where the map puts each task (`order`: the project's tasks, oldest first). Each pair of tasks that reached each
 * other is one line, drawn from the task the other depends on, else from the chat branched from, else from the
 * task that reached the other first, unless that would close a loop (dependencies, which never form one, are
 * drawn first, so never turned); each task goes in the layer after the last of the tasks drawn into it, then a
 * task drawn into others moves up to the layer just before the nearest of them; within a layer, near the tasks
 * it is drawn to, so that fewer lines cross. The same relations always give the same map.
 */
export function taskMapLayout(order: readonly string[], relations: readonly TaskRelation[]): MapLayout {
  const rank = new Map(order.map((id, index) => [id, index]));
  const pairs = new Map<string, MapEdge & { first: number }>();
  const upstream = (r: TaskRelation, other: TaskRelation | undefined) =>
    !other ||
    (r.depends !== other.depends
      ? r.depends
      : r.branch !== other.branch
        ? r.branch
        : r.first !== other.first
          ? r.first < other.first
          : rank.get(r.from)! < rank.get(other.from)!);
  for (const r of relations) {
    if (!rank.has(r.from) || !rank.has(r.to) || r.from === r.to) continue;
    const key = rank.get(r.from)! < rank.get(r.to)! ? `${r.from}\n${r.to}` : `${r.to}\n${r.from}`;
    const other = pairs.get(key)?.forward;
    pairs.set(
      key,
      upstream(r, other)
        ? { from: r.from, to: r.to, forward: r, ...(other ? { back: other } : {}), first: Math.min(r.first, other?.first ?? Infinity) }
        : { from: other!.from, to: other!.to, forward: other!, back: r, first: Math.min(r.first, other!.first) },
    );
  }
  const sorted = [...pairs.values()].sort(
    (a, b) =>
      Number(Boolean(b.forward?.depends)) - Number(Boolean(a.forward?.depends)) ||
      a.first - b.first ||
      rank.get(a.from)! - rank.get(b.from)! ||
      rank.get(a.to)! - rank.get(b.to)!,
  );

  // Drawn one at a time, the earliest first: a line that would close a loop is drawn the other way.
  const next = new Map<string, Set<string>>();
  const prev = new Map<string, Set<string>>();
  const reaches = (start: string, goal: string): boolean => {
    const seen = new Set<string>();
    const stack = [start];
    while (stack.length) {
      const id = stack.pop()!;
      if (id === goal) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(next.get(id) ?? []));
    }
    return false;
  };
  const edges: MapEdge[] = sorted.map(({ from, to, forward, back }) => {
    const edge: MapEdge = reaches(to, from)
      ? { from: to, to: from, ...(back ? { forward: back } : {}), ...(forward ? { back: forward } : {}) }
      : { from, to, ...(forward ? { forward } : {}), ...(back ? { back } : {}) };
    for (const [map, a, b] of [[next, edge.from, edge.to] as const, [prev, edge.to, edge.from] as const]) {
      if (!map.has(a)) map.set(a, new Set());
      map.get(a)!.add(b);
    }
    return edge;
  });

  const linked = order.filter((id) => next.has(id) || prev.has(id));
  // In the order they can be drawn (Kahn's), the project's order among those ready together.
  const waiting = new Map(linked.map((id) => [id, prev.get(id)?.size ?? 0]));
  const ready = linked.filter((id) => !waiting.get(id));
  const topo: string[] = [];
  while (ready.length) {
    ready.sort((a, b) => rank.get(a)! - rank.get(b)!);
    const id = ready.shift()!;
    topo.push(id);
    for (const to of next.get(id) ?? []) {
      waiting.set(to, waiting.get(to)! - 1);
      if (!waiting.get(to)) ready.push(to);
    }
  }
  const layer = new Map<string, number>();
  for (const id of topo) layer.set(id, Math.max(0, ...[...(prev.get(id) ?? [])].map((p) => layer.get(p)! + 1)));
  // Then, from the last: a task drawn into others moves up to the layer just before the nearest of them.
  for (const id of [...topo].reverse()) {
    const after = [...(next.get(id) ?? [])].map((n) => layer.get(n)!);
    if (after.length) layer.set(id, Math.max(layer.get(id)!, Math.min(...after) - 1));
  }
  const levels = [...new Set(layer.values())].sort((a, b) => a - b);
  const column = new Map(levels.map((level, index) => [level, index]));
  const layers = levels.map((level) => linked.filter((id) => layer.get(id) === level));
  // A line past the next layer goes through a waypoint in each layer between, placed as a task is: so it runs
  // between that layer's tasks, never under one.
  const near = new Map<string, string[]>();
  const join = (a: string, b: string) => {
    near.set(a, [...(near.get(a) ?? []), b]);
    near.set(b, [...(near.get(b) ?? []), a]);
  };
  edges.forEach((edge, n) => {
    const [from, to] = [column.get(layer.get(edge.from)!)!, column.get(layer.get(edge.to)!)!];
    const via: string[] = [];
    for (let at = from + 1; at < to; at++) {
      const id = `${WAYPOINT}${n}:${at}`;
      layers[at]!.push(id);
      via.push(id);
    }
    if (via.length) edge.via = via;
    const chain = [edge.from, ...via, edge.to];
    for (let i = 1; i < chain.length; i++) join(chain[i - 1]!, chain[i]!);
  });

  // Each task (and waypoint) near those it is joined to (their mean place, from 0 to 1 down their own layer), a
  // few times over, so that fewer lines cross.
  const place = new Map<string, number>();
  const measure = () => {
    for (const ids of layers) ids.forEach((id, index) => place.set(id, (index + 0.5) / ids.length));
  };
  measure();
  for (let sweep = 0; sweep < 4; sweep++) {
    const pass = sweep % 2 ? [...layers.keys()].reverse() : [...layers.keys()];
    for (const index of pass) {
      const ids = layers[index]!;
      const centre = new Map(
        ids.map((id, at) => {
          const joined = (near.get(id) ?? []).map((n) => place.get(n)!);
          return [id, { mean: joined.length ? joined.reduce((sum, p) => sum + p, 0) / joined.length : place.get(id)!, at }];
        }),
      );
      ids.sort((a, b) => centre.get(a)!.mean - centre.get(b)!.mean || centre.get(a)!.at - centre.get(b)!.at);
      measure();
    }
  }
  return { layers, unlinked: order.filter((id) => !next.has(id) && !prev.has(id)), edges };
}

/** The map's sizes: each column's narrowest and widest, the room between columns, and the lanes beside one column. */
export const MAP_SIZES = { column: 160, maxColumn: 240, gap: 64, lane: 10, maxLanes: 60 } as const;

/** An arrowhead's length, and the room between the nearest lane and the tasks' column. */
export const ARROW = 7;
const LANE_INSET = ARROW + 6;

/** Whether the map's layers fit side by side, in columns, in `width`; else the map is one column. */
export function mapColumnsFit(width: number, layers: number): boolean {
  return layers * MAP_SIZES.column + (layers - 1) * MAP_SIZES.gap <= width;
}

/**
 * Each line's lane beside the one column (`rows`: the tasks top to bottom), 0 nearest the tasks, in the order of
 * `edges`; and how many lanes there are. Two lines never share a lane beside the same task (nor meet at one), and
 * the shorter of two lines runs nearer the tasks.
 */
export function stackLanes(rows: readonly string[], edges: readonly MapEdge[]): { lanes: number[]; count: number } {
  const at = new Map(rows.map((id, index) => [id, index]));
  const spans = edges.map((e, index) => {
    const [a, b] = [at.get(e.from) ?? 0, at.get(e.to) ?? 0];
    return { index, lo: Math.min(a, b), hi: Math.max(a, b) };
  });
  const taken: { lo: number; hi: number }[][] = [];
  const lanes: number[] = new Array<number>(edges.length).fill(0);
  for (const span of [...spans].sort((a, b) => a.hi - a.lo - (b.hi - b.lo) || a.lo - b.lo || a.index - b.index)) {
    let lane = taken.findIndex((spans) => spans.every((s) => span.hi < s.lo || s.hi < span.lo));
    if (lane < 0) lane = taken.push([]) - 1;
    taken[lane]!.push(span);
    lanes[span.index] = lane;
  }
  return { lanes, count: taken.length };
}

/** The room between two lanes, narrower when there are many (`MAP_SIZES.maxLanes` for all but the nearest). */
export function laneSpacing(count: number): number {
  return count > 1 ? Math.min(MAP_SIZES.lane, MAP_SIZES.maxLanes / (count - 1)) : MAP_SIZES.lane;
}

/** The room the lanes take left of the one column. */
export function stackGutter(count: number): number {
  return LANE_INSET + Math.max(0, count - 1) * laneSpacing(count) + 4;
}

/** A task's box on the map, in the map's own coordinates. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A line as the map draws it: its path, its arrowheads (each one's tip and which way it points), how thick. */
export interface MapLine {
  from: string;
  to: string;
  d: string;
  arrows: { x: number; y: number; dir: 1 | -1 }[];
  /** 1: one or two things went between them; 2: from three; 3: from ten. */
  weight: 1 | 2 | 3;
  /** Nothing went between them but a branch: drawn dashed. */
  dashed: boolean;
  /** Nothing went between them yet: one depends on the other, drawn dotted. */
  dotted: boolean;
}

const amount = (r: TaskRelation | undefined) => (r ? r.messages + r.cards + (r.branch ? 1 : 0) : 0);
const branchOnly = (edge: MapEdge) =>
  [edge.forward, edge.back].every((r) => !r || r.messages + r.cards === 0) && Boolean(edge.forward?.branch || edge.back?.branch);
const dependsOnly = (edge: MapEdge) => amount(edge.forward) + amount(edge.back) === 0;
const round = (n: number) => Math.round(n * 10) / 10;

/**
 * The lines between the tasks' boxes. In columns, a curve from the right of the upstream task to the left of the
 * downstream one; in one column, out of each task's left side to its lane and back in. Where several lines meet a
 * side of a task, they share it out evenly, in the order that keeps them from crossing there.
 */
export function mapLines(
  mode: 'columns' | 'stack',
  boxes: ReadonlyMap<string, Box>,
  edges: readonly MapEdge[],
  lanes: readonly number[] = [],
  laneCount = 0,
): MapLine[] {
  const shown = edges.flatMap((edge, index) => {
    const a = boxes.get(edge.from);
    const b = boxes.get(edge.to);
    return a && b ? [{ edge, index, a, b }] : [];
  });
  const mid = (box: Box) => (box.top + box.bottom) / 2;
  // The lines at each side of each task, and the order they meet it from its top down.
  const ends = new Map<string, { index: number; key: number }[]>();
  const meet = (id: string, side: 'left' | 'right', index: number, key: number) => {
    const at = `${id}\n${side}`;
    if (!ends.has(at)) ends.set(at, []);
    ends.get(at)!.push({ index, key });
  };
  // In columns, a line through waypoints leaves toward its first and arrives from its last.
  const via = (edge: MapEdge) => (mode === 'columns' ? (edge.via ?? []).map((id) => boxes.get(id)).filter((box) => box !== undefined) : []);
  for (const { edge, index, a, b } of shown) {
    if (mode === 'columns') {
      const points = via(edge);
      meet(edge.from, 'right', index, mid(points[0] ?? b));
      meet(edge.to, 'left', index, mid(points.at(-1) ?? a));
    } else {
      // Lines going up first, the nearest lane highest; then those going down, the farthest lane highest.
      const lane = lanes[index] ?? 0;
      const up = mid(b) < mid(a);
      meet(edge.from, 'left', index, up ? lane - 1e6 : 1e6 - lane);
      meet(edge.to, 'left', index, up ? 1e6 - lane : lane - 1e6);
    }
  }
  const slot = new Map<string, number>();
  for (const [at, list] of ends) {
    const box = boxes.get(at.split('\n')[0]!)!;
    list.sort((x, y) => x.key - y.key || x.index - y.index);
    list.forEach(({ index }, k) => slot.set(`${at}\n${index}`, box.top + ((box.bottom - box.top) * (k + 1)) / (list.length + 1)));
  }
  const left = Math.min(...shown.flatMap(({ a, b }) => [a.left, b.left]));
  const spacing = laneSpacing(laneCount);
  return shown.map(({ edge, index, a, b }) => {
    const total = amount(edge.forward) + amount(edge.back);
    const weight = total >= 10 ? 3 : total >= 3 ? 2 : 1;
    const dashed = branchOnly(edge);
    const dotted = dependsOnly(edge);
    const arrows: MapLine['arrows'] = [];
    if (mode === 'columns') {
      const y0 = round(slot.get(`${edge.from}\nright\n${index}`)!);
      const y3 = round(slot.get(`${edge.to}\nleft\n${index}`)!);
      // A curve to each waypoint's left, straight across it, and on: level where it meets each one.
      let [x, y] = [a.right + (edge.back ? ARROW : 0), y0];
      let d = `M${x} ${y}`;
      const curve = (x1: number, y1: number) => {
        const c = round(Math.max(16, (x1 - x) / 2));
        d += ` C${round(x + c)} ${y} ${round(x1 - c)} ${y1} ${x1} ${y1}`;
      };
      for (const point of via(edge)) {
        const py = round(mid(point));
        curve(point.left, py);
        d += ` H${point.right}`;
        [x, y] = [point.right, py];
      }
      curve(b.left - (edge.forward ? ARROW : 0), y3);
      if (edge.forward) arrows.push({ x: b.left, y: y3, dir: 1 });
      if (edge.back) arrows.push({ x: a.right, y: y0, dir: -1 });
      return { from: edge.from, to: edge.to, d, arrows, weight, dashed, dotted };
    }
    const y0 = round(slot.get(`${edge.from}\nleft\n${index}`)!);
    const y3 = round(slot.get(`${edge.to}\nleft\n${index}`)!);
    const x0 = a.left - (edge.back ? ARROW : 0);
    const x3 = b.left - (edge.forward ? ARROW : 0);
    const lx = round(left - LANE_INSET - (lanes[index] ?? 0) * spacing);
    const r = round(Math.min(6, Math.abs(y3 - y0) / 2));
    const s = y3 < y0 ? -1 : 1;
    if (edge.forward) arrows.push({ x: b.left, y: y3, dir: 1 });
    if (edge.back) arrows.push({ x: a.left, y: y0, dir: 1 });
    return {
      from: edge.from,
      to: edge.to,
      d: `M${x0} ${y0} H${lx + r} Q${lx} ${y0} ${lx} ${y0 + s * r} V${y3 - s * r} Q${lx} ${y3} ${lx + r} ${y3} H${x3}`,
      arrows,
      weight,
      dashed,
      dotted,
    };
  });
}

/** An arrowhead's triangle, its tip at (`x`, `y`), pointing right (`dir` 1) or left (-1). */
export function arrowPath({ x, y, dir }: MapLine['arrows'][number]): string {
  return `M${x} ${y} L${x - dir * ARROW} ${y - 4} L${x - dir * ARROW} ${y + 4} Z`;
}

/** How the board shows its tasks: as a list, or as their map. */
export type TaskView = 'list' | 'map';

/** The view the board's tasks were last shown in, in this browser (every project's board the same). */
export const TASK_VIEW_KEY = 'relay:taskView';

type ViewStorage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

const viewStorage = (): ViewStorage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined; // storage unavailable
  }
};

/** The view the board's tasks show in: the last one chosen in this browser, else the map. */
export function lastTaskView(store: ViewStorage | undefined = viewStorage()): TaskView {
  try {
    return store?.getItem(TASK_VIEW_KEY) === 'list' ? 'list' : 'map';
  } catch {
    return 'map';
  }
}

/** Remember the view chosen, for every project's board in this browser. */
export function rememberTaskView(view: TaskView, store: ViewStorage | undefined = viewStorage()): void {
  try {
    store?.setItem(TASK_VIEW_KEY, view);
  } catch {
    /* storage unavailable */
  }
}
