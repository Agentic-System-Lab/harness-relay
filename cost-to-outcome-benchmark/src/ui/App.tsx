import React, { useEffect, useMemo, useState } from 'react';
import type {
  AnchorResult,
  BudgetRecommendation,
  CostAxis,
  Disclosures,
  FrontierViewModel,
  PairContrastView,
  PublicTrack,
  ScenarioOrComposite,
  ScopeDescriptor,
} from '../contracts/types.ts';
import { FrontierChart } from './components/FrontierChart.tsx';

const SCENARIO_LABELS: Record<ScenarioOrComposite, string> = {
  composite: '綜合：8 類等權 (50% 工程 / 50% 專業領域)',
  impl: '功能實作',
  debug: '除錯修復',
  refactor_review: '重構與審查',
  automation: '自動化與維運',
  legal_contract: '法律／合約審查',
  finance_audit: '財務分析與稽核',
  regulatory_compliance: '法規／合規判讀',
  business_ops: '商業策略與營運',
};

interface ReleaseListItem {
  release_id: string;
  status: string;
  created_at: string;
  profile: string;
  lineage: { suite_version: string; relay_commit: string; grader_freeze_id: string };
}

export const App: React.FC = () => {
  const [releases, setReleases] = useState<ReleaseListItem[]>([]);
  const [releaseId, setReleaseId] = useState<string>('');
  const [scopes, setScopes] = useState<ScopeDescriptor[]>([]);
  const [track, setTrack] = useState<'P' | 'H' | 'T'>('P');
  const [scenario, setScenario] = useState<ScenarioOrComposite>('composite');
  const [costAxis, setCostAxis] = useState<CostAxis>('cost_ref_usd');
  const [nPerMonth, setNPerMonth] = useState<number>(100);
  const [cachePrice, setCachePrice] = useState<'original' | 'cold'>('original');
  const [frontierLayer, setFrontierLayer] = useState<'point' | 'confirmed'>('point');
  const [xScale, setXScale] = useState<'linear' | 'log'>('linear');
  const [filterMode, setFilterMode] = useState<'dim' | 'only'>('dim');
  const [searchText, setSearchText] = useState<string>('');

  const [view, setView] = useState<FrontierViewModel | null>(null);
  const [budgetInput, setBudgetInput] = useState<string>('0.30');
  const [recommendation, setRecommendation] = useState<BudgetRecommendation | null>(null);
  const [focusedBuildId, setFocusedBuildId] = useState<string | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [contrast, setContrast] = useState<PairContrastView | null>(null);
  const [anchors, setAnchors] = useState<AnchorResult[]>([]);
  const [disclosures, setDisclosures] = useState<Disclosures | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Load release catalog
  useEffect(() => {
    fetch('/api/benchmark/releases')
      .then((r) => r.json())
      .then((data: { releases: ReleaseListItem[] }) => {
        setReleases(data.releases ?? []);
        if (data.releases?.[0]) setReleaseId(data.releases[0].release_id);
      })
      .catch(() => setErrorMsg('無法連線至 Benchmark API（請先執行 npm run serve）'));
  }, []);

  // Load scope catalog, anchors, and disclosures for selected release
  useEffect(() => {
    if (!releaseId) return;
    Promise.all([
      fetch(`/api/benchmark/releases/${releaseId}/scopes`).then((r) => r.json()),
      fetch(`/api/benchmark/releases/${releaseId}/anchors`).then((r) => r.json()),
      fetch(`/api/benchmark/releases/${releaseId}/disclosures`).then((r) => r.json()),
    ])
      .then(([scData, anData, disData]) => {
        setScopes(scData.scopes ?? []);
        setAnchors(anData.anchors ?? []);
        setDisclosures(disData.disclosures ?? null);
      })
      .catch(() => setErrorMsg('載入 Release metadata 失敗'));
  }, [releaseId]);

  const activeScopeDescriptor = useMemo(() => {
    if (track === 'T') return null;
    return (
      scopes.find((s) => s.track === (track as PublicTrack) && s.scenario === scenario) ??
      scopes.find((s) => s.track === (track as PublicTrack)) ??
      null
    );
  }, [scopes, track, scenario]);

  // Adjust default axis when switching between Track P and Track H
  useEffect(() => {
    if (track === 'H' && costAxis === 'cost_ref_usd') {
      setCostAxis('cost_api_list_usd');
      setNPerMonth(100);
    } else if (track === 'P' && costAxis === 'cost_api_list_usd') {
      setCostAxis('cost_ref_usd');
    }
  }, [track]);

  // Load exact FrontierViewModel
  useEffect(() => {
    if (!releaseId || !activeScopeDescriptor || track === 'T') {
      setView(null);
      return;
    }
    const priceCaseId = `N${track === 'H' ? 100 : nPerMonth}_${cachePrice}`;
    const q = new URLSearchParams({
      cost_axis: costAxis,
      price_case_id: costAxis === 'wall_seconds' || costAxis === 'human_approvals' ? 'N100_original' : priceCaseId,
      inference_scope: 'fixed_suite',
    });
    fetch(`/api/benchmark/releases/${releaseId}/scopes/${activeScopeDescriptor.comparison_scope_id}?${q}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.error) {
          setErrorMsg(data.error.message);
          setView(null);
        } else {
          setErrorMsg(null);
          setView(data as FrontierViewModel);
        }
      })
      .catch(() => setErrorMsg('載入 Frontier 視圖失敗'));
  }, [releaseId, activeScopeDescriptor, track, costAxis, nPerMonth, cachePrice]);

  // Query backend exact budget recommendation whenever budget or scope changes
  useEffect(() => {
    if (!view || !budgetInput.trim() || (costAxis !== 'cost_ref_usd' && costAxis !== 'cost_api_list_usd')) {
      setRecommendation(null);
      return;
    }
    fetch(`/api/benchmark/releases/${view.release.release_id}/scopes/${view.scope.comparison_scope_id}/recommendation`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        cost_axis: view.scope.cost_axis,
        price_case_id: view.scope.price_case_id,
        inference_scope: view.scope.inference_scope,
        budget_usd: budgetInput.trim(),
      }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (!data.error) setRecommendation(data as BudgetRecommendation);
      })
      .catch(() => setRecommendation(null));
  }, [view, budgetInput, costAxis]);

  // Query pair contrast when 2+ builds selected for comparison
  useEffect(() => {
    if (!view || compareIds.length < 2) {
      setContrast(null);
      return;
    }
    const q = new URLSearchParams({
      scope_id: view.scope.comparison_scope_id,
      cost_axis: view.scope.cost_axis,
      price_case_id: view.scope.price_case_id,
      inference_scope: view.scope.inference_scope,
      a: compareIds[0],
      b: compareIds[1],
    });
    fetch(`/api/benchmark/releases/${view.release.release_id}/comparisons?${q}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setContrast(data as PairContrastView | null))
      .catch(() => setContrast(null));
  }, [view, compareIds]);

  const visibleBuildIds = useMemo(() => {
    if (!view) return new Set<string>();
    const needle = searchText.trim().toLowerCase();
    return new Set(
      view.rows
        .filter((r) => !needle || r.config.display_name.toLowerCase().includes(needle) || r.config.harness.includes(needle))
        .map((r) => r.config.config_build_id),
    );
  }, [view, searchText]);

  const winnerSet = useMemo(() => new Set(recommendation?.winner_build_ids ?? []), [recommendation]);

  const toggleCompare = (buildId: string) => {
    setCompareIds((prev) => {
      if (prev.includes(buildId)) return prev.filter((id) => id !== buildId);
      if (prev.length >= 4) return [...prev.slice(1), buildId];
      return [...prev, buildId];
    });
  };

  const swapCompareOrder = () => {
    setCompareIds((prev) => (prev.length >= 2 ? [prev[1], prev[0], ...prev.slice(2)] : prev));
  };

  const parsedBudgetNum = Number.isFinite(Number(budgetInput)) && budgetInput.trim() !== '' ? Number(budgetInput) : null;

  return (
    <div className="explorer">
      <header className="header">
        <div className="header-top">
          <h1>Harness Relay Cost-to-Outcome Benchmark Explorer</h1>
          <div>
            <select value={releaseId} onChange={(e) => setReleaseId(e.target.value)} aria-label="選擇 Release">
              {releases.map((r) => (
                <option key={r.release_id} value={r.release_id}>
                  {r.release_id} ({r.status})
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="condition-bar">
          <span className="badge badge-blue">profile=bench-v1（單次交辦 · 全新環境 · 自動核准）</span>
          <span className="badge badge-warn">provisional 試點暫定 / Phase 1 合成假設範例</span>
          {view && (
            <>
              <span>suite {view.release.lineage.suite_version}</span>
              <span>· Relay {view.release.lineage.relay_commit}</span>
              <span>· 私有 frontier 題集</span>
              {view.view_flags.includes('time_capped') && <span className="badge badge-warn">time_capped（短時限截斷）</span>}
            </>
          )}
        </div>

        <div className="tabs" role="tablist">
          <button className={`tab-btn ${track === 'P' ? 'active' : ''}`} onClick={() => setTrack('P')}>
            產品配置 P（主前緣）
          </button>
          <button className={`tab-btn ${track === 'H' ? 'active' : ''}`} onClick={() => setTrack('H')}>
            harness 組合差異 H（獨立對照）
          </button>
          <button className={`tab-btn ${track === 'T' ? 'active' : ''}`} onClick={() => setTrack('T')}>
            團隊 T（尚未發布）
          </button>
        </div>
      </header>

      {errorMsg && <div className="banner banner-danger">{errorMsg}</div>}

      {track === 'T' ? (
        <section className="card">
          <h2>團隊軌 Track T：團隊評測尚未發布</h2>
          <p className="small-note">
            依規格 §1.1 與呈現 §0 原則：Track T（首席成員組隊）獨立呈現，不從單 agent（Track P）推算，亦不得與單 agent 前緣混排。 實測與
            Meta-Eval（`meta` 題集）排在 Phase 2。
          </p>
        </section>
      ) : (
        <>
          <section className="controls">
            <div className="control-row">
              <strong>情境：</strong>
              {(track === 'H'
                ? (['composite', 'impl', 'debug', 'refactor_review', 'legal_contract'] as ScenarioOrComposite[])
                : ([
                    'composite',
                    'impl',
                    'debug',
                    'refactor_review',
                    'automation',
                    'legal_contract',
                    'finance_audit',
                    'regulatory_compliance',
                    'business_ops',
                  ] as ScenarioOrComposite[])
              ).map((s) => (
                <button key={s} className={`pill ${scenario === s ? 'active' : ''}`} onClick={() => setScenario(s)}>
                  {SCENARIO_LABELS[s]}
                </button>
              ))}
            </div>

            <div className="control-row">
              <strong>座標與價格條件：</strong>
              <select value={costAxis} onChange={(e) => setCostAxis(e.target.value as CostAxis)}>
                {track === 'P' && <option value="cost_ref_usd">平均參考服務費 (USD/件)</option>}
                {track === 'H' && <option value="cost_api_list_usd">API 標價等價 (USD/件)</option>}
                <option value="wall_seconds">外部耗時 (秒/件)</option>
                {track === 'P' && <option value="human_approvals">人工核准次數 (次/件)</option>}
              </select>

              {track === 'P' && costAxis === 'cost_ref_usd' && (
                <>
                  <select value={nPerMonth} onChange={(e) => setNPerMonth(Number(e.target.value))}>
                    <option value={100}>N=100 件/月 (canonical)</option>
                    <option value={20}>N=20 件/月 (敏感度)</option>
                    <option value={300}>N=300 件/月 (敏感度)</option>
                  </select>
                  <button className={`pill ${cachePrice === 'original' ? 'active' : ''}`} onClick={() => setCachePrice('original')}>
                    原價
                  </button>
                  <button className={`pill ${cachePrice === 'cold' ? 'active' : ''}`} onClick={() => setCachePrice('cold')}>
                    冷價反事實
                  </button>
                </>
              )}

              <button className={`pill ${xScale === 'linear' ? 'active' : ''}`} onClick={() => setXScale('linear')}>
                線性軸
              </button>
              <button className={`pill ${xScale === 'log' ? 'active' : ''}`} onClick={() => setXScale('log')}>
                Log 軸（獨立 0 欄）
              </button>

              <button className={`pill ${frontierLayer === 'point' ? 'active' : ''}`} onClick={() => setFrontierLayer('point')}>
                點估計前緣
              </button>
              <button className={`pill ${frontierLayer === 'confirmed' ? 'active' : ''}`} onClick={() => setFrontierLayer('confirmed')}>
                確認性前緣
              </button>

              <input type="text" placeholder="搜尋配置 / harness..." value={searchText} onChange={(e) => setSearchText(e.target.value)} />
              <select value={filterMode} onChange={(e) => setFilterMode(e.target.value as 'dim' | 'only')}>
                <option value="dim">篩選：(a) 淡化未選（保留原前緣）</option>
                <option value="only">篩選：(b) 只看篩後（隱藏原前緣線）</option>
              </select>
            </div>
          </section>

          {track === 'H' && (
            <div className="banner">
              <strong>Track H：harness 組合差異</strong> — 固定端點與解析模型下，
              <strong>harness、預設 effort、API 協定同時改變；三者效應不可拆分</strong>。此圖獨立呈現，不併入 Track P 主前緣。
            </div>
          )}

          {view && (
            <>
              <div className="main-grid">
                <section className="card">
                  <h2>
                    {track === 'H' ? 'harness 組合差異散佈圖' : 'Cost-to-Outcome Frontier 散佈圖'} — {SCENARIO_LABELS[scenario]}
                  </h2>
                  <FrontierChart
                    view={view}
                    frontierLayer={frontierLayer}
                    xScale={xScale}
                    filterMode={filterMode}
                    visibleBuildIds={visibleBuildIds}
                    budgetUsd={parsedBudgetNum}
                    focusedBuildId={focusedBuildId}
                    winnerBuildIds={winnerSet}
                    onFocusBuild={setFocusedBuildId}
                  />
                  <div className="small-note" style={{ marginTop: 8 }}>
                    比較範圍：事前登記 {view.scope.planned_comparator_ids.length} 個配置 ｜ 合格 {view.scope.eligible_comparator_ids.length}{' '}
                    個 ｜ 未納入 {view.scope.planned_comparator_ids.length - view.scope.eligible_comparator_ids.length}{' '}
                    個（見下方完整結果表）
                  </div>
                </section>

                <aside className="card">
                  <h2>同預算點估計最佳候選</h2>
                  {costAxis === 'cost_ref_usd' || costAxis === 'cost_api_list_usd' ? (
                    <>
                      <label className="small-note" htmlFor="budget-usd">
                        每件平均{costAxis === 'cost_ref_usd' ? '參考服務費' : ' API 標價'}預算 (USD · N={view.scope.n_per_month}/月 ·{' '}
                        {view.scope.cache_price})
                      </label>
                      <div className="control-row" style={{ marginTop: 6 }}>
                        <input
                          id="budget-usd"
                          type="text"
                          value={budgetInput}
                          onChange={(e) => setBudgetInput(e.target.value)}
                          style={{ width: 130 }}
                        />
                        <span className="small-note">USD / 交辦</span>
                      </div>
                      <p className="small-note">
                        平均費用不等於單次硬上限；失敗交辦也可能花錢。依規格 §10.2 以未四捨五入原值計算，完全同分全列。
                      </p>

                      {recommendation?.status === 'ready' && (
                        <div>
                          <h3>
                            預算 ≤ ${recommendation.budget_usd} 中最高成功率（
                            {recommendation.winning_success_rate !== null
                              ? `${(recommendation.winning_success_rate * 100).toFixed(1)}%`
                              : '—'}
                            ，共 {recommendation.winner_build_ids.length} 個並列）：
                          </h3>
                          {recommendation.winner_build_ids.map((id) => {
                            const row = view.rows.find((r) => r.config.config_build_id === id);
                            if (!row) return null;
                            return (
                              <div key={id} className="winner-card">
                                <div>
                                  <strong>{row.config.display_name}</strong>
                                </div>
                                <div className="small-note">
                                  成功率 {((row.y?.estimate ?? 0) * 100).toFixed(1)}% · 平均費用 ${row.x?.estimate?.toFixed(4)} ·{' '}
                                  {row.result?.inference.point_frontier ? '點估計前緣' : '預算內同最高成功率（被點估計支配）'}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {recommendation?.status === 'no_affordable' && (
                        <div className="banner">
                          預算內沒有符合條件的已測配置（最低合格平均費用：${recommendation.min_considered_cost_usd}）。
                        </div>
                      )}
                      {recommendation?.status === 'invalid_scope' && (
                        <div className="banner banner-danger">analysis_invalid：推薦已停用。</div>
                      )}
                    </>
                  ) : (
                    <p className="small-note">目前為非金錢座標軸（{costAxis}），不顯示美元預算推薦。</p>
                  )}

                  <div style={{ marginTop: 14 }}>
                    <a
                      href={`/api/benchmark/releases/${view.release.release_id}/export?scope_id=${view.scope.comparison_scope_id}&cost_axis=${view.scope.cost_axis}&price_case_id=${view.scope.price_case_id}&format=csv`}
                      download
                      className="pill"
                      style={{ textDecoration: 'none', color: 'inherit' }}
                    >
                      匯出 CSV（附條件標記）
                    </a>
                  </div>
                </aside>
              </div>

              {/* Pair Comparison Drawer (2-4 builds) */}
              {compareIds.length >= 2 && contrast && (
                <section className="card">
                  <div className="header-top">
                    <h2>配置對比與配對同時 95% 區間（方向：A − B）</h2>
                    <button className="pill" onClick={swapCompareOrder}>
                      反轉方向 (B − A)
                    </button>
                  </div>
                  <p className="small-note">
                    A = {view.rows.find((r) => r.config.config_build_id === contrast.a_build_id)?.config.display_name} ｜ B ={' '}
                    {view.rows.find((r) => r.config.config_build_id === contrast.b_build_id)?.config.display_name}
                  </p>
                  <div className="disclosure-grid">
                    <div className="disclosure-box">
                      <strong>成本差 d_C (A − B)</strong>（負值＝A 較便宜）
                      <div>
                        估計：{contrast.d_cost.estimate?.toFixed(4) ?? '—'} USD ｜ 同時 95% CI：[
                        {contrast.d_cost.simultaneous_ci?.lower?.toFixed(4) ?? '—'},{' '}
                        {contrast.d_cost.simultaneous_ci?.upper?.toFixed(4) ?? '—'}]
                      </div>
                    </div>
                    <div className="disclosure-box">
                      <strong>成功率差 d_p (A − B)</strong>（正值＝A 成功率較高）
                      <div>
                        估計：{contrast.d_success.estimate !== null ? `${(contrast.d_success.estimate * 100).toFixed(1)} pp` : '—'} ｜ 同時
                        95% CI：[
                        {contrast.d_success.simultaneous_ci?.lower !== null && contrast.d_success.simultaneous_ci?.lower !== undefined
                          ? `${(contrast.d_success.simultaneous_ci.lower * 100).toFixed(1)} pp`
                          : '—'}
                        ,{' '}
                        {contrast.d_success.simultaneous_ci?.upper !== null && contrast.d_success.simultaneous_ci?.upper !== undefined
                          ? `${(contrast.d_success.simultaneous_ci.upper * 100).toFixed(1)} pp`
                          : '—'}
                        ]
                      </div>
                    </div>
                    <div className="disclosure-box">
                      <strong>單 case 支配判定（{contrast.evidence_status}）</strong>
                      <div>A 支配 B：{contrast.case_support}</div>
                      <div>B 支配 A：{contrast.reverse_support}</div>
                    </div>
                  </div>
                </section>
              )}

              {/* Full Results Table (NEVER hides missing/unpriced configs!) */}
              <section className="card">
                <h2>完整結果表（所有事前登記配置，缺值與未定價完整保留）</h2>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>對比 ({compareIds.length}/4)</th>
                        <th>配置 (harness / model / effort)</th>
                        {track === 'H' && <th>API 協定</th>}
                        <th>成功率 (95% CI)</th>
                        <th>X 座標 ({view.scope.cost_axis})</th>
                        <th>CPS</th>
                        <th>狀態 / 前緣</th>
                        <th>旗標 / 排除理由</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.rows.map((row) => {
                        const id = row.config.config_build_id;
                        const isWin = winnerSet.has(id);
                        const isFoc = focusedBuildId === id;
                        const cps = row.result?.metrics.cost_per_success_usd;
                        const cpsText =
                          cps?.status === 'no_observed_success'
                            ? '無觀測成功'
                            : cps?.estimate !== null && cps?.estimate !== undefined
                              ? `$${cps.estimate.toFixed(4)}`
                              : '未定義';

                        return (
                          <tr key={id} className={isWin ? 'winner-row' : isFoc ? 'highlighted' : ''} onClick={() => setFocusedBuildId(id)}>
                            <td>
                              <input
                                type="checkbox"
                                checked={compareIds.includes(id)}
                                onChange={(e) => {
                                  e.stopPropagation();
                                  toggleCompare(id);
                                }}
                                aria-label={`加入對比 ${row.config.display_name}`}
                              />
                            </td>
                            <td>
                              <strong>{row.config.display_name}</strong>
                              <div className="small-note">
                                {row.config.account_class} · {row.config.model_route} · {row.config.sandbox_class}
                              </div>
                            </td>
                            {track === 'H' && <td>{row.config.api_protocol}</td>}
                            <td>
                              {row.y?.estimate !== null && row.y?.estimate !== undefined ? `${(row.y.estimate * 100).toFixed(1)}%` : '—'}
                              {row.y?.fixed_suite_ci?.valid && (
                                <div className="small-note">
                                  [{(row.y.fixed_suite_ci.lower! * 100).toFixed(0)}%, {(row.y.fixed_suite_ci.upper! * 100).toFixed(0)}%]
                                </div>
                              )}
                            </td>
                            <td>
                              {row.x?.estimate !== null && row.x?.estimate !== undefined
                                ? view.scope.cost_axis === 'wall_seconds'
                                  ? `${row.x.estimate.toFixed(1)} s`
                                  : view.scope.cost_axis === 'human_approvals'
                                    ? `${row.x.estimate.toFixed(2)} 次`
                                    : `$${row.x.estimate.toFixed(4)}`
                                : '— 未定價'}
                              <div className="small-note">{row.x?.status ?? 'missing'}</div>
                            </td>
                            <td>{cpsText}</td>
                            <td>
                              {row.result?.inference.confirmed_frontier ? (
                                <span className="badge badge-teal">確認前緣</span>
                              ) : row.result?.inference.point_frontier ? (
                                <span className="badge badge-blue">點估計前緣</span>
                              ) : row.plot_state === 'eligible_point' ? (
                                <span className="badge">合格（非前緣）</span>
                              ) : (
                                <span className="badge badge-warn">未進金錢前緣</span>
                              )}
                            </td>
                            <td>
                              <div className="small-note">
                                {row.effective_flags.join(', ')}
                                {row.exclusion_reasons.length > 0 && ` | 排除: ${row.exclusion_reasons.join('; ')}`}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Separate Public Anchor Table (NEVER mixed into frontier!) */}
              {anchors.length > 0 && (
                <section className="card">
                  <h2>公開錨點 Anchor（另表 · 不計入主前緣、成功率或成本分母）</h2>
                  <p className="small-note">private − anchor 差值僅供污染調查訊號，不得當成跨榜單排名。</p>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>配置</th>
                          <th>情境</th>
                          <th>Anchor 成功率</th>
                          <th>private − anchor 差</th>
                          <th>Frontier 欄位</th>
                        </tr>
                      </thead>
                      <tbody>
                        {anchors.map((a) => {
                          const cfg = view.rows.find((r) => r.config.config_build_id === a.config_build_id)?.config;
                          return (
                            <tr key={a.anchor_result_id}>
                              <td>{cfg?.display_name ?? a.config_build_id}</td>
                              <td>{a.scenario}</td>
                              <td>
                                {a.metrics.success_rate.estimate !== null ? `${(a.metrics.success_rate.estimate * 100).toFixed(1)}%` : '—'}
                              </td>
                              <td>
                                {a.private_minus_anchor_success?.estimate !== null && a.private_minus_anchor_success?.estimate !== undefined
                                  ? `${(a.private_minus_anchor_success.estimate * 100).toFixed(1)} pp`
                                  : '—'}
                              </td>
                              <td>{a.frontier_fields}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* 7-Section Transparency Disclosure Panel (Presentation §6.3) */}
              {disclosures && (
                <section className="card">
                  <h2>評測透明資訊（7 類揭露清單）</h2>
                  <div className="disclosure-grid">
                    <div className="disclosure-box">
                      <strong>1. 被測組合與版本</strong>
                      <div>Release：{view.release.release_id}</div>
                      <div>Relay commit：{view.release.lineage.relay_commit}</div>
                      <div>Profile：{view.release.lineage.bench_profile_version}</div>
                    </div>
                    <div className="disclosure-box">
                      <strong>2. 題目與範圍</strong>
                      <div>可見性：{disclosures.tasks.visibility}（私有題內容永不進 Release）</div>
                      <div>
                        難度分布：L1={disclosures.tasks.by_difficulty.L1 ?? 0}, L2={disclosures.tasks.by_difficulty.L2 ?? 0}, L3=
                        {disclosures.tasks.by_difficulty.L3 ?? 0}, L4={disclosures.tasks.by_difficulty.L4 ?? 0}
                      </div>
                    </div>
                    <div className="disclosure-box">
                      <strong>3. 執行條件（bench-v1）</strong>
                      <div>
                        時限：{disclosures.execution.time_caps_min.L1}/{disclosures.execution.time_caps_min.L2}/
                        {disclosures.execution.time_caps_min.L3}/{disclosures.execution.time_caps_min.L4} 分鐘（短時限版本）
                      </div>
                      <div>資源：{disclosures.execution.resources}</div>
                      <div>核准政策：{disclosures.execution.approval_policy_version}</div>
                    </div>
                    <div className="disclosure-box">
                      <strong>4. 成果與評分</strong>
                      <div>Grader freeze：{disclosures.grading.grader_freeze_id}</div>
                      <div>{disclosures.grading.judge_panel_summary}</div>
                      <div>
                        人工抽檢：隨機 {disclosures.grading.human_audit.random} / 必檢 {disclosures.grading.human_audit.mandatory} / 覆寫率{' '}
                        {(disclosures.grading.human_audit.override_rate * 100).toFixed(1)}%
                      </div>
                    </div>
                    <div className="disclosure-box">
                      <strong>5. 費用口徑</strong>
                      <div>
                        Canonical N={disclosures.cost.canonical_n}/月 · 敏感度 {disclosures.cost.sensitivity_n.join(', ')}
                      </div>
                      <div>Rate card：{disclosures.cost.rate_card_id}</div>
                      <div>{disclosures.cost.cost_boundary_note}</div>
                    </div>
                    <div className="disclosure-box">
                      <strong>6. 統計與證據</strong>
                      <div>Bootstrap：B=10,000（fixed_suite block 重抽），頻率門檻 0.90</div>
                      <div>分析狀態：{view.scope.analysis_status}</div>
                    </div>
                    <div className="disclosure-box">
                      <strong>7. 營運與可信度</strong>
                      <div>Infra 物理執行率：{(disclosures.reliability.infra_execution_rate * 100).toFixed(2)}%</div>
                      <div>Unresolved slots：{disclosures.reliability.unresolved_slots}</div>
                      <div>
                        批次視窗：{disclosures.execution.window.start.slice(0, 10)} ~ {disclosures.execution.window.end.slice(0, 10)}
                      </div>
                    </div>
                  </div>
                </section>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};
