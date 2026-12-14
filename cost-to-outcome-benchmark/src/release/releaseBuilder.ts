/**
 * Release Builder (`frontier-release/1`) + 14 Release Invariants (I1–I14)
 * + Privacy Whitelist Verification (C8) + `bench-l0/1` Pure Projection
 * per Blueprint v1.1 §3.3–3.7.
 */

import { Rational } from '../contracts/decimal.ts';
import { sha256Object } from '../contracts/hashing.ts';
import {
  SCENARIOS,
  type BenchL0Export,
  type CostStatus,
  type DriftStatus,
  type FrontierRelease,
  type L0Build,
  type L0Cell,
  type L0Cost,
  type L0HarnessGap,
  type ScenarioId,
} from '../contracts/types.ts';

export interface InvariantCheckReport {
  passed: boolean;
  violations: Array<{ invariant: string; message: string }>;
}

const ALLOWED_DRIFT_STATUSES = new Set<DriftStatus>(['supported_reproduction', 'drift_detected', 'inconclusive', 'unverified']);

/** Keys that MUST NEVER appear in a public FrontierRelease (Blueprint §3.6 I13 & §3.7 C8). */
const FORBIDDEN_PRIVACY_KEYS = new Set([
  'task_id',
  'slot_id',
  'prompt_md',
  'grader_cmd',
  'reference_solution',
  'bin_path',
  'quota_pool_id',
  'billing_identity_id',
  'account_name',
  'api_key',
  'secret',
]);

function scanObjectForForbiddenKeys(value: unknown, currentPath = '$', hits: string[] = []): string[] {
  if (!value || typeof value !== 'object') return hits;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanObjectForForbiddenKeys(value[i], `${currentPath}[${i}]`, hits);
    }
    return hits;
  }
  const obj = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_PRIVACY_KEYS.has(k)) {
      hits.push(`${currentPath}.${k}`);
    }
    scanObjectForForbiddenKeys(v, `${currentPath}.${k}`, hits);
  }
  return hits;
}

/**
 * Validate ALL 14 Release Builder Invariants (I1–I14, Blueprint v1.1 §3.6).
 * If ANY invariant fails, the release MUST NOT be published.
 */
