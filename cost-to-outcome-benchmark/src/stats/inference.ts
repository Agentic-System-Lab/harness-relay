/**
 * Statistical Inference Engine (Spec v1.1 §10.4, §11.2–11.6).
 *
 * Implements:
 * - Exact Clopper-Pearson boundary bounds for all-pass / all-fail layers (`alpha_loc = 0.005 / K`)
 *   and closed-form `K = sum((A + choose(A,2)) * L * (1 + J) * D)` (Spec §11.3D, §11.7 Ex 3).
 * - Joint block bootstrap (same resampling indices across success, cost, and all price cases).
 * - Simultaneous nominal 95% pair contrasts (`A - B`) with exact direction reversal (`B - A`).
 * - Single-case dominance support (`supports | excludes | undetermined | not_comparable`) and
 *   joint original+cold dominance inference (`supported_dominated | supported_nondominated |
 *   uncertain | insufficient_evidence | singleton`).
 * - Difficulty-scoped `time_capped` check (`timeout_rate > 10%`, Spec §2.2).
 * - Matched reproduction drift check (±10pp success / ±20% cost, Spec §11.6).
 */

import { Rational } from '../contracts/decimal.ts';
import { createSeededRng, sha256Object } from '../contracts/hashing.ts';
import {
  DIFFICULTIES,
  SCENARIOS,
  type CI,
  type CostAxis,
  type Difficulty,
  type DominanceSupport,
  type DriftStatus,
  type FrontierInference,
  type InferenceScope,
  type LogicalSlotResult,
  type PairContrast,
  type ScenarioId,
  type ScenarioOrComposite,
} from '../contracts/types.ts';
import { computeSlotWeights, weightedMeanExact } from './aggregation.ts';
import { computePointFrontier, type FrontierCandidate } from './frontier.ts';

/**
 * Standard normal inverse CDF (Acklam's rational approximation, accuracy < 1.15e-9).
 */
export function normalInvCdf(p: number): number {
  if (p <= 0 || p >= 1) throw new Error(`normalInvCdf requires 0 < p < 1, got ${p}`);
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -((((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1));
}

/**
 * Closed-form local guard K count (Spec v1.1 §11.3D & Appendix A `local_guard_plan`).
 */
export function computeLocalGuardK(scopes: ReadonlyArray<{ A: number; L: number; J: number; D: number }>): {
  K: number;
  alpha_loc: number;
} {
  let K = 0;
  for (const s of scopes) {
    K += (s.A + (s.A * (s.A - 1)) / 2) * s.L * (1 + s.J) * s.D;
  }
  const alphaLoc = K > 0 ? 0.005 / K : 0.005;
  return { K, alpha_loc: alphaLoc };
}

/**
 * Exact Clopper-Pearson boundary bounds for degenerate binomial layers (x = 0 or x = n)
 * plus local variance guard `v_guard = max_{p in [lo, hi]} p(1-p) / n` (Spec §11.3D & §11.7 Ex 3).
 */
export function clopperPearsonBoundaryGuard(x: number, n: number, alpha: number): { lower: number; upper: number; v_guard: number } {
  if (n <= 0) return { lower: 0, upper: 1, v_guard: 0.25 };
  let lower: number;
  let upper: number;
  if (x === 0) {
    lower = 0;
    upper = 1 - Math.pow(alpha / 2, 1 / n);
  } else if (x === n) {
    lower = Math.pow(alpha / 2, 1 / n);
    upper = 1;
  } else {
    // Non-degenerate binomial: normal approx fallback for diagnostics
    const p = x / n;
    const z = normalInvCdf(1 - alpha / 2);
    const se = Math.sqrt((p * (1 - p)) / n);
    lower = Math.max(0, p - z * se);
    upper = Math.min(1, p + z * se);
  }
  // Max p*(1-p) over [lower, upper]: 0.25 if 0.5 in [lower, upper], else max of endpoints
  const maxVar = lower <= 0.5 && upper >= 0.5 ? 0.25 : Math.max(lower * (1 - lower), upper * (1 - upper));
  return { lower, upper, v_guard: maxVar / n };
}

/**
 * One-sided 95% Clopper-Pearson upper bound for judge calibration blocking false-pass rate (Spec §5.2).
 * Example from Spec §5.2: 4/40 false passes -> upper bound ~21.4% (>10% -> fails calibration).
 */
export function oneSidedBinomialUpperBound(x: number, n: number, alpha = 0.05): number {
  if (n <= 0) return 1;
  if (x >= n) return 1;
  if (x === 0) return 1 - Math.pow(alpha, 1 / n);
  // Binary search p in (0, 1) such that P(Bin(n, p) <= x) = alpha
  let lo = x / n;
  let hi = 1;
  const binomCdf = (p: number): number => {
    let sum = 0;
    let logChoose = 0;
    for (let k = 0; k <= x; k++) {
      if (k > 0) logChoose += Math.log(n - k + 1) - Math.log(k);
      sum += Math.exp(logChoose + k * Math.log(p) + (n - k) * Math.log(1 - p));
    }
    return sum;
  };
  for (let iter = 0; iter < 60; iter++) {
    const mid = (lo + hi) / 2;
    if (binomCdf(mid) > alpha) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** Percentile helper on sorted ascending array. */
function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1))));
  return sorted[idx];
}

