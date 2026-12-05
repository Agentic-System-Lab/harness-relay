import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { dependsGraph } from '../../shared/taskDepends';
import type { ConversationSummary, TaskBoard } from '../../shared/types';
import { useI18n } from '../i18n';
import {
  MAP_SIZES,
  arrowPath,
  isWaypoint,
  mapColumnsFit,
  mapLines,
  relationsOf,
  stackGutter,
  stackLanes,
  taskMapLayout,
  taskRelations,
  type Box,
  type MapLine,
  type TaskRelation,
} from '../taskMap';
import { convStatus, relativeTime } from '../util';
import { MailIcon, ShareIcon } from './icons';
import { LogoSpinner } from './Logo';
import { MemberDots } from './MemberDots';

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
 * depends on the other. Where its columns do not fit, one column with the lines beside it. Selecting a task (or
 * pointing at it with a mouse) shows its own lines, and below the map its row as the list has it (its actions
 * there too), what it depends on and what depends on it, and what went each way, each other task selectable
 * from there; the tasks with no line are listed apart.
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
  const unshared = useMemo(() => new Set(board.threads.filter((th) => th.folder && th.unshared).map((th) => th.id)), [board.threads]);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  // A task that left the project (or was deleted) is no longer selected.
  const chosen = selected && byId.has(selected) ? selected : null;
  const focus = hovered && byId.has(hovered) ? hovered : chosen;
  const near = focus ? new Set([focus, ...relations.flatMap((r) => (r.from === focus ? [r.to] : r.to === focus ? [r.from] : []))]) : null;

  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(el);
    return () => sizes.disconnect();
  }, []);
  const mode = width > 0 && mapColumnsFit(width, layout.layers.length) ? 'columns' : 'stack';
  const rows = useMemo(() => layout.layers.flat().filter((id) => !isWaypoint(id)), [layout]);
  const lanes = useMemo(() => stackLanes(rows, layout.edges), [rows, layout]);

  // The lines, from where the page put the tasks: measured again after each render and whenever the map's size changes.
  const [drawn, setDrawn] = useState<{ lines: MapLine[] }>({ lines: [] });
  const measure = useRef(() => {});
  measure.current = () => {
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
    const next = { lines: mapLines(mode, boxes, layout.edges, lanes.lanes, lanes.count) };
    setDrawn((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
  };
  useLayoutEffect(() => measure.current());
  const linked = rows.length > 0;
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const sizes = new ResizeObserver(() => measure.current());
    sizes.observe(el);
    for (const node of el.querySelectorAll('[data-task]')) sizes.observe(node);
    return () => sizes.disconnect();
  }, [linked, rows.join(' ')]);

  // Where the details go once a task is selected: to its row's title, when chosen from the details themselves
  // (the list there changes under the focus); into view in one column, where they are below the whole map.
  const after = useRef<'focus' | 'show' | null>(null);
  const select = (id: string | null, then: 'focus' | 'show' | null = null) => {
    after.current = id ? then : null;
    setSelected(id);
  };
  useEffect(() => {
    const el = details.current;
    const then = after.current;
    after.current = null;
    if (!el || !then) return;
    if (then === 'focus') el.querySelector<HTMLElement>('.task-thread-title')?.focus();
    else {
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
    }
  }, [chosen]);

  const node = (id: string) => {
    const conv = byId.get(id)!;
    const status = convStatus(conv, seen[id]);
    const on = chosen === id;
    const waiting = board.waiting[id] ?? 0;
    return (
      <button
        key={id}
        type="button"
        data-task={id}
        className={`task-map-node${on ? ' selected' : ''}${near && !near.has(id) ? ' dim' : ''}`}
        aria-pressed={on}
        aria-controls={detailsId}
        onClick={() => select(on ? null : id, mode === 'stack' ? 'show' : null)}
        onPointerEnter={(e) => e.pointerType === 'mouse' && setHovered(id)}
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
          {status && <span className={`conv-status ${status}`}>{t.sidebar.status[status]}</span>}
          {waiting > 0 && (
            <span className="task-map-waiting" title={t.taskGroup.waiting(waiting)}>
              <MailIcon size={12} />
              <span aria-hidden>{waiting}</span>
              <span className="visually-hidden">{t.taskGroup.waiting(waiting)}</span>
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
    <div ref={wrap} className="task-map-wrap">
      {linked ? (
        <div
          ref={canvas}
          role="group"
          aria-label={k.label(name)}
          className={`task-map ${mode}`}
          style={
            mode === 'columns'
              ? { gridTemplateColumns: `repeat(${layout.layers.length}, minmax(0, ${MAP_SIZES.maxColumn}px))` }
              : { paddingLeft: stackGutter(lanes.count) }
          }
          onClick={(e) => {
            // Anywhere but on a task: the gaps between tasks and around them.
            if (!(e.target as Element).closest('.task-map-node')) select(null);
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
              {layer.map((id) =>
                isWaypoint(id) ? mode === 'columns' && <span key={id} data-task={id} className="task-map-waypoint" /> : node(id),
              )}
            </div>
          ))}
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
