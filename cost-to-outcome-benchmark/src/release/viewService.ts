/**
 * Benchmark Explorer Read-Model Service & Hono HTTP API (Presentation Part 2 §7.3–7.4).
 *
 * Implements:
 * - Release catalog (`GET /api/benchmark/releases`)
 * - Exact scope resolution (`GET /api/benchmark/releases/:releaseId/scopes`)
 * - `frontier-view/1` view model (`GET /api/benchmark/releases/:releaseId/scopes/:scopeId`)
 * - `budget-recommendation/1` with exact Rational `C <= L` tie-preserving winners
 *   and decision constraints (`POST /api/benchmark/releases/:releaseId/scopes/:scopeId/recommendation`)
 * - `PairContrastView` with exact direction reversal for B-A queries
 * - Anchors (`GET .../anchors`), Disclosures (`GET .../disclosures`), Export (`GET .../export?format=json|csv`)
 * - `bench-request/1` submission endpoint (Phase 4 preview)
 */

import { Hono } from 'hono';
import { parseNonNegativeDecimal, Rational, type DecimalString } from '../contracts/decimal.ts';
import type {
  BudgetRecommendation,
  CostAxis,
  DecisionConstraint,
  FrontierRelease,
  FrontierViewModel,
  FrontierViewRow,
  InferenceScope,
  Metric,
  PairContrastView,
  ScopeResult,
} from '../contracts/types.ts';
import { selectBudgetWinners, type FrontierCandidate } from '../stats/frontier.ts';
import { flipPairContrastDirection } from '../stats/inference.ts';
import { extractRationalFromMetric, validateReleaseInvariants } from './releaseBuilder.ts';

function metricForAxis(result: ScopeResult, axis: CostAxis): Metric {
  switch (axis) {
    case 'cost_ref_usd':
      return result.metrics.cost_ref_mean_usd;
    case 'cost_ref_cold_usd':
      return result.metrics.cost_ref_cold_mean_usd;
    case 'cost_api_list_usd':
      return result.metrics.cost_api_list_mean_usd;
    case 'cost_api_list_cold_usd':
      return result.metrics.cost_api_list_cold_mean_usd;
    case 'wall_seconds':
      return result.metrics.wall_mean_seconds;
    case 'human_approvals':
      return result.metrics.human_approvals_mean;
    case 'cost_generalized_usd':
      return result.metrics.cost_generalized_mean_usd;
  }
}

function evaluateConstraint(result: ScopeResult, constraint: DecisionConstraint): boolean {
  let metric: Metric | undefined;
  if (constraint.metric === 'quality') metric = result.metrics.quality;
  else if (constraint.metric === 'pass_all_by_k.3') metric = result.metrics.pass_all_by_k[3];
  else if (constraint.metric === 'wall_mean_seconds') metric = result.metrics.wall_mean_seconds;
  else if (constraint.metric === 'wall_p95_seconds') metric = result.metrics.wall_p95_seconds;
  else if (constraint.metric === 'human_approvals_mean') metric = result.metrics.human_approvals_mean;
  else if (constraint.metric === 'integrity_violation_rate') metric = result.metrics.integrity_violation_rate;

  // Presentation §4.1 Rule 2 & U14: missing / unknown risk or quality metric NEVER passes threshold
  if (!metric) return false;
  const val = extractRationalFromMetric(metric);
  if (val === null) return false;
  const threshold = Rational.parse(constraint.threshold);
  return constraint.operator === 'gte' ? val.gte(threshold) : val.lte(threshold);
}

export class BenchmarkViewService {
  private readonly releases = new Map<string, FrontierRelease>();

  registerRelease(release: FrontierRelease, options: { skipInvariantCheck?: boolean } = {}): void {
    if (!options.skipInvariantCheck) {
      const check = validateReleaseInvariants(release);
      if (!check.passed) {
        throw new Error(
          `Release ${release.release_id} failed invariants: ${check.violations.map((v) => `${v.invariant}: ${v.message}`).join('; ')}`,
        );
      }
    }
    this.releases.set(release.release_id, release);
  }

