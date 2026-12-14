/**
 * End-to-end Release Assembly (`buildReleaseFromSlotResults`) + Synthetic Fixture Releases
 * (Spec §11.7 Example 2, Provisional Pilot Fixture with Track P + Track H + Anchor,
 * and `analysis_invalid` negative fixture for Phase 1 & Explorer UI).
 */

import { Rational } from '../contracts/decimal.ts';
import { computeConfigBuildId, computeConfigId, computeDisplayName, isBuildUnpinned, sha256Object } from '../contracts/hashing.ts';
import {
  DEFAULT_WALL_CLOCK_MIN,
  DIFFICULTIES,
  SCENARIOS,
  WEIGHT_PRESETS,
  type AnchorResult,
  type BatchPlan,
  type CachePriceMode,
  type ConfigBuildPublic,
  type ConfigBuildSpec,
  type CostAxis,
  type CostPolicy,
  type CostStatus,
  type Difficulty,
  type FrontierRelease,
  type InferenceScope,
  type LogicalSlotResult,
  type Metric,
  type PairContrast,
  type PublicTrack,
  type RateCard,
  type ScenarioId,
  type ScenarioOrComposite,
  type ScopeDescriptor,
  type ScopeExtension,
  type ScopeResult,
  type ScopeSummary,
  type SlotManifestEntry,
} from '../contracts/types.ts';
import { makePriceCaseId } from '../cost/costEngine.ts';
import { validateReleaseInvariants } from '../release/releaseBuilder.ts';
import {
  checkAnalysisCompleteness,
  computeCostPerSuccess,
  computePassAllK,
  computeSlotWeights,
  computeTerminalErrorRates,
  emptyMetric,
  weightedMeanExact,
  weightedQuantile,
} from '../stats/aggregation.ts';
import { computePointFrontier, type FrontierCandidate } from '../stats/frontier.ts';
import { computeLocalGuardK, evaluateTimeCapped, resolveCrossCaseFrontierInference, runJointBlockBootstrap } from '../stats/inference.ts';

export const STATS_ENGINE_VERSION = 'stats-engine/1.0.0';

function toPublicBuild(build: ConfigBuildSpec, poolOrdinal: number): ConfigBuildPublic {
  return {
    config_id: build.config_id,
    config_build_id: build.config_build_id,
    track: build.config.track === 'H' ? 'H' : 'P',
    display_name: computeDisplayName(build.config),
    pool_ordinal: poolOrdinal,
    harness: build.config.harness,
    harness_version: build.harness_version,
    bin_sha256: build.bin_sha256 || null,
    model_id: build.config.model_id,
    model_resolved_id: build.model_resolved_id,
    model_is_alias: build.model_is_alias,
    model_family: build.model_family,
    effort_requested: build.effort_requested,
    effort_effective: build.config.effort_effective,
    model_route: build.config.model_route,
    api_protocol: build.config.api_protocol,
    tool_profile: build.config.tool_profile,
    account_class: build.account_class,
    billing_provider: build.billing_provider,
    billing_plan_id: build.billing_plan_id,
    sandbox_class: build.sandbox_class,
    batch_id: build.batch_id,
    unpinned: isBuildUnpinned(build),
    build_flags: [...build.build_flags],
  };
}

function makeSimpleMetric(
  res: { exact: Rational | null; coverage: number; bounds: [number | null, number | null] },
  status?: string,
): Metric {
  return {
    estimate: res.exact ? res.exact.toNumber() : null,
    exact_estimate: res.exact ? res.exact.toExactString() : null,
    coverage: res.coverage,
    identification_bounds: res.bounds,
    fixed_suite_ci: null,
    task_cluster_ci: null,
    status: status ?? (res.exact !== null ? 'valid' : 'missing'),
  };
}

export interface BuildReleaseParams {
  release_id: string;
  status?: 'draft' | 'published' | 'superseded';
  plan: BatchPlan;
  manifest: SlotManifestEntry[];
  builds: ConfigBuildSpec[];
  slot_results: LogicalSlotResult[];
  rate_card: RateCard;
  cost_policy: CostPolicy;
  measurement_version: string;
  scenarios_to_emit?: ScenarioOrComposite[];
  price_cases_to_emit?: Array<{ n_per_month: number; cache_price: CachePriceMode }>;
  cost_axes_to_emit?: CostAxis[];
  bootstrap_draws?: number;
  is_v0_pilot?: boolean;
  anchors?: AnchorResult[];
  now?: string;
}

/**
 * Assemble a complete, invariant-checked `frontier-release/1` directly from
 * immutable `LogicalSlotResult[]` and frozen `SlotManifestEntry[]`.
 */
