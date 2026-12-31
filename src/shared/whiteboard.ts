/*
 * Pure logic for Harness Relay's Hierarchical Workflow Whiteboard (Blueprint Canvas):
 * - Formal-verified state helpers mirroring `bend/whiteboard.bend`
 * - Graph normalization & validation
 * - Multi-layer page tree, cycle/depth guards, archive partition, and child-page progress rollups
 * - Deterministic grid/stage auto-layout + SVG/PNG/Markdown/Share HTML export
 * - Revision visual diff (`solidified`, `reopened`, `added`, `removed`, `changed`)
 * - Blueprint-to-ProjectPlan conversion
 * - Compact `<whiteboard_state>` prompt rendering, `<whiteboard_comments>` formatting,
 *   and declarative `<whiteboard-patch>` block parsing (fallback for CLIs without Gateway MCP).
 *
 * Pure module shared by server and web client (no DOM, no Node APIs).
 */

import {
  PROJECT_PLAN_LIMITS,
  TASK_LIMITS,
  WHITEBOARD_ACTORS,
  WHITEBOARD_LIMITS,
  WHITEBOARD_NODE_STATUSES,
  type Lang,
  type PlannedThread,
  type TaskReview,
  type WhiteboardActor,
  type WhiteboardComment,
  type WhiteboardCommentStatus,
  type WhiteboardDiff,
  type WhiteboardEdge,
  type WhiteboardEdgeStyle,
  type WhiteboardFillStyle,
  type WhiteboardGraph,
  type WhiteboardGroup,
  type WhiteboardLegendItem,
  type WhiteboardNode,
  type WhiteboardNodeDiff,
  type WhiteboardNodeDiffKind,
  type WhiteboardNodeRef,
  type WhiteboardNodeStatus,
  type WhiteboardPage,
  type WhiteboardPageDiff,
  type WhiteboardScope,
  type WhiteboardView,
} from './types';
import { keptDepends, projectTitleKey } from './taskDepends';

// ---------------------------------------------------------------------------
// Bend-mirrored invariants (`bend/whiteboard.bend`)

/** Visual fill style for a node status (`node_fill_style` in `bend/whiteboard.bend`). */
export function whiteboardNodeFillStyle(status: WhiteboardNodeStatus): WhiteboardFillStyle {
  switch (status) {
    case 'planned':
      return 'hollow';
    case 'in_progress':
      return 'partial';
    case 'done':
      return 'solid';
    case 'blocked':
      return 'blocked';
  }
}

/** Resulting node status when locking a blueprint (`blueprint_lock_status` in `bend/whiteboard.bend`). */
export function blueprintLockStatus(resetToPlanned: boolean, current: WhiteboardNodeStatus): WhiteboardNodeStatus {
  return resetToPlanned ? 'planned' : current;
}

/** Whether reparenting a page is valid (`page_reparent_allowed` in `bend/whiteboard.bend`). */
export function whiteboardPageReparentAllowed(isSelf: boolean, isDescendant: boolean, exceedsMaxDepth: boolean): boolean {
  return !isSelf && !isDescendant && !exceedsMaxDepth;
}

/** Whether a page appears in the active hierarchy tree (`page_in_active_tree` in `bend/whiteboard.bend`). */
export function whiteboardPageInActiveTree(archived: boolean): boolean {
  return !archived;
}

/** Whether child-page completion should suggest solidifying a parent node (`rollup_suggests_solid` in `bend/whiteboard.bend`). */
export function whiteboardRollupSuggestsSolid(hasChildren: boolean, allChildrenDone: boolean, parentStatus: WhiteboardNodeStatus): boolean {
  if (!hasChildren || !allChildrenDone) return false;
  return parentStatus !== 'done';
}

/** Revision diff classification for one node (`classify_node_diff` in `bend/whiteboard.bend`). */
export function classifyWhiteboardNodeDiff(
  inFrom: boolean,
  inTo: boolean,
  fromStatus: WhiteboardNodeStatus,
  toStatus: WhiteboardNodeStatus,
  contentChanged: boolean,
): WhiteboardNodeDiffKind {
  if (!inFrom && !inTo) return 'unchanged';
  if (!inFrom && inTo) return 'added';
  if (inFrom && !inTo) return 'removed';
  if (fromStatus === 'done' && toStatus !== 'done') return 'reopened';
  if (fromStatus !== 'done' && toStatus === 'done') return 'solidified';
  if (fromStatus !== toStatus) return 'changed';
  return contentChanged ? 'changed' : 'unchanged';
}

/** Whether a comment may be batched into a revision prompt (`comment_dispatch_allowed` in `bend/whiteboard.bend`). */
export function whiteboardCommentDispatchAllowed(status: WhiteboardCommentStatus): boolean {
  return status === 'open';
}

/** Whether a linked whiteboard node auto-solidifies on task completion/approval (`linked_node_auto_solidifies` in `bend/whiteboard.bend`). */
export function linkedNodeAutoSolidifies(review: TaskReview | undefined, userApproved: boolean, current: WhiteboardNodeStatus): boolean {
  if (current === 'done') return false;
  if ((review ?? 'auto') === 'auto') return true;
  return userApproved;
}

/** Effective whiteboard scope for a conversation (`effective_whiteboard_scope` in `bend/whiteboard.bend`). */
export function effectiveWhiteboardScope(inProject: boolean): WhiteboardScope {
  return inProject ? 'project' : 'conversation';
}

// ---------------------------------------------------------------------------
// Sanitization & normalization

const cut = (s: string, max: number): string => ([...s].length > max ? [...s].slice(0, max).join('') : s);
const cleanLine = (v: unknown, max: number): string => (typeof v === 'string' ? cut(v.replace(/\s+/g, ' ').trim(), max) : '');
const cleanBlock = (v: unknown, max: number): string => (typeof v === 'string' ? cut(v.trim(), max) : '');
const finiteNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(-10_000, Math.min(50_000, Math.round(v))) : undefined;

export function isWhiteboardActor(v: unknown): v is WhiteboardActor {
  return typeof v === 'string' && (WHITEBOARD_ACTORS as readonly string[]).includes(v);
}

export function isWhiteboardNodeStatus(v: unknown): v is WhiteboardNodeStatus {
  return typeof v === 'string' && (WHITEBOARD_NODE_STATUSES as readonly string[]).includes(v);
}

export function sanitizeId(raw: unknown, fallback: string): string {
  const s = typeof raw === 'string' ? raw.trim().replace(/[^A-Za-z0-9_.-]/g, '_') : '';
  return s ? cut(s, 80) : fallback;
}

export function defaultWhiteboardLegend(lang: Lang = 'zh-TW'): WhiteboardLegendItem[] {
  return lang === 'zh-TW'
    ? [
        { actor: 'code', label: '程式' },
        { actor: 'ai', label: 'AI' },
        { actor: 'human', label: '人' },
      ]
    : [
        { actor: 'code', label: 'Code' },
        { actor: 'ai', label: 'AI' },
        { actor: 'human', label: 'Human' },
      ];
}

export function sanitizeLegend(raw: unknown): WhiteboardLegendItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const byActor = new Map<WhiteboardActor, string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    if (!isWhiteboardActor(o.actor)) continue;
    const label = cleanLine(o.label, 40);
    if (label) byActor.set(o.actor, label);
  }
  if (!byActor.size) return undefined;
  return WHITEBOARD_ACTORS.filter((a) => byActor.has(a)).map((actor) => ({ actor, label: byActor.get(actor)! }));
}

