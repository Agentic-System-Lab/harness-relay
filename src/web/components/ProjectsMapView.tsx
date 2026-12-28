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
} from 'react';
import { createPortal } from 'react-dom';
import {
  CROSS_PROJECT_INTENTS,
  CROSS_PROJECT_LIMITS,
  PROJECT_LINK_RELATIONS,
  type CrossProjectIntent,
  type CrossProjectRelay,
  type ProjectLinkRelation,
  type ProjectsMapNode,
  type ProjectsMapPayload,
} from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { scrollInContainer } from '../scroll';
import {
  XP_MAP_ZOOM,
  clampZoom,
  filterProjectsMapNodes,
  fitZoom,
  isSemanticCompact,
  moreToSee,
  projectMapArrowPath,
  projectMapFocusNeighborhood,
  projectMapLines,
  projectsMapLayers,
  refineFitZoom,
  xpMapEffectiveCompact,
  xpMapFullscreenDetailsMode,
  xpMapFullscreenEscapeAction,
  xpMapUsesGraphCanvas,
  zoomPercent,
  type MoreToSee,
  type ProjectMapBox,
  type ProjectMapEdgeLine,
  type ProjectsMapDensity,
  type ProjectsMapFilter,
} from '../projectsMap';
import { CrossProjectRelayList } from './CrossProjectRelayList';
import { DialogClose } from './DialogShell';
import { ArrowUpRightIcon, ExpandIcon, FitViewIcon, MinusIcon, PlusIcon, TrashIcon } from './icons';
import { Loading } from './Loading';
import { useDialog } from './useDialog';
import '../crossProject.css';

interface Props {
  onChanged?: () => void | Promise<void>;
}

const NOTHING_MORE = { left: false, right: false, top: false, bottom: false, barX: 0, barY: 0 };
const FULLSCREEN_NARROW = '(max-width: 820px)';
const INLINE_STACKED_NARROW = '(max-width: 720px)';

function availableFitHeight(viewEl: HTMLElement, expanded: boolean): number {
  if (expanded) return viewEl.clientHeight;
  const maxH = parseFloat(getComputedStyle(viewEl).maxHeight);
  return Number.isFinite(maxH) && maxH > 0 ? Math.max(viewEl.clientHeight, maxH) : viewEl.clientHeight;
}

