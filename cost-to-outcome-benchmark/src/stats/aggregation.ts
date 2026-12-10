/**
 * Hierarchical Aggregation, Weighted Quantiles, pass^k, CPS, and Analysis Completeness Gate
 * per Spec v1.1 §8.5, §9.1–9.2, §11.1.
 */

import { Rational } from '../contracts/decimal.ts';
import {
  SCENARIOS,
  type Difficulty,
  type LogicalSlotResult,
  type Metric,
  type ScenarioId,
  type ScenarioOrComposite,
  type SlotManifestEntry,
  type TerminalState,
} from '../contracts/types.ts';

export function emptyMetric(status = 'missing'): Metric {
  return {
    estimate: null,
    exact_estimate: null,
    coverage: 0,
    identification_bounds: [null, null],
    fixed_suite_ci: null,
    task_cluster_ci: null,
    status,
  };
}

export function normalizeScenarioWeights(weights: Partial<Record<ScenarioId, number>>): Record<ScenarioId, number> | null {
  const raw: Record<ScenarioId, number> = {
    impl: 0,
    debug: 0,
    refactor_review: 0,
    automation: 0,
    legal_contract: 0,
    finance_audit: 0,
    regulatory_compliance: 0,
    business_ops: 0,
  };
  let sum = 0;
  for (const s of SCENARIOS) {
    const v = weights[s] ?? 0;
    if (!Number.isFinite(v) || v < 0) return null;
    raw[s] = v;
    sum += v;
  }
  if (sum <= 0) return null;
  const norm = { ...raw };
  for (const s of SCENARIOS) {
    norm[s] = raw[s] / sum;
  }
  return norm;
}

/**
 * Analysis Completeness Gate (Spec §8.5 Review #18):
 * Verifies that every pre-scheduled slot in the frozen manifest for this scope is present.
 * Deleting ANY failed/unpriced/unresolved slot to recover pricing or boost success marks
 * the ENTIRE scope `analysis_invalid` (no official frontier allowed).
 */
export function checkAnalysisCompleteness(params: {
  manifest: readonly SlotManifestEntry[];
  slot_results: readonly LogicalSlotResult[];
  scenario: ScenarioOrComposite;
  difficulty_filter: readonly Difficulty[];
  scenario_weights: Record<ScenarioId, number>;
}): { status: 'valid' | 'analysis_invalid'; missing_slot_ids: string[]; extra_slot_ids: string[] } {
  const diffSet = new Set(params.difficulty_filter);
  const relevantScenarios =
    params.scenario === 'composite'
      ? new Set(SCENARIOS.filter((s) => (params.scenario_weights[s] ?? 0) > 0))
      : new Set<ScenarioId>([params.scenario]);

  const expected = new Set(
    params.manifest.filter((m) => relevantScenarios.has(m.scenario) && diffSet.has(m.difficulty)).map((m) => m.slot_id),
  );
  const observed = new Set(
    params.slot_results.filter((s) => relevantScenarios.has(s.scenario) && diffSet.has(s.difficulty)).map((s) => s.slot_id),
  );

  const missing: string[] = [];
  for (const id of expected) {
    if (!observed.has(id)) missing.push(id);
  }
  const extra: string[] = [];
  for (const id of observed) {
    if (!expected.has(id)) extra.push(id);
  }

  return {
    status: missing.length === 0 && extra.length === 0 ? 'valid' : 'analysis_invalid',
    missing_slot_ids: missing,
    extra_slot_ids: extra,
  };
}

export interface WeightedSlotItem {
  slot: LogicalSlotResult;
  weight: Rational;
}

/**
 * Compute per-slot weights `omega_{tj} = w_s / (m_s * r_t)` (Spec §11.1).
 * Returns `missingScenarios` if any positive-weight scenario has zero tasks (never silently redistributes weights!).
 */
export function computeSlotWeights(params: {
  slots: readonly LogicalSlotResult[];
  scenario: ScenarioOrComposite;
  scenario_weights: Record<ScenarioId, number>;
}): { items: WeightedSlotItem[]; missing_scenarios: ScenarioId[] } {
  const activeScenarios: ScenarioId[] =
    params.scenario === 'composite' ? SCENARIOS.filter((s) => (params.scenario_weights[s] ?? 0) > 0) : [params.scenario];

  const byScenario = new Map<ScenarioId, LogicalSlotResult[]>();
  for (const s of activeScenarios) byScenario.set(s, []);
  for (const slot of params.slots) {
    if (byScenario.has(slot.scenario)) {
      byScenario.get(slot.scenario)!.push(slot);
    }
  }

  const missingScenarios: ScenarioId[] = [];
  const items: WeightedSlotItem[] = [];

  for (const s of activeScenarios) {
    const sSlots = byScenario.get(s) ?? [];
    if (sSlots.length === 0) {
      missingScenarios.push(s);
      continue;
    }
    const wS = params.scenario === 'composite' ? Rational.parse(params.scenario_weights[s]) : Rational.ONE;
    const byTask = new Map<string, LogicalSlotResult[]>();
    for (const slot of sSlots) {
      const list = byTask.get(slot.task_id) ?? [];
      list.push(slot);
      byTask.set(slot.task_id, list);
    }
    const mS = Rational.fromFraction(byTask.size);
    for (const taskSlots of byTask.values()) {
      const rT = Rational.fromFraction(taskSlots.length);
      const omega = wS.div(mS.mul(rT));
      for (const slot of taskSlots) {
        items.push({ slot, weight: omega });
      }
    }
  }

  return { items, missing_scenarios: missingScenarios };
}

