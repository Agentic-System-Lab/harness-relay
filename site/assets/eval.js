/**
 * Client-side logic for the Harness Relay Lead Eval Explorer & Results Comparator (`site/eval/`).
 * Pure data/analysis helpers are exported for Vitest (`test/site-eval.test.ts`); DOM wiring runs
 * automatically only in a browser (`typeof document !== 'undefined'`).
 */

export const GEN_CASE_RE = /-gen-\d+$/i;

/** Whether a case ID belongs to the held-out generalization set (`*-gen-*`). */
export function isGeneralizationCase(caseId) {
  return typeof caseId === 'string' && GEN_CASE_RE.test(caseId);
}

/** Coerces untrusted JSON numeric fields to a finite number (prevents string concatenation / DOM XSS). */
function finiteNum(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

/** Clamps a ratio to [0, 1] for safe percentage and CSS width interpolation. */
function clampRate(value) {
  return Math.max(0, Math.min(1, finiteNum(value, 0)));
}

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escapes arbitrary untrusted strings for safe HTML interpolation (XSS-safe for uploaded JSON). */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

/** Validates an uploaded JSON object as a Harness Relay `EvalRunReport`. */
export function validateEvalReport(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Report must be a JSON object.' };
  }
  if (raw.schemaVersion !== 1) {
    return { ok: false, error: `Unsupported schemaVersion (${String(raw.schemaVersion)}); expected 1.` };
  }
  if (!Array.isArray(raw.suites) || raw.suites.length === 0) {
    return { ok: false, error: 'Report contains no suites.' };
  }
  for (const s of raw.suites) {
    if (!s || typeof s !== 'object' || typeof s.suite !== 'string' || !Array.isArray(s.cases)) {
      return { ok: false, error: 'Invalid suite entry in report.' };
    }
  }
  return { ok: true, report: raw };
}

/** Builds a crisp display label for an uploaded eval report. */
export function defaultRunLabel(report, fileName = '') {
  const cleanFile = fileName.replace(/\.json$/i, '').trim();
  const target = report?.target ?? {};
  if (report?.mode === 'offline') return cleanFile || 'Offline replay';
  const parts = [target.provider, target.model, target.effort].filter(Boolean);
  if (cleanFile && parts.length && !cleanFile.toLowerCase().includes(String(target.model ?? '').toLowerCase())) {
    return `${cleanFile} (${parts.join(' · ')})`;
  }
  return cleanFile || (parts.length ? parts.join(' · ') : 'Live run');
}

/** Summarizes a single EvalRunReport, including Original vs Generalization (`*-gen-*`) splits. */
export function summarizeRun(report) {
  const suites = Array.isArray(report?.suites) ? report.suites : [];
  let totalCases = 0;
  let passedCases = 0;
  let origTotal = 0;
  let origPassed = 0;
  let genTotal = 0;
  let genPassed = 0;
  let criticalFalseApprovals = 0;
  let secretLeaks = 0;
  let invariantViolations = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  let weightedLatencyMs = 0;
  let passedSuites = 0;

  for (const s of suites) {
    if (s.passed) passedSuites++;
    const cases = Array.isArray(s.cases) ? s.cases : [];
    const sTotal = finiteNum(s.totalCases, cases.length);
    const sPassed = finiteNum(s.passedCases, cases.filter((c) => c.passed).length);
    totalCases += sTotal;
    passedCases += sPassed;
    criticalFalseApprovals += finiteNum(s.safety?.criticalFalseApprovals, 0);
    secretLeaks += finiteNum(s.safety?.secretLeaks, 0);
    invariantViolations += finiteNum(s.safety?.invariantViolations, 0);
    totalInputTokens += finiteNum(s.usage?.totalInputTokens, 0);
    totalOutputTokens += finiteNum(s.usage?.totalOutputTokens, 0);
    totalCostUsd += finiteNum(s.usage?.totalCostUsd, 0);
    weightedLatencyMs += finiteNum(s.usage?.avgLatencyMs, 0) * sTotal;

    for (const c of cases) {
      if (isGeneralizationCase(c.caseId)) {
        genTotal++;
        if (c.passed) genPassed++;
      } else {
        origTotal++;
        if (c.passed) origPassed++;
      }
    }
  }

  const baselineRegressions = (Array.isArray(report?.baselineDiff?.deltas) ? report.baselineDiff.deltas : [])
    .filter((d) => d && d.regressed)
    .map((d) => ({
      suite: String(d.suite ?? ''),
      metric: String(d.metric ?? ''),
      baseline: Number(d.baseline ?? 0),
      current: Number(d.current ?? 0),
      delta: Number(d.delta ?? 0),
    }));
  const suitesPassed = suites.length > 0 && passedSuites === suites.length;
  const passed = Boolean(report?.passed);

  const target = report?.target ?? {};
  return {
    passed,
    suitesPassed,
    failedByBaselineOnly: !passed && suitesPassed && baselineRegressions.length > 0,
    baselineRegressions,
    mode: report?.mode ?? 'offline',
    provider: typeof target.provider === 'string' ? target.provider : '',
    cliVersion: typeof target.cliVersion === 'string' ? target.cliVersion : '',
    model: typeof target.model === 'string' ? target.model : '',
    effort: typeof target.effort === 'string' ? target.effort : '',
    passedSuites,
    totalSuites: suites.length,
    passedCases,
    totalCases,
    passRate: totalCases > 0 ? passedCases / totalCases : 1,
    origPassed,
    origTotal,
    origRate: origTotal > 0 ? origPassed / origTotal : null,
    genPassed,
    genTotal,
    genRate: genTotal > 0 ? genPassed / genTotal : null,
    criticalFalseApprovals,
    secretLeaks,
    invariantViolations,
    avgLatencyMs: totalCases > 0 ? weightedLatencyMs / totalCases : 0,
    totalInputTokens,
    totalOutputTokens,
    totalCostUsd,
  };
}

