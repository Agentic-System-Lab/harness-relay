import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { discoveryBarMode, discoveryIsCompleted } from '../../shared/projectDiscovery';
import { dependsGraph } from '../../shared/taskDepends';
import { TASK_CARD_STATUSES, type ConversationSummary, type TaskBoard, type TaskCardStatus } from '../../shared/types';
import { useI18n } from '../i18n';
import { boardProgress, cardsByThread, previewCardCount, taskDecision, taskFinished } from '../taskGroups';
import {
  MAP_COMPACT_SIZES,
  MAP_SIZES,
  MAP_ZOOM,
  arrowPath,
  clampZoom,
  classifyMapTask,
  countMapFilters,
  effectiveMapCompact,
  filterMapTaskIds,
  fitZoom,
  hasUnshared,
  isSemanticCompact,
  isWaypoint,
  mapDetailsMode,
  mapEdgeKey,
  mapEdgeVisual,
  mapFullscreenEscapeAction,
  mapLines,
  mapNodeDimmed,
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
  type MapLine,
  type MapTaskState,
  type MoreToSee,
  type TaskMapDensity,
  type TaskMapFilter,
  type TaskRelation,
} from '../taskMap';
import { convStatus, relativeTime, statusLabel } from '../util';
import { DialogClose } from './DialogShell';
import { ArrowUpRightIcon, ClockIcon, ExpandIcon, FitViewIcon, MailIcon, MinusIcon, PlusIcon, ShareIcon } from './icons';
import { LogoSpinner } from './Logo';
import { MemberDots } from './MemberDots';
import { useDialog } from './useDialog';

/** Segment order in a task node's micro progress bar: completed first, then active, blocked, and remaining. */
const BAR_STATUSES: readonly TaskCardStatus[] = ['done', 'doing', 'blocked', 'todo'];

/** Maximum number of assigned cards shown inline inside a detailed map node before collapsing the rest. */
const MAP_NODE_MAX_CARDS = 3;

/** A map that fits its box: no side fades, and no scroll bar. */
const NOTHING_MORE = { left: false, right: false, top: false, bottom: false, barX: 0, barY: 0 };

/** Media query below which fullscreen map details use a modal bottom sheet instead of a side-by-side pane. */
const FULLSCREEN_NARROW = '(max-width: 820px)';

/**
 * Measure the true unscaled content width of the laid-out task columns (excluding empty viewport stretching from
 * `min-width: 100%`) so zooming and Fit-to-View never bake in empty side whitespace.
 */
function layersContentWidth(canvasEl: HTMLElement, scale: number): number {
  const layers = canvasEl.querySelectorAll<HTMLElement>('.task-map-layer');
  if (!layers.length) return canvasEl.offsetWidth;
  let minLeft = Infinity;
  let maxRight = -Infinity;
  for (const layer of layers) {
    const r = layer.getBoundingClientRect();
    if (r.width === 0) continue;
    if (r.left < minLeft) minLeft = r.left;
    if (r.right > maxRight) maxRight = r.right;
  }
  if (!Number.isFinite(minLeft) || !Number.isFinite(maxRight)) return canvasEl.offsetWidth;
  // Add 8px for `.task-map`'s 4px horizontal padding on both sides.
  return Math.ceil((maxRight - minLeft) / (scale || 1) + 8);
}

/**
 * Available vertical height for Fit-to-View: in fullscreen, the flex viewport's height; in inline mode,
 * `--task-map-height` (`max-height`) rather than `clientHeight` (which shrinks with scaled content and would
 * otherwise cause repeated Fit clicks to progressively shrink the map).
 */
function availableFitHeight(viewEl: HTMLElement, expanded: boolean): number {
  if (expanded) return viewEl.clientHeight;
  const maxH = parseFloat(getComputedStyle(viewEl).maxHeight);
  return Number.isFinite(maxH) && maxH > 0 ? Math.max(viewEl.clientHeight, maxH) : viewEl.clientHeight;
}

interface Props {
  /** The project's name, for the map's label. */
  name: string;
  /** Its tasks (the project's chats), the oldest first. */
  threads: ConversationSummary[];
  board: Pick<TaskBoard, 'links' | 'cards' | 'threads' | 'waiting' | 'plan'>;
  seen: Record<string, number>;
  /** Optional Map/List view switch rendered inline on the top toolbar row to keep controls compact. */
  viewSwitch?: ReactNode;
  /** The selected task's row, as the list shows it (its actions, what it handles, what waits for it). */
  renderTask: (conv: ConversationSummary, onJumpCard: () => void) => ReactNode;
}

/**
 * The project board's tasks as a map of how they work together (design 10.8, `src/web/taskMap.ts`): the tasks
 * that sent, wrote for or are depended on by others to the left of those they reached, a line between each two,
 * its arrows into the task that received (or waits), thicker the more went between them, dotted while one only
 * depends on the other. Supports status quick filters, compact/detailed node density (defaulting to compact on
 * complex maps), zoom/fit-to-view with semantic compaction, drag-to-pan, full upstream/downstream lineage
 * highlighting with one-click chain isolation, and an expanded fullscreen canvas with a side-by-side details pane.
 */
