import { discoveryBarMode, discoveryIsCompleted } from '../shared/projectDiscovery';
import type { DependsGraph } from '../shared/taskDepends';
import type { ConversationSummary, ProjectPlan, TaskCard, TaskLink, TaskThread } from '../shared/types';
import { taskDecision, taskFinished } from './taskGroups';
import { convStatus } from './util';

/*
 * The project board's map of tasks (`components/TaskMap.tsx`, design 10.8): how a project's tasks reach each
 * other, drawn as a graph. What it draws is the board's own: the messages a task sent another by name
 * (`TaskBoard.links`, over every message the project keeps), the cards a task's members wrote that another task
 * handles, the chats branched from another chat of the project, and the tasks each one depends on
 * (`TaskThread.dependsOn`, the user's or the lead member's plan's), drawn as soon as they are said. Pure: the relations, where each task goes
 * (in columns, the tasks that reached others left of those they reached, on every screen: where they do not fit,
 * the map scrolls inside its own box), the lines' shapes from where the page put the tasks, and that box's scrolling.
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
export function hasUnshared(thread: Pick<TaskThread, 'folder' | 'unshared' | 'role'> | undefined): boolean {
  return Boolean(thread?.role !== 'discovery' && thread?.folder && thread.unshared);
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
  /** The waypoints it goes through, in the layers between its two tasks, upstream first. */
  via?: string[];
}

/** A waypoint's id begins with this: no task's does. */
export const WAYPOINT = '\u0000';

/** Whether an id in a layer is a waypoint of a line, not a task. */
export const isWaypoint = (id: string) => id.startsWith(WAYPOINT);