export function sanitizeNodeRef(raw: unknown): WhiteboardNodeRef | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const threadId = cleanLine(o.threadId, 120) || undefined;
  const cardId = cleanLine(o.cardId, 120) || undefined;
  const commandName = cleanLine(o.commandName, 120) || undefined;
  const skillName = cleanLine(o.skillName, 120) || undefined;
  const messageId = cleanLine(o.messageId, 120) || undefined;
  const files = Array.isArray(o.files)
    ? o.files
        .map((f) => cleanLine(f, 260))
        .filter(Boolean)
        .slice(0, 20)
    : undefined;
  const ref: WhiteboardNodeRef = {
    ...(threadId ? { threadId } : {}),
    ...(cardId ? { cardId } : {}),
    ...(files?.length ? { files } : {}),
    ...(commandName ? { commandName } : {}),
    ...(skillName ? { skillName } : {}),
    ...(messageId ? { messageId } : {}),
  };
  return Object.keys(ref).length ? ref : undefined;
}

/** Normalizes arbitrary untrusted graph input into a strictly bounded `WhiteboardGraph`. */
export function normalizeWhiteboardGraph(raw: unknown): WhiteboardGraph {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const subtitle = cleanLine(o.subtitle, WHITEBOARD_LIMITS.subtitleChars) || undefined;

  const groups: WhiteboardGroup[] = [];
  const groupIds = new Set<string>();
  if (Array.isArray(o.groups)) {
    for (let i = 0; i < o.groups.length && groups.length < WHITEBOARD_LIMITS.maxGroupsPerPage; i++) {
      const item = o.groups[i];
      if (!item || typeof item !== 'object') continue;
      const g = item as Record<string, unknown>;
      const title = cleanLine(g.title, WHITEBOARD_LIMITS.titleChars);
      if (!title) continue;
      let id = sanitizeId(g.id, `g_${groups.length + 1}`);
      while (groupIds.has(id)) id = `${id}_${groups.length + 1}`;
      groupIds.add(id);
      const sub = cleanLine(g.subtitle, WHITEBOARD_LIMITS.subtitleChars) || undefined;
      const order = typeof g.order === 'number' && Number.isFinite(g.order) ? g.order : groups.length;
      const childPageId = cleanLine(g.childPageId, 120) || undefined;
      const x = finiteNum(g.x);
      const y = finiteNum(g.y);
      groups.push({
        id,
        title,
        order,
        ...(sub ? { subtitle: sub } : {}),
        ...(childPageId ? { childPageId } : {}),
        ...(x !== undefined ? { x } : {}),
        ...(y !== undefined ? { y } : {}),
      });
    }
  }
  groups.sort((a, b) => a.order - b.order);

  const nodes: WhiteboardNode[] = [];
  const nodeIds = new Set<string>();
  if (Array.isArray(o.nodes)) {
    for (let i = 0; i < o.nodes.length && nodes.length < WHITEBOARD_LIMITS.maxNodesPerPage; i++) {
      const item = o.nodes[i];
      if (!item || typeof item !== 'object') continue;
      const n = item as Record<string, unknown>;
      const label = cleanLine(n.label, WHITEBOARD_LIMITS.labelChars);
      if (!label) continue;
      let id = sanitizeId(n.id, `n_${nodes.length + 1}`);
      while (nodeIds.has(id) || groupIds.has(id)) id = `${id}_${nodes.length + 1}`;
      nodeIds.add(id);
      const rawGroup = cleanLine(n.groupId, 80);
      const groupId = rawGroup && groupIds.has(rawGroup) ? rawGroup : undefined;
      const actor: WhiteboardActor = isWhiteboardActor(n.actor) ? n.actor : 'ai';
      const status: WhiteboardNodeStatus = isWhiteboardNodeStatus(n.status) ? n.status : 'planned';
      const note = cleanBlock(n.note, WHITEBOARD_LIMITS.noteChars) || undefined;
      const evidence = cleanBlock(n.evidence, WHITEBOARD_LIMITS.evidenceChars) || undefined;
      const childPageId = cleanLine(n.childPageId, 120) || undefined;
      const refs = sanitizeNodeRef(n.refs);
      const x = finiteNum(n.x);
      const y = finiteNum(n.y);
      nodes.push({
        id,
        label,
        actor,
        status,
        ...(groupId ? { groupId } : {}),
        ...(note ? { note } : {}),
        ...(evidence ? { evidence } : {}),
        ...(childPageId ? { childPageId } : {}),
        ...(refs ? { refs } : {}),
        ...(x !== undefined ? { x } : {}),
        ...(y !== undefined ? { y } : {}),
      });
    }
  }

  const validTargets = new Set<string>([...groupIds, ...nodeIds]);
  const edges: WhiteboardEdge[] = [];
  const edgeIds = new Set<string>();
  if (Array.isArray(o.edges)) {
    for (let i = 0; i < o.edges.length && edges.length < WHITEBOARD_LIMITS.maxEdgesPerPage; i++) {
      const item = o.edges[i];
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      const from = cleanLine(e.from, 80);
      const to = cleanLine(e.to, 80);
      if (!from || !to || from === to || !validTargets.has(from) || !validTargets.has(to)) continue;
      let id = sanitizeId(e.id, `e_${edges.length + 1}`);
      while (edgeIds.has(id)) id = `${id}_${edges.length + 1}`;
      edgeIds.add(id);
      const label = cleanLine(e.label, 80) || undefined;
      const style: WhiteboardEdgeStyle = e.style === 'dashed' ? 'dashed' : 'solid';
      edges.push({ id, from, to, ...(label ? { label } : {}), ...(style === 'dashed' ? { style } : {}) });
    }
  }

  const notes = Array.isArray(o.notes)
    ? o.notes
        .map((line) => cleanLine(line, 240))
        .filter(Boolean)
        .slice(0, WHITEBOARD_LIMITS.maxNotesPerPage)
    : undefined;
  const legend = sanitizeLegend(o.legend);

  return {
    ...(subtitle ? { subtitle } : {}),
    groups,
    nodes,
    edges,
    ...(notes?.length ? { notes } : {}),
    ...(legend ? { legend } : {}),
  };
}

// ---------------------------------------------------------------------------
// Page tree, depth, cycles & rollups

export interface WhiteboardPageTreeNode {
  page: WhiteboardPage;
  depth: number;
  children: WhiteboardPageTreeNode[];
  rollup: WhiteboardProgress;
}

export interface WhiteboardProgress {
  total: number;
  done: number;
  inProgress: number;
  blocked: number;
  planned: number;
  allDone: boolean;
}

/** Computes the nesting depth (0 for root pages) of `parentPageId`. */
export function whiteboardPageDepth(pages: readonly Pick<WhiteboardPage, 'id' | 'parentPageId'>[], parentPageId: string | null): number {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const seen = new Set<string>();
  let depth = 0;
  let cur = parentPageId;
  while (cur) {
    if (seen.has(cur)) return WHITEBOARD_LIMITS.maxDepth + 1;
    seen.add(cur);
    depth++;
    const p = byId.get(cur);
    if (!p) break;
    cur = p.parentPageId;
  }
  return depth;
}

