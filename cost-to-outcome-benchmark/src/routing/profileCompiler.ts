/**
 * RoutingProfile Compiler (L0 `bench-l0/1` -> L1 `routing-profile/1`)
 * per Lead Team Routing Design v1.2 §1.2–1.3.5 (aligned with Spec v1.1 & Slide Plan #30 D3).
 *
 * Key rules:
 * - Rejects unsupported `schema_version` major version (E6).
 * - Preserves Spec Appendix A's 4-value `drift_status` directly (no lossy remapping).
 * - Preserves `capacity_unverified` in `Money.status` (classified as `NC`).
 * - Maps Spec v1.1 provisional flags (`pool_heterogeneity`, `pool_homogeneity_unverified`,
 *   `reference_pool_load_exceeded`, `reference_pool_load_unverified`, `pools=N`,
 *   `single_pool_load=...`, `time_drift_suspect`, `time_drift_unverified`,
 *   `time_window_unverified`, and unknown strings) to `provisional` + `provisional_reasons[]`
 *   without dropping any flag or invalidating the cell.
 * - Evaluates `pos` (NA -> NC -> EX -> FC -> DM -> FP -> UN), `stab` (S1/S2/S3/S?),
 *   `trust` (T0 -> T3 -> T1 -> T2), and `strengths`/`weaknesses`.
 */

import { sha256Object } from '../contracts/hashing.ts';
import {
  SCENARIOS,
  type BenchL0Export,
  type Difficulty,
  type Est,
  type L0Cell,
  type L0Cost,
  type Metric,
  type Money,
  type RoutingCell,
  type RoutingConfigEntry,
  type RoutingFlag,
  type RoutingPos,
  type RoutingProfile,
  type ScenarioId,
  type StabilityGrade,
  type TrustTier,
} from '../contracts/types.ts';

const KNOWN_ROUTING_FLAGS = new Set<RoutingFlag>([
  'provisional',
  'unpinned',
  'time_capped',
  'suite_amended',
  'high_influence',
  'analysis_invalid',
  'ci_unreliable',
  'cross_batch',
  'wide',
]);

const KNOWN_PROVISIONAL_REASONS = new Set([
  'pool_heterogeneity',
  'pool_homogeneity_unverified',
  'reference_pool_load_exceeded',
  'reference_pool_load_unverified',
  'time_drift_suspect',
  'time_drift_unverified',
  'time_window_unverified',
]);

export function mapL0Flags(rawFlags: readonly string[]): {
  flags: RoutingFlag[];
  provisional_reasons: string[];
  warnings: string[];
} {
  const flagSet = new Set<RoutingFlag>();
  const provReasons: string[] = [];
  const warnings: string[] = [];

  for (const raw of rawFlags) {
    if (KNOWN_ROUTING_FLAGS.has(raw as RoutingFlag)) {
      flagSet.add(raw as RoutingFlag);
      continue;
    }
    if (KNOWN_PROVISIONAL_REASONS.has(raw) || /^pools=\d+$/.test(raw) || /^single_pool_load=/.test(raw)) {
      flagSet.add('provisional');
      provReasons.push(raw);
      continue;
    }
    // Spec v1.2 §1.3.5: unrecognized flag -> add provisional + preserve as unknown:<raw> + compile warning
    flagSet.add('provisional');
    provReasons.push(`unknown:${raw}`);
    warnings.push(`Unrecognized L0 flag "${raw}" mapped to provisional (unknown:${raw})`);
  }

  return {
    flags: Array.from(flagSet),
    provisional_reasons: Array.from(new Set(provReasons)),
    warnings,
  };
}

function projectEst(metric: Metric | null, ciUnreliableFlag: boolean): Est | null {
  if (!metric || metric.estimate === null) return null;
  const ci = metric.fixed_suite_ci;
  return {
    est: metric.estimate,
    lo: ci?.lower ?? null,
    hi: ci?.upper ?? null,
    ci_valid: Boolean(ci && ci.valid && !ciUnreliableFlag),
    coverage: metric.coverage,
  };
}

function projectMoney(cost: L0Cost): Money {
  return {
    usd: cost.metric.estimate,
    lo: cost.bounds.lower !== null ? Number(cost.bounds.lower) : null,
    hi: cost.bounds.upper !== null ? Number(cost.bounds.upper) : null,
    status: cost.status,
  };
}