export interface MapLayout {
  /**
   * The tasks that reached another or were reached, in layers, upstream first: each layer a column.
   * Among them, the waypoints of the lines that pass a layer (`isWaypoint()`).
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

/**
 * The map's sizes: each column's narrowest and widest (narrower than its narrowest, the map scrolls sideways), and
 * how far into its box a side past which there is more fades out (`--task-map-fade`).
 */
export const MAP_SIZES = { column: 160, maxColumn: 240, fade: 24 } as const;

/** Tighter column widths when the map is in compact density so more stages and tasks fit on screen at once. */
export const MAP_COMPACT_SIZES = { column: 156, maxColumn: 204 } as const;

/** Connected task count at or above which the map defaults to compact density until the user switches it. */
export const MAP_COMPACT_THRESHOLD = 7;

/** Zoom bounds, button step, and the scale at or below which nodes switch to semantic-compact rendering. */
export const MAP_ZOOM = { min: 0.35, max: 1.5, step: 0.15, semanticCompact: 0.68 } as const;

/** How much detail each task box shows on the map. */
export type TaskMapDensity = 'compact' | 'detailed';

/** User density preference (`null` means automatic by linked task count). */
export type TaskMapDensityChoice = TaskMapDensity | null;

/** Which tasks are currently shown on the map. */
export type TaskMapFilter = 'all' | 'active' | 'attention';

/** Relation of a node to the currently focused task. */
export type MapLineageRole = 'focus' | 'direct' | 'extended' | 'unrelated';

/** Role of an edge relative to the currently focused task. */
export type MapEdgeRole = 'direct' | 'chain' | 'shortcut-bypass' | 'unrelated';

/** Visual highlight tier of an edge when a task is focused. */
export type MapEdgeVisual = 'on' | 'chain' | 'off';

/** Details presentation mode for the task map (mirrors `bend/task_map.bend`). */
export type MapDetailsMode = 'hidden' | 'modal-drawer' | 'side-by-side' | 'modal-sheet';

/** Escape key action while the fullscreen map overlay is active (mirrors `bend/task_map.bend`). */
export type MapFullscreenEscapeAction = 'close-details' | 'close-fullscreen';

/** Which task drives lineage focus on the map (mirrors `bend/task_map.bend`). */
export type MapFocusTarget = 'none' | 'chosen' | 'hovered';

/** Default map density: detailed on small graphs, compact once there are enough linked tasks to crowd the box. */
export function defaultMapDensity(linkedCount: number): TaskMapDensity {
  return linkedCount >= MAP_COMPACT_THRESHOLD ? 'compact' : 'detailed';
}

/** Resolve the effective density preference from linked count and optional user override (`bend/task_map.bend`). */
export function resolveMapDensity(linkedCount: number, choice: TaskMapDensityChoice): TaskMapDensity {
  return choice ?? defaultMapDensity(linkedCount);
}

/** Whether nodes should render compactly, accounting for both density preference and semantic zoom (`bend/task_map.bend`). */
export function effectiveMapCompact(linkedCount: number, choice: TaskMapDensityChoice, scale: number): boolean {
  if (isSemanticCompact(scale)) return true;
  return resolveMapDensity(linkedCount, choice) === 'compact';
}

/** Visual highlight tier for an edge given its role relative to the focused task (`bend/task_map.bend`). */
export function mapEdgeVisual(role: MapEdgeRole): MapEdgeVisual {
  if (role === 'direct') return 'on';
  if (role === 'chain') return 'chain';
  return 'off';
}

/** Whether a node should dim when a task is focused (`bend/task_map.bend`). */
export function mapNodeDimmed(role: MapLineageRole): boolean {
  return role === 'unrelated';
}

/**
 * Whether a task counts as finished for the map's status quick filters (`task_is_finished` in `bend/task_map.bend`).
 * A completed requirements-clarification (`discovery`) chat is always classified as finished so it is excluded from
 * the Active ("未完成") filter; any other task requires `doneSignal` (`doneCards || doneByThread`) and no active
 * blocker (`!held && !stalled && !unshared`).
 */
export function mapTaskFinished(
  completedDiscovery: boolean,
  doneSignal: boolean,
  held: boolean,
  stalled: boolean,
  unshared: boolean,
): boolean {
  if (completedDiscovery) return true;
  return doneSignal && !held && !stalled && !unshared;
}

/**
 * Whether a task counts as needing attention for the map's status quick filters (`task_needs_attention` in
 * `bend/task_map.bend`). A completed requirements-clarification (`discovery`) chat never needs attention so it is
 * excluded from the Needs attention ("需注意") filter.
 */
export function mapTaskNeedsAttention(completedDiscovery: boolean, hasAttentionSignal: boolean): boolean {
  return !completedDiscovery && hasAttentionSignal;
}

/** Inputs to classify a single project thread for the Task Map's status quick filters. */
export interface MapTaskClassifyInput {
  completedDiscovery: boolean;
  doneCards: boolean;
  doneByThread: boolean;
  held: boolean;
  openingError: boolean;
  stalled: boolean;
  unshared: boolean;
  hasDecision: boolean;
  lastError: boolean;
  hasBlockedCard: boolean;
  hasActionableWaiting: boolean;
  /** True when a discovery chat has a ready or failed brief synthesis awaiting the user's review. */
  discoveryBriefNeedsUser?: boolean;
}

/** Classifies one task into `{ finished, attention }` using the Bend-verified Task Map classification rules. */
export function classifyMapTask(input: MapTaskClassifyInput): { finished: boolean; attention: boolean } {
  const finished = mapTaskFinished(
    input.completedDiscovery,
    input.doneCards || input.doneByThread,
    input.held,
    input.stalled,
    input.unshared,
  );
  const hasAttentionSignal = Boolean(
    input.hasDecision ||
    input.lastError ||
    input.openingError ||
    input.stalled ||
    input.unshared ||
    input.hasBlockedCard ||
    input.hasActionableWaiting ||
    input.discoveryBriefNeedsUser,
  );
  const attention = mapTaskNeedsAttention(input.completedDiscovery, hasAttentionSignal);
  return { finished, attention };
}

/**
 * Classifies one project thread for the Task Map's status quick filters (`Active` / `Needs attention`),
 * keeping discovery completion strictly aligned with `ChatView`'s `discoveryBarMode()` + `discoveryIsCompleted()`:
 * only live `running`, `waiting` approval, `hasQueuedMessages`, held/stalled/unshared, or unfinished assigned cards
 * keep a `'with-tasks'` discovery chat active; stale `asking` / `blocked` / `handedBack` / `lastStatus: 'error'` never do.
 */
export function classifyMapThread(o: {
  conv: ConversationSummary;
  meta?: Pick<TaskThread, 'role' | 'briefSynthesisState' | 'finished' | 'held' | 'openingError' | 'stalled' | 'folder' | 'unshared'>;
  seenAt: number | undefined;
  cards: readonly Pick<TaskCard, 'status'>[];
  waitingCount: number;
  hasExecutionTasks: boolean;
  planState?: ProjectPlan['state'];
}): MapTaskState {
  const { conv, meta, seenAt, cards, waitingCount, hasExecutionTasks, planState } = o;
  const isDiscovery = (meta?.role ?? conv.taskRole) === 'discovery';
  const status = convStatus(conv, seenAt);
  const decision = taskDecision(status);
  const waiting = isDiscovery ? 0 : waitingCount;
  const held = Boolean(meta?.held);
  const openingError = Boolean(meta?.held && meta?.openingError);
  const stalled = Boolean(meta?.stalled);
  const unshared = hasUnshared(meta);
  const discMode = isDiscovery
    ? discoveryBarMode({
        synthState: meta?.briefSynthesisState,
        planState,
        hasExecutionTasks,
      })
    : 'initial';
  const discActive = Boolean(
    conv.running || conv.waiting || conv.hasQueuedMessages || held || stalled || unshared || cards.some((card) => card.status !== 'done'),
  );
  const completedDiscovery = discoveryIsCompleted(isDiscovery, discMode, discActive);
  const doneCards = taskFinished(conv, cards, decision);
  const later = waiting > 0 && doneCards;
  // Align with Project progress: also recognize server-reported `TaskThread.finished` for completed tasks without cards.
  const doneByThread = Boolean(
    meta?.finished &&
    cards.every((card) => card.status === 'done') &&
    !conv.running &&
    !conv.hasQueuedMessages &&
    conv.lastStatus !== 'error' &&
    !decision,
  );
  const { finished, attention } = classifyMapTask({
    completedDiscovery,
    doneCards,
    doneByThread,
    held,
    openingError,
    stalled,
    unshared,
    hasDecision: Boolean(decision),
    lastError: conv.lastStatus === 'error',
    hasBlockedCard: cards.some((card) => card.status === 'blocked'),
    hasActionableWaiting: waiting > 0 && !later,
    discoveryBriefNeedsUser: isDiscovery && (discMode === 'ready' || discMode === 'failed'),
  });
  return { id: conv.id, finished, attention };
}

/** Whether a task is visible under lineage isolation and status quick filtering (`bend/task_map.bend`). */
export function mapTaskVisible(
  isolation: 'off' | 'in-chain' | 'outside-chain',
  filter: TaskMapFilter,
  finished: boolean,
  attention: boolean,
): boolean {
  if (isolation === 'in-chain') return true;
  if (isolation === 'outside-chain') return false;
  if (filter === 'all') return true;
  if (filter === 'active') return !finished;
  return attention;
}

/** Details presentation mode from fullscreen state, viewport width class, and task selection (`bend/task_map.bend`). */
export function mapDetailsMode(expanded: boolean, narrow: boolean, hasChosen: boolean): MapDetailsMode {
  if (!hasChosen) return 'hidden';
  if (!expanded) return 'modal-drawer';
  return narrow ? 'modal-sheet' : 'side-by-side';
}

/** Escape key behavior inside the fullscreen map overlay (`bend/task_map.bend`). */
export function mapFullscreenEscapeAction(narrow: boolean, hasChosen: boolean): MapFullscreenEscapeAction {
  if (!narrow && hasChosen) return 'close-details';
  return 'close-fullscreen';
}

/**
 * Resolve which focus target drives map lineage highlighting (`bend/task_map.bend`):
 * a hidden (filtered-out or outside-chain) task can never drive focus and dim the visible map.
 */
export function mapFocusTarget(hasChosen: boolean, chosenVisible: boolean, hasHovered: boolean, hoveredVisible: boolean): MapFocusTarget {
  if (hasChosen && chosenVisible) return 'chosen';
  if (hasHovered && hoveredVisible) return 'hovered';
  return 'none';
}

/** Resolve the concrete visible task id driving lineage highlight on the map. */
export function resolveMapFocus(chosen: string | null, hovered: string | null, visibleIds: ReadonlySet<string>): string | null {
  const target = mapFocusTarget(
    Boolean(chosen),
    Boolean(chosen && visibleIds.has(chosen)),
    Boolean(hovered),
    Boolean(hovered && visibleIds.has(hovered)),
  );
  if (target === 'chosen') return chosen;
  if (target === 'hovered') return hovered;
  return null;
}

/** Clamp a zoom factor into the map's supported range, rounded to two decimal places. */
export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.round(Math.min(MAP_ZOOM.max, Math.max(MAP_ZOOM.min, scale)) * 100) / 100;
}