/** Whether setting `pageId`'s parent to `newParentId` is forbidden (self, descendant, or exceeds `maxDepth`). */
export function canReparentWhiteboardPage(
  pages: readonly Pick<WhiteboardPage, 'id' | 'parentPageId'>[],
  pageId: string,
  newParentId: string | null,
): boolean {
  if (!newParentId) return true;
  const isSelf = pageId === newParentId;
  const byId = new Map(pages.map((p) => [p.id, p]));
  let isDescendant = false;
  const seen = new Set<string>();
  let cur: string | null = newParentId;
  while (cur) {
    if (cur === pageId) {
      isDescendant = true;
      break;
    }
    if (seen.has(cur)) {
      isDescendant = true;
      break;
    }
    seen.add(cur);
    cur = byId.get(cur)?.parentPageId ?? null;
  }
  // Subtree depth below `pageId` must also stay within `maxDepth`.
  const childrenOf = new Map<string, string[]>();
  for (const p of pages) {
    if (p.parentPageId) {
      const list = childrenOf.get(p.parentPageId) ?? [];
      list.push(p.id);
      childrenOf.set(p.parentPageId, list);
    }
  }
  const subtreeHeight = (id: string, visited = new Set<string>()): number => {
    if (visited.has(id)) return 0;
    visited.add(id);
    let max = 0;
    for (const c of childrenOf.get(id) ?? []) {
      max = Math.max(max, 1 + subtreeHeight(c, visited));
    }
    return max;
  };
  const newDepth = whiteboardPageDepth(pages, newParentId) + subtreeHeight(pageId);
  const exceedsMaxDepth = newDepth > WHITEBOARD_LIMITS.maxDepth;
  return whiteboardPageReparentAllowed(isSelf, isDescendant, exceedsMaxDepth);
}

/** Ancestor breadcrumb chain from root down to `pageId`. */
export function whiteboardPageAncestors(pages: readonly WhiteboardPage[], pageId: string): WhiteboardPage[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const chain: WhiteboardPage[] = [];
  const seen = new Set<string>();
  let cur = byId.get(pageId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentPageId ? byId.get(cur.parentPageId) : undefined;
  }
  return chain;
}

/** Node progress counts for a single page. */
export function computePageProgress(page: Pick<WhiteboardPage, 'graph'>): WhiteboardProgress {
  let done = 0;
  let inProgress = 0;
  let blocked = 0;
  let planned = 0;
  for (const n of page.graph.nodes) {
    if (n.status === 'done') done++;
    else if (n.status === 'in_progress') inProgress++;
    else if (n.status === 'blocked') blocked++;
    else planned++;
  }
  const total = page.graph.nodes.length;
  return { total, done, inProgress, blocked, planned, allDone: total > 0 && done === total };
}

/** Total progress across all non-archived pages (excluding archived pages per `page_in_active_tree`). */
export function computeWhiteboardProgress(pages: readonly WhiteboardPage[]): WhiteboardProgress {
  let total = 0;
  let done = 0;
  let inProgress = 0;
  let blocked = 0;
  let planned = 0;
  for (const page of pages) {
    if (!whiteboardPageInActiveTree(page.archived)) continue;
    const p = computePageProgress(page);
    total += p.total;
    done += p.done;
    inProgress += p.inProgress;
    blocked += p.blocked;
    planned += p.planned;
  }
  return { total, done, inProgress, blocked, planned, allDone: total > 0 && done === total };
}

/** Finds the child page linked from a group or node (by explicit `childPageId` or matching `parentPageId + parentTargetId`). */
export function findChildPage(
  pages: readonly WhiteboardPage[],
  parentPageId: string,
  targetId: string,
  explicitChildPageId?: string,
): WhiteboardPage | undefined {
  if (explicitChildPageId) {
    const direct = pages.find((p) => p.id === explicitChildPageId && whiteboardPageInActiveTree(p.archived));
    if (direct) return direct;
  }
  return pages.find((p) => whiteboardPageInActiveTree(p.archived) && p.parentPageId === parentPageId && p.parentTargetId === targetId);
}

/** Rollup progress of a child page (recursive across its active descendants) plus whether the parent should flip solid. */
export function computeChildPageRollup(
  pages: readonly WhiteboardPage[],
  childPageId: string,
  parentStatus: WhiteboardNodeStatus = 'planned',
): WhiteboardProgress & { suggestSolid: boolean } {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const visited = new Set<string>();
  const activeChildrenOf = new Map<string, WhiteboardPage[]>();
  for (const p of pages) {
    if (!whiteboardPageInActiveTree(p.archived) || !p.parentPageId) continue;
    const list = activeChildrenOf.get(p.parentPageId) ?? [];
    list.push(p);
    activeChildrenOf.set(p.parentPageId, list);
  }
  let total = 0;
  let done = 0;
  let inProgress = 0;
  let blocked = 0;
  let planned = 0;
  const walk = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const page = byId.get(id);
    if (!page || !whiteboardPageInActiveTree(page.archived)) return;
    const p = computePageProgress(page);
    total += p.total;
    done += p.done;
    inProgress += p.inProgress;
    blocked += p.blocked;
    planned += p.planned;
    for (const child of activeChildrenOf.get(id) ?? []) walk(child.id);
  };
  walk(childPageId);
  const allDone = total > 0 && done === total;
  return {
    total,
    done,
    inProgress,
    blocked,
    planned,
    allDone,
    suggestSolid: whiteboardRollupSuggestsSolid(total > 0, allDone, parentStatus),
  };
}

/** Partitions pages into an ordered active hierarchy tree and a flat archived list. */
export function buildWhiteboardPageTree(pages: readonly WhiteboardPage[]): {
  active: WhiteboardPageTreeNode[];
  archived: WhiteboardPage[];
  totalActiveCount: number;
} {
  const activePages = pages
    .filter((p) => whiteboardPageInActiveTree(p.archived))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  const archived = pages.filter((p) => !whiteboardPageInActiveTree(p.archived)).sort((a, b) => b.updatedAt - a.updatedAt);

  const activeById = new Map(activePages.map((p) => [p.id, p]));
  const childrenMap = new Map<string | null, WhiteboardPage[]>();
  for (const p of activePages) {
    const key = p.parentPageId && activeById.has(p.parentPageId) ? p.parentPageId : null;
    const list = childrenMap.get(key) ?? [];
    list.push(p);
    childrenMap.set(key, list);
  }

  const visited = new Set<string>();
  const build = (parentId: string | null, depth: number): WhiteboardPageTreeNode[] => {
    if (depth > WHITEBOARD_LIMITS.maxDepth) return [];
    const list = childrenMap.get(parentId) ?? [];
    const out: WhiteboardPageTreeNode[] = [];
    for (const page of list) {
      if (visited.has(page.id)) continue;
      visited.add(page.id);
      out.push({
        page,
        depth,
        children: build(page.id, depth + 1),
        rollup: computePageProgress(page),
      });
    }
    return out;
  };

  return {
    active: build(null, 0),
    archived,
    totalActiveCount: activePages.length,
  };
}