/**
 * Single price-case dominance check from simultaneous intervals (Spec §10.4):
 * d_C = C_a - C_b in [Lc, Uc], d_p = p_a - p_b in [Lp, Up].
 */
export function evaluateSingleCaseDominance(
  costCi: { lower: number; upper: number } | null,
  successCi: { lower: number; upper: number } | null,
  comparable: boolean,
): { a_dominates_b: DominanceSupport; b_dominates_a: DominanceSupport } {
  if (!comparable || !costCi || !successCi) {
    return { a_dominates_b: 'not_comparable', b_dominates_a: 'not_comparable' };
  }

  const checkDir = (lc: number, uc: number, lp: number, up: number): DominanceSupport => {
    if (uc <= 0 && lp >= 0 && (uc < 0 || lp > 0)) return 'supports';
    if (lc > 0 || up < 0) return 'excludes';
    return 'undetermined';
  };

  // A dominates B uses d_C(A-B), d_p(A-B)
  const aDomB = checkDir(costCi.lower, costCi.upper, successCi.lower, successCi.upper);
  // B dominates A uses d_C(B-A) = [-Uc, -Lc], d_p(B-A) = [-Up, -Lp]
  const bDomA = checkDir(-costCi.upper, -costCi.lower, -successCi.upper, -successCi.lower);

  return { a_dominates_b: aDomB, b_dominates_a: bDomA };
}

/**
 * Exact direction flip for API B-A query from stored canonical A-B PairContrast (Blueprint §3.3).
 */
export function flipPairContrastDirection(c: PairContrast): {
  a_build_id: string;
  b_build_id: string;
  d_cost: PairContrast['d_cost'];
  d_success: PairContrast['d_success'];
  support_a_dominates_b: DominanceSupport;
  support_b_dominates_a: DominanceSupport;
} {
  const flipMetric = (m: PairContrast['d_cost']): PairContrast['d_cost'] => ({
    estimate: m.estimate !== null ? -m.estimate : null,
    exact_estimate: m.exact_estimate ? Rational.parse(m.exact_estimate).neg().toExactString() : null,
    simultaneous_ci: m.simultaneous_ci
      ? {
          ...m.simultaneous_ci,
          lower: m.simultaneous_ci.upper !== null ? -m.simultaneous_ci.upper : null,
          upper: m.simultaneous_ci.lower !== null ? -m.simultaneous_ci.lower : null,
        }
      : null,
  });

  return {
    a_build_id: c.b_build_id,
    b_build_id: c.a_build_id,
    d_cost: flipMetric(c.d_cost),
    d_success: flipMetric(c.d_success),
    support_a_dominates_b: c.support_b_dominates_a,
    support_b_dominates_a: c.support_a_dominates_b,
  };
}

