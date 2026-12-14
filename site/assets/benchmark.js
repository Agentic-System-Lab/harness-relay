// Public Cost-to-Outcome Benchmark Explorer (browser ES module, zero runtime dependencies).
// Pure math and view helpers are exported so Vitest can test them directly without a DOM
// (test/site-benchmark.test.ts). All DOM construction uses createElement / textContent only.

/** @typedef {'en' | 'zh-TW'} Lang */

// ---------------------------------------------------------------------------
// 1. Exact BigInt Rational arithmetic (matches cost-to-outcome-benchmark/src/contracts/decimal.ts)
// ---------------------------------------------------------------------------

function gcdBigInt(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function makeRational(num, den) {
  if (den === 0n) throw new RangeError('Division by zero in Rational');
  const sign = den < 0n ? -1n : 1n;
  const n = num * sign;
  const d = den * sign;
  if (n === 0n) return { num: 0n, den: 1n };
  const g = gcdBigInt(n, d);
  return { num: n / g, den: d / g };
}

/**
 * Parse an exact decimal string, fraction string ("num/den"), or finite number into { num, den }.
 * Returns null if the input is null/undefined/invalid or exceeds safe decimal scale bounds.
 * @param {string | number | null | undefined} input
 * @returns {{ num: bigint, den: bigint } | null}
 */
export function parseRational(input) {
  if (input === null || input === undefined) return null;
  const raw = typeof input === 'number' ? (Number.isFinite(input) ? String(input) : '') : String(input).trim();
  if (!raw) return null;

  const slash = raw.indexOf('/');
  if (slash >= 0) {
    const left = raw.slice(0, slash).trim();
    const right = raw.slice(slash + 1).trim();
    if (!/^[+-]?\d+$/.test(left) || !/^[+-]?\d+$/.test(right)) return null;
    if (left.length > 1000 || right.length > 1000) return null;
    const den = BigInt(right);
    if (den === 0n) return null;
    return makeRational(BigInt(left), den);
  }

  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!m) return null;
  const neg = m[1] === '-';
  const intPart = m[2];
  const fracPart = m[3] ?? '';
  const exp = m[4] ? Number.parseInt(m[4], 10) : 0;
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 1000) return null;

  const scale = exp - fracPart.length;
  if (Math.abs(scale) > 1000) return null;

  const digits = BigInt(intPart + fracPart);
  const signed = neg ? -digits : digits;
  if (scale >= 0) {
    return makeRational(signed * 10n ** BigInt(scale), 1n);
  }
  return makeRational(signed, 10n ** BigInt(-scale));
}

/**
 * Parse a strictly non-negative decimal string (supporting standard decimal & scientific notation).
 * @param {string} input
 * @returns {{ num: bigint, den: bigint } | null}
 */
export function parseNonNegativeDecimal(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) return null;
  const r = parseRational(trimmed);
  if (!r || r.num < 0n) return null;
  return r;
}

/**
 * Exact Rational comparison: -1 if a < b, 0 if a == b, 1 if a > b.
 * @param {{ num: bigint, den: bigint }} a
 * @param {{ num: bigint, den: bigint }} b
 * @returns {-1 | 0 | 1}
 */
export function compareRational(a, b) {
  const lhs = a.num * b.den;
  const rhs = b.num * a.den;
  if (lhs < rhs) return -1;
  if (lhs > rhs) return 1;
  return 0;
}

/**
 * Convert a Rational to a JS number for display/charting only (never for tie-breaking),
 * using half-up rounding at 15 decimal digits to match decimal.ts.
 * @param {{ num: bigint, den: bigint }} r
 * @returns {number}
 */
export function rationalToNumber(r) {
  const neg = r.num < 0n;
  const absNum = neg ? -r.num : r.num;
  const scale = 10n ** 15n;
  const scaled = (absNum * scale * 2n + r.den) / (r.den * 2n);
  const val = Number(scaled) / 1e15;
  return neg ? -val : val;
}

function metricRational(metric) {
  if (!metric) return null;
  if (metric.exact_estimate !== null && metric.exact_estimate !== undefined) {
    return parseRational(metric.exact_estimate);
  }
  if (typeof metric.estimate === 'number' && Number.isFinite(metric.estimate)) {
    return parseRational(metric.estimate);
  }
  return null;
}

// ---------------------------------------------------------------------------
// 2. Pure Read-Model & Statistical Helpers (matches viewService.ts & frontier.ts)
// ---------------------------------------------------------------------------

export function sliceKey(comparisonScopeId, costAxis, priceCaseId, inferenceScope = 'fixed_suite') {
  return `${comparisonScopeId}|${costAxis}|${priceCaseId}|${inferenceScope}`;
}

/**
 * Inspect `bundle.slices` to return the exact cost axes and price cases available for a scope.
 */
export function getAvailableAxesForScope(bundle, comparisonScopeId) {
  const preferredOrder = ['cost_ref_usd', 'cost_api_list_usd', 'wall_seconds', 'human_approvals'];
  const present = new Set();
  for (const s of Object.values(bundle.slices ?? {})) {
    if (s.comparison_scope_id === comparisonScopeId && (s.inference_scope ?? 'fixed_suite') === 'fixed_suite') {
      present.add(s.cost_axis);
    }
  }
  return preferredOrder.filter((ax) => present.has(ax));
}

/**
 * Inspect `bundle.slices` to return the available `{ n_per_month, cache_price, price_case_id }` entries
 * for a given `(comparison_scope_id, cost_axis)`.
 */
export function getAvailablePriceCasesForSlice(bundle, comparisonScopeId, costAxis) {
  const cases = [];
  const seen = new Set();
  for (const s of Object.values(bundle.slices ?? {})) {
    if (
      s.comparison_scope_id === comparisonScopeId &&
      s.cost_axis === costAxis &&
      (s.inference_scope ?? 'fixed_suite') === 'fixed_suite' &&
      !seen.has(s.price_case_id)
    ) {
      seen.add(s.price_case_id);
      cases.push({
        price_case_id: s.price_case_id,
        n_per_month: s.n_per_month,
        cache_price: s.cache_price,
      });
    }
  }
  cases.sort((a, b) => a.n_per_month - b.n_per_month || a.cache_price.localeCompare(b.cache_price));
  return cases;
}

/**
 * Resolve the closest valid slice `(cost_axis, price_case_id, n_per_month, cache_price)` for a scope,
 * ensuring valid UI transitions never strand the user on a missing slice.
 */
export function resolveQueryForScope(bundle, comparisonScopeId, desired) {
  const axes = getAvailableAxesForScope(bundle, comparisonScopeId);
  if (axes.length === 0) return null;
  const costAxis = axes.includes(desired.cost_axis) ? desired.cost_axis : axes[0];
  const cases = getAvailablePriceCasesForSlice(bundle, comparisonScopeId, costAxis);
  if (cases.length === 0) return null;

  const canonicalN = bundle.cost_policy?.canonical_n_per_month ?? 100;
  const exact = cases.find((c) => c.n_per_month === desired.n_per_month && c.cache_price === desired.cache_price);
  const sameCacheCanonical = cases.find((c) => c.n_per_month === canonicalN && c.cache_price === desired.cache_price);
  const canonicalOrig = cases.find((c) => c.n_per_month === canonicalN && c.cache_price === 'original');
  const picked = exact ?? sameCacheCanonical ?? canonicalOrig ?? cases[0];

  return {
    comparison_scope_id: comparisonScopeId,
    cost_axis: costAxis,
    price_case_id: picked.price_case_id,
    n_per_month: picked.n_per_month,
    cache_price: picked.cache_price,
    available_axes: axes,
    available_cases: cases,
  };
}

/**
 * Exact same-budget tie-preserving selection (Spec §10.2, matches stats/frontier.ts selectBudgetWinners).
 * @param {Array<{ config_build_id: string, cost: { num: bigint, den: bigint }, success: { num: bigint, den: bigint } }>} candidates
 * @param {string} budgetUsd
 */
export function selectBudgetWinners(candidates, budgetUsd) {
  const limit = parseNonNegativeDecimal(budgetUsd);
  if (!limit) {
    return {
      status: 'invalid_budget',
      affordable_build_ids: [],
      winner_build_ids: [],
      min_considered_cost_usd: null,
      winning_success_rate: null,
    };
  }

  let minCost = null;
  const affordable = [];
  for (const c of candidates) {
    if (!minCost || compareRational(c.cost, minCost) < 0) minCost = c.cost;
    if (compareRational(c.cost, limit) <= 0) affordable.push(c);
  }

  if (affordable.length === 0) {
    return {
      status: 'no_affordable',
      affordable_build_ids: [],
      winner_build_ids: [],
      min_considered_cost_usd: minCost ? rationalToNumber(minCost) : null,
      winning_success_rate: null,
    };
  }

  let bestSuccess = affordable[0].success;
  for (let i = 1; i < affordable.length; i++) {
    if (compareRational(affordable[i].success, bestSuccess) > 0) {
      bestSuccess = affordable[i].success;
    }
  }

  const winners = affordable
    .filter((c) => compareRational(c.success, bestSuccess) === 0)
    .sort((a, b) => {
      const cmp = compareRational(a.cost, b.cost);
      if (cmp !== 0) return cmp;
      return a.config_build_id.localeCompare(b.config_build_id);
    });

  return {
    status: 'ready',
    affordable_build_ids: affordable.map((c) => c.config_build_id),
    winner_build_ids: winners.map((c) => c.config_build_id),
    min_considered_cost_usd: minCost ? rationalToNumber(minCost) : null,
    winning_success_rate: rationalToNumber(bestSuccess),
  };
}

/**
 * Resolve a frontier view from a compact static `benchmark-site-bundle/1`.
 * Preserves ALL planned comparators (missing/unpriced/excluded rows are never hidden).
 */
export function buildFrontierView(bundle, query) {
  const inferenceScope = query.inference_scope ?? 'fixed_suite';
  const descriptor = bundle.release.scope_catalog.find((s) => s.comparison_scope_id === query.comparison_scope_id);
  if (!descriptor) return null;

  const key = sliceKey(query.comparison_scope_id, query.cost_axis, query.price_case_id, inferenceScope);
  const slice = bundle.slices[key];
  if (!slice) return null;

  const configById = new Map(bundle.release.configs.map((c) => [c.config_build_id, c]));
  const rowById = new Map(slice.rows.map((r) => [r.config_build_id, r]));
  const eligibleSet = new Set(slice.eligible_comparator_ids);
  const isInvalid = slice.analysis_status === 'analysis_invalid';

  const rows = [];
  for (const buildId of descriptor.planned_comparators) {
    const config = configById.get(buildId);
    if (!config) continue; // Defensive guard against malformed dangling comparator references.
    const raw = rowById.get(buildId) ?? null;
    if (!raw) {
      rows.push({
        config,
        x: null,
        y: null,
        cps: null,
        wall_seconds: null,
        wall_seconds_exact: null,
        point_frontier: false,
        confirmed_frontier: false,
        plot_state: 'not_measured',
        exclusion_reasons: ['not_measured_in_scope'],
        effective_flags: [...(config.build_flags ?? [])],
        rate_limited: null,
      });
      continue;
    }

    const hasExactCoords = raw.x.estimate !== null && raw.y.estimate !== null;
    const isEligible = !isInvalid && eligibleSet.has(buildId) && hasExactCoords;
    const plot_state = isEligible ? 'eligible_point' : hasExactCoords ? 'diagnostic_only' : 'unknown_coordinate';
    const exclusion_reasons = slice.excluded_reasons[buildId] ?? [];
    const effective_flags = Array.from(new Set([...(config.build_flags ?? []), ...(raw.flags ?? [])]));

    rows.push({
      config,
      x: raw.x,
      y: raw.y,
      cps: raw.cps,
      wall_seconds: raw.wall_seconds,
      wall_seconds_exact: raw.wall_seconds_exact ?? null,
      point_frontier: !isInvalid && raw.point_frontier === true,
      confirmed_frontier: !isInvalid && raw.confirmed_frontier === true,
      plot_state,
      exclusion_reasons,
      effective_flags,
      rate_limited: raw.rate_limited,
    });
  }

  // Sort deterministically by unrounded X ascending (nulls last), Y descending, build_id ascending.
  rows.sort((a, b) => {
    const xa = metricRational(a.x);
    const xb = metricRational(b.x);
    if (xa && xb) {
      const cmp = compareRational(xa, xb);
      if (cmp !== 0) return cmp;
    } else if (xa) return -1;
    else if (xb) return 1;

    const ya = metricRational(a.y);
    const yb = metricRational(b.y);
    if (ya && yb) {
      const cmp = compareRational(yb, ya);
      if (cmp !== 0) return cmp;
    }
    return a.config.config_build_id.localeCompare(b.config.config_build_id);
  });

  const view_flags = Array.from(new Set([...(descriptor.scope_flags ?? []), ...(descriptor.provisional ? ['provisional'] : [])]));

  return {
    release: bundle.release,
    data_origin: bundle.data_origin,
    descriptor,
    scope: {
      comparison_scope_id: slice.comparison_scope_id,
      track: descriptor.track,
      scenario: descriptor.scenario,
      cost_axis: slice.cost_axis,
      price_case_id: slice.price_case_id,
      n_per_month: slice.n_per_month,
      cache_price: slice.cache_price,
      inference_scope: slice.inference_scope,
      analysis_status: slice.analysis_status,
      planned_comparator_ids: descriptor.planned_comparators,
      eligible_comparator_ids: isInvalid ? [] : slice.eligible_comparator_ids,
    },
    view_flags,
    rows,
    point_frontier_groups: isInvalid ? [] : slice.point_frontier_groups,
    confirmed_frontier_groups: isInvalid || descriptor.registration === 'exploratory' ? [] : slice.confirmed_frontier_groups,
    zero_cost_build_ids: slice.zero_cost_build_ids,
  };
}

