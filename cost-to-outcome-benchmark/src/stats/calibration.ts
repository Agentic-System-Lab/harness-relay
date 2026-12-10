/**
 * Calibration Engine implementing Spec v1.1 §5.2 (Judge Calibration) & §8.8 (Budget Baseline b_d).
 *
 * 1. Judge Calibration (Spec §5.2):
 *    - Blocking false-pass rate: one-sided 95% Clopper-Pearson upper bound <= 0.10 (requires >= 30 gold-fail).
 *    - Blocking false-fail rate: one-sided 95% Clopper-Pearson upper bound <= 0.15 (requires >= 20 gold-pass).
 *    - Non-blocking quadratic-weighted Cohen's kappa >= 0.60 and >= human_human_kappa - 0.10.
 *    - Repeat stability >= 0.90 across repeated judge runs on the same items.
 *
 * 2. Budget Baseline b_d (Spec §8.8):
 *    - Computed from `smoke`/`dev` passing trajectories ONLY (never `heldout`).
 *    - Requires >= 10 passing trajectories per registered `(billing_class, difficulty)` AND
 *      every trajectory must have non-null `cold_cost_usd`; otherwise `calibration_status = 'uncalibrated'`.
 *    - `b_d = max(b_floor_d, max_g P90(g, d))` using nearest-rank P90; `cap_usd = 3 * b_d`.
 */

import { Rational } from '../contracts/decimal.ts';
import { DIFFICULTIES, type AccountClass, type Difficulty } from '../contracts/types.ts';

// ── Exact Regularized Incomplete Beta & Clopper-Pearson Upper Bound ──────────

function logGamma(z: number): number {
  // Lanczos approximation (g = 7, n = 9) accurate to ~1e-15
  const coeffs = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zz = z - 1;
  let x = coeffs[0]!;
  for (let i = 1; i < coeffs.length; i++) {
    x += coeffs[i]! / (zz + i);
  }
  const t = zz + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x);
}

function betacf(a: number, b: number, x: number): number {
  const maxIter = 200;
  const eps = 3e-14;
  const fpmin = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpmin) d = fpmin;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= maxIter; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpmin) d = fpmin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpmin) c = fpmin;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpmin) d = fpmin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpmin) c = fpmin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < eps) break;
  }
  return h;
}

/** Regularized incomplete beta function I_x(a, b) = B(x; a, b) / B(a, b). */
export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/**
 * Exact one-sided Clopper-Pearson upper confidence bound for binomial proportion k / n
 * at confidence level `1 - alpha` (default alpha = 0.05 -> 95% one-sided upper bound).
 *
 * Uses the identity: P(Binomial(n, p) <= k) = 1 - I_p(k + 1, n - k) = alpha
 * => I_p(k + 1, n - k) = 1 - alpha.
 */
export function clopperPearsonOneSidedUpper(k: number, n: number, alpha = 0.05): number {
  if (n <= 0) return 1;
  if (k <= 0) return 1 - Math.pow(alpha, 1 / n);
  if (k >= n) return 1;
  const target = 1 - alpha;
  const a = k + 1;
  const b = n - k;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    const cdf = regularizedIncompleteBeta(mid, a, b);
    if (cdf < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

// ── Quadratic-Weighted Cohen's Kappa ─────────────────────────────────────────

export function quadraticWeightedKappa(
  ratingsA: readonly number[],
  ratingsB: readonly number[],
  minRating?: number,
  maxRating?: number,
): number {
  if (ratingsA.length !== ratingsB.length || ratingsA.length === 0) {
    return 0;
  }
  const all = [...ratingsA, ...ratingsB];
  const lo = minRating ?? Math.min(...all);
  const hi = maxRating ?? Math.max(...all);
  const k = Math.round(hi - lo) + 1;
  if (k <= 1) return 1;

  const n = ratingsA.length;
  const observed: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const histA = new Array<number>(k).fill(0);
  const histB = new Array<number>(k).fill(0);

  for (let idx = 0; idx < n; idx++) {
    const i = Math.min(k - 1, Math.max(0, Math.round(ratingsA[idx]! - lo)));
    const j = Math.min(k - 1, Math.max(0, Math.round(ratingsB[idx]! - lo)));
    observed[i]![j]! += 1;
    histA[i]! += 1;
    histB[j]! += 1;
  }

  let num = 0;
  let den = 0;
  const denomSpan = (k - 1) * (k - 1);
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      const weight = ((i - j) * (i - j)) / denomSpan;
      const expected = (histA[i]! * histB[j]!) / n;
      num += weight * observed[i]![j]!;
      den += weight * expected;
    }
  }
  if (den === 0) return num === 0 ? 1 : 0;
  return 1 - num / den;
}

