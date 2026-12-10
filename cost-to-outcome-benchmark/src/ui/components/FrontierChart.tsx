import React from 'react';
import type { FrontierViewModel, FrontierViewRow } from '../../contracts/types.ts';

interface FrontierChartProps {
  view: FrontierViewModel;
  frontierLayer: 'point' | 'confirmed';
  xScale: 'linear' | 'log';
  filterMode: 'dim' | 'only';
  visibleBuildIds: Set<string>;
  budgetUsd: number | null;
  focusedBuildId: string | null;
  winnerBuildIds: Set<string>;
  onFocusBuild: (buildId: string) => void;
}

export const FrontierChart: React.FC<FrontierChartProps> = ({
  view,
  frontierLayer,
  xScale,
  filterMode,
  visibleBuildIds,
  budgetUsd,
  focusedBuildId,
  winnerBuildIds,
  onFocusBuild,
}) => {
  const width = 760;
  const height = 400;
  const padLeft = xScale === 'log' ? 110 : 62;
  const padRight = 28;
  const padTop = 24;
  const padBottom = 52;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const eligibleRows = view.rows.filter((r) => r.plot_state === 'eligible_point' && r.x?.estimate !== null && r.y?.estimate !== null);
  const zeroCostSet = new Set(view.zero_cost_build_ids);

  const positiveXs = eligibleRows.map((r) => r.x!.estimate!).filter((x) => x > 0);
  const maxValX = Math.max(0.45, ...eligibleRows.map((r) => r.x!.estimate!), budgetUsd ?? 0) * 1.08;
  const minPosX = positiveXs.length > 0 ? Math.min(...positiveXs) * 0.7 : 0.01;

  const mapX = (val: number, buildId: string): number => {
    if (xScale === 'log') {
      if (val === 0 && zeroCostSet.has(buildId)) {
        return 76; // Dedicated verified zero-cost column (Presentation §2.2)
      }
      const clamped = Math.max(minPosX, val);
      const frac = (Math.log10(clamped) - Math.log10(minPosX)) / Math.max(0.001, Math.log10(maxValX) - Math.log10(minPosX));
      return padLeft + frac * plotW;
    }
    return padLeft + (val / Math.max(0.0001, maxValX)) * plotW;
  };

  const mapY = (p: number): number => padTop + (1 - Math.max(0, Math.min(1, p))) * plotH;

  // Coincident coordinate grouping (Presentation §2.2: NEVER jitter!)
  const coordGroups = new Map<string, FrontierViewRow[]>();
  for (const r of eligibleRows) {
    if (filterMode === 'only' && !visibleBuildIds.has(r.config.config_build_id)) continue;
    const key = `${r.x!.exact_estimate ?? r.x!.estimate}|${r.y!.exact_estimate ?? r.y!.estimate}`;
    const list = coordGroups.get(key) ?? [];
    list.push(r);
    coordGroups.set(key, list);
  }

  const rowById = new Map(view.rows.map((r) => [r.config.config_build_id, r]));

  // Frontier line groups (point vs confirmed NEVER mixed; hidden in `only` filter mode per §3.1 G7)
  const activeGroups =
    filterMode === 'only' ? [] : frontierLayer === 'confirmed' ? view.confirmed_frontier_groups : view.point_frontier_groups;

  const lineCoords: Array<{ x: number; y: number; zero: boolean }> = [];
  for (const grp of activeGroups) {
    const first = rowById.get(grp[0]);
    if (
      !first ||
      first.x?.estimate === null ||
      first.y?.estimate === null ||
      first.x?.estimate === undefined ||
      first.y?.estimate === undefined
    )
      continue;
    const isZero = first.x.estimate === 0 && zeroCostSet.has(first.config.config_build_id);
    lineCoords.push({
      x: mapX(first.x.estimate, first.config.config_build_id),
      y: mapY(first.y.estimate),
      zero: isZero,
    });
  }

  // On log scale, never connect across the discontinuous zero-cost column (§2.2)
  const polylinePoints = lineCoords
    .filter((pt) => !(xScale === 'log' && pt.zero))
    .map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
    .join(' ');

  const xAxisLabel =
    view.scope.cost_axis === 'cost_ref_usd'
      ? `平均參考服務費 (USD / 交辦 · N=${view.scope.n_per_month}/月 · ${view.scope.cache_price === 'cold' ? '冷價反事實' : '原價'})`
      : view.scope.cost_axis === 'cost_api_list_usd'
        ? `平均 API 標價等價 (USD / 交辦 · ${view.scope.cache_price === 'cold' ? '冷價' : '原價'})`
        : view.scope.cost_axis === 'wall_seconds'
          ? '平均外部耗時 (秒 / 交辦，含失敗與內部重試)'
          : '平均真人核准次數 (次 / 交辦，回應前快照代理量)';

  const isConfirmedEmpty = frontierLayer === 'confirmed' && view.confirmed_frontier_groups.length === 0;

  return (
    <div>
      {isConfirmedEmpty && (
        <div className="banner">
          <strong>目前無可確認前緣（confirmed_frontier 為空）</strong>：
          {view.scope.analysis_status === 'analysis_invalid'
            ? '分析完整性閘門未通過（analysis_invalid）。'
            : '本批次屬於試點暫定（provisional）或尚未通過事前檢定力與跨 N／冷價頻率 ≥ 0.90 門檻；保留底層散點供查閱，不以點估計線冒充確認線。'}
        </div>
      )}

      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 6 }}
        role="img"
        aria-label="Cost-to-Outcome Frontier 散佈圖"
      >
        {/* Grid lines Y: 0%, 20%, 40%, 60%, 80%, 100% */}
        {[0, 0.2, 0.4, 0.6, 0.8, 1].map((p) => {
          const y = mapY(p);
          return (
            <g key={p}>
              <line x1={padLeft} y1={y} x2={width - padRight} y2={y} stroke="#e2e8f0" strokeWidth={1} />
              <text x={padLeft - 8} y={y + 4} textAnchor="end" fontSize={11} fill="#475569">
                {Math.round(p * 100)}%
              </text>
            </g>
          );
        })}

        {/* Dedicated Verified Zero-Cost Column on Log Scale */}
        {xScale === 'log' && (
          <g>
            <rect x={54} y={padTop} width={44} height={plotH} fill="#f8fafc" stroke="#cbd5e1" strokeDasharray="3,3" />
            <text x={76} y={height - 28} textAnchor="middle" fontSize={10} fill="#334155">
              已驗證 0
            </text>
          </g>
        )}

        {/* X axis ticks */}
        {(xScale === 'linear' ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.33, 0.66, 1]).map((frac, idx) => {
          const xVal =
            xScale === 'linear' ? frac * maxValX : Math.pow(10, Math.log10(minPosX) + frac * (Math.log10(maxValX) - Math.log10(minPosX)));
          const xPos = padLeft + frac * plotW;
          return (
            <g key={idx}>
              <line x1={xPos} y1={padTop} x2={xPos} y2={padTop + plotH} stroke="#f1f5f9" strokeWidth={1} />
              <text x={xPos} y={padTop + plotH + 16} textAnchor="middle" fontSize={11} fill="#475569">
                {view.scope.cost_axis === 'wall_seconds' || view.scope.cost_axis === 'human_approvals'
                  ? xVal.toFixed(1)
                  : `$${xVal.toFixed(2)}`}
              </text>
            </g>
          );
        })}

        {/* Budget shading & vertical line (X <= L) */}
        {budgetUsd !== null &&
          (view.scope.cost_axis === 'cost_ref_usd' || view.scope.cost_axis === 'cost_api_list_usd') &&
          budgetUsd <= maxValX && (
            <g>
              {(() => {
                const bx = mapX(budgetUsd, '__budget__');
                return (
                  <>
                    <rect x={padLeft} y={padTop} width={Math.max(0, bx - padLeft)} height={plotH} fill="#dcfce7" opacity={0.35} />
                    <line x1={bx} y1={padTop} x2={bx} y2={padTop + plotH} stroke="#16a34a" strokeWidth={2} strokeDasharray="5,4" />
                    <text x={bx + 4} y={padTop + 14} fontSize={11} fontWeight={600} fill="#15803d">
                      平均預算 L=${budgetUsd}
                    </text>
                  </>
                );
              })()}
            </g>
          )}

        {/* Frontier polyline (only if >= 2 points) */}
        {lineCoords.filter((pt) => !(xScale === 'log' && pt.zero)).length >= 2 && (
          <polyline
            points={polylinePoints}
            fill="none"
            stroke={frontierLayer === 'confirmed' ? '#0d9488' : '#2563eb'}
            strokeWidth={2.2}
            strokeDasharray={frontierLayer === 'confirmed' ? undefined : '6,4'}
          />
        )}

        {/* Data points & 95% CI error bars */}
        {Array.from(coordGroups.values()).map((grp) => {
          const primary = grp[0];
          const xVal = primary.x!.estimate!;
          const yVal = primary.y!.estimate!;
          const cx = mapX(xVal, primary.config.config_build_id);
          const cy = mapY(yVal);
          const anyVisible = grp.some((g) => visibleBuildIds.has(g.config.config_build_id));
          const opacity = filterMode === 'dim' && !anyVisible ? 0.22 : 1;
          const isPointFront = grp.some((g) => g.result?.inference.point_frontier === true);
          const isConfirmed = grp.some((g) => g.result?.inference.confirmed_frontier === true);
          const isFocused = grp.some((g) => g.config.config_build_id === focusedBuildId);
          const isWinner = grp.some((g) => winnerBuildIds.has(g.config.config_build_id));
          const yCi = primary.y?.fixed_suite_ci;

          return (
            <g
              key={primary.config.config_build_id}
              opacity={opacity}
              style={{ cursor: 'pointer' }}
              onClick={() => onFocusBuild(primary.config.config_build_id)}
            >
              {/* Vertical Y 95% CI */}
              {yCi && yCi.valid && yCi.lower !== null && yCi.upper !== null && (
                <g stroke="#94a3b8" strokeWidth={1.2}>
                  <line x1={cx} y1={mapY(yCi.lower)} x2={cx} y2={mapY(yCi.upper)} />
                  <line x1={cx - 4} y1={mapY(yCi.lower)} x2={cx + 4} y2={mapY(yCi.lower)} />
                  <line x1={cx - 4} y1={mapY(yCi.upper)} x2={cx + 4} y2={mapY(yCi.upper)} />
                </g>
              )}

              {/* Highlight halo for budget winner or focused */}
              {(isFocused || isWinner) && (
                <circle cx={cx} cy={cy} r={11} fill="none" stroke={isWinner ? '#16a34a' : '#f59e0b'} strokeWidth={2} />
              )}

              {/* Point marker: Confirmed (teal double-ring) vs Point Frontier (solid blue) vs Non-frontier (outline gray) */}
              {frontierLayer === 'confirmed' && isConfirmed ? (
                <>
                  <circle cx={cx} cy={cy} r={8} fill="none" stroke="#0d9488" strokeWidth={2} />
                  <circle cx={cx} cy={cy} r={4.5} fill="#0d9488" />
                </>
              ) : frontierLayer === 'point' && isPointFront ? (
                <circle cx={cx} cy={cy} r={6} fill="#2563eb" stroke="#1e3a8a" strokeWidth={1.2} />
              ) : (
                <circle cx={cx} cy={cy} r={5.5} fill="#ffffff" stroke="#64748b" strokeWidth={1.8} />
              )}

              {/* Coincident overlap count badge + short label */}
              <text x={cx + 9} y={cy - 4} fontSize={11} fontWeight={600} fill="#0f172a">
                {grp.length > 1 ? `${primary.config.display_name.split(' ')[0]} ×${grp.length}` : primary.config.display_name.split(' ')[0]}
              </text>
            </g>
          );
        })}

        {/* Axis labels */}
        <text x={padLeft + plotW / 2} y={height - 10} textAnchor="middle" fontSize={12} fontWeight={600} fill="#1e293b">
          {xAxisLabel} →（較低較佳）
        </text>
        <text
          x={18}
          y={padTop + plotH / 2}
          textAnchor="middle"
          fontSize={12}
          fontWeight={600}
          fill="#1e293b"
          transform={`rotate(-90 18 ${padTop + plotH / 2})`}
        >
          二元成功率 ↑
        </text>
      </svg>

      <div className="chart-caption">
        <span>線段只是已測配置之間的取捨順序；不能購買線段中間的 agent。主前緣不取凸包、不加原點。</span>
        <span>
          相鄰點的區間重疊時，這次的前緣成員可能換人；這條線只是這次的點估計（profile={view.release.profile}，{view.scope.inference_scope}{' '}
          95% CI）。
        </span>
        {filterMode === 'only' && <span>目前已選「只看篩後」：已隱藏原官方前緣線，且不將篩後剩餘點重新連成新前緣。</span>}
      </div>
    </div>
  );
};
