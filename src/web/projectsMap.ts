import type {
  CrossProjectIntent,
  CrossProjectRelay,
  CrossProjectStatus,
  ProjectLink,
  ProjectLinkRelation,
  ProjectsMapNode,
} from '../shared/types';
import { MAP_ZOOM, clampZoom, fitZoom, isSemanticCompact, moreToSee, refineFitZoom, zoomPercent, type MoreToSee } from './taskMap';

/*
 * Pure layout, filtering, zoom/fullscreen state, relay timeline search/filter/sort, and SVG edge-routing
 * logic for the Global Cross-Project Map (`ProjectsMapView.tsx`) and `CrossProjectRelayList.tsx`.
 * Mirrors `bend/projects.bend` (`xp_map_*`) and is tested directly in Vitest without a DOM.
 */

export type ProjectsMapFilter = 'all' | 'linked';
export type ProjectsMapDensity = 'compact' | 'detailed';
export type ProjectsMapDetailsMode = 'hidden' | 'side-by-side' | 'modal-sheet';
export type ProjectsMapFullscreenEscapeAction = 'close-details' | 'close-fullscreen';
export type CrossProjectRelayIntentFilter = 'all' | CrossProjectIntent;
export type CrossProjectRelayStatusFilter = 'all' | 'actionable' | 'completed' | 'dismissed';
export type CrossProjectRelaySort = 'newest' | 'oldest' | 'actionable-first';

export interface CrossProjectRelayQuery {
  query: string;
  intent: CrossProjectRelayIntentFilter;
  status: CrossProjectRelayStatusFilter;
  sort: CrossProjectRelaySort;
}

/** Whether a cross-project relay currently requires user attention or is actively in flight. */
export function isRelayActionable(status: CrossProjectStatus): boolean {
  return status === 'pending_send' || status === 'handed_back' || status === 'failed' || status === 'proposed' || status === 'answering';
}

const RELAY_INTENT_KEYWORDS: Record<CrossProjectIntent, string> = {
  question: 'question 詢問 查詢 唯讀',
  notice: 'notice 通知 單向',
  request: 'request 請求 變更 調整',
};

const RELAY_STATUS_KEYWORDS: Record<CrossProjectStatus, string> = {
  pending_send: 'pending_send pending 待確認 待核准 待送出',
  answering: 'answering 回覆中 進行中',
  answered: 'answered 已回覆',
  proposed: 'proposed 已提案 調整建議',
  delivered: 'delivered 已送達',
  handed_back: 'handed_back 交還 退回',
  dismissed: 'dismissed 已略過',
  failed: 'failed 失敗',
};

/** Counts relays per intent for the filter pills (`all`, `question`, `notice`, `request`). */
export function countRelaysByIntent(relays: readonly Pick<CrossProjectRelay, 'intent'>[]): Record<CrossProjectRelayIntentFilter, number> {
  const counts: Record<CrossProjectRelayIntentFilter, number> = {
    all: relays.length,
    question: 0,
    notice: 0,
    request: 0,
  };
  for (const r of relays) counts[r.intent] += 1;
  return counts;
}

