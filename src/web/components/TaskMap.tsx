import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { dependsGraph } from '../../shared/taskDepends';
import { TASK_CARD_STATUSES, type ConversationSummary, type TaskBoard, type TaskCardStatus } from '../../shared/types';
import { useI18n } from '../i18n';
import { boardProgress, cardsByThread, previewCardCount, taskDecision, taskFinished } from '../taskGroups';
import {
  hasUnshared,
  MAP_SIZES,
  arrowPath,
  isWaypoint,
  mapLines,
  moreToSee,
  relationsOf,
  scrollToShow,
  taskMapLayout,
  taskRelations,
  type Box,
  type MapLine,
  type MoreToSee,
  type TaskRelation,
} from '../taskMap';
import { convStatus, relativeTime, statusLabel } from '../util';
import { DialogClose } from './DialogShell';
import { ArrowUpRightIcon, ClockIcon, MailIcon, ShareIcon } from './icons';
import { LogoSpinner } from './Logo';
import { MemberDots } from './MemberDots';
import { useDialog } from './useDialog';

/** Segment order in a task node's micro progress bar: completed first, then active, blocked, and remaining. */
const BAR_STATUSES: readonly TaskCardStatus[] = ['done', 'doing', 'blocked', 'todo'];

/** Maximum number of assigned cards shown inline inside a map node before collapsing the rest. */
const MAP_NODE_MAX_CARDS = 3;

/** A map that fits its box: no side fades, and no scroll bar. */
const NOTHING_MORE = { left: false, right: false, top: false, bottom: false, barX: 0, barY: 0 };

interface Props {
  /** The project's name, for the map's label. */
  name: string;
  /** Its tasks (the project's chats), the oldest first. */
  threads: ConversationSummary[];
  board: Pick<TaskBoard, 'links' | 'cards' | 'threads' | 'waiting'>;
  seen: Record<string, number>;
  /** The selected task's row, as the list shows it (its actions, what it handles, what waits for it). */
  renderTask: (conv: ConversationSummary, onJumpCard: () => void) => ReactNode;
}

/**
 * The project board's tasks as a map of how they work together (design 10.8, `src/web/taskMap.ts`): the tasks
 * that sent, wrote for or are depended on by others to the left of those they reached, a line between each two,
 * its arrows into the task that received (or waits), thicker the more went between them, dotted while one only
 * depends on the other. In columns on every screen: what does not fit its box (as wide as the page, at most
 * `--task-map-height` high) scrolls inside it, the page never sideways, and a side past which there is more fades
 * out. Selecting a task highlights its lines and opens its details in a right-side drawer on desktop/tablet or a
 * bottom-up sheet on phones (matching the onboarding tour): its row as the list has it (its actions there too),
 * what it depends on and what depends on it, and what went each way, each other task selectable from there; the
 * tasks with no line are listed apart.
 */