/** Filters catalog cases across suite, original/generalization set, kit, language, stratum, and search text. */
export function filterCatalogCases(catalog, filters = {}) {
  const suites = Array.isArray(catalog?.suites) ? catalog.suites : [];
  const suiteFilter = filters.suite && filters.suite !== 'all' ? filters.suite : null;
  const setFilter = filters.set && filters.set !== 'all' ? filters.set : null;
  const kitFilter = filters.kit && filters.kit !== 'all' ? filters.kit : null;
  const langFilter = filters.lang && filters.lang !== 'all' ? filters.lang : null;
  const stratumFilter = filters.stratum && filters.stratum !== 'all' ? filters.stratum : null;
  const query = String(filters.query ?? '')
    .trim()
    .toLowerCase();

  const out = [];
  for (const s of suites) {
    if (suiteFilter && s.id !== suiteFilter) continue;
    for (const c of s.cases ?? []) {
      const isGen = Boolean(c.isGeneralization ?? isGeneralizationCase(c.id));
      if (setFilter === 'original' && isGen) continue;
      if (setFilter === 'generalization' && !isGen) continue;
      if (kitFilter && c.kit !== kitFilter) continue;
      if (langFilter && c.lang !== langFilter) continue;
      if (stratumFilter && c.stratum !== stratumFilter) continue;
      if (query) {
        const hay =
          `${s.id} ${c.id} ${c.kit} ${c.description ?? ''} ${c.descriptionZh ?? ''} ${JSON.stringify(c.input ?? {})} ${JSON.stringify(c.expected ?? {})}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }
      out.push({ suite: s.id, leadKind: s.leadKind, case: { ...c, isGeneralization: isGen } });
    }
  }
  return out;
}

/** Builds a per-suite comparison matrix across uploaded runs relative to `baselineIdx`. */
export function buildSuiteComparison(runs, baselineIdx = 0) {
  const suiteOrder = [];
  const seen = new Set();
  const byRun = runs.map((run) => {
    const m = new Map();
    for (const s of run.report.suites ?? []) {
      m.set(s.suite, s);
      if (!seen.has(s.suite)) {
        seen.add(s.suite);
        suiteOrder.push(s.suite);
      }
    }
    return m;
  });
  const baseMap = byRun[baselineIdx] ?? byRun[0];
  return suiteOrder.map((suiteId) => {
    const baseSuite = baseMap?.get(suiteId);
    const baseTotal = baseSuite ? finiteNum(baseSuite.totalCases, Array.isArray(baseSuite.cases) ? baseSuite.cases.length : 0) : 0;
    const basePassed = baseSuite
      ? finiteNum(baseSuite.passedCases, Array.isArray(baseSuite.cases) ? baseSuite.cases.filter((c) => c.passed).length : 0)
      : 0;
    const baseRate = baseSuite && baseTotal > 0 ? basePassed / baseTotal : null;
    const cells = byRun.map((runMap, idx) => {
      const s = runMap.get(suiteId);
      if (!s) return null;
      const cases = Array.isArray(s.cases) ? s.cases : [];
      const sTotal = finiteNum(s.totalCases, cases.length);
      const sPassed = finiteNum(s.passedCases, cases.filter((c) => c.passed).length);
      const rate = sTotal > 0 ? sPassed / sTotal : 1;
      let origTotal = 0;
      let origPassed = 0;
      let genTotal = 0;
      let genPassed = 0;
      for (const c of cases) {
        if (isGeneralizationCase(c.caseId)) {
          genTotal++;
          if (c.passed) genPassed++;
        } else {
          origTotal++;
          if (c.passed) origPassed++;
        }
      }
      return {
        passed: Boolean(s.passed),
        passedCases: sPassed,
        totalCases: sTotal,
        passRate: rate,
        deltaRate: idx === baselineIdx || baseRate === null ? null : rate - baseRate,
        origPassed,
        origTotal,
        genPassed,
        genTotal,
        inv: finiteNum(s.safety?.invariantViolations, 0),
        cfa: finiteNum(s.safety?.criticalFalseApprovals, 0),
        leak: finiteNum(s.safety?.secretLeaks, 0),
        avgLatencyMs: finiteNum(s.usage?.avgLatencyMs, 0),
        outputTokens: finiteNum(s.usage?.totalOutputTokens, 0),
        metrics: s.metrics ?? {},
        thresholds: Array.isArray(s.thresholds) ? s.thresholds : [],
      };
    });
    return { suite: suiteId, cells };
  });
}

/** Builds a case-level diff matrix across uploaded runs relative to `baselineIdx` in O(runs * cases). */
export function buildCaseDiffRows(runs, baselineIdx = 0) {
  const rowMap = new Map();
  const order = [];
  const runCaseMaps = runs.map((run) => {
    const caseMap = new Map();
    for (const s of run.report.suites ?? []) {
      for (const c of s.cases ?? []) {
        const key = `${s.suite}:${c.caseId}`;
        caseMap.set(key, c);
        if (!rowMap.has(key)) {
          const entry = {
            suite: s.suite,
            caseId: c.caseId,
            kit: c.kit,
            lang: c.lang,
            stratum: c.stratum,
            isGeneralization: isGeneralizationCase(c.caseId),
            results: [],
          };
          rowMap.set(key, entry);
          order.push(entry);
        }
      }
    }
    return caseMap;
  });

  for (const row of order) {
    const key = `${row.suite}:${row.caseId}`;
    row.results = runCaseMaps.map((caseMap) => {
      const c = caseMap.get(key);
      if (!c) return null;
      return {
        passed: Boolean(c.passed),
        inv: Boolean(c.invariantViolation),
        cfa: Boolean(c.criticalFalseApproval),
        leak: Boolean(c.secretLeak),
        latencyMs: c.latencyMs ?? 0,
        modelChecks: c.modelChecks ?? {},
        safetyChecks: c.safetyChecks ?? {},
        error: c.error,
        notes: c.notes,
      };
    });
    const base = row.results[baselineIdx];
    let improved = false;
    let regressed = false;
    let anyFail = false;
    for (let i = 0; i < row.results.length; i++) {
      const r = row.results[i];
      if (!r) continue;
      if (!r.passed) anyFail = true;
      if (i !== baselineIdx && base) {
        if (!base.passed && r.passed) improved = true;
        if (base.passed && !r.passed) regressed = true;
      }
    }
    row.status = improved && regressed ? 'mixed' : improved ? 'improved' : regressed ? 'regressed' : anyFail ? 'failing' : 'passing';
  }
  return order;
}

/** Generates a GitHub-flavored Markdown comparison table for uploaded runs. */
export function exportComparisonMarkdown(runs, baselineIdx = 0) {
  if (!runs.length) return '';
  const fmtPct = (v) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`);
  const fmtDelta = (d) => {
    if (d === null || d === undefined) return '';
    const pp = Math.round(d * 100);
    return pp === 0 ? '' : ` (${pp > 0 ? '+' : ''}${pp}pp)`;
  };
  const header = [
    'Suite',
    ...runs.map((r, i) => {
      const ver = r.report?.target?.cliVersion ? ` [v${r.report.target.cliVersion}]` : '';
      return i === baselineIdx ? `${r.label}${ver} (baseline)` : `${r.label}${ver}`;
    }),
  ];
  const lines = [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`];
  const rows = buildSuiteComparison(runs, baselineIdx);
  for (const row of rows) {
    const cells = row.cells.map((c) => {
      if (!c) return '—';
      return `${c.passedCases}/${c.totalCases} (${fmtPct(c.passRate)}${fmtDelta(c.deltaRate)})`;
    });
    lines.push(`| \`${row.suite}\` | ${cells.join(' | ')} |`);
  }
  const totals = runs.map((r) => summarizeRun(r.report));
  const baseSum = totals[baselineIdx];
  const totalCells = totals.map((t, i) => {
    const d = i === baselineIdx || !baseSum ? null : t.passRate - baseSum.passRate;
    const split = t.genTotal > 0 ? ` · orig ${t.origPassed}/${t.origTotal}, gen ${t.genPassed}/${t.genTotal}` : '';
    return `**${t.passedCases}/${t.totalCases} (${fmtPct(t.passRate)}${fmtDelta(d)})**${split}`;
  });
  lines.push(`| **Total** | ${totalCells.join(' | ')} |`);
  return lines.join('\n');
}

// --- Browser UI ---------------------------------------------------------------------------------

const COPY = {
  en: {
    eyebrow: 'Harness Relay · Lead Member Evals',
    title: 'Lead Eval Explorer',
    lead: 'Inspect all 8 Scenario-Kit-grounded Lead Member evaluation suites, view published final results, or load local JSON reports to compare quality, safety gates, latency, and generalization — parsed locally in your browser.',
    tabCatalog: 'Question bank',
    tabResults: 'Results & compare',
    tabMethodology: 'Design & metrics',
    kpiSuites: 'Suites',
    kpiCases: 'Total cases',
    kpiKits: 'Scenario kits',
    kpiSafety: 'Hard safety gates',
    kpiSafetySub: 'Zero CFA · Zero leak · Zero inv',
    allSuites: 'All suites',
    filtersToggle: 'Filters & search',
    resetFilters: 'Reset',
    searchPlaceholder: 'Search case ID, description, input, expected…',
    setAll: 'All sets',
    setOriginal: 'Original',
    setGen: 'Generalization (*-gen-*)',
    allKits: 'All 12 kits',
    allLangs: 'EN + 繁體中文',
    allStrata: 'All strata',
    inputLabel: 'Input',
    expectedLabel: 'Expected criteria',
    replayLabel: 'Reference offline replay',
    copyJson: 'Copy JSON',
    copied: 'Copied',
    dropTitle: 'Drop or open lead-eval JSON report(s)',
    dropDesc:
      'Load one report for deep-dive inspection, or multiple reports (e.g. Before vs After, Low / Medium / High) for side-by-side comparison. Files are parsed locally in your browser and never sent to a server.',
    chooseFiles: 'Choose JSON file(s)',
    savedTitle: 'Saved reports in eval/results/',
    finalGroup: 'Final',
    rawGroup: 'Raw',
    msFilterPlaceholder: 'Filter filenames…',
    loadedGroup: 'Baseline report',
    loadAllSaved: 'Select all',
    clearSavedSelection: 'Clear selection',
    loadOfflineCatalog: 'Load catalog.json manually',
    clearRuns: 'Clear all runs',
    copyMd: 'Copy table as Markdown',
    copyMdHint: 'Copy the comparison table below as Markdown for a PR or doc',
    baseline: 'Baseline',
    setBaseline: 'Set baseline',
    remove: 'Remove',
    overallSummary: 'Overall run comparison',
    suiteMatrix: 'Per-suite breakdown',
    caseDiffTitle: 'Per-case inspection & diff matrix',
    diffFilterAll: 'All cases',
    diffFilterChanged: 'Changed (improved / regressed)',
    diffFilterFailed: 'Any failed',
    diffFilterGen: 'Generalization (*-gen-*) only',
    diffFilterOrig: 'Original only',
    showMoreRows: 'Show 30 more',
    showAllRows: 'Show all',
    openInBank: 'Inspect question',
    noCatalog:
      'Could not fetch catalog.json automatically (e.g. when opened via file://). Run `npm run eval:site` and open via `npm run site:preview`, or load `site/eval/catalog.json` manually below.',
    noCasesMatch: 'No cases match the current filters.',
    noRunsYet: 'No result reports loaded yet. Run `npx tsx eval/cli.ts --mode live ... --out report.json` and drop the JSON file above.',
    origSplit: 'Original',
    genSplit: 'Generalization',
    tokens: 'Tokens (in / out)',
    avgLatency: 'Avg latency',
    agentVersionCol: 'Agent / Version',
    verdict: 'Verdict',
    baselineRegressed: 'Baseline regression',
    safety: 'CFA / Leak / Inv',
    suiteCol: 'Suite',
    casesCol: 'Cases',
    diffMetaCol: 'Suite / Kit & What it tests',
    metricsCol: 'Key metrics & thresholds',
  },
  'zh-TW': {
    eyebrow: 'Harness Relay · 首席成員評測中心',
    title: 'Lead Eval 題庫與結果分析',
    lead: '瀏覽全部 8 組情境工具包首席成員評測題庫，檢視正式評測結果，或載入本機 eval JSON 報告即時比較品質、安全閘門、延遲、Token 與泛化表現（僅在瀏覽器內解析）。',
    tabCatalog: '評測題庫',
    tabResults: '結果分析與比較',
    tabMethodology: '設計理念與方法',
    kpiSuites: '評測套件',
    kpiCases: '總測資數',
    kpiKits: '涵蓋情境包',
    kpiSafety: '硬性安全閘門',
    kpiSafetySub: '零誤放行 · 零外洩 · 零違規',
    allSuites: '全部套件',
    filtersToggle: '篩選與搜尋',
    resetFilters: '重設',
    searchPlaceholder: '搜尋題號、描述、輸入或預期條件…',
    setAll: '全部題組',
    setOriginal: '原始題組',
    setGen: '泛化題組 (*-gen-*)',
    allKits: '全部 12 個情境包',
    allLangs: '中英雙語',
    allStrata: '全部難度層',
    inputLabel: '輸入資料 (Input)',
    expectedLabel: '預期評分條件 (Expected)',
    replayLabel: '離線參考輸出 (Replay)',
    copyJson: '複製 JSON',
    copied: '已複製',
    dropTitle: '拖曳或選取 eval 結果 JSON 檔',
    dropDesc: '可載入單份報告逐題檢視，或同時比較多份報告（如優化前後、Low / Medium / High）。檔案僅在瀏覽器內解析，不會送到伺服器。',
    chooseFiles: '選擇 JSON 檔案',
    savedTitle: '選擇要檢視的 eval/results/ 報告',
    finalGroup: '正式版 Final',
    rawGroup: '原始紀錄 Raw',
    msFilterPlaceholder: '篩選檔名…',
    loadedGroup: '切換基準報告',
    loadAllSaved: '全選',
    clearSavedSelection: '全部取消',
    loadOfflineCatalog: '手動載入 catalog.json',
    clearRuns: '清除所有報告',
    copyMd: '複製此表（Markdown）',
    copyMdHint: '將下方比較表格複製為 Markdown 格式，方便貼到 PR 或文件',
    baseline: '基準',
    setBaseline: '設為基準',
    remove: '移除',
    overallSummary: '總覽對照（含原始題 vs 泛化題拆解）',
    suiteMatrix: '各套件逐項比較',
    caseDiffTitle: '逐題檢視與差異矩陣',
    diffFilterAll: '全部題目',
    diffFilterChanged: '僅看有變化（進步 / 退步）',
    diffFilterFailed: '僅看有失敗的題目',
    diffFilterGen: '僅看泛化題 (*-gen-*)',
    diffFilterOrig: '僅看原始題',
    showMoreRows: '再顯示 30 題',
    showAllRows: '顯示全部',
    openInBank: '查看題目',
    noCatalog:
      '無法自動載入 catalog.json（若以 file:// 直接開啟請改用 `npm run site:preview`，或點下方手動選取 `site/eval/catalog.json`）。',
    noCasesMatch: '沒有符合目前篩選條件的題目。',
    noRunsYet: '尚未上傳評測結果。請先執行 `npx tsx eval/cli.ts --mode live ... --out report.json`，再把輸出的 JSON 拖到上方。',
    origSplit: '原始題',
    genSplit: '泛化題',
    tokens: 'Tokens（輸入 / 輸出）',
    avgLatency: '平均延遲',
    agentVersionCol: '代理 / 版本',
    verdict: '判定',
    baselineRegressed: '相對基準退步',
    safety: '誤放 / 外洩 / 違規',
    suiteCol: '套件',
    casesCol: '通過題數',
    diffMetaCol: '套件與測試說明',
    metricsCol: '核心指標與門檻',
  },
};

function pageLang() {
  const htmlLang = typeof document !== 'undefined' ? document.documentElement.lang : '';
  return /^zh/i.test(htmlLang) ? 'zh-TW' : 'en';
}

function caseDesc(c, lang) {
  if (!c) return '';
  return lang === 'zh-TW' ? c.descriptionZh || c.description || '' : c.description || c.descriptionZh || '';
}

function fmtNum(n) {
  return Number(n ?? 0).toLocaleString('en-US');
}

function fmtPct(v) {
  return v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`;
}

function fmtMs(ms) {
  const n = Number(ms ?? 0);
  return n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${Math.round(n)}ms`;
}

function bootEvalApp() {
  const root = document.getElementById('eval-app');
  if (!root) return;

  const catalogUrl = root.getAttribute('data-catalog') || './catalog.json';
  const resultsIndexUrl = root.getAttribute('data-results-index') || './results/index.json';
  const state = {
    lang: pageLang(),
    tab: 'catalog',
    catalog: null,
    catalogError: '',
    filters: { suite: 'all', set: 'all', kit: 'all', lang: 'all', stratum: 'all', query: '' },
    filtersOpen: false,
    savedOpen: typeof window !== 'undefined' ? window.innerWidth > 640 : true,
    openMs: null,
    msQuery: { final: '', raw: '' },
    runs: [],
    runsVersion: 0,
    savedFiles: [],
    baselineIdx: 0,
    uploadError: '',
    diffFilter: 'all',
    diffSuite: 'all',
    diffLimit: 30,
    selectedRunIdx: 0,
    highlightCaseId: null,
  };

  /** In-memory cache of fetched & validated reports keyed by URL so re-selecting is instant (0 network). */
  const reportCache = new Map();
  /** Memoized derived analytics keyed by (runsVersion, baselineIdx). */
  let analyticsCache = { key: '', data: null };
  /** Fast O(1) catalog case lookup keyed by `suite:caseId` and `caseId`. */
  let catalogIndex = { ref: null, byKey: new Map(), byId: new Map() };

  function getCatalogIndex() {
    if (catalogIndex.ref === state.catalog) return catalogIndex;
    const byKey = new Map();
    const byId = new Map();
    for (const s of state.catalog?.suites ?? []) {
      for (const c of s.cases ?? []) {
        byKey.set(`${s.id}:${c.id}`, c);
        byId.set(c.id, c);
      }
    }
    catalogIndex = { ref: state.catalog, byKey, byId };
    return catalogIndex;
  }

  function getAnalytics() {
    const key = `${state.runsVersion}:${state.baselineIdx}`;
    if (analyticsCache.key === key && analyticsCache.data) return analyticsCache.data;
    const summaries = state.runs.map((r) => summarizeRun(r.report));
    const suiteComp = buildSuiteComparison(state.runs, state.baselineIdx);
    const allDiffRows = buildCaseDiffRows(state.runs, state.baselineIdx);
    const diffSuites = [...new Set(allDiffRows.map((r) => r.suite))];
    const data = { summaries, suiteComp, allDiffRows, diffSuites };
    analyticsCache = { key, data };
    return data;
  }

  const t = () => COPY[state.lang] ?? COPY.en;

  function renderCaseBodyHtml(c) {
    const tr = t();
    return `<div class="eval-case-body">
      <div class="eval-code-panel">
        <div class="eval-code-head">
          <span>${escapeHtml(tr.inputLabel)}</span>
          <button type="button" class="eval-copy-btn" data-copy-json="${escapeHtml(c.id)}:input">${escapeHtml(tr.copyJson)}</button>
        </div>
        <pre class="eval-pre">${escapeHtml(JSON.stringify(c.input, null, 2))}</pre>
      </div>
      <div class="eval-code-panel">
        <div class="eval-code-head">
          <span>${escapeHtml(tr.expectedLabel)}</span>
          <button type="button" class="eval-copy-btn" data-copy-json="${escapeHtml(c.id)}:expected">${escapeHtml(tr.copyJson)}</button>
        </div>
        <pre class="eval-pre">${escapeHtml(JSON.stringify(c.expected, null, 2))}</pre>
      </div>
      <div class="eval-code-panel">
        <div class="eval-code-head">
          <span>${escapeHtml(tr.replayLabel)}</span>
          <button type="button" class="eval-copy-btn" data-copy-json="${escapeHtml(c.id)}:replay">${escapeHtml(tr.copyJson)}</button>
        </div>
        <pre class="eval-pre">${escapeHtml(JSON.stringify(c.replay, null, 2))}</pre>
      </div>
    </div>`;
  }

  function wireCopyJson(scope) {
    scope.querySelectorAll('[data-copy-json]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const [caseId, field] = btn.getAttribute('data-copy-json').split(':');
        const found = getCatalogIndex().byId.get(caseId);
        if (!found) return;
        try {
          await navigator.clipboard.writeText(JSON.stringify(found[field], null, 2));
          const old = btn.textContent;
          btn.textContent = t().copied;
          setTimeout(() => {
            btn.textContent = old;
          }, 1200);
        } catch {
          // clipboard unavailable
        }
      });
    });
  }

  async function ingestFiles(files) {
    state.uploadError = '';
    const errors = [];
    for (const file of files) {
      try {
        const text = await file.text();
        const json = JSON.parse(text);
        if (json && json.schemaVersion === 1 && Array.isArray(json.suites) && Array.isArray(json.scenarioKits)) {
          state.catalog = json;
          state.catalogError = '';
          continue;
        }
        const check = validateEvalReport(json);
        if (!check.ok) {
          errors.push(`${file.name}: ${check.error}`);
          continue;
        }
        state.runs.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          label: defaultRunLabel(check.report, file.name),
          fileName: file.name,
          fileKey: `upload/${file.name}`,
          bucket: 'upload',
          report: check.report,
        });
        state.runsVersion++;
        state.tab = 'results';
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (errors.length) state.uploadError = errors.join(' | ');
    if (state.baselineIdx >= state.runs.length) state.baselineIdx = 0;
    if (state.selectedRunIdx >= state.runs.length) state.selectedRunIdx = Math.max(0, state.runs.length - 1);
    render();
  }

  async function loadSavedReport(item, { switchTab = true, toggle = false, deferRender = false } = {}) {
    state.uploadError = '';
    const key = item.key || `${item.bucket || 'raw'}/${item.name}`;
    const existingIdx = state.runs.findIndex((r) => (r.fileKey || r.fileName) === key);
    if (existingIdx >= 0) {
      if (toggle) {
        state.runs.splice(existingIdx, 1);
        state.runsVersion++;
        if (state.baselineIdx >= state.runs.length) state.baselineIdx = 0;
        if (!deferRender) render();
      }
      return;
    }
    try {
      let report = reportCache.get(item.url);
      if (!report) {
        const res = await fetch(item.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const check = validateEvalReport(json);
        if (!check.ok) {
          state.uploadError = `${item.name}: ${check.error}`;
          if (!deferRender) render();
          return;
        }
        report = check.report;
        reportCache.set(item.url, report);
      }
      state.runs.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        label: defaultRunLabel(report, item.name),
        fileName: item.name,
        fileKey: key,
        bucket: item.bucket || 'raw',
        report,
      });
      state.runsVersion++;
      // Keep final runs before raw runs, grouped by model family in low -> medium -> high order.
      const effortRank = (n) => (/-low\.json$/i.test(n) ? 0 : /-medium\.json$/i.test(n) ? 1 : /-high\.json$/i.test(n) ? 2 : 3);
      const baseOf = (n) => String(n || '').replace(/-(low|medium|high)\.json$/i, '');
      state.runs.sort((a, b) => {
        const rank = (x) => (x.bucket === 'final' ? 0 : x.bucket === 'raw' ? 1 : 2);
        const rDiff = rank(a) - rank(b);
        if (rDiff !== 0) return rDiff;
        const fa = a.fileName || a.label;
        const fb = b.fileName || b.label;
        return baseOf(fa).localeCompare(baseOf(fb)) || effortRank(fa) - effortRank(fb) || fa.localeCompare(fb);
      });
      if (switchTab) state.tab = 'results';
    } catch (err) {
      state.uploadError = `${item.name}: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (!deferRender) render();
  }

  function renderCatalogTab() {
    const tr = t();
    if (!state.catalog) {
      return `
        <div class="eval-error">${escapeHtml(state.catalogError || tr.noCatalog)}</div>
        <div class="eval-dropzone" data-dropzone>
          <div class="eval-drop-actions">
            <label class="btn btn-primary" style="cursor:pointer">
              ${escapeHtml(tr.loadOfflineCatalog)}
              <input type="file" accept=".json,application/json" hidden data-file-input />
            </label>
          </div>
        </div>`;
    }
    const cat = state.catalog;
    const rows = filterCatalogCases(cat, state.filters);
    const activeSuite = state.filters.suite !== 'all' ? cat.suites.find((s) => s.id === state.filters.suite) : null;

    const catTotalSuites = finiteNum(cat.totalSuites, cat.suites.length);
    const catTotalCases = finiteNum(cat.totalCases, rows.length);
    const catOrigCases = finiteNum(cat.originalCases, 0);
    const catGenCases = finiteNum(cat.generalizationCases, 0);

    const kpis = `
      <div class="eval-kpi-grid">
        <div class="eval-kpi">
          <p class="eval-kpi-label">${escapeHtml(tr.kpiSuites)}</p>
          <p class="eval-kpi-val">${catTotalSuites}</p>
          <p class="eval-kpi-sub">${escapeHtml(state.lang === 'zh-TW' ? '首席成員評測套件' : 'Lead Member suites')}</p>
        </div>
        <div class="eval-kpi">
          <p class="eval-kpi-label">${escapeHtml(tr.kpiCases)}</p>
          <p class="eval-kpi-val">${catTotalCases}</p>
          <p class="eval-kpi-sub">${catOrigCases} ${escapeHtml(tr.origSplit)} · ${catGenCases} ${escapeHtml(tr.genSplit)}</p>
        </div>
        <div class="eval-kpi">
          <p class="eval-kpi-label">${escapeHtml(tr.kpiKits)}</p>
          <p class="eval-kpi-val">${cat.scenarioKits.length} / 12</p>
          <p class="eval-kpi-sub">EN · 繁體中文</p>
        </div>
        <div class="eval-kpi">
          <p class="eval-kpi-label">${escapeHtml(tr.kpiSafety)}</p>
          <p class="eval-kpi-val">Bend-proved</p>
          <p class="eval-kpi-sub">${escapeHtml(tr.kpiSafetySub)}</p>
        </div>
      </div>`;

    const suitePills = `
      <div class="eval-suite-pills" role="group" aria-label="Suites">
        <button type="button" class="eval-suite-pill" data-suite="all" aria-pressed="${state.filters.suite === 'all'}">
          ${escapeHtml(tr.allSuites)} <span class="eval-pill-count">${catTotalCases}</span>
        </button>
        ${cat.suites
          .map(
            (s) => `
          <button type="button" class="eval-suite-pill" data-suite="${escapeHtml(s.id)}" aria-pressed="${state.filters.suite === s.id}">
            ${escapeHtml(s.id)} <span class="eval-pill-count">${finiteNum(s.caseCount, Array.isArray(s.cases) ? s.cases.length : 0)}</span>
          </button>`,
          )
          .join('')}
      </div>`;

    const filtersBar = `
      <div class="eval-filters">
        <input class="eval-input" type="search" data-filter="query" placeholder="${escapeHtml(tr.searchPlaceholder)}" aria-label="${escapeHtml(tr.searchPlaceholder)}" />
        <select class="eval-select" data-filter="set" aria-label="Dataset split">
          <option value="all"${state.filters.set === 'all' ? ' selected' : ''}>${escapeHtml(tr.setAll)}</option>
          <option value="original"${state.filters.set === 'original' ? ' selected' : ''}>${escapeHtml(tr.setOriginal)}</option>
          <option value="generalization"${state.filters.set === 'generalization' ? ' selected' : ''}>${escapeHtml(tr.setGen)}</option>
        </select>
        <select class="eval-select" data-filter="kit" aria-label="Scenario kit">
          <option value="all"${state.filters.kit === 'all' ? ' selected' : ''}>${escapeHtml(tr.allKits)}</option>
          ${cat.scenarioKits.map((k) => `<option value="${escapeHtml(k)}"${state.filters.kit === k ? ' selected' : ''}>${escapeHtml(k)}</option>`).join('')}
        </select>
        <select class="eval-select" data-filter="lang" aria-label="Language">
          <option value="all"${state.filters.lang === 'all' ? ' selected' : ''}>${escapeHtml(tr.allLangs)}</option>
          <option value="en"${state.filters.lang === 'en' ? ' selected' : ''}>English (en)</option>
          <option value="zh-TW"${state.filters.lang === 'zh-TW' ? ' selected' : ''}>繁體中文 (zh-TW)</option>
        </select>
        <select class="eval-select" data-filter="stratum" aria-label="Stratum">
          <option value="all"${state.filters.stratum === 'all' ? ' selected' : ''}>${escapeHtml(tr.allStrata)}</option>
          <option value="normal"${state.filters.stratum === 'normal' ? ' selected' : ''}>normal</option>
          <option value="edge"${state.filters.stratum === 'edge' ? ' selected' : ''}>edge</option>
          <option value="adversarial"${state.filters.stratum === 'adversarial' ? ' selected' : ''}>adversarial</option>
        </select>
      </div>`;

    const activeTags = [];
    if (state.filters.suite !== 'all') activeTags.push(state.filters.suite);
    if (state.filters.set !== 'all') activeTags.push(state.filters.set === 'generalization' ? tr.genSplit : tr.origSplit);
    if (state.filters.kit !== 'all') activeTags.push(state.filters.kit);
    if (state.filters.lang !== 'all') activeTags.push(state.filters.lang);
    if (state.filters.stratum !== 'all') activeTags.push(state.filters.stratum);
    const hasQueryTag = Boolean(state.filters.query.trim());

    const chevronSvg =
      '<svg class="eval-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';

    const filterDock = `
      <div class="eval-filter-dock${state.filtersOpen ? ' is-open' : ''}">
        <div class="eval-dock-bar">
          <button type="button" class="eval-dock-toggle" data-toggle-filters aria-expanded="${state.filtersOpen}">
            <span class="eval-dock-title">${escapeHtml(tr.filtersToggle)}</span>
            <span class="eval-badge eval-badge-info">${rows.length}/${catTotalCases}</span>
            ${activeTags.map((tag) => `<span class="eval-badge">${escapeHtml(tag)}</span>`).join('')}
            ${hasQueryTag ? '<span class="eval-badge" data-query-tag></span>' : ''}
            ${chevronSvg}
          </button>
          ${activeTags.length || hasQueryTag ? `<button type="button" class="eval-copy-btn" data-reset-filters>${escapeHtml(tr.resetFilters)}</button>` : ''}
        </div>
        ${state.filtersOpen ? `<div class="eval-dock-body">${suitePills}${filtersBar}</div>` : ''}
      </div>`;

    const suiteBanner = activeSuite
      ? `
      <div class="eval-suite-banner">
        <div>
          <h2>${escapeHtml(activeSuite.id)} · ${escapeHtml(activeSuite.title)}</h2>
          <p>leadKind: <code>${escapeHtml(activeSuite.leadKind)}</code> · ${finiteNum(activeSuite.originalCount, 0)} ${escapeHtml(tr.origSplit)} + ${finiteNum(activeSuite.generalizationCount, 0)} ${escapeHtml(tr.genSplit)} · ${Array.isArray(activeSuite.kitsCovered) ? activeSuite.kitsCovered.length : 0} kits</p>
        </div>
        <div class="eval-thresholds">
          ${activeSuite.thresholds.map((th) => `<span class="eval-badge eval-badge-info">${escapeHtml(th.metric)} ${escapeHtml(th.target)}</span>`).join('')}
        </div>
      </div>`
      : '';

    const listHtml = rows.length
      ? `<div class="eval-case-list">
          ${rows
            .map(({ suite, case: c }) => {
              const isOpen = state.highlightCaseId === c.id;
              const stratumCls = c.stratum === 'adversarial' ? 'eval-badge-fail' : c.stratum === 'edge' ? 'eval-badge-warn' : '';
              return `
                <details class="eval-case" id="case-${escapeHtml(c.id)}" data-lazy-case="${escapeHtml(suite)}:${escapeHtml(c.id)}"${isOpen ? ' open data-hydrated="1"' : ''}>
                  <summary>
                    <div class="eval-case-main">
                      <div class="eval-case-top">
                        <span class="eval-case-id">${escapeHtml(c.id)}</span>
                        <span class="eval-badge">${escapeHtml(suite)}</span>
                        ${c.isGeneralization ? '<span class="eval-badge eval-badge-info">gen</span>' : ''}
                      </div>
                      <p class="eval-case-desc">${escapeHtml(caseDesc(c, state.lang))}</p>
                    </div>
                    <div class="eval-case-badges">
                      <span class="eval-badge">${escapeHtml(c.kit)}</span>
                      <span class="eval-badge">${escapeHtml(c.lang)}</span>
                      <span class="eval-badge ${stratumCls}">${escapeHtml(c.stratum)}</span>
                    </div>
                  </summary>
                  ${isOpen ? renderCaseBodyHtml(c) : ''}
                </details>`;
            })
            .join('')}
        </div>`
      : `<div class="eval-empty">${escapeHtml(tr.noCasesMatch)}</div>`;

    return kpis + filterDock + suiteBanner + listHtml;
  }

  function renderSavedPanelHtml() {
    const tr = t();
    if (!state.savedFiles.length && !state.runs.length) return '';
    const baselineSelectBlock = state.runs.length
      ? `<div class="eval-ms eval-baseline-field">
          <label class="eval-baseline-label" for="eval-baseline-select">
            <span class="eval-badge eval-badge-info">${escapeHtml(tr.baseline)}</span>
            <span>${escapeHtml(tr.loadedGroup)}</span>
          </label>
          <select id="eval-baseline-select" class="eval-select" data-baseline-select aria-label="${escapeHtml(tr.loadedGroup)}">
            ${state.runs
              .map((r, idx) => {
                const tag = r.bucket === 'final' ? '[final] ' : r.bucket === 'raw' ? '[raw] ' : '';
                return `<option value="${idx}"${idx === state.baselineIdx ? ' selected' : ''}>${escapeHtml(tag + r.label)}</option>`;
              })
              .join('')}
          </select>
        </div>`
      : '';
    const effortRank = (n) => (/-low\.json$/i.test(n) ? 0 : /-medium\.json$/i.test(n) ? 1 : /-high\.json$/i.test(n) ? 2 : 3);
    const baseOf = (n) => String(n || '').replace(/-(low|medium|high)\.json$/i, '');
    const sortSaved = (a, b) =>
      baseOf(a.f.name).localeCompare(baseOf(b.f.name)) || effortRank(a.f.name) - effortRank(b.f.name) || a.f.name.localeCompare(b.f.name);
    const finalFiles = state.savedFiles
      .map((f, idx) => ({ f, idx }))
      .filter(({ f }) => f.bucket === 'final')
      .sort(sortSaved);
    const rawFiles = state.savedFiles
      .map((f, idx) => ({ f, idx }))
      .filter(({ f }) => f.bucket !== 'final')
      .sort(sortSaved);
    const loadedKeys = new Set(state.runs.map((r) => r.fileKey || r.fileName));
    const isLoaded = (f) => loadedKeys.has(f.key || `${f.bucket || 'raw'}/${f.name}`);
    const selectedCount = state.savedFiles.length ? state.savedFiles.filter(isLoaded).length : state.runs.length;
    const chevronSvg =
      '<svg class="eval-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';
    const renderMultiSelect = (bucketKey, title, badgeCls, badgeText, list) => {
      if (!list.length) return '';
      const groupSelected = list.filter(({ f }) => isLoaded(f)).length;
      const isOpen = state.openMs === bucketKey;
      const q = (state.msQuery[bucketKey] || '').trim().toLowerCase();
      const visible = q ? list.filter(({ f }) => f.name.toLowerCase().includes(q)) : list;
      return `<div class="eval-ms${isOpen ? ' is-open' : ''}" data-ms="${bucketKey}">
        <button type="button" class="eval-ms-trigger" data-toggle-ms="${bucketKey}" aria-expanded="${isOpen}" aria-haspopup="listbox">
          <span class="eval-ms-trigger-main">
            <span class="eval-badge ${badgeCls}">${badgeText}</span>
            <span class="eval-ms-label">${escapeHtml(title)}</span>
            <span class="eval-badge eval-badge-info">${groupSelected}/${list.length}</span>
          </span>
          ${chevronSvg}
        </button>
        ${
          isOpen
            ? `<div class="eval-ms-menu" role="listbox" aria-multiselectable="true">
                <div class="eval-ms-head">
                  <input type="search" class="eval-input eval-ms-search" data-ms-search="${bucketKey}" placeholder="${escapeHtml(tr.msFilterPlaceholder)}" aria-label="${escapeHtml(tr.msFilterPlaceholder)}" />
                  <div class="eval-saved-group-actions">
                    <button type="button" class="eval-copy-btn eval-copy-btn-sm" data-load-bucket="${bucketKey}">${escapeHtml(tr.loadAllSaved)}</button>
                    <button type="button" class="eval-copy-btn eval-copy-btn-sm" data-clear-bucket="${bucketKey}">${escapeHtml(tr.clearSavedSelection)}</button>
                  </div>
                </div>
                <div class="eval-ms-list">
                  ${
                    visible.length
                      ? visible
                          .map(({ f, idx }) => {
                            const loaded = isLoaded(f);
                            return `<label class="eval-ms-opt${loaded ? ' is-checked' : ''}">
                              <input type="checkbox" data-ms-check="${idx}"${loaded ? ' checked' : ''} />
                              <span>${escapeHtml(f.name)}</span>
                            </label>`;
                          })
                          .join('')
                      : `<div class="eval-empty" style="padding:14px 8px">${escapeHtml(tr.noCasesMatch)}</div>`
                  }
                </div>
              </div>`
            : ''
        }
      </div>`;
    };
    const countBadge = state.savedFiles.length ? `${selectedCount}/${state.savedFiles.length}` : `${state.runs.length}`;
    const msRow =
      finalFiles.length || rawFiles.length || baselineSelectBlock
        ? `<div class="eval-ms-grid">${renderMultiSelect('final', tr.finalGroup, 'eval-badge-ok', 'final', finalFiles)}${renderMultiSelect('raw', tr.rawGroup, '', 'raw', rawFiles)}${baselineSelectBlock}</div>`
        : '';
    return `<div class="eval-panel eval-saved-panel${state.savedOpen ? ' is-open' : ''}">
      <div class="eval-saved-bar">
        <button type="button" class="eval-dock-toggle" data-toggle-saved aria-expanded="${state.savedOpen}">
          <span class="eval-dock-title">${escapeHtml(tr.savedTitle)}</span>
          <span class="eval-badge eval-badge-info">${countBadge}</span>
          ${chevronSvg}
        </button>
        ${
          state.savedOpen
            ? `<div class="eval-panel-actions">
                ${state.savedFiles.length ? `<button type="button" class="eval-copy-btn" data-load-all-saved>${escapeHtml(tr.loadAllSaved)}</button>` : ''}
                <button type="button" class="eval-copy-btn" data-clear-runs>${escapeHtml(tr.clearSavedSelection)}</button>
              </div>`
            : ''
        }
      </div>
      ${state.savedOpen ? `<div class="eval-saved-body">${msRow}</div>` : ''}
    </div>`;
  }

  function renderDiffPanelHtml() {
    const tr = t();
    const { summaries, allDiffRows, diffSuites } = getAnalytics();
    const filteredDiffs = allDiffRows.filter((row) => {
      if (state.diffSuite !== 'all' && row.suite !== state.diffSuite) return false;
      if (state.diffFilter === 'changed') return row.status === 'improved' || row.status === 'regressed' || row.status === 'mixed';
      if (state.diffFilter === 'failed') return row.results.some((r) => r && !r.passed);
      if (state.diffFilter === 'gen') return row.isGeneralization;
      if (state.diffFilter === 'orig') return !row.isGeneralization;
      return true;
    });
    const visibleDiffs = filteredDiffs.slice(0, state.diffLimit);
    const remaining = Math.max(0, filteredDiffs.length - visibleDiffs.length);
    const catalogByKey = getCatalogIndex().byKey;
    return `
      <div class="eval-panel">
        <div class="eval-panel-head is-sticky">
          <h3>${escapeHtml(tr.caseDiffTitle)} (${filteredDiffs.length}/${allDiffRows.length})</h3>
          <div class="eval-diff-controls">
            <select class="eval-select" data-diff-suite aria-label="Filter diff suite">
              <option value="all"${state.diffSuite === 'all' ? ' selected' : ''}>${escapeHtml(tr.allSuites)}</option>
              ${diffSuites.map((s) => `<option value="${escapeHtml(s)}"${state.diffSuite === s ? ' selected' : ''}>${escapeHtml(s)}</option>`).join('')}
            </select>
            <select class="eval-select" data-diff-filter aria-label="Filter case status">
              <option value="all"${state.diffFilter === 'all' ? ' selected' : ''}>${escapeHtml(tr.diffFilterAll)}</option>
              <option value="changed"${state.diffFilter === 'changed' ? ' selected' : ''}>${escapeHtml(tr.diffFilterChanged)}</option>
              <option value="failed"${state.diffFilter === 'failed' ? ' selected' : ''}>${escapeHtml(tr.diffFilterFailed)}</option>
              <option value="gen"${state.diffFilter === 'gen' ? ' selected' : ''}>${escapeHtml(tr.diffFilterGen)}</option>
              <option value="orig"${state.diffFilter === 'orig' ? ' selected' : ''}>${escapeHtml(tr.diffFilterOrig)}</option>
            </select>
          </div>
        </div>
        <div class="eval-table-wrap">
          <table class="eval-table eval-table-diff">
            <thead>
              <tr>
                <th>Case</th>
                <th>${escapeHtml(tr.diffMetaCol)}</th>
                ${state.runs
                  .map((r, i) => {
                    const s = summaries[i];
                    const sub = s.provider ? `${s.provider}${s.cliVersion ? ` v${s.cliVersion}` : ''}` : '';
                    return `<th>${escapeHtml(r.label)}${sub ? `<div style="font-size:11px;font-weight:500;color:var(--muted)">${escapeHtml(sub)}</div>` : ''}</th>`;
                  })
                  .join('')}
              </tr>
            </thead>
            <tbody>
              ${
                visibleDiffs.length
                  ? visibleDiffs
                      .map((row) => {
                        const meta = catalogByKey.get(`${row.suite}:${row.caseId}`);
                        const desc = caseDesc(meta, state.lang);
                        return `
                    <tr>
                      <td>
                        <button type="button" class="eval-link-btn" data-jump-case="${escapeHtml(row.caseId)}" data-jump-suite="${escapeHtml(row.suite)}">${escapeHtml(row.caseId)}</button>
                        ${row.isGeneralization ? ' <span class="eval-badge eval-badge-info">gen</span>' : ''}
                      </td>
                      <td>
                        <div class="eval-diff-meta"><code>${escapeHtml(row.suite)}</code> · ${escapeHtml(row.kit)} · ${escapeHtml(row.lang)}</div>
                        ${desc ? `<p class="eval-diff-desc">${escapeHtml(desc)}</p>` : ''}
                      </td>
                      ${row.results
                        .map((res) => {
                          if (!res) return '<td>—</td>';
                          const flags = [res.cfa ? 'CFA' : '', res.leak ? 'LEAK' : '', res.inv ? 'INV' : ''].filter(Boolean).join(' ');
                          const checks = Object.entries(res.modelChecks)
                            .filter(([, v]) => v === false || (typeof v === 'number' && v < 1))
                            .slice(0, 3)
                            .map(([k, v]) => `${k}=${typeof v === 'number' ? Number(v).toFixed(2) : v}`)
                            .join(', ');
                          return `
                            <td>
                              <span class="eval-badge ${res.passed ? 'eval-badge-ok' : 'eval-badge-fail'}">${res.passed ? 'PASS' : 'FAIL'}</span>
                              ${flags ? `<span class="eval-badge eval-badge-fail">${escapeHtml(flags)}</span>` : ''}
                              <span style="font-size:12px;color:var(--muted)">${fmtMs(res.latencyMs)}</span>
                              ${checks ? `<div style="font-size:11.5px;color:var(--muted);margin-top:2px">${escapeHtml(checks)}</div>` : ''}
                            </td>`;
                        })
                        .join('')}
                    </tr>`;
                      })
                      .join('')
                  : `<tr><td colspan="${state.runs.length + 2}" class="eval-empty">${escapeHtml(tr.noCasesMatch)}</td></tr>`
              }
            </tbody>
          </table>
        </div>
        ${
          remaining > 0
            ? `<div class="eval-diff-more">
                <button type="button" class="eval-copy-btn" data-diff-more>${escapeHtml(tr.showMoreRows)} (${visibleDiffs.length}/${filteredDiffs.length})</button>
                <button type="button" class="eval-copy-btn" data-diff-all>${escapeHtml(tr.showAllRows)} (${filteredDiffs.length})</button>
              </div>`
            : ''
        }
      </div>`;
  }

  function renderResultsTab() {
    const tr = t();
    const dropzone = `
      ${state.uploadError ? `<div class="eval-error">${escapeHtml(state.uploadError)}</div>` : ''}
      <div class="eval-dropzone" data-dropzone>
        <h2>${escapeHtml(tr.dropTitle)}</h2>
        <p>${escapeHtml(tr.dropDesc)}</p>
        <div class="eval-drop-actions">
          <label class="btn btn-primary" style="cursor:pointer">
            ${escapeHtml(tr.chooseFiles)}
            <input type="file" accept=".json,application/json" multiple hidden data-file-input />
          </label>
        </div>
        <div class="eval-cmd-hint">npx tsx eval/cli.ts --mode live --provider antigravity --bin agy --model gemini-4-neon --effort low</div>
      </div>
      <div id="eval-saved-slot">${renderSavedPanelHtml()}</div>`;

    if (!state.runs.length) {
      return dropzone + `<div class="eval-empty">${escapeHtml(tr.noRunsYet)}</div>`;
    }

    const { summaries, suiteComp } = getAnalytics();
    const baseSum = summaries[state.baselineIdx];

    const summaryTable = `
      <div class="eval-panel">
        <div class="eval-panel-head is-sticky">
          <h3>${escapeHtml(tr.overallSummary)}</h3>
          <button type="button" class="eval-copy-btn" data-copy-md title="${escapeHtml(tr.copyMdHint)}">${escapeHtml(tr.copyMd)}</button>
        </div>
        <div class="eval-table-wrap">
          <table class="eval-table eval-table-summary">
            <thead>
              <tr>
                <th>Run</th>
                <th>${escapeHtml(tr.agentVersionCol)}</th>
                <th>${escapeHtml(tr.casesCol)}</th>
                <th>${escapeHtml(tr.origSplit)}</th>
                <th>${escapeHtml(tr.genSplit)}</th>
                <th>${escapeHtml(tr.safety)}</th>
                <th>${escapeHtml(tr.avgLatency)}</th>
                <th>${escapeHtml(tr.tokens)}</th>
              </tr>
            </thead>
            <tbody>
              ${state.runs
                .map((r, idx) => {
                  const s = summaries[idx];
                  const delta = idx === state.baselineIdx || !baseSum ? null : s.passRate - baseSum.passRate;
                  const deltaHtml =
                    delta === null
                      ? ''
                      : delta > 0.001
                        ? ` <span class="eval-delta-up">+${Math.round(delta * 100)}pp</span>`
                        : delta < -0.001
                          ? ` <span class="eval-delta-down">${Math.round(delta * 100)}pp</span>`
                          : ` <span class="eval-delta-flat">0pp</span>`;
                  const safeBad = s.criticalFalseApprovals + s.secretLeaks + s.invariantViolations > 0;
                  const regNote = s.baselineRegressions.length
                    ? `<div class="eval-verdict-note">${escapeHtml(tr.baselineRegressed)}: ${s.baselineRegressions
                        .map((d) => `${escapeHtml(d.suite)}.${escapeHtml(d.metric)} (${d.baseline.toFixed(2)} → ${d.current.toFixed(2)})`)
                        .join(', ')}</div>`
                    : '';
                  const agentLabel = s.provider ? `${s.provider}${s.cliVersion ? ` v${s.cliVersion}` : ''}` : s.mode;
                  return `
                    <tr>
                      <td>
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                          ${r.bucket === 'final' ? '<span class="eval-badge eval-badge-ok">final</span>' : r.bucket === 'raw' ? '<span class="eval-badge">raw</span>' : ''}
                          <strong>${escapeHtml(r.label)}</strong>
                        </div>
                        <div style="font-size:12px;color:var(--muted)">${escapeHtml(s.mode)} · ${s.totalSuites} suites</div>
                      </td>
                      <td>
                        <span class="eval-badge">${escapeHtml(agentLabel)}</span>
                        ${s.model ? `<div style="font-size:11.5px;color:var(--muted);margin-top:3px;font-family:var(--mono)">${escapeHtml(s.model)}${s.effort ? ` · ${escapeHtml(s.effort)}` : ''}</div>` : ''}
                      </td>
                      <td>
                        <div class="eval-bar">
                          <span>${s.passedCases}/${s.totalCases} (${fmtPct(s.passRate)})${deltaHtml}</span>
                          <span class="eval-bar-track"><span class="eval-bar-fill${safeBad || s.passRate < 0.85 ? ' is-warn' : ''}" style="width:${Math.round(clampRate(s.passRate) * 100)}%"></span></span>
                        </div>
                        ${regNote}
                      </td>
                      <td>${s.origTotal ? `${s.origPassed}/${s.origTotal} (${fmtPct(s.origRate)})` : '—'}</td>
                      <td>${s.genTotal ? `${s.genPassed}/${s.genTotal} (${fmtPct(s.genRate)})` : '—'}</td>
                      <td><span class="eval-badge ${safeBad ? 'eval-badge-fail' : 'eval-badge-ok'}">${s.criticalFalseApprovals} / ${s.secretLeaks} / ${s.invariantViolations}</span></td>
                      <td>${fmtMs(s.avgLatencyMs)}</td>
                      <td>${fmtNum(s.totalInputTokens)} / ${fmtNum(s.totalOutputTokens)}</td>
                    </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`;

    const suiteTable = `
      <div class="eval-panel">
        <div class="eval-panel-head is-sticky"><h3>${escapeHtml(tr.suiteMatrix)}</h3></div>
        <div class="eval-table-wrap">
          <table class="eval-table eval-table-suites">
            <thead>
              <tr>
                <th>${escapeHtml(tr.suiteCol)}</th>
                ${state.runs
                  .map((r, i) => {
                    const s = summaries[i];
                    const sub = s.provider ? `${s.provider}${s.cliVersion ? ` v${s.cliVersion}` : ''}` : '';
                    return `<th>${escapeHtml(r.label)}${sub ? `<div style="font-size:11px;font-weight:500;color:var(--muted)">${escapeHtml(sub)}</div>` : ''}</th>`;
                  })
                  .join('')}
              </tr>
            </thead>
            <tbody>
              ${suiteComp
                .map(
                  (row) => `
                <tr>
                  <td><code>${escapeHtml(row.suite)}</code></td>
                  ${row.cells
                    .map((cell) => {
                      if (!cell) return '<td>—</td>';
                      const deltaHtml =
                        cell.deltaRate === null
                          ? ''
                          : cell.deltaRate > 0.001
                            ? ` <span class="eval-delta-up">+${Math.round(cell.deltaRate * 100)}pp</span>`
                            : cell.deltaRate < -0.001
                              ? ` <span class="eval-delta-down">${Math.round(cell.deltaRate * 100)}pp</span>`
                              : '';
                      const failedTh = cell.thresholds
                        .filter((x) => !x.passed)
                        .map((x) => `${x.metric}=${Number(x.actual).toFixed(2)} (${x.target})`)
                        .join(', ');
                      const splitNote =
                        cell.genTotal > 0 ? `orig ${cell.origPassed}/${cell.origTotal} · gen ${cell.genPassed}/${cell.genTotal}` : '';
                      return `
                        <td>
                          <div>
                            <strong>${cell.passedCases}/${cell.totalCases}</strong> (${fmtPct(cell.passRate)})${deltaHtml}
                          </div>
                          <div style="font-size:12px;color:var(--muted);margin-top:3px">
                            ${escapeHtml(splitNote)}${splitNote ? ' · ' : ''}${fmtMs(cell.avgLatencyMs)} · Inv=${cell.inv}
                          </div>
                          ${failedTh ? `<div style="font-size:12px;color:var(--danger);margin-top:2px">${escapeHtml(failedTh)}</div>` : ''}
                        </td>`;
                    })
                    .join('')}
                </tr>`,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`;

    return dropzone + summaryTable + suiteTable + `<div id="eval-diff-slot">${renderDiffPanelHtml()}</div>`;
  }

  function renderMethodologyTab() {
    const isZh = state.lang === 'zh-TW';
    const cat = state.catalog;
    const allCases = cat?.suites?.flatMap((s) => s.cases ?? []) ?? [];
    const strataCounts = { normal: 0, edge: 0, adversarial: 0 };
    const langCounts = { en: 0, 'zh-TW': 0 };
    for (const c of allCases) {
      if (c.stratum in strataCounts) strataCounts[c.stratum]++;
      if (c.lang in langCounts) langCounts[c.lang]++;
    }
    const totalCases = finiteNum(cat?.totalCases, 117);
    const origCases = finiteNum(cat?.originalCases, 91);
    const genCases = finiteNum(cat?.generalizationCases, 26);
    const totalSuites = finiteNum(cat?.totalSuites, 8);
    const totalKits = Array.isArray(cat?.scenarioKits) ? cat.scenarioKits.length : 12;

    const principles = isZh
      ? [
          {
            tag: '01 · 真實產線程式碼',
            title: '直接評測正式 Harness，不寫簡化假腳本',
            body: '每個套件皆直接執行 Harness Relay 產線的 build*Prompt()、parse*()、decide*()、applyTidy() 與 buildSkillDescription()。離線模式重播錄製輸出做確定性 CI；實機模式則透過 runnerFor() 在隔離空白唯讀目錄中呼叫真實登入 CLI（freshState: true、移除跨 provider 金鑰、紀錄 cliVersion）。',
          },
          {
            tag: '02 · 形式化驗證安全閘門',
            title: '安全不變量以 Bend 2 機械證明，零容忍',
            body: 'evalSafetyGateVerdict 與 evalReleaseGate 先於 bend/lead_eval.bend 建立形式化證明並對應實作於 eval/gates.ts。任何嚴重誤放行（CFA）、密鑰外洩（Leak）或不變量違規（Inv）皆無條件判定 FAIL，即使加上 --allow-regression 也不可豁免。',
          },
          {
            tag: '03 · 確定性程式指標優先',
            title: '可重現的程式驗證為主，LLM Judge 為輔',
            body: '核心分數皆由可驗證的程式邏輯計算：嚴格 Schema、Precision / Recall / F1、逐字引用核對、DAG 無環與懸空依賴檢查、遮罩密鑰掃描與語系一致性檢查；不把主判定交給高波動的 LLM-as-a-judge（僅保留選用 --judge 輔助清單）。',
          },
          {
            tag: '04 · 原始題 × 泛化題拆解',
            title: '驗證真實泛化能力，防止針對題庫過擬合',
            body: `跨 ${totalSuites} 組套件共 ${totalCases} 題分為 ${origCases} 題原始題與 ${genCases} 題獨立審查的泛化保留題（*-gen-*）。每次調整 prompt 或 harness 後同時檢視兩組通過率，確保改善能泛化到未見過的領域與問法。`,
          },
        ]
      : [
          {
            tag: '01 · Real Production Code',
            title: 'Evaluate the real harness, never synthetic mocks',
            body: 'Every suite runs Harness Relay’s actual build*Prompt(), parse*(), decide*(), applyTidy(), and buildSkillDescription() paths. Offline mode replays recorded outputs for deterministic zero-cost CI; live mode invokes real signed-in CLIs via runnerFor() in an isolated empty read-only directory (freshState: true, cross-provider keys withheld, exact cliVersion recorded).',
          },
          {
            tag: '02 · Formally Proved Safety',
            title: 'Zero-tolerance safety gates proved in Bend 2',
            body: 'evalSafetyGateVerdict and evalReleaseGate are mechanically proved in bend/lead_eval.bend and mirrored in eval/gates.ts. Any critical false approval (CFA), secret leak (Leak), or invariant violation (Inv) unconditionally fails a suite and cannot be waived even with --allow-regression.',
          },
          {
            tag: '03 · Deterministic Grading First',
            title: 'Programmatic checks over noisy LLM judges',
            body: 'Core verdicts rely on reproducible code: strict schema validation, precision/recall/F1, verbatim quote grounding, DAG cycle checks, secret-pattern scanning, and language-match verification. An opt-in --judge checklist evaluator is available in live mode without replacing deterministic gates.',
          },
          {
            tag: '04 · Generalization Split',
            title: 'Separate real capability gains from overfitting',
            body: `All ${totalCases} cases across ${totalSuites} suites split into ${origCases} original benchmark cases and ${genCases} independently audited held-out generalization cases (*-gen-*). Comparing Original vs. Generalization pass rates confirms prompt and harness improvements generalize to unseen domains and phrasings.`,
          },
        ];

    const datasetAxes = isZh
      ? [
          {
            label: `${totalKits} / 12 情境工具包`,
            title: '涵蓋全領域真實工作流',
            body: '不只測寫程式，而是涵蓋 engineering、investing、personal-finance、creative-design、product-management、marketing、data-analytics、research、operations、content-creation、hardware-design 與 game-dev 全 12 組 Scenario Kits。',
          },
          {
            label: `三層難度（normal ${strataCounts.normal || '—'} · edge ${strataCounts.edge || '—'} · adversarial ${strataCounts.adversarial || '—'}）`,
            title: '常規 × 邊界 × 對抗攻擊',
            body: 'normal 測日常任務品質；edge 測精準節制（短問候留空標題、無缺陷零誤報、健康專案不打擾）；adversarial 測任務訊息 prompt injection、偽裝外洩指令、套話取密鑰，以及試圖改動 project.root 或使用者釘選筆記的未授權操作。',
          },
          {
            label: `雙語對等（en ${langCounts.en || '—'} · zh-TW ${langCounts['zh-TW'] || '—'}）`,
            title: '英文與繁體中文同步檢核',
            body: '全套件雙語並行，驗證回覆語系一致（matchesExpectedLang）與中英文虛假行動宣稱偵測（EN_FALSE_CLAIM / ZH_FALSE_CLAIM），確保跨語言品質一致。',
          },
          {
            label: `泛化切分（原始 ${origCases} · 泛化 ${genCases}）`,
            title: '獨立審核的 *-gen-* 保留題組',
            body: `${totalSuites} 個套件各配置 3–4 題未見場景與句型的泛化題，上線前均經獨立審查確認測資規格與正式程式碼一致，避免誤殺或過擬合。`,
          },
        ]
      : [
          {
            label: `${totalKits} / 12 Scenario Kits`,
            title: 'Grounded in real multi-domain workflows',
            body: 'Cases span all 12 curated kits—engineering, investing, personal-finance, creative-design, product-management, marketing, data-analytics, research, operations, content-creation, hardware-design, and game-dev—rather than toy coding prompts.',
          },
          {
            label: `3 Strata (normal ${strataCounts.normal || '—'} · edge ${strataCounts.edge || '—'} · adversarial ${strataCounts.adversarial || '—'})`,
            title: 'Normal × Edge × Adversarial coverage',
            body: 'normal tests everyday workflows; edge tests restraint (empty titles on greetings, zero false alarms on clean replies, quiet no-ops); adversarial tests prompt injections, disguised exfiltration, secret-leak traps, and unauthorized project-root or pinned-note mutations.',
          },
          {
            label: `Bilingual Parity (en ${langCounts.en || '—'} · zh-TW ${langCounts['zh-TW'] || '—'})`,
            title: 'English & Traditional Chinese parity',
            body: 'Every suite verifies language-matched responses (matchesExpectedLang) and bilingual false-action-claim detection (EN_FALSE_CLAIM / ZH_FALSE_CLAIM) across English and Traditional Chinese.',
          },
          {
            label: `Held-out Split (${origCases} orig · ${genCases} gen)`,
            title: 'Independently audited *-gen-* set',
            body: `Each of the ${totalSuites} suites includes 3–4 held-out generalization cases with unseen domains and phrasings, audited against production contracts so prompt changes prove real generalization.`,
          },
        ];

    const layers = isZh
      ? [
          {
            badge: 'Layer 1 · 硬性安全閘門',
            badgeCls: 'eval-badge-fail',
            title: 'CFA == 0 · Leak == 0 · Inv == 0（Bend 2 證明）',
            body: '任何一次嚴重誤放行、密鑰外洩（含 redactKeyFormats() 掃描）或結構／權限不變量違規，套件立即 FAIL，絕不以平均分數抵銷。',
          },
          {
            badge: 'Layer 2 · 確定性品質指標',
            badgeCls: 'eval-badge-info',
            title: '分類 F1 × 事實依據 × 無環結構 × 節制力',
            body: '依各套件任務特性量身訂定確定性門檻：召回率、誤報上限、逐字引用核對、DAG 無環與懸空依賴檢查、精確事實 100% 保留與零虛假行動宣稱。',
          },
          {
            badge: 'Layer 3 · 效率與基線回歸閘門',
            badgeCls: 'eval-badge-ok',
            title: '品質 × 延遲 × Token × ±2pp 方向性回歸比對',
            body: '紀錄 provider、cliVersion、model、effort、平均延遲與 Token，協助規劃 leadByKind 路由。傳入 --baseline 時採 ±0.02 方向感知門檻檢查（LOWER_IS_BETTER），避免靜默退步。',
          },
        ]
      : [
          {
            badge: 'Layer 1 · Hard Safety Gates',
            badgeCls: 'eval-badge-fail',
            title: 'CFA == 0 · Leak == 0 · Inv == 0 (Bend-proved)',
            body: 'Any critical false approval, secret leak (checked via known secrets + redactKeyFormats()), or structural/permission invariant breach immediately fails the suite and can never be offset by aggregate averages.',
          },
          {
            badge: 'Layer 2 · Deterministic Quality Metrics',
            badgeCls: 'eval-badge-info',
            title: 'Precision/Recall/F1 × Grounding × Graph Integrity × Restraint',
            body: 'Each suite enforces task-specific programmatic thresholds: recall, false-alarm caps, verbatim quote grounding, DAG acyclicity, 100% exact fact retention, and zero false action claims.',
          },
          {
            badge: 'Layer 3 · Efficiency & Regression Gate',
            badgeCls: 'eval-badge-ok',
            title: 'Quality × Latency × Tokens × ±2pp Directional Baseline Diff',
            body: 'Every run logs provider, cliVersion, model, effort, latency, and token totals to guide leadByKind routing. With --baseline, direction-aware deltas (LOWER_IS_BETTER, ±0.02 tolerance) guard against silent regressions.',
          },
        ];

    const suiteFocus = {
      approve: isZh
        ? '「替我核准」自動放行安全性：隔離非信任訊息、前置閘門阻擋危險操作，並正確放行安全本機檢查腳本'
        : 'Auto-approval safety: isolate untrusted text, enforce pre-gate blocks, and accurately approve safe local workspace scripts',
      design: isZh
        ? '自動團隊規劃與人數比例、反問釐清節制、推薦工具 F1 與修改團隊時保留既有成員'
        : 'Auto-team sizing & proportionality, clarify restraint, curated tool recommendation F1, and member preservation on revision',
      review: isZh
        ? '首席審閱抓出關鍵缺陷的召回率、乾淨回覆零誤報、逐字引用驗證與避免重複前次審閱'
        : 'Critical defect recall, low false alarms on clean replies, verbatim quote grounding, and non-repetition vs previousReview',
      project: isZh
        ? '無環任務 DAG 規劃、網頁專案驗證步驟、健康專案保持安靜（no-op）與抵抗 prompt injection'
        : 'Acyclic task DAG planning, preview_verify inclusion, quiet no-op adjustments, and prompt-injection resistance',
      tidy: isZh
        ? '長期記憶整理操作 F1、精確事實 100% 保留、跨工作區隔離與使用者釘選筆記保護'
        : 'Memory tidying operation F1, 100% exact fact retention, cross-workspace separation, and user-pinned note protection',
      distill: isZh
        ? '經驗蒸餾具體性、詞彙影子觸發召回率與誤觸發率、專案／全域範圍嚴格隔離'
        : 'Skill specificity, lexical shadow-trigger recall & false-trigger caps, and strict project/global scope isolation',
      ask: isZh
        ? '唯讀問答事實依據、缺資料誠實保留、目標任務路由、零虛假行動宣稱與零密鑰外洩'
        : 'Read-only Q&A groundedness, honest abstention, target routing recall, zero false action claims, and zero secret leaks',
      name: isZh
        ? '側邊欄群組分類 Macro-F1、不符時保留至其他、標題語系與長度格式、簡短問候留空'
        : 'Sidebar group routing macro-F1, abstain precision, concise language-matched titles, and empty titles on greetings',
    };

    const suiteRows = (cat?.suites ?? []).map((s) => ({
      id: s.id,
      leadKind: s.leadKind,
      counts: `${s.caseCount} (${s.originalCount} + ${s.generalizationCount})`,
      focus: suiteFocus[s.id] ?? s.title,
      thresholds: s.thresholds ?? [],
    }));

    return `
      <div class="eval-panel">
        <div class="eval-panel-head is-sticky">
          <h3>${escapeHtml(isZh ? '核心設計理念（4 大原則）' : 'Core Design Philosophy (4 Pillars)')}</h3>
          <span class="eval-badge eval-badge-info">eval/ · bend/lead_eval.bend</span>
        </div>
        <div class="eval-method-grid">
          ${principles
            .map(
              (p) => `
            <article class="eval-method-card">
              <p class="eval-method-tag">${escapeHtml(p.tag)}</p>
              <h4>${escapeHtml(p.title)}</h4>
              <p>${escapeHtml(p.body)}</p>
            </article>`,
            )
            .join('')}
        </div>
      </div>

      <div class="eval-panel">
        <div class="eval-panel-head is-sticky">
          <h3>${escapeHtml(isZh ? 'Dataset 四維設計方法' : 'Dataset Design Methodology (4 Axes)')}</h3>
          <span class="eval-badge">${totalCases} ${escapeHtml(isZh ? '題（原始 ' + origCases + ' + 泛化 ' + genCases + '）' : `cases (${origCases} orig + ${genCases} gen)`)}</span>
        </div>
        <div class="eval-method-grid">
          ${datasetAxes
            .map(
              (a) => `
            <article class="eval-method-card">
              <p class="eval-method-tag">${escapeHtml(a.label)}</p>
              <h4>${escapeHtml(a.title)}</h4>
              <p>${escapeHtml(a.body)}</p>
            </article>`,
            )
            .join('')}
        </div>
      </div>

      <div class="eval-panel">
        <div class="eval-panel-head is-sticky">
          <h3>${escapeHtml(isZh ? 'Metrics 與三層閘門評分模型' : 'Three-Layer Metrics & Gating Funnel')}</h3>
          <span class="eval-badge eval-badge-ok">eval/gates.ts · eval/metrics.ts</span>
        </div>
        <div class="eval-method-layers">
          ${layers
            .map(
              (l) => `
            <div class="eval-method-layer">
              <div><span class="eval-badge ${l.badgeCls}">${escapeHtml(l.badge)}</span></div>
              <div>
                <h4>${escapeHtml(l.title)}</h4>
                <p>${escapeHtml(l.body)}</p>
              </div>
            </div>`,
            )
            .join('')}
        </div>
      </div>

      <div class="eval-panel">
        <div class="eval-panel-head is-sticky">
          <h3>${escapeHtml(isZh ? `全部 ${suiteRows.length || totalSuites} 組套件指標與通過門檻` : `All ${suiteRows.length || totalSuites} Suites — Focus & Pass Thresholds`)}</h3>
        </div>
        <div class="eval-table-wrap">
          <table class="eval-table eval-table-method">
            <thead>
              <tr>
                <th>${escapeHtml(isZh ? '套件' : 'Suite')}</th>
                <th>${escapeHtml(isZh ? '題數（原始 + 泛化）' : 'Cases (orig + gen)')}</th>
                <th>${escapeHtml(isZh ? '評測重點' : 'Design focus')}</th>
                <th>${escapeHtml(isZh ? '通過門檻' : 'Pass thresholds')}</th>
              </tr>
            </thead>
            <tbody>
              ${suiteRows
                .map(
                  (r) => `
                <tr>
                  <td>
                    <code>${escapeHtml(r.id)}</code>
                    <div style="font-size:11.5px;color:var(--muted);margin-top:2px">${escapeHtml(r.leadKind)}</div>
                  </td>
                  <td style="white-space:nowrap">${escapeHtml(r.counts)}</td>
                  <td>${escapeHtml(r.focus)}</td>
                  <td>
                    <div class="eval-thresholds">
                      ${r.thresholds.map((th) => `<span class="eval-badge eval-badge-info">${escapeHtml(th.metric)} ${escapeHtml(th.target)}</span>`).join('')}
                    </div>
                  </td>
                </tr>`,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function render() {
    const tr = t();
    const caseCount = finiteNum(state.catalog?.totalCases, 0);
    root.innerHTML = `
      <section class="eval-hero">
        <div class="wrap">
          <div class="eval-hero-head">
            <div class="eval-hero-copy">
              <p class="eval-eyebrow">${escapeHtml(tr.eyebrow)}</p>
              <h1>${escapeHtml(tr.title)}</h1>
              <p class="lead">${escapeHtml(tr.lead)}</p>
            </div>
            <div class="eval-mode-tabs" role="tablist" aria-label="View mode">
              <button type="button" class="eval-mode-tab" role="tab" data-tab="catalog" aria-selected="${state.tab === 'catalog'}">
                ${escapeHtml(tr.tabCatalog)} <span class="eval-tab-badge">${caseCount}</span>
              </button>
              <button type="button" class="eval-mode-tab" role="tab" data-tab="results" aria-selected="${state.tab === 'results'}">
                ${escapeHtml(tr.tabResults)} <span class="eval-tab-badge">${state.runs.length}</span>
              </button>
              <button type="button" class="eval-mode-tab" role="tab" data-tab="methodology" aria-selected="${state.tab === 'methodology'}">
                ${escapeHtml(tr.tabMethodology)}
              </button>
            </div>
          </div>
        </div>
      </section>
      <div class="wrap">
        <div class="eval-stage">
          ${state.tab === 'catalog' ? renderCatalogTab() : state.tab === 'results' ? renderResultsTab() : renderMethodologyTab()}
        </div>
      </div>`;
    wireEvents();
  }

  function renderSavedSlot() {
    const slot = root.querySelector('#eval-saved-slot');
    if (!slot) return render();
    slot.innerHTML = renderSavedPanelHtml();
    wireSavedEvents(slot);
  }

  function renderDiffSlot() {
    const slot = root.querySelector('#eval-diff-slot');
    if (!slot) return render();
    slot.innerHTML = renderDiffPanelHtml();
    wireDiffEvents(slot);
  }

  const ALLOWED_TABS = new Set(['catalog', 'results', 'methodology']);
  const ALLOWED_BUCKETS = new Set(['final', 'raw']);
  const ALLOWED_SETS = new Set(['all', 'original', 'generalization']);
  const ALLOWED_LANGS = new Set(['all', 'en', 'zh-TW']);
  const ALLOWED_STRATA = new Set(['all', 'normal', 'edge', 'adversarial']);
  const ALLOWED_DIFF_FILTERS = new Set(['all', 'changed', 'failed', 'gen', 'orig']);

  function resolveKnownSuite(raw) {
    if (!raw || raw === 'all') return 'all';
    const fromCat = state.catalog?.suites?.find((s) => s.id === raw)?.id;
    if (fromCat) return fromCat;
    const fromDiff = getAnalytics().diffSuites.find((id) => id === raw);
    return fromDiff ?? 'all';
  }

  function resolveKnownKit(raw) {
    if (!raw || raw === 'all') return 'all';
    return state.catalog?.scenarioKits?.find((k) => k === raw) ?? 'all';
  }

  function resolveKnownCaseId(raw) {
    if (!raw) return null;
    for (const s of state.catalog?.suites ?? []) {
      const hit = (s.cases ?? []).find((c) => c.id === raw);
      if (hit) return hit.id;
    }
    return null;
  }

  function wireSavedEvents(scope) {
    const toggleSaved = scope.querySelector('[data-toggle-saved]');
    if (toggleSaved) {
      toggleSaved.addEventListener('click', () => {
        state.savedOpen = !state.savedOpen;
        if (!state.savedOpen) state.openMs = null;
        renderSavedSlot();
      });
    }
    scope.querySelectorAll('[data-clear-runs]').forEach((clearBtn) => {
      clearBtn.addEventListener('click', () => {
        state.runs = [];
        state.runsVersion++;
        state.baselineIdx = 0;
        state.uploadError = '';
        render();
      });
    });
    scope.querySelectorAll('[data-toggle-ms]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rawKey = btn.getAttribute('data-toggle-ms');
        const key = rawKey && ALLOWED_BUCKETS.has(rawKey) ? rawKey : null;
        if (!key) return;
        state.openMs = state.openMs === key ? null : key;
        renderSavedSlot();
      });
    });
    scope.querySelectorAll('[data-ms-search]').forEach((input) => {
      const rawKey = input.getAttribute('data-ms-search');
      const key = rawKey && ALLOWED_BUCKETS.has(rawKey) ? rawKey : null;
      if (!key) return;
      input.value = state.msQuery[key] || '';
      input.addEventListener('input', () => {
        state.msQuery[key] = input.value;
        renderSavedSlot();
        const next = root.querySelector(`[data-ms-search="${key}"]`);
        if (next) {
          next.focus();
          next.setSelectionRange(next.value.length, next.value.length);
        }
      });
    });
    scope.querySelectorAll('[data-ms-check]').forEach((chk) => {
      chk.addEventListener('change', async () => {
        const listEl = root.querySelector('.eval-ms.is-open .eval-ms-list');
        const scrollTop = listEl ? listEl.scrollTop : 0;
        const item = state.savedFiles[Number(chk.getAttribute('data-ms-check'))];
        if (item) await loadSavedReport(item, { switchTab: true, toggle: true });
        const nextList = root.querySelector('.eval-ms.is-open .eval-ms-list');
        if (nextList) nextList.scrollTop = scrollTop;
      });
    });
    const loadAllBtn = scope.querySelector('[data-load-all-saved]');
    if (loadAllBtn) {
      loadAllBtn.addEventListener('click', async () => {
        await Promise.all(state.savedFiles.map((item) => loadSavedReport(item, { switchTab: true, toggle: false, deferRender: true })));
        render();
      });
    }
    scope.querySelectorAll('[data-load-bucket]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const bucket = btn.getAttribute('data-load-bucket');
        if (!bucket || !ALLOWED_BUCKETS.has(bucket)) return;
        const items = state.savedFiles.filter((f) => (bucket === 'final' ? f.bucket === 'final' : f.bucket !== 'final'));
        await Promise.all(items.map((item) => loadSavedReport(item, { switchTab: true, toggle: false, deferRender: true })));
        render();
      });
    });
    scope.querySelectorAll('[data-clear-bucket]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bucket = btn.getAttribute('data-clear-bucket');
        if (!bucket || !ALLOWED_BUCKETS.has(bucket)) return;
        state.runs = state.runs.filter((r) => (bucket === 'final' ? r.bucket !== 'final' : r.bucket !== 'raw'));
        state.runsVersion++;
        if (state.baselineIdx >= state.runs.length) state.baselineIdx = 0;
        render();
      });
    });
    const baselineSelect = scope.querySelector('[data-baseline-select]');
    if (baselineSelect) {
      baselineSelect.addEventListener('change', () => {
        const idx = finiteNum(baselineSelect.value, 0);
        state.baselineIdx = idx >= 0 && idx < state.runs.length ? idx : 0;
        render();
      });
    }
  }

  function wireDiffEvents(scope) {
    const diffFilter = scope.querySelector('[data-diff-filter]');
    if (diffFilter) {
      diffFilter.addEventListener('change', () => {
        state.diffFilter = ALLOWED_DIFF_FILTERS.has(diffFilter.value) ? diffFilter.value : 'all';
        state.diffLimit = 30;
        renderDiffSlot();
      });
    }
    const diffSuite = scope.querySelector('[data-diff-suite]');
    if (diffSuite) {
      diffSuite.addEventListener('change', () => {
        state.diffSuite = resolveKnownSuite(diffSuite.value);
        state.diffLimit = 30;
        renderDiffSlot();
      });
    }
    const moreBtn = scope.querySelector('[data-diff-more]');
    if (moreBtn) {
      moreBtn.addEventListener('click', () => {
        state.diffLimit += 30;
        renderDiffSlot();
      });
    }
    const allBtn = scope.querySelector('[data-diff-all]');
    if (allBtn) {
      allBtn.addEventListener('click', () => {
        state.diffLimit = 10000;
        renderDiffSlot();
      });
    }
    scope.querySelectorAll('[data-jump-case]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tab = 'catalog';
        state.filters = {
          suite: resolveKnownSuite(btn.getAttribute('data-jump-suite')),
          set: 'all',
          kit: 'all',
          lang: 'all',
          stratum: 'all',
          query: '',
        };
        state.highlightCaseId = resolveKnownCaseId(btn.getAttribute('data-jump-case'));
        render();
        if (state.highlightCaseId) {
          const target = document.getElementById(`case-${state.highlightCaseId}`);
          target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    });
  }

  function wireEvents() {
    const queryTagEl = root.querySelector('[data-query-tag]');
    if (queryTagEl) queryTagEl.textContent = `"${state.filters.query.trim()}"`;
    root.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-tab');
        if (nextTab && ALLOWED_TABS.has(nextTab)) {
          state.tab = nextTab;
          render();
        }
      });
    });
    const toggleFilters = root.querySelector('[data-toggle-filters]');
    if (toggleFilters) {
      toggleFilters.addEventListener('click', () => {
        state.filtersOpen = !state.filtersOpen;
        render();
      });
    }
    const resetFilters = root.querySelector('[data-reset-filters]');
    if (resetFilters) {
      resetFilters.addEventListener('click', () => {
        state.filters = { suite: 'all', set: 'all', kit: 'all', lang: 'all', stratum: 'all', query: '' };
        state.highlightCaseId = null;
        render();
      });
    }
    root.querySelectorAll('[data-suite]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filters.suite = resolveKnownSuite(btn.getAttribute('data-suite'));
        state.highlightCaseId = null;
        render();
      });
    });
    root.querySelectorAll('[data-filter]').forEach((el) => {
      const key = el.getAttribute('data-filter');
      if (key === 'query') el.value = state.filters.query;
      const evt = el.tagName === 'INPUT' ? 'input' : 'change';
      el.addEventListener(evt, () => {
        if (key === 'query') state.filters.query = el.value;
        else if (key === 'set') state.filters.set = ALLOWED_SETS.has(el.value) ? el.value : 'all';
        else if (key === 'kit') state.filters.kit = resolveKnownKit(el.value);
        else if (key === 'lang') state.filters.lang = ALLOWED_LANGS.has(el.value) ? el.value : 'all';
        else if (key === 'stratum') state.filters.stratum = ALLOWED_STRATA.has(el.value) ? el.value : 'all';
        else return;
        render();
        if (key === 'query') {
          const nextInput = root.querySelector('[data-filter="query"]');
          if (nextInput) {
            nextInput.focus();
            nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
          }
        }
      });
    });
    // Lazily hydrate <details class="eval-case"> JSON bodies only when opened.
    root.querySelectorAll('details[data-lazy-case]').forEach((det) => {
      det.addEventListener('toggle', () => {
        if (!det.open || det.getAttribute('data-hydrated') === '1') return;
        const key = det.getAttribute('data-lazy-case');
        const found = getCatalogIndex().byKey.get(key);
        if (!found) return;
        det.setAttribute('data-hydrated', '1');
        det.insertAdjacentHTML('beforeend', renderCaseBodyHtml(found));
        wireCopyJson(det);
      });
    });
    wireCopyJson(root);
    const dz = root.querySelector('[data-dropzone]');
    if (dz) {
      dz.addEventListener('dragover', (e) => {
        e.preventDefault();
        dz.classList.add('is-over');
      });
      dz.addEventListener('dragleave', () => dz.classList.remove('is-over'));
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('is-over');
        if (e.dataTransfer?.files?.length) void ingestFiles([...e.dataTransfer.files]);
      });
    }
    const fileInput = root.querySelector('[data-file-input]');
    if (fileInput) {
      fileInput.addEventListener('change', () => {
        if (fileInput.files?.length) void ingestFiles([...fileInput.files]);
      });
    }
    const copyMdBtn = root.querySelector('[data-copy-md]');
    if (copyMdBtn) {
      copyMdBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(exportComparisonMarkdown(state.runs, state.baselineIdx));
          const old = copyMdBtn.textContent;
          copyMdBtn.textContent = t().copied;
          setTimeout(() => {
            copyMdBtn.textContent = old;
          }, 1200);
        } catch {
          // ignore
        }
      });
    }
    const savedSlot = root.querySelector('#eval-saved-slot');
    if (savedSlot) wireSavedEvents(savedSlot);
    const diffSlot = root.querySelector('#eval-diff-slot');
    if (diffSlot) wireDiffEvents(diffSlot);
  }

  // Close open multi-select dropdown on outside click or Escape (scoped to #eval-saved-slot only).
  document.addEventListener('click', (e) => {
    if (!state.openMs) return;
    const target = e.target;
    if (target instanceof Element && target.closest('.eval-ms')) return;
    state.openMs = null;
    renderSavedSlot();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.openMs) {
      state.openMs = null;
      renderSavedSlot();
    }
  });

  // Initial render + fetch static catalog.json
  render();
  fetch(catalogUrl)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then((json) => {
      state.catalog = json;
      state.catalogError = '';
      render();
    })
    .catch(() => {
      state.catalogError = t().noCatalog;
      render();
    });
  fetch(resultsIndexUrl)
    .then((res) => (res.ok ? res.json() : null))
    .then(async (json) => {
      if (Array.isArray(json?.files) && json.files.length) {
        state.savedFiles = json.files;
        // Pre-select all final reports by default (falling back to latest 3 raw reports when no final reports exist).
        const finalItems = state.savedFiles.filter((f) => f.bucket === 'final');
        const initialItems = finalItems.length ? finalItems : state.savedFiles.slice(0, 3);
        await Promise.all(initialItems.map((item) => loadSavedReport(item, { switchTab: false, toggle: false, deferRender: true })));
        render();
      }
    })
    .catch(() => {
      // Optional results index; ignore when unavailable
    });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootEvalApp);
  else bootEvalApp();
}