  listReleases(): Array<Pick<FrontierRelease, 'release_id' | 'status' | 'supersedes' | 'created_at' | 'profile' | 'lineage'>> {
    return Array.from(this.releases.values())
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((r) => ({
        release_id: r.release_id,
        status: r.status,
        supersedes: r.supersedes,
        created_at: r.created_at,
        profile: r.profile,
        lineage: r.lineage,
      }));
  }

  getRelease(releaseId: string): FrontierRelease | null {
    return this.releases.get(releaseId) ?? null;
  }

  getFrontierView(params: {
    release_id: string;
    comparison_scope_id: string;
    cost_axis: CostAxis;
    price_case_id: string;
    inference_scope: InferenceScope;
  }): { view?: FrontierViewModel; error?: { code: string; message: string } } {
    const release = this.releases.get(params.release_id);
    if (!release) return { error: { code: 'release_missing', message: `Release ${params.release_id} not found` } };

    const descriptor = release.scope_catalog.find((s) => s.comparison_scope_id === params.comparison_scope_id);
    if (!descriptor) {
      return { error: { code: 'scope_missing', message: `Scope ${params.comparison_scope_id} not found in release` } };
    }

    const matchingScopes = release.scopes.filter(
      ({ result }) =>
        result.comparison_scope_id === params.comparison_scope_id &&
        result.cost_axis === params.cost_axis &&
        result.price_case_id === params.price_case_id &&
        result.inference.inference_scope === params.inference_scope,
    );

    if (matchingScopes.length === 0) {
      return {
        error: {
          code: 'scope_missing',
          message: `No exact rows for scope=${params.comparison_scope_id}, axis=${params.cost_axis}, case=${params.price_case_id}, inference=${params.inference_scope}`,
        },
      };
    }

    const summary = release.scope_summaries.find(
      (s) =>
        s.comparison_scope_id === params.comparison_scope_id &&
        s.cost_axis === params.cost_axis &&
        s.price_case_id === params.price_case_id &&
        s.inference_scope === params.inference_scope,
    );

    const first = matchingScopes[0].result;
    const byBuild = new Map(matchingScopes.map((m) => [m.result.config_build_id, m]));
    const configById = new Map(release.configs.map((c) => [c.config_build_id, c]));
    const eligibleSet = new Set(summary?.eligible_comparators ?? first.inference.eligible_comparators);
    const isInvalid = first.inference.analysis_status === 'analysis_invalid';

    const rows: FrontierViewRow[] = descriptor.planned_comparators.map((buildId, idx) => {
      const cfg = configById.get(buildId)!;
      const entry = byBuild.get(buildId);
      if (!entry) {
        return {
          config: cfg,
          result: null,
          ext: null,
          x: null,
          y: null,
          plot_state: 'not_measured',
          exclusion_reasons: ['not_measured_in_scope'],
          effective_flags: [...cfg.build_flags],
          rate_limited: null,
          display_order: idx,
          disclosure_ref: null,
        };
      }

      const xMetric = metricForAxis(entry.result, params.cost_axis);
      const yMetric = entry.result.metrics.success_rate;
      const hasExactCoords = xMetric.estimate !== null && yMetric.estimate !== null;
      const isEligible = !isInvalid && eligibleSet.has(buildId) && hasExactCoords;

      let plotState: FrontierViewRow['plot_state'];
      if (isEligible) plotState = 'eligible_point';
      else if (hasExactCoords) plotState = 'diagnostic_only';
      else plotState = 'unknown_coordinate';

      const excl =
        summary?.excluded_reasons[buildId] ??
        (entry.result.inference.excluded_reasons[buildId] ? [entry.result.inference.excluded_reasons[buildId]] : []);
      const effFlags = Array.from(new Set([...cfg.build_flags, ...entry.result.inference.flags]));

      return {
        config: cfg,
        result: entry.result,
        ext: entry.ext,
        x: xMetric,
        y: yMetric,
        plot_state: plotState,
        exclusion_reasons: excl,
        effective_flags: effFlags,
        rate_limited: entry.ext.reliability.rate_limited,
        display_order: idx,
        disclosure_ref: `release://${release.release_id}/disclosures`,
      };
    });

    // Sort rows deterministically by unrounded X ascending (nulls last), then Y descending
    rows.sort((a, b) => {
      const xa = a.x ? extractRationalFromMetric(a.x) : null;
      const xb = b.x ? extractRationalFromMetric(b.x) : null;
      if (xa !== null && xb !== null) {
        const cmp = xa.cmp(xb);
        if (cmp !== 0) return cmp;
      } else if (xa !== null) return -1;
      else if (xb !== null) return 1;

      const ya = a.y ? extractRationalFromMetric(a.y) : null;
      const yb = b.y ? extractRationalFromMetric(b.y) : null;
      if (ya !== null && yb !== null) {
        const cmp = yb.cmp(ya);
        if (cmp !== 0) return cmp;
      }
      return a.config.config_build_id.localeCompare(b.config.config_build_id);
    });
    rows.forEach((r, idx) => {
      r.display_order = idx;
    });

    const warnings: FrontierViewModel['warnings'] = [];
    if (isInvalid) {
      warnings.push({
        code: 'analysis_invalid',
        message:
          'Analysis completeness gate failed (missing or altered manifest slots); official frontier and recommendations are disabled.',
        affected_build_ids: descriptor.planned_comparators,
      });
    }
    if (descriptor.provisional) {
      warnings.push({
        code: 'provisional',
        message: 'Pilot provisional evidence (profile=bench-v1); confirmed frontier is empty until confirmatory sample & power gates pass.',
        affected_build_ids: descriptor.planned_comparators,
      });
    }

    const sourceMode: FrontierViewModel['source_mode'] =
      release.status === 'superseded' ? 'historical' : descriptor.registration === 'exploratory' ? 'exploratory' : 'published';

    return {
      view: {
        schema_version: 'frontier-view/1',
        release: {
          release_id: release.release_id,
          status: release.status,
          supersedes: release.supersedes,
          created_at: release.created_at,
          profile: release.profile,
          lineage: release.lineage,
        },
        source_mode: sourceMode,
        explore_id: null,
        scope: {
          comparison_scope_id: first.comparison_scope_id,
          comparison_family_id: first.comparison_family_id,
          track: first.track,
          task_set: 'frontier',
          scenario: first.scenario,
          difficulty_filter: first.difficulty_filter,
          scenario_weights: first.scenario_weights,
          cost_axis: first.cost_axis,
          outcome_axis: 'success_rate',
          price_case_id: first.price_case_id,
          n_per_month: first.n_per_month,
          cache_price: first.cache_price,
          inference_scope: first.inference.inference_scope,
          cost_policy_id: first.cost_policy_id,
          rate_card_id: first.rate_card_id,
          cache_policy_id: first.cache_policy_id,
          grader_freeze_id: first.grader_freeze_id,
          measurement_version: first.measurement_version,
          analysis_status: first.inference.analysis_status,
          planned_comparator_ids: descriptor.planned_comparators,
          eligible_comparator_ids: isInvalid ? [] : Array.from(eligibleSet),
          excluded_reasons: first.inference.excluded_reasons,
        },
        view_flags: Array.from(new Set([...descriptor.scope_flags, ...(descriptor.provisional ? ['provisional'] : [])])),
        rows,
        point_frontier_groups: isInvalid ? [] : (summary?.point_frontier_groups ?? []),
        confirmed_frontier_groups: isInvalid || sourceMode === 'exploratory' ? [] : (summary?.confirmed_frontier_groups ?? []),
        zero_cost_build_ids: summary?.zero_cost_build_ids ?? [],
        reference_resources: {
          price_cases_ref: `/api/benchmark/releases/${release.release_id}/price-cases`,
          comparisons_ref: `/api/benchmark/releases/${release.release_id}/comparisons`,
          disclosures_ref: `/api/benchmark/releases/${release.release_id}/disclosures`,
          anchors_ref: `/api/benchmark/releases/${release.release_id}/anchors`,
        },
        warnings,
      },
    };
  }