export function TaskMap({ name, threads, board, seen, renderTask }: Props) {
  const { t } = useI18n();
  const k = t.taskGroup.map;
  const detailsId = useId();
  const graph = useMemo(() => dependsGraph(board.threads), [board.threads]);
  const relations = useMemo(() => taskRelations(threads, board.links, board.cards, graph), [threads, board.links, board.cards, graph]);
  const layout = useMemo(
    () =>
      taskMapLayout(
        threads.map((c) => c.id),
        relations,
      ),
    [threads, relations],
  );
  const byId = new Map(threads.map((c) => [c.id, c]));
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
  /** Cards assigned to each task, prioritized so blocked and in-progress cards surface first. */
  const assignedCards = useMemo(() => cardsByThread(board.cards), [board.cards]);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  // A task that left the project (or was deleted) is no longer selected.
  const chosen = selected && byId.has(selected) ? selected : null;
  useEffect(() => {
    if (selected && !chosen) setSelected(null);
  }, [selected, chosen]);
  // While the details drawer is open, the selected task always drives the map highlight behind the scrim.
  const focus = chosen ?? (hovered && byId.has(hovered) ? hovered : null);
  const near = focus ? new Set([focus, ...relations.flatMap((r) => (r.from === focus ? [r.to] : r.to === focus ? [r.from] : []))]) : null;

  const wrap = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const drawerBody = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => layout.layers.flat().filter((id) => !isWaypoint(id)), [layout]);

  // The sides of the map's box past which there is more, and the room its scroll bars take (where they take any),
  // which the fades leave alone: again whenever it scrolls or changes size.
  const [edges, setEdges] = useState<MoreToSee & { barX: number; barY: number }>(NOTHING_MORE);
  const scrolled = () => {
    const el = view.current;
    if (!el) return;
    const next = { ...moreToSee(el), barX: el.offsetHeight - el.clientHeight, barY: el.offsetWidth - el.clientWidth };
    setEdges((was) => (Object.entries(next).every(([key, value]) => was[key as keyof typeof was] === value) ? was : next));
  };

  // The lines, from where the page put the tasks: measured again after each render and whenever the map's size changes.
  const [drawn, setDrawn] = useState<{ lines: MapLine[] }>({ lines: [] });
  const measure = useRef(() => {});
  measure.current = () => {
    scrolled();
    const el = canvas.current;
    if (!el) return;
    const origin = el.getBoundingClientRect();
    const boxes = new Map<string, Box>();
    for (const node of el.querySelectorAll<HTMLElement>('[data-task]')) {
      const r = node.getBoundingClientRect();
      boxes.set(node.dataset.task!, {
        left: r.left - origin.left,
        top: r.top - origin.top,
        right: r.right - origin.left,
        bottom: r.bottom - origin.top,
      });
    }
    const next = { lines: mapLines(boxes, layout.edges) };
    setDrawn((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
  };
  useLayoutEffect(() => measure.current());
  const linked = rows.length > 0;
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const sizes = new ResizeObserver(() => measure.current());
    sizes.observe(el);
    if (view.current) sizes.observe(view.current);
    for (const node of el.querySelectorAll('[data-task]')) sizes.observe(node);
    return () => sizes.disconnect();
  }, [linked, rows.join(' ')]);

  // The map's own box scrolled to show a task whole, clear of its sides' fades: only that box, never the page.
  const motion = (): ScrollBehavior => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
  const reveal = (task: HTMLElement) => {
    const box = view.current;
    // A task in the box: not one of those with no line, listed below it.
    if (!box?.contains(task)) return;
    const [r, o] = [task.getBoundingClientRect(), box.getBoundingClientRect()];
    const [x, y] = [box.scrollLeft - o.left - box.clientLeft, box.scrollTop - o.top - box.clientTop];
    const to = scrollToShow(box, { left: r.left + x, top: r.top + y, right: r.right + x, bottom: r.bottom + y });
    // Not for less than a pixel, which a screen of fractional pixels can leave.
    if (Math.abs(to.left - box.scrollLeft) > 1 || Math.abs(to.top - box.scrollTop) > 1) box.scrollTo({ ...to, behavior: motion() });
  };

  // Once a task is selected, the map's box shows it whole and the drawer's body starts at the top;
  // when another task is chosen from inside the drawer ('focus'), focus moves to its row's title link.
  const after = useRef<'focus' | 'open' | null>(null);
  const restoringFocus = useRef(false);
  const select = useCallback((id: string | null, then: 'focus' | 'open' | null = null) => {
    after.current = id ? then : null;
    setHovered(null);
    setSelected(id);
  }, []);
  const closeDrawer = useCallback(
    (restoreFocus = true) => {
      const returnTo = chosen;
      after.current = null;
      setHovered(null);
      setSelected(null);
      if (restoreFocus && returnTo) {
        const node = [...(wrap.current?.querySelectorAll<HTMLElement>('[data-task]') ?? [])].find((el) => el.dataset.task === returnTo);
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
    [chosen],
  );
  useEffect(() => {
    const then = after.current;
    after.current = null;
    if (!chosen) return;
    const task = [...(view.current?.querySelectorAll<HTMLElement>('[data-task]') ?? [])].find((node) => node.dataset.task === chosen);
    if (task) reveal(task);
    if (drawerBody.current) drawerBody.current.scrollTop = 0;
    if (then === 'focus') drawer.current?.querySelector<HTMLElement>('.task-thread-title')?.focus({ preventScroll: true });
  }, [chosen]);

  const node = (id: string) => {
    const conv = byId.get(id)!;
    const status = convStatus(conv, seen[id]);
    const on = chosen === id;
    const waiting = board.waiting[id] ?? 0;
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
    return (
      <button
        key={id}
        type="button"
        data-task={id}
        className={`task-map-node${on ? ' selected' : ''}${near && !near.has(id) ? ' dim' : ''}`}
        aria-pressed={on}
        aria-haspopup="dialog"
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
          </span>
        )}
      </button>
    );
  };

  const lineClass = (line: MapLine) => {
    const on = focus && (line.from === focus || line.to === focus);
    return `task-map-line w${line.weight}${line.dashed ? ' dashed' : ''}${line.dotted ? ' dotted' : ''}${focus ? (on ? ' on' : ' off') : ''}`;
  };
  // The selected task's lines over the others.
  const lines = [...drawn.lines].sort((a, b) => Number(lineClass(a).endsWith(' on')) - Number(lineClass(b).endsWith(' on')));

  return (
    <div
      ref={wrap}
      className="task-map-wrap"
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return;
        setHovered(null);
      }}
    >
      {linked ? (
        <div
          className="task-map-frame"
          style={
            {
              '--task-map-fade': `${MAP_SIZES.fade}px`,
              '--task-map-bar-x': `${edges.barX}px`,
              '--task-map-bar-y': `${edges.barY}px`,
            } as CSSProperties
          }
        >
          <div ref={view} className="task-map-view" onScroll={scrolled}>
            <div
              ref={canvas}
              role="group"
              aria-label={k.label(name)}
              className="task-map"
              style={{ gridTemplateColumns: `repeat(${layout.layers.length}, minmax(${MAP_SIZES.column}px, ${MAP_SIZES.maxColumn}px))` }}
              onClick={(e) => {
                // Anywhere but on a task: clear hover and any selection.
                if ((e.target as Element).closest('.task-map-node')) return;
                setHovered(null);
                if (chosen) closeDrawer(false);
              }}
            >
              {/* As large as the map, by its style: never measured from the map, which it would keep as wide as it was. */}
              <svg className="task-map-lines" aria-hidden="true">
                {lines.map((line) => (
                  <g key={`${line.from}>${line.to}`} className={lineClass(line)}>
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
          {(['left', 'right', 'top', 'bottom'] as const).map(
            (side) => edges[side] && <span key={side} className={`task-map-more ${side}`} aria-hidden="true" />,
          )}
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
      {chosen && (
        <TaskMapDetailsDrawer id={detailsId} drawerRef={drawer} bodyRef={drawerBody} onClose={() => closeDrawer(true)}>
          <Details
            row={renderTask(byId.get(chosen)!, () => closeDrawer(false))}
            // Only the tasks the page has (one the board names may be gone from the list a moment).
            dependsOn={(board.threads.find((th) => th.id === chosen)?.dependsOn ?? []).filter((id) => byId.has(id))}
            neededBy={board.threads.filter((th) => th.dependsOn?.includes(chosen) && byId.has(th.id)).map((th) => th.id)}
            relations={relationsOf(chosen, relations)}
            titleOf={(id) => byId.get(id)?.title ?? ''}
            onSelect={(id) => select(id, 'focus')}
          />
        </TaskMapDetailsDrawer>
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
}: {
  row: ReactNode;
  dependsOn: readonly string[];
  neededBy: readonly string[];
  relations: { sends: TaskRelation[]; receives: TaskRelation[] };
  titleOf: (id: string) => string;
  onSelect: (id: string) => void;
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
      {tasks(k.dependsOn, dependsOn)}
      {tasks(k.neededBy, neededBy)}
      {went(k.sends, relations.sends, true)}
      {went(k.receives, relations.receives, false)}
      {nothing && <p className="muted small">{k.none}</p>}
    </>
  );
}