/**
 * Exact weighted mean for bounded [min, max] or arbitrary metrics.
 * Missing values NEVER become 0; if any positive-weight scenario or slot is missing,
 * estimate is null and identification_bounds are computed when domain bounds exist.
 */
export function weightedMeanExact(
  items: readonly WeightedSlotItem[],
  missingScenarios: readonly ScenarioId[],
  extractor: (slot: LogicalSlotResult) => Rational | null,
  domainBounds?: [number, number],
): { exact: Rational | null; coverage: number; bounds: [number | null, number | null] } {
  if (items.length === 0 || missingScenarios.length > 0) {
    return {
      exact: null,
      coverage: 0,
      bounds: domainBounds ? [domainBounds[0], domainBounds[1]] : [null, null],
    };
  }

  let totalWeight = Rational.ZERO;
  let coveredWeight = Rational.ZERO;
  let weightedSum = Rational.ZERO;
  let allPresent = true;

  for (const { slot, weight } of items) {
    totalWeight = totalWeight.add(weight);
    const val = extractor(slot);
    if (val === null) {
      allPresent = false;
    } else {
      coveredWeight = coveredWeight.add(weight);
      weightedSum = weightedSum.add(weight.mul(val));
    }
  }

  const coverage = totalWeight.isPositive() ? coveredWeight.div(totalWeight).toNumber() : 0;
  if (allPresent && totalWeight.isPositive()) {
    const exact = weightedSum.div(totalWeight);
    const num = exact.toNumber();
    return { exact, coverage: 1, bounds: [num, num] };
  }

  if (domainBounds && totalWeight.isPositive()) {
    const missingWeight = totalWeight.sub(coveredWeight);
    const lo = weightedSum
      .add(missingWeight.mul(Rational.parse(domainBounds[0])))
      .div(totalWeight)
      .toNumber();
    const hi = weightedSum
      .add(missingWeight.mul(Rational.parse(domainBounds[1])))
      .div(totalWeight)
      .toNumber();
    return { exact: null, coverage, bounds: [lo, hi] };
  }

  return { exact: null, coverage, bounds: [null, null] };
}

/**
 * Weighted empirical CDF quantile `inf { x : F_hat(x) >= u }` (Spec §11.1 — NEVER averages per-task P95!).
 */
export function weightedQuantile(
  items: readonly WeightedSlotItem[],
  extractor: (slot: LogicalSlotResult) => number | null,
  u: number,
): { value: number | null; coverage: number } {
  if (items.length === 0) return { value: null, coverage: 0 };
  const pairs: Array<{ x: number; w: number }> = [];
  let totalW = 0;
  let covW = 0;
  for (const { slot, weight } of items) {
    const w = weight.toNumber();
    totalW += w;
    const x = extractor(slot);
    if (x !== null && Number.isFinite(x)) {
      covW += w;
      pairs.push({ x, w });
    }
  }
  const coverage = totalW > 0 ? covW / totalW : 0;
  if (coverage < 1 || pairs.length === 0) {
    return { value: null, coverage };
  }
  pairs.sort((a, b) => a.x - b.x);
  let cum = 0;
  for (const p of pairs) {
    cum += p.w / totalW;
    if (cum >= u - 1e-12) return { value: p.x, coverage: 1 };
  }
  return { value: pairs[pairs.length - 1].x, coverage: 1 };
}

/**
 * Non-overlapping pre-scheduled pass^k (`R^(k)`, Spec §9.2).
 * Groups each task's slots by pre-scheduled `trial_index` into disjoint k-tuples;
 * NEVER computes p^k and NEVER cherry-picks successful subsets.
 */
