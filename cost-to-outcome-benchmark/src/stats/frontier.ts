/**
 * Exact Pareto Frontier & Budget Recommendation Engine (Spec v1.1 §10.2–10.4, Presentation §4.1–4.3).
 *
 * Non-negotiable rules:
 * - Strict Pareto dominance using unrounded Rational arithmetic (zero floating-point epsilon).
 * - Coincident points (exact same cost & exact same success rate) do NOT dominate each other;
 *   both remain on the frontier and are grouped together in `point_frontier_groups`.
 * - No convex hull, no synthetic (0, 0) origin, no interpolation claims.
 * - Verified zero-cost points participate normally and are listed in `zero_cost_build_ids`.
 * - Budget recommendation `C_a <= L`: returns ALL eligible candidates with the exact maximum
 *   success rate among affordable points (including point-dominated configs tied at max p, e.g.
 *   Spec §11.7 Example 2 / Presentation U1: B, F, and C all listed at L=0.30!).
 */

import { Rational, type DecimalString } from '../contracts/decimal.ts';

export interface FrontierCandidate {
  config_build_id: string;
  cost: Rational;
  success_rate: Rational;
  cost_is_verified_zero?: boolean;
}

/** Spec §10.2 strict Pareto dominance: C_a <= C_b && p_a >= p_b && (C_a < C_b || p_a > p_b). */
export function strictlyDominates(a: FrontierCandidate, b: FrontierCandidate): boolean {
  const costLe = a.cost.lte(b.cost);
  const pGe = a.success_rate.gte(b.success_rate);
  const strictlyBetter = a.cost.lt(b.cost) || a.success_rate.gt(b.success_rate);
  return costLe && pGe && strictlyBetter;
}

export interface PointFrontierResult {
  frontier_build_ids: Set<string>;
  /** Ordered strictly by ascending raw cost; inner arrays hold coincident exact-tie build IDs. */
  point_frontier_groups: string[][];
  /** For each candidate, all candidates that strictly dominate it by point estimate. */
  point_dominators: Record<string, string[]>;
  /** Exact verified zero-cost builds. */
  zero_cost_build_ids: string[];
}

export function computePointFrontier(candidates: readonly FrontierCandidate[]): PointFrontierResult {
  const pointDominators: Record<string, string[]> = {};
  const frontier: FrontierCandidate[] = [];
  const frontierSet = new Set<string>();
  const zeroCostIds: string[] = [];

  for (const b of candidates) {
    if (b.cost.isZero() && b.cost_is_verified_zero !== false) {
      zeroCostIds.push(b.config_build_id);
    }
    const doms: string[] = [];
    for (const a of candidates) {
      if (a.config_build_id === b.config_build_id) continue;
      if (strictlyDominates(a, b)) {
        doms.push(a.config_build_id);
      }
    }
    pointDominators[b.config_build_id] = doms.sort();
    if (doms.length === 0) {
      frontier.push(b);
      frontierSet.add(b.config_build_id);
    }
  }

  // Sort frontier points by ascending raw cost, then ascending raw success_rate, then build id
  frontier.sort((x, y) => {
    const cCmp = x.cost.cmp(y.cost);
    if (cCmp !== 0) return cCmp;
    const pCmp = x.success_rate.cmp(y.success_rate);
    if (pCmp !== 0) return pCmp;
    return x.config_build_id.localeCompare(y.config_build_id);
  });

  // Group exact coincident coordinates
  const groups: string[][] = [];
  let prev: FrontierCandidate | null = null;
  for (const item of frontier) {
    if (prev && prev.cost.eq(item.cost) && prev.success_rate.eq(item.success_rate)) {
      groups[groups.length - 1].push(item.config_build_id);
    } else {
      groups.push([item.config_build_id]);
    }
    prev = item;
  }

  return {
    frontier_build_ids: frontierSet,
    point_frontier_groups: groups,
    point_dominators: pointDominators,
    zero_cost_build_ids: zeroCostIds.sort(),
  };
}

export interface BudgetSelectionResult {
  affordable_build_ids: string[];
  winner_build_ids: string[];
  min_considered_cost_usd: DecimalString | null;
  winning_success_rate: number | null;
  winning_success_rate_exact: Rational | null;
}

/**
 * Exact budget recommendation (Spec §10.2, Presentation §4.1 & U1/U2/U14):
 * - Filter candidates with `cost <= L` using exact Rational arithmetic.
 * - Return ALL candidates achieving exact max `success_rate` (do NOT break ties by cost,
 *   display rounding, epsilon, or frontier membership!).
 */
export function selectBudgetWinners(candidates: readonly FrontierCandidate[], budgetUsd: Rational): BudgetSelectionResult {
  if (candidates.length === 0) {
    return {
      affordable_build_ids: [],
      winner_build_ids: [],
      min_considered_cost_usd: null,
      winning_success_rate: null,
      winning_success_rate_exact: null,
    };
  }

  let minCost = candidates[0].cost;
  for (const c of candidates) {
    if (c.cost.lt(minCost)) minCost = c.cost;
  }

  const affordable = candidates.filter((c) => c.cost.lte(budgetUsd));
  if (affordable.length === 0) {
    return {
      affordable_build_ids: [],
      winner_build_ids: [],
      min_considered_cost_usd: minCost.toDecimalString(8),
      winning_success_rate: null,
      winning_success_rate_exact: null,
    };
  }

  let maxP = affordable[0].success_rate;
  for (const c of affordable) {
    if (c.success_rate.gt(maxP)) maxP = c.success_rate;
  }

  const winners = affordable
    .filter((c) => c.success_rate.eq(maxP))
    .sort((a, b) => {
      const cCmp = a.cost.cmp(b.cost);
      return cCmp !== 0 ? cCmp : a.config_build_id.localeCompare(b.config_build_id);
    });

  return {
    affordable_build_ids: affordable.map((c) => c.config_build_id),
    winner_build_ids: winners.map((c) => c.config_build_id),
    min_considered_cost_usd: minCost.toDecimalString(8),
    winning_success_rate: maxP.toNumber(),
    winning_success_rate_exact: maxP,
  };
}
