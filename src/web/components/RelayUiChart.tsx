import { useMemo, useState } from 'react';
import type { UiChartSeries, UiComponent } from '../../shared/types';
import { evalSeriesExpr, type ExprValue } from '../../shared/uiExpr';
import { useT } from '../i18n';

type ChartComponent = Extract<UiComponent, { type: 'chart' }>;

/** Chart palette kept distinct from agent provider colors unless explicitly specified. */
const PALETTE = ['var(--info)', 'var(--ok)', 'var(--conflict)', 'var(--muted)', '#0891b2', '#db2777', '#65a30d', '#ea580c'];

function colorOf(s: UiChartSeries, idx: number): string {
  // Only allow safe hex/CSS color values; ignore arbitrary strings.
  if (s.color && /^(#[0-9a-f]{3,8}|var\(--[a-z0-9-]+\))$/i.test(s.color.trim())) return s.color.trim();
  return PALETTE[idx % PALETTE.length]!;
}

function fmtNum(v: number, unit?: string): string {
  const n = Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return unit ? `${n} ${unit}` : n;
}

/** Zero-dependency interactive SVG chart (`bar`, `line`, `area`, `pie`, `donut`) with legend and table toggles. */
export function RelayUiChart({ component, env }: { component: ChartComponent; env: ReadonlyMap<string, ExprValue> }) {
  const t = useT();
  const g = t.generativeUi;
  const [hidden, setHidden] = useState<Set<number>>(() => new Set());
  const [tableView, setTableView] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const resolved = useMemo(() => {
    if (component.seriesExpr) return evalSeriesExpr(component.seriesExpr, env);
    if (component.labels?.length && component.series?.length) return { labels: component.labels, series: component.series };
    return undefined;
  }, [component, env]);

  if (!resolved || !resolved.labels.length || !resolved.series.length) return null;
  const { labels, series } = resolved;
  const visible = series.map((s, i) => ({ s, i })).filter(({ i }) => !hidden.has(i));
  const toggleSeries = (idx: number) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else if (next.size < series.length - 1) next.add(idx);
      return next;
    });

  const height = component.height ?? 210;

  return (
    <div className="ui-chart">
      <div className="ui-chart-head">
        {component.title ? <strong>{component.title}</strong> : <span />}
        <div className="ui-card-tools">
          {series.length > 1 && component.kind !== 'pie' && component.kind !== 'donut' && (
            <div className="ui-chart-legend">
              {series.map((s, i) => (
                <button
                  key={`${s.name}-${i}`}
                  type="button"
                  className={`ui-chart-legend-btn${hidden.has(i) ? ' off' : ''}`}
                  aria-pressed={!hidden.has(i)}
                  onClick={() => toggleSeries(i)}
                >
                  <span className="ui-chart-dot" style={{ background: colorOf(s, i) }} />
                  {s.name}
                </button>
              ))}
            </div>
          )}
          <button type="button" className="ghost small-button" onClick={() => setTableView((v) => !v)}>
            {tableView ? g.showChart : g.showDataTable}
          </button>
        </div>
      </div>

      {tableView ? (
        <div className="ui-table-scroll">
          <table className="ui-table">
            <thead>
              <tr>
                <th>{g.labelCol}</th>
                {series.map((s, i) => (
                  <th key={`${s.name}-${i}`} className="align-right">
                    {s.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {labels.map((lbl, rIdx) => (
                <tr key={`${lbl}-${rIdx}`}>
                  <td>{lbl}</td>
                  {series.map((s, sIdx) => (
                    <td key={sIdx} className="align-right">
                      {fmtNum(s.values[rIdx] ?? 0, component.unit)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : component.kind === 'pie' || component.kind === 'donut' ? (
        <PieChart
          labels={labels}
          values={series[0]!.values}
          donut={component.kind === 'donut'}
          unit={component.unit}
          hoverIdx={hoverIdx}
          onHover={setHoverIdx}
        />
      ) : (
        <CartesianChart
          kind={component.kind}
          labels={labels}
          visible={visible}
          height={height}
          unit={component.unit}
          hoverIdx={hoverIdx}
          onHover={setHoverIdx}
        />
      )}
    </div>
  );
}

function CartesianChart({
  kind,
  labels,
  visible,
  height,
  unit,
  hoverIdx,
  onHover,
}: {
  kind: 'bar' | 'line' | 'area';
  labels: string[];
  visible: { s: UiChartSeries; i: number }[];
  height: number;
  unit?: string;
  hoverIdx: number | null;
  onHover: (idx: number | null) => void;
}) {
  const w = 620;
  const h = height;
  const padL = 58;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const allVals = visible.flatMap(({ s }) => s.values);
  const maxVal = Math.max(...allVals, 1);
  const minVal = Math.min(...allVals, 0);
  const span = Math.max(maxVal - minVal, 1);

  const xOf = (idx: number) =>
    kind === 'bar' ? padL + ((idx + 0.5) / Math.max(labels.length, 1)) * plotW : padL + (idx / Math.max(labels.length - 1, 1)) * plotW;
  const yOf = (v: number) => padT + (1 - (v - minVal) / span) * plotH;
  const yZero = yOf(0);
  const xStep = Math.max(1, Math.ceil(labels.length / 6));
  const yTicks = [minVal, minVal + span / 2, maxVal];
  const groupW = plotW / Math.max(labels.length, 1);
  const barW = Math.max(4, Math.min(28, (groupW * 0.72) / Math.max(visible.length, 1)));

  return (
    <div className="ui-chart-svg-wrap" onMouseLeave={() => onHover(null)}>
      {hoverIdx !== null && labels[hoverIdx] !== undefined && (
        <div className="ui-chart-tooltip">
          {labels[hoverIdx]} · {visible.map(({ s }) => `${s.name}: ${fmtNum(s.values[hoverIdx] ?? 0, unit)}`).join(' · ')}
        </div>
      )}
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img">
        {yTicks.map((tick, idx) => (
          <g key={idx}>
            <line x1={padL} y1={yOf(tick)} x2={w - padR} y2={yOf(tick)} stroke="var(--border)" strokeDasharray="3 3" />
            <text x={padL - 8} y={yOf(tick) + 4} textAnchor="end" fontSize="11" fill="var(--muted)" fontFamily="var(--mono)">
              {fmtNum(Math.round(tick * 100) / 100)}
            </text>
          </g>
        ))}

        {labels.map((lbl, idx) =>
          idx % xStep === 0 || idx === labels.length - 1 ? (
            <text key={idx} x={xOf(idx)} y={h - 8} textAnchor="middle" fontSize="11" fill="var(--muted)">
              {lbl.length > 10 ? `${lbl.slice(0, 9)}…` : lbl}
            </text>
          ) : null,
        )}

        {kind === 'bar'
          ? labels.map((_, idx) => (
              <g key={idx} onMouseEnter={() => onHover(idx)} onClick={() => onHover(idx)}>
                {visible.map(({ s, i }, vIdx) => {
                  const val = s.values[idx] ?? 0;
                  const top = Math.min(yOf(val), yZero);
                  const bh = Math.max(1, Math.abs(yZero - yOf(val)));
                  const bx = xOf(idx) - (visible.length * barW) / 2 + vIdx * barW;
                  return <rect key={i} x={bx} y={top} width={Math.max(2, barW - 2)} height={bh} rx="3" fill={colorOf(s, i)} />;
                })}
              </g>
            ))
          : visible.map(({ s, i }) => {
              const pts = labels
                .map((_, idx) => `${idx === 0 ? 'M' : 'L'}${xOf(idx).toFixed(1)},${yOf(s.values[idx] ?? 0).toFixed(1)}`)
                .join(' ');
              const area = `${pts} L${xOf(labels.length - 1).toFixed(1)},${yZero.toFixed(1)} L${xOf(0).toFixed(1)},${yZero.toFixed(1)} Z`;
              const col = colorOf(s, i);
              return (
                <g key={i}>
                  {kind === 'area' && <path d={area} fill={col} fillOpacity="0.14" />}
                  <path d={pts} fill="none" stroke={col} strokeWidth="2.4" strokeLinejoin="round" />
                </g>
              );
            })}

        {kind !== 'bar' &&
          labels.map((_, idx) => (
            <rect
              key={`band-${idx}`}
              x={xOf(idx) - groupW / 2}
              y={padT}
              width={Math.max(8, groupW)}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => onHover(idx)}
              onClick={() => onHover(idx)}
            />
          ))}
      </svg>
    </div>
  );
}

function PieChart({
  labels,
  values,
  donut,
  unit,
  hoverIdx,
  onHover,
}: {
  labels: string[];
  values: number[];
  donut: boolean;
  unit?: string;
  hoverIdx: number | null;
  onHover: (idx: number | null) => void;
}) {
  const positives = values.map((v) => Math.max(0, v));
  const total = positives.reduce((a, b) => a + b, 0) || 1;
  const cx = 95;
  const cy = 95;
  const r = 80;
  let angle = -Math.PI / 2;

  const slices = labels.map((label, i) => {
    const frac = (positives[i] ?? 0) / total;
    const sweep = frac * Math.PI * 2;
    const x1 = cx + r * Math.cos(angle);
    const y1 = cy + r * Math.sin(angle);
    angle += sweep;
    const x2 = cx + r * Math.cos(angle);
    const y2 = cy + r * Math.sin(angle);
    const large = sweep > Math.PI ? 1 : 0;
    const d =
      frac >= 0.9999
        ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
        : `M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z`;
    return { label, value: positives[i] ?? 0, pct: Math.round(frac * 100), d, color: PALETTE[i % PALETTE.length]! };
  });

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }} onMouseLeave={() => onHover(null)}>
      <svg viewBox="0 0 190 190" style={{ width: 170, height: 170, flexShrink: 0 }} role="img">
        {slices.map((sl, i) => (
          <path
            key={i}
            d={sl.d}
            fill={sl.color}
            opacity={hoverIdx === null || hoverIdx === i ? 1 : 0.45}
            onMouseEnter={() => onHover(i)}
            onClick={() => onHover(i)}
            style={{ cursor: 'pointer' }}
          />
        ))}
        {donut && <circle cx={cx} cy={cy} r={44} fill="var(--bg)" />}
      </svg>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 140 }}>
        {slices.map((sl, i) => (
          <div
            key={i}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 13 }}
            onMouseEnter={() => onHover(i)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span className="ui-chart-dot" style={{ background: sl.color }} />
              {sl.label}
            </span>
            <span style={{ fontFamily: 'var(--mono)', color: 'var(--muted)' }}>
              {fmtNum(sl.value, unit)} ({sl.pct}%)
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