/** v1.2 §1.3.1 exact priority order: NA -> NC -> EX -> FC -> DM -> FP -> UN */
export function computeCellPos(cell: L0Cell, flags: readonly RoutingFlag[]): RoutingPos {
  if (!cell.p || cell.p.estimate === null) return 'NA';
  const refStatus = cell.cost.ref.status;
  const monetaryUsable = (refStatus === 'rated' || refStatus === 'allocated') && cell.eligibility.budget_eligible === true;
  if (!monetaryUsable) return 'NC';
  if (cell.freshness.drift_status === 'drift_detected' || flags.includes('analysis_invalid')) return 'EX';
  if (cell.frontier.confirmed_frontier) return 'FC';
  if (cell.frontier.inference === 'supported_dominated' && cell.frontier.supported_dominators.length > 0) return 'DM';
  if (cell.frontier.point_frontier === true) return 'FP';
  return 'UN';
}

/** v1.2 §1.3.2 stability grade using max(infra_execution_rate, unresolved_slot_rate) (never summed!) */
export function computeCellStability(
  cell: L0Cell,
  flags: readonly RoutingFlag[],
): {
  stab: StabilityGrade;
  consistency: number | null;
} {
  const p = cell.p?.estimate ?? null;
  const pass3 = cell.process.pass3?.estimate ?? null;
  if (p === null || p < 0.2 || pass3 === null) {
    return { stab: 'S?', consistency: null };
  }
  const consistency = Math.min(1, Math.max(0, pass3 / p));
  const timeout = cell.process.timeout_rate.estimate ?? 0;
  const availIssue = Math.max(cell.process.infra_execution_rate.estimate ?? 0, cell.process.unresolved_slot_rate.estimate ?? 0);
  const drift = cell.freshness.drift_status;

  if (consistency < 0.6 || timeout > 0.25 || availIssue > 0.15 || drift === 'drift_detected') {
    return { stab: 'S3', consistency };
  }
  if (
    consistency >= 0.8 &&
    timeout <= 0.1 &&
    availIssue <= 0.05 &&
    !flags.includes('high_influence') &&
    (drift === 'supported_reproduction' || drift === 'unverified')
  ) {
    return { stab: 'S1', consistency };
  }
  return { stab: 'S2', consistency };
}

/** v1.2 §1.3.4 trust tier exact priority order: T0 -> T3 -> T1 -> T2 */
export function computeCellTrust(params: {
  cell: L0Cell;
  cellFlags: readonly RoutingFlag[];
  buildFlags: readonly RoutingFlag[];
  buildUnpinned: boolean;
  headerStatus: 'provisional' | 'confirmatory';
  nowIso: string;
}): Exclude<TrustTier, 'T4'> {
  const { cell, cellFlags, buildFlags, buildUnpinned, headerStatus, nowIso } = params;
  const violRate = cell.process.integrity_violation_rate.estimate ?? 0;

  // 1. T0 excluded
  if (cell.freshness.drift_status === 'drift_detected' || cellFlags.includes('analysis_invalid') || violRate >= 0.05) {
    return 'T0';
  }

  // 2. T3 weak
  const pastDue = Date.parse(cell.freshness.review_due_at) < Date.parse(nowIso);
  if (
    pastDue ||
    cell.freshness.drift_status === 'inconclusive' ||
    buildUnpinned ||
    cellFlags.includes('unpinned') ||
    buildFlags.includes('unpinned') ||
    cellFlags.includes('suite_amended') ||
    cellFlags.includes('cross_batch')
  ) {
    return 'T3';
  }

  // 3. T1 confirmatory
  const hasAnyProvisional = headerStatus !== 'confirmatory' || cellFlags.includes('provisional') || buildFlags.includes('provisional');

  if (
    !hasAnyProvisional &&
    !buildUnpinned &&
    (cell.freshness.drift_status === 'supported_reproduction' || cell.freshness.drift_status === 'unverified')
  ) {
    return 'T1';
  }

  // 4. T2 provisional (max achievable in v0 pilot)
  return 'T2';
}

const TRUST_WORST_ORDER: Record<Exclude<TrustTier, 'T4'>, number> = { T1: 0, T2: 1, T3: 2, T0: 3 };
const STAB_WORST_ORDER: Record<StabilityGrade, number> = { S1: 0, S2: 1, S3: 2, 'S?': 3 };

/**
 * Compile `bench-l0/1` into `routing-profile/1` (v1.2).
 */