/**
 * Zoom factor that fits the full map canvas (`contentWidth` × `contentHeight`) inside the map viewport
 * (`viewWidth` × `viewHeight`) with breathing room, never scaling above 100%.
 * Returns `1` immediately when the unscaled content already fits within the viewport.
 */
export function fitZoom(contentWidth: number, contentHeight: number, viewWidth: number, viewHeight: number, padding = 16): number {
  if (contentWidth <= 0 || contentHeight <= 0 || viewWidth <= 0 || viewHeight <= 0) return 1;
  if (contentWidth <= viewWidth && contentHeight <= viewHeight) return 1;
  const availW = Math.max(1, viewWidth - padding);
  const availH = Math.max(1, viewHeight - padding);
  const raw = Math.min(1, availW / contentWidth, availH / contentHeight);
  // Floor to the nearest percent so rounding never nudges the fitted map back into overflow.
  return clampZoom(Math.floor(raw * 100) / 100);
}

/**
 * Second-pass fit refinement after crossing into semantic-compact zoom (`<= MAP_ZOOM.semanticCompact`):
 * re-fits to the newly compacted dimensions while clamping to `MAP_ZOOM.semanticCompact` so the map
 * never jumps back out of semantic-compact into a taller/wider layout that overflows again.
 */
export function refineFitZoom(
  firstScale: number,
  contentWidth: number,
  contentHeight: number,
  viewWidth: number,
  viewHeight: number,
  padding = 16,
): number {
  const next = fitZoom(contentWidth, contentHeight, viewWidth, viewHeight, padding);
  return isSemanticCompact(firstScale) ? Math.min(next, MAP_ZOOM.semanticCompact) : next;
}