export function ProjectsMapView({ onChanged }: Props) {
  const { t } = useI18n();
  const c = t.taskGroup.crossProject;
  const m = c.map;
  const fsHeadingId = useId();
  const detailsId = useId();
  const [data, setData] = useState<ProjectsMapPayload | undefined>();
  const [filter, setFilter] = useState<ProjectsMapFilter>('all');
  const [density, setDensity] = useState<ProjectsMapDensity>('detailed');
  const [zoom, setZoom] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [hoveredProjectId, setHoveredProjectId] = useState<string | undefined>();
  const [hoveredLinkId, setHoveredLinkId] = useState<string | undefined>();
  const [isNarrow, setIsNarrow] = useState(() => (typeof matchMedia === 'function' ? matchMedia(INLINE_STACKED_NARROW).matches : false));
  const [narrowFullscreen, setNarrowFullscreen] = useState(() =>
    typeof matchMedia === 'function' ? matchMedia(FULLSCREEN_NARROW).matches : false,
  );
  const wrapRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const fsDialogRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pendingZoomAnchor = useRef<{ contentX: number; contentY: number; anchorX: number; anchorY: number } | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [edgeLines, setEdgeLines] = useState<ProjectMapEdgeLine[]>([]);
  const [scrollEdges, setScrollEdges] = useState<MoreToSee & { barX: number; barY: number }>(NOTHING_MORE);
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

  const [addingLink, setAddingLink] = useState(false);
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [relation, setRelation] = useState<ProjectLinkRelation>('depends-on');
  const [note, setNote] = useState('');
  const [relayFromId, setRelayFromId] = useState('');
  const [relayToId, setRelayToId] = useState('');
  const [relayIntent, setRelayIntent] = useState<CrossProjectIntent>('question');
  const [relayText, setRelayText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mqInline = matchMedia(INLINE_STACKED_NARROW);
    const mqFs = matchMedia(FULLSCREEN_NARROW);
    const update = () => {
      setIsNarrow(mqInline.matches);
      setNarrowFullscreen(mqFs.matches);
    };
    update();
    mqInline.addEventListener('change', update);
    mqFs.addEventListener('change', update);
    return () => {
      mqInline.removeEventListener('change', update);
      mqFs.removeEventListener('change', update);
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await api.projectsMap();
      setData(next);
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    let es: EventSource | undefined;
    if (typeof EventSource !== 'undefined') {
      try {
        es = new EventSource(api.globalEventsUrl());
        const onEvent = () => void load();
        es.addEventListener('board_changed', onEvent);
        es.addEventListener('group_changed', onEvent);
        es.onmessage = onEvent;
      } catch {
        es = undefined;
      }
    }
    return () => {
      es?.close();
    };
  }, [load]);

  const projectsById = useMemo(() => new Map((data?.projects ?? []).map((p) => [p.id, p])), [data?.projects]);
  const linkedTargetsByFrom = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const l of data?.links ?? []) {
      const a = map.get(l.fromGroupId) ?? [];
      if (!a.includes(l.toGroupId)) a.push(l.toGroupId);
      map.set(l.fromGroupId, a);
      const b = map.get(l.toGroupId) ?? [];
      if (!b.includes(l.fromGroupId)) b.push(l.fromGroupId);
      map.set(l.toGroupId, b);
    }
    return map;
  }, [data?.links]);
  const relaySourceProjects = useMemo(
    () => (data?.projects ?? []).filter((p) => (linkedTargetsByFrom.get(p.id)?.length ?? 0) > 0),
    [data?.projects, linkedTargetsByFrom],
  );
  const relayTargetProjects = useMemo(() => {
    const ids = linkedTargetsByFrom.get(relayFromId) ?? [];
    return ids.map((id) => projectsById.get(id)).filter((p): p is NonNullable<typeof p> => Boolean(p));
  }, [linkedTargetsByFrom, relayFromId, projectsById]);

  // Sync relay composer "From project" once when the user selects a linked project on the map,
  // without locking the dropdown against manual changes afterwards.
  useEffect(() => {
    if (selectedId && linkedTargetsByFrom.has(selectedId)) {
      setRelayFromId(selectedId);
    }
  }, [selectedId, linkedTargetsByFrom]);

  useEffect(() => {
    if (!relayFromId || !linkedTargetsByFrom.has(relayFromId)) {
      setRelayFromId(relaySourceProjects[0]?.id ?? '');
    }
  }, [linkedTargetsByFrom, relayFromId, relaySourceProjects]);

  useEffect(() => {
    const allowed = linkedTargetsByFrom.get(relayFromId) ?? [];
    if (!allowed.includes(relayToId)) {
      setRelayToId(allowed[0] ?? '');
    }
  }, [linkedTargetsByFrom, relayFromId, relayToId]);

  const visibleProjects = useMemo(() => (data ? filterProjectsMapNodes(data.projects, data.links, filter) : []), [data, filter]);
  const visibleProjectIds = useMemo(() => new Set(visibleProjects.map((p) => p.id)), [visibleProjects]);
  const visibleProjectsKey = useMemo(() => visibleProjects.map((p) => p.id).join(' '), [visibleProjects]);
  const layers = useMemo(() => projectsMapLayers(visibleProjects, data?.links ?? []), [visibleProjects, data?.links]);

  const usesGraphCanvas = xpMapUsesGraphCanvas(expanded, isNarrow);
  const semanticCompact = usesGraphCanvas && isSemanticCompact(zoom);
  const renderCompact = usesGraphCanvas && xpMapEffectiveCompact(density, zoom);

  const chosen = selectedId && visibleProjectIds.has(selectedId) ? selectedId : undefined;
  useEffect(() => {
    if (selectedId && !chosen) setSelectedId(undefined);
  }, [selectedId, chosen]);

  const canvasLinks = useMemo(
    () => (data?.links ?? []).filter((l) => visibleProjectIds.has(l.fromGroupId) && visibleProjectIds.has(l.toGroupId)),
    [data?.links, visibleProjectIds],
  );

  const canvasRelationsPresent = useMemo(() => {
    const set = new Set<ProjectLinkRelation>();
    for (const l of canvasLinks) set.add(l.relation);
    return set;
  }, [canvasLinks]);

  const nodeLinksById = useMemo(() => {
    const map = new Map<
      string,
      { linkId: string; otherId: string; otherName: string; badge: string; relation: ProjectLinkRelation; note?: string }[]
    >();
    for (const l of canvasLinks) {
      const fromName = projectsById.get(l.fromGroupId)?.name ?? l.fromGroupId;
      const toName = projectsById.get(l.toGroupId)?.name ?? l.toGroupId;
      const outBadge =
        l.relation === 'peer' ? c.directionLabel.peer : l.relation === 'depends-on' ? c.directionLabel.dependsOut : c.directionLabel.refOut;
      const inBadge =
        l.relation === 'peer' ? c.directionLabel.peer : l.relation === 'depends-on' ? c.directionLabel.dependsIn : c.directionLabel.refIn;
      const fromList = map.get(l.fromGroupId) ?? [];
      fromList.push({
        linkId: l.id,
        otherId: l.toGroupId,
        otherName: toName,
        badge: outBadge,
        relation: l.relation,
        ...(l.note ? { note: l.note } : {}),
      });
      map.set(l.fromGroupId, fromList);
      const toList = map.get(l.toGroupId) ?? [];
      toList.push({
        linkId: l.id,
        otherId: l.fromGroupId,
        otherName: fromName,
        badge: inBadge,
        relation: l.relation,
        ...(l.note ? { note: l.note } : {}),
      });
      map.set(l.toGroupId, toList);
    }
    return map;
  }, [canvasLinks, projectsById, c.directionLabel]);

  const focusNeighborhood = useMemo(() => {
    if (hoveredLinkId) {
      const link = canvasLinks.find((l) => l.id === hoveredLinkId);
      if (link) {
        return {
          nodes: new Set([link.fromGroupId, link.toGroupId]),
          links: new Set([link.id]),
        };
      }
    }
    const focusProject = chosen ?? (hoveredProjectId && visibleProjectIds.has(hoveredProjectId) ? hoveredProjectId : undefined);
    return projectMapFocusNeighborhood(focusProject, canvasLinks);
  }, [hoveredLinkId, chosen, hoveredProjectId, visibleProjectIds, canvasLinks]);

  const scrolled = useCallback(() => {
    const el = viewRef.current;
    if (!el || !usesGraphCanvas) {
      setScrollEdges((was) => (was === NOTHING_MORE ? was : NOTHING_MORE));
      return;
    }
    const next = { ...moreToSee(el), barX: el.offsetHeight - el.clientHeight, barY: el.offsetWidth - el.clientWidth };
    setScrollEdges((was) => (Object.entries(next).every(([k, v]) => was[k as keyof typeof was] === v) ? was : next));
  }, [usesGraphCanvas]);

  const measureEdges = useCallback(() => {
    const el = canvasRef.current;
    if (!el || !usesGraphCanvas) {
      setEdgeLines((was) => (was.length ? [] : was));
      setNatural((was) => (was.w === 0 && was.h === 0 ? was : { w: 0, h: 0 }));
      scrolled();
      return;
    }
    const scale = zoomRef.current || 1;
    const nextW = el.offsetWidth;
    const nextH = el.offsetHeight;
    setNatural((was) => (was.w === nextW && was.h === nextH ? was : { w: nextW, h: nextH }));
    const origin = el.getBoundingClientRect();
    const boxes = new Map<string, ProjectMapBox>();
    for (const node of el.querySelectorAll<HTMLElement>('[data-project-node]')) {
      const r = node.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      boxes.set(node.dataset.projectNode!, {
        left: (r.left - origin.left) / scale,
        top: (r.top - origin.top) / scale,
        right: (r.right - origin.left) / scale,
        bottom: (r.bottom - origin.top) / scale,
      });
    }
    const next = projectMapLines(boxes, canvasLinks);
    setEdgeLines((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    scrolled();
  }, [canvasLinks, usesGraphCanvas, scrolled]);

  useLayoutEffect(() => {
    measureEdges();
  }, [measureEdges, layers, renderCompact, expanded, zoom]);

  // Re-anchor scroll position after zoom changes so zooming pivots around pointer or viewport center.
  useLayoutEffect(() => {
    const anchor = pendingZoomAnchor.current;
    const box = viewRef.current;
    if (!anchor || !box) return;
    pendingZoomAnchor.current = null;
    box.scrollLeft = Math.max(0, Math.round(anchor.contentX * zoom - anchor.anchorX));
    box.scrollTop = Math.max(0, Math.round(anchor.contentY * zoom - anchor.anchorY));
    scrolled();
  }, [zoom, natural.w, natural.h, scrolled]);

  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el || !usesGraphCanvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measureEdges());
    ro.observe(el);
    if (viewRef.current) ro.observe(viewRef.current);
    for (const node of el.querySelectorAll('[data-project-node]')) ro.observe(node);
    window.addEventListener('resize', measureEdges);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measureEdges);
    };
  }, [measureEdges, usesGraphCanvas, visibleProjectsKey, expanded, renderCompact]);

  const applyZoom = useCallback((nextScale: number, anchor?: { x: number; y: number }) => {
    const clamped = clampZoom(nextScale);
    const box = viewRef.current;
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

  // Ctrl/Cmd + wheel (and trackpad pinch) zooms the graph without hijacking normal page scroll.
  useEffect(() => {
    const box = viewRef.current;
    if (!box || !usesGraphCanvas || visibleProjects.length === 0) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = box.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1 + XP_MAP_ZOOM.step * 0.7 : 1 / (1 + XP_MAP_ZOOM.step * 0.7);
      applyZoom(zoomRef.current * factor, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [usesGraphCanvas, visibleProjects.length, expanded, applyZoom]);

  const motion = (): ScrollBehavior =>
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';

  const handleFit = useCallback(() => {
    const box = viewRef.current;
    const el = canvasRef.current;
    if (!box || !el) return;
    const contentW = el.offsetWidth;
    const contentH = el.offsetHeight;
    const availW = box.clientWidth;
    const availH = availableFitHeight(box, expanded);
    const first = fitZoom(contentW, contentH, availW, availH, 16);
    const crossesSemantic = isSemanticCompact(first) !== semanticCompact;
    pendingZoomAnchor.current = null;
    setZoom(first);
    if (crossesSemantic) {
      requestAnimationFrame(() => {
        if (!viewRef.current || !canvasRef.current) return;
        const nextW = canvasRef.current.offsetWidth;
        const nextH = canvasRef.current.offsetHeight;
        const nextAvailW = viewRef.current.clientWidth;
        const nextAvailH = availableFitHeight(viewRef.current, expanded);
        const refined = refineFitZoom(first, nextW, nextH, nextAvailW, nextAvailH, 16);
        setZoom(refined);
        viewRef.current.scrollTo({ left: 0, top: 0, behavior: motion() });
      });
    } else {
      requestAnimationFrame(() => {
        viewRef.current?.scrollTo({ left: 0, top: 0, behavior: motion() });
      });
    }
  }, [expanded, semanticCompact]);

  // When opening fullscreen on narrow phones, auto-fit the graph once so the entire architecture is visible immediately.
  const autoFitOnOpen = useRef(false);
  useEffect(() => {
    if (!expanded || !autoFitOnOpen.current) return;
    autoFitOnOpen.current = false;
    const id = requestAnimationFrame(() => {
      if (isNarrow) handleFit();
    });
    return () => cancelAnimationFrame(id);
  }, [expanded, isNarrow, handleFit]);

  // Fullscreen Escape handling & focus restoration (mirrors `TaskMap.tsx` + `bend/projects.bend`).
  const detailsMode = xpMapFullscreenDetailsMode(expanded, narrowFullscreen, Boolean(chosen));
  const fsNoAutoRestore = useRef(false);
  const restoreExpandFocus = useRef(false);

  const openFullscreen = useCallback(() => {
    autoFitOnOpen.current = true;
    setHoveredProjectId(undefined);
    setHoveredLinkId(undefined);
    setExpanded(true);
  }, []);

  const closeFullscreen = useCallback(
    (restoreFocus = true) => {
      restoreExpandFocus.current = restoreFocus;
      setHoveredProjectId(undefined);
      setHoveredLinkId(undefined);
      setExpanded(false);
      if (isNarrow) setZoom(1);
    },
    [isNarrow],
  );

  const closeDetails = useCallback(
    (restoreFocus = true) => {
      const returnTo = chosen;
      setSelectedId(undefined);
      if (!restoreFocus) return;
      requestAnimationFrame(() => {
        const root = expanded ? fsDialogRef.current : wrapRef.current;
        if (!root) return;
        const node = returnTo
          ? [...root.querySelectorAll<HTMLElement>('[data-project-node]')].find((el) => el.dataset.projectNode === returnTo)
          : undefined;
        (node ?? root).focus({ preventScroll: true });
      });
    },
    [chosen, expanded],
  );

  const onFullscreenEscape = useCallback(() => {
    if (xpMapFullscreenEscapeAction(narrowFullscreen, Boolean(chosen)) === 'close-details') {
      closeDetails(true);
      return;
    }
    closeFullscreen(true);
  }, [narrowFullscreen, chosen, closeDetails, closeFullscreen]);

  useDialog(fsDialogRef, onFullscreenEscape, expanded, fsNoAutoRestore);

  useEffect(() => {
    if (expanded || !restoreExpandFocus.current) return;
    restoreExpandFocus.current = false;
    wrapRef.current?.querySelector<HTMLElement>('.xp-map-expand-btn')?.focus({ preventScroll: true });
  }, [expanded]);

  // Drag empty canvas background with a mouse to pan smoothly without hijacking clicks, scrollbars, or touch scrolling.
  const onViewPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!usesGraphCanvas || e.pointerType !== 'mouse' || e.button !== 0) return;
    const target = e.target as Element;
    if (target.closest('.xp-map-node, button, a, input, select')) return;
    const box = viewRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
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
    const box = viewRef.current;
    if (!pan || !box || pan.pointerId !== e.pointerId) return;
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
        viewRef.current?.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
    }
    panRef.current = null;
    setPanning(false);
  };

  const orderedEdgeLines = useMemo(() => {
    if (!focusNeighborhood) return edgeLines;
    return [...edgeLines].sort((a, b) => {
      const aOn = focusNeighborhood.links.has(a.id) ? 1 : 0;
      const bOn = focusNeighborhood.links.has(b.id) ? 1 : 0;
      return aOn - bOn;
    });
  }, [edgeLines, focusNeighborhood]);

  const visibleLinks = useMemo(() => {
    if (!data) return [];
    if (!chosen) return data.links;
    return data.links.filter((l) => l.fromGroupId === chosen || l.toGroupId === chosen);
  }, [data, chosen]);

  const visibleRelays = useMemo(() => {
    if (!data) return [];
    return chosen ? data.relays.filter((r) => r.fromGroupId === chosen || r.toGroupId === chosen) : data.relays;
  }, [data, chosen]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await load();
      await onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <main className="xp-map-page">
        <div className="xp-map-inner">
          {error ? (
            <div className="xp-section">
              <p className="group-error" role="alert">
                {error}
              </p>
              <div className="xp-relay-actions">
                <button type="button" className="primary small-button" onClick={() => void load()}>
                  {c.retry}
                </button>
              </div>
            </div>
          ) : (
            <Loading />
          )}
        </div>
      </main>
    );
  }

  const pct = zoomPercent(zoom);
  const canPan = usesGraphCanvas && (scrollEdges.left || scrollEdges.right || scrollEdges.top || scrollEdges.bottom);

  const hasVisibleProjects = visibleProjects.length > 0;
  const mapToolbar = (expanded || hasVisibleProjects) && (
    <div className={`xp-map-toolbar${expanded ? ' in-fullscreen' : ''}${zoom !== 1 ? ' is-zoomed' : ''}`}>
      {expanded && (
        <div className="segmented xp-map-fs-filter" role="radiogroup" aria-label={m.title}>
          <button
            type="button"
            role="radio"
            aria-checked={filter === 'all'}
            className={filter === 'all' ? 'on' : ''}
            onClick={() => setFilter('all')}
          >
            {m.filterAll}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={filter === 'linked'}
            className={filter === 'linked' ? 'on' : ''}
            onClick={() => setFilter('linked')}
          >
            {m.filterLinked}
          </button>
        </div>
      )}
      {usesGraphCanvas && hasVisibleProjects && (
        <div className="segmented xp-map-density" role="radiogroup" aria-label={m.densityLabel}>
          {(
            [
              ['compact', m.densityCompact],
              ['detailed', m.densityDetailed],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={density === value}
              className={density === value ? 'on' : ''}
              onClick={() => setDensity(value)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="xp-map-toolbar-right">
        {usesGraphCanvas && hasVisibleProjects && (
          <div className="xp-map-zoom" role="group" aria-label={m.zoomReset(pct)}>
            <button
              type="button"
              className="ghost small-button xp-map-icon-btn"
              aria-label={m.zoomOut}
              title={m.zoomOut}
              disabled={zoom <= XP_MAP_ZOOM.min}
              onClick={() => applyZoom(zoom - XP_MAP_ZOOM.step)}
            >
              <MinusIcon size={14} />
            </button>
            <button
              type="button"
              className={`ghost small-button xp-map-zoom-pct${zoom !== 1 ? ' active' : ''}`}
              aria-label={m.zoomReset(pct)}
              title={m.zoomReset(pct)}
              onClick={() => applyZoom(1)}
            >
              {pct}%
            </button>
            <button
              type="button"
              className="ghost small-button xp-map-icon-btn"
              aria-label={m.zoomIn}
              title={m.zoomIn}
              disabled={zoom >= XP_MAP_ZOOM.max}
              onClick={() => applyZoom(zoom + XP_MAP_ZOOM.step)}
            >
              <PlusIcon size={14} />
            </button>
            <button
              type="button"
              className="ghost small-button xp-map-fit-btn"
              aria-label={m.fitView}
              title={m.fitViewTitle}
              onClick={handleFit}
            >
              <FitViewIcon size={14} />
              <span className="xp-map-fit-label">{m.fitView}</span>
            </button>
          </div>
        )}
        {!expanded && hasVisibleProjects && (
          <button
            type="button"
            className="ghost small-button xp-map-expand-btn"
            aria-label={m.expand}
            title={m.expandTitle}
            onClick={openFullscreen}
          >
            <ExpandIcon size={14} />
            <span className="xp-map-expand-label">{isNarrow ? m.expandGraphMobile : m.expand}</span>
          </button>
        )}
      </div>
    </div>
  );

  const mapSurface = (
    <>
      {mapToolbar}
      {!hasVisibleProjects ? (
        <div className="xp-map-empty-filter">
          <p className="muted small" style={{ margin: 0 }}>
            {m.noLinks}
          </p>
          {filter !== 'all' && (
            <button type="button" className="ghost small-button" onClick={() => setFilter('all')}>
              {m.filterAll}
            </button>
          )}
        </div>
      ) : (
        <div
          className={`xp-map-frame${expanded ? ' expanded' : ''}`}
          style={
            {
              '--xp-map-bar-x': `${scrollEdges.barX}px`,
              '--xp-map-bar-y': `${scrollEdges.barY}px`,
            } as CSSProperties
          }
        >
          <div
            ref={viewRef}
            className={`xp-map-scroll${usesGraphCanvas ? ' graph-mode' : ''}${canPan ? ' pannable' : ''}${panning ? ' panning' : ''}`}
            onScroll={scrolled}
            onPointerDown={onViewPointerDown}
            onPointerMove={onViewPointerMove}
            onPointerUp={endPan}
            onPointerCancel={endPan}
            onClick={(e) => {
              if (suppressClickRef.current) return;
              if ((e.target as Element).closest('.xp-map-node')) return;
              if (chosen) setSelectedId(undefined);
            }}
          >
            <div
              className={`xp-map-stage${usesGraphCanvas && zoom !== 1 ? ' scaled' : ''}`}
              style={
                usesGraphCanvas && zoom !== 1 && natural.w > 0 && natural.h > 0
                  ? { width: `${Math.ceil(natural.w * zoom)}px`, height: `${Math.ceil(natural.h * zoom)}px` }
                  : undefined
              }
            >
              <div
                ref={canvasRef}
                className={`xp-map-canvas${usesGraphCanvas ? ' graph-mode' : ' stacked-mode'}${renderCompact ? ' compact' : ''}${semanticCompact ? ' semantic-compact' : ''}`}
                style={usesGraphCanvas && zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: '0 0' } : undefined}
              >
                {usesGraphCanvas && edgeLines.length > 0 && natural.w > 0 && natural.h > 0 && (
                  <svg
                    className="xp-map-edges"
                    width={natural.w}
                    height={natural.h}
                    viewBox={`0 0 ${natural.w} ${natural.h}`}
                    aria-hidden="true"
                  >
                    {orderedEdgeLines.map((line) => {
                      const isActive = Boolean(focusNeighborhood?.links.has(line.id));
                      const isDim = Boolean(focusNeighborhood && !isActive);
                      const fromName = projectsById.get(line.fromGroupId)?.name ?? line.fromGroupId;
                      const toName = projectsById.get(line.toGroupId)?.name ?? line.toGroupId;
                      const relLabel = c.relations[line.relation];
                      return (
                        <g
                          key={line.id}
                          className={`xp-map-edge xp-map-edge-${line.relation}${isActive ? ' active' : ''}${isDim ? ' dim' : ''}`}
                        >
                          <title>
                            {fromName} · {relLabel} · {toName}
                            {line.note ? ` — ${line.note}` : ''}
                          </title>
                          <path className="xp-map-edge-path" d={line.d} />
                          {line.arrows.map((arrow, n) => (
                            <path key={n} className="xp-map-edge-arrow" d={projectMapArrowPath(arrow)} />
                          ))}
                        </g>
                      );
                    })}
                  </svg>
                )}
                <div className="xp-map-layers">
                  {layers.map((layer, idx) => (
                    <div key={idx} className="xp-map-layer">
                      {!usesGraphCanvas && layers.length > 1 && (
                        <div className="xp-map-layer-heading">{m.layerHeading(idx, layers.length)}</div>
                      )}
                      {layer.map((p) => {
                        const isSelected = chosen === p.id;
                        const isConnected = Boolean(focusNeighborhood?.nodes.has(p.id) && !isSelected);
                        const isDim = Boolean(focusNeighborhood && !focusNeighborhood.nodes.has(p.id));
                        const pendingRelays = p.pendingRelaysIn + p.pendingRelaysOut;
                        const nodeLinks = !usesGraphCanvas ? (nodeLinksById.get(p.id) ?? []) : [];
                        return (
                          <div
                            key={p.id}
                            data-project-node={p.id}
                            role="button"
                            tabIndex={0}
                            className={`xp-map-node${isSelected ? ' selected' : ''}${isConnected ? ' connected' : ''}${isDim ? ' dim' : ''}${renderCompact ? ' compact' : ''}`}
                            aria-pressed={isSelected}
                            aria-controls={expanded && isSelected ? detailsId : undefined}
                            aria-haspopup={expanded && narrowFullscreen ? 'dialog' : undefined}
                            onClick={() => setSelectedId((cur) => (cur === p.id ? undefined : p.id))}
                            onPointerEnter={(e) => {
                              if (e.pointerType === 'mouse' && !chosen) setHoveredProjectId(p.id);
                            }}
                            onPointerLeave={(e) => {
                              if (e.pointerType === 'mouse') setHoveredProjectId((cur) => (cur === p.id ? undefined : cur));
                            }}
                            onKeyDown={(e) => {
                              if (e.target !== e.currentTarget) return;
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedId((cur) => (cur === p.id ? undefined : p.id));
                              }
                            }}
                          >
                            <div className="xp-map-node-head">
                              <span className="xp-map-node-title" title={p.name}>
                                {p.name}
                              </span>
                              {p.progress && p.progress.total > 0 && (
                                <span className="xp-badge">
                                  {p.progress.done}/{p.progress.total}
                                </span>
                              )}
                            </div>
                            {!renderCompact && p.goal && <p className="xp-map-node-goal">{p.goal}</p>}
                            {!semanticCompact && (
                              <div className="xp-badges">
                                {!renderCompact && <span className="xp-badge">{m.tasksCount(p.taskCount)}</span>}
                                {p.sharedLedgerCount > 0 && (
                                  <span className="xp-badge xp-badge-shared">{m.sharedCount(p.sharedLedgerCount)}</span>
                                )}
                                {p.pendingAdjustments > 0 && (
                                  <span className="xp-badge xp-badge-warn">{m.pendingAdjustments(p.pendingAdjustments)}</span>
                                )}
                                {pendingRelays > 0 && <span className="xp-badge xp-badge-warn">{m.pendingRelays(pendingRelays)}</span>}
                              </div>
                            )}
                            {!usesGraphCanvas && nodeLinks.length > 0 && (
                              <ul className="xp-map-node-relations" aria-label={m.linksList}>
                                {nodeLinks.map((nl) => (
                                  <li key={nl.linkId}>
                                    <button
                                      type="button"
                                      className="xp-map-node-rel-btn"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedId(nl.otherId);
                                        const targetEl = [
                                          ...(canvasRef.current?.querySelectorAll<HTMLElement>('[data-project-node]') ?? []),
                                        ].find((el) => el.dataset.projectNode === nl.otherId);
                                        if (targetEl) scrollInContainer(targetEl, { behavior: motion(), block: 'nearest' });
                                      }}
                                    >
                                      <span
                                        className={`xp-badge ${nl.relation === 'depends-on' ? 'xp-badge-depends' : nl.relation === 'peer' ? 'xp-badge-peer' : ''}`}
                                      >
                                        {nl.badge}
                                      </span>
                                      <span className="xp-map-node-rel-name">{nl.otherName}</span>
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )}
                            {!renderCompact && (
                              <div className="xp-link-footer">
                                <a
                                  className="xp-link-title small"
                                  href={`#/task/${encodeURIComponent(p.id)}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (expanded) closeFullscreen(false);
                                  }}
                                >
                                  <span>{m.openBoard}</span>
                                  <ArrowUpRightIcon size={13} />
                                </a>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
                {usesGraphCanvas && focusNeighborhood && edgeLines.length > 0 && natural.w > 0 && natural.h > 0 && (
                  <svg
                    className="xp-map-edge-labels"
                    width={natural.w}
                    height={natural.h}
                    viewBox={`0 0 ${natural.w} ${natural.h}`}
                    aria-hidden="true"
                  >
                    {orderedEdgeLines
                      .filter((line) => focusNeighborhood.links.has(line.id))
                      .map((line) => {
                        const shortLabel = m.edgeShort[line.relation];
                        const pillW = Math.max(44, [...shortLabel].reduce((w, ch) => w + (ch.charCodeAt(0) > 127 ? 12 : 7), 0) + 18);
                        return (
                          <g
                            key={line.id}
                            className={`xp-map-edge-label xp-map-edge-label-${line.relation}`}
                            transform={`translate(${line.labelX}, ${line.labelY})`}
                          >
                            <rect x={-pillW / 2} y={-11} width={pillW} height={22} rx={11} />
                            <text textAnchor="middle" dominantBaseline="central">
                              {shortLabel}
                            </text>
                          </g>
                        );
                      })}
                  </svg>
                )}
              </div>
            </div>
          </div>
          {usesGraphCanvas &&
            (['left', 'right', 'top', 'bottom'] as const).map(
              (side) => scrollEdges[side] && <span key={side} className={`xp-map-more ${side}`} aria-hidden="true" />,
            )}
        </div>
      )}
      {((usesGraphCanvas && canvasLinks.length > 0) || chosen) && (
        <div className="xp-map-legend">
          {usesGraphCanvas && (
            <ul className="xp-map-legend-items muted small">
              {canvasRelationsPresent.has('depends-on') && (
                <li>
                  <svg width="32" height="12" aria-hidden="true">
                    <path className="xp-map-sample xp-map-sample-depends" d="M2 6 H23" />
                    <path className="xp-map-sample-arrow xp-map-sample-depends" d={projectMapArrowPath({ x: 30, y: 6, dx: 1, dy: 0 })} />
                  </svg>
                  <span>{m.legendDepends}</span>
                </li>
              )}
              {canvasRelationsPresent.has('peer') && (
                <li>
                  <svg width="34" height="12" aria-hidden="true">
                    <path className="xp-map-sample xp-map-sample-peer" d="M9 6 H25" />
                    <path className="xp-map-sample-arrow xp-map-sample-peer" d={projectMapArrowPath({ x: 2, y: 6, dx: -1, dy: 0 })} />
                    <path className="xp-map-sample-arrow xp-map-sample-peer" d={projectMapArrowPath({ x: 32, y: 6, dx: 1, dy: 0 })} />
                  </svg>
                  <span>{m.legendPeer}</span>
                </li>
              )}
              {canvasRelationsPresent.has('reference') && (
                <li>
                  <svg width="32" height="12" aria-hidden="true">
                    <path className="xp-map-sample xp-map-sample-reference" d="M2 6 H23" />
                    <path className="xp-map-sample-arrow xp-map-sample-reference" d={projectMapArrowPath({ x: 30, y: 6, dx: 1, dy: 0 })} />
                  </svg>
                  <span>{m.legendReference}</span>
                </li>
              )}
            </ul>
          )}
          <div className="xp-map-legend-status">
            {chosen && projectsById.has(chosen) ? (
              <>
                <span className="small muted">{m.selectedLabel(projectsById.get(chosen)!.name)}</span>
                <button type="button" className="ghost small-button" onClick={() => setSelectedId(undefined)}>
                  {m.clearSelection}
                </button>
              </>
            ) : (
              usesGraphCanvas && <span className="small muted">{m.focusHint}</span>
            )}
          </div>
        </div>
      )}
    </>
  );

  const selectedProject = chosen ? projectsById.get(chosen) : undefined;
  const detailsContent = selectedProject && (
    <XpMapProjectDetails
      project={selectedProject}
      links={nodeLinksById.get(selectedProject.id) ?? []}
      relays={data.relays
        .filter((r) => r.fromGroupId === selectedProject.id || r.toGroupId === selectedProject.id)
        .slice(-8)
        .reverse()}
      onSelectProject={(id) => setSelectedId(id)}
      onNavigate={() => closeFullscreen(false)}
    />
  );

  return (
    <main className="xp-map-page">
      <div className="xp-map-inner" ref={wrapRef}>
        <header className="xp-map-header">
          <div>
            <h1>{m.title}</h1>
            <p className="muted small" style={{ margin: 0 }}>
              {m.subtitle}
            </p>
          </div>
          <div className="xp-section-actions">
            <div className="segmented" role="radiogroup" aria-label={m.title}>
              <button
                type="button"
                role="radio"
                aria-checked={filter === 'all'}
                className={filter === 'all' ? 'on' : ''}
                onClick={() => setFilter('all')}
              >
                {m.filterAll}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={filter === 'linked'}
                className={filter === 'linked' ? 'on' : ''}
                onClick={() => setFilter('linked')}
              >
                {m.filterLinked}
              </button>
            </div>
            {data.projects.length >= 2 && (
              <button type="button" className="primary small-button" aria-expanded={addingLink} onClick={() => setAddingLink((v) => !v)}>
                {!addingLink && <PlusIcon size={14} />} {addingLink ? c.hideLinkForm : m.linkProjects}
              </button>
            )}
          </div>
        </header>

        {error && (
          <p className="group-error" role="alert">
            {error}
          </p>
        )}

        {addingLink && data.projects.length >= 2 && (
          <form
            className="xp-link-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!fromId || !toId) return;
              void run(async () => {
                await api.createProjectLink(fromId, {
                  targetGroupId: toId,
                  relation,
                  ...(note.trim() ? { note: note.trim() } : {}),
                });
                setFromId('');
                setToId('');
                setNote('');
                setAddingLink(false);
              });
            }}
          >
            <div className="xp-form-row">
              <label className="xp-field">
                <span>{m.fromProject}</span>
                <select value={fromId} onChange={(e) => setFromId(e.target.value)} disabled={busy} required>
                  <option value="">{c.targetPlaceholder}</option>
                  {data.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="xp-field">
                <span>{c.relationLabel}</span>
                <select value={relation} onChange={(e) => setRelation(e.target.value as ProjectLinkRelation)} disabled={busy}>
                  {PROJECT_LINK_RELATIONS.map((rel) => (
                    <option key={rel} value={rel}>
                      {c.relations[rel]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="xp-field">
                <span>{m.toProject}</span>
                <select value={toId} onChange={(e) => setToId(e.target.value)} disabled={busy} required>
                  <option value="">{c.targetPlaceholder}</option>
                  {data.projects
                    .filter((p) => p.id !== fromId)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            <label className="xp-field">
              <span>{c.noteLabel}</span>
              <input
                type="text"
                value={note}
                maxLength={CROSS_PROJECT_LIMITS.noteChars}
                placeholder={c.notePlaceholder}
                disabled={busy}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            <div className="xp-relay-actions">
              <button type="submit" className="primary small-button" disabled={busy || !fromId || !toId || fromId === toId}>
                {c.createLink}
              </button>
            </div>
          </form>
        )}

        {data.projects.length === 0 ? (
          <p className="muted">{m.emptyProjects}</p>
        ) : (
          !expanded && (
            <section
              className="xp-map-canvas-wrap"
              aria-label={m.title}
              onPointerLeave={(e) => {
                if (e.pointerType === 'mouse') setHoveredProjectId(undefined);
              }}
            >
              {mapSurface}
            </section>
          )
        )}

        <section className="xp-section" aria-label={m.linksList}>
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>{m.linksList}</h2>
          {visibleLinks.length === 0 ? (
            <p className="muted small" style={{ margin: 0 }}>
              {m.noLinks}
            </p>
          ) : (
            <ul className="xp-map-links-list">
              {visibleLinks.map((l) => {
                const from = projectsById.get(l.fromGroupId);
                const to = projectsById.get(l.toGroupId);
                return (
                  <li
                    key={l.id}
                    className={`xp-map-link-row${hoveredLinkId === l.id ? ' hovered' : ''}`}
                    onPointerEnter={(e) => {
                      if (e.pointerType === 'mouse') setHoveredLinkId(l.id);
                    }}
                    onPointerLeave={(e) => {
                      if (e.pointerType === 'mouse') setHoveredLinkId((cur) => (cur === l.id ? undefined : cur));
                    }}
                  >
                    <div className="xp-map-link-endpoints">
                      <a href={`#/task/${encodeURIComponent(l.fromGroupId)}`}>{from?.name ?? l.fromGroupId}</a>
                      <span
                        className={`xp-badge ${l.relation === 'depends-on' ? 'xp-badge-depends' : l.relation === 'peer' ? 'xp-badge-peer' : ''}`}
                      >
                        {c.relations[l.relation]}
                      </span>
                      <a href={`#/task/${encodeURIComponent(l.toGroupId)}`}>{to?.name ?? l.toGroupId}</a>
                      {l.note && <span className="muted small">· {l.note}</span>}
                    </div>
                    <button
                      type="button"
                      className="ghost small-button"
                      disabled={busy}
                      onClick={() => {
                        if (!confirm(c.unlinkConfirm(to?.name ?? l.toGroupId))) return;
                        void run(() => api.deleteProjectLink(l.fromGroupId, l.id));
                      }}
                    >
                      <TrashIcon size={13} /> {c.unlink}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="xp-section" aria-label={m.recentRelays}>
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>{m.recentRelays}</h2>
          {relaySourceProjects.length > 0 && (
            <form
              className="xp-relay-composer"
              onSubmit={(e) => {
                e.preventDefault();
                if (!relayFromId || !relayToId || !relayText.trim()) return;
                void run(async () => {
                  await api.sendProjectRelay(relayFromId, {
                    targetGroupId: relayToId,
                    intent: relayIntent,
                    text: relayText.trim(),
                  });
                  setRelayText('');
                });
              }}
            >
              <div className="xp-form-row">
                <label className="xp-field">
                  <span>{m.fromProject}</span>
                  <select value={relayFromId} onChange={(e) => setRelayFromId(e.target.value)} disabled={busy}>
                    {relaySourceProjects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="xp-field">
                  <span>{m.toProject}</span>
                  <select value={relayToId} onChange={(e) => setRelayToId(e.target.value)} disabled={busy}>
                    {relayTargetProjects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="xp-field">
                  <span>{c.relayIntentLabel}</span>
                  <select value={relayIntent} onChange={(e) => setRelayIntent(e.target.value as CrossProjectIntent)} disabled={busy}>
                    {CROSS_PROJECT_INTENTS.map((intent) => (
                      <option key={intent} value={intent}>
                        {c.intents[intent]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="xp-field">
                <span>{c.relayTextLabel}</span>
                <textarea
                  value={relayText}
                  maxLength={CROSS_PROJECT_LIMITS.messageChars}
                  placeholder={c.relayPlaceholder}
                  disabled={busy}
                  onChange={(e) => setRelayText(e.target.value)}
                />
              </label>
              <div className="xp-relay-actions">
                <button type="submit" className="primary small-button" disabled={busy || !relayFromId || !relayToId || !relayText.trim()}>
                  {c.relaySend}
                </button>
              </div>
            </form>
          )}
          <CrossProjectRelayList
            relays={visibleRelays}
            busy={busy}
            linkEndpoints
            onApprove={(r) => void run(() => api.approveProjectRelay(r.fromGroupId, r.id))}
            onRetry={(r) => void run(() => api.retryProjectRelay(r.fromGroupId, r.id))}
            onDismiss={(r) => void run(() => api.dismissProjectRelay(r.fromGroupId, r.id))}
          />
        </section>
      </div>

      {expanded &&
        createPortal(
          <div className="xp-map-fs-backdrop">
            <div
              ref={fsDialogRef}
              className="xp-map-fullscreen"
              role="dialog"
              aria-modal="true"
              aria-labelledby={fsHeadingId}
              tabIndex={-1}
              onPointerLeave={(e) => {
                if (e.pointerType !== 'mouse') return;
                setHoveredProjectId(undefined);
              }}
            >
              <header className="drawer-head xp-map-fs-head">
                <h2 id={fsHeadingId}>{m.title}</h2>
                <DialogClose onClick={() => closeFullscreen(true)} />
              </header>
              <div className={`xp-map-fs-body${detailsMode === 'side-by-side' ? ' with-aside' : ''}`}>
                <div className="xp-map-fs-main">{mapSurface}</div>
                {detailsMode === 'side-by-side' && (
                  <aside id={detailsId} className="xp-map-fs-aside" aria-label={m.detailsTitle}>
                    <header className="drawer-head xp-map-details-head">
                      <h3>{m.detailsTitle}</h3>
                      <DialogClose onClick={() => closeDetails(true)} />
                    </header>
                    <div className="xp-map-details-body">{detailsContent}</div>
                  </aside>
                )}
              </div>
              {detailsMode === 'modal-sheet' && (
                <XpMapDetailsSheet id={detailsId} title={m.detailsTitle} onClose={() => closeDetails(true)}>
                  {detailsContent}
                </XpMapDetailsSheet>
              )}
            </div>
          </div>,
          document.body,
        )}
    </main>
  );
}

function XpMapDetailsSheet({ id, title, onClose, children }: { id: string; title: string; onClose: () => void; children: ReactNode }) {
  const headingId = useId();
  const sheetRef = useRef<HTMLElement>(null);
  const noAutoRestore = useRef(false);
  useDialog(sheetRef, onClose, true, noAutoRestore);

  return createPortal(
    <div className="drawer-scrim xp-map-sheet-scrim" onClick={onClose}>
      <aside
        ref={sheetRef}
        id={id}
        className="drawer xp-map-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head xp-map-details-head">
          <h2 id={headingId}>{title}</h2>
          <DialogClose onClick={onClose} />
        </header>
        <div className="xp-map-details-body">{children}</div>
      </aside>
    </div>,
    document.body,
  );
}

function XpMapProjectDetails({
  project,
  links,
  relays,
  onSelectProject,
  onNavigate,
}: {
  project: ProjectsMapNode;
  links: readonly { linkId: string; otherId: string; otherName: string; badge: string; relation: ProjectLinkRelation; note?: string }[];
  relays: readonly CrossProjectRelay[];
  onSelectProject: (id: string) => void;
  onNavigate: () => void;
}) {
  const { t } = useI18n();
  const c = t.taskGroup.crossProject;
  const m = c.map;
  const pendingRelays = project.pendingRelaysIn + project.pendingRelaysOut;

  return (
    <div className="xp-map-details-content">
      <div className="xp-map-details-summary">
        <div className="xp-map-node-head">
          <strong style={{ fontSize: '1.02rem' }}>{project.name}</strong>
          {project.progress && project.progress.total > 0 && (
            <span className="xp-badge">
              {project.progress.done}/{project.progress.total}
            </span>
          )}
        </div>
        {project.goal && <p className="xp-link-goal">{project.goal}</p>}
        <div className="xp-badges">
          <span className="xp-badge">{m.tasksCount(project.taskCount)}</span>
          {project.sharedLedgerCount > 0 && <span className="xp-badge xp-badge-shared">{m.sharedCount(project.sharedLedgerCount)}</span>}
          {project.pendingAdjustments > 0 && (
            <span className="xp-badge xp-badge-warn">{m.pendingAdjustments(project.pendingAdjustments)}</span>
          )}
          {pendingRelays > 0 && <span className="xp-badge xp-badge-warn">{m.pendingRelays(pendingRelays)}</span>}
        </div>
        <div className="xp-relay-actions">
          <a className="primary small-button xp-details-board-link" href={`#/task/${encodeURIComponent(project.id)}`} onClick={onNavigate}>
            <span>{m.openBoard}</span>
            <ArrowUpRightIcon size={14} />
          </a>
        </div>
      </div>

      <div className="xp-map-details-section">
        <h4>{m.linksList}</h4>
        {links.length === 0 ? (
          <p className="muted small" style={{ margin: 0 }}>
            {m.noLinks}
          </p>
        ) : (
          <ul className="xp-map-details-links">
            {links.map((nl) => (
              <li key={nl.linkId}>
                <button type="button" className="xp-map-node-rel-btn" onClick={() => onSelectProject(nl.otherId)}>
                  <span
                    className={`xp-badge ${nl.relation === 'depends-on' ? 'xp-badge-depends' : nl.relation === 'peer' ? 'xp-badge-peer' : ''}`}
                  >
                    {nl.badge}
                  </span>
                  <span className="xp-map-node-rel-name">{nl.otherName}</span>
                  {nl.note && <span className="muted small">· {nl.note}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="xp-map-details-section">
        <h4>{m.recentRelays}</h4>
        {relays.length === 0 ? (
          <p className="muted small" style={{ margin: 0 }}>
            {m.noRelaysForProject}
          </p>
        ) : (
          <ul className="xp-map-details-relays">
            {relays.map((r) => (
              <li key={r.id} className="xp-map-details-relay-card">
                <div className="xp-relay-head">
                  <span className="xp-relay-route small">
                    {r.fromGroupName} → {r.toGroupName}
                  </span>
                  <span className="xp-badge">{c.statuses[r.status]}</span>
                </div>
                <p className="small" style={{ margin: 0, lineHeight: 1.45 }}>
                  {r.text}
                </p>
                {r.status === 'proposed' && (
                  <div className="xp-relay-actions">
                    <a className="ghost small-button" href={`#/task/${encodeURIComponent(r.toGroupId)}/adjustments`} onClick={onNavigate}>
                      {c.viewTargetAdjustments}
                    </a>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