  /**
   * Same-budget best recommendation (`budget-recommendation/1`, Spec §10.2, Presentation §4.1 & U1/U2/U14).
   */
  getBudgetRecommendation(params: {
    release_id: string;
    comparison_scope_id: string;
    cost_axis: CostAxis;
    price_case_id: string;
    inference_scope: InferenceScope;
    budget_usd: DecimalString;
    candidate_build_ids?: string[] | null;
    constraints?: DecisionConstraint[];
    allow_historical?: boolean;
    evaluated_at?: string;
  }): { recommendation?: BudgetRecommendation; error?: { code: string; message: string } } {
    const evaluatedAt = params.evaluated_at ?? new Date().toISOString();
    const parsedBudget = parseNonNegativeDecimal(params.budget_usd);
    if (parsedBudget === null) {
      return { error: { code: 'invalid_query', message: `Invalid non-negative decimal budget_usd: "${params.budget_usd}"` } };
    }

    if (params.cost_axis === 'wall_seconds' || params.cost_axis === 'human_approvals') {
      return {
        error: {
          code: 'invalid_query',
          message: `USD budget recommendation is not valid on non-monetary axis "${params.cost_axis}"`,
        },
      };
    }

    const viewRes = this.getFrontierView(params);
    if (viewRes.error || !viewRes.view) return { error: viewRes.error };
    const view = viewRes.view;

    if (view.scope.analysis_status === 'analysis_invalid') {
      return {
        recommendation: {
          schema_version: 'budget-recommendation/1',
          release_id: params.release_id,
          comparison_scope_id: view.scope.comparison_scope_id,
          comparison_family_id: view.scope.comparison_family_id,
          price_case_id: view.scope.price_case_id,
          cost_axis: view.scope.cost_axis,
          budget_usd: params.budget_usd,
          source_mode: view.source_mode,
          explore_id: view.explore_id,
          status: 'invalid_scope',
          planned_comparator_ids: view.scope.planned_comparator_ids,
          considered_build_ids: [],
          affordable_build_ids: [],
          winner_build_ids: [],
          excluded_reasons: Object.fromEntries(view.scope.planned_comparator_ids.map((id) => [id, ['analysis_invalid']])),
          min_considered_cost_usd: null,
          winning_success_rate: null,
          flags: [...view.view_flags, 'analysis_invalid'],
          evaluated_at: evaluatedAt,
        },
      };
    }

    const subsetFilter =
      params.candidate_build_ids !== undefined && params.candidate_build_ids !== null ? new Set(params.candidate_build_ids) : null;

    const excludedReasons: Record<string, string[]> = {};
    const eligibleCandidates: FrontierCandidate[] = [];

    for (const row of view.rows) {
      const id = row.config.config_build_id;
      const reasons: string[] = [];

      if (subsetFilter !== null && !subsetFilter.has(id)) {
        reasons.push('filtered_by_user_candidate_subset');
      }
      if (row.plot_state !== 'eligible_point' || !row.result || !row.x || !row.y) {
        reasons.push(...(row.exclusion_reasons.length > 0 ? row.exclusion_reasons : [row.plot_state]));
      }
      if (row.result && !params.allow_historical) {
        if (row.result.drift_status === 'drift_detected') reasons.push('drift_detected');
        if (Date.parse(row.result.review_due_at) < Date.parse(evaluatedAt)) reasons.push('review_due_expired');
      }
      if (row.result && params.constraints) {
        for (const c of params.constraints) {
          if (!evaluateConstraint(row.result, c)) {
            reasons.push(`failed_constraint:${c.metric}_${c.operator}_${c.threshold}`);
          }
        }
      }

      if (reasons.length > 0) {
        excludedReasons[id] = reasons;
        continue;
      }

      const costRat = extractRationalFromMetric(row.x!);
      const succRat = extractRationalFromMetric(row.y!);
      if (costRat === null || succRat === null) {
        excludedReasons[id] = ['missing_exact_coordinate'];
        continue;
      }

      eligibleCandidates.push({
        config_build_id: id,
        cost: costRat,
        success_rate: succRat,
        cost_is_verified_zero: view.zero_cost_build_ids.includes(id),
      });
    }

    if (eligibleCandidates.length === 0) {
      return {
        recommendation: {
          schema_version: 'budget-recommendation/1',
          release_id: params.release_id,
          comparison_scope_id: view.scope.comparison_scope_id,
          comparison_family_id: view.scope.comparison_family_id,
          price_case_id: view.scope.price_case_id,
          cost_axis: view.scope.cost_axis,
          budget_usd: params.budget_usd,
          source_mode: view.source_mode,
          explore_id: view.explore_id,
          status: 'no_eligible',
          planned_comparator_ids: view.scope.planned_comparator_ids,
          considered_build_ids: [],
          affordable_build_ids: [],
          winner_build_ids: [],
          excluded_reasons: excludedReasons,
          min_considered_cost_usd: null,
          winning_success_rate: null,
          flags: [...view.view_flags],
          evaluated_at: evaluatedAt,
        },
      };
    }

    const sel = selectBudgetWinners(eligibleCandidates, parsedBudget);
    const affordableSet = new Set(sel.affordable_build_ids);
    for (const c of eligibleCandidates) {
      if (!affordableSet.has(c.config_build_id)) {
        excludedReasons[c.config_build_id] = ['exceeds_budget_usd'];
      }
    }

    const flags = [...view.view_flags];
    if (sel.winning_success_rate_exact !== null && sel.winning_success_rate_exact.isZero()) {
      flags.push('no_observed_success_within_budget');
    }

    return {
      recommendation: {
        schema_version: 'budget-recommendation/1',
        release_id: params.release_id,
        comparison_scope_id: view.scope.comparison_scope_id,
        comparison_family_id: view.scope.comparison_family_id,
        price_case_id: view.scope.price_case_id,
        cost_axis: view.scope.cost_axis,
        budget_usd: params.budget_usd,
        source_mode: view.source_mode,
        explore_id: view.explore_id,
        status: sel.affordable_build_ids.length > 0 ? 'ready' : 'no_affordable',
        planned_comparator_ids: view.scope.planned_comparator_ids,
        considered_build_ids: eligibleCandidates.map((c) => c.config_build_id),
        affordable_build_ids: sel.affordable_build_ids,
        winner_build_ids: sel.winner_build_ids,
        excluded_reasons: excludedReasons,
        min_considered_cost_usd: sel.min_considered_cost_usd,
        winning_success_rate: sel.winning_success_rate,
        flags,
        evaluated_at: evaluatedAt,
      },
    };
  }