export function validateReleaseInvariants(release: FrontierRelease, options: { isV0Pilot?: boolean } = {}): InvariantCheckReport {
  const violations: Array<{ invariant: string; message: string }> = [];
  const configIds = new Set(release.configs.map((c) => c.config_build_id));
  const configById = new Map(release.configs.map((c) => [c.config_build_id, c]));

  // I1: Every build reference in scopes, summaries, contrasts, anchors must exist in configs[]
  for (const desc of release.scope_catalog) {
    for (const id of desc.planned_comparators) {
      if (!configIds.has(id)) {
        violations.push({ invariant: 'I1', message: `Unknown planned comparator ${id} in scope ${desc.comparison_scope_id}` });
      }
    }
  }
  for (const { result, ext } of release.scopes) {
    if (!configIds.has(result.config_build_id)) {
      violations.push({ invariant: 'I1', message: `Unknown config_build_id ${result.config_build_id} in scopes[]` });
    }
    for (const d of [...ext.frontier_witness.point_dominators, ...ext.frontier_witness.supported_dominators]) {
      if (!configIds.has(d)) {
        violations.push({ invariant: 'I1', message: `Unknown dominator ${d} in scope ${result.comparison_scope_id}` });
      }
    }
  }
  for (const c of release.contrasts) {
    if (!configIds.has(c.a_build_id) || !configIds.has(c.b_build_id)) {
      violations.push({ invariant: 'I1', message: `Unknown contrast build id in ${c.contrast_id}` });
    }
  }

  // Group scopes by (comparison_scope_id, cost_axis, price_case_id, inference_scope)
  const scopeGroups = new Map<
    string,
    Array<{ result: FrontierRelease['scopes'][number]['result']; ext: FrontierRelease['scopes'][number]['ext'] }>
  >();
  for (const item of release.scopes) {
    const key = `${item.result.comparison_scope_id}|${item.result.cost_axis}|${item.result.price_case_id}|${item.result.inference.inference_scope}`;
    const list = scopeGroups.get(key) ?? [];
    list.push(item);
    scopeGroups.set(key, list);
  }

  const summaryMap = new Map<string, FrontierRelease['scope_summaries'][number]>();
  for (const s of release.scope_summaries) {
    summaryMap.set(`${s.comparison_scope_id}|${s.cost_axis}|${s.price_case_id}|${s.inference_scope}`, s);
  }

  // Track P vs Track H family separation (I6)
  const trackFamilies = new Map<string, Set<string>>();

  for (const [groupKey, rows] of scopeGroups.entries()) {
    const first = rows[0].result;
    const summary = summaryMap.get(groupKey);

    // I4: All rows in the same scope share lineage & version fields
    for (const { result } of rows) {
      if (
        result.suite_version !== first.suite_version ||
        result.grader_freeze_id !== first.grader_freeze_id ||
        result.measurement_version !== first.measurement_version ||
        result.cost_policy_id !== first.cost_policy_id ||
        result.rate_card_id !== first.rate_card_id
      ) {
        violations.push({ invariant: 'I4', message: `Mismatched lineage fields within scope ${groupKey}` });
      }
    }

    // I6: Track H rows only in Track H scope; Track P and H never share comparison_family_id
    const famTracks = trackFamilies.get(first.comparison_family_id) ?? new Set<string>();
    famTracks.add(first.track);
    trackFamilies.set(first.comparison_family_id, famTracks);

    for (const { result, ext } of rows) {
      const cfg = configById.get(result.config_build_id);
      if (cfg && cfg.track !== result.track) {
        violations.push({
          invariant: 'I6',
          message: `Build ${cfg.config_build_id} (track ${cfg.track}) placed in track ${result.track} scope`,
        });
      }

      // I5: scopes[] must ONLY contain task_set='frontier' (never anchor/smoke/dev/meta)
      if (result.task_set !== 'frontier') {
        violations.push({ invariant: 'I5', message: `Non-frontier task_set "${result.task_set}" in scopes[]` });
      }

      // I2: confirmed_frontier=true => point_frontier=true, supported_nondominated, provisional=false, power_status=verified, all case freqs >= min_required
      if (result.inference.confirmed_frontier) {
        const minReq = result.inference.bootstrap_frequency_min_required;
        const freqs = Object.values(result.inference.bootstrap_frequency_by_case);
        const allFreqsPass = freqs.length > 0 && freqs.every((f) => f !== null && f >= minReq);
        if (
          result.inference.point_frontier !== true ||
          result.inference.frontier_inference !== 'supported_nondominated' ||
          result.inference.provisional !== false ||
          result.inference.power_status !== 'verified' ||
          !allFreqsPass
        ) {
          violations.push({
            invariant: 'I2',
            message: `confirmed_frontier=true violated gates for ${result.config_build_id} in ${groupKey}`,
          });
        }
      }

      // I3 & I14: analysis_status='analysis_invalid' => both frontier groups empty and no row has point_frontier/confirmed_frontier true
      if (result.inference.analysis_status === 'analysis_invalid') {
        if (result.inference.point_frontier === true || result.inference.confirmed_frontier === true) {
          violations.push({
            invariant: 'I3',
            message: `analysis_invalid scope ${groupKey} has frontier flag true for ${result.config_build_id}`,
          });
        }
        if (summary && (summary.point_frontier_groups.length > 0 || summary.confirmed_frontier_groups.length > 0)) {
          violations.push({
            invariant: 'I3',
            message: `analysis_invalid scope ${groupKey} has non-empty frontier groups in ScopeSummary`,
          });
        }
      }

      // I7 & I8: Cost metric estimate non-null => all_slots_priced=true and all slots rated/allocated; zero cost must be rated
      const costMetric =
        result.cost_axis === 'cost_ref_usd'
          ? result.metrics.cost_ref_mean_usd
          : result.cost_axis === 'cost_ref_cold_usd'
            ? result.metrics.cost_ref_cold_mean_usd
            : result.cost_axis === 'cost_api_list_usd'
              ? result.metrics.cost_api_list_mean_usd
              : result.cost_axis === 'cost_api_list_cold_usd'
                ? result.metrics.cost_api_list_cold_mean_usd
                : null;
      if (costMetric && costMetric.estimate !== null) {
        const counts = ext.cost_eligibility.slot_status_counts;
        const hasBadSlot = counts.bounded > 0 || counts.missing > 0 || counts.conflict > 0;
        if (!ext.cost_eligibility.all_slots_priced || hasBadSlot) {
          violations.push({
            invariant: 'I7',
            message: `Cost estimate non-null despite unpriced/bounded/conflict slots for ${result.config_build_id} in ${groupKey}`,
          });
        }
        if (costMetric.estimate === 0 && costMetric.status !== 'rated') {
          violations.push({
            invariant: 'I8',
            message: `Zero cost estimate without rated status for ${result.config_build_id} in ${groupKey}`,
          });
        }
        if (costMetric.estimate < 0) {
          violations.push({
            invariant: 'I8',
            message: `Negative cost (${costMetric.estimate}) violates non-negative service fee contract`,
          });
        }
      }

      // I9: drift_status strictly in Spec Appendix A 4-value enum
      if (!ALLOWED_DRIFT_STATUSES.has(result.drift_status)) {
        violations.push({ invariant: 'I9', message: `Invalid drift_status "${String(result.drift_status)}"` });
      }

      // I10: time_capped consistency with timeout_rate > 10%
      const anyDiffOver10 = Object.values(ext.time_cap.timeout_rate_by_difficulty).some(
        (m) => m?.estimate !== null && m?.estimate !== undefined && m.estimate > 0.1,
      );
      if (anyDiffOver10 && !ext.time_cap.time_capped) {
        violations.push({
          invariant: 'I10',
          message: `Difficulty timeout_rate > 10% but time_capped=false for ${result.config_build_id} in ${groupKey}`,
        });
      }

      // I11: v0 pilot scopes must all be provisional=true
      if (options.isV0Pilot && !result.inference.provisional) {
        violations.push({
          invariant: 'I11',
          message: `v0 pilot scope ${groupKey} must have provisional=true`,
        });
      }
    }
  }

  for (const [famId, tracks] of trackFamilies.entries()) {
    if (tracks.size > 1) {
      violations.push({ invariant: 'I6', message: `comparison_family_id ${famId} shared across tracks: ${Array.from(tracks).join(',')}` });
    }
  }

  // I5: anchors[] must ONLY have task_set='anchor' and frontier_fields='not_applicable'
  for (const a of release.anchors) {
    if (a.task_set !== 'anchor' || a.frontier_fields !== 'not_applicable') {
      violations.push({ invariant: 'I5', message: `Invalid anchor record ${a.anchor_result_id}` });
    }
  }

  // I12: PairContrast cannot have both support_a_dominates_b and support_b_dominates_a === 'supports'
  for (const c of release.contrasts) {
    if (c.support_a_dominates_b === 'supports' && c.support_b_dominates_a === 'supports') {
      violations.push({ invariant: 'I12', message: `Contradictory mutual dominance support in contrast ${c.contrast_id}` });
    }
  }

  // I13: Privacy whitelist check (C8)
  if (release.privacy.contains_private_task_content !== false) {
    violations.push({ invariant: 'I13', message: 'privacy.contains_private_task_content must be false' });
  }
  const forbiddenHits = scanObjectForForbiddenKeys(release);
  if (forbiddenHits.length > 0) {
    violations.push({
      invariant: 'I13',
      message: `Private/forbidden fields leaked into FrontierRelease: ${forbiddenHits.slice(0, 5).join(', ')}`,
    });
  }

  return { passed: violations.length === 0, violations };
}