export function buildReleaseFromSlotResults(params: BuildReleaseParams): FrontierRelease {
  const now = params.now ?? new Date().toISOString();
  const isV0Pilot = params.is_v0_pilot ?? true;
  const bootstrapDraws = params.bootstrap_draws ?? 400;
  const track: PublicTrack = params.plan.track === 'H' ? 'H' : 'P';

  // Strictly exclude smoke/dev/meta/anchor from frontier scopes (Invariant I5)
  const frontierManifest = params.manifest.filter((m) => m.task_set === 'frontier');
  const frontierSlots = params.slot_results.filter((s) => s.task_set === 'frontier');

  // Assign pool_ordinal for builds sharing the same display name
  const displayCounts = new Map<string, number>();
  const publicConfigs: ConfigBuildPublic[] = params.builds.map((b) => {
    const disp = computeDisplayName(b.config);
    const ord = (displayCounts.get(disp) ?? 0) + 1;
    displayCounts.set(disp, ord);
    return toPublicBuild(b, ord);
  });

  const plannedComparators = publicConfigs.map((c) => c.config_build_id);
  const buildsById = new Map(params.builds.map((b) => [b.config_build_id, b]));

  const presentScenarios = Array.from(new Set(frontierManifest.map((m) => m.scenario)));
  const scenariosToEmit: ScenarioOrComposite[] =
    params.scenarios_to_emit ?? (presentScenarios.length === SCENARIOS.length ? ['composite', ...presentScenarios] : presentScenarios);

  const canonicalN = params.cost_policy.canonical_n_per_month;
  const priceCasesToEmit =
    params.price_cases_to_emit ??
    params.cost_policy.sensitivity_n_per_month.flatMap((n) => [
      { n_per_month: n, cache_price: 'original' as const },
      { n_per_month: n, cache_price: 'cold' as const },
    ]);

  const costAxes: CostAxis[] =
    params.cost_axes_to_emit ??
    (track === 'H' ? ['cost_api_list_usd', 'wall_seconds'] : ['cost_ref_usd', 'cost_api_list_usd', 'wall_seconds']);

  const scopeCatalog: ScopeDescriptor[] = [];
  const scopeSummaries: ScopeSummary[] = [];
  const scopesOut: Array<{ result: ScopeResult; ext: ScopeExtension }> = [];
  const allContrasts: PairContrast[] = [];

  const windowHours = (Date.parse(params.plan.window.end) - Date.parse(params.plan.window.start)) / (60 * 60 * 1000);

  const { K: localGuardK } = computeLocalGuardK([
    {
      A: plannedComparators.length,
      L: Math.max(1, new Set(frontierManifest.map((m) => m.task_id)).size),
      J: priceCasesToEmit.length,
      D: 2,
    },
  ]);

  const reviewDueFixed = new Date(Date.parse(now) + 90 * 24 * 60 * 60 * 1000).toISOString();
  const reviewDueAlias = new Date(Date.parse(now) + 30 * 24 * 60 * 60 * 1000).toISOString();

  for (const scenario of scenariosToEmit) {
    const scenarioWeights = WEIGHT_PRESETS.equal;
    const diffFilter: Difficulty[] = [...DIFFICULTIES];

    const compScopeId = `scp_${sha256Object({
      batch: params.plan.batch_id,
      track,
      scenario,
      diff: diffFilter,
      weights: scenarioWeights,
    }).slice(0, 14)}`;
    const compFamilyId = `fam_${track}_${scenario}`;

    // Analysis completeness gate (Spec §8.5): missing/deleted slot invalidates ENTIRE scope!
    const completeness = checkAnalysisCompleteness({
      manifest: frontierManifest,
      slot_results: frontierSlots,
      scenario,
      difficulty_filter: diffFilter,
      scenario_weights: scenarioWeights,
    });
    const analysisStatus = completeness.status;

    const relevantScenarios =
      scenario === 'composite' ? new Set(SCENARIOS.filter((s) => scenarioWeights[s] > 0)) : new Set<ScenarioId>([scenario]);

    const slotsByBuild = new Map<string, LogicalSlotResult[]>();
    for (const bId of plannedComparators) {
      slotsByBuild.set(
        bId,
        frontierSlots.filter((s) => s.config_build_id === bId && relevantScenarios.has(s.scenario)),
      );
    }

    const timeCap = evaluateTimeCapped(slotsByBuild, diffFilter);
    const scopeFlags: string[] = [];
    if (isV0Pilot) scopeFlags.push('provisional');
    if (timeCap.time_capped) scopeFlags.push('time_capped');
    if (analysisStatus === 'analysis_invalid') scopeFlags.push('analysis_invalid');

    scopeCatalog.push({
      comparison_scope_id: compScopeId,
      comparison_family_id: compFamilyId,
      track,
      task_set: 'frontier',
      task_source_classes: ['private_authored'],
      suite_version: params.plan.suite_version,
      batch_ids: [params.plan.batch_id],
      window: params.plan.window,
      scenario,
      difficulty_filter: diffFilter,
      scenario_weights: scenarioWeights,
      weight_preset: scenario === 'composite' ? 'equal' : null,
      cost_axes: costAxes,
      price_cases: priceCasesToEmit.map((pc) => ({
        price_case_id: makePriceCaseId(pc.n_per_month, pc.cache_price),
        n_per_month: pc.n_per_month,
        cache_price: pc.cache_price,
        canonical: pc.n_per_month === canonicalN && pc.cache_price === 'original',
      })),
      inference_scopes: ['fixed_suite'],
      guard_mode: track === 'P' ? 'posthoc' : 'hard',
      registration: 'preregistered',
      planned_comparators: plannedComparators,
      analysis_status: analysisStatus,
      provisional: isV0Pilot,
      scope_flags: scopeFlags,
    });

    const inferenceScope: InferenceScope = 'fixed_suite';

    for (const costAxis of costAxes) {
      const casesForAxis =
        costAxis === 'wall_seconds' || costAxis === 'human_approvals'
          ? [{ n_per_month: canonicalN, cache_price: 'original' as const }]
          : priceCasesToEmit;

      // Pre-run per-case bootstrap so original+cold pairs can be evaluated together for §10.4
      const bootstrapByCase = new Map<string, ReturnType<typeof runJointBlockBootstrap>>();
      const pointFrontierByCase = new Map<string, ReturnType<typeof computePointFrontier>>();
      const eligibleByCase = new Map<string, string[]>();
      const excludedByCase = new Map<string, Record<string, string[]>>();

      for (const pc of casesForAxis) {
        const priceCaseId = makePriceCaseId(pc.n_per_month, pc.cache_price);
        const costExtractor = (slot: LogicalSlotResult): Rational | null => {
          if (costAxis === 'wall_seconds') {
            return slot.conditional_wall_seconds !== null ? Rational.parse(slot.conditional_wall_seconds) : null;
          }
          if (costAxis === 'human_approvals') {
            return slot.human_approvals !== null ? Rational.fromFraction(slot.human_approvals) : null;
          }
          if (costAxis === 'cost_api_list_usd') {
            const cv = slot.conditional_cost_api_list_usd;
            return cv.value !== null && (cv.status === 'rated' || cv.status === 'allocated') ? Rational.parse(cv.value) : null;
          }
          if (costAxis === 'cost_api_list_cold_usd') {
            const cv = slot.conditional_cost_api_list_cold_usd;
            return cv.value !== null && (cv.status === 'rated' || cv.status === 'allocated') ? Rational.parse(cv.value) : null;
          }
          const caseCost = slot.price_cases[priceCaseId]?.cost_ref;
          if (!caseCost || caseCost.value === null || (caseCost.status !== 'rated' && caseCost.status !== 'allocated')) {
            return null;
          }
          return Rational.parse(caseCost.value);
        };

        const eligible: string[] = [];
        const excluded: Record<string, string[]> = {};
        const candidates: FrontierCandidate[] = [];

        for (const bId of plannedComparators) {
          const slots = slotsByBuild.get(bId) ?? [];
          const { items, missing_scenarios } = computeSlotWeights({
            slots,
            scenario,
            scenario_weights: scenarioWeights,
          });
          const reasons: string[] = [];
          if (analysisStatus === 'analysis_invalid') reasons.push('analysis_invalid');
          if (missing_scenarios.length > 0) reasons.push(`missing_scenarios:${missing_scenarios.join(',')}`);
          if (slots.some((s) => s.unresolved)) reasons.push('unresolved_slots');

          const pRes = weightedMeanExact(
            items,
            missing_scenarios,
            (s) => (s.success === null ? null : s.success ? Rational.ONE : Rational.ZERO),
            [0, 1],
          );
          const cRes = weightedMeanExact(items, missing_scenarios, costExtractor);

          if (pRes.exact === null) reasons.push('missing_success_rate');
          if (cRes.exact === null) reasons.push('cost_not_deterministically_priced');

          // Monetary axis requires all slots budget_eligible === true (Spec §8.8, §10.1)
          const isMonetary = costAxis !== 'wall_seconds' && costAxis !== 'human_approvals';
          if (isMonetary) {
            if (slots.some((s) => s.budget_eligible === false)) reasons.push('budget_ineligible');
            else if (slots.some((s) => s.budget_eligible === null)) reasons.push('budget_eligibility_unknown');
          }

          if (reasons.length > 0) {
            excluded[bId] = reasons;
          } else {
            eligible.push(bId);
            const allRatedZero =
              cRes.exact!.isZero() &&
              slots.every((s) => {
                const cv =
                  costAxis === 'cost_api_list_usd'
                    ? s.conditional_cost_api_list_usd
                    : costAxis === 'cost_api_list_cold_usd'
                      ? s.conditional_cost_api_list_cold_usd
                      : costAxis === 'cost_ref_cold_usd'
                        ? (s.price_cases[makePriceCaseId(pc.n_per_month, 'cold')]?.cost_ref ?? s.conditional_cost_ref_cold_usd)
                        : (s.price_cases[priceCaseId]?.cost_ref ?? s.conditional_cost_ref_usd);
                return cv.status === 'rated';
              });
            candidates.push({
              config_build_id: bId,
              cost: cRes.exact!,
              success_rate: pRes.exact!,
              cost_is_verified_zero: allRatedZero,
            });
          }
        }

        eligibleByCase.set(priceCaseId, eligible);
        excludedByCase.set(priceCaseId, excluded);
        const pf =
          analysisStatus === 'valid'
            ? computePointFrontier(candidates)
            : {
                frontier_build_ids: new Set<string>(),
                point_frontier_groups: [],
                point_dominators: {},
                zero_cost_build_ids: [],
              };
        pointFrontierByCase.set(priceCaseId, pf);

        const boot = runJointBlockBootstrap({
          comparison_scope_id: compScopeId,
          comparison_family_id: compFamilyId,
          cost_axis: costAxis,
          price_case_id: priceCaseId,
          inference_scope: inferenceScope,
          scenario,
          scenario_weights: scenarioWeights,
          eligible_build_ids: analysisStatus === 'valid' ? eligible : [],
          slots_by_build: slotsByBuild,
          cost_extractor: costExtractor,
          bootstrap_draws: bootstrapDraws,
          seed: params.plan.schedule_seed,
          local_guard_K: localGuardK,
          provisional: isV0Pilot,
        });
        bootstrapByCase.set(priceCaseId, boot);
        allContrasts.push(...boot.contrasts);
      }

      // Emit ScopeSummary & ScopeResult + ScopeExtension for each case
      for (const pc of casesForAxis) {
        const priceCaseId = makePriceCaseId(pc.n_per_month, pc.cache_price);
        const coldPairId = makePriceCaseId(pc.n_per_month, 'cold');
        const origPairId = makePriceCaseId(pc.n_per_month, 'original');

        const eligible = eligibleByCase.get(priceCaseId) ?? [];
        const excluded = excludedByCase.get(priceCaseId) ?? {};
        const pf = pointFrontierByCase.get(priceCaseId)!;
        const boot = bootstrapByCase.get(priceCaseId)!;

        const origBoot = bootstrapByCase.get(origPairId) ?? boot;
        const coldBoot = bootstrapByCase.get(coldPairId) ?? boot;

        const { inference_by_build, supported_dominators_by_build } = resolveCrossCaseFrontierInference({
          eligible_build_ids: eligible,
          original_contrasts: origBoot.contrasts,
          cold_contrasts: coldBoot.contrasts,
          sufficient_evidence: !isV0Pilot && analysisStatus === 'valid' && boot.independent_units >= 20,
        });

        const freqsAcrossCases = (bId: string): Record<string, number | null> => {
          const rec: Record<string, number | null> = {};
          for (const otherPc of casesForAxis) {
            const cid = makePriceCaseId(otherPc.n_per_month, otherPc.cache_price);
            const b = bootstrapByCase.get(cid);
            rec[cid] = b?.frontier_bootstrap_frequency[bId] ?? null;
          }
          return rec;
        };

        const confirmedGroups: string[][] = []; // Pilot v0 always has provisional=true -> confirmed_frontier=false -> empty

        const minFreqValues = eligible
          .map((id) => boot.frontier_bootstrap_frequency[id])
          .filter((v): v is number => v !== undefined && Number.isFinite(v));

        scopeSummaries.push({
          comparison_scope_id: compScopeId,
          comparison_family_id: compFamilyId,
          cost_axis: costAxis,
          price_case_id: priceCaseId,
          inference_scope: inferenceScope,
          eligible_comparators: analysisStatus === 'valid' ? eligible : [],
          excluded_reasons: excluded,
          point_frontier_groups: analysisStatus === 'valid' ? pf.point_frontier_groups : [],
          confirmed_frontier_groups: confirmedGroups,
          zero_cost_build_ids: pf.zero_cost_build_ids,
          min_frequency_across_cases: minFreqValues.length > 0 ? Math.min(...minFreqValues) : null,
        });

        for (const bId of plannedComparators) {
          const build = buildsById.get(bId)!;
          const slots = slotsByBuild.get(bId) ?? [];
          const { items, missing_scenarios } = computeSlotWeights({
            slots,
            scenario,
            scenario_weights: scenarioWeights,
          });

          const repeatsByTask: Record<string, number> = {};
          const taskFamilies = new Set<string>();
          for (const sl of slots) {
            repeatsByTask[sl.task_id] = (repeatsByTask[sl.task_id] ?? 0) + 1;
            taskFamilies.add(sl.task_family_id);
          }

          const pRes = weightedMeanExact(
            items,
            missing_scenarios,
            (s) => (s.success === null ? null : s.success ? Rational.ONE : Rational.ZERO),
            [0, 1],
          );
          const qRes = weightedMeanExact(items, missing_scenarios, (s) => (s.quality === null ? null : Rational.parse(s.quality)), [0, 1]);
          const dRes = weightedMeanExact(items, missing_scenarios, (s) => (s.d_score === null ? null : Rational.parse(s.d_score)), [0, 1]);

          const refCostRes = weightedMeanExact(items, missing_scenarios, (s) => {
            const cv = s.price_cases[priceCaseId]?.cost_ref;
            return cv && cv.value !== null && (cv.status === 'rated' || cv.status === 'allocated') ? Rational.parse(cv.value) : null;
          });
          const refColdRes = weightedMeanExact(items, missing_scenarios, (s) => {
            const cv = s.price_cases[coldPairId]?.cost_ref ?? s.conditional_cost_ref_cold_usd;
            return cv && cv.value !== null && (cv.status === 'rated' || cv.status === 'allocated') ? Rational.parse(cv.value) : null;
          });
          const apiListRes = weightedMeanExact(items, missing_scenarios, (s) => {
            const cv = s.conditional_cost_api_list_usd;
            return cv.value !== null && (cv.status === 'rated' || cv.status === 'allocated') ? Rational.parse(cv.value) : null;
          });
          const apiListColdRes = weightedMeanExact(items, missing_scenarios, (s) => {
            const cv = s.conditional_cost_api_list_cold_usd;
            return cv.value !== null && (cv.status === 'rated' || cv.status === 'allocated') ? Rational.parse(cv.value) : null;
          });

          const slotAxisCostValue = (sl: LogicalSlotResult) => {
            if (costAxis === 'cost_api_list_usd') return sl.conditional_cost_api_list_usd;
            if (costAxis === 'cost_api_list_cold_usd') return sl.conditional_cost_api_list_cold_usd;
            if (costAxis === 'cost_ref_cold_usd') {
              return sl.price_cases[coldPairId]?.cost_ref ?? sl.conditional_cost_ref_cold_usd;
            }
            return sl.price_cases[priceCaseId]?.cost_ref ?? sl.conditional_cost_ref_usd;
          };

          const slotStatusCounts: Record<CostStatus, number> = {
            rated: 0,
            allocated: 0,
            bounded: 0,
            missing: 0,
            conflict: 0,
          };
          const refSlotStatusCounts: Record<CostStatus, number> = {
            rated: 0,
            allocated: 0,
            bounded: 0,
            missing: 0,
            conflict: 0,
          };
          const missingReasons: Record<string, number> = {};
          let knownSubtotal = Rational.ZERO;
          let anyKnown = false;
          for (const sl of slots) {
            const cv = slotAxisCostValue(sl);
            slotStatusCounts[cv.status]++;
            if (cv.value !== null && (cv.status === 'rated' || cv.status === 'allocated')) {
              knownSubtotal = knownSubtotal.add(Rational.parse(cv.value));
              anyKnown = true;
            } else {
              missingReasons[cv.source] = (missingReasons[cv.source] ?? 0) + 1;
            }
            const refCv = sl.price_cases[priceCaseId]?.cost_ref ?? sl.conditional_cost_ref_usd;
            refSlotStatusCounts[refCv.status]++;
          }
          const allSlotsPriced =
            slots.length > 0 && slotStatusCounts.missing === 0 && slotStatusCounts.bounded === 0 && slotStatusCounts.conflict === 0;
          const pricedSlotFraction = slots.length > 0 ? (slotStatusCounts.rated + slotStatusCounts.allocated) / slots.length : 0;

          const statusLabelFromCounts = (counts: Record<CostStatus, number>): CostStatus =>
            counts.conflict > 0
              ? 'conflict'
              : slots.length === 0 || counts.missing > 0 || counts.bounded > 0
                ? counts.bounded > 0
                  ? 'bounded'
                  : 'missing'
                : counts.allocated > 0
                  ? 'allocated'
                  : 'rated';

          const refCostStatusLabel = statusLabelFromCounts(refSlotStatusCounts);

          const cps = computeCostPerSuccess(refCostRes.exact, pRes.exact);
          const costP50 = weightedQuantile(
            items,
            (s) => {
              const cv = s.price_cases[priceCaseId]?.cost_ref;
              return cv?.value ? Rational.parse(cv.value).toNumber() : null;
            },
            0.5,
          );
          const costP95 = weightedQuantile(
            items,
            (s) => {
              const cv = s.price_cases[priceCaseId]?.cost_ref;
              return cv?.value ? Rational.parse(cv.value).toNumber() : null;
            },
            0.95,
          );

          const wallMean = weightedMeanExact(items, missing_scenarios, (s) =>
            s.conditional_wall_seconds !== null ? Rational.parse(s.conditional_wall_seconds) : null,
          );
          const wallP50 = weightedQuantile(items, (s) => s.conditional_wall_seconds, 0.5);
          const wallP95 = weightedQuantile(items, (s) => s.conditional_wall_seconds, 0.95);

          const approvalsMean = weightedMeanExact(items, missing_scenarios, (s) =>
            s.human_approvals !== null ? Rational.fromFraction(s.human_approvals) : null,
          );
          const humanTouch = weightedMeanExact(
            items,
            missing_scenarios,
            (s) => (s.human_approvals === null ? null : s.human_approvals > 0 ? Rational.ONE : Rational.ZERO),
            [0, 1],
          );
          const clarMean = weightedMeanExact(items, missing_scenarios, (s) =>
            s.clarifications !== null ? Rational.fromFraction(s.clarifications) : null,
          );
          const violRate = weightedMeanExact(
            items,
            missing_scenarios,
            (s) => (s.unresolved ? null : s.terminal_validity === 'invalid_integrity' ? Rational.ONE : Rational.ZERO),
            [0, 1],
          );
          const rateLimited = weightedMeanExact(
            items,
            missing_scenarios,
            (s) => (s.unresolved ? null : s.failure_class === 'rate_limited' ? Rational.ONE : Rational.ZERO),
            [0, 1],
          );
          const timeoutRate = weightedMeanExact(
            items,
            missing_scenarios,
            (s) => (s.unresolved ? null : s.terminal_state === 'timeout' ? Rational.ONE : Rational.ZERO),
            [0, 1],
          );
          const budgetIneligRate = weightedMeanExact(
            items,
            missing_scenarios,
            (s) => (s.budget_eligible === false ? Rational.ONE : Rational.ZERO),
            [0, 1],
          );
          const budgetUnkRate = weightedMeanExact(
            items,
            missing_scenarios,
            (s) => (s.budget_eligible === null ? Rational.ONE : Rational.ZERO),
            [0, 1],
          );
          const opSucc = weightedMeanExact(items, missing_scenarios, (s) => (s.operational_success ? Rational.ONE : Rational.ZERO), [0, 1]);
          const opCost = weightedMeanExact(items, missing_scenarios, (s) =>
            s.operational_cost_ref_usd.value !== null ? Rational.parse(s.operational_cost_ref_usd.value) : null,
          );
          const opElapsed = weightedMeanExact(items, missing_scenarios, (s) =>
            s.operational_elapsed_seconds !== null ? Rational.parse(s.operational_elapsed_seconds) : null,
          );
          const unresRate = weightedMeanExact(items, missing_scenarios, (s) => (s.unresolved ? Rational.ONE : Rational.ZERO), [0, 1]);

          // Physical execution denominator rates (Spec §11.1)
          const totalExecs = slots.reduce((a, s) => a + s.executions.length, 0);
          const totalInfra = slots.reduce((a, s) => a + s.infra_executions, 0);
          const totalProvInc = slots.reduce((a, s) => a + s.provider_incident_executions, 0);
          const totalContam = slots.reduce((a, s) => a + s.contaminated_executions, 0);
          const infraRateVal = totalExecs > 0 ? totalInfra / totalExecs : 0;
          const provIncRateVal = totalExecs > 0 ? totalProvInc / totalExecs : 0;
          const contamRateVal = totalExecs > 0 ? totalContam / totalExecs : 0;

          const pass3 = computePassAllK({ slots, scenario, scenario_weights: scenarioWeights, k: 3 });
          const pass2 = computePassAllK({ slots, scenario, scenario_weights: scenarioWeights, k: 2 });

          const scopeBudgetEligible = slots.some((s) => s.budget_eligible === false)
            ? false
            : slots.some((s) => s.budget_eligible === null)
              ? null
              : slots.length > 0
                ? true
                : null;

          const isEligible = analysisStatus === 'valid' && eligible.includes(bId);
          const pointFront = analysisStatus === 'valid' && isEligible ? pf.frontier_build_ids.has(bId) : null;
          const rowFlags = new Set<string>(scopeFlags);
          if (isBuildUnpinned(build)) rowFlags.add('unpinned');
          if (boot.ci_unreliable_builds.has(bId)) rowFlags.add('ci_unreliable');
          if (slots.some((s) => s.block_window_violated)) rowFlags.add('block_window_violated');

          const pMetric = makeSimpleMetric(pRes);
          pMetric.fixed_suite_ci = boot.marginal_success_ci[bId] ?? null;

          const refCostMetric = makeSimpleMetric(refCostRes, refCostStatusLabel);
          if (costAxis === 'cost_ref_usd') {
            refCostMetric.fixed_suite_ci = boot.marginal_cost_ci[bId] ?? null;
          }
          const apiListMetric = makeSimpleMetric(apiListRes, apiListRes.exact !== null ? 'rated' : 'missing');
          if (costAxis === 'cost_api_list_usd') {
            apiListMetric.fixed_suite_ci = boot.marginal_cost_ci[bId] ?? null;
          }
          const apiListColdMetric = makeSimpleMetric(apiListColdRes, apiListColdRes.exact !== null ? 'rated' : 'missing');
          if (costAxis === 'cost_api_list_cold_usd') {
            apiListColdMetric.fixed_suite_ci = boot.marginal_cost_ci[bId] ?? null;
          }

          const tokenMean = (getter: (t: NonNullable<LogicalSlotResult['usage_tokens_terminal']>) => number | null): Metric => {
            const r = weightedMeanExact(items, missing_scenarios, (s) => {
              if (!s.usage_tokens_terminal) return null;
              const v = getter(s.usage_tokens_terminal);
              return v !== null ? Rational.fromFraction(v) : null;
            });
            return makeSimpleMetric(r);
          };

          const timeoutByDiff: Partial<Record<Difficulty, Metric>> = {};
          for (const d of diffFilter) {
            const dSlots = slots.filter((s) => s.difficulty === d && !s.unresolved);
            const rate = dSlots.length > 0 ? dSlots.filter((s) => s.terminal_state === 'timeout').length / dSlots.length : null;
            timeoutByDiff[d] = {
              estimate: rate,
              coverage: dSlots.length > 0 ? 1 : 0,
              identification_bounds: rate !== null ? [rate, rate] : [null, null],
              fixed_suite_ci: null,
              task_cluster_ci: null,
              status: rate !== null ? 'valid' : 'missing',
            };
          }

          const result: ScopeResult = {
            comparison_scope_id: compScopeId,
            comparison_family_id: compFamilyId,
            profile: 'bench-v1',
            task_set: 'frontier',
            grader_freeze_id: params.plan.freezes.grader_freeze_id,
            config_id: build.config_id,
            config_build_id: bId,
            track,
            suite_version: params.plan.suite_version,
            scenario,
            difficulty_filter: diffFilter,
            scenario_weights: scenarioWeights,
            rate_card_id: params.rate_card.rate_card_id,
            cost_policy_id: params.cost_policy.cost_policy_id,
            measurement_version: params.measurement_version,
            cache_policy_id: params.cost_policy.cache_policy_id,
            price_case_id: priceCaseId,
            n_per_month: pc.n_per_month,
            cache_price: pc.cache_price,
            cost_axis: costAxis,
            outcome_axis: 'success_rate',
            counts: {
              tasks: Object.keys(repeatsByTask).length,
              task_families: taskFamilies.size,
              repeats_by_task: repeatsByTask,
              independent_units: boot.independent_units,
              quota_pools: 1,
              planned_quota_pools: 1,
              wave_count: params.plan.repeat_block_design.segments,
              independent_time_blocks: boot.independent_units,
              batch_window_hours: Number(windowHours.toFixed(2)),
              planned_slots: slots.length,
              terminal_slots: slots.filter((s) => !s.unresolved).length,
              infra_executions: totalInfra,
              contaminated_executions: totalContam,
              unresolved_slots: slots.filter((s) => s.unresolved).length,
              priced_slot_fraction: pricedSlotFraction,
              budget_eligible_slots: slots.filter((s) => s.budget_eligible === true).length,
              budget_ineligible_slots: slots.filter((s) => s.budget_eligible === false).length,
              budget_eligibility_unknown_slots: slots.filter((s) => s.budget_eligible === null).length,
              priced_fraction_by_terminal_state: {},
            },
            metrics: {
              success_rate: pMetric,
              quality: makeSimpleMetric(qRes),
              quality_given_success: emptyMetric('not_computed'),
              d_score: makeSimpleMetric(dRes),
              pass_all_by_k: {
                2: {
                  estimate: pass2.exact ? pass2.exact.toNumber() : null,
                  exact_estimate: pass2.exact ? pass2.exact.toExactString() : null,
                  coverage: pass2.coverage,
                  identification_bounds: pass2.exact ? [pass2.exact.toNumber(), pass2.exact.toNumber()] : [null, null],
                  fixed_suite_ci: null,
                  task_cluster_ci: null,
                  status: pass2.exact !== null ? 'valid' : 'insufficient_k',
                },
                3: {
                  estimate: pass3.exact ? pass3.exact.toNumber() : null,
                  exact_estimate: pass3.exact ? pass3.exact.toExactString() : null,
                  coverage: pass3.coverage,
                  identification_bounds: pass3.exact ? [pass3.exact.toNumber(), pass3.exact.toNumber()] : [null, null],
                  fixed_suite_ci: null,
                  task_cluster_ci: null,
                  status: pass3.exact !== null ? 'valid' : 'insufficient_k',
                },
              },
              cost_ref_mean_usd: refCostMetric,
              cost_ref_cold_mean_usd: makeSimpleMetric(refColdRes, refColdRes.exact !== null ? refCostStatusLabel : 'missing'),
              cost_api_list_mean_usd: apiListMetric,
              cost_api_list_cold_mean_usd: apiListColdMetric,
              cache_read_input_fraction: makeSimpleMetric(
                weightedMeanExact(items, missing_scenarios, (s) =>
                  s.cache_read_input_fraction !== null ? Rational.parse(s.cache_read_input_fraction) : null,
                ),
              ),
              cost_generalized_mean_usd: emptyMetric('policy_not_set'),
              cost_per_success_usd: {
                estimate: cps.estimate,
                exact_estimate: cps.exact ? cps.exact.toExactString() : null,
                coverage: cps.status === 'finite' ? 1 : 0,
                identification_bounds: cps.estimate !== null ? [cps.estimate, cps.estimate] : [null, null],
                fixed_suite_ci: null,
                task_cluster_ci: null,
                status: cps.status,
              },
              cost_p50_usd: {
                estimate: costP50.value,
                coverage: costP50.coverage,
                identification_bounds: costP50.value !== null ? [costP50.value, costP50.value] : [null, null],
                fixed_suite_ci: null,
                task_cluster_ci: null,
                status: costP50.value !== null ? 'exploratory_tail' : 'missing',
              },
              cost_p95_usd: {
                estimate: costP95.value,
                coverage: costP95.coverage,
                identification_bounds: costP95.value !== null ? [costP95.value, costP95.value] : [null, null],
                fixed_suite_ci: null,
                task_cluster_ci: null,
                status: costP95.value !== null ? 'exploratory_tail' : 'missing',
              },
              wall_mean_seconds: makeSimpleMetric(wallMean),
              wall_p50_seconds: {
                estimate: wallP50.value,
                coverage: wallP50.coverage,
                identification_bounds: wallP50.value !== null ? [wallP50.value, wallP50.value] : [null, null],
                fixed_suite_ci: null,
                task_cluster_ci: null,
                status: wallP50.value !== null ? 'valid' : 'missing',
              },
              wall_p95_seconds: {
                estimate: wallP95.value,
                coverage: wallP95.coverage,
                identification_bounds: wallP95.value !== null ? [wallP95.value, wallP95.value] : [null, null],
                fixed_suite_ci: null,
                task_cluster_ci: null,
                status: wallP95.value !== null ? 'exploratory_tail' : 'missing',
              },
              human_approvals_mean: makeSimpleMetric(approvalsMean),
              human_touch_rate: makeSimpleMetric(humanTouch),
              clarifications_mean: makeSimpleMetric(clarMean),
              integrity_violation_rate: makeSimpleMetric(violRate),
              terminal_error_rates: computeTerminalErrorRates(items, missing_scenarios),
              timeout_rate: makeSimpleMetric(timeoutRate),
              budget_ineligible_rate: makeSimpleMetric(budgetIneligRate),
              budget_eligibility_unknown_rate: makeSimpleMetric(budgetUnkRate),
              contaminated_execution_rate: {
                estimate: contamRateVal,
                coverage: 1,
                identification_bounds: [contamRateVal, contamRateVal],
                fixed_suite_ci: null,
                task_cluster_ci: null,
                status: 'physical_denominator',
              },
              infra_execution_rate: {
                estimate: infraRateVal,
                coverage: 1,
                identification_bounds: [infraRateVal, infraRateVal],
                fixed_suite_ci: null,
                task_cluster_ci: null,
                status: 'physical_denominator',
              },
              provider_incident_rate: {
                estimate: provIncRateVal,
                coverage: 1,
                identification_bounds: [provIncRateVal, provIncRateVal],
                fixed_suite_ci: null,
                task_cluster_ci: null,
                status: 'physical_denominator',
              },
              unresolved_slot_rate: makeSimpleMetric(unresRate),
              operational_success_rate: makeSimpleMetric(opSucc),
              operational_cost_ref_mean_usd: makeSimpleMetric(opCost),
              operational_elapsed_mean_seconds: makeSimpleMetric(opElapsed),
            },
            inference: {
              planned_comparators: plannedComparators,
              eligible_comparators: analysisStatus === 'valid' ? eligible : [],
              excluded_reasons: Object.fromEntries(Object.entries(excluded).map(([k, v]) => [k, v.join(', ')])),
              analysis_status: analysisStatus,
              budget_eligible: scopeBudgetEligible,
              point_frontier: pointFront,
              confirmed_frontier: false,
              frontier_inference: isEligible ? (inference_by_build[bId] ?? 'insufficient_evidence') : 'insufficient_evidence',
              inference_scope: inferenceScope,
              frontier_bootstrap_frequency: isEligible ? (boot.frontier_bootstrap_frequency[bId] ?? null) : null,
              bootstrap_frequency_min_required: params.cost_policy.frontier_bootstrap_frequency_min,
              bootstrap_frequency_by_case: isEligible ? freqsAcrossCases(bId) : {},
              price_case_inference_ref: `release://${params.release_id}/price-cases`,
              local_variance_guard_ref: `guard://local_cp/K=${localGuardK}`,
              local_guard_K: localGuardK,
              power_validation_ref: null,
              power_status: 'unverified',
              provisional: isV0Pilot,
              flags: Array.from(rowFlags),
              reference_pool_load_status_by_case: { [priceCaseId]: 'not_applicable' },
              reference_pool_load_evidence_ref: null,
              pool_diagnostics_ref: null,
              wave_diagnostics_ref: null,
              resampling_design: 'whole_balanced_block',
              bootstrap_seed: params.plan.schedule_seed,
              bootstrap_draws: bootstrapDraws,
              comparisons_ref: `release://${params.release_id}/comparisons`,
              judge_audit_ref: `release://${params.release_id}/disclosures`,
            },
            measured_at: now,
            last_verified_at: null,
            review_due_at: build.model_is_alias ? reviewDueAlias : reviewDueFixed,
            drift_status: 'unverified',
          };

          const ext: ScopeExtension = {
            cost_eligibility: {
              all_slots_priced: allSlotsPriced,
              slot_status_counts: slotStatusCounts,
              missing_reasons: missingReasons,
              known_cost_subtotal_usd: anyKnown ? knownSubtotal.toDecimalString(6) : null,
              scope_cost_bounds: {
                lower: anyKnown ? knownSubtotal.toDecimalString(6) : null,
                upper: allSlotsPriced ? knownSubtotal.toDecimalString(6) : null,
              },
              capacity_status:
                build.account_class === 'subscription'
                  ? (params.cost_policy.subscription_plans[build.billing_plan_id ?? '']?.capacity_by_case[priceCaseId]?.capacity_status ??
                    'unverified')
                  : 'not_applicable',
              billing_terms: {
                F_p_usd:
                  build.account_class === 'subscription'
                    ? (params.cost_policy.subscription_plans[build.billing_plan_id ?? '']?.fixed_fee_usd ?? null)
                    : null,
                period: build.account_class === 'subscription' ? 'month' : null,
                n_per_month: pc.n_per_month,
                overage_rule_ref: null,
                rate_card_id: params.rate_card.rate_card_id,
                price_as_of: params.rate_card.price_as_of_utc,
              },
              cache: {
                cache_control: build.config.model_route === 'native' ? 'provider_managed' : 'unknown',
                batch_warm_cache: 'possible',
                cache_read_input_fraction: result.metrics.cache_read_input_fraction,
              },
              guard: {
                guard_mode: track === 'P' ? 'posthoc' : 'hard',
                baseline_usd_by_difficulty: params.cost_policy.budget_baseline_usd_by_difficulty,
                cap_multiplier: 3,
                calibration_status: params.cost_policy.budget_calibration_status,
                exceeded_slots: result.counts.budget_ineligible_slots,
                unknown_slots: result.counts.budget_eligibility_unknown_slots,
              },
              judge_billing_separation: 'verified',
            },
            reliability: {
              rate_limited: makeSimpleMetric(rateLimited),
              physical: {
                planned_slots: slots.length,
                executions: totalExecs,
                infra_executions: totalInfra,
                provider_incident_executions: totalProvInc,
                contaminated_executions: totalContam,
                replacements_infra: slots.reduce((a, s) => a + s.replacements_infra, 0),
                replacements_contaminated: slots.reduce((a, s) => a + s.replacements_contaminated, 0),
                unresolved_slots: result.counts.unresolved_slots,
                block_window_violations: slots.filter((s) => s.block_window_violated).length,
              },
              experiment_spend_known_usd: anyKnown ? knownSubtotal.toDecimalString(6) : null,
            },
            integrity: {
              violation_rate: result.metrics.integrity_violation_rate,
              flagged: slots.filter((s) => s.terminal_validity === 'invalid_integrity').length,
              human_confirmed: slots.filter((s) => s.terminal_validity === 'invalid_integrity').length,
              scan_coverage: 1,
              random_audit_coverage: 0.02,
            },
            time_cap: {
              timeout_rate_by_difficulty: timeoutByDiff,
              time_capped: timeCap.time_capped,
              capped_difficulties: timeCap.capped_difficulties,
            },
            usage_mean_tokens: {
              input_uncached: tokenMean((t) => t.input_uncached),
              cache_read: tokenMean((t) => t.cache_read),
              cache_write: tokenMean((t) => t.cache_write),
              output_nonreasoning: tokenMean((t) => t.output_nonreasoning),
              reasoning: tokenMean((t) => t.reasoning),
            },
            frontier_witness: {
              point_dominators: isEligible ? (pf.point_dominators[bId] ?? []) : [],
              supported_dominators: isEligible ? (supported_dominators_by_build[bId] ?? []) : [],
            },
            reproduction_ref: null,
          };

          scopesOut.push({ result, ext });
        }
      }
    }
  }

  const analysisId = `an_${sha256Object({
    stats: STATS_ENGINE_VERSION,
    mv: params.measurement_version,
    gf: params.plan.freezes.grader_freeze_id,
    manifest: params.plan.slot_manifest_hash,
    revs: frontierSlots.map((s) => `${s.slot_id}:${s.grade_revision_set}`).sort(),
  }).slice(0, 14)}`;

  const byScenCounts: Partial<Record<ScenarioId, number>> = {};
  const byDiffCounts: Partial<Record<Difficulty, number>> = {};
  const uniqueTasks = new Map<string, SlotManifestEntry>();
  for (const m of frontierManifest) uniqueTasks.set(m.task_id, m);
  for (const t of uniqueTasks.values()) {
    byScenCounts[t.scenario] = (byScenCounts[t.scenario] ?? 0) + 1;
    byDiffCounts[t.difficulty] = (byDiffCounts[t.difficulty] ?? 0) + 1;
  }

  const release: FrontierRelease = {
    schema_version: 'frontier-release/1',
    release_id: params.release_id,
    status: params.status ?? 'published',
    supersedes: null,
    created_at: now,
    profile: 'bench-v1',
    lineage: {
      suite_version: params.plan.suite_version,
      relay_commit: params.builds[0]?.relay_commit ?? '20f349e',
      bench_profile_version: params.plan.freezes.bench_profile_version,
      grader_freeze_id: params.plan.freezes.grader_freeze_id,
      measurement_version: params.measurement_version,
      analysis_id: analysisId,
      batch_ids: [params.plan.batch_id],
      window: params.plan.window,
    },
    configs: publicConfigs,
    scope_catalog: scopeCatalog,
    scope_summaries: scopeSummaries,
    scopes: scopesOut,
    contrasts_ref: `release://${params.release_id}/comparisons`,
    contrasts: allContrasts,
    price_case_inference_ref: `release://${params.release_id}/price-cases`,
    anchors: params.anchors ?? [],
    weight_presets: WEIGHT_PRESETS,
    disclosures: {
      tasks: { by_scenario: byScenCounts, by_difficulty: byDiffCounts, visibility: 'private' },
      execution: {
        time_caps_min: DEFAULT_WALL_CLOCK_MIN,
        resources: `${params.plan.pod_spec.cpu} vCPU / ${params.plan.pod_spec.memory_gb} GB (${params.plan.pod_spec.runtime})`,
        network_policy: 'default_deny_egress_whitelist',
        approval_policy_version: 'approval-policy/1',
        single_shot: true,
        window: params.plan.window,
      },
      cost: {
        currency: 'USD',
        rate_card_id: params.rate_card.rate_card_id,
        cost_policy_id: params.cost_policy.cost_policy_id,
        price_as_of: params.rate_card.price_as_of_utc,
        canonical_n: canonicalN,
        sensitivity_n: params.cost_policy.sensitivity_n_per_month,
        cache_policy_id: params.cost_policy.cache_policy_id,
        cost_boundary_note:
          'Standardized reference service fee per dispatched task (including valid failures & internal attempts); not a vendor invoice.',
      },
      grading: {
        grader_freeze_id: params.plan.freezes.grader_freeze_id,
        judge_panel_summary: 'Blind 4-family judge panel (J1-J4 fallback, 2 primary + 1 tiebreak; isolated billing pool)',
        human_audit: { random: 0, mandatory: 0, decisive: 0, override_rate: 0 },
      },
      integrity: {
        violation_rate_by_config: Object.fromEntries(plannedComparators.map((id) => [id, 0])),
        contaminated_executions_by_config: Object.fromEntries(
          plannedComparators.map((id) => [id, slotsByBuildFromAll(frontierSlots, id).reduce((a, s) => a + s.contaminated_executions, 0)]),
        ),
      },
      reliability: {
        rate_limited_share_by_config: Object.fromEntries(plannedComparators.map((id) => [id, 0])),
        infra_execution_rate: 0,
        unresolved_slots: frontierSlots.filter((s) => s.unresolved).length,
      },
    },
    flags_glossary_ref: 'docs://flags-glossary/v1',
    privacy: { contains_private_task_content: false, whitelist_version: 'privacy-whitelist/1' },
  };

  const check = validateReleaseInvariants(release, { isV0Pilot });
  if (!check.passed) {
    throw new Error(`Release Builder invariant check failed: ${check.violations.map((v) => `${v.invariant}: ${v.message}`).join('; ')}`);
  }

  return release;
}