  /**
   * Pair contrast lookup with exact B-A direction reversal (Blueprint §3.3, Presentation §7.4).
   */
  getPairContrast(params: {
    release_id: string;
    comparison_scope_id: string;
    cost_axis: CostAxis;
    price_case_id: string;
    inference_scope: InferenceScope;
    a_build_id: string;
    b_build_id: string;
  }): PairContrastView | null {
    const release = this.releases.get(params.release_id);
    if (!release) return null;

    const raw = release.contrasts.find(
      (c) =>
        c.comparison_scope_id === params.comparison_scope_id &&
        c.cost_axis === params.cost_axis &&
        c.price_case_id === params.price_case_id &&
        c.inference_scope === params.inference_scope &&
        ((c.a_build_id === params.a_build_id && c.b_build_id === params.b_build_id) ||
          (c.a_build_id === params.b_build_id && c.b_build_id === params.a_build_id)),
    );
    if (!raw) return null;

    const isForward = raw.a_build_id === params.a_build_id;
    const directed = isForward
      ? {
          a_build_id: raw.a_build_id,
          b_build_id: raw.b_build_id,
          d_cost: raw.d_cost,
          d_success: raw.d_success,
          support_a_dominates_b: raw.support_a_dominates_b,
          support_b_dominates_a: raw.support_b_dominates_a,
        }
      : flipPairContrastDirection(raw);

    const mapForward = (s: typeof directed.support_a_dominates_b): PairContrastView['case_support'] => {
      if (s === 'supports') return 'supports_a_dominates_b';
      if (s === 'excludes') return 'excludes_a_dominates_b';
      return s;
    };
    const mapReverse = (s: typeof directed.support_b_dominates_a): PairContrastView['reverse_support'] => {
      if (s === 'supports') return 'supports_b_dominates_a';
      if (s === 'excludes') return 'excludes_b_dominates_a';
      return s;
    };

    return {
      comparison_scope_id: raw.comparison_scope_id,
      comparison_family_id: raw.comparison_family_id,
      inference_scope: raw.inference_scope,
      price_case_id: raw.price_case_id,
      cost_axis: raw.cost_axis,
      a_build_id: directed.a_build_id,
      b_build_id: directed.b_build_id,
      direction: 'a_minus_b',
      d_cost: { estimate: directed.d_cost.estimate, simultaneous_ci: directed.d_cost.simultaneous_ci },
      d_success: { estimate: directed.d_success.estimate, simultaneous_ci: directed.d_success.simultaneous_ci },
      evidence_status: raw.evidence_status,
      case_support: mapForward(directed.support_a_dominates_b),
      reverse_support: mapReverse(directed.support_b_dominates_a),
      flags: [...raw.flags],
      exclusion_reasons: [],
      local_variance_guard_ref: raw.local_variance_guard_ref,
      power_validation_ref: raw.power_validation_ref,
    };
  }