/** Pure projection from scope cost metric + capacity + slot status counts into `L0Cost` (Blueprint §3.4). */
export function projectL0Cost(
  metric: L0Cost['metric'],
  capacityStatus: string,
  slotStatusCounts: Record<CostStatus, number>,
  bounds: { lower: string | null; upper: string | null },
): L0Cost {
  let status: L0Cost['status'];
  if (slotStatusCounts.conflict > 0) status = 'conflict';
  else if (capacityStatus === 'unverified') status = 'capacity_unverified';
  else if (slotStatusCounts.missing > 0 || metric.estimate === null) {
    status = slotStatusCounts.bounded > 0 && bounds.upper !== null ? 'bounded' : 'missing';
  } else if (slotStatusCounts.allocated > 0) status = 'allocated';
  else status = 'rated';

  return { metric, status, bounds };
}

/**
 * Pure projection from validated `frontier-release/1` to `bench-l0/1` (Blueprint §3.4).
 * Produces NO new numbers — strictly projects Track P cells and Track H harness combination gaps.
 */
export function exportBenchL0(release: FrontierRelease): BenchL0Export {
  const report = validateReleaseInvariants(release);
  if (!report.passed) {
    throw new Error(
      `Cannot export bench-l0/1 from invalid release ${release.release_id}: ${report.violations.map((v) => `${v.invariant}: ${v.message}`).join('; ')}`,
    );
  }

  const canonicalN = release.disclosures.cost.canonical_n;
  const canonicalPriceCaseId = `N${canonicalN}_original`;

  // Find composite scope id per Track P build
  const compositeScopeByBuild = new Map<string, string>();
  for (const { result } of release.scopes) {
    if (
      result.track === 'P' &&
      result.scenario === 'composite' &&
      result.cost_axis === 'cost_ref_usd' &&
      result.price_case_id === canonicalPriceCaseId &&
      result.inference.inference_scope === 'fixed_suite'
    ) {
      compositeScopeByBuild.set(result.config_build_id, result.comparison_scope_id);
    }
  }

  const driftWorstOrder: Record<DriftStatus, number> = {
    supported_reproduction: 0,
    unverified: 1,
    inconclusive: 2,
    drift_detected: 3,
  };

  const trackPConfigs = release.configs.filter((c) => c.track === 'P');
  const builds: L0Build[] = trackPConfigs.map((cfg) => {
    const buildScopes = release.scopes.filter((s) => s.result.config_build_id === cfg.config_build_id);
    let worstDrift: DriftStatus = 'unverified';
    let oldestMeasured = release.created_at;
    let reviewDue = release.created_at;
    let lastVerified: string | null = null;
    if (buildScopes.length > 0) {
      oldestMeasured = buildScopes[0].result.measured_at;
      reviewDue = buildScopes[0].result.review_due_at;
      worstDrift = buildScopes[0].result.drift_status;
      lastVerified = buildScopes[0].result.last_verified_at;
      for (const s of buildScopes) {
        if (s.result.measured_at < oldestMeasured) oldestMeasured = s.result.measured_at;
        if (s.result.review_due_at < reviewDue) reviewDue = s.result.review_due_at;
        if (driftWorstOrder[s.result.drift_status] > driftWorstOrder[worstDrift]) {
          worstDrift = s.result.drift_status;
        }
        if (s.result.last_verified_at && (!lastVerified || s.result.last_verified_at < lastVerified)) {
          lastVerified = s.result.last_verified_at;
        }
      }
    }

    return {
      ...cfg,
      composite_scope_id: compositeScopeByBuild.get(cfg.config_build_id) ?? 'none',
      freshness: {
        measured_at: oldestMeasured,
        last_verified_at: lastVerified,
        review_due_at: reviewDue,
        drift_status: worstDrift,
      },
    };
  });

  const toL0Cost = projectL0Cost;

  // Project Track P per-scenario canonical fixed_suite cells
  const cells: L0Cell[] = [];
  for (const { result, ext } of release.scopes) {
    if (
      result.track !== 'P' ||
      result.scenario === 'composite' ||
      result.cost_axis !== 'cost_ref_usd' ||
      result.price_case_id !== canonicalPriceCaseId ||
      result.inference.inference_scope !== 'fixed_suite'
    ) {
      continue;
    }

    const scenario = result.scenario as ScenarioId;
    const isAllDiff = result.difficulty_filter.length === 4;
    const difficulty: L0Cell['difficulty'] = isAllDiff ? 'all' : result.difficulty_filter[0];

    const repeats = Object.values(result.counts.repeats_by_task);
    const rMin = repeats.length > 0 ? Math.min(...repeats) : 0;
    const rMax = repeats.length > 0 ? Math.max(...repeats) : 0;

    const cpsMetric = result.metrics.cost_per_success_usd;
    const cpsStatus: L0Cell['cost']['cps']['status'] =
      cpsMetric.status === 'no_observed_success' ? 'no_observed_success' : cpsMetric.estimate !== null ? 'finite' : 'undefined';

    const supportedSet = new Set(ext.frontier_witness.supported_dominators);
    const dominatedBy: L0Cell['frontier']['dominated_by'] = [
      ...ext.frontier_witness.supported_dominators.map((w) => ({
        witness_config_build_id: w,
        scope_id: result.comparison_scope_id,
        inference: 'supported_dominated' as const,
      })),
      ...ext.frontier_witness.point_dominators
        .filter((w) => !supportedSet.has(w))
        .map((w) => ({
          witness_config_build_id: w,
          scope_id: result.comparison_scope_id,
          inference: 'point_only' as const,
        })),
    ];

    const tokens = ext.usage_mean_tokens;
    const hasAnyToken =
      tokens.input_uncached.estimate !== null || tokens.cache_read.estimate !== null || tokens.output_nonreasoning.estimate !== null;

    cells.push({
      cell_id: `cell_${sha256Object({ b: result.config_build_id, s: scenario, d: difficulty, sc: result.comparison_scope_id }).slice(0, 14)}`,
      config_build_id: result.config_build_id,
      config_id: result.config_id,
      scenario,
      difficulty,
      comparison_scope_id: result.comparison_scope_id,
      comparison_family_id: result.comparison_family_id,
      price_case_id: result.price_case_id,
      inference_scope: 'fixed_suite',
      cost_scope: isAllDiff ? 'scenario' : 'difficulty',
      p: result.metrics.success_rate,
      cost_coverage: result.counts.priced_slot_fraction,
      quality: result.metrics.quality,
      counts: {
        n_tasks: result.counts.tasks,
        r_min: rMin,
        r_max: rMax,
        independent_units: result.counts.independent_units,
      },
      cost: {
        ref: toL0Cost(
          result.metrics.cost_ref_mean_usd,
          ext.cost_eligibility.capacity_status,
          ext.cost_eligibility.slot_status_counts,
          ext.cost_eligibility.scope_cost_bounds,
        ),
        ref_cold: toL0Cost(
          result.metrics.cost_ref_cold_mean_usd,
          ext.cost_eligibility.capacity_status,
          ext.cost_eligibility.slot_status_counts,
          ext.cost_eligibility.scope_cost_bounds,
        ),
        api_list: toL0Cost(
          result.metrics.cost_api_list_mean_usd,
          'not_applicable',
          ext.cost_eligibility.slot_status_counts,
          ext.cost_eligibility.scope_cost_bounds,
        ),
        cps: {
          estimate: cpsMetric.estimate,
          status: cpsStatus,
          ci: cpsMetric.fixed_suite_ci,
        },
      },
      usage_mean_tokens: hasAnyToken
        ? {
            I: tokens.input_uncached,
            R: tokens.cache_read,
            W: tokens.cache_write,
            O: tokens.output_nonreasoning,
            H: tokens.reasoning,
          }
        : null,
      frontier: {
        point_frontier: result.inference.point_frontier,
        confirmed_frontier: result.inference.confirmed_frontier,
        inference: result.inference.frontier_inference,
        bootstrap_frequency: result.inference.frontier_bootstrap_frequency,
        frequency_by_case: result.inference.bootstrap_frequency_by_case,
        point_dominators: ext.frontier_witness.point_dominators,
        supported_dominators: ext.frontier_witness.supported_dominators,
        dominated_by: dominatedBy,
        contrasts_ref: result.inference.comparisons_ref,
      },
      process: {
        timeout_rate: result.metrics.timeout_rate,
        time_capped: ext.time_cap.time_capped,
        pass3: result.metrics.pass_all_by_k[3] ?? null,
        unresolved_question_rate: result.metrics.terminal_error_rates.unresolved_question,
        infra_execution_rate: result.metrics.infra_execution_rate,
        provider_incident_rate: result.metrics.provider_incident_rate,
        unresolved_slot_rate: result.metrics.unresolved_slot_rate,
        approvals_mean: result.metrics.human_approvals_mean,
        wall_p50_seconds: result.metrics.wall_p50_seconds,
        integrity_violation_rate: result.metrics.integrity_violation_rate,
        budget_ineligible_rate: result.metrics.budget_ineligible_rate,
        rate_limited: ext.reliability.rate_limited,
      },
      eligibility: {
        budget_eligible: result.inference.budget_eligible,
        all_slots_priced: ext.cost_eligibility.all_slots_priced,
        capacity_status: ext.cost_eligibility.capacity_status,
      },
      flags: [...result.inference.flags],
      freshness: {
        measured_at: result.measured_at,
        last_verified_at: result.last_verified_at,
        review_due_at: result.review_due_at,
        drift_status: result.drift_status,
      },
    });
  }

  // Project Track H contrasts as `harness_combination_gap` (NEVER merged into Track P cells)
  const configById = new Map(release.configs.map((c) => [c.config_build_id, c]));
  const trackHScopeIds = new Set(release.scope_catalog.filter((s) => s.track === 'H').map((s) => s.comparison_scope_id));
  const trackHGaps: L0HarnessGap[] = [];
  for (const c of release.contrasts) {
    if (!trackHScopeIds.has(c.comparison_scope_id) || c.cost_axis !== 'cost_api_list_usd') continue;
    const cfgA = configById.get(c.a_build_id);
    const cfgB = configById.get(c.b_build_id);
    if (!cfgA || !cfgB) continue;
    trackHGaps.push({
      label: 'harness_combination_gap',
      model_resolved_id: cfgA.model_resolved_id ?? cfgA.model_id,
      base_build_id: cfgB.config_build_id,
      other_build_id: cfgA.config_build_id,
      harness_pair: [cfgA.harness, cfgB.harness],
      effort_effective_pair: [cfgA.effort_effective, cfgB.effort_effective],
      api_protocol_pair: [cfgA.api_protocol, cfgB.api_protocol],
      d_cost_api_list: { estimate: c.d_cost.estimate, simultaneous_ci: c.d_cost.simultaneous_ci },
      d_success: { estimate: c.d_success.estimate, simultaneous_ci: c.d_success.simultaneous_ci },
      flags: [...c.flags],
    });
  }

  const anyProvisional = release.scope_catalog.some((s) => s.track === 'P' && s.provisional);

  return {
    schema_version: 'bench-l0/1',
    release_id: release.release_id,
    analysis_id: release.lineage.analysis_id,
    generated_at: new Date().toISOString(),
    header: {
      profile: 'bench-v1',
      track: 'P',
      suite_version: release.lineage.suite_version,
      relay_commit: release.lineage.relay_commit,
      bench_profile_version: release.lineage.bench_profile_version,
      grader_freeze_id: release.lineage.grader_freeze_id,
      cost_policy_id: release.disclosures.cost.cost_policy_id,
      rate_card_id: release.disclosures.cost.rate_card_id,
      price_as_of: release.disclosures.cost.price_as_of,
      cache_policy_id: release.disclosures.cost.cache_policy_id,
      canonical_n: canonicalN,
      sensitivity_n: release.disclosures.cost.sensitivity_n,
      status: anyProvisional ? 'provisional' : 'confirmatory',
      batch_ids: release.lineage.batch_ids,
      window: release.lineage.window,
    },
    builds,
    cells,
    track_h: trackHGaps,
  };
}

/** Ensure no scenario weight sum check or negative cost slips past. */
export function assertValidScenarioWeights(weights: Record<ScenarioId, number>): void {
  const sum = SCENARIOS.reduce((acc, s) => acc + (weights[s] ?? 0), 0);
  if (Math.abs(sum - 1) > 1e-6) {
    throw new Error(`Scenario weights must sum to 1, got ${sum}`);
  }
}

export function extractRationalFromMetric(m: { estimate: number | null; exact_estimate?: string | null }): Rational | null {
  if (m.exact_estimate !== undefined && m.exact_estimate !== null) {
    return Rational.parse(m.exact_estimate);
  }
  if (m.estimate !== null) {
    return Rational.parse(m.estimate);
  }
  return null;
}