// ── Judge Calibration (Spec §5.2) ────────────────────────────────────────────

export interface JudgeCalibrationSample {
  sample_id: string;
  gold_blocking: 'pass' | 'fail';
  judge_blocking: 'pass' | 'fail';
  /** Optional non-blocking ordinal score (e.g. 0..4) from human gold standard and judge. */
  gold_non_blocking_score?: number;
  judge_non_blocking_score?: number;
  /** Optional repeat run of the judge on the same sample for stability measurement. */
  repeat_judge_blocking?: 'pass' | 'fail';
  repeat_judge_non_blocking_score?: number;
}

export interface JudgeCalibrationOptions {
  human_human_kappa?: number | null;
  min_gold_fail?: number;
  min_gold_pass?: number;
  max_false_pass_ucb95?: number;
  max_false_fail_ucb95?: number;
  min_kappa?: number;
  max_kappa_gap_from_human?: number;
  min_repeat_stability?: number;
  non_blocking_min_score?: number;
  non_blocking_max_score?: number;
}

export interface JudgeCalibrationReport {
  freeze_eligible: boolean;
  gold_fail_count: number;
  false_pass_count: number;
  false_pass_rate: number | null;
  false_pass_ucb95: number | null;
  gold_pass_count: number;
  false_fail_count: number;
  false_fail_rate: number | null;
  false_fail_ucb95: number | null;
  non_blocking_sample_count: number;
  quadratic_weighted_kappa: number | null;
  human_human_kappa: number | null;
  repeat_sample_count: number;
  repeat_stability: number | null;
  failures: string[];
}