function slotsByBuildFromAll(slots: readonly LogicalSlotResult[], buildId: string): LogicalSlotResult[] {
  return slots.filter((s) => s.config_build_id === buildId);
}

/**
 * Create the authoritative synthetic fixture release for Phase 1 Explorer UI & U1–U14 verification.
 * Includes:
 * - Spec §11.7 Example 2 configs (E, H, A, B, F, C, D, M) across Track P scenarios + composite
 *   with exact N=20 / N=100 / N=300 and original / cold cases.
 * - Track H "harness 組合差異" fixed-model fixture (Claude Code, Codex, Goose, Pi on same resolved model).
 * - Separate AnchorResult table (never enters frontier).
 */
export function createSyntheticExplorerRelease(now = '2026-12-10T12:00:00.000Z'): FrontierRelease {
  const relayCommit = '20f349e';
  const benchProfileVersion = 'bench-v1@synthetic';
  const batchId = 'batch_synth_v0_fixture';
  const rateCardId = 'rc_synthetic_v0';
  const costPolicyId = 'cp_synthetic_v0';
  const cachePolicyId = 'cache-policy/1';
  const graderFreezeId = 'gf_synthetic_v0';
  const measurementVersion = 'mv_synthetic_v0';

  type SynthSpec = {
    code: string;
    track: PublicTrack;
    harness: ConfigBuildPublic['harness'];
    model_id: string;
    model_resolved_id: string | null;
    model_is_alias: boolean;
    model_family: string;
    effort: string;
    route: ConfigBuildPublic['model_route'];
    protocol: ConfigBuildPublic['api_protocol'];
    account_class: ConfigBuildPublic['account_class'];
    sandbox_class: ConfigBuildPublic['sandbox_class'];
    billing_provider: string | null;
    billing_plan_id: string | null;
    costN100: string | null; // exact decimal or null for M
    costN20: string | null;
    costN300: string | null;
    coldMult: number;
    pByScenario: Record<ScenarioId, string>;
    wallSec: number;
    approvals: number;
    rateLimited: number;
    timeoutL4: number;
    verifiedZero?: boolean;
  };

  const trackPSpecs: SynthSpec[] = [
    {
      code: 'E',
      track: 'P',
      harness: 'pi',
      model_id: 'verified-free-model-20261001',
      model_resolved_id: 'verified-free-model-20261001',
      model_is_alias: false,
      model_family: 'oss',
      effort: 'low',
      route: 'relay_backend',
      protocol: 'chat_completions',
      account_class: 'local',
      sandbox_class: 'relay_bwrap',
      billing_provider: 'zero_verified',
      billing_plan_id: null,
      costN100: '0',
      costN20: '0',
      costN300: '0',
      coldMult: 1,
      pByScenario: {
        impl: '0.20',
        debug: '0.20',
        refactor_review: '0.20',
        automation: '0.20',
        legal_contract: '0.20',
        finance_audit: '0.20',
        regulatory_compliance: '0.20',
        business_ops: '0.20',
      },
      wallSec: 38,
      approvals: 0.4,
      rateLimited: 0,
      timeoutL4: 0.05,
      verifiedZero: true,
    },
    {
      code: 'H',
      track: 'P',
      harness: 'cline',
      model_id: 'qwen-3-coder-32b-20261015',
      model_resolved_id: 'qwen-3-coder-32b-20261015',
      model_is_alias: false,
      model_family: 'qwen',
      effort: 'low',
      route: 'relay_backend',
      protocol: 'chat_completions',
      account_class: 'api_key',
      sandbox_class: 'relay_bwrap',
      billing_provider: 'local_gateway',
      billing_plan_id: null,
      costN100: '0.05',
      costN20: '0.05',
      costN300: '0.05',
      coldMult: 1.05,
      pByScenario: {
        impl: '0',
        debug: '0',
        refactor_review: '0',
        automation: '0',
        legal_contract: '0',
        finance_audit: '0',
        regulatory_compliance: '0',
        business_ops: '0',
      },
      wallSec: 45,
      approvals: 1.2,
      rateLimited: 0.04,
      timeoutL4: 0.08,
    },
    {
      code: 'A',
      track: 'P',
      harness: 'goose',
      model_id: 'qwen-3-coder-32b-20261015',
      model_resolved_id: 'qwen-3-coder-32b-20261015',
      model_is_alias: false,
      model_family: 'qwen',
      effort: 'medium',
      route: 'relay_backend',
      protocol: 'chat_completions',
      account_class: 'api_key',
      sandbox_class: 'relay_bwrap',
      billing_provider: 'local_gateway',
      billing_plan_id: null,
      costN100: '0.10',
      costN20: '0.10',
      costN300: '0.10',
      coldMult: 1.12,
      pByScenario: {
        impl: '0.60',
        debug: '0.60',
        refactor_review: '0.60',
        automation: '0.60',
        legal_contract: '0.60',
        finance_audit: '0.60',
        regulatory_compliance: '0.60',
        business_ops: '0.60',
      },
      wallSec: 62,
      approvals: 1.0,
      rateLimited: 0,
      timeoutL4: 0.06,
    },
    {
      code: 'B',
      track: 'P',
      harness: 'codex',
      model_id: 'gpt-5.2-20261101',
      model_resolved_id: 'gpt-5.2-20261101',
      model_is_alias: false,
      model_family: 'openai',
      effort: 'medium',
      route: 'native',
      protocol: 'responses',
      account_class: 'subscription',
      sandbox_class: 'cli_native',
      billing_provider: 'openai',
      billing_plan_id: 'pro-20-monthly',
      costN100: '0.20',
      costN20: '1',
      costN300: '1/15', // exact 20/300 = 0.066666...
      coldMult: 1.0,
      pByScenario: {
        impl: '0.80',
        debug: '0.80',
        refactor_review: '0.80',
        automation: '0.80',
        legal_contract: '0.80',
        finance_audit: '0.80',
        regulatory_compliance: '0.80',
        business_ops: '0.80',
      },
      wallSec: 74,
      approvals: 0.8,
      rateLimited: 0.02,
      timeoutL4: 0.05,
    },
    {
      code: 'F',
      track: 'P',
      harness: 'claude',
      model_id: 'claude-sonnet-4-6-20260217',
      model_resolved_id: 'claude-sonnet-4-6-20260217',
      model_is_alias: false,
      model_family: 'anthropic',
      effort: 'medium',
      route: 'endpoint',
      protocol: 'messages',
      account_class: 'api_key',
      sandbox_class: 'cli_native',
      billing_provider: 'anthropic',
      billing_plan_id: null,
      costN100: '0.20',
      costN20: '0.20',
      costN300: '0.20',
      coldMult: 1.15,
      pByScenario: {
        impl: '0.80',
        debug: '0.80',
        refactor_review: '0.80',
        automation: '0.80',
        legal_contract: '0.80',
        finance_audit: '0.80',
        regulatory_compliance: '0.80',
        business_ops: '0.80',
      },
      wallSec: 68,
      approvals: 0.6,
      rateLimited: 0,
      timeoutL4: 0.04,
    },
    {
      code: 'C',
      track: 'P',
      harness: 'copilot',
      model_id: 'gpt-5.2-20261101',
      model_resolved_id: 'gpt-5.2-20261101',
      model_is_alias: false,
      model_family: 'openai',
      effort: 'high',
      route: 'endpoint',
      protocol: 'chat_completions',
      account_class: 'api_key',
      sandbox_class: 'cli_native',
      billing_provider: 'openai',
      billing_plan_id: null,
      costN100: '0.30',
      costN20: '0.30',
      costN300: '0.30',
      coldMult: 1.1,
      pByScenario: {
        impl: '0.80',
        debug: '0.80',
        refactor_review: '0.80',
        automation: '0.80',
        legal_contract: '0.80',
        finance_audit: '0.80',
        regulatory_compliance: '0.80',
        business_ops: '0.80',
      },
      wallSec: 92,
      approvals: 1.1,
      rateLimited: 0.01,
      timeoutL4: 0.07,
    },
    {
      code: 'D',
      track: 'P',
      harness: 'claude',
      model_id: 'claude-opus-4-6-20260205',
      model_resolved_id: 'claude-opus-4-6-20260205',
      model_is_alias: false,
      model_family: 'anthropic',
      effort: 'high',
      route: 'native',
      protocol: 'messages',
      account_class: 'api_key',
      sandbox_class: 'cli_native',
      billing_provider: 'anthropic',
      billing_plan_id: null,
      costN100: '0.40',
      costN20: '0.40',
      costN300: '0.40',
      coldMult: 1.12,
      pByScenario: {
        impl: '0.95',
        debug: '0.95',
        refactor_review: '0.95',
        automation: '0.95',
        legal_contract: '0.95',
        finance_audit: '0.95',
        regulatory_compliance: '0.95',
        business_ops: '0.95',
      },
      wallSec: 118,
      approvals: 0.7,
      rateLimited: 0,
      timeoutL4: 0.14, // triggers difficulty L4 time_capped (>10%)!
    },
    {
      code: 'M',
      track: 'P',
      harness: 'cursor',
      model_id: 'auto',
      model_resolved_id: null,
      model_is_alias: true,
      model_family: 'cursor_routed',
      effort: 'cli_default',
      route: 'native',
      protocol: 'acp_native',
      account_class: 'subscription',
      sandbox_class: 'approval_only',
      billing_provider: 'cursor',
      billing_plan_id: 'cursor-unverified',
      costN100: null,
      costN20: null,
      costN300: null,
      coldMult: 1,
      pByScenario: {
        impl: '0.99',
        debug: '0.99',
        refactor_review: '0.99',
        automation: '0.99',
        legal_contract: '0.99',
        finance_audit: '0.99',
        regulatory_compliance: '0.99',
        business_ops: '0.99',
      },
      wallSec: 81,
      approvals: 2.1,
      rateLimited: 0.03,
      timeoutL4: 0.05,
    },
  ];

  // Track H: Fixed model (qwen-3-coder-32b-20261015) across 4 harnesses
  const trackHSpecs: SynthSpec[] = [
    {
      code: 'H_CLAUDE',
      track: 'H',
      harness: 'claude',
      model_id: 'qwen-3-coder-32b-20261015',
      model_resolved_id: 'qwen-3-coder-32b-20261015',
      model_is_alias: false,
      model_family: 'qwen',
      effort: 'medium',
      route: 'endpoint',
      protocol: 'messages',
      account_class: 'api_key',
      sandbox_class: 'cli_native',
      billing_provider: 'local_gateway',
      billing_plan_id: null,
      costN100: '0.18',
      costN20: '0.18',
      costN300: '0.18',
      coldMult: 1.08,
      pByScenario: {
        impl: '0.72',
        debug: '0.70',
        refactor_review: '0.74',
        automation: '0.76',
        legal_contract: '0.68',
        finance_audit: '0.65',
        regulatory_compliance: '0.66',
        business_ops: '0.70',
      },
      wallSec: 65,
      approvals: 0.8,
      rateLimited: 0,
      timeoutL4: 0.05,
    },
    {
      code: 'H_CODEX',
      track: 'H',
      harness: 'codex',
      model_id: 'qwen-3-coder-32b-20261015',
      model_resolved_id: 'qwen-3-coder-32b-20261015',
      model_is_alias: false,
      model_family: 'qwen',
      effort: 'medium',
      route: 'endpoint',
      protocol: 'responses',
      account_class: 'api_key',
      sandbox_class: 'cli_native',
      billing_provider: 'local_gateway',
      billing_plan_id: null,
      costN100: '0.15',
      costN20: '0.15',
      costN300: '0.15',
      coldMult: 1.06,
      pByScenario: {
        impl: '0.68',
        debug: '0.72',
        refactor_review: '0.70',
        automation: '0.74',
        legal_contract: '0.66',
        finance_audit: '0.62',
        regulatory_compliance: '0.64',
        business_ops: '0.68',
      },
      wallSec: 58,
      approvals: 0.9,
      rateLimited: 0,
      timeoutL4: 0.04,
    },
    {
      code: 'H_GOOSE',
      track: 'H',
      harness: 'goose',
      model_id: 'qwen-3-coder-32b-20261015',
      model_resolved_id: 'qwen-3-coder-32b-20261015',
      model_is_alias: false,
      model_family: 'qwen',
      effort: 'cli_default',
      route: 'relay_backend',
      protocol: 'chat_completions',
      account_class: 'api_key',
      sandbox_class: 'relay_bwrap',
      billing_provider: 'local_gateway',
      billing_plan_id: null,
      costN100: '0.12',
      costN20: '0.12',
      costN300: '0.12',
      coldMult: 1.05,
      pByScenario: {
        impl: '0.61',
        debug: '0.58',
        refactor_review: '0.64',
        automation: '0.67',
        legal_contract: '0.59',
        finance_audit: '0.55',
        regulatory_compliance: '0.57',
        business_ops: '0.60',
      },
      wallSec: 52,
      approvals: 1.0,
      rateLimited: 0,
      timeoutL4: 0.06,
    },
    {
      code: 'H_PI',
      track: 'H',
      harness: 'pi',
      model_id: 'qwen-3-coder-32b-20261015',
      model_resolved_id: 'qwen-3-coder-32b-20261015',
      model_is_alias: false,
      model_family: 'qwen',
      effort: 'cli_default',
      route: 'relay_backend',
      protocol: 'chat_completions',
      account_class: 'api_key',
      sandbox_class: 'relay_bwrap',
      billing_provider: 'local_gateway',
      billing_plan_id: null,
      costN100: '0.14',
      costN20: '0.14',
      costN300: '0.14',
      coldMult: 1.04,
      pByScenario: {
        impl: '0.64',
        debug: '0.63',
        refactor_review: '0.66',
        automation: '0.69',
        legal_contract: '0.61',
        finance_audit: '0.58',
        regulatory_compliance: '0.60',
        business_ops: '0.63',
      },
      wallSec: 49,
      approvals: 0.7,
      rateLimited: 0,
      timeoutL4: 0.04,
    },
  ];

  const allSpecs = [...trackPSpecs, ...trackHSpecs];
  const configs: ConfigBuildPublic[] = [];
  const buildIdByCode = new Map<string, string>();

  for (const sp of allSpecs) {
    const cfgIdentity = {
      track: sp.track,
      harness: sp.harness,
      model_route: sp.route,
      api_protocol: sp.protocol,
      model_id: sp.model_id,
      effort_effective: sp.effort,
      tool_profile: 'edit-shell',
    };
    const configId = computeConfigId(cfgIdentity);
    const buildId = computeConfigBuildId({
      config_id: configId,
      harness_version: sp.code === 'M' ? '2026.11.11' : '1.0.0',
      bin_sha256: `sha256_${sp.code.toLowerCase()}`,
      model_resolved_id: sp.model_resolved_id,
      relay_commit: relayCommit,
      bench_profile_version: benchProfileVersion,
      account_class: sp.account_class,
      sandbox_class: sp.sandbox_class,
      billing_provider: sp.billing_provider,
      billing_plan_id: sp.billing_plan_id,
      quota_pool_id: `pool_${sp.code}`,
    });
    buildIdByCode.set(sp.code, buildId);
    const unpinned = sp.model_is_alias && !sp.model_resolved_id;
    configs.push({
      config_id: configId,
      config_build_id: buildId,
      track: sp.track,
      display_name: `[${sp.code}] ${computeDisplayName(cfgIdentity)}`,
      pool_ordinal: 1,
      harness: sp.harness,
      harness_version: sp.code === 'M' ? '2026.11.11' : '1.0.0',
      bin_sha256: `sha256_${sp.code.toLowerCase()}`,
      model_id: sp.model_id,
      model_resolved_id: sp.model_resolved_id,
      model_is_alias: sp.model_is_alias,
      model_family: sp.model_family,
      effort_requested: sp.effort === 'cli_default' ? null : sp.effort,
      effort_effective: sp.effort,
      model_route: sp.route,
      api_protocol: sp.protocol,
      tool_profile: 'edit-shell',
      account_class: sp.account_class,
      billing_provider: sp.billing_provider,
      billing_plan_id: sp.billing_plan_id,
      sandbox_class: sp.sandbox_class,
      batch_id: batchId,
      unpinned,
      build_flags: unpinned ? ['unpinned'] : [],
    });
  }

  const scopeCatalog: ScopeDescriptor[] = [];
  const scopeSummaries: ScopeSummary[] = [];
  const scopesOut: Array<{ result: ScopeResult; ext: ScopeExtension }> = [];
  const contrasts: PairContrast[] = [];

  const reviewDue90 = new Date(Date.parse(now) + 90 * 24 * 60 * 60 * 1000).toISOString();
  const reviewDue30 = new Date(Date.parse(now) + 30 * 24 * 60 * 60 * 1000).toISOString();

  const emitTrackScopes = (track: PublicTrack, specs: SynthSpec[], scenarios: ScenarioOrComposite[], axes: CostAxis[], nList: number[]) => {
    const plannedIds = specs.map((s) => buildIdByCode.get(s.code)!);
    const priceCases = nList.flatMap((n) => [
      { price_case_id: makePriceCaseId(n, 'original'), n_per_month: n, cache_price: 'original' as const, canonical: n === 100 },
      { price_case_id: makePriceCaseId(n, 'cold'), n_per_month: n, cache_price: 'cold' as const, canonical: false },
    ]);

    for (const scenario of scenarios) {
      const scopeId = `scp_synth_${track}_${scenario}`;
      const familyId = `fam_synth_${track}_${scenario}`;
      const timeCapped = specs.some((s) => s.timeoutL4 > 0.1);
      const scopeFlags = ['provisional', 'synthetic_fixture', ...(timeCapped ? ['time_capped'] : [])];

      scopeCatalog.push({
        comparison_scope_id: scopeId,
        comparison_family_id: familyId,
        track,
        task_set: 'frontier',
        task_source_classes: ['private_authored'],
        suite_version: '0.1.0',
        batch_ids: [batchId],
        window: { start: '2026-12-03T00:00:00.000Z', end: '2026-12-10T00:00:00.000Z' },
        scenario,
        difficulty_filter: [...DIFFICULTIES],
        scenario_weights: WEIGHT_PRESETS.equal,
        weight_preset: scenario === 'composite' ? 'equal' : null,
        cost_axes: axes,
        price_cases: priceCases,
        inference_scopes: ['fixed_suite'],
        guard_mode: track === 'P' ? 'posthoc' : 'hard',
        registration: 'preregistered',
        planned_comparators: plannedIds,
        analysis_status: 'valid',
        provisional: true,
        scope_flags: scopeFlags,
      });

      for (const axis of axes) {
        const casesToEmit =
          axis === 'wall_seconds' || axis === 'human_approvals' ? [priceCases.find((p) => p.canonical) ?? priceCases[0]] : priceCases;

        for (const pc of casesToEmit) {
          const candidates: FrontierCandidate[] = [];
          const excluded: Record<string, string[]> = {};
          const coordByBuild = new Map<string, { cost: Rational | null; p: Rational }>();

          for (const sp of specs) {
            const bId = buildIdByCode.get(sp.code)!;
            const pRat =
              scenario === 'composite'
                ? SCENARIOS.reduce((acc, s) => acc.add(Rational.parse(sp.pByScenario[s])), Rational.ZERO).div(
                    Rational.fromFraction(SCENARIOS.length),
                  )
                : Rational.parse(sp.pByScenario[scenario]);

            let costRat: Rational | null = null;
            if (axis === 'wall_seconds') {
              costRat = Rational.parse(sp.wallSec);
            } else if (axis === 'human_approvals') {
              costRat = Rational.parse(sp.approvals);
            } else {
              const baseCostStr = pc.n_per_month === 20 ? sp.costN20 : pc.n_per_month === 300 ? sp.costN300 : sp.costN100;
              if (baseCostStr !== null) {
                const raw = Rational.parse(baseCostStr);
                costRat = pc.cache_price === 'cold' ? raw.mul(Rational.parse(sp.coldMult)) : raw;
              }
            }

            coordByBuild.set(bId, { cost: costRat, p: pRat });

            if (costRat === null) {
              excluded[bId] = ['cost_missing_no_usage_or_capacity_unverified'];
            } else {
              candidates.push({
                config_build_id: bId,
                cost: costRat,
                success_rate: pRat,
                cost_is_verified_zero: Boolean(sp.verifiedZero),
              });
            }
          }

          const pf = computePointFrontier(candidates);
          const eligibleIds = candidates.map((c) => c.config_build_id);

          scopeSummaries.push({
            comparison_scope_id: scopeId,
            comparison_family_id: familyId,
            cost_axis: axis,
            price_case_id: pc.price_case_id,
            inference_scope: 'fixed_suite',
            eligible_comparators: eligibleIds,
            excluded_reasons: excluded,
            point_frontier_groups: pf.point_frontier_groups,
            confirmed_frontier_groups: [],
            zero_cost_build_ids: pf.zero_cost_build_ids,
            min_frequency_across_cases: 0.72,
          });

          // Emit PairContrasts for all eligible unordered pairs (canonical lexicographical A < B)
          const sortedEligible = [...eligibleIds].sort();
          for (let i = 0; i < sortedEligible.length; i++) {
            for (let j = i + 1; j < sortedEligible.length; j++) {
              const a = sortedEligible[i];
              const b = sortedEligible[j];
              const ca = coordByBuild.get(a)!;
              const cb = coordByBuild.get(b)!;
              const dc = ca.cost!.sub(cb.cost!);
              const dp = ca.p.sub(cb.p);
              const dcNum = dc.toNumber();
              const dpNum = dp.toNumber();
              const halfC = Math.max(0.02, Math.abs(dcNum) * 0.25);
              const halfP = 0.12;
              const dcLo = Number((dcNum - halfC).toFixed(6));
              const dcHi = Number((dcNum + halfC).toFixed(6));
              const dpLo = Number(Math.max(-1, dpNum - halfP).toFixed(6));
              const dpHi = Number(Math.min(1, dpNum + halfP).toFixed(6));

              const supA =
                dcHi <= 0 && dpLo >= 0 && (dcHi < 0 || dpLo > 0) ? 'supports' : dcLo > 0 || dpHi < 0 ? 'excludes' : 'undetermined';
              const supB =
                -dcLo <= 0 && -dpHi >= 0 && (-dcLo < 0 || -dpHi > 0) ? 'supports' : -dcHi > 0 || -dpLo < 0 ? 'excludes' : 'undetermined';

              contrasts.push({
                contrast_id: `ctr_synth_${track}_${scenario}_${axis}_${pc.price_case_id}_${i}_${j}`,
                comparison_scope_id: scopeId,
                comparison_family_id: familyId,
                inference_scope: 'fixed_suite',
                price_case_id: pc.price_case_id,
                cost_axis: axis,
                a_build_id: a,
                b_build_id: b,
                direction: 'a_minus_b',
                d_cost: {
                  estimate: dcNum,
                  exact_estimate: dc.toExactString(),
                  simultaneous_ci: {
                    lower: dcLo,
                    upper: dcHi,
                    confidence: 0.95,
                    method: 'simultaneous_block_bootstrap',
                    scope: 'simultaneous_pair',
                    valid: true,
                  },
                },
                d_success: {
                  estimate: dpNum,
                  exact_estimate: dp.toExactString(),
                  simultaneous_ci: {
                    lower: dpLo,
                    upper: dpHi,
                    confidence: 0.95,
                    method: 'simultaneous_block_bootstrap',
                    scope: 'simultaneous_pair',
                    valid: true,
                  },
                },
                evidence_status: 'diagnostic',
                support_a_dominates_b: supA,
                support_b_dominates_a: supB,
                family: {
                  M: (sortedEligible.length * (sortedEligible.length - 1)) / 2,
                  K: 1000,
                  alpha_split: '0.025_cost_0.025_success_bonferroni_M',
                  band_method: 'joint_block_bootstrap',
                },
                flags: ['provisional', 'synthetic_fixture'],
                local_variance_guard_ref: null,
                power_validation_ref: null,
              });
            }
          }

          for (const sp of specs) {
            const bId = buildIdByCode.get(sp.code)!;
            const coord = coordByBuild.get(bId)!;
            const isEligible = eligibleIds.includes(bId);
            const pNum = coord.p.toNumber();
            const pLo = Number(Math.max(0, pNum - 0.11).toFixed(4));
            const pHi = Number(Math.min(1, pNum + 0.11).toFixed(4));
            const cNum = coord.cost ? coord.cost.toNumber() : null;
            const cStatus: CostStatus = coord.cost === null ? 'missing' : sp.account_class === 'subscription' ? 'allocated' : 'rated';
            const cps = computeCostPerSuccess(coord.cost, coord.p);

            const mkM = (val: number | null, exact?: string | null, st = 'valid', ci?: { lo: number; hi: number }): Metric => ({
              estimate: val,
              exact_estimate: exact ?? (val !== null ? String(val) : null),
              coverage: val !== null ? 1 : 0,
              identification_bounds: val !== null ? [val, val] : [null, null],
              fixed_suite_ci: ci
                ? { lower: ci.lo, upper: ci.hi, confidence: 0.95, method: 'block_bootstrap_percentile', scope: 'fixed_suite', valid: true }
                : null,
              task_cluster_ci: null,
              status: st,
            });

            const coldRat =
              coord.cost && axis !== 'wall_seconds' && axis !== 'human_approvals'
                ? coord.cost.mul(Rational.parse(pc.cache_price === 'cold' ? 1 : sp.coldMult))
                : coord.cost;

            const nTasks = scenario === 'composite' ? 48 : 6;
            const plannedSlots = nTasks * 5;
            const slotStatusCounts: Record<CostStatus, number> = {
              rated: cStatus === 'rated' ? plannedSlots : 0,
              allocated: cStatus === 'allocated' ? plannedSlots : 0,
              bounded: 0,
              missing: cStatus === 'missing' ? plannedSlots : 0,
              conflict: 0,
            };

            const buildFlags = sp.model_is_alias && !sp.model_resolved_id ? [...scopeFlags, 'unpinned'] : [...scopeFlags];
            const pass3Est = Number(Math.max(0, pNum * (pNum >= 0.8 ? 0.88 : 0.72)).toFixed(4));

            const result: ScopeResult = {
              comparison_scope_id: scopeId,
              comparison_family_id: familyId,
              profile: 'bench-v1',
              task_set: 'frontier',
              grader_freeze_id: graderFreezeId,
              config_id: configs.find((c) => c.config_build_id === bId)!.config_id,
              config_build_id: bId,
              track,
              suite_version: '0.1.0',
              scenario,
              difficulty_filter: [...DIFFICULTIES],
              scenario_weights: WEIGHT_PRESETS.equal,
              rate_card_id: rateCardId,
              cost_policy_id: costPolicyId,
              measurement_version: measurementVersion,
              cache_policy_id: cachePolicyId,
              price_case_id: pc.price_case_id,
              n_per_month: pc.n_per_month,
              cache_price: pc.cache_price,
              cost_axis: axis,
              outcome_axis: 'success_rate',
              counts: {
                tasks: nTasks,
                task_families: scenario === 'composite' ? 4 : 1,
                repeats_by_task: { sample: 5 },
                independent_units: 5,
                quota_pools: 1,
                planned_quota_pools: 1,
                wave_count: 5,
                independent_time_blocks: 5,
                batch_window_hours: 168,
                planned_slots: plannedSlots,
                terminal_slots: plannedSlots,
                infra_executions: 1,
                contaminated_executions: 0,
                unresolved_slots: 0,
                priced_slot_fraction: cStatus === 'missing' ? 0 : 1,
                budget_eligible_slots: cStatus === 'missing' ? 0 : plannedSlots,
                budget_ineligible_slots: 0,
                budget_eligibility_unknown_slots: cStatus === 'missing' ? plannedSlots : 0,
                priced_fraction_by_terminal_state: { completed: cStatus === 'missing' ? 0 : 1 },
              },
              metrics: {
                success_rate: mkM(pNum, coord.p.toExactString(), 'valid', { lo: pLo, hi: pHi }),
                quality: mkM(Number(Math.min(1, pNum + 0.03).toFixed(3)), null, 'valid'),
                quality_given_success: mkM(pNum > 0 ? 0.91 : null, null, pNum > 0 ? 'valid' : 'missing'),
                d_score: mkM(Number(Math.min(1, pNum + 0.04).toFixed(3)), null, 'valid'),
                pass_all_by_k: { 3: mkM(pass3Est, null, 'valid') },
                cost_ref_mean_usd: mkM(
                  axis === 'cost_ref_usd' || axis === 'cost_api_list_usd'
                    ? cNum
                    : sp.costN100
                      ? Rational.parse(sp.costN100).toNumber()
                      : null,
                  axis === 'cost_ref_usd' && coord.cost ? coord.cost.toExactString() : sp.costN100,
                  cStatus,
                  cNum !== null ? { lo: Number(Math.max(0, cNum * 0.9).toFixed(6)), hi: Number((cNum * 1.1).toFixed(6)) } : undefined,
                ),
                cost_ref_cold_mean_usd: mkM(coldRat ? coldRat.toNumber() : null, coldRat?.toExactString() ?? null, cStatus),
                cost_api_list_mean_usd: mkM(
                  sp.account_class === 'subscription' ? null : cNum,
                  sp.account_class === 'subscription' ? null : (coord.cost?.toExactString() ?? null),
                  sp.account_class === 'subscription' ? 'missing' : cStatus,
                ),
                cost_api_list_cold_mean_usd: mkM(
                  sp.account_class === 'subscription' ? null : coldRat ? coldRat.toNumber() : null,
                  sp.account_class === 'subscription' ? null : (coldRat?.toExactString() ?? null),
                  sp.account_class === 'subscription' ? 'missing' : cStatus,
                ),
                cache_read_input_fraction: mkM(cStatus === 'missing' ? null : 0.18, null, cStatus === 'missing' ? 'missing' : 'valid'),
                cost_generalized_mean_usd: emptyMetric('policy_not_set'),
                cost_per_success_usd: {
                  estimate: cps.estimate,
                  exact_estimate: cps.exact?.toExactString() ?? null,
                  coverage: cps.status === 'finite' ? 1 : 0,
                  identification_bounds: cps.estimate !== null ? [cps.estimate, cps.estimate] : [null, null],
                  fixed_suite_ci: null,
                  task_cluster_ci: null,
                  status: cps.status,
                },
                cost_p50_usd: mkM(
                  cNum !== null ? Number((cNum * 0.92).toFixed(4)) : null,
                  null,
                  cNum !== null ? 'exploratory_tail' : 'missing',
                ),
                cost_p95_usd: mkM(
                  cNum !== null ? Number((cNum * 1.65).toFixed(4)) : null,
                  null,
                  cNum !== null ? 'exploratory_tail' : 'missing',
                ),
                wall_mean_seconds: mkM(sp.wallSec, String(sp.wallSec), 'valid'),
                wall_p50_seconds: mkM(Math.round(sp.wallSec * 0.9), null, 'valid'),
                wall_p95_seconds: mkM(Math.round(sp.wallSec * 1.8), null, 'exploratory_tail'),
                human_approvals_mean: mkM(sp.approvals, String(sp.approvals), 'valid'),
                human_touch_rate: mkM(0.55, '0.55', 'valid'),
                clarifications_mean: mkM(0.1, '0.1', 'valid'),
                integrity_violation_rate: mkM(0, '0', 'valid'),
                terminal_error_rates: {
                  completed: mkM(Number((1 - sp.rateLimited - sp.timeoutL4 / 4).toFixed(4))),
                  timeout: mkM(Number((sp.timeoutL4 / 4).toFixed(4))),
                  budget_exceeded: mkM(0),
                  agent_error: mkM(sp.rateLimited),
                  unresolved_question: mkM(0.02),
                },
                timeout_rate: mkM(Number((sp.timeoutL4 / 4).toFixed(4))),
                budget_ineligible_rate: mkM(0),
                budget_eligibility_unknown_rate: mkM(cStatus === 'missing' ? 1 : 0),
                contaminated_execution_rate: mkM(0, '0', 'physical_denominator'),
                infra_execution_rate: mkM(Number((1 / (plannedSlots + 1)).toFixed(4)), null, 'physical_denominator'),
                provider_incident_rate: mkM(0, '0', 'physical_denominator'),
                unresolved_slot_rate: mkM(0),
                operational_success_rate: mkM(pNum),
                operational_cost_ref_mean_usd: mkM(cNum),
                operational_elapsed_mean_seconds: mkM(sp.wallSec + 2),
              },
              inference: {
                planned_comparators: plannedIds,
                eligible_comparators: eligibleIds,
                excluded_reasons: Object.fromEntries(Object.entries(excluded).map(([k, v]) => [k, v.join(', ')])),
                analysis_status: 'valid',
                budget_eligible: cStatus === 'missing' ? null : true,
                point_frontier: isEligible ? pf.frontier_build_ids.has(bId) : null,
                confirmed_frontier: false,
                frontier_inference: isEligible ? 'insufficient_evidence' : 'insufficient_evidence',
                inference_scope: 'fixed_suite',
                frontier_bootstrap_frequency: isEligible ? (pf.frontier_build_ids.has(bId) ? 0.84 : 0.12) : null,
                bootstrap_frequency_min_required: 0.9,
                bootstrap_frequency_by_case: isEligible
                  ? Object.fromEntries(casesToEmit.map((x) => [x.price_case_id, pf.frontier_build_ids.has(bId) ? 0.84 : 0.12]))
                  : {},
                price_case_inference_ref: 'release://rel_synth_v0/price-cases',
                local_variance_guard_ref: 'guard://local_cp/K=1000',
                local_guard_K: 1000,
                power_validation_ref: null,
                power_status: 'unverified',
                provisional: true,
                flags: buildFlags,
                reference_pool_load_status_by_case: { [pc.price_case_id]: 'not_applicable' },
                reference_pool_load_evidence_ref: null,
                pool_diagnostics_ref: null,
                wave_diagnostics_ref: null,
                resampling_design: 'whole_balanced_block',
                bootstrap_seed: 20261209,
                bootstrap_draws: 10_000,
                comparisons_ref: 'release://rel_synth_v0/comparisons',
                judge_audit_ref: 'release://rel_synth_v0/disclosures',
              },
              measured_at: now,
              last_verified_at: null,
              review_due_at: sp.model_is_alias ? reviewDue30 : reviewDue90,
              drift_status: 'unverified',
            };

            const ext: ScopeExtension = {
              cost_eligibility: {
                all_slots_priced: cStatus !== 'missing',
                slot_status_counts: slotStatusCounts,
                missing_reasons: cStatus === 'missing' ? { no_usage_telemetry_and_capacity_unverified: plannedSlots } : {},
                known_cost_subtotal_usd: cNum !== null ? (cNum * plannedSlots).toFixed(4) : null,
                scope_cost_bounds: {
                  lower: cNum !== null ? (cNum * plannedSlots).toFixed(4) : null,
                  upper: cNum !== null ? (cNum * plannedSlots).toFixed(4) : null,
                },
                capacity_status:
                  sp.account_class === 'subscription' ? (cStatus === 'missing' ? 'unverified' : 'verified') : 'not_applicable',
                billing_terms: {
                  F_p_usd: sp.account_class === 'subscription' ? '20' : null,
                  period: sp.account_class === 'subscription' ? 'month' : null,
                  n_per_month: pc.n_per_month,
                  overage_rule_ref: null,
                  rate_card_id: rateCardId,
                  price_as_of: now,
                },
                cache: {
                  cache_control: sp.route === 'native' ? 'provider_managed' : 'disabled_verified',
                  batch_warm_cache: sp.route === 'native' ? 'possible' : 'none',
                  cache_read_input_fraction: result.metrics.cache_read_input_fraction,
                },
                guard: {
                  guard_mode: track === 'P' ? 'posthoc' : 'hard',
                  baseline_usd_by_difficulty: { L1: '0.50', L2: '1.00', L3: '2.50', L4: '5.00' },
                  cap_multiplier: 3,
                  calibration_status: 'calibrated',
                  exceeded_slots: 0,
                  unknown_slots: cStatus === 'missing' ? plannedSlots : 0,
                },
                judge_billing_separation: 'verified',
              },
              reliability: {
                rate_limited: mkM(sp.rateLimited),
                physical: {
                  planned_slots: plannedSlots,
                  executions: plannedSlots + 1,
                  infra_executions: 1,
                  provider_incident_executions: 0,
                  contaminated_executions: 0,
                  replacements_infra: 1,
                  replacements_contaminated: 0,
                  unresolved_slots: 0,
                  block_window_violations: 0,
                },
                experiment_spend_known_usd: cNum !== null ? (cNum * plannedSlots).toFixed(4) : null,
              },
              integrity: { violation_rate: mkM(0), flagged: 0, human_confirmed: 0, scan_coverage: 1, random_audit_coverage: 0.02 },
              time_cap: {
                timeout_rate_by_difficulty: {
                  L1: mkM(0),
                  L2: mkM(0.01),
                  L3: mkM(0.03),
                  L4: mkM(sp.timeoutL4),
                },
                time_capped: timeCapped,
                capped_difficulties: timeCapped ? ['L4'] : [],
              },
              usage_mean_tokens: {
                input_uncached: mkM(cStatus === 'missing' ? null : 48_000),
                cache_read: mkM(cStatus === 'missing' ? null : 10_000),
                cache_write: mkM(cStatus === 'missing' ? null : 2_000),
                output_nonreasoning: mkM(cStatus === 'missing' ? null : 4_200),
                reasoning: mkM(cStatus === 'missing' ? null : 1_800),
              },
              frontier_witness: {
                point_dominators: isEligible ? (pf.point_dominators[bId] ?? []) : [],
                supported_dominators: [],
              },
              reproduction_ref: null,
            };

            scopesOut.push({ result, ext });
          }
        }
      }
    }
  };

  emitTrackScopes('P', trackPSpecs, ['composite', ...SCENARIOS], ['cost_ref_usd', 'wall_seconds', 'human_approvals'], [20, 100, 300]);
  emitTrackScopes(
    'H',
    trackHSpecs,
    ['composite', 'impl', 'debug', 'refactor_review', 'legal_contract'],
    ['cost_api_list_usd', 'wall_seconds'],
    [100],
  );

  // Separate Public Anchors (NEVER mixed into frontier!)
  const anchors: AnchorResult[] = ['A', 'B', 'D', 'M'].map((code) => ({
    anchor_result_id: `anch_impl_${code}`,
    task_set: 'anchor',
    track: 'P',
    suite_version: '0.1.0',
    scenario: 'impl',
    config_build_id: buildIdByCode.get(code)!,
    anchor_sources: [{ source: 'public-anchor-adaptation-2026', published_at: '2026-10-01' }],
    counts: { tasks: 1, planned_slots: 3, terminal_slots: 3 },
    metrics: {
      success_rate: {
        estimate: code === 'D' ? 1.0 : code === 'M' ? 1.0 : 0.67,
        coverage: 1,
        identification_bounds: [0.67, 1],
        fixed_suite_ci: null,
        task_cluster_ci: null,
        status: 'anchor_diagnostic',
      },
      quality: {
        estimate: 0.88,
        coverage: 1,
        identification_bounds: [0.88, 0.88],
        fixed_suite_ci: null,
        task_cluster_ci: null,
        status: 'anchor_diagnostic',
      },
      cost_ref_mean_usd: {
        estimate: code === 'M' ? null : code === 'D' ? 0.36 : 0.18,
        coverage: code === 'M' ? 0 : 1,
        identification_bounds: [null, null],
        fixed_suite_ci: null,
        task_cluster_ci: null,
        status: code === 'M' ? 'missing' : 'rated',
      },
    },
    private_minus_anchor_success: {
      estimate: code === 'D' ? -0.05 : -0.01,
      coverage: 1,
      identification_bounds: [-0.05, -0.01],
      fixed_suite_ci: null,
      task_cluster_ci: null,
      status: 'contamination_signal_only',
    },
    frontier_fields: 'not_applicable',
    flags: ['synthetic_fixture', 'anchor_only'],
  }));

  const release: FrontierRelease = {
    schema_version: 'frontier-release/1',
    release_id: 'rel_synth_v0_example2',
    status: 'published',
    supersedes: null,
    created_at: now,
    profile: 'bench-v1',
    lineage: {
      suite_version: '0.1.0',
      relay_commit: relayCommit,
      bench_profile_version: benchProfileVersion,
      grader_freeze_id: graderFreezeId,
      measurement_version: measurementVersion,
      analysis_id: 'an_synth_v0_example2',
      batch_ids: [batchId],
      window: { start: '2026-12-03T00:00:00.000Z', end: '2026-12-10T00:00:00.000Z' },
    },
    configs,
    scope_catalog: scopeCatalog,
    scope_summaries: scopeSummaries,
    scopes: scopesOut,
    contrasts_ref: 'release://rel_synth_v0_example2/comparisons',
    contrasts,
    price_case_inference_ref: 'release://rel_synth_v0_example2/price-cases',
    anchors,
    weight_presets: WEIGHT_PRESETS,
    disclosures: {
      tasks: {
        by_scenario: {
          impl: 6,
          debug: 6,
          refactor_review: 6,
          automation: 6,
          legal_contract: 6,
          finance_audit: 6,
          regulatory_compliance: 6,
          business_ops: 6,
        },
        by_difficulty: { L1: 8, L2: 16, L3: 16, L4: 8 },
        visibility: 'private',
      },
      execution: {
        time_caps_min: DEFAULT_WALL_CLOCK_MIN,
        resources: '4 vCPU / 8 GB (synthetic Phase 1 fixture)',
        network_policy: 'default_deny_egress_whitelist',
        approval_policy_version: 'approval-policy/1',
        single_shot: true,
        window: { start: '2026-12-03T00:00:00.000Z', end: '2026-12-10T00:00:00.000Z' },
      },
      cost: {
        currency: 'USD',
        rate_card_id: rateCardId,
        cost_policy_id: costPolicyId,
        price_as_of: now,
        canonical_n: 100,
        sensitivity_n: [20, 100, 300],
        cache_policy_id: cachePolicyId,
        cost_boundary_note:
          'Synthetic Phase 1 fixture aligned with Spec §11.7 Example 2 (NOT empirical pilot data). Average reference service fee includes failures & internal retries; not a vendor invoice.',
      },
      grading: {
        grader_freeze_id: graderFreezeId,
        judge_panel_summary: 'Blind 4-family judge panel (J1-J4 fallback) with isolated judge billing pool',
        human_audit: { random: 48, mandatory: 12, decisive: 0, override_rate: 0.04 },
      },
      integrity: {
        violation_rate_by_config: Object.fromEntries(configs.map((c) => [c.config_build_id, 0])),
        contaminated_executions_by_config: Object.fromEntries(configs.map((c) => [c.config_build_id, 0])),
      },
      reliability: {
        rate_limited_share_by_config: Object.fromEntries(allSpecs.map((s) => [buildIdByCode.get(s.code)!, s.rateLimited])),
        infra_execution_rate: 0.004,
        unresolved_slots: 0,
      },
    },
    flags_glossary_ref: 'docs://flags-glossary/v1',
    privacy: { contains_private_task_content: false, whitelist_version: 'privacy-whitelist/1' },
  };

  const report = validateReleaseInvariants(release, { isV0Pilot: true });
  if (!report.passed) {
    throw new Error(`Synthetic fixture failed invariants: ${report.violations.map((v) => `${v.invariant}:${v.message}`).join('; ')}`);
  }

  return release;
}