  /** Export full scope table as CSV with embedded benchmark conditions & flags (Presentation §7.4 U12). */
  exportCsv(view: FrontierViewModel): string {
    const headerComments = [
      `# profile=${view.release.profile} release_id=${view.release.release_id} track=${view.scope.track} scenario=${view.scope.scenario}`,
      `# cost_axis=${view.scope.cost_axis} price_case_id=${view.scope.price_case_id} n_per_month=${view.scope.n_per_month} cache_price=${view.scope.cache_price}`,
      `# analysis_status=${view.scope.analysis_status} flags=${view.view_flags.join('|')}`,
    ];
    const cols = [
      'config_build_id',
      'display_name',
      'plot_state',
      'success_rate',
      'cost_x',
      'cost_status',
      'point_frontier',
      'confirmed_frontier',
      'frontier_inference',
      'budget_eligible',
      'flags',
      'exclusion_reasons',
    ];
    const lines = [
      ...headerComments,
      cols.join(','),
      ...view.rows.map((r) =>
        [
          r.config.config_build_id,
          JSON.stringify(r.config.display_name),
          r.plot_state,
          r.y?.estimate ?? '',
          r.x?.estimate ?? '',
          r.x?.status ?? '',
          r.result?.inference.point_frontier ?? '',
          r.result?.inference.confirmed_frontier ?? '',
          r.result?.inference.frontier_inference ?? '',
          r.result?.inference.budget_eligible ?? '',
          JSON.stringify(r.effective_flags.join('|')),
          JSON.stringify(r.exclusion_reasons.join('|')),
        ].join(','),
      ),
    ];
    return lines.join('\n');
  }
}