export function evaluateJudgeCalibration(
  samples: readonly JudgeCalibrationSample[],
  options: JudgeCalibrationOptions = {},
): JudgeCalibrationReport {
  const minGoldFail = options.min_gold_fail ?? 30;
  const minGoldPass = options.min_gold_pass ?? 20;
  const maxFalsePassUcb = options.max_false_pass_ucb95 ?? 0.1;
  const maxFalseFailUcb = options.max_false_fail_ucb95 ?? 0.15;
  const minKappa = options.min_kappa ?? 0.6;
  const maxKappaGap = options.max_kappa_gap_from_human ?? 0.1;
  const minRepeatStability = options.min_repeat_stability ?? 0.9;
  const humanKappa = options.human_human_kappa ?? null;

  const goldFails = samples.filter((s) => s.gold_blocking === 'fail');
  const goldPasses = samples.filter((s) => s.gold_blocking === 'pass');
  const falsePasses = goldFails.filter((s) => s.judge_blocking === 'pass').length;
  const falseFails = goldPasses.filter((s) => s.judge_blocking === 'fail').length;

  const falsePassRate = goldFails.length > 0 ? falsePasses / goldFails.length : null;
  const falsePassUcb95 = goldFails.length > 0 ? clopperPearsonOneSidedUpper(falsePasses, goldFails.length, 0.05) : null;
  const falseFailRate = goldPasses.length > 0 ? falseFails / goldPasses.length : null;
  const falseFailUcb95 = goldPasses.length > 0 ? clopperPearsonOneSidedUpper(falseFails, goldPasses.length, 0.05) : null;

  const scoredSamples = samples.filter(
    (s) => typeof s.gold_non_blocking_score === 'number' && typeof s.judge_non_blocking_score === 'number',
  );
  const kappa =
    scoredSamples.length > 0
      ? quadraticWeightedKappa(
          scoredSamples.map((s) => s.gold_non_blocking_score as number),
          scoredSamples.map((s) => s.judge_non_blocking_score as number),
          options.non_blocking_min_score,
          options.non_blocking_max_score,
        )
      : null;

  const repeatSamples = samples.filter((s) => s.repeat_judge_blocking !== undefined);
  let repeatMatches = 0;
  for (const s of repeatSamples) {
    const blockingSame = s.judge_blocking === s.repeat_judge_blocking;
    const scoreSame =
      s.repeat_judge_non_blocking_score === undefined ||
      s.judge_non_blocking_score === undefined ||
      s.judge_non_blocking_score === s.repeat_judge_non_blocking_score;
    if (blockingSame && scoreSame) repeatMatches += 1;
  }
  const repeatStability = repeatSamples.length > 0 ? repeatMatches / repeatSamples.length : null;

  const failures: string[] = [];
  if (goldFails.length < minGoldFail) {
    failures.push(`Insufficient gold-fail samples: ${goldFails.length} < ${minGoldFail}`);
  }
  if (falsePassUcb95 === null || falsePassUcb95 > maxFalsePassUcb) {
    failures.push(
      `Blocking false-pass 95% one-sided UCB ${falsePassUcb95?.toFixed(4) ?? 'null'} > ${maxFalsePassUcb} (${falsePasses}/${goldFails.length})`,
    );
  }
  if (goldPasses.length < minGoldPass) {
    failures.push(`Insufficient gold-pass samples: ${goldPasses.length} < ${minGoldPass}`);
  }
  if (falseFailUcb95 === null || falseFailUcb95 > maxFalseFailUcb) {
    failures.push(
      `Blocking false-fail 95% one-sided UCB ${falseFailUcb95?.toFixed(4) ?? 'null'} > ${maxFalseFailUcb} (${falseFails}/${goldPasses.length})`,
    );
  }
  if (kappa !== null) {
    if (kappa < minKappa) {
      failures.push(`Non-blocking quadratic-weighted kappa ${kappa.toFixed(4)} < ${minKappa}`);
    }
    if (humanKappa !== null && kappa < humanKappa - maxKappaGap) {
      failures.push(`Non-blocking kappa ${kappa.toFixed(4)} < human-human kappa (${humanKappa.toFixed(4)}) - ${maxKappaGap}`);
    }
  }
  if (repeatStability === null || repeatStability < minRepeatStability) {
    failures.push(`Repeat stability ${repeatStability?.toFixed(4) ?? 'null'} < ${minRepeatStability} (n=${repeatSamples.length})`);
  }

  return {
    freeze_eligible: failures.length === 0,
    gold_fail_count: goldFails.length,
    false_pass_count: falsePasses,
    false_pass_rate: falsePassRate,
    false_pass_ucb95: falsePassUcb95,
    gold_pass_count: goldPasses.length,
    false_fail_count: falseFails,
    false_fail_rate: falseFailRate,
    false_fail_ucb95: falseFailUcb95,
    non_blocking_sample_count: scoredSamples.length,
    quadratic_weighted_kappa: kappa,
    human_human_kappa: humanKappa,
    repeat_sample_count: repeatSamples.length,
    repeat_stability: repeatStability,
    failures,
  };
}

// ── Budget Baseline b_d Calibration (Spec §8.8) ──────────────────────────────

export interface BudgetCalibrationTrajectory {
  execution_id: string;
  split: 'smoke' | 'dev' | 'heldout';
  billing_class: AccountClass;
  difficulty: Difficulty;
  passed: boolean;
  cold_cost_usd: string | null;
}

export interface BudgetStratumSummary {
  billing_class: AccountClass;
  difficulty: Difficulty;
  passing_count: number;
  missing_cold_cost_count: number;
  p90_cold_cost_usd: string | null;
  meets_threshold: boolean;
}

export interface DifficultyBudgetBaseline {
  difficulty: Difficulty;
  b_floor_usd: string;
  max_group_p90_usd: string | null;
  b_d_usd: string | null;
  cap_usd: string | null;
}

export interface BudgetBaselineCalibrationResult {
  calibration_status: 'calibrated' | 'uncalibrated';
  min_trajectories_per_stratum: number;
  strata: BudgetStratumSummary[];
  baselines: Record<Difficulty, DifficultyBudgetBaseline>;
  reasons: string[];
}

export const DEFAULT_B_FLOOR_USD: Record<Difficulty, string> = {
  L1: '0.25',
  L2: '0.75',
  L3: '2.00',
  L4: '5.00',
};

function nearestRankP90(values: readonly Rational[]): Rational {
  const sorted = [...values].sort((a, b) => a.cmp(b));
  const idx = Math.max(0, Math.ceil(0.9 * sorted.length) - 1);
  return sorted[idx]!;
}

/**
 * Compute Spec §8.8 budget baseline `b_d` and `3 * b_d` cap from `smoke`/`dev` passing trajectories.
 * Rejects `heldout` trajectories from calibration automatically.
 */
