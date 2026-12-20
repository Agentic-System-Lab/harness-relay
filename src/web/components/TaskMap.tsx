import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { dependsGraph } from '../../shared/taskDepends';
import { TASK_CARD_STATUSES, type ConversationSummary, type TaskBoard, type TaskCardStatus } from '../../shared/types';
import { useI18n } from '../i18n';
import { scrollInContainer } from '../scroll';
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
import { ClockIcon, MailIcon, ShareIcon } from './icons';
import { LogoSpinner } from './Logo';
import { MemberDots } from './MemberDots';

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
  renderTask: (conv: ConversationSummary) => ReactNode;
}

/**
 * The project board's tasks as a map of how they work together (design 10.8, `src/web/taskMap.ts`): the tasks
 * that sent, wrote for or are depended on by others to the left of those they reached, a line between each two,
 * its arrows into the task that received (or waits), thicker the more went between them, dotted while one only
 * depends on the other. In columns on every screen: what does not fit its box (as wide as the page, at most
 * `--task-map-height` high) scrolls inside it, the page never sideways, and a side past which there is more fades
 * out. Selecting a task (or pointing at it with a mouse) shows its own lines, and below the map its row as the list
 * has it (its actions there too), what it depends on and what depends on it, and what went each way, each other
 * task selectable from there; the tasks with no line are listed apart.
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
  const focus = hovered && byId.has(hovered) ? hovered : chosen;
  const near = focus ? new Set([focus, ...relations.flatMap((r) => (r.from === focus ? [r.to] : r.to === focus ? [r.from] : []))]) : null;

  const view = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLElement>(null);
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

  // Once a task is selected, the map's box shows it whole; then the details below the map go to its row's title,
  // when chosen from the details themselves (the list there changes under the focus), or bring that row into view,
  // when it was tapped on the map ('show'). A mouse's or a key's click leaves the page where it is ('stay'): the
  // task stays under the pointer, which would otherwise point at another as the page moved and show that one's lines.
  const after = useRef<'focus' | 'show' | 'stay' | null>(null);
  const select = (id: string | null, then: 'focus' | 'show' | 'stay' | null = null) => {
    after.current = id ? then : null;
    setSelected(id);
  };
  useEffect(() => {
    const then = after.current;
    after.current = null;
    if (!then || !chosen) return;
    const task = [...(view.current?.querySelectorAll<HTMLElement>('[data-task]') ?? [])].find((node) => node.dataset.task === chosen);
    if (task) reveal(task);
    const el = details.current;
    if (!el) return;
    if (then === 'focus') el.querySelector<HTMLElement>('.task-thread-title')?.focus();
    else if (then === 'show') scrollInContainer(el.querySelector('.task-thread') ?? el, { block: 'nearest', behavior: motion() });
  }, [chosen]);
  // Whether the press that ends in a click was a finger's (or a pen's), not a mouse's; a key's click has none.
  const tapped = useRef(false);
  // Where a mouse's click on a task was: until the mouse itself moves from there, the pointer still points at that
  // task, though the box may scroll another under it (a task near its top or bottom moves past the gap to the next).
  const still = useRef<{ x: number; y: number } | null>(null);
  const hover = (id: string | null) => !still.current && setHovered(id);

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
        aria-controls={detailsId}
        onPointerDown={(e) => (tapped.current = e.pointerType !== 'mouse')}
        onClick={(e) => {
          const tap = e.detail > 0 && tapped.current;
          tapped.current = false;
          // A mouse's click: the task under the pointer is the clicked one, until the mouse moves.
          if (e.detail > 0 && !tap) {
            still.current = { x: e.clientX, y: e.clientY };
            setHovered(id);
          }
          select(on ? null : id, tap ? 'show' : 'stay');
        }}
        // Reached by the keyboard: into the box's sight, where a browser leaves a task partly past its side; a frame
        // later, once the browser's own scrolling for the focus (WebKit's stops a smooth scroll begun before it) is
        // done. Not on a press's focus, which would move the task from under the pointer before its click
        // (selecting it shows it).
        onFocus={(e) => {
          const task = e.currentTarget;
          if (task.matches(':focus-visible')) requestAnimationFrame(() => reveal(task));
        }}
        onPointerEnter={(e) => e.pointerType === 'mouse' && hover(id)}
        onPointerLeave={(e) => e.pointerType === 'mouse' && hover(null)}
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
      className="task-map-wrap"
      onPointerMove={(e) => {
        const at = still.current;
        if (!at || e.pointerType !== 'mouse' || (e.clientX === at.x && e.clientY === at.y)) return;
        still.current = null;
        setHovered((e.target as Element).closest<HTMLElement>('.task-map-node')?.dataset.task ?? null);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return;
        still.current = null;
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
                // Anywhere but on a task: the gaps between tasks and around them, where the pointer points at no task
                // either (one held since a click may have scrolled away from under it).
                if ((e.target as Element).closest('.task-map-node')) return;
                still.current = null;
                setHovered(null);
                select(null);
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
      <section ref={details} id={detailsId} className="task-map-details" aria-label={chosen ? byId.get(chosen)?.title : undefined}>
        {chosen ? (
          <Details
            row={renderTask(byId.get(chosen)!)}
            // Only the tasks the page has (one the board names may be gone from the list a moment).
            dependsOn={(board.threads.find((th) => th.id === chosen)?.dependsOn ?? []).filter((id) => byId.has(id))}
            neededBy={board.threads.filter((th) => th.dependsOn?.includes(chosen) && byId.has(th.id)).map((th) => th.id)}
            relations={relationsOf(chosen, relations)}
            titleOf={(id) => byId.get(id)?.title ?? ''}
            onSelect={(id) => select(id, 'focus')}
          />
        ) : (
          <p className="muted small">{k.pick}</p>
        )}
      </section>
    </div>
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
      {titleOf(id)}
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