/**
 * Compute exact same-budget recommendation for a resolved FrontierView with optional decision constraints.
 * Fails closed on invalid budget, invalid constraint inputs, `analysis_invalid`, or zero eligible candidates.
 */
export function computeBudgetRecommendation(view, budgetUsd, constraints = {}) {
  if (!view) return null;
  if (view.scope.cost_axis === 'wall_seconds' || view.scope.cost_axis === 'human_approvals') {
    return { status: 'non_monetary', winner_build_ids: [], excluded_by_constraint: {} };
  }
  if (view.scope.analysis_status === 'analysis_invalid') {
    return { status: 'invalid_scope', winner_build_ids: [], excluded_by_constraint: {} };
  }
  const limit = parseNonNegativeDecimal(String(budgetUsd ?? ''));
  if (!limit) {
    return { status: 'invalid_budget', winner_build_ids: [], excluded_by_constraint: {} };
  }

  const rawMaxWall =
    constraints.max_wall_seconds !== undefined && constraints.max_wall_seconds !== null ? String(constraints.max_wall_seconds).trim() : '';
  const maxWall = rawMaxWall !== '' ? parseNonNegativeDecimal(rawMaxWall) : null;
  if (rawMaxWall !== '' && !maxWall) {
    return { status: 'invalid_constraint', invalid_field: 'max_wall_seconds', winner_build_ids: [], excluded_by_constraint: {} };
  }

  const rawMinSucc =
    constraints.min_success_pct !== undefined && constraints.min_success_pct !== null ? String(constraints.min_success_pct).trim() : '';
  const minSuccessPct = rawMinSucc !== '' ? parseNonNegativeDecimal(rawMinSucc) : null;
  if (rawMinSucc !== '' && (!minSuccessPct || compareRational(minSuccessPct, { num: 100n, den: 1n }) > 0)) {
    return { status: 'invalid_constraint', invalid_field: 'min_success_pct', winner_build_ids: [], excluded_by_constraint: {} };
  }
  const minSuccessRate = minSuccessPct ? makeRational(minSuccessPct.num, minSuccessPct.den * 100n) : null;

  const excludedByConstraint = {};
  const eligible = [];

  for (const row of view.rows) {
    const id = row.config.config_build_id;
    if (row.plot_state !== 'eligible_point') continue;
    const cost = metricRational(row.x);
    const success = metricRational(row.y);
    if (!cost || !success) continue;

    const reasons = [];
    if (constraints.exclude_unpinned && row.config.unpinned) {
      reasons.push('unpinned');
    }
    if (maxWall) {
      const wall = parseRational(row.wall_seconds_exact ?? row.wall_seconds);
      // Fail closed: missing wall_seconds never passes a max_wall_seconds constraint.
      if (!wall || compareRational(wall, maxWall) > 0) reasons.push('max_wall_seconds');
    }
    if (minSuccessRate) {
      if (compareRational(success, minSuccessRate) < 0) reasons.push('min_success_rate');
    }

    if (reasons.length > 0) {
      excludedByConstraint[id] = reasons;
      continue;
    }
    eligible.push({ config_build_id: id, cost, success });
  }

  if (eligible.length === 0) {
    return {
      status: 'no_eligible',
      budget_usd: String(budgetUsd).trim(),
      considered_count: 0,
      affordable_build_ids: [],
      winner_build_ids: [],
      min_considered_cost_usd: null,
      winning_success_rate: null,
      excluded_by_constraint: excludedByConstraint,
    };
  }

  const sel = selectBudgetWinners(eligible, String(budgetUsd).trim());
  return {
    ...sel,
    budget_usd: String(budgetUsd).trim(),
    considered_count: eligible.length,
    excluded_by_constraint: excludedByConstraint,
  };
}

function mapSupport(raw, direction) {
  if (raw === 'supports') return direction === 'a' ? 'supports_a_dominates_b' : 'supports_b_dominates_a';
  if (raw === 'excludes') return direction === 'a' ? 'excludes_a_dominates_b' : 'excludes_b_dominates_a';
  return raw;
}

function negateOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? (v === 0 ? 0 : -v) : null;
}

/**
 * Look up pair contrast A - B with exact sign & CI reversal when stored as (B, A).
 */
export function computePairContrast(bundle, query, aBuildId, bBuildId) {
  if (!aBuildId || !bBuildId || aBuildId === bBuildId) return null;
  const key = sliceKey(query.comparison_scope_id, query.cost_axis, query.price_case_id, query.inference_scope ?? 'fixed_suite');
  const list = bundle.contrasts[key];
  if (!list) return null;

  const raw = list.find((c) => (c.a === aBuildId && c.b === bBuildId) || (c.a === bBuildId && c.b === aBuildId));
  if (!raw) return null;

  const isForward = raw.a === aBuildId;
  if (isForward) {
    return {
      a_build_id: raw.a,
      b_build_id: raw.b,
      d_cost: { estimate: raw.dc, lower: raw.dcl, upper: raw.dch },
      d_success: { estimate: raw.ds, lower: raw.dsl, upper: raw.dsh },
      case_support: mapSupport(raw.cs, 'a'),
      reverse_support: mapSupport(raw.rs, 'b'),
      evidence_status: raw.ev,
    };
  }

  return {
    a_build_id: raw.b,
    b_build_id: raw.a,
    d_cost: { estimate: negateOrNull(raw.dc), lower: negateOrNull(raw.dch), upper: negateOrNull(raw.dcl) },
    d_success: { estimate: negateOrNull(raw.ds), lower: negateOrNull(raw.dsh), upper: negateOrNull(raw.dsl) },
    case_support: mapSupport(raw.rs, 'a'),
    reverse_support: mapSupport(raw.cs, 'b'),
    evidence_status: raw.ev,
  };
}

function stripHeaderBreaks(val) {
  return String(val ?? '')
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ');
}