/** Flattens the active page tree in depth-first order (for dropdown lists and keyboard navigation). */
export function flattenPageTree(nodes: readonly WhiteboardPageTreeNode[]): WhiteboardPageTreeNode[] {
  const out: WhiteboardPageTreeNode[] = [];
  const walk = (list: readonly WhiteboardPageTreeNode[]) => {
    for (const n of list) {
      out.push(n);
      if (n.children.length) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

// ---------------------------------------------------------------------------
// Blueprint locking & revision diffing

/** Returns a deep copy of pages with node statuses passed through `blueprintLockStatus`. */
export function applyBlueprintLockToPages(pages: readonly WhiteboardPage[], resetToPlanned: boolean): WhiteboardPage[] {
  return pages.map((p) => ({
    ...p,
    graph: {
      ...p.graph,
      groups: p.graph.groups.map((g) => ({ ...g })),
      nodes: p.graph.nodes.map((n) => ({
        ...n,
        status: blueprintLockStatus(resetToPlanned, n.status),
        ...(resetToPlanned ? { evidence: undefined } : {}),
      })),
      edges: p.graph.edges.map((e) => ({ ...e })),
      ...(p.graph.notes ? { notes: [...p.graph.notes] } : {}),
      ...(p.graph.legend ? { legend: p.graph.legend.map((l) => ({ ...l })) } : {}),
    },
  }));
}

/** Computes a structured node- and page-level visual diff between two snapshots. */
export function diffWhiteboardPages(
  from: { version: number; label: string; pages: readonly WhiteboardPage[] },
  to: { version: number; label: string; pages: readonly WhiteboardPage[] },
): WhiteboardDiff {
  const fromPages = new Map(from.pages.filter((p) => !p.archived).map((p) => [p.id, p]));
  const toPages = new Map(to.pages.filter((p) => !p.archived).map((p) => [p.id, p]));
  const allPageIds = [...new Set([...toPages.keys(), ...fromPages.keys()])];

  const pageDiffs: WhiteboardPageDiff[] = [];
  const summary = {
    addedNodes: 0,
    removedNodes: 0,
    solidifiedNodes: 0,
    reopenedNodes: 0,
    changedNodes: 0,
    addedPages: 0,
    removedPages: 0,
  };

  for (const pageId of allPageIds) {
    const fp = fromPages.get(pageId);
    const tp = toPages.get(pageId);
    const fromNodes = new Map((fp?.graph.nodes ?? []).map((n) => [n.id, n]));
    const toNodes = new Map((tp?.graph.nodes ?? []).map((n) => [n.id, n]));
    const allNodeIds = [...new Set([...toNodes.keys(), ...fromNodes.keys()])];
    const nodeDiffs: WhiteboardNodeDiff[] = [];
    let anyNodeChange = false;

    for (const nodeId of allNodeIds) {
      const before = fromNodes.get(nodeId);
      const after = toNodes.get(nodeId);
      const contentChanged =
        Boolean(before && after) &&
        (before!.label !== after!.label ||
          before!.actor !== after!.actor ||
          (before!.note ?? '') !== (after!.note ?? '') ||
          (before!.groupId ?? '') !== (after!.groupId ?? ''));
      const kind = classifyWhiteboardNodeDiff(
        Boolean(before),
        Boolean(after),
        before?.status ?? 'planned',
        after?.status ?? 'planned',
        contentChanged,
      );
      if (kind !== 'unchanged') anyNodeChange = true;
      if (kind === 'added') summary.addedNodes++;
      else if (kind === 'removed') summary.removedNodes++;
      else if (kind === 'solidified') summary.solidifiedNodes++;
      else if (kind === 'reopened') summary.reopenedNodes++;
      else if (kind === 'changed') summary.changedNodes++;
      nodeDiffs.push({ nodeId, kind, ...(before ? { before } : {}), ...(after ? { after } : {}) });
    }

    let pageKind: WhiteboardPageDiff['kind'] = 'unchanged';
    if (!fp && tp) {
      pageKind = 'added';
      summary.addedPages++;
    } else if (fp && !tp) {
      pageKind = 'removed';
      summary.removedPages++;
    } else if (anyNodeChange || fp!.title !== tp!.title || fp!.graph.edges.length !== tp!.graph.edges.length) {
      pageKind = 'modified';
    }

    pageDiffs.push({
      pageId,
      title: tp?.title ?? fp?.title ?? pageId,
      kind: pageKind,
      nodes: nodeDiffs,
    });
  }

  return {
    fromVersion: from.version,
    toVersion: to.version,
    fromLabel: from.label,
    toLabel: to.label,
    pages: pageDiffs,
    summary,
  };
}

// ---------------------------------------------------------------------------
// Deterministic auto-layout for Canvas & pure SVG export

export interface LayoutBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LayoutEdge {
  edge: WhiteboardEdge;
  path: string;
  labelX: number;
  labelY: number;
  isFeedback: boolean;
}

export interface WhiteboardPageLayout {
  width: number;
  height: number;
  headerHeight: number;
  groupBoxes: Map<string, LayoutBox>;
  nodeBoxes: Map<string, LayoutBox>;
  ungroupedNodes: WhiteboardNode[];
  edges: LayoutEdge[];
  notesY: number;
}

const LAYOUT = {
  padX: 36,
  padTop: 28,
  headerH: 122,
  groupW: 248,
  groupPadX: 14,
  groupHeaderH: 38,
  groupPadBottom: 14,
  nodeH: 40,
  nodeGap: 10,
  colGap: 72,
  rowGap: 68,
  feedbackMargin: 56,
  notesLineH: 20,
} as const;

/**
 * Computes a deterministic, crisp visual layout matching the multi-row stage blueprint style
 * (e.g. stages 1-3 on row 1, stages 4-7 on row 2, ungrouped nodes below, orthogonal arrows with
 * edge labels, and dashed feedback loops routed cleanly along the bottom).
 */
export function layoutWhiteboardPage(graph: WhiteboardGraph, columns = 3): WhiteboardPageLayout {
  const cols = Math.max(1, Math.min(4, columns));
  const groups = [...graph.groups].sort((a, b) => a.order - b.order);
  const nodesByGroup = new Map<string, WhiteboardNode[]>();
  const ungroupedNodes: WhiteboardNode[] = [];

  for (const node of graph.nodes) {
    if (node.groupId && groups.some((g) => g.id === node.groupId)) {
      const list = nodesByGroup.get(node.groupId) ?? [];
      list.push(node);
      nodesByGroup.set(node.groupId, list);
    } else {
      ungroupedNodes.push(node);
    }
  }

  const groupBoxes = new Map<string, LayoutBox>();
  const nodeBoxes = new Map<string, LayoutBox>();

  // Arrange groups in rows: when there are 7 groups (classic 3 + 4 layout like the reference),
  // put 3 on row 1 and 4 on row 2 when cols === 3; otherwise wrap every `cols` groups.
  const rows: WhiteboardGroup[][] = [];
  if (cols === 3 && groups.length === 7) {
    rows.push(groups.slice(0, 3), groups.slice(3, 7));
  } else {
    for (let i = 0; i < groups.length; i += cols) rows.push(groups.slice(i, i + cols));
  }

  let curY = LAYOUT.padTop + LAYOUT.headerH;
  let maxX = LAYOUT.padX * 2 + LAYOUT.groupW * Math.min(Math.max(rows[0]?.length ?? 1, 1), 3);

  for (const row of rows) {
    let rowMaxH = 0;
    const heights = row.map((g) => {
      const count = (nodesByGroup.get(g.id) ?? []).length;
      return LAYOUT.groupHeaderH + Math.max(1, count) * LAYOUT.nodeH + Math.max(0, count - 1) * LAYOUT.nodeGap + LAYOUT.groupPadBottom;
    });
    for (const h of heights) rowMaxH = Math.max(rowMaxH, h);

    row.forEach((g, idx) => {
      const autoX = LAYOUT.padX + idx * (LAYOUT.groupW + LAYOUT.colGap);
      const autoY = curY;
      const gx = g.x ?? autoX;
      const gy = g.y ?? autoY;
      const gh = heights[idx]!;
      groupBoxes.set(g.id, { id: g.id, x: gx, y: gy, w: LAYOUT.groupW, h: gh });
      maxX = Math.max(maxX, gx + LAYOUT.groupW + LAYOUT.padX);

      const gNodes = nodesByGroup.get(g.id) ?? [];
      gNodes.forEach((node, nIdx) => {
        const nx = node.x ?? gx + LAYOUT.groupPadX;
        const ny = node.y ?? gy + LAYOUT.groupHeaderH + nIdx * (LAYOUT.nodeH + LAYOUT.nodeGap);
        nodeBoxes.set(node.id, {
          id: node.id,
          x: nx,
          y: ny,
          w: LAYOUT.groupW - LAYOUT.groupPadX * 2,
          h: LAYOUT.nodeH,
        });
      });
    });

    curY += rowMaxH + LAYOUT.rowGap;
  }

  // Layout any ungrouped free nodes in a clean grid below the stage groups.
  if (ungroupedNodes.length) {
    const freeCols = Math.max(1, Math.min(cols, ungroupedNodes.length));
    const nodeW = LAYOUT.groupW - LAYOUT.groupPadX * 2;
    ungroupedNodes.forEach((node, idx) => {
      const col = idx % freeCols;
      const rowIdx = Math.floor(idx / freeCols);
      const nx = node.x ?? LAYOUT.padX + col * (nodeW + LAYOUT.colGap);
      const ny = node.y ?? curY + rowIdx * (LAYOUT.nodeH + 24);
      nodeBoxes.set(node.id, { id: node.id, x: nx, y: ny, w: nodeW, h: LAYOUT.nodeH });
      maxX = Math.max(maxX, nx + nodeW + LAYOUT.padX);
    });
    const freeRows = Math.ceil(ungroupedNodes.length / freeCols);
    curY += freeRows * (LAYOUT.nodeH + 24) + 24;
  }

  // Compute bottom of all boxes before routing feedback loops.
  let maxBoxBottom = curY - LAYOUT.rowGap;
  for (const b of groupBoxes.values()) maxBoxBottom = Math.max(maxBoxBottom, b.y + b.h);
  for (const b of nodeBoxes.values()) maxBoxBottom = Math.max(maxBoxBottom, b.y + b.h);
  if (maxBoxBottom < LAYOUT.padTop + LAYOUT.headerH + 140) maxBoxBottom = LAYOUT.padTop + LAYOUT.headerH + 140;

  // Route edges cleanly.
  const boxOf = (id: string) => groupBoxes.get(id) ?? nodeBoxes.get(id);
  const edges: LayoutEdge[] = [];
  let feedbackLane = 0;

  for (const edge of graph.edges) {
    const a = boxOf(edge.from);
    const b = boxOf(edge.to);
    if (!a || !b) continue;
    const isFeedback = edge.style === 'dashed' || (b.y <= a.y + 8 && b.x + b.w < a.x);
    if (isFeedback) {
      feedbackLane++;
      const startX = a.x + a.w / 2;
      const startY = a.y + a.h;
      const endX = b.x + b.w / 2;
      const endY = b.y + b.h;
      const railY = maxBoxBottom + 24 + (feedbackLane - 1) * 28;
      const path = `M ${startX} ${startY} L ${startX} ${railY} L ${endX} ${railY} L ${endX} ${endY + 4}`;
      edges.push({ edge, path, labelX: (startX + endX) / 2, labelY: railY - 6, isFeedback: true });
    } else if (Math.abs(a.y - b.y) < 40 && b.x >= a.x + a.w - 4) {
      // Same row, left-to-right horizontal arrow.
      const startX = a.x + a.w;
      const startY = a.y + a.h / 2;
      const endX = b.x;
      const endY = b.y + b.h / 2;
      const midX = (startX + endX) / 2;
      const path =
        Math.abs(startY - endY) < 4
          ? `M ${startX} ${startY} L ${endX - 4} ${endY}`
          : `M ${startX} ${startY} L ${midX} ${startY} L ${midX} ${endY} L ${endX - 4} ${endY}`;
      edges.push({ edge, path, labelX: midX, labelY: (startY + endY) / 2 - 8, isFeedback: false });
    } else if (b.y >= a.y + a.h - 4) {
      // Row wrap (e.g., end of row 1 to start of row 2) or vertical drop.
      const startX = a.x + a.w / 2;
      const startY = a.y + a.h;
      const endX = b.x + b.w / 2;
      const endY = b.y;
      const midY = startY + Math.max(22, (endY - startY) / 2);
      const path = `M ${startX} ${startY} L ${startX} ${midY} L ${endX} ${midY} L ${endX} ${endY - 4}`;
      edges.push({ edge, path, labelX: (startX + endX) / 2, labelY: midY - 6, isFeedback: false });
    } else {
      // Fallback smooth step connector.
      const startX = a.x + a.w;
      const startY = a.y + a.h / 2;
      const endX = b.x;
      const endY = b.y + b.h / 2;
      const midX = (startX + endX) / 2;
      const path = `M ${startX} ${startY} C ${midX} ${startY}, ${midX} ${endY}, ${endX - 4} ${endY}`;
      edges.push({ edge, path, labelX: midX, labelY: (startY + endY) / 2 - 8, isFeedback: false });
    }
  }

  const afterFeedbackY = maxBoxBottom + (feedbackLane > 0 ? 32 + feedbackLane * 28 : 24);
  const notesCount = graph.notes?.length ?? 0;
  const notesHeight = notesCount > 0 ? 20 + notesCount * LAYOUT.notesLineH : 0;
  const totalHeight = Math.max(420, afterFeedbackY + notesHeight + 36);
  const totalWidth = Math.max(760, maxX);

  return {
    width: totalWidth,
    height: totalHeight,
    headerHeight: LAYOUT.headerH,
    groupBoxes,
    nodeBoxes,
    ungroupedNodes,
    edges,
    notesY: afterFeedbackY + 8,
  };
}

// ---------------------------------------------------------------------------
// Pure SVG, Markdown & Zero-JS Share HTML Exporters (Phase 3)

function escXml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

interface ThemeColors {
  bg: string;
  grid: string;
  text: string;
  muted: string;
  groupBg: string;
  groupBorder: string;
  edge: string;
  edgeLabelBg: string;
  actors: Record<WhiteboardActor, { solidBg: string; solidText: string; border: string; hollowText: string; partialBg: string }>;
  blockedBorder: string;
}

const DARK_THEME: ThemeColors = {
  bg: '#111214',
  grid: '#1d1f24',
  text: '#f3f4f6',
  muted: '#9ca3af',
  groupBg: '#16181c',
  groupBorder: '#343841',
  edge: '#7b8290',
  edgeLabelBg: '#111214',
  actors: {
    code: { solidBg: '#c8cbd2', solidText: '#111214', border: '#8c929f', hollowText: '#d1d5db', partialBg: '#272a32' },
    ai: { solidBg: '#67a4f8', solidText: '#0b1628', border: '#5c9cf5', hollowText: '#93c5fd', partialBg: '#162844' },
    human: { solidBg: '#f09467', solidText: '#231005', border: '#e58859', hollowText: '#fdba74', partialBg: '#361f14' },
  },
  blockedBorder: '#f87171',
};

const LIGHT_THEME: ThemeColors = {
  bg: '#f9fafb',
  grid: '#e5e7eb',
  text: '#111827',
  muted: '#4b5563',
  groupBg: '#ffffff',
  groupBorder: '#d1d5db',
  edge: '#6b7280',
  edgeLabelBg: '#f9fafb',
  actors: {
    code: { solidBg: '#4b5563', solidText: '#ffffff', border: '#6b7280', hollowText: '#374151', partialBg: '#f3f4f6' },
    ai: { solidBg: '#2563eb', solidText: '#ffffff', border: '#2563eb', hollowText: '#1d4ed8', partialBg: '#eff6ff' },
    human: { solidBg: '#ea580c', solidText: '#ffffff', border: '#ea580c', hollowText: '#c2410c', partialBg: '#fff7ed' },
  },
  blockedBorder: '#dc2626',
};

/** Generates a standalone, script-free SVG rendering of a whiteboard page (for export & Project Share). */
export function exportWhiteboardPageSvg(
  board: Pick<WhiteboardView, 'title' | 'version' | 'legend'>,
  page: WhiteboardPage,
  opts: { theme?: 'dark' | 'light'; lang?: Lang } = {},
): string {
  const theme = opts.theme === 'light' ? LIGHT_THEME : DARK_THEME;
  const lang = opts.lang ?? 'zh-TW';
  const layout = layoutWhiteboardPage(page.graph, 3);
  const legend = page.graph.legend ?? board.legend ?? defaultWhiteboardLegend(lang);
  const solidHollowText = lang === 'zh-TW' ? '實心 = 已完成   空心 = 待施工' : 'Solid = Done   Hollow = Planned';

  const safePageKey = sanitizeId(page.id, 'p');
  const gridId = `wb-grid-${safePageKey}`;
  const arrowId = `wb-arrow-${safePageKey}`;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}" role="img" aria-label="${escXml(page.title)}">`,
  );
  parts.push(`<defs>
    <pattern id="${gridId}" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M 32 0 L 0 0 0 32" fill="none" stroke="${theme.grid}" stroke-width="1"/>
    </pattern>
    <marker id="${arrowId}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 8 5 L 0 9 z" fill="${theme.edge}"/>
    </marker>
  </defs>`);
  parts.push(`<rect width="${layout.width}" height="${layout.height}" fill="${theme.bg}"/>`);
  parts.push(`<rect width="${layout.width}" height="${layout.height}" fill="url(#${gridId})"/>`);

  // Header
  const font = `-apple-system, BlinkMacSystemFont, "Noto Sans TC", "Segoe UI", sans-serif`;
  parts.push(
    `<text x="${LAYOUT.padX}" y="${LAYOUT.padTop + 20}" fill="${theme.text}" font-family='${font}' font-size="20" font-weight="700">${escXml(page.title)}</text>`,
  );
  if (page.graph.subtitle) {
    parts.push(
      `<text x="${LAYOUT.padX}" y="${LAYOUT.padTop + 42}" fill="${theme.muted}" font-family='${font}' font-size="12">${escXml(page.graph.subtitle)}</text>`,
    );
  }

  // Legend row
  let lx = LAYOUT.padX;
  const ly = LAYOUT.padTop + 56;
  for (const item of legend) {
    const c = theme.actors[item.actor];
    const pillW = Math.max(46, item.label.length * 14 + 20);
    parts.push(`<rect x="${lx}" y="${ly}" width="${pillW}" height="22" rx="6" fill="${c.solidBg}"/>`);
    parts.push(
      `<text x="${lx + pillW / 2}" y="${ly + 15}" text-anchor="middle" fill="${c.solidText}" font-family='${font}' font-size="11" font-weight="600">${escXml(item.label)}</text>`,
    );
    lx += pillW + 8;
  }
  const keyW = lang === 'zh-TW' ? 168 : 176;
  parts.push(`<rect x="${lx + 8}" y="${ly}" width="${keyW}" height="22" rx="6" fill="none" stroke="${theme.groupBorder}"/>`);
  parts.push(
    `<text x="${lx + 8 + keyW / 2}" y="${ly + 15}" text-anchor="middle" fill="${theme.muted}" font-family='${font}' font-size="11">${escXml(solidHollowText)}</text>`,
  );

  // Edges (drawn under nodes/groups or cleanly between them)
  for (const le of layout.edges) {
    const dash = le.edge.style === 'dashed' || le.isFeedback ? ' stroke-dasharray="5 4"' : '';
    parts.push(`<path d="${le.path}" fill="none" stroke="${theme.edge}" stroke-width="1.5"${dash} marker-end="url(#${arrowId})"/>`);
    if (le.edge.label) {
      const tw = Math.max(36, le.edge.label.length * 10 + 12);
      parts.push(`<rect x="${le.labelX - tw / 2}" y="${le.labelY - 11}" width="${tw}" height="16" rx="4" fill="${theme.edgeLabelBg}"/>`);
      parts.push(
        `<text x="${le.labelX}" y="${le.labelY + 1}" text-anchor="middle" fill="${theme.muted}" font-family='${font}' font-size="10">${escXml(le.edge.label)}</text>`,
      );
    }
  }

  // Stage Groups
  for (const group of page.graph.groups) {
    const b = layout.groupBoxes.get(group.id);
    if (!b) continue;
    parts.push(
      `<text x="${b.x + 2}" y="${b.y - 8}" fill="${theme.text}" font-family='${font}' font-size="14" font-weight="600">${escXml(group.title)}</text>`,
    );
    parts.push(
      `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="12" fill="${theme.groupBg}" stroke="${theme.groupBorder}" stroke-width="1.5"/>`,
    );
  }

  // Nodes (Hollow vs Solid encoding!)
  for (const node of page.graph.nodes) {
    const b = layout.nodeBoxes.get(node.id);
    if (!b) continue;
    const c = theme.actors[node.actor];
    const fillStyle = whiteboardNodeFillStyle(node.status);
    let fill = 'none';
    let stroke = c.border;
    let textColor = c.hollowText;
    let dash = '';
    if (fillStyle === 'solid') {
      fill = c.solidBg;
      stroke = c.solidBg;
      textColor = c.solidText;
    } else if (fillStyle === 'partial') {
      fill = c.partialBg;
      stroke = c.border;
      textColor = c.hollowText;
      dash = ' stroke-dasharray="6 3"';
    } else if (fillStyle === 'blocked') {
      fill = 'none';
      stroke = theme.blockedBorder;
      textColor = theme.blockedBorder;
      dash = ' stroke-dasharray="3 3"';
    }
    parts.push(
      `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="1.6"${dash}/>`,
    );
    const labelText = cut(node.label, 24);
    parts.push(
      `<text x="${b.x + b.w / 2}" y="${b.y + b.h / 2 + 4}" text-anchor="middle" fill="${textColor}" font-family='${font}' font-size="12.5" font-weight="600">${escXml(labelText)}</text>`,
    );
  }

  // Canvas bottom notes
  if (page.graph.notes?.length) {
    page.graph.notes.forEach((line, idx) => {
      parts.push(
        `<text x="${LAYOUT.padX}" y="${layout.notesY + idx * LAYOUT.notesLineH}" fill="${theme.muted}" font-family='${font}' font-size="11">${escXml(line)}</text>`,
      );
    });
  }

  parts.push('</svg>');
  return parts.join('\n');
}

/** Exports the entire multi-layer whiteboard as structured Markdown. */
export function exportWhiteboardMarkdown(board: WhiteboardView, lang: Lang = 'zh-TW'): string {
  const lines: string[] = [];
  const prog = computeWhiteboardProgress(board.pages);
  lines.push(`# ${board.title} (V${board.version})`);
  lines.push('');
  lines.push(
    lang === 'zh-TW'
      ? `進度：${prog.done}/${prog.total} 個節點已完成（實心），${prog.planned} 待施工（空心），${prog.inProgress} 進行中，${prog.blocked} 卡住。`
      : `Progress: ${prog.done}/${prog.total} done (solid), ${prog.planned} planned (hollow), ${prog.inProgress} in progress, ${prog.blocked} blocked.`,
  );
  lines.push('');

  const tree = flattenPageTree(buildWhiteboardPageTree(board.pages).active);
  for (const item of tree) {
    const heading = '#'.repeat(Math.min(6, item.depth + 2));
    lines.push(`${heading} ${item.page.title} (${item.rollup.done}/${item.rollup.total})`);
    if (item.page.graph.subtitle) lines.push(`> ${item.page.graph.subtitle}`);
    lines.push('');
    const byGroup = new Map<string, WhiteboardNode[]>();
    const free: WhiteboardNode[] = [];
    for (const n of item.page.graph.nodes) {
      if (n.groupId) {
        const list = byGroup.get(n.groupId) ?? [];
        list.push(n);
        byGroup.set(n.groupId, list);
      } else {
        free.push(n);
      }
    }
    const formatNode = (n: WhiteboardNode) => {
      const box = n.status === 'done' ? '[x]' : n.status === 'in_progress' ? '[-]' : n.status === 'blocked' ? '[!]' : '[ ]';
      const note = n.note ? ` — ${n.note}` : '';
      const ev = n.evidence ? ` *(evidence: ${n.evidence})*` : '';
      return `- ${box} \`${n.actor}\` **${n.label}**${note}${ev}`;
    };
    for (const g of item.page.graph.groups) {
      lines.push(`**${g.title}**`);
      for (const n of byGroup.get(g.id) ?? []) lines.push(formatNode(n));
      lines.push('');
    }
    if (free.length) {
      for (const n of free) lines.push(formatNode(n));
      lines.push('');
    }
    if (item.page.graph.edges.length) {
      lines.push(lang === 'zh-TW' ? '流程連線：' : 'Flow:');
      for (const e of item.page.graph.edges) {
        const arrow = e.style === 'dashed' ? '-.->' : '-->';
        lines.push(`- ${e.from} ${arrow} ${e.to}${e.label ? ` (${e.label})` : ''}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n').trim() + '\n';
}

/**
 * Generates zero-JS static HTML + inline SVG for embedding the multi-page whiteboard inside
 * Harness Relay's read-only Project Share pages (`site/share/`).
 */
export function exportWhiteboardShareHtml(board: WhiteboardView, lang: Lang = 'zh-TW'): string {
  const tree = flattenPageTree(buildWhiteboardPageTree(board.pages).active);
  if (!tree.length) return '';
  const prog = computeWhiteboardProgress(board.pages);
  const summary =
    lang === 'zh-TW'
      ? `${board.title} · V${board.version} · ${prog.done}/${prog.total} 已完成（實心）`
      : `${board.title} · V${board.version} · ${prog.done}/${prog.total} done (solid)`;

  const blocks = tree.map((item, idx) => {
    const svg = exportWhiteboardPageSvg(board, item.page, { theme: 'dark', lang });
    const indent = item.depth > 0 ? `${'↳ '.repeat(Math.min(item.depth, 4))}` : '';
    return `<details class="wb-share-page"${idx === 0 ? ' open' : ''}>
  <summary>${escXml(indent + item.page.title)} <span class="muted">(${item.rollup.done}/${item.rollup.total})</span></summary>
  <div class="wb-share-svg">${svg}</div>
</details>`;
  });

  return `<div class="wb-share">
  <p class="muted">${escXml(summary)}</p>
  ${blocks.join('\n')}
</div>`;
}

// ---------------------------------------------------------------------------
// Blueprint -> Project Plan conversion (Phase 2)

/** Converts the root (or specified) blueprint page's stage groups & edges into `PlannedThread[]`. */
export function blueprintToPlannedThreads(
  board: WhiteboardView,
  pageId?: string,
  existingTitles: readonly string[] = [],
  lang: Lang = 'zh-TW',
): PlannedThread[] {
  const active = board.pages.filter((p) => !p.archived);
  const page = (pageId ? active.find((p) => p.id === pageId) : undefined) ?? active.find((p) => !p.parentPageId) ?? active[0];
  if (!page) return [];

  const groups = [...page.graph.groups].sort((a, b) => a.order - b.order);
  const existingKeys = new Set(existingTitles.map((t) => projectTitleKey(t)));
  const rawThreads: { id: string; title: string; purpose: string; message: string; dependsOn: string[] }[] = [];

  const nodeGroupOf = new Map<string, string>();
  for (const n of page.graph.nodes) {
    if (n.groupId) nodeGroupOf.set(n.id, n.groupId);
  }

  if (groups.length) {
    const idToTitle = new Map<string, string>();
    for (const g of groups) {
      if (rawThreads.length >= PROJECT_PLAN_LIMITS.threads) break;
      const title = cut(g.title, PROJECT_PLAN_LIMITS.title);
      if (!title || existingKeys.has(projectTitleKey(title))) continue;
      existingKeys.add(projectTitleKey(title));
      idToTitle.set(g.id, title);

      const gNodes = page.graph.nodes.filter((n) => n.groupId === g.id);
      const childPage = findChildPage(board.pages, page.id, g.id, g.childPageId);
      const nodeLines = gNodes.map((n) => `- [${n.status}] (${n.actor}) ${n.label} (id: ${n.id})${n.note ? `: ${n.note}` : ''}`);
      const childLines = childPage ? childPage.graph.nodes.map((n) => `  - [${n.status}] (${n.actor}) ${n.label} (id: ${n.id})`) : [];
      const purpose = cut(
        g.subtitle ||
          (lang === 'zh-TW'
            ? `實作白板階段「${g.title}」（${gNodes.length} 個節點）`
            : `Implement blueprint stage "${g.title}" (${gNodes.length} nodes)`),
        TASK_LIMITS.purposeChars,
      );
      const messageBody = [
        lang === 'zh-TW'
          ? `依據專案白板「${board.title}」（V${board.version}）實作階段「${g.title}」：`
          : `Implement stage "${g.title}" from whiteboard "${board.title}" (V${board.version}):`,
        ...nodeLines,
        ...(childLines.length
          ? [lang === 'zh-TW' ? `子層細節（${childPage!.title}）：` : `Child layer details (${childPage!.title}):`, ...childLines]
          : []),
        lang === 'zh-TW'
          ? '完成各節點實作與驗證後，請使用 whiteboard_set_status 將對應節點改為 done（實心）並附上實作證據。'
          : 'After implementing and verifying each step, call whiteboard_set_status to flip the corresponding node IDs to "done" (solid) with evidence.',
      ].join('\n');

      rawThreads.push({
        id: g.id,
        title,
        purpose,
        message: cut(messageBody, PROJECT_PLAN_LIMITS.message),
        dependsOn: [],
      });
    }

    // Derive acyclic dependencies from non-dashed forward edges between groups.
    for (const edge of page.graph.edges) {
      if (edge.style === 'dashed') continue;
      const fromGroup = idToTitle.has(edge.from) ? edge.from : nodeGroupOf.get(edge.from);
      const toGroup = idToTitle.has(edge.to) ? edge.to : nodeGroupOf.get(edge.to);
      if (!fromGroup || !toGroup || fromGroup === toGroup) continue;
      const fromTitle = idToTitle.get(fromGroup);
      const target = rawThreads.find((t) => t.id === toGroup);
      if (fromTitle && target && !target.dependsOn.includes(fromTitle)) target.dependsOn.push(fromTitle);
    }
  } else if (page.graph.nodes.length) {
    // No groups: make one consolidated execution thread covering the page's nodes.
    const title = cut(page.title, PROJECT_PLAN_LIMITS.title);
    if (title && !existingKeys.has(projectTitleKey(title))) {
      const nodeLines = page.graph.nodes.map((n) => `- [${n.status}] (${n.actor}) ${n.label} (id: ${n.id})`);
      rawThreads.push({
        id: page.id,
        title,
        purpose: cut(page.graph.subtitle || title, TASK_LIMITS.purposeChars),
        message: cut(
          [
            `Implement workflow from whiteboard "${board.title}" / "${page.title}":`,
            ...nodeLines,
            'Call whiteboard_set_status to mark verified nodes as "done" (solid).',
          ].join('\n'),
          PROJECT_PLAN_LIMITS.message,
        ),
        dependsOn: [],
      });
    }
  }

  if (!rawThreads.length) return [];
  const keyToTitle = new Map(rawThreads.map((t) => [projectTitleKey(t.title), t.title]));
  const kept = keptDepends(
    rawThreads.map((t) => ({ key: projectTitleKey(t.title), dependsOn: t.dependsOn })),
    (name) => (keyToTitle.has(projectTitleKey(name)) ? projectTitleKey(name) : undefined),
    TASK_LIMITS.dependsOn,
  );
  return rawThreads.map((t, i) => {
    const deps = kept[i]!.map((title) => keyToTitle.get(projectTitleKey(title))!);
    return {
      title: t.title,
      purpose: t.purpose,
      message: t.message,
      ...(deps.length ? { dependsOn: deps } : {}),
    };
  });
}

// ---------------------------------------------------------------------------
// Prompt context, comments dispatch, & declarative `<whiteboard-patch>` parser

/** Deterministic digest string used to avoid re-injecting unchanged whiteboard state in resumed CLI sessions. */
export function whiteboardDigest(board: WhiteboardView): string {
  const openComments = board.comments.filter((c) => c.status === 'open').length;
  return `${board.id}:v${board.version}:p${board.pages.length}:c${openComments}:u${board.updatedAt}`;
}

/** Formats selected open comments as a concise user message prompting agents to revise the whiteboard. */
export function formatWhiteboardCommentsPrompt(
  board: WhiteboardView,
  comments: readonly WhiteboardComment[],
  lang: Lang = 'zh-TW',
): string {
  const eligible = comments.filter((c) => whiteboardCommentDispatchAllowed(c.status));
  if (!eligible.length) return '';
  const pageById = new Map(board.pages.map((p) => [p.id, p]));
  const lines: string[] = [];
  lines.push(
    lang === 'zh-TW'
      ? `請依以下白板「${board.title}」（V${board.version}）上的 ${eligible.length} 則評論修改流程圖，修改完成後請將對應評論標記為已解決：`
      : `Please revise whiteboard "${board.title}" (V${board.version}) based on the following ${eligible.length} anchored comment(s), then resolve them:`,
  );
  lines.push('');
  const escCommentText = (s: string) =>
    s
      .replace(/<\s*\/?\s*whiteboard_comments/gi, '<\\whiteboard_comments')
      .replace(/[\r\n]+/g, ' ')
      .replace(/"/g, "'");
  lines.push(`<whiteboard_comments board_id="${sanitizeId(board.id, 'wb')}" version="${board.version}">`);
  for (const c of eligible) {
    const page = pageById.get(c.pageId);
    let targetLabel: string = c.targetType;
    if (page && c.targetId) {
      const node = page.graph.nodes.find((n) => n.id === c.targetId);
      const group = page.graph.groups.find((g) => g.id === c.targetId);
      if (node) targetLabel = `node "${escCommentText(node.label)}" (${sanitizeId(node.id, 'n')})`;
      else if (group) targetLabel = `stage "${escCommentText(group.title)}" (${sanitizeId(group.id, 'g')})`;
      else targetLabel = `${c.targetType} (${sanitizeId(c.targetId, 't')})`;
    }
    const safePageTitle = escCommentText(page?.title ?? c.pageId);
    const safeBody = c.body.replace(/<\s*\/?\s*whiteboard_comments/gi, '<\\whiteboard_comments');
    lines.push(
      `- [comment ${sanitizeId(c.id, 'c')}] page="${safePageTitle}" (${sanitizeId(c.pageId, 'p')}) target=${targetLabel}: ${safeBody}`,
    );
  }
  lines.push('</whiteboard_comments>');
  return lines.join('\n');
}

export interface WhiteboardPatchOp {
  action: 'upsert_page' | 'set_status' | 'resolve_comments';
  payload: Record<string, unknown>;
}

/**
 * Extracts declarative `<whiteboard-patch>{...}</whiteboard-patch>` blocks outside fenced code blocks.
 * Fallback path for CLIs that do not have Gateway MCP access (e.g. sandboxed open agents).
 */
export function splitWhiteboardPatches(text: string): { text: string; ops: WhiteboardPatchOp[] } {
  if (!text.includes('<whiteboard-patch')) return { text, ops: [] };
  const lines = text.split('\n');
  const keptLines: string[] = [];
  const ops: WhiteboardPatchOp[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const seq = fenceMatch[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = seq[0]!;
        fenceLen = seq.length;
      } else if (seq[0] === fenceChar && seq.length >= fenceLen && /^[ \t]*$/.test(line.slice(fenceMatch[0].length))) {
        inFence = false;
      }
      keptLines.push(line);
      i++;
      continue;
    }

    if (!inFence && /^\s*<whiteboard-patch>\s*$/.test(line)) {
      let end = i + 1;
      const bodyLines: string[] = [];
      while (end < lines.length && !/^\s*<\/whiteboard-patch>\s*$/.test(lines[end]!)) {
        bodyLines.push(lines[end]!);
        end++;
      }
      if (end < lines.length && ops.length < 10) {
        try {
          const parsed = JSON.parse(bodyLines.join('\n')) as Record<string, unknown>;
          const action = parsed.action;
          if (action === 'upsert_page' || action === 'set_status' || action === 'resolve_comments') {
            ops.push({ action, payload: parsed });
            i = end + 1;
            continue;
          }
        } catch {
          /* malformed patch stays as text */
        }
      }
    }

    keptLines.push(line);
    i++;
  }

  return { text: keptLines.join('\n').trim(), ops };
}