export function compileRoutingProfile(l0: BenchL0Export, options: { compiledAt?: string } = {}): RoutingProfile {
  if (l0.schema_version !== 'bench-l0/1') {
    throw new Error(`Unsupported L0 schema_version "${String(l0.schema_version)}" (expected bench-l0/1)`);
  }

  const compiledAt = options.compiledAt ?? new Date().toISOString();
  const expiresAt = new Date(Date.parse(compiledAt) + 180 * 24 * 60 * 60 * 1000).toISOString();
  const compileWarnings: string[] = [];

  // Index cells by build and scenario
  const mainCellsByBuild = new Map<string, Map<ScenarioId, L0Cell>>();
  const diffCellsByBuild = new Map<string, Map<ScenarioId, Partial<Record<Difficulty, L0Cell>>>>();

  for (const cell of l0.cells) {
    if (cell.difficulty === 'all') {
      const m = mainCellsByBuild.get(cell.config_build_id) ?? new Map<ScenarioId, L0Cell>();
      m.set(cell.scenario, cell);
      mainCellsByBuild.set(cell.config_build_id, m);
    } else {
      const m = diffCellsByBuild.get(cell.config_build_id) ?? new Map<ScenarioId, Partial<Record<Difficulty, L0Cell>>>();
      const dMap = m.get(cell.scenario) ?? {};
      dMap[cell.difficulty] = cell;
      m.set(cell.scenario, dMap);
      diffCellsByBuild.set(cell.config_build_id, m);
    }
  }

  // Precompute scenario max p_hat and median frontier cost for strength/weakness tags (§1.3.3)
  const scenarioMaxP = new Map<ScenarioId, number>();
  const scenarioFrontierCosts = new Map<ScenarioId, number[]>();
  for (const cell of l0.cells) {
    if (cell.difficulty !== 'all') continue;
    const p = cell.p?.estimate;
    if (p !== null && p !== undefined) {
      scenarioMaxP.set(cell.scenario, Math.max(scenarioMaxP.get(cell.scenario) ?? 0, p));
    }
    if ((cell.frontier.confirmed_frontier || cell.frontier.point_frontier) && cell.cost.ref.metric.estimate !== null) {
      const arr = scenarioFrontierCosts.get(cell.scenario) ?? [];
      arr.push(cell.cost.ref.metric.estimate);
      scenarioFrontierCosts.set(cell.scenario, arr);
    }
  }
  const scenarioMedianFrontierCost = new Map<ScenarioId, number>();
  for (const [s, arr] of scenarioFrontierCosts.entries()) {
    const sorted = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    scenarioMedianFrontierCost.set(s, median);
  }

  const configs: RoutingConfigEntry[] = l0.builds.map((b) => {
    const buildFlagRes = mapL0Flags(b.build_flags);
    compileWarnings.push(...buildFlagRes.warnings);

    const cellsRecord: Partial<Record<ScenarioId, RoutingCell>> = {};
    const strengths: string[] = [];
    const weaknesses: string[] = [];
    const allProvReasons = new Set<string>(buildFlagRes.provisional_reasons);
    const cellTrusts: Array<Exclude<TrustTier, 'T4'>> = [];
    const cellStabs: StabilityGrade[] = [];

    const buildMainCells = mainCellsByBuild.get(b.config_build_id) ?? new Map<ScenarioId, L0Cell>();
    const buildDiffCells = diffCellsByBuild.get(b.config_build_id) ?? new Map<ScenarioId, Partial<Record<Difficulty, L0Cell>>>();

    for (const [scenario, cell] of buildMainCells.entries()) {
      const mapped = mapL0Flags(cell.flags);
      compileWarnings.push(...mapped.warnings);
      for (const r of mapped.provisional_reasons) allProvReasons.add(r);

      const ciUnreliable = mapped.flags.includes('ci_unreliable');
      const pEst = projectEst(cell.p, ciUnreliable);
      const qEst = projectEst(cell.quality, ciUnreliable);
      const pass3Est = projectEst(cell.process.pass3, ciUnreliable);

      const isWide = pEst !== null && (!pEst.ci_valid || pEst.lo === null || pEst.hi === null || pEst.hi - pEst.lo > 0.3);
      const finalFlags: RoutingFlag[] = isWide ? Array.from(new Set([...mapped.flags, 'wide' as const])) : mapped.flags;

      const pos = computeCellPos(cell, finalFlags);
      const { stab, consistency } = computeCellStability(cell, finalFlags);
      const trust = computeCellTrust({
        cell,
        cellFlags: finalFlags,
        buildFlags: buildFlagRes.flags,
        buildUnpinned: b.unpinned,
        headerStatus: l0.header.status,
        nowIso: compiledAt,
      });

      cellTrusts.push(trust);
      cellStabs.push(stab);

      // Strengths & weaknesses (§1.3.3)
      const maxP = scenarioMaxP.get(scenario) ?? 0;
      const medCost = scenarioMedianFrontierCost.get(scenario);
      if (isWide) {
        weaknesses.push(`wide:${scenario}`);
      } else if (pEst && pEst.est >= maxP - 0.05) {
        strengths.push(`+q:${scenario}`);
      }
      if (
        (pos === 'FC' || pos === 'FP') &&
        medCost !== undefined &&
        cell.cost.ref.metric.estimate !== null &&
        cell.cost.ref.metric.estimate <= medCost
      ) {
        strengths.push(`+$:${scenario}`);
      }
      if (pos === 'DM') weaknesses.push(`-:${scenario}(dom)`);
      if (pEst && pEst.est <= maxP - 0.2) weaknesses.push(`-:${scenario}(low)`);
      if ((cell.process.timeout_rate.estimate ?? 0) > 0.1) weaknesses.push(`-:${scenario}(time)`);
      if ((cell.process.unresolved_question_rate.estimate ?? 0) > 0.1) weaknesses.push(`-:${scenario}(ask)`);
      if ((cell.process.integrity_violation_rate.estimate ?? 0) > 0) weaknesses.push(`-:${scenario}(viol)`);
      if ((cell.process.budget_ineligible_rate.estimate ?? 0) > 0) weaknesses.push(`-:${scenario}(budget)`);

      const byDifficulty: RoutingCell['by_difficulty'] = {};
      const dCells = buildDiffCells.get(scenario) ?? {};
      for (const [dKey, dCell] of Object.entries(dCells)) {
        if (!dCell) continue;
        const dpEst = projectEst(dCell.p, dCell.flags.includes('ci_unreliable'));
        byDifficulty[dKey as Difficulty] = {
          p: dpEst,
          n_tasks: dCell.counts.n_tasks,
          usable: dCell.counts.n_tasks >= 5 && Boolean(dpEst?.ci_valid),
          cost_scope: 'scenario',
        };
      }

      const usageMeanTokens = cell.usage_mean_tokens
        ? {
            I: {
              est: cell.usage_mean_tokens.I.estimate,
              lo: cell.usage_mean_tokens.I.identification_bounds[0],
              hi: cell.usage_mean_tokens.I.identification_bounds[1],
            },
            R: {
              est: cell.usage_mean_tokens.R.estimate,
              lo: cell.usage_mean_tokens.R.identification_bounds[0],
              hi: cell.usage_mean_tokens.R.identification_bounds[1],
            },
            W: {
              est: cell.usage_mean_tokens.W.estimate,
              lo: cell.usage_mean_tokens.W.identification_bounds[0],
              hi: cell.usage_mean_tokens.W.identification_bounds[1],
            },
            O: {
              est: cell.usage_mean_tokens.O.estimate,
              lo: cell.usage_mean_tokens.O.identification_bounds[0],
              hi: cell.usage_mean_tokens.O.identification_bounds[1],
            },
            H: {
              est: cell.usage_mean_tokens.H.estimate,
              lo: cell.usage_mean_tokens.H.identification_bounds[0],
              hi: cell.usage_mean_tokens.H.identification_bounds[1],
            },
          }
        : null;

      cellsRecord[scenario] = {
        pos,
        trust,
        flags: finalFlags,
        provisional_reasons: mapped.provisional_reasons,
        freshness: cell.freshness,
        scope_id: cell.comparison_scope_id,
        point_dominators: cell.frontier.point_dominators,
        supported_dominators: cell.frontier.supported_dominators,
        inference: cell.frontier.inference,
        frontier_freq: cell.frontier.bootstrap_frequency,
        p: pEst,
        q: qEst,
        cost_ref: projectMoney(cell.cost.ref),
        cost_ref_cold: projectMoney(cell.cost.ref_cold),
        cost_api_list: projectMoney(cell.cost.api_list),
        cost_coverage: cell.cost_coverage,
        budget_eligible: cell.eligibility.budget_eligible,
        usage_mean_tokens: usageMeanTokens,
        cps: { est: cell.cost.cps.estimate, status: cell.cost.cps.status },
        n_tasks: cell.counts.n_tasks,
        r: cell.counts.r_min,
        stab,
        by_difficulty: byDifficulty,
        process: {
          timeout_rate: cell.process.timeout_rate.estimate,
          unresolved_question_rate: cell.process.unresolved_question_rate.estimate,
          pass3: pass3Est,
          consistency,
          infra_execution_rate: cell.process.infra_execution_rate.estimate,
          unresolved_slot_rate: cell.process.unresolved_slot_rate.estimate,
          approvals_mean: cell.process.approvals_mean.estimate,
          t_p50_s: cell.process.wall_p50_seconds.estimate,
          integrity_violation_rate: cell.process.integrity_violation_rate.estimate,
          budget_ineligible_rate: cell.process.budget_ineligible_rate.estimate,
        },
      };
    }

    // Worst trust across cells for display
    const displayTrust =
      cellTrusts.length > 0 ? cellTrusts.reduce((w, t) => (TRUST_WORST_ORDER[t] > TRUST_WORST_ORDER[w] ? t : w), cellTrusts[0]) : 'T3';

    // Mode stability across cells, tie broken by worse stability
    let displayStab: StabilityGrade = 'S?';
    if (cellStabs.length > 0) {
      const counts = new Map<StabilityGrade, number>();
      for (const s of cellStabs) counts.set(s, (counts.get(s) ?? 0) + 1);
      let bestCount = -1;
      for (const [s, cnt] of counts.entries()) {
        if (cnt > bestCount || (cnt === bestCount && STAB_WORST_ORDER[s] > STAB_WORST_ORDER[displayStab])) {
          bestCount = cnt;
          displayStab = s;
        }
      }
    }

    return {
      config_build_id: b.config_build_id,
      config_id: b.config_id,
      pool_ordinal: b.pool_ordinal,
      scope_id: b.composite_scope_id,
      batch_id: b.batch_id,
      display: b.display_name,
      join: {
        harness: b.harness,
        model_id: b.model_id,
        model_resolved_id: b.model_resolved_id,
        model_is_alias: b.model_is_alias,
        model_family: b.model_family,
        effort_effective: b.effort_effective,
        effort_requested: b.effort_requested,
        model_route: b.model_route,
        api_protocol: b.api_protocol,
        tool_profile: b.tool_profile,
        account_class: b.account_class,
        harness_version: b.harness_version,
        bin_sha256: b.bin_sha256,
        sandbox_class: b.sandbox_class,
      },
      freshness: b.freshness,
      flags: buildFlagRes.flags,
      provisional_reasons: Array.from(allProvReasons),
      trust: displayTrust,
      stability: displayStab,
      strengths,
      weaknesses,
      cells: cellsRecord,
    };
  });

  const scenarioSummaries = SCENARIOS.map((s) => {
    const sCells = l0.cells.filter((c) => c.scenario === s && c.difficulty === 'all');
    const mS = sCells[0]?.counts.n_tasks ?? 0;
    const r = sCells[0]?.counts.r_min ?? 0;
    const hasConfirmed = sCells.some((c) => c.frontier.confirmed_frontier);
    return { id: s, m_s: mS, r, has_confirmed_frontier: hasConfirmed };
  }).filter((x) => x.m_s > 0);

  const profileBody = {
    schema_version: 'routing-profile/1' as const,
    compiled_at: compiledAt,
    expires_at: expiresAt,
    condition: {
      profile: 'bench-v1' as const,
      track: 'P' as const,
      suite_version: l0.header.suite_version,
      relay_commit: l0.header.relay_commit,
      bench_profile_version: l0.header.bench_profile_version,
      grader_freeze_id: l0.header.grader_freeze_id,
      cost_policy_id: l0.header.cost_policy_id,
      rate_card_id: l0.header.rate_card_id,
      price_as_of: l0.header.price_as_of,
      canonical_N: l0.header.canonical_n,
      cache_policy_id: l0.header.cache_policy_id,
      status: l0.header.status,
    },
    scenarios: scenarioSummaries,
    configs,
    harness_gaps: l0.track_h,
    model_aliases: configs
      .filter((c) => c.join.model_resolved_id)
      .map((c) => ({
        provider: c.join.harness,
        model_option_id: c.join.model_id,
        model_resolved_id: c.join.model_resolved_id!,
        observed_at: c.freshness.measured_at,
      })),
    compile_warnings: compileWarnings,
  };

  return {
    ...profileBody,
    profile_id: `rp_${sha256Object(profileBody).slice(0, 12)}`,
  };
}