export function calibrateBudgetBaselines(
  trajectories: readonly BudgetCalibrationTrajectory[],
  options: {
    registered_billing_classes: readonly AccountClass[];
    difficulties?: readonly Difficulty[];
    b_floor_usd?: Partial<Record<Difficulty, string>>;
    min_trajectories_per_stratum?: number;
  },
): BudgetBaselineCalibrationResult {
  const difficulties: readonly Difficulty[] = options.difficulties ?? DIFFICULTIES;
  const minCount = options.min_trajectories_per_stratum ?? 10;
  const floors: Record<Difficulty, string> = {
    L1: options.b_floor_usd?.L1 ?? DEFAULT_B_FLOOR_USD.L1,
    L2: options.b_floor_usd?.L2 ?? DEFAULT_B_FLOOR_USD.L2,
    L3: options.b_floor_usd?.L3 ?? DEFAULT_B_FLOOR_USD.L3,
    L4: options.b_floor_usd?.L4 ?? DEFAULT_B_FLOOR_USD.L4,
  };

  // Spec §8.8: ONLY smoke/dev passing trajectories may calibrate b_d
  const eligible = trajectories.filter((t) => (t.split === 'smoke' || t.split === 'dev') && t.passed);

  const strata: BudgetStratumSummary[] = [];
  const reasons: string[] = [];
  const groupP90sByDifficulty = new Map<Difficulty, Rational[]>();
  for (const d of difficulties) groupP90sByDifficulty.set(d, []);

  for (const d of difficulties) {
    for (const bc of options.registered_billing_classes) {
      const subset = eligible.filter((t) => t.difficulty === d && t.billing_class === bc);
      const missingCold = subset.filter((t) => t.cold_cost_usd === null).length;
      const validCosts = subset.filter((t) => t.cold_cost_usd !== null).map((t) => Rational.parse(t.cold_cost_usd as string));
      const meets = subset.length >= minCount && missingCold === 0;
      const p90 = validCosts.length > 0 && missingCold === 0 ? nearestRankP90(validCosts) : null;

      if (subset.length < minCount) {
        reasons.push(`Stratum (${bc}, ${d}) has ${subset.length} passing smoke/dev trajectories (< ${minCount})`);
      }
      if (missingCold > 0) {
        reasons.push(`Stratum (${bc}, ${d}) has ${missingCold} passing trajectories with null cold_cost_usd`);
      }
      if (p90) {
        groupP90sByDifficulty.get(d)!.push(p90);
      }

      strata.push({
        billing_class: bc,
        difficulty: d,
        passing_count: subset.length,
        missing_cold_cost_count: missingCold,
        p90_cold_cost_usd: p90 ? p90.toDecimalString(6) : null,
        meets_threshold: meets,
      });
    }
  }

  const calibrated = reasons.length === 0 && options.registered_billing_classes.length > 0;
  if (options.registered_billing_classes.length === 0) {
    reasons.push('No registered billing classes provided');
  }

  const baselines = {} as Record<Difficulty, DifficultyBudgetBaseline>;
  for (const d of DIFFICULTIES) {
    const floorRat = Rational.parse(floors[d]);
    const p90s = groupP90sByDifficulty.get(d) ?? [];
    const maxP90 = p90s.length > 0 ? p90s.reduce((acc, cur) => (cur.cmp(acc) > 0 ? cur : acc)) : null;
    if (calibrated && difficulties.includes(d) && maxP90) {
      const bD = maxP90.cmp(floorRat) >= 0 ? maxP90 : floorRat;
      const cap = bD.mul(Rational.fromFraction(3));
      baselines[d] = {
        difficulty: d,
        b_floor_usd: floors[d],
        max_group_p90_usd: maxP90.toDecimalString(6),
        b_d_usd: bD.toDecimalString(6),
        cap_usd: cap.toDecimalString(6),
      };
    } else {
      baselines[d] = {
        difficulty: d,
        b_floor_usd: floors[d],
        max_group_p90_usd: maxP90 ? maxP90.toDecimalString(6) : null,
        b_d_usd: null,
        cap_usd: null,
      };
    }
  }

  return {
    calibration_status: calibrated ? 'calibrated' : 'uncalibrated',
    min_trajectories_per_stratum: minCount,
    strata,
    baselines,
    reasons,
  };
}