export interface JointBootstrapInput {
  comparison_scope_id: string;
  comparison_family_id: string;
  cost_axis: CostAxis;
  price_case_id: string;
  inference_scope: InferenceScope;
  scenario: ScenarioOrComposite;
  scenario_weights: Record<ScenarioId, number>;
  eligible_build_ids: string[];
  slots_by_build: ReadonlyMap<string, LogicalSlotResult[]>;
  cost_extractor: (slot: LogicalSlotResult) => Rational | null;
  bootstrap_draws: number;
  seed: number;
  local_guard_K: number;
  provisional: boolean;
}

export interface JointBootstrapOutput {
  marginal_success_ci: Record<string, CI>;
  marginal_cost_ci: Record<string, CI>;
  frontier_bootstrap_frequency: Record<string, number>;
  contrasts: PairContrast[];
  independent_units: number;
  ci_unreliable_builds: Set<string>;
}

/**
 * Joint block bootstrap over balanced repeat blocks (or task clusters) using identical
 * resampling indices across all builds so paired differences & frontier frequencies are
 * statistically coupled (Spec §11.3).
 */
export function runJointBlockBootstrap(input: JointBootstrapInput): JointBootstrapOutput {
  const builds = [...input.eligible_build_ids].sort();
  const M = Math.max(1, (builds.length * (builds.length - 1)) / 2);
  const alphaLoc = input.local_guard_K > 0 ? 0.005 / input.local_guard_K : 0.005;

  // Group slots into shared inference blocks (wave_id / inference_block_id for fixed_suite, task_family_id for task_cluster)
  const isStratifiedCompositeCluster = input.inference_scope === 'task_cluster' && input.scenario === 'composite';
  const activeScenarios: ScenarioId[] = isStratifiedCompositeCluster ? SCENARIOS.filter((s) => (input.scenario_weights[s] ?? 0) > 0) : [];

  const blockIdsSet = new Set<string>();
  const scenarioBlockSets = new Map<ScenarioId, Set<string>>();
  for (const s of activeScenarios) scenarioBlockSets.set(s, new Set<string>());

  for (const bId of builds) {
    for (const sl of input.slots_by_build.get(bId) ?? []) {
      const blk = input.inference_scope === 'task_cluster' ? sl.task_family_id : (sl.inference_block_id ?? `t${sl.trial_index}`);
      blockIdsSet.add(blk);
      if (isStratifiedCompositeCluster) {
        scenarioBlockSets.get(sl.scenario)?.add(blk);
      }
    }
  }
  const blockIds = Array.from(blockIdsSet).sort();
  const scenarioBlocks = new Map<ScenarioId, string[]>();
  for (const s of activeScenarios) {
    scenarioBlocks.set(s, Array.from(scenarioBlockSets.get(s) ?? []).sort());
  }
  const nBlocks = isStratifiedCompositeCluster
    ? activeScenarios.reduce((acc, s) => acc + (scenarioBlocks.get(s)?.length ?? 0), 0)
    : blockIds.length;
  const allActiveScenariosHaveBlocks =
    !isStratifiedCompositeCluster || activeScenarios.every((s) => (scenarioBlocks.get(s)?.length ?? 0) > 0);

  // Pre-compute per-build, per-block weighted mean contribution
  const blockMeans = new Map<string, Map<string, { p: number; c: number; valid: boolean }>>();
  const stratifiedBlockMeans = new Map<string, Map<ScenarioId, Map<string, { p: number; c: number; valid: boolean }>>>();
  const pointCoords = new Map<string, { p: Rational; c: Rational }>();

  for (const bId of builds) {
    const slots = input.slots_by_build.get(bId) ?? [];
    const { items, missing_scenarios } = computeSlotWeights({
      slots,
      scenario: input.scenario,
      scenario_weights: input.scenario_weights,
    });
    const pRes = weightedMeanExact(
      items,
      missing_scenarios,
      (s) => (s.success === null ? null : s.success ? Rational.ONE : Rational.ZERO),
      [0, 1],
    );
    const cRes = weightedMeanExact(items, missing_scenarios, input.cost_extractor);
    if (pRes.exact && cRes.exact) {
      pointCoords.set(bId, { p: pRes.exact, c: cRes.exact });
    }

    if (isStratifiedCompositeCluster) {
      const perScenario = new Map<ScenarioId, Map<string, { p: number; c: number; valid: boolean }>>();
      for (const s of activeScenarios) {
        const sMap = new Map<string, { p: number; c: number; valid: boolean }>();
        const sBlocks = scenarioBlocks.get(s) ?? [];
        for (const blk of sBlocks) {
          const blkSlots = slots.filter((sl) => sl.scenario === s && sl.task_family_id === blk);
          if (blkSlots.length === 0) {
            sMap.set(blk, { p: 0, c: 0, valid: false });
            continue;
          }
          const blkW = computeSlotWeights({
            slots: blkSlots,
            scenario: s,
            scenario_weights: input.scenario_weights,
          });
          const bp = weightedMeanExact(
            blkW.items,
            blkW.missing_scenarios,
            (sl) => (sl.success === null ? null : sl.success ? Rational.ONE : Rational.ZERO),
            [0, 1],
          );
          const bc = weightedMeanExact(blkW.items, blkW.missing_scenarios, input.cost_extractor);
          sMap.set(blk, {
            p: bp.exact ? bp.exact.toNumber() : 0,
            c: bc.exact ? bc.exact.toNumber() : 0,
            valid: bp.exact !== null && bc.exact !== null,
          });
        }
        perScenario.set(s, sMap);
      }
      stratifiedBlockMeans.set(bId, perScenario);
    } else {
      const perBlock = new Map<string, { p: number; c: number; valid: boolean }>();
      for (const blk of blockIds) {
        const blkSlots = slots.filter(
          (s) => (input.inference_scope === 'task_cluster' ? s.task_family_id : (s.inference_block_id ?? `t${s.trial_index}`)) === blk,
        );
        if (blkSlots.length === 0) {
          perBlock.set(blk, { p: 0, c: 0, valid: false });
          continue;
        }
        const blkW = computeSlotWeights({
          slots: blkSlots,
          scenario: input.scenario,
          scenario_weights: input.scenario_weights,
        });
        const bp = weightedMeanExact(
          blkW.items,
          blkW.missing_scenarios,
          (s) => (s.success === null ? null : s.success ? Rational.ONE : Rational.ZERO),
          [0, 1],
        );
        const bc = weightedMeanExact(blkW.items, blkW.missing_scenarios, input.cost_extractor);
        perBlock.set(blk, {
          p: bp.exact ? bp.exact.toNumber() : 0,
          c: bc.exact ? bc.exact.toNumber() : 0,
          valid: bp.exact !== null && bc.exact !== null,
        });
      }
      blockMeans.set(bId, perBlock);
    }
  }

  const B = Math.max(10, input.bootstrap_draws);
  const rng = createSeededRng(input.seed);

  const pDraws: Record<string, number[]> = Object.fromEntries(builds.map((b) => [b, []]));
  const cDraws: Record<string, number[]> = Object.fromEntries(builds.map((b) => [b, []]));
  const frontierHits: Record<string, number> = Object.fromEntries(builds.map((b) => [b, 0]));

  const pairKeys: Array<[string, string]> = [];
  for (let i = 0; i < builds.length; i++) {
    for (let j = i + 1; j < builds.length; j++) {
      pairKeys.push([builds[i], builds[j]]);
    }
  }
  const diffPDraws = new Map<string, number[]>();
  const diffCDraws = new Map<string, number[]>();
  for (const [a, b] of pairKeys) {
    diffPDraws.set(`${a}|${b}`, []);
    diffCDraws.set(`${a}|${b}`, []);
  }

  // Run B joint draws sharing resampling indices across all builds
  for (let draw = 0; draw < B; draw++) {
    const sampledBlocks: string[] = [];
    const sampledByScenario = new Map<ScenarioId, string[]>();
    if (isStratifiedCompositeCluster) {
      for (const s of activeScenarios) {
        const sBlks = scenarioBlocks.get(s) ?? [];
        const drawn: string[] = [];
        for (let k = 0; k < sBlks.length; k++) {
          const idx = Math.floor(rng() * sBlks.length);
          drawn.push(sBlks[idx]!);
        }
        sampledByScenario.set(s, drawn);
      }
    } else {
      for (let k = 0; k < nBlocks; k++) {
        const idx = Math.floor(rng() * nBlocks);
        sampledBlocks.push(blockIds[idx]);
      }
    }

    const drawCoords: FrontierCandidate[] = [];
    const drawP = new Map<string, number>();
    const drawC = new Map<string, number>();

    for (const bId of builds) {
      let meanP = 0;
      let meanC = 0;
      if (isStratifiedCompositeCluster) {
        if (allActiveScenariosHaveBlocks) {
          const perScenario = stratifiedBlockMeans.get(bId)!;
          let totalWeight = 0;
          let weightedP = 0;
          let weightedC = 0;
          let allScenariosValid = true;
          for (const s of activeScenarios) {
            const wS = input.scenario_weights[s] ?? 0;
            const sMap = perScenario.get(s)!;
            const drawn = sampledByScenario.get(s) ?? [];
            let sumP = 0;
            let sumC = 0;
            let count = 0;
            for (const blk of drawn) {
              const entry = sMap.get(blk);
              if (entry && entry.valid) {
                sumP += entry.p;
                sumC += entry.c;
                count++;
              }
            }
            if (count === 0) {
              allScenariosValid = false;
              break;
            }
            totalWeight += wS;
            weightedP += wS * (sumP / count);
            weightedC += wS * (sumC / count);
          }
          if (allScenariosValid && totalWeight > 0) {
            meanP = weightedP / totalWeight;
            meanC = weightedC / totalWeight;
          }
        }
      } else {
        const perBlock = blockMeans.get(bId)!;
        let sumP = 0;
        let sumC = 0;
        let count = 0;
        for (const blk of sampledBlocks) {
          const entry = perBlock.get(blk);
          if (entry && entry.valid) {
            sumP += entry.p;
            sumC += entry.c;
            count++;
          }
        }
        meanP = count > 0 ? sumP / count : 0;
        meanC = count > 0 ? sumC / count : 0;
      }
      pDraws[bId].push(meanP);
      cDraws[bId].push(meanC);
      drawP.set(bId, meanP);
      drawC.set(bId, meanC);
      drawCoords.push({
        config_build_id: bId,
        cost: Rational.parse(meanC.toFixed(10)),
        success_rate: Rational.parse(meanP.toFixed(10)),
      });
    }

    const pf = computePointFrontier(drawCoords);
    for (const fId of pf.frontier_build_ids) {
      frontierHits[fId]++;
    }

    for (const [a, b] of pairKeys) {
      const key = `${a}|${b}`;
      diffPDraws.get(key)!.push((drawP.get(a) ?? 0) - (drawP.get(b) ?? 0));
      diffCDraws.get(key)!.push((drawC.get(a) ?? 0) - (drawC.get(b) ?? 0));
    }
  }

  const marginalSuccessCi: Record<string, CI> = {};
  const marginalCostCi: Record<string, CI> = {};
  const frontierFreq: Record<string, number> = {};
  const ciUnreliable = new Set<string>();

  for (const bId of builds) {
    frontierFreq[bId] = frontierHits[bId] / B;
    const sortedP = [...pDraws[bId]].sort((x, y) => x - y);
    const sortedC = [...cDraws[bId]].sort((x, y) => x - y);

    let pLo = percentile(sortedP, 0.025);
    let pHi = percentile(sortedP, 0.975);
    let cLo = percentile(sortedC, 0.025);
    let cHi = percentile(sortedC, 0.975);

    const pDegenerate = Math.abs(pHi - pLo) < 1e-12;
    const cDegenerate = Math.abs(cHi - cLo) < 1e-12;
    const slots = input.slots_by_build.get(bId) ?? [];

    // Apply Clopper-Pearson local variance guard on degenerate binary success (Spec §11.3D)
    if (pDegenerate && nBlocks > 0) {
      const succCount = slots.filter((s) => s.success === true).length;
      const total = slots.length;
      const cp = clopperPearsonBoundaryGuard(succCount, total, Math.max(alphaLoc, 0.05));
      const z = normalInvCdf(0.975);
      const sdGuard = Math.sqrt(cp.v_guard);
      const est = pointCoords.get(bId)?.p.toNumber() ?? pLo;
      pLo = Math.max(0, Math.min(pLo, est - z * sdGuard));
      pHi = Math.min(1, Math.max(pHi, est + z * sdGuard));
    }

    const validCi = nBlocks >= 2 && !cDegenerate;
    if (!validCi) ciUnreliable.add(bId);

    marginalSuccessCi[bId] = {
      lower: Number(pLo.toFixed(6)),
      upper: Number(pHi.toFixed(6)),
      confidence: 0.95,
      method: pDegenerate ? 'block_bootstrap_cp_guard' : 'block_bootstrap_percentile',
      scope: input.inference_scope,
      valid: nBlocks >= 2,
    };
    marginalCostCi[bId] = {
      lower: Number(cLo.toFixed(6)),
      upper: Number(cHi.toFixed(6)),
      confidence: 0.95,
      method: 'block_bootstrap_percentile',
      scope: input.inference_scope,
      valid: validCi,
    };
  }

  // Pairwise simultaneous 95% intervals (Bonferroni alpha/M over M pairs, split evenly between cost & success)
  const simAlpha = 0.05 / (2 * M);
  const lowQ = Math.max(0.0001, simAlpha / 2);
  const highQ = Math.min(0.9999, 1 - simAlpha / 2);

  const contrasts: PairContrast[] = [];
  for (const [a, b] of pairKeys) {
    const key = `${a}|${b}`;
    const coordA = pointCoords.get(a);
    const coordB = pointCoords.get(b);
    const dCostExact = coordA && coordB ? coordA.c.sub(coordB.c) : null;
    const dSuccExact = coordA && coordB ? coordA.p.sub(coordB.p) : null;

    const sortedDC = [...(diffCDraws.get(key) ?? [])].sort((x, y) => x - y);
    const sortedDP = [...(diffPDraws.get(key) ?? [])].sort((x, y) => x - y);

    let dcLo = percentile(sortedDC, lowQ);
    let dcHi = percentile(sortedDC, highQ);
    let dpLo = percentile(sortedDP, lowQ);
    let dpHi = percentile(sortedDP, highQ);

    const dpDegenerate = Math.abs(dpHi - dpLo) < 1e-12;
    const dcDegenerate = Math.abs(dcHi - dcLo) < 1e-12;

    if (dpDegenerate && nBlocks > 0) {
      const zSim = normalInvCdf(1 - 0.02 / (2 * M));
      const cpGuard = clopperPearsonBoundaryGuard(0, Math.max(1, nBlocks), Math.max(alphaLoc, 0.001));
      const est = dSuccExact ? dSuccExact.toNumber() : 0;
      const half = zSim * Math.sqrt(2 * cpGuard.v_guard);
      dpLo = Math.max(-1, est - half);
      dpHi = Math.min(1, est + half);
    }

    const ciValid = nBlocks >= 2 && !dcDegenerate;
    const comparable = Boolean(coordA && coordB && ciValid);
    const dom = evaluateSingleCaseDominance(
      comparable ? { lower: dcLo, upper: dcHi } : null,
      comparable ? { lower: dpLo, upper: dpHi } : null,
      comparable,
    );

    const flags: string[] = [];
    if (input.provisional) flags.push('provisional');
    if (!ciValid) flags.push('ci_unreliable');

    const contrastId = `ctr_${sha256Object({
      scope: input.comparison_scope_id,
      price_case_id: input.price_case_id,
      cost_axis: input.cost_axis,
      a,
      b,
    }).slice(0, 14)}`;

    contrasts.push({
      contrast_id: contrastId,
      comparison_scope_id: input.comparison_scope_id,
      comparison_family_id: input.comparison_family_id,
      inference_scope: input.inference_scope,
      price_case_id: input.price_case_id,
      cost_axis: input.cost_axis,
      a_build_id: a,
      b_build_id: b,
      direction: 'a_minus_b',
      d_cost: {
        estimate: dCostExact ? dCostExact.toNumber() : null,
        exact_estimate: dCostExact ? dCostExact.toExactString() : null,
        simultaneous_ci: {
          lower: Number(dcLo.toFixed(6)),
          upper: Number(dcHi.toFixed(6)),
          confidence: 0.95,
          method: 'simultaneous_block_bootstrap',
          scope: 'simultaneous_pair',
          valid: ciValid,
        },
      },
      d_success: {
        estimate: dSuccExact ? dSuccExact.toNumber() : null,
        exact_estimate: dSuccExact ? dSuccExact.toExactString() : null,
        simultaneous_ci: {
          lower: Number(dpLo.toFixed(6)),
          upper: Number(dpHi.toFixed(6)),
          confidence: 0.95,
          method: dpDegenerate ? 'simultaneous_block_bootstrap_cp_guard' : 'simultaneous_block_bootstrap',
          scope: 'simultaneous_pair',
          valid: nBlocks >= 2,
        },
      },
      evidence_status: !comparable ? 'unavailable' : input.provisional ? 'diagnostic' : 'supported',
      support_a_dominates_b: dom.a_dominates_b,
      support_b_dominates_a: dom.b_dominates_a,
      family: {
        M,
        K: input.local_guard_K,
        alpha_split: '0.025_cost_0.025_success_bonferroni_M',
        band_method: 'joint_block_bootstrap',
      },
      flags,
      local_variance_guard_ref: dpDegenerate ? `guard://local_cp/K=${input.local_guard_K}` : null,
      power_validation_ref: null,
    });
  }

  return {
    marginal_success_ci: marginalSuccessCi,
    marginal_cost_ci: marginalCostCi,
    frontier_bootstrap_frequency: frontierFreq,
    contrasts,
    independent_units: nBlocks,
    ci_unreliable_builds: ciUnreliable,
  };
}