/** Pure search, intent/status filtering, and deterministic sorting for cross-project relay timelines. */
export function filterAndSortRelays(relays: readonly CrossProjectRelay[], q: CrossProjectRelayQuery): CrossProjectRelay[] {
  const tokens = q.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = relays.filter((r) => {
    if (q.intent !== 'all' && r.intent !== q.intent) return false;
    if (q.status === 'actionable' && !isRelayActionable(r.status)) return false;
    if (q.status === 'completed' && r.status !== 'answered' && r.status !== 'delivered') return false;
    if (q.status === 'dismissed' && r.status !== 'dismissed') return false;
    if (!tokens.length) return true;
    const haystack = [
      r.fromGroupName,
      r.toGroupName,
      r.sourceThreadTitle ?? '',
      r.sourceAgentName ?? '',
      r.text,
      r.replyText ?? '',
      r.error ?? '',
      r.origin,
      RELAY_INTENT_KEYWORDS[r.intent],
      RELAY_STATUS_KEYWORDS[r.status],
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
  return [...filtered].sort((a, b) => {
    if (q.sort === 'actionable-first') {
      const aAct = isRelayActionable(a.status) ? 0 : 1;
      const bAct = isRelayActionable(b.status) ? 0 : 1;
      if (aAct !== bAct) return aAct - bAct;
    }
    if (q.sort === 'oldest') {
      return a.updatedAt - b.updatedAt || a.createdAt - b.createdAt || a.id.localeCompare(b.id);
    }
    return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || b.id.localeCompare(a.id);
  });
}

export { MAP_ZOOM as XP_MAP_ZOOM, clampZoom, fitZoom, isSemanticCompact, moreToSee, refineFitZoom, zoomPercent };
export type { MoreToSee };

/**
 * Whether the Cross-Project Map renders the interactive horizontal SVG graph canvas (`xp_map_uses_graph_canvas`
 * in `bend/projects.bend`):
 * - Wide viewports (`!narrow`) always use the interactive SVG graph canvas (both inline and fullscreen).
 * - Narrow phones (`narrow`, <= 720px) use stacked layer cards with tappable relation rows inline, and switch to
 *   the full zoomable/pannable interactive SVG graph canvas when opened in fullscreen.
 */
export function xpMapUsesGraphCanvas(expanded: boolean, narrow: boolean): boolean {
  return expanded || !narrow;
}

/**
 * Effective node compaction on the Cross-Project Map (`xp_map_effective_compact` in `bend/projects.bend`):
 * compact when explicitly chosen OR when zoomed out into semantic-compact range (`<= MAP_ZOOM.semanticCompact`).
 */
export function xpMapEffectiveCompact(density: ProjectsMapDensity, zoom: number): boolean {
  return density === 'compact' || isSemanticCompact(zoom);
}

/**
 * Details presentation mode for a selected project (`xp_map_fullscreen_details_mode` in `bend/projects.bend`):
 * - Inline mode keeps selection non-modal so it filters the links and relays sections below the map.
 * - Fullscreen on wide viewports (> 820px) opens a non-blocking side-by-side details pane.
 * - Fullscreen on narrow viewports (<= 820px) opens a modal bottom sheet.
 */
export function xpMapFullscreenDetailsMode(expanded: boolean, narrow: boolean, hasSelected: boolean): ProjectsMapDetailsMode {
  if (!expanded || !hasSelected) return 'hidden';
  return narrow ? 'modal-sheet' : 'side-by-side';
}

/**
 * Escape key behavior inside the fullscreen Cross-Project Map (`xp_map_fullscreen_escape` in `bend/projects.bend`):
 * on wide viewports with the side-by-side details pane open, Escape closes details first; otherwise it closes fullscreen.
 */
export function xpMapFullscreenEscapeAction(narrow: boolean, hasSelected: boolean): ProjectsMapFullscreenEscapeAction {
  if (!narrow && hasSelected) return 'close-details';
  return 'close-fullscreen';
}

/** A project card's bounding box in the map canvas coordinate space. */
export interface ProjectMapBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** An arrowhead's tip and unit direction vector pointing into the target edge. */
export interface ProjectMapArrow {
  x: number;
  y: number;
  dx: -1 | 0 | 1;
  dy: -1 | 0 | 1;
}

/** A routed SVG edge between two visible projects on the cross-project map. */
export interface ProjectMapEdgeLine {
  id: string;
  fromGroupId: string;
  toGroupId: string;
  relation: ProjectLinkRelation;
  note?: string;
  d: string;
  arrows: ProjectMapArrow[];
  labelX: number;
  labelY: number;
}

const ARROW_LEN = 8;
const ARROW_HALF = 4.2;
const round = (n: number) => Math.round(n * 10) / 10;

/** Returns the set of project IDs that participate in at least one project link. */
export function linkedProjectIds(links: readonly Pick<ProjectLink, 'fromGroupId' | 'toGroupId'>[]): Set<string> {
  const ids = new Set<string>();
  for (const l of links) {
    ids.add(l.fromGroupId);
    ids.add(l.toGroupId);
  }
  return ids;
}

/** Filters map nodes by `'all'` or `'linked'`. */
export function filterProjectsMapNodes(
  projects: readonly ProjectsMapNode[],
  links: readonly Pick<ProjectLink, 'fromGroupId' | 'toGroupId'>[],
  filter: ProjectsMapFilter,
): ProjectsMapNode[] {
  if (filter === 'all') return [...projects];
  const linked = linkedProjectIds(links);
  return projects.filter((p) => linked.has(p.id));
}

/**
 * Organizes projects into left-to-right dependency columns:
 * - Upstream dependencies (`depends-on` targets) appear to the left of downstream dependents.
 * - Ties and non-dependent projects preserve creation order cleanly across columns.
 */
export function projectsMapLayers(
  projects: readonly ProjectsMapNode[],
  links: readonly Pick<ProjectLink, 'fromGroupId' | 'toGroupId' | 'relation'>[],
): ProjectsMapNode[][] {
  if (!projects.length) return [];
  const byId = new Map(projects.map((p) => [p.id, p]));
  // `from` depends on `to` => `to` is upstream (left), `from` is downstream (right).
  const upstream = new Map<string, string[]>();
  for (const p of projects) upstream.set(p.id, []);
  for (const l of links) {
    if (l.relation !== 'depends-on') continue;
    if (!byId.has(l.fromGroupId) || !byId.has(l.toGroupId)) continue;
    upstream.get(l.fromGroupId)!.push(l.toGroupId);
  }
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const compute = (id: string): number => {
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let maxUp = -1;
    for (const u of upstream.get(id) ?? []) {
      maxUp = Math.max(maxUp, compute(u));
    }
    visiting.delete(id);
    const d = maxUp + 1;
    depth.set(id, d);
    return d;
  };
  for (const p of projects) compute(p.id);

  const layers = new Map<number, ProjectsMapNode[]>();
  for (const p of projects) {
    const d = depth.get(p.id) ?? 0;
    const list = layers.get(d) ?? [];
    list.push(p);
    layers.set(d, list);
  }
  return [...layers.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list);
}

/** Returns the SVG triangle path for an arrowhead pointing along `(dx, dy)` with its tip at `(x, y)`. */
export function projectMapArrowPath({ x, y, dx, dy }: ProjectMapArrow): string {
  const bx = round(x - dx * ARROW_LEN);
  const by = round(y - dy * ARROW_LEN);
  const px = round(-dy * ARROW_HALF);
  const py = round(dx * ARROW_HALF);
  return `M${round(x)} ${round(y)} L${round(bx + px)} ${round(by + py)} L${round(bx - px)} ${round(by - py)} Z`;
}

/**
 * Computes the set of directly connected project IDs and link IDs for a focused project (hover or selection).
 */
export function projectMapFocusNeighborhood(
  focusProjectId: string | undefined,
  links: readonly Pick<ProjectLink, 'id' | 'fromGroupId' | 'toGroupId'>[],
): { nodes: Set<string>; links: Set<string> } | undefined {
  if (!focusProjectId) return undefined;
  const nodes = new Set<string>([focusProjectId]);
  const linkIds = new Set<string>();
  for (const l of links) {
    if (l.fromGroupId === focusProjectId || l.toGroupId === focusProjectId) {
      nodes.add(l.fromGroupId);
      nodes.add(l.toGroupId);
      linkIds.add(l.id);
    }
  }
  return { nodes, links: linkIds };
}

type Side = 'left' | 'right' | 'top' | 'bottom';

/**
 * Computes smooth, obstacle-aware SVG curves and directional arrowheads for all visible cross-project links.
 *
 * Visual flow direction (matching `TaskMap`):
 * - `depends-on` (`from` depends on `to`): upstream `to` -> downstream `from` (single arrow into `from`).
 * - `reference` (`from` references `to`): referenced `to` -> referencing `from` (dashed line, single arrow into `from`).
 * - `peer` (`from` <-> `to`): bidirectional solid line with arrows at both ends.
 */
export function projectMapLines(boxes: ReadonlyMap<string, ProjectMapBox>, links: readonly ProjectLink[]): ProjectMapEdgeLine[] {
  const allBoxes = [...boxes.entries()];
  const midY = (b: ProjectMapBox) => (b.top + b.bottom) / 2;
  const midX = (b: ProjectMapBox) => (b.left + b.right) / 2;

  interface Prepared {
    link: ProjectLink;
    index: number;
    startId: string;
    endId: string;
    a: ProjectMapBox;
    b: ProjectMapBox;
    bidirectional: boolean;
    mode: 'ltr' | 'rtl' | 'vertical-adj' | 'same-col-arc';
    startSide: Side;
    endSide: Side;
    /** For same-column vertical edges, whether `a` is above `b`. */
    aAbove: boolean;
  }

  const prepared: Prepared[] = [];
  for (let index = 0; index < links.length; index++) {
    const link = links[index]!;
    if (link.fromGroupId === link.toGroupId) continue;
    // Visual flow: upstream/source (`toGroupId`) -> downstream/consumer (`fromGroupId`) for directed links.
    const bidirectional = link.relation === 'peer';
    const startId = bidirectional ? link.fromGroupId : link.toGroupId;
    const endId = bidirectional ? link.toGroupId : link.fromGroupId;
    const a = boxes.get(startId);
    const b = boxes.get(endId);
    if (!a || !b) continue;

    let mode: Prepared['mode'];
    let startSide: Side;
    let endSide: Side;
    const aAbove = midY(a) <= midY(b);

    if (a.right < b.left - 8) {
      mode = 'ltr';
      startSide = 'right';
      endSide = 'left';
    } else if (b.right < a.left - 8) {
      mode = 'rtl';
      startSide = 'left';
      endSide = 'right';
    } else {
      // Same column (or overlapping X range): check whether another card sits vertically between them.
      const upper = aAbove ? a : b;
      const lower = aAbove ? b : a;
      const colMinX = Math.min(upper.left, lower.left);
      const colMaxX = Math.max(upper.right, lower.right);
      const hasBetween = allBoxes.some(
        ([id, box]) =>
          id !== startId &&
          id !== endId &&
          box.right > colMinX + 4 &&
          box.left < colMaxX - 4 &&
          box.top >= upper.bottom - 4 &&
          box.bottom <= lower.top + 4,
      );
      if (!hasBetween && lower.top >= upper.bottom - 2) {
        mode = 'vertical-adj';
        startSide = aAbove ? 'bottom' : 'top';
        endSide = aAbove ? 'top' : 'bottom';
      } else {
        mode = 'same-col-arc';
        startSide = 'right';
        endSide = 'right';
      }
    }

    prepared.push({ link, index, startId, endId, a, b, bidirectional, mode, startSide, endSide, aAbove });
  }

  // Distribute anchor slots evenly along each side of each box, ordered by opposite endpoint to minimize crossings.
  const sideBuckets = new Map<string, { index: number; sortKey: number }[]>();
  const addSlot = (id: string, side: Side, index: number, sortKey: number) => {
    const key = `${id}\n${side}`;
    const list = sideBuckets.get(key) ?? [];
    list.push({ index, sortKey });
    sideBuckets.set(key, list);
  };
  for (const p of prepared) {
    const startKey = p.startSide === 'left' || p.startSide === 'right' ? midY(p.b) : midX(p.b);
    const endKey = p.endSide === 'left' || p.endSide === 'right' ? midY(p.a) : midX(p.a);
    addSlot(p.startId, p.startSide, p.index, startKey);
    addSlot(p.endId, p.endSide, p.index, endKey);
  }
  const slotPos = new Map<string, number>();
  for (const [key, list] of sideBuckets) {
    const [id, side] = key.split('\n') as [string, Side];
    const box = boxes.get(id)!;
    list.sort((x, y) => x.sortKey - y.sortKey || x.index - y.index);
    const horizontal = side === 'top' || side === 'bottom';
    const lo = horizontal ? box.left + 24 : box.top + 22;
    const hi = horizontal ? box.right - 24 : box.bottom - 22;
    const span = Math.max(0, hi - lo);
    list.forEach(({ index }, k) => {
      const pos = span > 0 ? lo + (span * (k + 1)) / (list.length + 1) : horizontal ? midX(box) : midY(box);
      slotPos.set(`${key}\n${index}`, round(pos));
    });
  }

  // Track obstacle-bypass channel usage and per-column same-column arc offsets so parallel curves stay separated.
  const channelHits = new Map<number, number>();
  const sameColArcByCol = new Map<number, number>();

  return prepared.map((p) => {
    const { link, index, startId, endId, a, b, bidirectional, mode, startSide, endSide } = p;
    const startSlot = slotPos.get(`${startId}\n${startSide}\n${index}`)!;
    const endSlot = slotPos.get(`${endId}\n${endSide}\n${index}`)!;
    const arrows: ProjectMapArrow[] = [];

    if (mode === 'vertical-adj') {
      const x = round((startSlot + endSlot) / 2);
      const yStartEdge = p.aAbove ? a.bottom : a.top;
      const yEndEdge = p.aAbove ? b.top : b.bottom;
      const dirY: 1 | -1 = p.aAbove ? 1 : -1;
      const y0 = round(yStartEdge + (bidirectional ? dirY * (ARROW_LEN - 1) : 0));
      const y1 = round(yEndEdge - dirY * (ARROW_LEN - 1));
      const d = `M${x} ${y0} L${x} ${y1}`;
      arrows.push({ x, y: round(yEndEdge), dx: 0, dy: dirY });
      if (bidirectional) {
        arrows.push({ x, y: round(yStartEdge), dx: 0, dy: -dirY as 1 | -1 });
      }
      return {
        id: link.id,
        fromGroupId: link.fromGroupId,
        toGroupId: link.toGroupId,
        relation: link.relation,
        ...(link.note ? { note: link.note } : {}),
        d,
        arrows,
        labelX: x,
        labelY: round((yStartEdge + yEndEdge) / 2),
      };
    }

    if (mode === 'same-col-arc') {
      const colKey = Math.round(Math.min(a.left, b.left) / 40);
      const offset = sameColArcByCol.get(colKey) ?? 0;
      sameColArcByCol.set(colKey, offset + 1);
      const xEdgeA = a.right;
      const xEdgeB = b.right;
      const x0 = round(xEdgeA + (bidirectional ? ARROW_LEN - 1 : 0));
      const x1 = round(xEdgeB + ARROW_LEN - 1);
      const bowX = round(Math.max(xEdgeA, xEdgeB) + Math.min(40, 22 + offset * 10));
      const d = `M${x0} ${startSlot} C${bowX} ${startSlot} ${bowX} ${endSlot} ${x1} ${endSlot}`;
      arrows.push({ x: round(xEdgeB), y: endSlot, dx: -1, dy: 0 });
      if (bidirectional) {
        arrows.push({ x: round(xEdgeA), y: startSlot, dx: -1, dy: 0 });
      }
      return {
        id: link.id,
        fromGroupId: link.fromGroupId,
        toGroupId: link.toGroupId,
        relation: link.relation,
        ...(link.note ? { note: link.note } : {}),
        d,
        arrows,
        labelX: round(0.125 * (x0 + x1) + 0.75 * bowX),
        labelY: round((startSlot + endSlot) / 2),
      };
    }

    // Horizontal cross-column edge (`ltr` or `rtl`)
    const dirX: 1 | -1 = mode === 'ltr' ? 1 : -1;
    const xStartEdge = mode === 'ltr' ? a.right : a.left;
    const xEndEdge = mode === 'ltr' ? b.left : b.right;
    const x0 = round(xStartEdge + (bidirectional ? dirX * (ARROW_LEN - 1) : 0));
    const x1 = round(xEndEdge - dirX * (ARROW_LEN - 1));
    const y0 = startSlot;
    const y1 = endSlot;

    arrows.push({ x: round(xEndEdge), y: y1, dx: dirX, dy: 0 });
    if (bidirectional) {
      arrows.push({ x: round(xStartEdge), y: y0, dx: -dirX as 1 | -1, dy: 0 });
    }

    // Check for intermediate card boxes lying strictly between the two endpoints horizontally.
    const minSpanX = Math.min(xStartEdge, xEndEdge);
    const maxSpanX = Math.max(xStartEdge, xEndEdge);
    const inSpan = allBoxes
      .filter(([id, box]) => id !== startId && id !== endId && box.right > minSpanX + 6 && box.left < maxSpanX - 6)
      .map(([, box]) => box);

    const isBlocked = inSpan.some((obs) => {
      const tL = Math.max(0, Math.min(1, (obs.left - xStartEdge) / (xEndEdge - xStartEdge)));
      const tR = Math.max(0, Math.min(1, (obs.right - xStartEdge) / (xEndEdge - xStartEdge)));
      const yL = y0 + (y1 - y0) * tL;
      const yR = y0 + (y1 - y0) * tR;
      const segMinY = Math.min(yL, yR);
      const segMaxY = Math.max(yL, yR);
      return segMaxY >= obs.top - 10 && segMinY <= obs.bottom + 10;
    });

    if (!isBlocked) {
      const cx = round((x0 + x1) / 2);
      const d = `M${x0} ${y0} C${cx} ${y0} ${cx} ${y1} ${x1} ${y1}`;
      return {
        id: link.id,
        fromGroupId: link.fromGroupId,
        toGroupId: link.toGroupId,
        relation: link.relation,
        ...(link.note ? { note: link.note } : {}),
        d,
        arrows,
        labelX: cx,
        labelY: round((y0 + y1) / 2),
      };
    }

    // Obstacle-aware channel routing: find clear horizontal lanes above, between, or below intermediate cards.
    const sortedObs = [...inSpan].sort((u, v) => u.top - v.top);
    const merged: { top: number; bottom: number }[] = [];
    for (const obs of sortedObs) {
      const prev = merged.at(-1);
      if (prev && obs.top <= prev.bottom + 14) {
        prev.bottom = Math.max(prev.bottom, obs.bottom);
      } else {
        merged.push({ top: obs.top, bottom: obs.bottom });
      }
    }
    const candidates: number[] = [];
    const topMost = merged[0]!.top;
    const bottomMost = merged.at(-1)!.bottom;
    if (topMost >= 30) candidates.push(Math.max(16, topMost - 16));
    for (let i = 0; i < merged.length - 1; i++) {
      const gap = merged[i + 1]!.top - merged[i]!.bottom;
      if (gap >= 20) candidates.push((merged[i]!.bottom + merged[i + 1]!.top) / 2);
    }
    candidates.push(bottomMost + 18);

    const targetY = (y0 + y1) / 2;
    let bestY = candidates[0]!;
    let bestDist = Math.abs(bestY - targetY);
    for (const cy of candidates.slice(1)) {
      const dist = Math.abs(cy - targetY);
      if (dist < bestDist) {
        bestDist = dist;
        bestY = cy;
      }
    }
    const bucketKey = Math.round(bestY / 10);
    const hit = channelHits.get(bucketKey) ?? 0;
    channelHits.set(bucketKey, hit + 1);
    const spread = hit === 0 ? 0 : (hit % 2 === 1 ? 1 : -1) * Math.ceil(hit / 2) * 10;
    const laneY = round(Math.max(14, bestY + spread));

    const obsMinLeft = Math.min(...inSpan.map((o) => o.left));
    const obsMaxRight = Math.max(...inSpan.map((o) => o.right));
    let xNearStart = mode === 'ltr' ? round(Math.max(x0 + 18, obsMinLeft - 18)) : round(Math.min(x0 - 18, obsMaxRight + 18));
    let xNearEnd = mode === 'ltr' ? round(Math.min(x1 - 18, obsMaxRight + 18)) : round(Math.max(x1 + 18, obsMinLeft - 18));
    if (mode === 'ltr' && xNearStart > xNearEnd) {
      const mid = round((x0 + x1) / 2);
      xNearStart = mid;
      xNearEnd = mid;
    } else if (mode === 'rtl' && xNearStart < xNearEnd) {
      const mid = round((x0 + x1) / 2);
      xNearStart = mid;
      xNearEnd = mid;
    }
    const c1x = round((x0 + xNearStart) / 2);
    const c2x = round((xNearEnd + x1) / 2);

    const d = `M${x0} ${y0} C${c1x} ${y0} ${c1x} ${laneY} ${xNearStart} ${laneY} L${xNearEnd} ${laneY} C${c2x} ${laneY} ${c2x} ${y1} ${x1} ${y1}`;
    return {
      id: link.id,
      fromGroupId: link.fromGroupId,
      toGroupId: link.toGroupId,
      relation: link.relation,
      ...(link.note ? { note: link.note } : {}),
      d,
      arrows,
      labelX: round((xNearStart + xNearEnd) / 2),
      labelY: laneY,
    };
  });
}