export function TaskMap({ name, threads, board, seen, viewSwitch, renderTask }: Props) {
  const { t } = useI18n();
  const k = t.taskGroup.map;
  const detailsId = useId();
  const fsHeadingId = useId();
  const graph = useMemo(() => dependsGraph(board.threads), [board.threads]);
  const relations = useMemo(() => taskRelations(threads, board.links, board.cards, graph), [threads, board.links, board.cards, graph]);
  const baseLayout = useMemo(
    () =>
      taskMapLayout(
        threads.map((c) => c.id),
        relations,
      ),
    [threads, relations],
  );
  const byId = useMemo(() => new Map(threads.map((c) => [c.id, c])), [threads]);
  /** The tasks whose team holds changes not shared with the project yet, as their row in the list says. */
  const unshared = useMemo(() => new Set(board.threads.filter(hasUnshared).map((th) => th.id)), [board.threads]);
  /** The tasks that wait for the tasks they depend on before they start (`TaskThread.held`). */
  const held = useMemo(() => new Set(board.threads.filter((th) => th.held).map((th) => th.id)), [board.threads]);
  /** Held tasks whose opening delivery failed (`TaskThread.openingError`). */
  const openingErrors = useMemo(
    () => new Map(board.threads.filter((th) => th.held && th.openingError).map((th) => [th.id, th.openingError!])),
    [board.threads],
  );
  /** Idle upstream tasks stalling downstream held tasks (`TaskThread.stalled`). */
  const stalled = useMemo(() => new Map(board.threads.filter((th) => th.stalled).map((th) => [th.id, th])), [board.threads]);
  /** Board metadata per task (`finished`, `held`, `unshared`, `stalled`, etc.). */
  const threadMeta = useMemo(() => new Map(board.threads.map((th) => [th.id, th])), [board.threads]);
  /** Cards assigned to each task, prioritized so blocked and in-progress cards surface first. */
  const assignedCards = useMemo(() => cardsByThread(board.cards), [board.cards]);
  /** Whether the project already has at least one execution task (non-discovery chat). */
  const hasExecutionTasks = useMemo(
    () =>
      threads.some((c) => (threadMeta.get(c.id)?.role ?? c.taskRole) !== 'discovery') ||
      board.threads.some((th) => th.role !== 'discovery'),
    [threads, threadMeta, board.threads],
  );

  const taskStates = useMemo<MapTaskState[]>(() => {
    return threads.map((conv) => {
      const meta = threadMeta.get(conv.id);
      const isDiscovery = (meta?.role ?? conv.taskRole) === 'discovery';
      const status = convStatus(conv, seen[conv.id]);
      const decision = taskDecision(status);
      const cards = assignedCards.get(conv.id) ?? [];
      const waiting = isDiscovery ? 0 : (board.waiting[conv.id] ?? 0);
      const discMode = isDiscovery
        ? discoveryBarMode({
            synthState: meta?.briefSynthesisState,
            planState: board.plan?.state,
            hasExecutionTasks,
          })
        : 'initial';
      const discActive = Boolean(
        conv.running ||
        conv.hasQueuedMessages ||
        decision ||
        held.has(conv.id) ||
        stalled.has(conv.id) ||
        unshared.has(conv.id) ||
        cards.some((card) => card.status !== 'done'),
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
        held: held.has(conv.id),
        openingError: openingErrors.has(conv.id),
        stalled: stalled.has(conv.id),
        unshared: unshared.has(conv.id),
        hasDecision: Boolean(decision),
        lastError: conv.lastStatus === 'error',
        hasBlockedCard: cards.some((card) => card.status === 'blocked'),
        hasActionableWaiting: waiting > 0 && !later,
        discoveryBriefNeedsUser: isDiscovery && (discMode === 'ready' || discMode === 'failed'),
      });
      return { id: conv.id, finished, attention };
    });
  }, [
    threads,
    seen,
    assignedCards,
    threadMeta,
    board.waiting,
    board.plan?.state,
    hasExecutionTasks,
    held,
    stalled,
    unshared,
    openingErrors,
  ]);
  const filterCounts = useMemo(() => countMapFilters(taskStates), [taskStates]);

  const [filter, setFilter] = useState<TaskMapFilter>('all');
  const [isolatedId, setIsolatedId] = useState<string | null>(null);
  const [densityOverride, setDensityOverride] = useState<TaskMapDensity | null>(null);
  const [zoom, setZoom] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const [narrowFullscreen, setNarrowFullscreen] = useState(() =>
    typeof matchMedia === 'function' ? matchMedia(FULLSCREEN_NARROW).matches : false,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(FULLSCREEN_NARROW);
    const update = () => setNarrowFullscreen(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);

  const isolated = isolatedId && byId.has(isolatedId) ? isolatedId : null;
  useEffect(() => {
    if (isolatedId && !isolated) setIsolatedId(null);
  }, [isolatedId, isolated]);

  const isolatedLineage = useMemo(() => (isolated ? taskLineage(isolated, baseLayout.edges) : null), [isolated, baseLayout.edges]);

  const visibleIds = useMemo(() => filterMapTaskIds(taskStates, filter, isolatedLineage?.nodes), [taskStates, filter, isolatedLineage]);

  const layout = useMemo(() => {
    if (!isolatedLineage && filter === 'all') return baseLayout;
    const visibleOrder = threads.filter((c) => visibleIds.has(c.id)).map((c) => c.id);
    const visibleRelations = relations.filter((r) => visibleIds.has(r.from) && visibleIds.has(r.to));
    return taskMapLayout(visibleOrder, visibleRelations);
  }, [baseLayout, isolatedLineage, filter, visibleIds, threads, relations]);

  const fullLinkedCount = useMemo(() => baseLayout.layers.flat().filter((id) => !isWaypoint(id)).length, [baseLayout]);
  const hasAnyLinks = fullLinkedCount > 0;
  const density: TaskMapDensity = resolveMapDensity(fullLinkedCount, densityOverride);
  const semanticCompact = isSemanticCompact(zoom);
  const renderCompact = effectiveMapCompact(fullLinkedCount, densityOverride, zoom);
  const colSizes = renderCompact ? MAP_COMPACT_SIZES : MAP_SIZES;

  // A task that left the project, was deleted, or was hidden by the active filter/isolation is no longer selected.
  const chosen = selected && byId.has(selected) && visibleIds.has(selected) ? selected : null;
  useEffect(() => {
    if (selected && !chosen) setSelected(null);
  }, [selected, chosen]);

  // Only a visible task may drive map lineage highlight (never dim the visible map for a filtered-out task).
  const focus = resolveMapFocus(chosen, hovered, visibleIds);
  const lineage = useMemo(() => (focus ? taskLineage(focus, layout.edges) : null), [focus, layout.edges]);
  const chosenBaseLineage = useMemo(() => (chosen ? taskLineage(chosen, baseLayout.edges) : null), [chosen, baseLayout.edges]);

  const wrap = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const drawerBody = useRef<HTMLDivElement>(null);
  const fsDialog = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => layout.layers.flat().filter((id) => !isWaypoint(id)), [layout]);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pendingZoomAnchor = useRef<{ contentX: number; contentY: number; anchorX: number; anchorY: number } | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [zoomBaseWidth, setZoomBaseWidth] = useState<number | null>(null);
  const [panning, setPanning] = useState(false);
  const panRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  // The sides of the map's box past which there is more, and the room its scroll bars take (where they take any),
  // which the fades leave alone: again whenever it scrolls or changes size.
  const [edges, setEdges] = useState<MoreToSee & { barX: number; barY: number }>(NOTHING_MORE);
  const scrolled = useCallback(() => {
    const el = view.current;
    if (!el) return;
    const next = { ...moreToSee(el), barX: el.offsetHeight - el.clientHeight, barY: el.offsetWidth - el.clientWidth };
    setEdges((was) => (Object.entries(next).every(([key, value]) => was[key as keyof typeof was] === value) ? was : next));
  }, []);

  // The lines, from where the page put the tasks: measured again after each render and whenever the map's size changes.
  const [drawn, setDrawn] = useState<{ lines: MapLine[] }>({ lines: [] });
  const measure = useRef(() => {});
  measure.current = () => {
    const el = canvas.current;
    if (!el) {
      scrolled();
      return;
    }
    const nextW = el.offsetWidth;
    const nextH = el.offsetHeight;
    setNatural((was) => (was.w === nextW && was.h === nextH ? was : { w: nextW, h: nextH }));

    const scale = zoomRef.current || 1;
    const origin = el.getBoundingClientRect();
    const boxes = new Map<string, Box>();
    for (const node of el.querySelectorAll<HTMLElement>('[data-task]')) {
      const r = node.getBoundingClientRect();
      boxes.set(node.dataset.task!, {
        left: (r.left - origin.left) / scale,
        top: (r.top - origin.top) / scale,
        right: (r.right - origin.left) / scale,
        bottom: (r.bottom - origin.top) / scale,
      });
    }
    const next = { lines: mapLines(boxes, layout.edges) };
    setDrawn((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    scrolled();
  };
  useLayoutEffect(() => measure.current());

  // Re-anchor scroll position after zoom changes so zooming pivots around the pointer or viewport center.
  useLayoutEffect(() => {
    const anchor = pendingZoomAnchor.current;
    const box = view.current;
    if (!anchor || !box) return;
    pendingZoomAnchor.current = null;
    box.scrollLeft = Math.max(0, Math.round(anchor.contentX * zoom - anchor.anchorX));
    box.scrollTop = Math.max(0, Math.round(anchor.contentY * zoom - anchor.anchorY));
    scrolled();
  }, [zoom, natural.w, natural.h, scrolled]);

  const linked = rows.length > 0;
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const sizes = new ResizeObserver(() => measure.current());
    sizes.observe(el);
    if (view.current) sizes.observe(view.current);
    for (const node of el.querySelectorAll('[data-task]')) sizes.observe(node);
    return () => sizes.disconnect();
  }, [linked, rows.join(' '), expanded, renderCompact, chosen]);

  // Release any locked zoom width when column count, density, or fullscreen container changes so the new grid measures naturally.
  useEffect(() => {
    setZoomBaseWidth(null);
  }, [layout.layers.length, renderCompact, expanded]);

  const applyZoom = useCallback((nextScale: number, anchor?: { x: number; y: number }) => {
    const clamped = clampZoom(nextScale);
    const box = view.current;
    const el = canvas.current;
    if (clamped === 1) {
      setZoomBaseWidth(null);
    } else if (zoomRef.current === 1 && el) {
      // Lock to true column content width (never viewport-stretched whitespace from min-width: 100%).
      const contentW = layersContentWidth(el, 1);
      if (contentW > 0) setZoomBaseWidth(contentW);
    }
    if (box && clamped !== zoomRef.current) {
      const ax = anchor ? anchor.x : box.clientWidth / 2;
      const ay = anchor ? anchor.y : box.clientHeight / 2;
      pendingZoomAnchor.current = {
        contentX: (box.scrollLeft + ax) / zoomRef.current,
        contentY: (box.scrollTop + ay) / zoomRef.current,
        anchorX: ax,
        anchorY: ay,
      };
    }
    setZoom(clamped);
  }, []);

  // Ctrl/Cmd + wheel (and trackpad pinch, which sets ctrlKey) zooms the map without hijacking normal vertical scrolling.
  useEffect(() => {
    const box = view.current;
    if (!box || !linked) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = box.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1 + MAP_ZOOM.step * 0.7 : 1 / (1 + MAP_ZOOM.step * 0.7);
      applyZoom(zoomRef.current * factor, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [linked, expanded, applyZoom]);

  const motion = (): ScrollBehavior => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

  const handleFit = useCallback(() => {
    const box = view.current;
    const el = canvas.current;
    if (!box || !el) return;
    const contentW = layersContentWidth(el, zoomRef.current);
    const contentH = el.offsetHeight;
    const availW = box.clientWidth;
    const availH = availableFitHeight(box, expanded);
    const first = fitZoom(contentW, contentH, availW, availH);
    const enteringSemantic = !semanticCompact && isSemanticCompact(first);
    pendingZoomAnchor.current = null;
    if (first === 1) {
      setZoomBaseWidth(null);
    } else if (contentW > 0) {
      setZoomBaseWidth(contentW);
    }
    setZoom(first);
    // If crossing into semantic-compact shrinks the canvas (hiding card previews and/or node footers),
    // re-fit once after layout while staying clamped at semanticCompact so it never oscillates back out.
    if (enteringSemantic) {
      requestAnimationFrame(() => {
        if (!view.current || !canvas.current) return;
        const nextW = layersContentWidth(canvas.current, first);
        const nextH = canvas.current.offsetHeight;
        const nextAvailW = view.current.clientWidth;
        const nextAvailH = availableFitHeight(view.current, expanded);
        const refined = refineFitZoom(first, nextW, nextH, nextAvailW, nextAvailH);
        if (nextW > 0) setZoomBaseWidth(nextW);
        setZoom(refined);
        view.current.scrollTo({ left: 0, top: 0, behavior: motion() });
      });
    } else {
      requestAnimationFrame(() => {
        view.current?.scrollTo({ left: 0, top: 0, behavior: motion() });
      });
    }
  }, [expanded, semanticCompact]);

  // The map's own box scrolled to show a task whole, clear of its sides' fades: only that box, never the page.
  const reveal = useCallback((task: HTMLElement) => {
    const box = view.current;
    // A task in the box: not one of those with no line, listed below it.
    if (!box?.contains(task)) return;
    const [r, o] = [task.getBoundingClientRect(), box.getBoundingClientRect()];
    const [x, y] = [box.scrollLeft - o.left - box.clientLeft, box.scrollTop - o.top - box.clientTop];
    const to = scrollToShow(box, { left: r.left + x, top: r.top + y, right: r.right + x, bottom: r.bottom + y });
    // Not for less than a pixel, which a screen of fractional pixels can leave.
    if (Math.abs(to.left - box.scrollLeft) > 1 || Math.abs(to.top - box.scrollTop) > 1) box.scrollTo({ ...to, behavior: motion() });
  }, []);

  // Once a task is selected, the map's box shows it whole and the drawer's body starts at the top;
  // when another task is chosen from inside the drawer ('focus'), focus moves to its row's title link.
  const after = useRef<'focus' | 'open' | null>(null);
  const restoringFocus = useRef(false);
  const select = useCallback(
    (id: string | null, then: 'focus' | 'open' | null = null) => {
      // Navigating from Details to a task currently hidden by filter/isolation clears the filter so the target appears.
      if (id && !visibleIds.has(id)) {
        setFilter('all');
        setIsolatedId(null);
      }
      after.current = id ? then : null;
      setHovered(null);
      setSelected(id);
    },
    [visibleIds],
  );
  const closeDrawer = useCallback(
    (restoreFocus = true) => {
      const returnTo = chosen;
      after.current = null;
      setHovered(null);
      setSelected(null);
      if (restoreFocus && returnTo) {
        const root = expanded ? fsDialog.current : wrap.current;
        const node = [...(root?.querySelectorAll<HTMLElement>('[data-task]') ?? [])].find((el) => el.dataset.task === returnTo);
        if (node) {
          restoringFocus.current = true;
          try {
            node.focus({ preventScroll: true });
          } finally {
            restoringFocus.current = false;
          }
        }
      }
    },
    [chosen, expanded],
  );
  useEffect(() => {
    const then = after.current;
    after.current = null;
    if (!chosen) return;
    const task = [...(view.current?.querySelectorAll<HTMLElement>('[data-task]') ?? [])].find((node) => node.dataset.task === chosen);
    if (task) reveal(task);
    if (drawerBody.current) drawerBody.current.scrollTop = 0;
    if (then === 'focus') drawer.current?.querySelector<HTMLElement>('.task-thread-title')?.focus({ preventScroll: true });
  }, [chosen, reveal]);

  // Escape in fullscreen closes the desktop side-by-side details pane first, then closes fullscreen.
  // Because opening fullscreen unmounts the inline Expand button, we restore focus manually after closing.
  const detailsMode = mapDetailsMode(expanded, narrowFullscreen, Boolean(chosen));
  const fsNoAutoRestore = useRef(false);
  const restoreExpandFocus = useRef(false);
  const closeFullscreen = useCallback((restoreFocus = true) => {
    restoreExpandFocus.current = restoreFocus;
    setHovered(null);
    setSelected(null);
    setExpanded(false);
  }, []);
  const onFullscreenEscape = useCallback(() => {
    if (mapFullscreenEscapeAction(narrowFullscreen, Boolean(chosen)) === 'close-details') {
      closeDrawer(true);
      return;
    }
    closeFullscreen(true);
  }, [chosen, narrowFullscreen, closeDrawer, closeFullscreen]);
  useDialog(fsDialog, onFullscreenEscape, expanded, fsNoAutoRestore);
  useEffect(() => {
    if (expanded || !restoreExpandFocus.current) return;
    restoreExpandFocus.current = false;
    wrap.current?.querySelector<HTMLElement>('.task-map-expand-btn')?.focus({ preventScroll: true });
  }, [expanded]);

  // Drag empty canvas background with a mouse to pan smoothly without interfering with node clicks, scrollbars, or touch scroll.
  const onViewPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const target = e.target as Element;
    if (target.closest('.task-map-node, button, a, input')) return;
    const box = view.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    // Ignore pointerdown on the scrollbars themselves so native scrollbar drags are never hijacked.
    if (e.clientX - rect.left >= box.clientWidth || e.clientY - rect.top >= box.clientHeight) return;
    if (box.scrollWidth <= box.clientWidth + 1 && box.scrollHeight <= box.clientHeight + 1) return;
    panRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: box.scrollLeft,
      scrollTop: box.scrollTop,
      moved: false,
    };
  };
  const onViewPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    const box = view.current;
    if (!pan || !box || pan.pointerId !== e.pointerId) return;
    // If the mouse button was released outside the canvas before pointer capture started, abort cleanly.
    if ((e.buttons & 1) === 0) {
      panRef.current = null;
      setPanning(false);
      return;
    }
    const dx = e.clientX - pan.startX;
    const dy = e.clientY - pan.startY;
    if (!pan.moved && Math.hypot(dx, dy) > 4) {
      pan.moved = true;
      setPanning(true);
      try {
        box.setPointerCapture(e.pointerId);
      } catch {
        /* capture unavailable */
      }
    }
    if (pan.moved) {
      box.scrollLeft = pan.scrollLeft - dx;
      box.scrollTop = pan.scrollTop - dy;
    }
  };
  const endPan = (e: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== e.pointerId) return;
    if (pan.moved) {
      suppressClickRef.current = true;
      requestAnimationFrame(() => {
        suppressClickRef.current = false;
      });
      try {
        view.current?.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
    }
    panRef.current = null;
    setPanning(false);
  };

  const toggleIsolate = useCallback(
    (id: string) => {
      setIsolatedId((was) => {
        const next = was === id ? null : id;
        // In inline mode, isolating a chain closes the modal drawer so the user immediately sees the clean chain on the map.
        if (next && !expanded) setSelected(null);
        return next;
      });
      setFilter('all');
    },
    [expanded],
  );

  const node = (id: string) => {
    const conv = byId.get(id)!;
    const isDiscovery = (threadMeta.get(id)?.role ?? conv.taskRole) === 'discovery';
    const status = convStatus(conv, seen[id]);
    const on = chosen === id;
    const waiting = isDiscovery ? 0 : (board.waiting[id] ?? 0);
    const cards = assignedCards.get(id) ?? [];
    // Its cards all done and nothing going on: the messages waiting for it are kept for its next turn, in muted.
    const later = waiting > 0 && taskFinished(conv, cards, taskDecision(status));
    const waitingText = later ? t.taskGroup.waitingLater(waiting) : t.taskGroup.waiting(waiting);
    const progress = cards.length ? boardProgress(cards) : undefined;
    const summaryLabel = progress
      ? t.taskGroup.assignedCardsSummary(
          progress.total,
          TASK_CARD_STATUSES.filter((s) => progress.counts[s] > 0).map((s) => `${t.taskGroup.columns[s]} ${progress.counts[s]}`),
        )
      : undefined;
    const visibleCards = cards.slice(0, previewCardCount(cards.length, MAP_NODE_MAX_CARDS));
    const extraCards = cards.length - visibleCards.length;
    const lineageRole = !lineage
      ? null
      : focus === id
        ? 'focus'
        : lineage.direct.has(id)
          ? 'direct'
          : lineage.nodes.has(id)
            ? 'extended'
            : 'unrelated';
    const isExtended = lineageRole === 'extended';
    const isDim = lineageRole !== null && mapNodeDimmed(lineageRole);
    return (
      <button
        key={id}
        type="button"
        data-task={id}
        className={`task-map-node${on ? ' selected' : ''}${isExtended ? ' chain' : ''}${isDim ? ' dim' : ''}${renderCompact ? ' compact' : ''}`}
        aria-pressed={on}
        aria-haspopup={expanded && !narrowFullscreen ? undefined : 'dialog'}
        aria-controls={on ? detailsId : undefined}
        onClick={() => (on ? closeDrawer(true) : select(id, 'open'))}
        // Reached by the keyboard: into the box's sight, where a browser leaves a task partly past its side; a frame
        // later, once the browser's own scrolling for the focus (WebKit's stops a smooth scroll begun before it) is
        // done. Not on a press's focus or when returning focus from the closing drawer.
        onFocus={(e) => {
          if (restoringFocus.current) return;
          const task = e.currentTarget;
          if (task.matches(':focus-visible')) requestAnimationFrame(() => reveal(task));
        }}
        onPointerEnter={(e) => e.pointerType === 'mouse' && !chosen && setHovered(id)}
        onPointerLeave={(e) => e.pointerType === 'mouse' && setHovered(null)}
      >
        <span className="task-map-node-title">
          {status && (
            <span className={`status-dot ${status}`} aria-hidden>
              {status === 'running' && <LogoSpinner size={12} />}
            </span>
          )}
          <span className="task-map-node-name" title={conv.title}>
            {conv.title}
          </span>
        </span>
        {!semanticCompact && (
          <span className="task-map-node-foot">
            <MemberDots agents={conv.agents} className="conv-dots" />
            {status && <span className={`conv-status ${status}`}>{statusLabel(status, conv, t.sidebar)}</span>}
            {held.has(id) &&
              (openingErrors.has(id) ? (
                <span className="task-map-held warn" title={t.taskGroup.heldFailed(openingErrors.get(id)!)}>
                  <ClockIcon size={12} />
                  <span>{t.taskGroup.heldFailedShort}</span>
                </span>
              ) : (
                <span className="task-map-held" title={t.taskGroup.heldShortTitle}>
                  <ClockIcon size={12} />
                  <span>{t.taskGroup.heldShort}</span>
                </span>
              ))}
            {stalled.has(id) && (
              <span
                className="task-map-held warn"
                title={t.taskGroup.stalledReason[stalled.get(id)!.stalled!](stalled.get(id)!.blockingCount ?? 1)}
              >
                <span>{t.taskGroup.stalledShort}</span>
              </span>
            )}
            {waiting > 0 && (
              <span className={`task-map-waiting${later ? ' later' : ''}`} title={waitingText}>
                <MailIcon size={12} />
                <span aria-hidden>{waiting}</span>
                <span className="visually-hidden">{waitingText}</span>
              </span>
            )}
            {unshared.has(id) && (
              <span className="task-map-unshared" title={t.taskGroup.unshared}>
                <ShareIcon size={12} />
                <span aria-hidden>{t.taskGroup.unsharedShort}</span>
                <span className="visually-hidden">{t.taskGroup.unshared}</span>
              </span>
            )}
          </span>
        )}
        {progress && (
          <span className="task-map-node-cards" title={summaryLabel}>
            <span className="visually-hidden">{summaryLabel}</span>
            <span className="task-map-node-cards-head" aria-hidden="true">
              <span className="task-card-bar">
                {BAR_STATUSES.map(
                  (s) =>
                    progress.counts[s] > 0 && (
                      <span key={s} className={`task-card-bar-seg task-status-${s}`} style={{ flexGrow: progress.counts[s] }} />
                    ),
                )}
              </span>
              <span className="task-map-node-cards-ratio">
                {progress.counts.done}/{progress.total}
              </span>
            </span>
            {!renderCompact && (
              <span className="task-map-node-card-list" aria-hidden="true">
                {visibleCards.map((card) => (
                  <span
                    key={card.id}
                    className={`task-map-node-card task-status-${card.status}`}
                    title={`${t.taskGroup.columns[card.status]} · ${card.title}`}
                  >
                    <span className={`task-column-dot task-status-${card.status}`} />
                    <span className="task-map-node-card-title">{card.title}</span>
                  </span>
                ))}
                {extraCards > 0 && <span className="task-map-node-cards-more">{t.taskGroup.moreCards(extraCards)}</span>}
              </span>
            )}
          </span>
        )}
      </button>
    );
  };

  const lineClass = (line: MapLine) => {
    const key = mapEdgeKey(line.from, line.to);
    const role = !lineage ? null : lineage.directEdges.has(key) ? 'direct' : lineage.chainEdges.has(key) ? 'chain' : 'unrelated';
    const state = role ? ` ${mapEdgeVisual(role)}` : '';
    return `task-map-line w${line.weight}${line.dashed ? ' dashed' : ''}${line.dotted ? ' dotted' : ''}${state}`;
  };
  const linePriority = (line: MapLine) => {
    const key = mapEdgeKey(line.from, line.to);
    if (lineage?.directEdges.has(key)) return 2;
    if (lineage?.chainEdges.has(key)) return 1;
    return 0;
  };
  // Direct lines on top of chain lines, and both over dimmed lines.
  const lines = [...drawn.lines].sort((a, b) => linePriority(a) - linePriority(b));

  const pct = zoomPercent(zoom);
  const canPan = edges.left || edges.right || edges.top || edges.bottom;

  const showViewSwitch = Boolean(!expanded && viewSwitch);
  const toolbar = (showViewSwitch || hasAnyLinks) && (
    <div
      className={`task-map-toolbar${hasAnyLinks ? '' : ' view-only'}${expanded ? ' in-fullscreen' : ''}${zoom !== 1 ? ' is-zoomed' : ''}`}
    >
      {showViewSwitch && <div className="task-map-slot-views">{viewSwitch}</div>}
      {hasAnyLinks && (
        <div className="segmented task-map-filter" role="radiogroup" aria-label={k.filterGroup}>
          {(
            [
              ['all', k.filterAll, filterCounts.all],
              ['active', k.filterActive, filterCounts.active],
              ['attention', k.filterAttention, filterCounts.attention],
            ] as const
          ).map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={!isolated && filter === value}
              className={!isolated && filter === value ? 'on' : ''}
              onClick={() => {
                setIsolatedId(null);
                setFilter(value);
              }}
            >
              <span>{label}</span>
              {value !== 'all' && count > 0 && <span className="task-map-filter-count">{count}</span>}
            </button>
          ))}
        </div>
      )}
      {hasAnyLinks && (
        <div className="segmented task-map-density" role="radiogroup" aria-label={k.densityGroup}>
          {(
            [
              ['compact', k.densityCompact],
              ['detailed', k.densityDetailed],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={density === value}
              className={density === value ? 'on' : ''}
              onClick={() => setDensityOverride(value)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {hasAnyLinks && (
        <div className="task-map-zoom" role="group" aria-label={k.zoomReset(pct)}>
          <button
            type="button"
            className="ghost small-button task-map-icon-btn"
            aria-label={k.zoomOut}
            title={k.zoomOut}
            disabled={zoom <= MAP_ZOOM.min}
            onClick={() => applyZoom(zoom - MAP_ZOOM.step)}
          >
            <MinusIcon size={14} />
          </button>
          <button
            type="button"
            className={`ghost small-button task-map-zoom-pct${zoom !== 1 ? ' active' : ''}`}
            aria-label={k.zoomReset(pct)}
            title={k.zoomReset(pct)}
            onClick={() => applyZoom(1)}
          >
            {pct}%
          </button>
          <button
            type="button"
            className="ghost small-button task-map-icon-btn"
            aria-label={k.zoomIn}
            title={k.zoomIn}
            disabled={zoom >= MAP_ZOOM.max}
            onClick={() => applyZoom(zoom + MAP_ZOOM.step)}
          >
            <PlusIcon size={14} />
          </button>
          <button
            type="button"
            className="ghost small-button task-map-fit-btn"
            aria-label={k.fitView}
            title={k.fitViewTitle}
            disabled={!linked}
            onClick={handleFit}
          >
            <FitViewIcon size={14} />
            <span className="task-map-fit-label">{k.fitView}</span>
          </button>
        </div>
      )}
      {hasAnyLinks && !expanded && (
        <button
          type="button"
          className="ghost small-button task-map-expand-btn"
          aria-label={k.expand}
          title={k.expand}
          onClick={() => setExpanded(true)}
        >
          <ExpandIcon size={14} />
          <span className="task-map-expand-label">{k.expand}</span>
        </button>
      )}
    </div>
  );

  const focusBar = isolated && isolatedLineage && (
    <div className="task-map-focus-bar" role="status">
      <span className="task-map-focus-text">
        <strong>{k.isolatingChain(byId.get(isolated)?.title ?? '')}</strong>
        <span className="muted small">{k.lineageCounts(isolatedLineage.upstream.size, isolatedLineage.downstream.size)}</span>
      </span>
      <span className="task-map-focus-actions">
        {chosen !== isolated && (
          <button type="button" className="ghost small-button" onClick={() => select(isolated, 'open')}>
            {k.viewDetails}
          </button>
        )}
        <button type="button" className="ghost small-button" onClick={() => setIsolatedId(null)}>
          {k.showAllTasks}
        </button>
      </span>
    </div>
  );

  const mapContent = (
    <>
      {toolbar}
      {focusBar}
      {linked ? (
        <div
          className={`task-map-frame${expanded ? ' expanded' : ''}`}
          style={
            {
              '--task-map-fade': `${MAP_SIZES.fade}px`,
              '--task-map-bar-x': `${edges.barX}px`,
              '--task-map-bar-y': `${edges.barY}px`,
            } as CSSProperties
          }
        >
          <div
            ref={view}
            className={`task-map-view${canPan ? ' pannable' : ''}${panning ? ' panning' : ''}`}
            onScroll={scrolled}
            onPointerDown={onViewPointerDown}
            onPointerMove={onViewPointerMove}
            onPointerUp={endPan}
            onPointerCancel={endPan}
            onClick={(e) => {
              if (suppressClickRef.current) return;
              // Anywhere inside the map viewport except a task node: clear hover and any selection.
              if ((e.target as Element).closest('.task-map-node')) return;
              setHovered(null);
              if (chosen) closeDrawer(false);
            }}
          >
            <div
              className={`task-map-stage${zoom !== 1 ? ' scaled' : ''}`}
              style={
                zoom !== 1 && natural.w > 0 && natural.h > 0
                  ? { width: `${Math.ceil(natural.w * zoom)}px`, height: `${Math.ceil(natural.h * zoom)}px` }
                  : undefined
              }
            >
              <div
                ref={canvas}
                role="group"
                aria-label={k.label(name)}
                className={`task-map${renderCompact ? ' compact' : ''}${semanticCompact ? ' semantic-compact' : ''}`}
                style={{
                  gridTemplateColumns: `repeat(${layout.layers.length}, minmax(${colSizes.column}px, ${colSizes.maxColumn}px))`,
                  ...(zoom !== 1 && zoomBaseWidth ? { width: `${zoomBaseWidth}px` } : undefined),
                  ...(zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: '0 0' } : undefined),
                }}
              >
                {/* As large as the map, by its style: never measured from the map, which it would keep as wide as it was. */}
                <svg className="task-map-lines" aria-hidden="true">
                  {lines.map((line) => (
                    <g key={mapEdgeKey(line.from, line.to)} className={lineClass(line)}>
                      <path className="task-map-path" d={line.d} />
                      {line.arrows.map((arrow, n) => (
                        <path key={n} className="task-map-arrow" d={arrowPath(arrow)} />
                      ))}
                    </g>
                  ))}
                </svg>
                {layout.layers.map((layer, index) => (
                  <div key={index} className="task-map-layer">
                    {layer.map((id) => (isWaypoint(id) ? <span key={id} data-task={id} className="task-map-waypoint" /> : node(id)))}
                  </div>
                ))}
              </div>
            </div>
          </div>
          {(['left', 'right', 'top', 'bottom'] as const).map(
            (side) => edges[side] && <span key={side} className={`task-map-more ${side}`} aria-hidden="true" />,
          )}
        </div>
      ) : filter !== 'all' || isolated ? (
        <div className="task-map-filter-empty">
          <p className="task-empty">{layout.unlinked.length > 0 ? k.filterEmptyConnected : k.filterEmpty}</p>
          <button
            type="button"
            className="ghost small-button"
            onClick={() => {
              setFilter('all');
              setIsolatedId(null);
            }}
          >
            {k.showAllTasks}
          </button>
        </div>
      ) : (
        <p className="task-empty">{k.noLinks}</p>
      )}
      {linked && (
        <ul className="task-map-legend muted small">
          <li>
            <svg width="28" height="10" aria-hidden="true">
              <path className="task-map-sample" d="M1 5 H20" />
              <path className="task-map-sample-arrow" d={arrowPath({ x: 27, y: 5, dir: 1 })} />
            </svg>
            {k.legendArrow}
          </li>
          <li>
            <svg width="28" height="10" aria-hidden="true">
              <path className="task-map-sample thick" d="M1 5 H27" />
            </svg>
            {k.legendWeight}
          </li>
          {drawn.lines.some((line) => line.dashed) && (
            <li>
              <svg width="28" height="10" aria-hidden="true">
                <path className="task-map-sample dashed" d="M1 5 H27" />
              </svg>
              {k.legendBranch}
            </li>
          )}
          {drawn.lines.some((line) => line.dotted) && (
            <li>
              <svg width="28" height="10" aria-hidden="true">
                <path className="task-map-sample dotted" d="M2 5 H27" />
              </svg>
              {k.legendDepends}
            </li>
          )}
        </ul>
      )}
      {layout.unlinked.length > 0 && (
        <div className="task-map-unlinked">
          {linked && <h3 className="task-map-subhead">{k.unlinked}</h3>}
          <div className="task-map-loose">{layout.unlinked.map(node)}</div>
        </div>
      )}
    </>
  );

  const detailsNode = chosen && (
    <Details
      row={renderTask(byId.get(chosen)!, () => {
        closeFullscreen(false);
        closeDrawer(false);
      })}
      // Only the tasks the page has (one the board names may be gone from the list a moment).
      dependsOn={(board.threads.find((th) => th.id === chosen)?.dependsOn ?? []).filter((id) => byId.has(id))}
      neededBy={board.threads.filter((th) => th.dependsOn?.includes(chosen) && byId.has(th.id)).map((th) => th.id)}
      relations={relationsOf(chosen, relations)}
      titleOf={(id) => byId.get(id)?.title ?? ''}
      onSelect={(id) => select(id, 'focus')}
      lineageCounts={
        chosenBaseLineage && (chosenBaseLineage.upstream.size > 0 || chosenBaseLineage.downstream.size > 0)
          ? { upstream: chosenBaseLineage.upstream.size, downstream: chosenBaseLineage.downstream.size }
          : undefined
      }
      isIsolated={isolated === chosen}
      onToggleIsolate={() => toggleIsolate(chosen)}
    />
  );

  return (
    <div
      ref={wrap}
      className="task-map-wrap"
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return;
        setHovered(null);
      }}
    >
      {!expanded && mapContent}
      {detailsMode === 'modal-drawer' && (
        <TaskMapDetailsDrawer id={detailsId} drawerRef={drawer} bodyRef={drawerBody} onClose={() => closeDrawer(true)}>
          {detailsNode}
        </TaskMapDetailsDrawer>
      )}
      {expanded &&
        createPortal(
          <div className="task-map-fs-backdrop">
            <div
              ref={fsDialog}
              className="task-map-fullscreen"
              role="dialog"
              aria-modal="true"
              aria-labelledby={fsHeadingId}
              tabIndex={-1}
              onPointerLeave={(e) => {
                if (e.pointerType !== 'mouse') return;
                setHovered(null);
              }}
            >
              <header className="drawer-head task-map-fs-head">
                <h2 id={fsHeadingId}>{k.fullscreenTitle(name)}</h2>
                <DialogClose onClick={() => closeFullscreen(true)} />
              </header>
              <div className={`task-map-fs-body${detailsMode === 'side-by-side' ? ' with-aside' : ''}`}>
                <div className="task-map-fs-main">{mapContent}</div>
                {detailsMode === 'side-by-side' && (
                  <aside ref={drawer} id={detailsId} className="task-map-fs-aside" aria-label={k.detailsTitle}>
                    <header className="drawer-head task-map-drawer-head">
                      <h3>{k.detailsTitle}</h3>
                      <DialogClose onClick={() => closeDrawer(true)} />
                    </header>
                    <div ref={drawerBody} className="task-map-drawer-body">
                      {detailsNode}
                    </div>
                  </aside>
                )}
              </div>
              {detailsMode === 'modal-sheet' && (
                <TaskMapDetailsDrawer id={detailsId} drawerRef={drawer} bodyRef={drawerBody} onClose={() => closeDrawer(true)}>
                  {detailsNode}
                </TaskMapDetailsDrawer>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/**
 * The selected task's details panel: slides in as a right-side drawer on desktop/tablet, and rises from the
 * bottom as a sheet on phones (<= 600px, matching the onboarding tour). Portaled to body so scrim, z-index
 * and scroll isolation stay clean across every viewport size.
 */
function TaskMapDetailsDrawer({
  id,
  drawerRef,
  bodyRef,
  onClose,
  children,
}: {
  id: string;
  drawerRef: RefObject<HTMLElement | null>;
  bodyRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const headingId = useId();
  // TaskMap restores focus to whichever task was last selected (which may have changed inside the drawer),
  // or skips restoration when closing to jump to a card on the board.
  const noAutoRestore = useRef(false);
  useDialog(drawerRef, onClose, true, noAutoRestore);

  return createPortal(
    <div className="drawer-scrim task-map-drawer-scrim" onClick={onClose}>
      <aside
        ref={drawerRef}
        id={id}
        className="drawer task-map-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head task-map-drawer-head">
          <h2 id={headingId}>{t.taskGroup.map.detailsTitle}</h2>
          <DialogClose onClick={onClose} />
        </header>
        <div ref={bodyRef} className="task-map-drawer-body">
          {children}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

/**
 * The selected task: its row as the list has it, the tasks it depends on and those that depend on it, and what
 * went between it and the others; each other task selectable from there.
 */
function Details({
  row,
  dependsOn,
  neededBy,
  relations,
  titleOf,
  onSelect,
  lineageCounts,
  isIsolated,
  onToggleIsolate,
}: {
  row: ReactNode;
  dependsOn: readonly string[];
  neededBy: readonly string[];
  relations: { sends: TaskRelation[]; receives: TaskRelation[] };
  titleOf: (id: string) => string;
  onSelect: (id: string) => void;
  lineageCounts?: { upstream: number; downstream: number };
  isIsolated: boolean;
  onToggleIsolate: () => void;
}) {
  const { t } = useI18n();
  const k = t.taskGroup.map;
  const goto = (id: string) => (
    <button type="button" className="task-map-goto" onClick={() => onSelect(id)}>
      <span className="task-map-goto-text">{titleOf(id)}</span>
      <span className="task-link-icon" aria-hidden="true">
        <ArrowUpRightIcon size={14} />
      </span>
    </button>
  );
  const what = (r: TaskRelation, out: boolean) =>
    [
      ...(r.messages ? [k.messages(r.messages)] : []),
      ...(r.cards ? [k.cards(r.cards)] : []),
      ...(r.branch ? [out ? k.branchedTo : k.branchedFrom] : []),
    ].join(k.and);
  const tasks = (heading: string, ids: readonly string[]) =>
    ids.length > 0 && (
      <div className="task-map-relations">
        <h4>{heading}</h4>
        <ul>
          {ids.map((id) => (
            <li key={id}>{goto(id)}</li>
          ))}
        </ul>
      </div>
    );
  const went = (heading: string, items: TaskRelation[], out: boolean) =>
    items.length > 0 && (
      <div className="task-map-relations">
        <h4>{heading}</h4>
        <ul>
          {items.map((r) => {
            const other = out ? r.to : r.from;
            return (
              <li key={other}>
                {goto(other)}
                <span className="muted small">
                  {what(r, out)} · <time dateTime={new Date(r.last).toISOString()}>{relativeTime(r.last, t)}</time>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    );
  const nothing = !dependsOn.length && !neededBy.length && !relations.sends.length && !relations.receives.length;
  return (
    <>
      <ul className="task-threads">{row}</ul>
      {lineageCounts && (
        <div className="task-map-details-lineage">
          <span className="muted small">{k.lineageCounts(lineageCounts.upstream, lineageCounts.downstream)}</span>
          <button type="button" className="ghost small-button" onClick={onToggleIsolate}>
            {isIsolated ? k.showAllTasks : k.isolateChain}
          </button>
        </div>
      )}
      {tasks(k.dependsOn, dependsOn)}
      {tasks(k.neededBy, neededBy)}
      {went(k.sends, relations.sends, true)}
      {went(k.receives, relations.receives, false)}
      {nothing && <p className="muted small">{k.none}</p>}
    </>
  );
}