/** Whole-percent readout for a zoom scale (e.g. `0.75` -> `75`). */
export function zoomPercent(scale: number): number {
  return Math.round(scale * 100);
}

/** Whether the map is zoomed out far enough that nodes should auto-collapse secondary detail for legibility. */
export function isSemanticCompact(scale: number): boolean {
  return scale <= MAP_ZOOM.semanticCompact;
}

/** Edge key matching `TaskMap.tsx`'s SVG line key (`from>to`). */
export const mapEdgeKey = (from: string, to: string): string => `${from}>${to}`;

/**
 * The full upstream and downstream lineage of a focused task on the map:
 * - `direct` / `directEdges`: immediate 1-hop neighbors and their lines (highlighted strongest).
 * - `upstream` / `downstream`: all transitive ancestors and descendants reachable along the DAG.
 * - `chainEdges`: 2-hop+ ancestor and descendant lines (highlighted softer so the entire causal chain reads clearly).
 * Shortcut edges that bypass `focus` (connecting an ancestor directly to a descendant) are deliberately excluded.
 */
export interface TaskLineage {
  focus: string;
  upstream: ReadonlySet<string>;
  downstream: ReadonlySet<string>;
  direct: ReadonlySet<string>;
  nodes: ReadonlySet<string>;
  directEdges: ReadonlySet<string>;
  chainEdges: ReadonlySet<string>;
}