export function computePassAllK(params: {
  slots: readonly LogicalSlotResult[];
  scenario: ScenarioOrComposite;
  scenario_weights: Record<ScenarioId, number>;
  k: number;
}): { exact: Rational | null; coverage: number; complete_groups: number } {
  const activeScenarios: ScenarioId[] =
    params.scenario === 'composite' ? SCENARIOS.filter((s) => (params.scenario_weights[s] ?? 0) > 0) : [params.scenario];

  let compositeSum = Rational.ZERO;
  let totalCompleteGroups = 0;
  let totalExpectedTasks = 0;
  let coveredTasks = 0;

  for (const s of activeScenarios) {
    const sSlots = params.slots.filter((sl) => sl.scenario === s);
    if (sSlots.length === 0) return { exact: null, coverage: 0, complete_groups: 0 };
    const byTask = new Map<string, LogicalSlotResult[]>();
    for (const sl of sSlots) {
      const list = byTask.get(sl.task_id) ?? [];
      list.push(sl);
      byTask.set(sl.task_id, list);
    }

    let scenSum = Rational.ZERO;
    let scenComplete = true;
    for (const tSlots of byTask.values()) {
      totalExpectedTasks++;
      const ordered = [...tSlots].sort((a, b) => a.trial_index - b.trial_index);
      const gT = Math.floor(ordered.length / params.k);
      if (gT < 1) {
        scenComplete = false;
        continue;
      }
      let taskAllGroupsComplete = true;
      let passedGroups = 0;
      for (let g = 0; g < gT; g++) {
        const tuple = ordered.slice(g * params.k, (g + 1) * params.k);
        if (tuple.some((sl) => sl.unresolved || sl.success === null)) {
          taskAllGroupsComplete = false;
          break;
        }
        totalCompleteGroups++;
        if (tuple.every((sl) => sl.success === true)) {
          passedGroups++;
        }
      }
      if (!taskAllGroupsComplete) {
        scenComplete = false;
      } else {
        coveredTasks++;
        scenSum = scenSum.add(Rational.fromFraction(passedGroups, gT));
      }
    }

    if (!scenComplete) {
      return {
        exact: null,
        coverage: totalExpectedTasks > 0 ? coveredTasks / totalExpectedTasks : 0,
        complete_groups: totalCompleteGroups,
      };
    }

    const scenMean = scenSum.div(Rational.fromFraction(byTask.size));
    const wS = params.scenario === 'composite' ? Rational.parse(params.scenario_weights[s]) : Rational.ONE;
    compositeSum = compositeSum.add(wS.mul(scenMean));
  }

  return {
    exact: compositeSum,
    coverage: totalExpectedTasks > 0 ? coveredTasks / totalExpectedTasks : 0,
    complete_groups: totalCompleteGroups,
  };
}

/**
 * Expected Cost Per Success `CPS = C_bar / p_hat` (Spec §11.1, Presentation §5.1 G8).
 * Distinguishes:
 * - `finite`: p_hat > 0 and C_bar known (0/p = 0)
 * - `no_observed_success`: p_hat == 0 and C_bar > 0 -> estimate=null (NOT 0, NOT Infinity)
 * - `undefined`: p_hat == 0 and C_bar == 0 (0/0) or cost missing -> estimate=null
 */
export function computeCostPerSuccess(
  meanCost: Rational | null,
  successRate: Rational | null,
): {
  estimate: number | null;
  exact: Rational | null;
  status: 'finite' | 'no_observed_success' | 'undefined';
} {
  if (meanCost === null || successRate === null) {
    return { estimate: null, exact: null, status: 'undefined' };
  }
  if (successRate.isZero()) {
    if (meanCost.isPositive()) {
      return { estimate: null, exact: null, status: 'no_observed_success' };
    }
    return { estimate: null, exact: null, status: 'undefined' };
  }
  const cps = meanCost.div(successRate);
  return { estimate: cps.toNumber(), exact: cps, status: 'finite' };
}

/** Compute terminal state rates across all effective terminal slots. */
export function computeTerminalErrorRates(
  items: readonly WeightedSlotItem[],
  missingScenarios: readonly ScenarioId[],
): Record<TerminalState, Metric> {
  const states: TerminalState[] = ['completed', 'timeout', 'budget_exceeded', 'agent_error', 'unresolved_question'];
  const out = {} as Record<TerminalState, Metric>;
  for (const st of states) {
    const res = weightedMeanExact(
      items,
      missingScenarios,
      (slot) => (slot.unresolved ? null : slot.terminal_state === st ? Rational.ONE : Rational.ZERO),
      [0, 1],
    );
    out[st] = {
      estimate: res.exact ? res.exact.toNumber() : null,
      exact_estimate: res.exact ? res.exact.toExactString() : null,
      coverage: res.coverage,
      identification_bounds: res.bounds,
      fixed_suite_ci: null,
      task_cluster_ci: null,
      status: res.exact !== null ? 'valid' : 'missing',
    };
  }
  return out;
}