/**
 * Determine FrontierInference for each comparator across paired original + cold contrasts (Spec §10.4).
 */
export function resolveCrossCaseFrontierInference(params: {
  eligible_build_ids: string[];
  original_contrasts: readonly PairContrast[];
  cold_contrasts: readonly PairContrast[];
  sufficient_evidence: boolean;
}): {
  inference_by_build: Record<string, FrontierInference>;
  supported_dominators_by_build: Record<string, string[]>;
} {
  const builds = params.eligible_build_ids;
  const infByBuild: Record<string, FrontierInference> = {};
  const suppDomByBuild: Record<string, string[]> = {};

  if (builds.length === 1) {
    infByBuild[builds[0]] = 'singleton';
    suppDomByBuild[builds[0]] = [];
    return { inference_by_build: infByBuild, supported_dominators_by_build: suppDomByBuild };
  }

  const getSupport = (list: readonly PairContrast[], dominator: string, target: string): DominanceSupport => {
    const c = list.find(
      (x) => (x.a_build_id === dominator && x.b_build_id === target) || (x.a_build_id === target && x.b_build_id === dominator),
    );
    if (!c) return 'not_comparable';
    return c.a_build_id === dominator ? c.support_a_dominates_b : c.support_b_dominates_a;
  };

  for (const b of builds) {
    const supportedDominators: string[] = [];
    let allOthersExcluded = true;

    for (const a of builds) {
      if (a === b) continue;
      const origSup = getSupport(params.original_contrasts, a, b);
      const coldSup = getSupport(params.cold_contrasts, a, b);

      // Spec §10.4: supported_dominated requires SAME a supporting dominance in BOTH original AND cold
      if (origSup === 'supports' && coldSup === 'supports') {
        supportedDominators.push(a);
      }
      // Spec §10.4: supported_nondominated requires ALL other a excluded in BOTH original AND cold
      if (!(origSup === 'excludes' && coldSup === 'excludes')) {
        allOthersExcluded = false;
      }
    }

    suppDomByBuild[b] = supportedDominators.sort();

    if (!params.sufficient_evidence) {
      infByBuild[b] = 'insufficient_evidence';
    } else if (supportedDominators.length > 0) {
      infByBuild[b] = 'supported_dominated';
    } else if (allOthersExcluded) {
      infByBuild[b] = 'supported_nondominated';
    } else {
      infByBuild[b] = 'uncertain';
    }
  }

  return { inference_by_build: infByBuild, supported_dominators_by_build: suppDomByBuild };
}