/** Compute the full upstream and downstream lineage of `focus` across the laid-out map edges. */
export function taskLineage(focus: string, edges: readonly MapEdge[]): TaskLineage {
  const incoming = new Map<string, MapEdge[]>();
  const outgoing = new Map<string, MapEdge[]>();
  for (const edge of edges) {
    const inc = incoming.get(edge.to);
    if (inc) inc.push(edge);
    else incoming.set(edge.to, [edge]);
    const out = outgoing.get(edge.from);
    if (out) out.push(edge);
    else outgoing.set(edge.from, [edge]);
  }

  const upstream = new Set<string>();
  const downstream = new Set<string>();
  const direct = new Set<string>();
  const directEdges = new Set<string>();
  const chainEdges = new Set<string>();

  // Walk backwards through incoming edges to collect all upstream ancestors and traversed edges.
  const upQueue = [focus];
  const upVisited = new Set<string>([focus]);
  while (upQueue.length) {
    const curr = upQueue.shift()!;
    for (const edge of incoming.get(curr) ?? []) {
      const key = mapEdgeKey(edge.from, edge.to);
      if (curr === focus) {
        if (edge.from !== focus) direct.add(edge.from);
        directEdges.add(key);
      } else if (!directEdges.has(key)) {
        chainEdges.add(key);
      }
      if (edge.from !== focus) upstream.add(edge.from);
      if (!upVisited.has(edge.from)) {
        upVisited.add(edge.from);
        upQueue.push(edge.from);
      }
    }
  }

  // Walk forwards through outgoing edges to collect all downstream descendants and traversed edges.
  const downQueue = [focus];
  const downVisited = new Set<string>([focus]);
  while (downQueue.length) {
    const curr = downQueue.shift()!;
    for (const edge of outgoing.get(curr) ?? []) {
      const key = mapEdgeKey(edge.from, edge.to);
      if (curr === focus) {
        if (edge.to !== focus) direct.add(edge.to);
        directEdges.add(key);
      } else if (!directEdges.has(key)) {
        chainEdges.add(key);
      }
      if (edge.to !== focus) downstream.add(edge.to);
      if (!downVisited.has(edge.to)) {
        downVisited.add(edge.to);
        downQueue.push(edge.to);
      }
    }
  }

  const nodes = new Set<string>([focus, ...upstream, ...downstream]);
  return { focus, upstream, downstream, direct, nodes, directEdges, chainEdges };
}

/** Classification of a task for the map's status quick filter. */
export interface MapTaskState {
  id: string;
  finished: boolean;
  attention: boolean;
}

/**
 * Ids of tasks visible on the map under lineage isolation and the selected status filter,
 * delegating every per-task decision directly to the Bend-verified `mapTaskVisible()` policy.
 */
export function filterMapTaskIds(
  tasks: readonly MapTaskState[],
  filter: TaskMapFilter,
  isolatedNodes?: ReadonlySet<string> | null,
): Set<string> {
  const visible = new Set<string>();
  for (const t of tasks) {
    const isolation = !isolatedNodes ? 'off' : isolatedNodes.has(t.id) ? 'in-chain' : 'outside-chain';
    if (mapTaskVisible(isolation, filter, t.finished, t.attention)) visible.add(t.id);
  }
  return visible;
}

/** Task counts for each quick-filter option. */
export function countMapFilters(tasks: readonly MapTaskState[]): { all: number; active: number; attention: number } {
  let active = 0;
  let attention = 0;
  for (const t of tasks) {
    if (!t.finished) active++;
    if (t.attention) attention++;
  }
  return { all: tasks.length, active, attention };
}