function csvCell(val, neutralizeFormula = false) {
  if (val === null || val === undefined) return '';
  let s = String(val);
  if (neutralizeFormula && /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

/**
 * Export a FrontierView to RFC-4180 CSV with full condition disclosure comments
 * and spreadsheet formula-injection neutralization on string columns.
 */
export function exportViewCsv(view) {
  const lines = [
    `# release_id=${stripHeaderBreaks(view.release.release_id)},status=${stripHeaderBreaks(view.release.status)},data_origin=${stripHeaderBreaks(view.data_origin)}`,
    `# profile=${stripHeaderBreaks(view.release.profile)},suite=${stripHeaderBreaks(view.release.lineage.suite_version)},relay_commit=${stripHeaderBreaks(view.release.lineage.relay_commit)}`,
    `# scope=${stripHeaderBreaks(view.scope.comparison_scope_id)},track=${stripHeaderBreaks(view.scope.track)},scenario=${stripHeaderBreaks(view.scope.scenario)},cost_axis=${stripHeaderBreaks(view.scope.cost_axis)},price_case=${stripHeaderBreaks(view.scope.price_case_id)},n_per_month=${stripHeaderBreaks(view.scope.n_per_month)},cache_price=${stripHeaderBreaks(view.scope.cache_price)},analysis_status=${stripHeaderBreaks(view.scope.analysis_status)}`,
    [
      'config_build_id',
      'display_name',
      'harness',
      'model_id',
      'effort_effective',
      'account_class',
      'model_route',
      'api_protocol',
      'sandbox_class',
      'plot_state',
      'success_rate',
      'success_ci_lower',
      'success_ci_upper',
      'x_cost_estimate',
      'x_cost_exact',
      'x_status',
      'cps_usd',
      'wall_seconds',
      'point_frontier',
      'confirmed_frontier',
      'flags',
      'exclusion_reasons',
    ].join(','),
  ];

  for (const r of view.rows) {
    lines.push(
      [
        csvCell(r.config.config_build_id, true),
        csvCell(r.config.display_name, true),
        csvCell(r.config.harness, true),
        csvCell(r.config.model_id, true),
        csvCell(r.config.effort_effective, true),
        csvCell(r.config.account_class, true),
        csvCell(r.config.model_route, true),
        csvCell(r.config.api_protocol, true),
        csvCell(r.config.sandbox_class, true),
        csvCell(r.plot_state, true),
        csvCell(r.y?.estimate ?? '', false),
        csvCell(r.y?.ci?.[0] ?? '', false),
        csvCell(r.y?.ci?.[1] ?? '', false),
        csvCell(r.x?.estimate ?? '', false),
        csvCell(r.x?.exact_estimate ?? '', false),
        csvCell(r.x?.status ?? '', true),
        csvCell(r.cps?.estimate ?? '', false),
        csvCell(r.wall_seconds ?? '', false),
        csvCell(r.point_frontier, false),
        csvCell(r.confirmed_frontier, false),
        csvCell(r.effective_flags.join(';'), true),
        csvCell(r.exclusion_reasons.join(';'), true),
      ].join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Map a harness ID to its site.css brand colour custom property (DESIGN-GUIDELINES.md: colour means who).
 */
export function agentColorVar(harness) {
  const map = {
    claude: 'var(--claude)',
    codex: 'var(--codex)',
    grok: 'var(--grok)',
    cursor: 'var(--cursor)',
    antigravity: 'var(--antigravity)',
    copilot: 'var(--copilot)',
    muse: 'var(--muse)',
    opencode: 'var(--opencode)',
    goose: 'var(--goose)',
    cline: 'var(--cline)',
    openhands: 'var(--openhands)',
    pi: 'var(--pi)',
  };
  return map[harness] ?? 'var(--info)';
}

/**
 * Normalize RateCard entries for the auditable rate card table.
 */
export function formatRateCardRows(rateCard) {
  if (!rateCard || !Array.isArray(rateCard.entries)) return [];
  return rateCard.entries.map((e) => ({
    billing_provider: e.billing_provider,
    sku: e.resolved_model_or_verified_sku,
    tier: e.tier,
    effective_from: e.effective_from,
    effective_to: e.effective_to ?? 'open',
    input_uncached: e.bucket_rates.input_uncached,
    cache_read: e.bucket_rates.cache_read,
    cache_write:
      Object.entries(e.bucket_rates.cache_write_by_class ?? {})
        .map(([k, v]) => `${k}: $${v}`)
        .join(', ') || '—',
    output_nonreasoning: e.bucket_rates.output_nonreasoning,
    reasoning: e.bucket_rates.reasoning,
    source_ref: e.source_url_or_contract_ref,
    source_hash: e.source_hash,
    verified_at: e.verified_at,
    is_placeholder: Boolean(e.is_placeholder),
  }));
}

/**
 * Normalize subscription plan capacity entries for audit display.
 */
export function formatSubscriptionRows(costPolicy) {
  if (!costPolicy || !costPolicy.subscription_plans) return [];
  const rows = [];
  for (const plan of Object.values(costPolicy.subscription_plans)) {
    const cases = Object.entries(plan.capacity_by_case ?? {});
    const verifiedCount = cases.filter(([, v]) => v.capacity_status === 'verified').length;
    rows.push({
      billing_plan_id: plan.billing_plan_id,
      billing_provider: plan.billing_provider,
      fixed_fee_usd: plan.fixed_fee_usd,
      period: plan.period,
      verified_cases: verifiedCount,
      total_cases: cases.length,
      cases: cases.map(([caseId, info]) => ({
        case_id: caseId,
        status: info.capacity_status,
        overage: info.overage_usd_per_extra_task ?? null,
        evidence_ref: info.evidence_ref ?? null,
      })),
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 3. Localized UI copy (EN + zh-TW)
// ---------------------------------------------------------------------------

export const COPY = {
  en: {
    loading: 'Loading public benchmark data…',
    loadError: 'Could not load benchmark-release.json. Reload or check the network connection.',
    sliceUnavailable: 'No measured slice exists for this combination of track, scenario, axis, and pricing.',
    originSynthetic: 'Pilot fixture (synthetic defaults — not empirical vendor measurements)',
    originEmpirical: 'Published empirical release',
    profileBadge: 'profile=bench-v1 · single-shot · fresh env · auto-approved',
    privateSplitNote: '48 private frontier tasks isolated in harness-relay-pro',
    timeCapped: 'time_capped (short wall-clock cap)',
    trackP: 'Track P · Product configs (main frontier)',
    trackH: 'Track H · Harness differential (isolated)',
    trackT: 'Track T · Teams (Phase 2)',
    trackTTitle: 'Track T (Team benchmark) is not yet published',
    trackTBody:
      'Team runs led by the lead agent are reported on their own track and are never extrapolated from single-agent Track P results. Empirical Track T runs and Meta-Eval tasks are scheduled for Phase 2.',
    trackHBanner:
      'Track H compares harnesses on a fixed model endpoint. Harness implementation, default reasoning effort, and API protocol vary together and are not separable; Track H is never mixed into Track P.',
    scenarioLabel: 'Scenario',
    axisLabel: 'Axis & pricing',
    costRef: 'Mean ref cost (USD / task)',
    costApiList: 'API list-price equiv. (USD / task)',
    wallSeconds: 'Mean wall time (s / task)',
    humanApprovals: 'Human approvals (count / task)',
    volumeOption: (n, canonical) => (canonical ? `N=${n} tasks/mo (canonical)` : `N=${n} tasks/mo (sensitivity)`),
    cacheOriginal: 'Original cache',
    cacheCold: 'Cold-cache counterfactual',
    cacheWord: (mode) => (mode === 'cold' ? 'cold cache' : 'original cache'),
    scaleLinear: 'Linear X',
    scaleLog: 'Log X (zero column)',
    layerPoint: 'Point frontier',
    layerConfirmed: 'Confirmed frontier',
    searchPlaceholder: 'Filter config / harness…',
    filterDim: 'Dim unmatched (keep frontier)',
    filterOnly: 'Show matched only (hide frontier line)',
    chartTitleP: 'Cost-to-Outcome Pareto Frontier',
    chartTitleH: 'Harness Differential Scatter',
    confirmedEmpty:
      'Confirmed frontier is empty for this scope: either this release is provisional (pilot fixture) or no build cleared the confirmatory power & ≥ 0.90 cross-N/cache bootstrap frequency gate. Underlying scatter points remain visible; the point frontier is never disguised as confirmed.',
    invalidScope: 'analysis_invalid: completeness gate failed; frontier lines and recommendations are disabled.',
    scopeSummary: (planned, eligible, excluded) =>
      `Pre-registered: ${planned} configs · Eligible: ${eligible} · Excluded from monetary frontier: ${excluded} (all shown in table below).`,
    zeroColLabel: 'Verified $0',
    budgetLineLabel: (l) => `Budget L=$${l}`,
    legendPoint: 'Point frontier',
    legendConfirmed: 'Confirmed frontier',
    legendWinner: 'Budget winner',
    legendCi: '95% CI',
    inspectorHint: 'Click or focus any plotted point to inspect its exact numbers, or check 2–4 rows below to compare side by side.',
    inspectorSuccess: 'Success rate',
    inspectorX: 'X value',
    inspectorWall: 'Mean wall time',
    inspectorAddCompare: 'Add to compare',
    inspectorInCompare: 'In comparison',
    budgetTitle: 'Same-budget recommendation',
    budgetHint: (axis, n, cache) =>
      `Max mean ${axis === 'cost_api_list_usd' ? 'API list cost' : 'reference cost'} (USD / task · N=${n}/mo · ${cache === 'cold' ? 'cold cache' : 'original cache'}).`,
    budgetUnit: 'USD / task',
    budgetNote:
      'Mean cost is not a per-task hard cap; failed tasks also spend money. Computed on exact unrounded Rationals (C ≤ L); exact ties are all listed.',
    constraintUnpinned: 'Exclude unpinned models',
    constraintMaxWall: 'Max wall time (s):',
    budgetNonMonetary: 'Switch X axis to Reference Cost or API List Cost to use USD budget recommendations.',
    budgetInvalid: 'Enter a valid non-negative decimal USD amount (e.g. 0.15).',
    budgetInvalidConstraint: 'Enter a valid non-negative number for constraints (e.g. 120 seconds).',
    budgetNoEligible: 'No eligible configuration satisfies the active constraints.',
    budgetNoAffordable: (min) =>
      `No eligible config fits within this budget (lowest eligible mean cost: ${min !== null ? `$${min.toFixed(4)}` : '—'}).`,
    budgetWinnersHead: (rate, count) => `Best success at budget (${rate} · ${count} ${count === 1 ? 'winner' : 'tied winners'}):`,
    badgePointFront: 'Point frontier',
    badgeConfirmedFront: 'Confirmed frontier',
    badgeEligible: 'Eligible (dominated)',
    badgeExcluded: 'Excluded from frontier',
    badgeBudgetDominated: 'Tied best in budget (dominated on frontier)',
    exportCsv: 'Download CSV (with conditions)',
    exportJson: 'Download bundle JSON',
    compareTitle: 'Compare 2–4 configurations',
    compareHint:
      'Check 2 to 4 rows in the full results table below to compare metrics side by side and inspect paired simultaneous 95% CIs.',
    compareSwap: 'Swap A ↔ B',
    comparePairHead: 'Paired simultaneous 95% CI (A − B)',
    compareXDiff: (axis) =>
      axis === 'wall_seconds'
        ? { title: 'Wall time diff d_X (A − B)', hint: 'negative = A is faster', unit: 's' }
        : axis === 'human_approvals'
          ? { title: 'Approval count diff d_X (A − B)', hint: 'negative = A needs fewer approvals', unit: '' }
          : { title: 'Cost difference d_C (A − B)', hint: 'negative = A is cheaper', unit: 'USD' },
    compareSuccDiff: 'Success difference d_p (A − B)',
    compareSuccHint: 'positive = A succeeds more often',
    compareDom: 'Single-case dominance',
    compareADomB: 'A dominates B',
    compareBDomA: 'B dominates A',
    supportLabel: (v) => v,
    compareNoPair: 'No paired contrast stored for this pair in the active slice (one or both builds are ineligible on this axis).',
    tableTitle: 'Full results (every pre-registered configuration)',
    tableSubtitle: 'Unpriced, excluded, and missing rows are never hidden.',
    colCompare: (n) => `Compare (${n}/4)`,
    colConfig: 'Configuration',
    colProtocol: 'API protocol',
    colSuccess: 'Success (95% CI)',
    colX: 'X metric',
    colCps: 'Cost / success',
    colWall: 'Wall time',
    colStatus: 'Frontier status',
    colFlags: 'Flags & exclusions',
    noObservedSuccess: 'No observed success',
    unpriced: 'Unpriced',
    anchorsTitle: 'Public anchors (separate table)',
    anchorsSubtitle:
      'Public anchors never enter the frontier, success rate, or cost denominator. private − anchor is a contamination diagnostic only.',
    colAnchorRate: 'Anchor success',
    colAnchorGap: 'private − anchor',
    colAnchorField: 'Frontier field',
    disclosuresTitle: 'Full methodology disclosures (7 categories)',
    d1: '1. Tested builds & lineage',
    d2: '2. Task suite & visibility',
    d3: '3. Execution conditions (bench-v1)',
    d4: '4. Grading & human audit',
    d5: '5. Cost accounting',
    d6: '6. Statistical inference',
    d7: '7. Operational reliability',
    rateCardTitle: 'Auditable Rate Card',
    rateCardSubtitle: 'Every published dollar figure is computed from a frozen, content-hashed rate card.',
    rateCardPlaceholderBanner:
      'This bundle uses the pilot placeholder rate card (source refs start with placeholder://). Published empirical releases require verified vendor pricing URLs and SHA-256 hashes.',
    rcProvider: 'Billing provider',
    rcSku: 'Resolved model / SKU',
    rcTier: 'Tier',
    rcEffective: 'Effective',
    rcRates: 'Rates (USD / 1M tokens)',
    rcSource: 'Source ref & SHA-256',
    rcStatus: 'Audit status',
    rcStatusPlaceholder: 'Placeholder default',
    rcStatusAudited: 'Audited',
    subTitle: 'Subscription plan capacity proofs',
    subSubtitle:
      'Flat-rate subscriptions only enter Reference Cost when capacity for N tasks/month is verified; unverified plans are excluded from the monetary frontier.',
    subPlan: 'Plan ID',
    subProvider: 'Provider',
    subFee: 'Fixed fee',
    subCases: 'Verified price cases',
    subDetails: 'Case-by-case evidence',
    subVerifiedBadge: (v, total) => `${v}/${total} verified`,
    scenarios: {
      composite: 'Composite (8 scenarios)',
      impl: 'Implementation',
      debug: 'Debugging',
      refactor_review: 'Refactor & review',
      automation: 'Automation',
      legal_contract: 'Legal contract',
      finance_audit: 'Finance audit',
      regulatory_compliance: 'Regulatory compliance',
      business_ops: 'Business ops',
    },
  },
  'zh-TW': {
    loading: '正在載入公開評測資料…',
    loadError: '無法載入 benchmark-release.json，請重新整理或檢查連線。',
    sliceUnavailable: '目前選擇的軌道、情境、座標與定價組合沒有量測資料。',
    originSynthetic: '試點暫定範例（合成預設值，非實測供應商數據）',
    originEmpirical: '正式實測發布版本',
    profileBadge: 'profile=bench-v1 · 單次交辦 · 全新環境 · 自動核准',
    privateSplitNote: '48 題私有 frontier 題庫隔離於 harness-relay-pro',
    timeCapped: 'time_capped（短時限截斷）',
    trackP: '產品配置 P（主前緣）',
    trackH: 'harness 組合差異 H（獨立對照）',
    trackT: '團隊 T（Phase 2）',
    trackTTitle: '團隊軌 Track T 尚未發布',
    trackTBody: '由首席成員組隊的評測獨立呈現，不從單 agent（Track P）推算，也不與單 agent 前緣混排。實測與 Meta-Eval 題集排在 Phase 2。',
    trackHBanner:
      'Track H 在固定模型端點下對照不同 harness。harness 實作、預設 effort 與 API 協定同時改變、不可拆分，因此獨立呈現，不併入 Track P 主前緣。',
    scenarioLabel: '情境',
    axisLabel: '座標與定價條件',
    costRef: '平均參考服務費（USD／件）',
    costApiList: 'API 標價等價（USD／件）',
    wallSeconds: '平均外部耗時（秒／件）',
    humanApprovals: '人工核准次數（次／件）',
    volumeOption: (n, canonical) => (canonical ? `N=${n} 件／月（主要口徑）` : `N=${n} 件／月（敏感度）`),
    cacheOriginal: '原價（含快取）',
    cacheCold: '冷價反事實',
    cacheWord: (mode) => (mode === 'cold' ? '冷價反事實' : '原價'),
    scaleLinear: '線性軸',
    scaleLog: 'Log 軸（獨立 $0 欄）',
    layerPoint: '點估計前緣',
    layerConfirmed: '確認性前緣',
    searchPlaceholder: '搜尋配置／harness…',
    filterDim: '淡化未選（保留原前緣）',
    filterOnly: '只看篩後（隱藏原前緣線）',
    chartTitleP: 'Cost-to-Outcome Pareto 前緣圖',
    chartTitleH: 'harness 組合差異散佈圖',
    confirmedEmpty:
      '此範圍目前無確認性前緣（confirmed_frontier 為空）：本批次屬於試點暫定（provisional）或尚未通過事前檢定力與跨 N／冷價頻率 ≥ 0.90 門檻；底層散點完整保留，不以點估計線冒充確認線。',
    invalidScope: 'analysis_invalid：分析完整性閘門未通過，前緣線與同預算推薦已停用。',
    scopeSummary: (planned, eligible, excluded) =>
      `事前登記 ${planned} 個配置 · 合格 ${eligible} 個 · 未納入金額前緣 ${excluded} 個（全部列於下方完整結果表）。`,
    zeroColLabel: '已驗證 $0',
    budgetLineLabel: (l) => `平均預算 L=$${l}`,
    legendPoint: '點估計前緣',
    legendConfirmed: '確認性前緣',
    legendWinner: '同預算勝出',
    legendCi: '95% 信賴區間',
    inspectorHint: '點擊或聚焦圖上任一點可檢視精確數值，或在下方勾選 2–4 個配置進行對比。',
    inspectorSuccess: '成功率',
    inspectorX: 'X 座標值',
    inspectorWall: '平均耗時',
    inspectorAddCompare: '加入對比',
    inspectorInCompare: '已在對比中',
    budgetTitle: '同預算推薦',
    budgetHint: (axis, n, cache) =>
      `每件平均${axis === 'cost_api_list_usd' ? ' API 標價' : '參考服務費'}上限（USD／件 · N=${n}／月 · ${cache === 'cold' ? '冷價' : '原價'}）。`,
    budgetUnit: 'USD／件',
    budgetNote: '平均費用不等於單次硬上限；失敗交辦也會花錢。以未四捨五入有理數精確比較 C ≤ L，完全同分全數並列。',
    constraintUnpinned: '排除未鎖定版本模型（unpinned）',
    constraintMaxWall: '耗時上限（秒）：',
    budgetNonMonetary: '請將 X 軸切回「平均參考服務費」或「API 標價等價」以啟用美元預算推薦。',
    budgetInvalid: '請輸入非負十進位美元金額（例如 0.15）。',
    budgetInvalidConstraint: '請為篩選條件輸入有效的非負數字（例如 120 秒）。',
    budgetNoEligible: '目前沒有任何合格配置符合已啟用的限制條件。',
    budgetNoAffordable: (min) => `此預算內沒有合格配置（最低合格平均費用：${min !== null ? `$${min.toFixed(4)}` : '—'}）。`,
    budgetWinnersHead: (rate, count) => `預算內最高成功率（${rate}，共 ${count} 個並列）：`,
    badgePointFront: '點估計前緣',
    badgeConfirmedFront: '確認前緣',
    badgeEligible: '合格（非前緣）',
    badgeExcluded: '未進前緣',
    badgeBudgetDominated: '預算內同最高成功率（前緣上被支配）',
    exportCsv: '下載 CSV（附條件標記）',
    exportJson: '下載 JSON 資料包',
    compareTitle: '2–4 配置並排對比',
    compareHint: '在下方完整結果表勾選 2 至 4 個配置，即可並排比較指標並檢視配對同時 95% 信賴區間。',
    compareSwap: '反轉方向（B − A）',
    comparePairHead: '配對同時 95% 信賴區間（A − B）',
    compareXDiff: (axis) =>
      axis === 'wall_seconds'
        ? { title: '耗時差 d_X（A − B）', hint: '負值＝A 較快', unit: 's' }
        : axis === 'human_approvals'
          ? { title: '人工核准差 d_X（A − B）', hint: '負值＝A 需較少核准', unit: '次' }
          : { title: '成本差 d_C（A − B）', hint: '負值＝A 較便宜', unit: 'USD' },
    compareSuccDiff: '成功率差 d_p（A − B）',
    compareSuccHint: '正值＝A 成功率較高',
    compareDom: '單 case 支配判定',
    compareADomB: 'A 支配 B',
    compareBDomA: 'B 支配 A',
    supportLabel: (v) =>
      ({
        supports_a_dominates_b: '支持（A 支配 B）',
        excludes_a_dominates_b: '排除（A 支配 B）',
        supports_b_dominates_a: '支持（B 支配 A）',
        excludes_b_dominates_a: '排除（B 支配 A）',
        inconclusive: '尚無定論',
        not_applicable: '不適用',
      })[v] ?? v,
    compareNoPair: '此切片未收錄這組配置的配對差異（其中至少一個未進入合格集合）。',
    tableTitle: '完整結果表（所有事前登記配置）',
    tableSubtitle: '未定價、被排除或未量測的配置皆完整保留，不隱藏。',
    colCompare: (n) => `對比 (${n}/4)`,
    colConfig: '配置（harness／模型／effort）',
    colProtocol: 'API 協定',
    colSuccess: '成功率（95% CI）',
    colX: 'X 座標值',
    colCps: '每成功成本',
    colWall: '平均耗時',
    colStatus: '前緣狀態',
    colFlags: '旗標與排除理由',
    noObservedSuccess: '無觀測成功',
    unpriced: '未定價',
    anchorsTitle: '公開錨點 Anchor（另表呈現）',
    anchorsSubtitle: '公開錨點絕不計入主前緣、成功率或成本分母；private − anchor 僅作題庫污染調查訊號。',
    colAnchorRate: 'Anchor 成功率',
    colAnchorGap: 'private − anchor 差',
    colAnchorField: 'Frontier 欄位',
    disclosuresTitle: '完整方法學揭露（7 大類清單）',
    d1: '1. 被測組合與版本譜系',
    d2: '2. 題庫範圍與可見性',
    d3: '3. 執行條件（bench-v1）',
    d4: '4. 評分器與人工抽檢',
    d5: '5. 費用口徑',
    d6: '6. 統計與推論',
    d7: '7. 營運與可信度',
    rateCardTitle: '可稽核價目表（Rate Card）',
    rateCardSubtitle: '每一筆公開美元成本都由凍結且具內容雜湊的價目表算出。',
    rateCardPlaceholderBanner:
      '此資料包目前採用試點預設價目表（來源為 placeholder://）；正式實測發布會附帶供應商定價來源網址與 SHA-256 驗證雜湊。',
    rcProvider: '計費供應商',
    rcSku: '解析模型／SKU',
    rcTier: '層級',
    rcEffective: '生效期間',
    rcRates: '費率（USD／百萬 tokens）',
    rcSource: '來源參照與 SHA-256',
    rcStatus: '稽核狀態',
    rcStatusPlaceholder: '試點預設值',
    rcStatusAudited: '已稽核',
    subTitle: '訂閱制方案容量證明',
    subSubtitle: '包月訂閱方案必須驗證當月 N 件容量後，才得計入參考服務費；未驗證方案會被排除於金額前緣之外。',
    subPlan: '方案 ID',
    subProvider: '供應商',
    subFee: '固定月費',
    subCases: '已驗證價目情境',
    subDetails: '各情境佐證',
    subVerifiedBadge: (v, total) => `已驗證 ${v}/${total}`,
    scenarios: {
      composite: '綜合（8 大情境）',
      impl: '功能實作',
      debug: '除錯定位',
      refactor_review: '重構與審查',
      automation: '自動化腳本',
      legal_contract: '合約審閱',
      finance_audit: '財務稽核',
      regulatory_compliance: '法遵檢核',
      business_ops: '商務營運',
    },
  },
};

// ---------------------------------------------------------------------------
// 4. Safe DOM & SVG Builders (no innerHTML with dynamic data)
// ---------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') node.textContent = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

function formatX(val, axis, lang) {
  if (val === null || val === undefined) return '—';
  if (axis === 'wall_seconds') return `${val.toFixed(1)} s`;
  if (axis === 'human_approvals') return lang === 'zh-TW' ? `${val.toFixed(2)} 次` : val.toFixed(2);
  return `$${val.toFixed(4)}`;
}

function formatPct(val, digits = 1) {
  if (val === null || val === undefined) return '—';
  return `${(val * 100).toFixed(digits)}%`;
}

function formatSignedDiff(val, kind) {
  if (val === null || val === undefined) return '—';
  const sign = val > 0 ? '+' : '';
  if (kind === 'pp') return `${sign}${(val * 100).toFixed(1)} pp`;
  if (kind === 's') return `${sign}${val.toFixed(1)} s`;
  if (kind === 'count') return `${sign}${val.toFixed(2)}`;
  return `${sign}${val.toFixed(4)}`;
}

function triggerDownload(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// 5. Interactive Explorer App
// ---------------------------------------------------------------------------

export function mountBenchmarkExplorer(root, lang = 'en') {
  const t = COPY[lang] ?? COPY.en;
  const dataUrl = root.getAttribute('data-src') || '../assets/benchmark-release.json';

  const state = {
    bundle: null,
    error: null,
    track: 'P',
    scenario: 'composite',
    costAxis: 'cost_ref_usd',
    nPerMonth: 100,
    cachePrice: 'original',
    xScale: 'linear',
    frontierLayer: 'point',
    searchText: '',
    filterMode: 'dim',
    budgetInput: '0.15',
    excludeUnpinned: false,
    maxWallInput: '',
    focusedBuildId: null,
    compareInitialized: false,
    compareIds: [],
    pairA: null,
    pairB: null,
    composingKey: null,
  };

  function renderPreservingInput(focusKey, selectionStart, selectionEnd) {
    render();
    if (!focusKey) return;
    const next = root.querySelector(`[data-focus-key="${focusKey}"]`);
    if (next && typeof next.focus === 'function') {
      next.focus();
      if (typeof next.setSelectionRange === 'function' && selectionStart !== null && selectionEnd !== null) {
        const len = next.value.length;
        next.setSelectionRange(Math.min(selectionStart, len), Math.min(selectionEnd, len));
      }
    }
  }

  function makeLiveInput(attrs, focusKey, onValueChange) {
    return el('input', {
      ...attrs,
      'data-focus-key': focusKey,
      onCompositionstart: () => {
        state.composingKey = focusKey;
      },
      onCompositionend: (ev) => {
        state.composingKey = null;
        onValueChange(ev.target.value);
        renderPreservingInput(focusKey, ev.target.selectionStart, ev.target.selectionEnd);
      },
      onInput: (ev) => {
        onValueChange(ev.target.value);
        if (state.composingKey === focusKey || ev.isComposing) return;
        renderPreservingInput(focusKey, ev.target.selectionStart, ev.target.selectionEnd);
      },
    });
  }

  function getAvailableScenarios(bundle, track) {
    const order = [
      'composite',
      'impl',
      'debug',
      'refactor_review',
      'automation',
      'legal_contract',
      'finance_audit',
      'regulatory_compliance',
      'business_ops',
    ];
    const present = new Set(bundle.release.scope_catalog.filter((s) => s.track === track).map((s) => s.scenario));
    return order.filter((s) => present.has(s));
  }

  function resolveCurrentScope(bundle) {
    const scopes = bundle.release.scope_catalog.filter((s) => s.track === state.track);
    let desc = scopes.find((s) => s.scenario === state.scenario);
    if (!desc && scopes.length > 0) {
      desc = scopes[0];
      state.scenario = desc.scenario;
    }
    return desc ?? null;
  }

  function axisDisplayName(axis) {
    if (axis === 'cost_ref_usd') return t.costRef;
    if (axis === 'cost_api_list_usd') return t.costApiList;
    if (axis === 'wall_seconds') return t.wallSeconds;
    return t.humanApprovals;
  }

  function renderChart(view, visibleIds, winnerIds, parsedBudgetNum) {
    const width = 760;
    const height = 390;
    const padLeft = state.xScale === 'log' ? 112 : 62;
    const padRight = 28;
    const padTop = 24;
    const padBottom = 52;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const eligibleRows = view.rows.filter((r) => r.plot_state === 'eligible_point' && r.x?.estimate !== null && r.y?.estimate !== null);
    const zeroSet = new Set(view.zero_cost_build_ids);
    const positiveXs = eligibleRows.map((r) => r.x.estimate).filter((x) => x > 0);
    const maxValX =
      Math.max(view.scope.cost_axis === 'wall_seconds' ? 10 : 0.35, ...eligibleRows.map((r) => r.x.estimate), parsedBudgetNum ?? 0) * 1.08;
    const minPosX = positiveXs.length > 0 ? Math.min(...positiveXs) * 0.7 : 0.01;

    const mapX = (val, buildId) => {
      if (state.xScale === 'log') {
        if (val === 0 && (zeroSet.has(buildId) || buildId === '__budget__')) return 76;
        const clamped = Math.max(minPosX, val);
        const frac = (Math.log10(clamped) - Math.log10(minPosX)) / Math.max(0.001, Math.log10(maxValX) - Math.log10(minPosX));
        return padLeft + frac * plotW;
      }
      return padLeft + (val / Math.max(0.0001, maxValX)) * plotW;
    };
    const mapY = (p) => padTop + (1 - Math.max(0, Math.min(1, p))) * plotH;

    // Coincident coordinate grouping (never jitter!)
    const coordGroups = new Map();
    for (const r of eligibleRows) {
      if (state.filterMode === 'only' && !visibleIds.has(r.config.config_build_id)) continue;
      const key = `${r.x.exact_estimate ?? r.x.estimate}|${r.y.exact_estimate ?? r.y.estimate}`;
      const list = coordGroups.get(key) ?? [];
      list.push(r);
      coordGroups.set(key, list);
    }

    const rowById = new Map(view.rows.map((r) => [r.config.config_build_id, r]));
    const activeGroups =
      state.filterMode === 'only' ? [] : state.frontierLayer === 'confirmed' ? view.confirmed_frontier_groups : view.point_frontier_groups;

    const lineCoords = [];
    for (const grp of activeGroups) {
      const first = rowById.get(grp[0]);
      if (!first || first.x?.estimate === null || first.y?.estimate === null) continue;
      const isZero = first.x.estimate === 0 && zeroSet.has(first.config.config_build_id);
      lineCoords.push({
        x: mapX(first.x.estimate, first.config.config_build_id),
        y: mapY(first.y.estimate),
        zero: isZero,
      });
    }

    const drawableLine = lineCoords.filter((pt) => !(state.xScale === 'log' && pt.zero));
    const svgChildren = [];

    // Y grid lines
    for (const p of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      const y = mapY(p);
      svgChildren.push(
        svgEl('line', { x1: padLeft, y1: y, x2: width - padRight, y2: y, stroke: 'var(--border)', 'stroke-width': 1 }),
        svgEl('text', {
          x: padLeft - 8,
          y: y + 4,
          'text-anchor': 'end',
          'font-size': 11,
          fill: 'var(--muted)',
          text: `${Math.round(p * 100)}%`,
        }),
      );
    }

    // Verified zero-cost column on log scale
    if (state.xScale === 'log') {
      svgChildren.push(
        svgEl('rect', {
          x: 54,
          y: padTop,
          width: 44,
          height: plotH,
          fill: 'var(--surface-2)',
          stroke: 'var(--border)',
          'stroke-dasharray': '3,3',
          rx: 4,
        }),
        svgEl('text', { x: 76, y: height - 28, 'text-anchor': 'middle', 'font-size': 10, fill: 'var(--muted)', text: t.zeroColLabel }),
      );
    }

    // X ticks
    const tickFracs = state.xScale === 'linear' ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.33, 0.66, 1];
    for (const frac of tickFracs) {
      const xVal =
        state.xScale === 'linear' ? frac * maxValX : Math.pow(10, Math.log10(minPosX) + frac * (Math.log10(maxValX) - Math.log10(minPosX)));
      const xPos = padLeft + frac * plotW;
      const tickLabel =
        view.scope.cost_axis === 'wall_seconds' || view.scope.cost_axis === 'human_approvals' ? xVal.toFixed(1) : `$${xVal.toFixed(2)}`;
      svgChildren.push(
        svgEl('line', { x1: xPos, y1: padTop, x2: xPos, y2: padTop + plotH, stroke: 'var(--border)', 'stroke-width': 1, opacity: 0.45 }),
        svgEl('text', { x: xPos, y: padTop + plotH + 17, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--muted)', text: tickLabel }),
      );
    }

    // Budget shading & vertical line (never shown when analysis_invalid!)
    const isMonetary = view.scope.cost_axis === 'cost_ref_usd' || view.scope.cost_axis === 'cost_api_list_usd';
    if (view.scope.analysis_status !== 'analysis_invalid' && isMonetary && parsedBudgetNum !== null && parsedBudgetNum <= maxValX) {
      const bx = mapX(parsedBudgetNum, '__budget__');
      const shadeStart = state.xScale === 'log' && parsedBudgetNum === 0 ? 54 : padLeft;
      const shadeWidth = state.xScale === 'log' && parsedBudgetNum === 0 ? 44 : Math.max(0, bx - padLeft);
      svgChildren.push(
        svgEl('rect', {
          x: shadeStart,
          y: padTop,
          width: shadeWidth,
          height: plotH,
          fill: 'var(--ok)',
          opacity: 0.1,
        }),
        svgEl('line', {
          x1: bx,
          y1: padTop,
          x2: bx,
          y2: padTop + plotH,
          stroke: 'var(--ok)',
          'stroke-width': 2,
          'stroke-dasharray': '5,4',
        }),
        svgEl('text', {
          x: Math.min(bx + 5, width - 120),
          y: padTop + 14,
          'font-size': 11,
          'font-weight': 600,
          fill: 'var(--ok)',
          text: t.budgetLineLabel(state.budgetInput.trim()),
        }),
      );
    }

    // Frontier polyline
    if (drawableLine.length >= 2) {
      svgChildren.push(
        svgEl('polyline', {
          points: drawableLine.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' '),
          fill: 'none',
          stroke: state.frontierLayer === 'confirmed' ? 'var(--ok)' : 'var(--info)',
          'stroke-width': 2.2,
          'stroke-dasharray': state.frontierLayer === 'confirmed' ? undefined : '6,4',
        }),
      );
    }

    // Plotted points & 95% CI whiskers
    for (const grp of coordGroups.values()) {
      const primary = grp[0];
      const cx = mapX(primary.x.estimate, primary.config.config_build_id);
      const cy = mapY(primary.y.estimate);
      const anyVisible = grp.some((g) => visibleIds.has(g.config.config_build_id));
      const opacity = state.filterMode === 'dim' && !anyVisible ? 0.22 : 1;
      const isPointFront = grp.some((g) => g.point_frontier);
      const isConfirmed = grp.some((g) => g.confirmed_frontier);
      const isFocused = grp.some((g) => g.config.config_build_id === state.focusedBuildId);
      const isWinner = grp.some((g) => winnerIds.has(g.config.config_build_id));
      const yCi = primary.y.ci;
      const brandColor = agentColorVar(primary.config.harness);

      const gChildren = [];
      if (yCi) {
        const yLo = mapY(yCi[0]);
        const yHi = mapY(yCi[1]);
        gChildren.push(
          svgEl('line', { x1: cx, y1: yLo, x2: cx, y2: yHi, stroke: 'var(--muted)', 'stroke-width': 1.2, opacity: 0.7 }),
          svgEl('line', { x1: cx - 4, y1: yLo, x2: cx + 4, y2: yLo, stroke: 'var(--muted)', 'stroke-width': 1.2, opacity: 0.7 }),
          svgEl('line', { x1: cx - 4, y1: yHi, x2: cx + 4, y2: yHi, stroke: 'var(--muted)', 'stroke-width': 1.2, opacity: 0.7 }),
        );
      }

      if (isFocused || isWinner) {
        gChildren.push(
          svgEl('circle', {
            cx,
            cy,
            r: 11,
            fill: 'none',
            stroke: isWinner ? 'var(--ok)' : 'var(--decide)',
            'stroke-width': 2.2,
          }),
        );
      }

      if (state.frontierLayer === 'confirmed' && isConfirmed) {
        gChildren.push(
          svgEl('circle', { cx, cy, r: 8, fill: 'none', stroke: 'var(--ok)', 'stroke-width': 2 }),
          svgEl('circle', { cx, cy, r: 4.8, fill: brandColor }),
        );
      } else if (state.frontierLayer === 'point' && isPointFront) {
        gChildren.push(svgEl('circle', { cx, cy, r: 6.5, fill: brandColor, stroke: 'var(--bg)', 'stroke-width': 1.6 }));
      } else {
        gChildren.push(svgEl('circle', { cx, cy, r: 5.5, fill: 'var(--bg)', stroke: brandColor, 'stroke-width': 2 }));
      }

      const shortName = primary.config.display_name.split(' ')[0];
      const labelText = grp.length > 1 ? `${shortName} ×${grp.length}` : shortName;
      const anchorRight = cx > width - 135;
      const groupNames = grp.map((g) => g.config.display_name).join(' / ');
      gChildren.push(
        svgEl('text', {
          x: anchorRight ? cx - 10 : cx + 10,
          y: cy - 4,
          'text-anchor': anchorRight ? 'end' : 'start',
          'font-size': 11,
          'font-weight': 600,
          fill: 'var(--text)',
          text: labelText,
        }),
        svgEl('title', {
          text: `${groupNames} — ${t.inspectorSuccess}: ${formatPct(primary.y.estimate)}, ${t.inspectorX}: ${formatX(primary.x.estimate, view.scope.cost_axis, lang)}`,
        }),
      );

      const selectThis = () => {
        state.focusedBuildId = primary.config.config_build_id;
        render();
      };

      svgChildren.push(
        svgEl(
          'g',
          {
            opacity,
            tabindex: 0,
            role: 'button',
            'aria-label': `${groupNames}: ${formatPct(primary.y.estimate)}, ${formatX(primary.x.estimate, view.scope.cost_axis, lang)}`,
            style: 'cursor:pointer',
            onClick: selectThis,
            onKeydown: (ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                selectThis();
              }
            },
          },
          gChildren,
        ),
      );
    }

    // X axis label (fully localized)
    const xLabelText =
      view.scope.cost_axis === 'cost_ref_usd'
        ? `${t.costRef} · N=${view.scope.n_per_month} · ${t.cacheWord(view.scope.cache_price)}`
        : view.scope.cost_axis === 'cost_api_list_usd'
          ? `${t.costApiList} · ${t.cacheWord(view.scope.cache_price)}`
          : view.scope.cost_axis === 'wall_seconds'
            ? t.wallSeconds
            : t.humanApprovals;

    svgChildren.push(
      svgEl('text', {
        x: padLeft + plotW / 2,
        y: height - 10,
        'text-anchor': 'middle',
        'font-size': 12,
        fill: 'var(--muted)',
        text: xLabelText,
      }),
    );

    const svg = svgEl(
      'svg',
      {
        viewBox: `0 0 ${width} ${height}`,
        class: 'bm-chart-svg',
        role: 'img',
        'aria-label': state.track === 'H' ? t.chartTitleH : t.chartTitleP,
      },
      svgChildren,
    );

    return el('div', { className: 'bm-chart-wrap' }, svg);
  }

  function toggleCompare(buildId) {
    state.compareInitialized = true;
    if (state.compareIds.includes(buildId)) {
      state.compareIds = state.compareIds.filter((id) => id !== buildId);
    } else if (state.compareIds.length >= 4) {
      state.compareIds = [...state.compareIds.slice(1), buildId];
    } else {
      state.compareIds = [...state.compareIds, buildId];
    }
    if (!state.compareIds.includes(state.pairA)) state.pairA = state.compareIds[0] ?? null;
    if (!state.compareIds.includes(state.pairB) || state.pairB === state.pairA) {
      state.pairB = state.compareIds.find((id) => id !== state.pairA) ?? null;
    }
    render();
  }

  function render() {
    root.textContent = '';

    if (state.error) {
      root.appendChild(el('div', { className: 'bm-banner bm-banner-danger', text: state.error }));
      return;
    }
    if (!state.bundle) {
      root.appendChild(el('div', { className: 'bm-loading', text: t.loading }));
      return;
    }

    const bundle = state.bundle;
    const rel = bundle.release;
    const canonicalN = bundle.cost_policy?.canonical_n_per_month ?? 100;
    const stack = el('div', { className: 'bm-stack' });

    const desc = state.track === 'T' ? null : resolveCurrentScope(bundle);
    const resolved =
      desc && state.track !== 'T'
        ? resolveQueryForScope(bundle, desc.comparison_scope_id, {
            cost_axis: state.costAxis,
            n_per_month: state.nPerMonth,
            cache_price: state.cachePrice,
          })
        : null;

    if (resolved) {
      state.costAxis = resolved.cost_axis;
      state.nPerMonth = resolved.n_per_month;
      state.cachePrice = resolved.cache_price;
    }

    const view = resolved
      ? buildFrontierView(bundle, {
          comparison_scope_id: resolved.comparison_scope_id,
          cost_axis: resolved.cost_axis,
          price_case_id: resolved.price_case_id,
          inference_scope: 'fixed_suite',
        })
      : null;

    // 1. Condition & provenance strip
    const originBadge =
      bundle.data_origin === 'published_empirical'
        ? el('span', { className: 'bm-badge bm-badge-ok', text: t.originEmpirical })
        : el('span', { className: 'bm-badge bm-badge-warn', text: t.originSynthetic });

    const stripItems = [
      el('span', { className: 'bm-badge bm-badge-info', text: t.profileBadge }),
      originBadge,
      el('span', { className: 'bm-mono', text: `${rel.release_id} (${rel.status})` }),
      el('span', { text: `· suite ${rel.lineage.suite_version}` }),
      el('span', { text: `· Relay ${rel.lineage.relay_commit}` }),
      el('span', { text: `· ${t.privateSplitNote}` }),
    ];
    if (view && view.view_flags.includes('time_capped')) {
      stripItems.push(el('span', { className: 'bm-badge bm-badge-warn', text: t.timeCapped }));
    }
    stack.appendChild(el('div', { className: 'bm-strip' }, stripItems));

    // 2. Track switcher
    const switchTrack = (nextTrack) => {
      state.track = nextTrack;
      state.nPerMonth = canonicalN;
      state.cachePrice = 'original';
      state.costAxis = nextTrack === 'H' ? 'cost_api_list_usd' : 'cost_ref_usd';
      state.compareInitialized = false;
      state.compareIds = [];
      state.pairA = null;
      state.pairB = null;
      state.focusedBuildId = null;
      render();
    };

    const trackTabs = el('div', { className: 'bm-tabs', role: 'tablist' }, [
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(state.track === 'P'),
        className: `bm-tab ${state.track === 'P' ? 'is-active' : ''}`,
        text: t.trackP,
        onClick: () => switchTrack('P'),
      }),
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(state.track === 'H'),
        className: `bm-tab ${state.track === 'H' ? 'is-active' : ''}`,
        text: t.trackH,
        onClick: () => switchTrack('H'),
      }),
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(state.track === 'T'),
        className: `bm-tab ${state.track === 'T' ? 'is-active' : ''}`,
        text: t.trackT,
        onClick: () => switchTrack('T'),
      }),
    ]);
    stack.appendChild(trackTabs);

    if (state.track === 'T') {
      stack.appendChild(
        el('section', { className: 'bm-card' }, [el('h2', { text: t.trackTTitle }), el('p', { className: 'bm-note', text: t.trackTBody })]),
      );
    } else {
      // 3. Controls card (ALWAYS rendered for Track P / H even if a slice is missing)
      const scenarios = getAvailableScenarios(bundle, state.track);
      const scenarioRow = el('div', { className: 'bm-control-row' }, [
        el('span', { className: 'bm-control-label', text: t.scenarioLabel }),
        ...scenarios.map((sc) =>
          el('button', {
            type: 'button',
            className: `bm-pill ${state.scenario === sc ? 'is-active' : ''}`,
            text: t.scenarios[sc] ?? sc,
            onClick: () => {
              state.scenario = sc;
              render();
            },
          }),
        ),
      ]);

      const availableAxes = resolved?.available_axes ?? [];
      const availableCases = resolved?.available_cases ?? [];
      const uniqueVolumes = Array.from(new Set(availableCases.map((c) => c.n_per_month))).sort((a, b) => a - b);
      const uniqueCaches = Array.from(new Set(availableCases.map((c) => c.cache_price)));

      const axisControls = [
        el('span', { className: 'bm-control-label', text: t.axisLabel }),
        el(
          'select',
          {
            className: 'bm-select',
            'aria-label': t.axisLabel,
            onChange: (ev) => {
              state.costAxis = ev.target.value;
              render();
            },
          },
          availableAxes.map((ax) => el('option', { value: ax, selected: state.costAxis === ax, text: axisDisplayName(ax) })),
        ),
      ];

      if (uniqueVolumes.length > 1) {
        axisControls.push(
          el(
            'select',
            {
              className: 'bm-select',
              'aria-label': 'N',
              onChange: (ev) => {
                state.nPerMonth = Number(ev.target.value);
                render();
              },
            },
            uniqueVolumes.map((n) =>
              el('option', { value: n, selected: state.nPerMonth === n, text: t.volumeOption(n, n === canonicalN) }),
            ),
          ),
        );
      }

      if (uniqueCaches.includes('original') && uniqueCaches.includes('cold')) {
        axisControls.push(
          el('button', {
            type: 'button',
            className: `bm-pill ${state.cachePrice === 'original' ? 'is-active' : ''}`,
            text: t.cacheOriginal,
            onClick: () => {
              state.cachePrice = 'original';
              render();
            },
          }),
          el('button', {
            type: 'button',
            className: `bm-pill ${state.cachePrice === 'cold' ? 'is-active' : ''}`,
            text: t.cacheCold,
            onClick: () => {
              state.cachePrice = 'cold';
              render();
            },
          }),
        );
      }

      axisControls.push(
        el('button', {
          type: 'button',
          className: `bm-pill ${state.xScale === 'linear' ? 'is-active' : ''}`,
          text: t.scaleLinear,
          onClick: () => {
            state.xScale = 'linear';
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: `bm-pill ${state.xScale === 'log' ? 'is-active' : ''}`,
          text: t.scaleLog,
          onClick: () => {
            state.xScale = 'log';
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: `bm-pill ${state.frontierLayer === 'point' ? 'is-active' : ''}`,
          text: t.layerPoint,
          onClick: () => {
            state.frontierLayer = 'point';
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: `bm-pill ${state.frontierLayer === 'confirmed' ? 'is-active' : ''}`,
          text: t.layerConfirmed,
          onClick: () => {
            state.frontierLayer = 'confirmed';
            render();
          },
        }),
      );

      const searchInput = makeLiveInput(
        {
          type: 'search',
          className: 'bm-input bm-input-search',
          placeholder: t.searchPlaceholder,
          value: state.searchText,
          'aria-label': t.searchPlaceholder,
        },
        'search',
        (val) => {
          state.searchText = val;
        },
      );

      const filterSelect = el(
        'select',
        {
          className: 'bm-select',
          'aria-label': 'Filter mode',
          onChange: (ev) => {
            state.filterMode = ev.target.value;
            render();
          },
        },
        [
          el('option', { value: 'dim', selected: state.filterMode === 'dim', text: t.filterDim }),
          el('option', { value: 'only', selected: state.filterMode === 'only', text: t.filterOnly }),
        ],
      );

      stack.appendChild(
        el('section', { className: 'bm-card bm-controls' }, [
          scenarioRow,
          el('div', { className: 'bm-control-row' }, axisControls),
          el('div', { className: 'bm-control-row' }, [searchInput, filterSelect]),
        ]),
      );

      if (state.track === 'H') {
        stack.appendChild(el('div', { className: 'bm-banner bm-banner-info', text: t.trackHBanner }));
      }

      if (!view) {
        stack.appendChild(el('div', { className: 'bm-banner', text: t.sliceUnavailable }));
      } else {
        // Auto-seed 2 comparison builds once per track (never fights user clearing all checkboxes!)
        const eligibleIds = view.rows.filter((r) => r.plot_state === 'eligible_point').map((r) => r.config.config_build_id);
        if (!state.compareInitialized && state.compareIds.length === 0 && eligibleIds.length >= 2) {
          state.compareInitialized = true;
          state.compareIds = [eligibleIds[0], eligibleIds[eligibleIds.length - 1]];
          state.pairA = state.compareIds[0];
          state.pairB = state.compareIds[1];
        }

        const q = state.searchText.trim().toLowerCase();
        const visibleIds = new Set(
          view.rows
            .filter(
              (r) =>
                !q ||
                r.config.display_name.toLowerCase().includes(q) ||
                r.config.harness.toLowerCase().includes(q) ||
                r.config.model_id.toLowerCase().includes(q),
            )
            .map((r) => r.config.config_build_id),
        );

        const rec = computeBudgetRecommendation(view, state.budgetInput, {
          exclude_unpinned: state.excludeUnpinned,
          max_wall_seconds: state.maxWallInput.trim() || undefined,
        });
        const winnerSet = new Set(rec?.winner_build_ids ?? []);
        const parsedBudgetR = parseNonNegativeDecimal(state.budgetInput.trim());
        const parsedBudgetNum = parsedBudgetR ? rationalToNumber(parsedBudgetR) : null;

        // 4. Main Grid: Frontier Chart + Budget Recommendation
        const chartCardChildren = [
          el('div', { className: 'bm-card-head' }, [
            el('h2', {
              text: `${state.track === 'H' ? t.chartTitleH : t.chartTitleP} — ${t.scenarios[state.scenario] ?? state.scenario}`,
            }),
          ]),
        ];

        if (view.scope.analysis_status === 'analysis_invalid') {
          chartCardChildren.push(el('div', { className: 'bm-banner bm-banner-danger', text: t.invalidScope }));
        } else if (state.frontierLayer === 'confirmed' && view.confirmed_frontier_groups.length === 0) {
          chartCardChildren.push(el('div', { className: 'bm-banner', text: t.confirmedEmpty }));
        }

        chartCardChildren.push(renderChart(view, visibleIds, winnerSet, parsedBudgetNum));

        chartCardChildren.push(
          el('div', { className: 'bm-chart-legend' }, [
            el('span', { className: 'bm-legend-item' }, [
              el('span', { className: 'bm-swatch', style: 'background:var(--info)' }),
              t.legendPoint,
            ]),
            el('span', { className: 'bm-legend-item' }, [
              el('span', { className: 'bm-swatch', style: 'background:var(--ok)' }),
              t.legendConfirmed,
            ]),
            el('span', { className: 'bm-legend-item' }, [
              el('span', { className: 'bm-swatch', style: 'border:2px solid var(--ok);background:transparent' }),
              t.legendWinner,
            ]),
            el('span', { className: 'bm-legend-item', text: `| ${t.legendCi}` }),
          ]),
        );

        const focusedRow = view.rows.find((r) => r.config.config_build_id === state.focusedBuildId) ?? null;
        if (focusedRow) {
          const inCompare = state.compareIds.includes(focusedRow.config.config_build_id);
          chartCardChildren.push(
            el('div', { className: 'bm-inspector' }, [
              el('div', {}, [
                el('strong', {}, [
                  el('span', { className: 'bm-agent-dot', style: `background:${agentColorVar(focusedRow.config.harness)}` }),
                  focusedRow.config.display_name,
                ]),
                el('div', {
                  className: 'bm-note',
                  text: `${t.inspectorSuccess}: ${formatPct(focusedRow.y?.estimate)} · ${t.inspectorX}: ${formatX(focusedRow.x?.estimate, view.scope.cost_axis, lang)} · ${t.inspectorWall}: ${focusedRow.wall_seconds !== null ? `${focusedRow.wall_seconds.toFixed(1)} s` : '—'}`,
                }),
              ]),
              el('button', {
                type: 'button',
                className: `bm-pill ${inCompare ? 'is-active' : ''}`,
                text: inCompare ? t.inspectorInCompare : t.inspectorAddCompare,
                onClick: () => toggleCompare(focusedRow.config.config_build_id),
              }),
            ]),
          );
        } else {
          chartCardChildren.push(el('p', { className: 'bm-note', text: t.inspectorHint }));
        }

        const plannedCount = view.scope.planned_comparator_ids.length;
        const eligibleCount = view.scope.eligible_comparator_ids.length;
        chartCardChildren.push(
          el('p', { className: 'bm-note', text: t.scopeSummary(plannedCount, eligibleCount, plannedCount - eligibleCount) }),
        );

        // Budget recommendation aside
        const asideChildren = [el('h2', { text: t.budgetTitle })];
        if (state.costAxis === 'cost_ref_usd' || state.costAxis === 'cost_api_list_usd') {
          asideChildren.push(
            el('label', {
              className: 'bm-note',
              for: 'bm-budget-input',
              text: t.budgetHint(state.costAxis, view.scope.n_per_month, view.scope.cache_price),
            }),
            el('div', { className: 'bm-control-row', style: 'margin-top:8px' }, [
              makeLiveInput(
                {
                  id: 'bm-budget-input',
                  type: 'text',
                  inputmode: 'decimal',
                  className: 'bm-input bm-input-budget',
                  value: state.budgetInput,
                },
                'budget',
                (val) => {
                  state.budgetInput = val;
                },
              ),
              el('span', { className: 'bm-note', style: 'margin:0', text: t.budgetUnit }),
            ]),
            el(
              'div',
              { className: 'bm-presets' },
              ['0.05', '0.15', '0.30', '0.50'].map((val) =>
                el('button', {
                  type: 'button',
                  className: `bm-pill ${state.budgetInput.trim() === val ? 'is-active' : ''}`,
                  text: `$${val}`,
                  onClick: () => {
                    state.budgetInput = val;
                    render();
                  },
                }),
              ),
            ),
            el('div', { className: 'bm-constraints' }, [
              el('label', { className: 'bm-check-label' }, [
                el('input', {
                  type: 'checkbox',
                  className: 'bm-checkbox',
                  checked: state.excludeUnpinned,
                  onChange: (ev) => {
                    state.excludeUnpinned = ev.target.checked;
                    render();
                  },
                }),
                t.constraintUnpinned,
              ]),
              el('label', { className: 'bm-check-label' }, [
                t.constraintMaxWall,
                makeLiveInput(
                  {
                    type: 'text',
                    inputmode: 'decimal',
                    className: 'bm-input bm-input-wall',
                    placeholder: '—',
                    value: state.maxWallInput,
                  },
                  'max-wall',
                  (val) => {
                    state.maxWallInput = val;
                  },
                ),
              ]),
            ]),
            el('p', { className: 'bm-note', text: t.budgetNote }),
          );

          if (rec?.status === 'ready') {
            asideChildren.push(
              el('h3', {
                style: 'margin-top:12px',
                text: t.budgetWinnersHead(formatPct(rec.winning_success_rate), rec.winner_build_ids.length),
              }),
              el(
                'div',
                { className: 'bm-winner-list' },
                rec.winner_build_ids.map((id) => {
                  const row = view.rows.find((r) => r.config.config_build_id === id);
                  if (!row) return null;
                  return el('div', { className: 'bm-winner-card' }, [
                    el('div', { className: 'bm-winner-title' }, [
                      el('span', { className: 'bm-agent-dot', style: `background:${agentColorVar(row.config.harness)}` }),
                      row.config.display_name,
                    ]),
                    el('div', {
                      className: 'bm-note',
                      text: `${formatPct(row.y?.estimate)} · ${formatX(row.x?.estimate, view.scope.cost_axis, lang)} · ${
                        row.point_frontier ? t.badgePointFront : t.badgeBudgetDominated
                      }`,
                    }),
                  ]);
                }),
              ),
            );
          } else if (rec?.status === 'no_affordable') {
            asideChildren.push(
              el('div', { className: 'bm-banner', style: 'margin-top:10px', text: t.budgetNoAffordable(rec.min_considered_cost_usd) }),
            );
          } else if (rec?.status === 'no_eligible') {
            asideChildren.push(el('div', { className: 'bm-banner', style: 'margin-top:10px', text: t.budgetNoEligible }));
          } else if (rec?.status === 'invalid_constraint') {
            asideChildren.push(el('div', { className: 'bm-banner', style: 'margin-top:10px', text: t.budgetInvalidConstraint }));
          } else if (rec?.status === 'invalid_budget') {
            asideChildren.push(el('div', { className: 'bm-banner', style: 'margin-top:10px', text: t.budgetInvalid }));
          } else if (rec?.status === 'invalid_scope') {
            asideChildren.push(el('div', { className: 'bm-banner bm-banner-danger', style: 'margin-top:10px', text: t.invalidScope }));
          }
        } else {
          asideChildren.push(el('p', { className: 'bm-note', text: t.budgetNonMonetary }));
        }

        asideChildren.push(
          el('div', { className: 'bm-actions' }, [
            el('button', {
              type: 'button',
              className: 'bm-btn',
              text: t.exportCsv,
              onClick: () =>
                triggerDownload(
                  `harness-relay-benchmark-${view.scope.track}-${view.scope.scenario}-${view.scope.price_case_id}.csv`,
                  exportViewCsv(view),
                  'text/csv;charset=utf-8',
                ),
            }),
            el('button', {
              type: 'button',
              className: 'bm-btn',
              text: t.exportJson,
              onClick: () =>
                triggerDownload(`harness-relay-benchmark-${rel.release_id}.json`, JSON.stringify(bundle, null, 2), 'application/json'),
            }),
          ]),
        );

        stack.appendChild(
          el('div', { className: 'bm-main-grid' }, [
            el('section', { className: 'bm-card' }, chartCardChildren),
            el('aside', { className: 'bm-card' }, asideChildren),
          ]),
        );

        // 5. 2–4 Configuration Side-by-Side Comparison
        const compareRows = state.compareIds.map((id) => view.rows.find((r) => r.config.config_build_id === id)).filter(Boolean);
        const compareSectionChildren = [
          el('div', { className: 'bm-card-head' }, [
            el('h2', { text: `${t.compareTitle} (${compareRows.length}/4)` }),
            compareRows.length >= 2
              ? el('button', {
                  type: 'button',
                  className: 'bm-pill',
                  text: t.compareSwap,
                  onClick: () => {
                    const prevA = state.pairA ?? compareRows[0].config.config_build_id;
                    const prevB = state.pairB ?? compareRows[1].config.config_build_id;
                    state.pairA = prevB;
                    state.pairB = prevA;
                    render();
                  },
                })
              : null,
          ]),
        ];

        if (compareRows.length < 2) {
          compareSectionChildren.push(el('p', { className: 'bm-note', text: t.compareHint }));
        } else {
          compareSectionChildren.push(
            el(
              'div',
              { className: 'bm-table-wrap' },
              el('table', { className: 'bm-table' }, [
                el(
                  'thead',
                  {},
                  el('tr', {}, [
                    el('th', { text: t.colConfig }),
                    el('th', { text: t.colSuccess }),
                    el('th', { text: t.colX }),
                    el('th', { text: t.colCps }),
                    el('th', { text: t.colWall }),
                    el('th', { text: t.colStatus }),
                  ]),
                ),
                el(
                  'tbody',
                  {},
                  compareRows.map((row) =>
                    el('tr', {}, [
                      el('td', {}, [
                        el('strong', {}, [
                          el('span', { className: 'bm-agent-dot', style: `background:${agentColorVar(row.config.harness)}` }),
                          row.config.display_name,
                        ]),
                        el('div', { className: 'bm-note', text: `${row.config.account_class} · ${row.config.sandbox_class}` }),
                      ]),
                      el('td', {}, [
                        formatPct(row.y?.estimate),
                        row.y?.ci
                          ? el('div', { className: 'bm-note', text: `[${formatPct(row.y.ci[0], 0)}, ${formatPct(row.y.ci[1], 0)}]` })
                          : null,
                      ]),
                      el('td', { text: formatX(row.x?.estimate, view.scope.cost_axis, lang) }),
                      el('td', {
                        text:
                          row.cps?.status === 'no_observed_success'
                            ? t.noObservedSuccess
                            : row.cps?.estimate !== null && row.cps?.estimate !== undefined
                              ? `$${row.cps.estimate.toFixed(4)}`
                              : '—',
                      }),
                      el('td', { text: row.wall_seconds !== null ? `${row.wall_seconds.toFixed(1)} s` : '—' }),
                      el('td', {}, [
                        row.confirmed_frontier
                          ? el('span', { className: 'bm-badge bm-badge-ok', text: t.badgeConfirmedFront })
                          : row.point_frontier
                            ? el('span', { className: 'bm-badge bm-badge-info', text: t.badgePointFront })
                            : row.plot_state === 'eligible_point'
                              ? el('span', { className: 'bm-badge', text: t.badgeEligible })
                              : el('span', { className: 'bm-badge bm-badge-warn', text: t.badgeExcluded }),
                      ]),
                    ]),
                  ),
                ),
              ]),
            ),
          );

          const activeA = compareRows.some((r) => r.config.config_build_id === state.pairA)
            ? state.pairA
            : compareRows[0].config.config_build_id;
          const activeB = compareRows.some((r) => r.config.config_build_id === state.pairB && state.pairB !== activeA)
            ? state.pairB
            : compareRows.find((r) => r.config.config_build_id !== activeA).config.config_build_id;
          state.pairA = activeA;
          state.pairB = activeB;

          if (compareRows.length > 2) {
            compareSectionChildren.push(
              el('div', { className: 'bm-control-row', style: 'margin-top:12px' }, [
                el('span', { className: 'bm-control-label', text: 'A =' }),
                el(
                  'select',
                  {
                    className: 'bm-select',
                    'aria-label': 'Config A',
                    onChange: (ev) => {
                      state.pairA = ev.target.value;
                      if (state.pairB === state.pairA) {
                        state.pairB = compareRows.find((r) => r.config.config_build_id !== state.pairA).config.config_build_id;
                      }
                      render();
                    },
                  },
                  compareRows.map((r) =>
                    el('option', {
                      value: r.config.config_build_id,
                      selected: r.config.config_build_id === activeA,
                      text: r.config.display_name,
                    }),
                  ),
                ),
                el('span', { className: 'bm-control-label', text: 'B =' }),
                el(
                  'select',
                  {
                    className: 'bm-select',
                    'aria-label': 'Config B',
                    onChange: (ev) => {
                      state.pairB = ev.target.value;
                      if (state.pairA === state.pairB) {
                        state.pairA = compareRows.find((r) => r.config.config_build_id !== state.pairB).config.config_build_id;
                      }
                      render();
                    },
                  },
                  compareRows.map((r) =>
                    el('option', {
                      value: r.config.config_build_id,
                      selected: r.config.config_build_id === activeB,
                      text: r.config.display_name,
                    }),
                  ),
                ),
              ]),
            );
          }

          const contrast = computePairContrast(
            bundle,
            {
              comparison_scope_id: view.scope.comparison_scope_id,
              cost_axis: view.scope.cost_axis,
              price_case_id: view.scope.price_case_id,
            },
            activeA,
            activeB,
          );
          const nameA = compareRows.find((r) => r.config.config_build_id === activeA)?.config.display_name ?? activeA;
          const nameB = compareRows.find((r) => r.config.config_build_id === activeB)?.config.display_name ?? activeB;

          compareSectionChildren.push(el('h3', { style: 'margin-top:14px', text: `${t.comparePairHead} · A = ${nameA} vs B = ${nameB}` }));

          if (contrast) {
            const xMeta = t.compareXDiff(view.scope.cost_axis);
            const xKind = view.scope.cost_axis === 'wall_seconds' ? 's' : view.scope.cost_axis === 'human_approvals' ? 'count' : 'usd';
            compareSectionChildren.push(
              el('div', { className: 'bm-grid-3' }, [
                el('div', { className: 'bm-box' }, [
                  el('strong', { text: xMeta.title }),
                  el('div', {
                    text: `${formatSignedDiff(contrast.d_cost.estimate, xKind)}${xMeta.unit && xKind === 'usd' ? ` ${xMeta.unit}` : ''} (${xMeta.hint})`,
                  }),
                  el('div', {
                    className: 'bm-note',
                    text: `95% CI: [${formatSignedDiff(contrast.d_cost.lower, xKind)}, ${formatSignedDiff(contrast.d_cost.upper, xKind)}]`,
                  }),
                ]),
                el('div', { className: 'bm-box' }, [
                  el('strong', { text: t.compareSuccDiff }),
                  el('div', {
                    text: `${formatSignedDiff(contrast.d_success.estimate, 'pp')} (${t.compareSuccHint})`,
                  }),
                  el('div', {
                    className: 'bm-note',
                    text: `95% CI: [${formatSignedDiff(contrast.d_success.lower, 'pp')}, ${formatSignedDiff(contrast.d_success.upper, 'pp')}]`,
                  }),
                ]),
                el('div', { className: 'bm-box' }, [
                  el('strong', { text: `${t.compareDom} (${contrast.evidence_status})` }),
                  el('div', { text: `${t.compareADomB}: ${t.supportLabel(contrast.case_support)}` }),
                  el('div', { text: `${t.compareBDomA}: ${t.supportLabel(contrast.reverse_support)}` }),
                ]),
              ]),
            );
          } else {
            compareSectionChildren.push(el('p', { className: 'bm-note', text: t.compareNoPair }));
          }
        }
        stack.appendChild(el('section', { className: 'bm-card' }, compareSectionChildren));

        // 6. Full Results Table (every pre-registered config, never hidden)
        const headCols = [
          el('th', { text: t.colCompare(state.compareIds.length) }),
          el('th', { text: t.colConfig }),
          state.track === 'H' ? el('th', { text: t.colProtocol }) : null,
          el('th', { text: t.colSuccess }),
          el('th', { text: `${t.colX} (${view.scope.cost_axis})` }),
          el('th', { text: t.colCps }),
          el('th', { text: t.colStatus }),
          el('th', { text: t.colFlags }),
        ].filter(Boolean);

        const bodyRows = view.rows.map((row) => {
          const id = row.config.config_build_id;
          const isWin = winnerSet.has(id);
          const isFoc = state.focusedBuildId === id;
          const cpsText =
            row.cps?.status === 'no_observed_success'
              ? t.noObservedSuccess
              : row.cps?.estimate !== null && row.cps?.estimate !== undefined
                ? `$${row.cps.estimate.toFixed(4)}`
                : '—';

          const statusBadge = row.confirmed_frontier
            ? el('span', { className: 'bm-badge bm-badge-ok', text: t.badgeConfirmedFront })
            : row.point_frontier
              ? el('span', { className: 'bm-badge bm-badge-info', text: t.badgePointFront })
              : row.plot_state === 'eligible_point'
                ? el('span', { className: 'bm-badge', text: t.badgeEligible })
                : el('span', { className: 'bm-badge bm-badge-warn', text: t.badgeExcluded });

          const flagParts = [];
          if (row.effective_flags.length > 0) flagParts.push(row.effective_flags.join(', '));
          if (row.exclusion_reasons.length > 0) flagParts.push(`excluded: ${row.exclusion_reasons.join('; ')}`);

          const cells = [
            el(
              'td',
              {},
              el('input', {
                type: 'checkbox',
                className: 'bm-checkbox',
                checked: state.compareIds.includes(id),
                'aria-label': `Compare ${row.config.display_name}`,
                onClick: (ev) => ev.stopPropagation(),
                onChange: () => toggleCompare(id),
              }),
            ),
            el('td', {}, [
              el('strong', {}, [
                el('span', { className: 'bm-agent-dot', style: `background:${agentColorVar(row.config.harness)}` }),
                row.config.display_name,
              ]),
              el('div', {
                className: 'bm-note',
                text: `${row.config.account_class} · ${row.config.model_route} · ${row.config.sandbox_class}`,
              }),
            ]),
            state.track === 'H' ? el('td', { text: row.config.api_protocol }) : null,
            el('td', {}, [
              formatPct(row.y?.estimate),
              row.y?.ci ? el('div', { className: 'bm-note', text: `[${formatPct(row.y.ci[0], 0)}, ${formatPct(row.y.ci[1], 0)}]` }) : null,
            ]),
            el('td', {}, [
              row.x?.estimate !== null && row.x?.estimate !== undefined
                ? formatX(row.x.estimate, view.scope.cost_axis, lang)
                : `— ${t.unpriced}`,
              el('div', { className: 'bm-note', text: row.x?.status ?? 'missing' }),
            ]),
            el('td', { text: cpsText }),
            el('td', {}, statusBadge),
            el('td', {}, el('div', { className: 'bm-note', text: flagParts.join(' | ') || '—' })),
          ].filter(Boolean);

          return el(
            'tr',
            {
              className: `is-clickable ${isWin ? 'is-winner' : isFoc ? 'is-focused' : ''}`,
              onClick: () => {
                state.focusedBuildId = id;
                render();
              },
            },
            cells,
          );
        });

        stack.appendChild(
          el('section', { className: 'bm-card' }, [
            el('h2', { text: t.tableTitle }),
            el('p', { className: 'bm-note', style: 'margin-bottom:12px', text: t.tableSubtitle }),
            el(
              'div',
              { className: 'bm-table-wrap' },
              el('table', { className: 'bm-table' }, [el('thead', {}, el('tr', {}, headCols)), el('tbody', {}, bodyRows)]),
            ),
          ]),
        );

        // 7. Separate Public Anchor Table
        if (rel.anchors && rel.anchors.length > 0) {
          const cfgById = new Map(rel.configs.map((c) => [c.config_build_id, c]));
          stack.appendChild(
            el('section', { className: 'bm-card' }, [
              el('h2', { text: t.anchorsTitle }),
              el('p', { className: 'bm-note', style: 'margin-bottom:12px', text: t.anchorsSubtitle }),
              el(
                'div',
                { className: 'bm-table-wrap' },
                el('table', { className: 'bm-table' }, [
                  el(
                    'thead',
                    {},
                    el('tr', {}, [
                      el('th', { text: t.colConfig }),
                      el('th', { text: t.scenarioLabel }),
                      el('th', { text: t.colAnchorRate }),
                      el('th', { text: t.colAnchorGap }),
                      el('th', { text: t.colAnchorField }),
                    ]),
                  ),
                  el(
                    'tbody',
                    {},
                    rel.anchors.map((a) => {
                      const cfg = cfgById.get(a.config_build_id);
                      return el('tr', {}, [
                        el('td', { text: cfg?.display_name ?? a.config_build_id }),
                        el('td', { text: t.scenarios[a.scenario] ?? a.scenario }),
                        el('td', { text: formatPct(a.metrics.success_rate.estimate) }),
                        el('td', { text: formatSignedDiff(a.private_minus_anchor_success?.estimate, 'pp') }),
                        el('td', { text: a.frontier_fields }),
                      ]);
                    }),
                  ),
                ]),
              ),
            ]),
          );
        }

        // 8. 7-Category Disclosures
        const d = rel.disclosures;
        if (d) {
          stack.appendChild(
            el('section', { className: 'bm-card' }, [
              el('h2', { text: t.disclosuresTitle }),
              el('div', { className: 'bm-grid-3' }, [
                el('div', { className: 'bm-box' }, [
                  el('strong', { text: t.d1 }),
                  el('div', { text: `Release: ${rel.release_id}` }),
                  el('div', { text: `Relay commit: ${rel.lineage.relay_commit}` }),
                  el('div', { text: `Profile: ${rel.lineage.bench_profile_version}` }),
                ]),
                el('div', { className: 'bm-box' }, [
                  el('strong', { text: t.d2 }),
                  el('div', { text: `Visibility: ${d.tasks.visibility}` }),
                  el('div', {
                    text: `L1=${d.tasks.by_difficulty.L1 ?? 0}, L2=${d.tasks.by_difficulty.L2 ?? 0}, L3=${d.tasks.by_difficulty.L3 ?? 0}, L4=${d.tasks.by_difficulty.L4 ?? 0}`,
                  }),
                ]),
                el('div', { className: 'bm-box' }, [
                  el('strong', { text: t.d3 }),
                  el('div', {
                    text: `Caps: ${d.execution.time_caps_min.L1}/${d.execution.time_caps_min.L2}/${d.execution.time_caps_min.L3}/${d.execution.time_caps_min.L4} min`,
                  }),
                  el('div', { text: d.execution.resources }),
                  el('div', { text: d.execution.approval_policy_version }),
                ]),
                el('div', { className: 'bm-box' }, [
                  el('strong', { text: t.d4 }),
                  el('div', { text: `Grader freeze: ${d.grading.grader_freeze_id}` }),
                  el('div', { text: d.grading.judge_panel_summary }),
                  el('div', {
                    text: `Audit: random ${d.grading.human_audit.random} / mandatory ${d.grading.human_audit.mandatory} / override ${formatPct(d.grading.human_audit.override_rate)}`,
                  }),
                ]),
                el('div', { className: 'bm-box' }, [
                  el('strong', { text: t.d5 }),
                  el('div', { text: `N=${d.cost.canonical_n}/mo · sensitivity ${d.cost.sensitivity_n.join(', ')}` }),
                  el('div', { text: `Rate card: ${d.cost.rate_card_id}` }),
                  el('div', { text: d.cost.cost_boundary_note }),
                ]),
                el('div', { className: 'bm-box' }, [
                  el('strong', { text: t.d6 }),
                  el('div', { text: 'Bootstrap: B=10,000 (fixed_suite block), freq ≥ 0.90' }),
                  el('div', { text: `Analysis status: ${view.scope.analysis_status}` }),
                ]),
                el('div', { className: 'bm-box' }, [
                  el('strong', { text: t.d7 }),
                  el('div', { text: `Infra execution: ${(d.reliability.infra_execution_rate * 100).toFixed(2)}%` }),
                  el('div', { text: `Unresolved slots: ${d.reliability.unresolved_slots}` }),
                  el('div', { text: `${d.execution.window.start.slice(0, 10)} ~ ${d.execution.window.end.slice(0, 10)}` }),
                ]),
              ]),
            ]),
          );
        }
      }
    }

    // 9. Auditable Rate Card & Subscription Capacity Proofs (always visible on all tracks)
    const rcRows = formatRateCardRows(bundle.rate_card);
    const rateCardChildren = [
      el('div', { className: 'bm-card-head' }, [
        el('h2', { text: t.rateCardTitle }),
        el('span', {
          className: 'bm-mono',
          text: `${bundle.rate_card.rate_card_id} · ${bundle.rate_card.currency} · locked ${bundle.rate_card.locked_at.slice(0, 10)}`,
        }),
      ]),
      el('p', { className: 'bm-note', style: 'margin-bottom:12px', text: t.rateCardSubtitle }),
    ];
    if (bundle.rate_card.has_placeholders) {
      rateCardChildren.push(el('div', { className: 'bm-banner', style: 'margin-bottom:12px', text: t.rateCardPlaceholderBanner }));
    }
    rateCardChildren.push(
      el(
        'div',
        { className: 'bm-table-wrap' },
        el('table', { className: 'bm-table' }, [
          el(
            'thead',
            {},
            el('tr', {}, [
              el('th', { text: t.rcProvider }),
              el('th', { text: t.rcSku }),
              el('th', { text: t.rcTier }),
              el('th', { text: t.rcEffective }),
              el('th', { text: t.rcRates }),
              el('th', { text: t.rcSource }),
              el('th', { text: t.rcStatus }),
            ]),
          ),
          el(
            'tbody',
            {},
            rcRows.map((r) =>
              el('tr', {}, [
                el('td', { text: r.billing_provider }),
                el('td', {}, el('span', { className: 'bm-mono', text: r.sku })),
                el('td', { text: r.tier }),
                el('td', { text: `${r.effective_from} → ${r.effective_to}` }),
                el('td', {}, [
                  el('div', { text: `In $${r.input_uncached} · Cache read $${r.cache_read}` }),
                  el('div', {
                    className: 'bm-note',
                    text: `Out $${r.output_nonreasoning} · Reason $${r.reasoning} · Write ${r.cache_write}`,
                  }),
                ]),
                el('td', {}, [
                  el('div', { className: 'bm-mono', text: r.source_ref }),
                  el('div', { className: 'bm-note bm-mono', text: `${r.source_hash} (${r.verified_at.slice(0, 10)})` }),
                ]),
                el('td', {}, [
                  r.is_placeholder
                    ? el('span', { className: 'bm-badge bm-badge-warn', text: t.rcStatusPlaceholder })
                    : el('span', { className: 'bm-badge bm-badge-ok', text: t.rcStatusAudited }),
                ]),
              ]),
            ),
          ),
        ]),
      ),
    );
    stack.appendChild(el('section', { className: 'bm-card', id: 'rate-card' }, rateCardChildren));

    const subRows = formatSubscriptionRows(bundle.cost_policy);
    if (subRows.length > 0) {
      stack.appendChild(
        el('section', { className: 'bm-card', id: 'subscription-capacity' }, [
          el('h2', { text: t.subTitle }),
          el('p', { className: 'bm-note', style: 'margin-bottom:12px', text: t.subSubtitle }),
          el(
            'div',
            { className: 'bm-table-wrap' },
            el('table', { className: 'bm-table' }, [
              el(
                'thead',
                {},
                el('tr', {}, [
                  el('th', { text: t.subPlan }),
                  el('th', { text: t.subProvider }),
                  el('th', { text: t.subFee }),
                  el('th', { text: t.subCases }),
                  el('th', { text: t.subDetails }),
                ]),
              ),
              el(
                'tbody',
                {},
                subRows.map((p) =>
                  el('tr', {}, [
                    el('td', {}, el('span', { className: 'bm-mono', text: p.billing_plan_id })),
                    el('td', { text: p.billing_provider }),
                    el('td', { text: `$${p.fixed_fee_usd} / ${p.period}` }),
                    el('td', {}, [
                      p.verified_cases === p.total_cases && p.total_cases > 0
                        ? el('span', { className: 'bm-badge bm-badge-ok', text: t.subVerifiedBadge(p.verified_cases, p.total_cases) })
                        : el('span', { className: 'bm-badge bm-badge-warn', text: t.subVerifiedBadge(p.verified_cases, p.total_cases) }),
                    ]),
                    el(
                      'td',
                      {},
                      el(
                        'div',
                        { className: 'bm-note bm-mono' },
                        p.cases.map((c) => `${c.case_id}:${c.status}${c.evidence_ref ? `(${c.evidence_ref})` : ''}`).join(' · '),
                      ),
                    ),
                  ]),
                ),
              ),
            ]),
          ),
        ]),
      );
    }

    root.appendChild(stack);
  }

  render();

  fetch(dataUrl)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then((data) => {
      if (!data || data.schema_version !== 'benchmark-site-bundle/1') {
        throw new Error('Unexpected benchmark bundle schema');
      }
      state.bundle = data;
      render();
    })
    .catch(() => {
      state.error = t.loadError;
      render();
    });
}

// Auto-boot in browser when a [data-benchmark-explorer] host exists.
if (typeof document !== 'undefined') {
  const host = document.querySelector('[data-benchmark-explorer]');
  if (host) {
    const lang = host.getAttribute('data-lang') === 'zh-TW' ? 'zh-TW' : 'en';
    mountBenchmarkExplorer(host, lang);
  }
}