/**
 * Evaluate difficulty-scoped `time_capped` flag (Spec §2.2 & Presentation §6.2 G3):
 * Only mark `time_capped` if ANY comparator has `timeout_rate > 10%` on a difficulty
 * included in the current scope.
 */
export function evaluateTimeCapped(
  slotsByBuild: ReadonlyMap<string, LogicalSlotResult[]>,
  difficultyFilter: readonly Difficulty[],
): { time_capped: boolean; capped_difficulties: Difficulty[]; max_timeout_by_difficulty: Partial<Record<Difficulty, number>> } {
  const capped: Difficulty[] = [];
  const maxByDiff: Partial<Record<Difficulty, number>> = {};

  for (const d of DIFFICULTIES) {
    if (!difficultyFilter.includes(d)) continue;
    let maxRate = 0;
    for (const slots of slotsByBuild.values()) {
      const dSlots = slots.filter((s) => s.difficulty === d && !s.unresolved);
      if (dSlots.length === 0) continue;
      const timeouts = dSlots.filter((s) => s.terminal_state === 'timeout').length;
      const rate = timeouts / dSlots.length;
      if (rate > maxRate) maxRate = rate;
    }
    maxByDiff[d] = maxRate;
    if (maxRate > 0.1) capped.push(d);
  }

  return {
    time_capped: capped.length > 0,
    capped_difficulties: capped,
    max_timeout_by_difficulty: maxByDiff,
  };
}