/** An arrowhead's length. */
export const ARROW = 7;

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
 * The lines between the tasks' boxes: a curve from the right of the upstream task to the left of the downstream
 * one, through the waypoints between them. Where several lines meet a side of a task, they share it out evenly, in
 * the order that keeps them from crossing there.
 */
export function mapLines(boxes: ReadonlyMap<string, Box>, edges: readonly MapEdge[]): MapLine[] {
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
  // A line through waypoints leaves toward its first and arrives from its last.
  const via = (edge: MapEdge) => (edge.via ?? []).map((id) => boxes.get(id)).filter((box) => box !== undefined);
  for (const { edge, index, a, b } of shown) {
    const points = via(edge);
    meet(edge.from, 'right', index, mid(points[0] ?? b));
    meet(edge.to, 'left', index, mid(points.at(-1) ?? a));
  }
  const slot = new Map<string, number>();
  for (const [at, list] of ends) {
    const box = boxes.get(at.split('\n')[0]!)!;
    list.sort((x, y) => x.key - y.key || x.index - y.index);
    list.forEach(({ index }, k) => slot.set(`${at}\n${index}`, box.top + ((box.bottom - box.top) * (k + 1)) / (list.length + 1)));
  }
  return shown.map(({ edge, index, a, b }) => {
    const total = amount(edge.forward) + amount(edge.back);
    const weight = total >= 10 ? 3 : total >= 3 ? 2 : 1;
    const arrows: MapLine['arrows'] = [];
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
    return { from: edge.from, to: edge.to, d, arrows, weight, dashed: branchOnly(edge), dotted: dependsOnly(edge) };
  });
}

/** An arrowhead's triangle, its tip at (`x`, `y`), pointing right (`dir` 1) or left (-1). */
export function arrowPath({ x, y, dir }: MapLine['arrows'][number]): string {
  return `M${x} ${y} L${x - dir * ARROW} ${y - 4} L${x - dir * ARROW} ${y + 4} Z`;
}

/** How far a box that scrolls is scrolled, how large what it holds is, and how much of it shows. */
export interface ScrollBox {
  scrollLeft: number;
  scrollTop: number;
  scrollWidth: number;
  scrollHeight: number;
  clientWidth: number;
  clientHeight: number;
}

/** The sides of the map's box past which more of the map is: each one fades out there. */
export interface MoreToSee {
  left: boolean;
  right: boolean;
  top: boolean;
  bottom: boolean;
}

/** Where more of the map is past its box's sides, but for a pixel's rounding (a phone's screen scrolls by device pixels). */
export function moreToSee(box: ScrollBox): MoreToSee {
  return {
    left: box.scrollLeft > 1,
    right: box.scrollWidth - box.clientWidth - box.scrollLeft > 1,
    top: box.scrollTop > 1,
    bottom: box.scrollHeight - box.clientHeight - box.scrollTop > 1,
  };
}

/**
 * Where the map's box scrolls to, so that a task (`task`, in the coordinates of what the box holds) shows whole with
 * `margin` around it, by default clear of the sides' fades: as little as that takes, the task's top left first where
 * it is larger than the box shows, and where it shows already, nowhere.
 */
export function scrollToShow(box: ScrollBox, task: Box, margin: number = MAP_SIZES.fade + 8): { left: number; top: number } {
  const along = (at: number, size: number, start: number, end: number) => {
    if (end - start + 2 * margin > size) return start - margin;
    if (start - margin < at) return start - margin;
    if (end + margin > at + size) return end + margin - size;
    return at;
  };
  const clamp = (n: number, most: number) => Math.round(Math.min(Math.max(0, n), Math.max(0, most)));
  return {
    left: clamp(along(box.scrollLeft, box.clientWidth, task.left, task.right), box.scrollWidth - box.clientWidth),
    top: clamp(along(box.scrollTop, box.clientHeight, task.top, task.bottom), box.scrollHeight - box.clientHeight),
  };
}

/** How the board shows its tasks: as a list, or as their map. */
export type TaskView = 'list' | 'map' | 'office';
