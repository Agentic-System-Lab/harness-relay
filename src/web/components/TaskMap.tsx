import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ConversationSummary, TaskBoard } from '../../shared/types';
import { useI18n } from '../i18n';
import { hashFor } from '../route';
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
import { LogoSpinner } from './Logo';
import { MemberDots } from './MemberDots';

interface Props {
  /** The project's name, for the map's label. */
  name: string;
  /** Its tasks (the project's chats), the oldest first. */
  threads: ConversationSummary[];
  board: Pick<TaskBoard, 'links' | 'cards' | 'threads' | 'waiting'>;
  seen: Record<string, number>;
}

/**
 * The project board's tasks as a map of how they reach each other (design 10.8, `src/web/taskMap.ts`): the tasks
 * that sent or wrote for others to the left of those they reached, a line between each two that did, its arrows
 * into the task that received, thicker the more went between them. Where its columns do not fit, one column with
 * the lines beside it. Selecting a task (or pointing at it with a mouse) shows its own lines, and below the map
 * what went each way, each other task selectable from there too; the tasks that reached none are listed apart.
 */
export function TaskMap({ name, threads, board, seen }: Props) {
  const { t } = useI18n();
  const k = t.taskGroup.map;
  const detailsId = useId();
  const relations = taskRelations(threads, board.links, board.cards);
  const order = threads.map((c) => c.id);
  const layout = taskMapLayout(order, relations);
  const byId = new Map(threads.map((c) => [c.id, c]));
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  // A task that left the project (or was deleted) is no longer selected.
  const chosen = selected && byId.has(selected) ? selected : null;
  const focus = hovered && byId.has(hovered) ? hovered : chosen;
  const near = focus ? new Set([focus, ...relations.flatMap((r) => (r.from === focus ? [r.to] : r.to === focus ? [r.from] : []))]) : null;

  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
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
  const rows = layout.layers.flat().filter((id) => !isWaypoint(id));
  const lanes = stackLanes(rows, layout.edges);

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

  const node = (id: string) => {
    const conv = byId.get(id)!;
    const status = convStatus(conv, seen[id]);
    const on = chosen === id;
    return (
      <button
        key={id}
        type="button"
        data-task={id}
        className={`task-map-node${on ? ' selected' : ''}${near && !near.has(id) ? ' dim' : ''}`}
        aria-pressed={on}
        aria-controls={detailsId}
        onClick={() => setSelected(on ? null : id)}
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
        </span>
      </button>
    );
  };

  const lineClass = (line: MapLine) => {
    const on = focus && (line.from === focus || line.to === focus);
    return `task-map-line w${line.weight}${line.dashed ? ' dashed' : ''}${focus ? (on ? ' on' : ' off') : ''}`;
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
            if (e.target === e.currentTarget) setSelected(null);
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
        </ul>
      )}
      {layout.unlinked.length > 0 && (
        <div className="task-map-unlinked">
          {linked && <h3 className="task-map-subhead">{k.unlinked}</h3>}
          <div className="task-map-loose">{layout.unlinked.map(node)}</div>
        </div>
      )}
      <Details
        id={detailsId}
        conv={chosen ? byId.get(chosen) : undefined}
        purpose={chosen ? (board.threads.find((th) => th.id === chosen)?.purpose ?? byId.get(chosen)?.taskPurpose) : undefined}
        waiting={chosen ? (board.waiting[chosen] ?? 0) : 0}
        relations={chosen ? relationsOf(chosen, relations) : undefined}
        titleOf={(id) => byId.get(id)?.title ?? ''}
        onSelect={setSelected}
      />
    </div>
  );
}

/** What went between the selected task and the others, each one selectable; or how to select one. */
function Details({
  id,
  conv,
  purpose,
  waiting,
  relations,
  titleOf,
  onSelect,
}: {
  id: string;
  conv: ConversationSummary | undefined;
  purpose: string | undefined;
  waiting: number;
  relations: { sends: TaskRelation[]; receives: TaskRelation[] } | undefined;
  titleOf: (id: string) => string;
  onSelect: (id: string) => void;
}) {
  const { t } = useI18n();
  const k = t.taskGroup.map;
  const what = (r: TaskRelation, out: boolean) =>
    [
      ...(r.messages ? [k.messages(r.messages)] : []),
      ...(r.cards ? [k.cards(r.cards)] : []),
      ...(r.branch ? [out ? k.branchedTo : k.branchedFrom] : []),
    ].join(k.and);
  const list = (heading: string, items: TaskRelation[], out: boolean) =>
    items.length > 0 && (
      <div className="task-map-relations">
        <h4>{heading}</h4>
        <ul>
          {items.map((r) => {
            const other = out ? r.to : r.from;
            return (
              <li key={other}>
                <button type="button" className="task-map-goto" onClick={() => onSelect(other)}>
                  {titleOf(other)}
                </button>
                <span className="muted small">
                  {what(r, out)} · <time dateTime={new Date(r.last).toISOString()}>{relativeTime(r.last, t)}</time>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    );
  return (
    <section id={id} className="task-map-details" aria-live="polite">
      {conv && relations ? (
        <>
          <div className="task-map-details-head">
            <h3>{conv.title}</h3>
            <a className="ghost small-button task-map-open" href={hashFor({ page: 'chat', id: conv.id })}>
              {k.open}
            </a>
          </div>
          {purpose && <p className="task-map-purpose">{purpose}</p>}
          {waiting > 0 && <p className="task-waiting-count small">{t.taskGroup.waiting(waiting)}</p>}
          {list(k.sends, relations.sends, true)}
          {list(k.receives, relations.receives, false)}
          {!relations.sends.length && !relations.receives.length && <p className="muted small">{k.none}</p>}
        </>
      ) : (
        <p className="muted small">{k.pick}</p>
      )}
    </section>
  );
}