/**
 * Evaluate matched reproduction drift check (Spec §11.6):
 * Default tolerance: success ±10pp (`[-0.10, +0.10]`), cost ±20% (`[-0.20, +0.20]`).
 */
export function evaluateReproductionDrift(params: {
  diff_success_ci: { lower: number; upper: number; valid: boolean } | null;
  diff_cost_rel_ci?: { lower: number; upper: number; valid: boolean } | null;
  success_tol?: number;
  cost_rel_tol?: number;
}): DriftStatus {
  const sTol = params.success_tol ?? 0.1;
  const cTol = params.cost_rel_tol ?? 0.2;

  if (!params.diff_success_ci || !params.diff_success_ci.valid) {
    return 'unverified';
  }
  const sCi = params.diff_success_ci;
  if (sCi.lower > sTol || sCi.upper < -sTol) {
    return 'drift_detected';
  }
  const sInside = sCi.lower >= -sTol && sCi.upper <= sTol;

  if (params.diff_cost_rel_ci) {
    if (!params.diff_cost_rel_ci.valid) return 'inconclusive';
    const cCi = params.diff_cost_rel_ci;
    if (cCi.lower > cTol || cCi.upper < -cTol) {
      return 'drift_detected';
    }
    const cInside = cCi.lower >= -cTol && cCi.upper <= cTol;
    return sInside && cInside ? 'supported_reproduction' : 'inconclusive';
  }

  return sInside ? 'supported_reproduction' : 'inconclusive';
}