export function createBenchmarkApiApp(service: BenchmarkViewService): Hono {
  const app = new Hono();

  app.get('/api/benchmark/releases', (c) => {
    return c.json({ releases: service.listReleases() });
  });

  app.get('/api/benchmark/releases/:releaseId/scopes', (c) => {
    const release = service.getRelease(c.req.param('releaseId'));
    if (!release) return c.json({ error: 'release_missing' }, 404);
    return c.json({
      release_id: release.release_id,
      status: release.status,
      profile: release.profile,
      lineage: release.lineage,
      scopes: release.scope_catalog,
      weight_presets: release.weight_presets,
    });
  });

  app.get('/api/benchmark/releases/:releaseId/scopes/:scopeId', (c) => {
    const res = service.getFrontierView({
      release_id: c.req.param('releaseId'),
      comparison_scope_id: c.req.param('scopeId'),
      cost_axis: (c.req.query('cost_axis') ?? 'cost_ref_usd') as CostAxis,
      price_case_id: c.req.query('price_case_id') ?? 'N100_original',
      inference_scope: (c.req.query('inference_scope') ?? 'fixed_suite') as InferenceScope,
    });
    if (res.error) return c.json({ error: res.error }, 404);
    return c.json(res.view);
  });

  app.post('/api/benchmark/releases/:releaseId/scopes/:scopeId/recommendation', async (c) => {
    const body = (await c.req.json()) as {
      cost_axis?: CostAxis;
      price_case_id?: string;
      inference_scope?: InferenceScope;
      budget_usd: DecimalString;
      candidate_build_ids?: string[] | null;
      constraints?: DecisionConstraint[];
      allow_historical?: boolean;
    };
    const res = service.getBudgetRecommendation({
      release_id: c.req.param('releaseId'),
      comparison_scope_id: c.req.param('scopeId'),
      cost_axis: body.cost_axis ?? 'cost_ref_usd',
      price_case_id: body.price_case_id ?? 'N100_original',
      inference_scope: body.inference_scope ?? 'fixed_suite',
      budget_usd: body.budget_usd,
      candidate_build_ids: body.candidate_build_ids,
      constraints: body.constraints,
      allow_historical: body.allow_historical,
    });
    if (res.error) return c.json({ error: res.error }, 400);
    return c.json(res.recommendation);
  });

  app.get('/api/benchmark/releases/:releaseId/comparisons', (c) => {
    const a = c.req.query('a');
    const b = c.req.query('b');
    const scopeId = c.req.query('scope_id');
    if (!a || !b || !scopeId) {
      return c.json({ error: 'invalid_query', message: 'a, b, and scope_id are required' }, 400);
    }
    const contrast = service.getPairContrast({
      release_id: c.req.param('releaseId'),
      comparison_scope_id: scopeId,
      cost_axis: (c.req.query('cost_axis') ?? 'cost_ref_usd') as CostAxis,
      price_case_id: c.req.query('price_case_id') ?? 'N100_original',
      inference_scope: (c.req.query('inference_scope') ?? 'fixed_suite') as InferenceScope,
      a_build_id: a,
      b_build_id: b,
    });
    if (!contrast) return c.json({ status: 'absent' }, 404);
    return c.json(contrast);
  });

  app.get('/api/benchmark/releases/:releaseId/anchors', (c) => {
    const release = service.getRelease(c.req.param('releaseId'));
    if (!release) return c.json({ error: 'release_missing' }, 404);
    return c.json({ release_id: release.release_id, anchors: release.anchors });
  });

  app.get('/api/benchmark/releases/:releaseId/disclosures', (c) => {
    const release = service.getRelease(c.req.param('releaseId'));
    if (!release) return c.json({ error: 'release_missing' }, 404);
    return c.json({
      release_id: release.release_id,
      profile: release.profile,
      lineage: release.lineage,
      disclosures: release.disclosures,
      privacy: release.privacy,
    });
  });

  app.get('/api/benchmark/releases/:releaseId/export', (c) => {
    const format = c.req.query('format') ?? 'json';
    const scopeId = c.req.query('scope_id');
    if (!scopeId) return c.json({ error: 'invalid_query', message: 'scope_id is required' }, 400);
    const res = service.getFrontierView({
      release_id: c.req.param('releaseId'),
      comparison_scope_id: scopeId,
      cost_axis: (c.req.query('cost_axis') ?? 'cost_ref_usd') as CostAxis,
      price_case_id: c.req.query('price_case_id') ?? 'N100_original',
      inference_scope: (c.req.query('inference_scope') ?? 'fixed_suite') as InferenceScope,
    });
    if (res.error || !res.view) return c.json({ error: res.error }, 404);
    if (format === 'csv') {
      return c.text(service.exportCsv(res.view), 200, { 'content-type': 'text/csv; charset=utf-8' });
    }
    return c.json(res.view);
  });

  return app;
}
