/**
 * Cost Engine implementing Spec v1.1 §8.1–8.8 and Runner §4.3 Cost Attribution Invariants CI-1..CI-6.
 *
 * Uses exact `Rational` arithmetic throughout so no floating-point rounding ever leaks into
 * pricing, subscription allocation `F_p / N`, identification bounds `[L, U]`, or budget guard checks.
 */

import { Rational, type DecimalString } from '../contracts/decimal.ts';
import { sha256Object } from '../contracts/hashing.ts';
import type {
  CachePriceMode,
  CapacityStatus,
  CostPolicy,
  CostRecord,
  CostValue,
  ExecutionRecord,
  GradeRecord,
  GuardMode,
  GuardVerdict,
  LogicalSlotResult,
  PriceCaseExecutionCost,
  RateCard,
  RateCardEntry,
  SlotManifestEntry,
  Track,
  UsageEvent,
} from '../contracts/types.ts';
import { extractNormalizedUsageEvents } from './extractors.ts';

export const COST_ENGINE_VERSION = 'cost-engine/1.0.0';

export function makePriceCaseId(nPerMonth: number, cachePrice: CachePriceMode): string {
  return `N${nPerMonth}_${cachePrice}`;
}

export function missingCost(source: string, evidenceRef: string | null = null): CostValue {
  return { value: null, lower: null, upper: null, status: 'missing', source, evidence_ref: evidenceRef };
}

export function conflictCost(source: string, evidenceRef: string | null = null): CostValue {
  return { value: null, lower: null, upper: null, status: 'conflict', source, evidence_ref: evidenceRef };
}

export function ratedCost(amount: Rational, source: string, evidenceRef: string | null = null): CostValue {
  const s = amount.toExactString();
  return { value: s, lower: s, upper: s, status: 'rated', source, evidence_ref: evidenceRef };
}

export function allocatedCost(amount: Rational, source: string, evidenceRef: string | null = null): CostValue {
  const s = amount.toExactString();
  return { value: s, lower: s, upper: s, status: 'allocated', source, evidence_ref: evidenceRef };
}

export function boundedCost(lower: Rational, upper: Rational | null, source: string, evidenceRef: string | null = null): CostValue {
  if (upper !== null && lower.eq(upper)) {
    return ratedCost(lower, source, evidenceRef);
  }
  if (upper === null) {
    // Unknown finite upper -> Spec §8.5 classifies as `missing` with known lower bound
    return {
      value: null,
      lower: lower.toExactString(),
      upper: null,
      status: 'missing',
      source,
      evidence_ref: evidenceRef,
    };
  }
  return {
    value: null,
    lower: lower.toExactString(),
    upper: upper.toExactString(),
    status: 'bounded',
    source,
    evidence_ref: evidenceRef,
  };
}

function findRateCardEntry(rateCard: RateCard, ev: UsageEvent, route: string): RateCardEntry | null {
  if (!ev.model_sku) return null;
  for (const entry of rateCard.entries) {
    const providerOk = !ev.billing_provider || entry.billing_provider === ev.billing_provider || entry.billing_provider === '*';
    const routeOk = entry.route === '*' || entry.route === route;
    const skuOk = entry.resolved_model_or_verified_sku === ev.model_sku;
    if (providerOk && routeOk && skuOk) return entry;
  }
  return null;
}

/**
 * Rate a single normalized UsageEvent using exact Rational arithmetic (Spec §8.2 & §8.2.1).
 * Handles both exact bucket pricing and conservative identification bounds `[L_e, U_e]` when
 * only totals are available (e.g. input_total=100,000 without cache read split).
 */
export function rateUsageEvent(ev: UsageEvent, rateCard: RateCard, route: string): { original: CostValue; cold: CostValue } {
  const entry = findRateCardEntry(rateCard, ev, route);
  if (!entry) {
    return {
      original: missingCost(`unmapped_sku:${ev.model_sku ?? 'null'}`, ev.evidence_ref),
      cold: missingCost(`unmapped_sku:${ev.model_sku ?? 'null'}`, ev.evidence_ref),
    };
  }

  const n = ev.normalized;
  const rI = Rational.parse(entry.bucket_rates.input_uncached);
  const rR = entry.bucket_rates.cache_read !== null ? Rational.parse(entry.bucket_rates.cache_read) : null;
  const rO = Rational.parse(entry.bucket_rates.output_nonreasoning);
  const rH = entry.bucket_rates.reasoning !== null ? Rational.parse(entry.bucket_rates.reasoning) : rO;
  const rICold = entry.bucket_rates.cold_input ? Rational.parse(entry.bucket_rates.cold_input) : rI;
  const rOCold = entry.bucket_rates.cold_output ? Rational.parse(entry.bucket_rates.cold_output) : rO;
  const rHCold =
    entry.bucket_rates.cold_reasoning !== undefined && entry.bucket_rates.cold_reasoning !== null
      ? Rational.parse(entry.bucket_rates.cold_reasoning)
      : rH;
  const fixedFee = Rational.parse(entry.fixed_fee);

  const perM = (tokens: number, rate: Rational): Rational => Rational.fromFraction(tokens, 1_000_000).mul(rate);

  // Compute input original & cold bounds
  let inOrigLow: Rational;
  let inOrigHigh: Rational | null;
  let inColdLow: Rational;
  let inColdHigh: Rational | null;

  if (n.input_uncached !== null && n.cache_read !== null) {
    let writeCost = Rational.ZERO;
    let writeTokens = 0;
    if (n.cache_write_by_class) {
      for (const [cls, count] of Object.entries(n.cache_write_by_class)) {
        if (count === 0) continue;
        const rateStr = entry.bucket_rates.cache_write_by_class[cls];
        if (!rateStr) {
          return {
            original: missingCost(`missing_cache_write_rate:${cls}`, ev.evidence_ref),
            cold: missingCost(`missing_cache_write_rate:${cls}`, ev.evidence_ref),
          };
        }
        writeCost = writeCost.add(perM(count, Rational.parse(rateStr)));
        writeTokens += count;
      }
    }
    const readCost = n.cache_read === 0 ? Rational.ZERO : rR ? perM(n.cache_read, rR) : null;
    if (readCost === null) {
      return {
        original: missingCost('missing_cache_read_rate', ev.evidence_ref),
        cold: missingCost('missing_cache_read_rate', ev.evidence_ref),
      };
    }
    const orig = perM(n.input_uncached, rI).add(readCost).add(writeCost);
    inOrigLow = orig;
    inOrigHigh = orig;

    // Cold counterfactual (Spec §8.2.1): all input tokens (I + R + sum(W_h)) billed once at r_I^cold
    const totalInput = n.input_uncached + n.cache_read + writeTokens;
    const cold = perM(totalInput, rICold);
    inColdLow = cold;
    inColdHigh = cold;
  } else if (n.input_total_known !== undefined && n.input_total_known !== null) {
    // Only total input known -> compute identification interval [L, U] over compatible buckets (Spec §8.2)
    const allowed = n.input_total_includes ?? ['input_uncached', 'cache_read'];
    const candidateRates: Rational[] = [];
    if (allowed.includes('input_uncached')) candidateRates.push(rI);
    if (allowed.includes('cache_read') && rR !== null) candidateRates.push(rR);
    if (allowed.includes('cache_write')) {
      for (const wRate of Object.values(entry.bucket_rates.cache_write_by_class)) {
        candidateRates.push(Rational.parse(wRate));
      }
    }
    if (candidateRates.length === 0) {
      return {
        original: missingCost('no_compatible_input_rates', ev.evidence_ref),
        cold: missingCost('no_compatible_input_rates', ev.evidence_ref),
      };
    }
    const minRate = candidateRates.reduce((a, b) => Rational.min(a, b));
    const maxRate = candidateRates.reduce((a, b) => Rational.max(a, b));
    inOrigLow = perM(n.input_total_known, minRate);
    inOrigHigh = perM(n.input_total_known, maxRate);
    const cold = perM(n.input_total_known, rICold);
    inColdLow = cold;
    inColdHigh = cold;
  } else {
    return {
      original: missingCost('missing_input_tokens', ev.evidence_ref),
      cold: missingCost('missing_input_tokens', ev.evidence_ref),
    };
  }

  // Compute output original & cold bounds
  let outOrigLow: Rational;
  let outOrigHigh: Rational | null;
  let outColdLow: Rational;
  let outColdHigh: Rational | null;

  if (n.output_nonreasoning !== null && n.reasoning !== null) {
    const orig = perM(n.output_nonreasoning, rO).add(perM(n.reasoning, rH));
    const cold = perM(n.output_nonreasoning, rOCold).add(perM(n.reasoning, rHCold));
    outOrigLow = orig;
    outOrigHigh = orig;
    outColdLow = cold;
    outColdHigh = cold;
  } else if (n.output_total_known !== undefined && n.output_total_known !== null) {
    const allowed = n.output_total_includes ?? ['output_nonreasoning', 'reasoning'];
    const rates: Rational[] = [];
    const coldRates: Rational[] = [];
    if (allowed.includes('output_nonreasoning')) {
      rates.push(rO);
      coldRates.push(rOCold);
    }
    if (allowed.includes('reasoning')) {
      rates.push(rH);
      coldRates.push(rHCold);
    }
    outOrigLow = perM(
      n.output_total_known,
      rates.reduce((a, b) => Rational.min(a, b)),
    );
    outOrigHigh = perM(
      n.output_total_known,
      rates.reduce((a, b) => Rational.max(a, b)),
    );
    outColdLow = perM(
      n.output_total_known,
      coldRates.reduce((a, b) => Rational.min(a, b)),
    );
    outColdHigh = perM(
      n.output_total_known,
      coldRates.reduce((a, b) => Rational.max(a, b)),
    );
  } else {
    return {
      original: missingCost('missing_output_tokens', ev.evidence_ref),
      cold: missingCost('missing_output_tokens', ev.evidence_ref),
    };
  }

  // Optional credit-based billing
  let creditCost = Rational.ZERO;
  if (n.credits_by_class) {
    for (const [cls, units] of Object.entries(n.credits_by_class)) {
      if (units === 0) continue;
      const cRate = entry.credit_rates?.[cls];
      if (!cRate) {
        return {
          original: missingCost(`missing_credit_rate:${cls}`, ev.evidence_ref),
          cold: missingCost(`missing_credit_rate:${cls}`, ev.evidence_ref),
        };
      }
      creditCost = creditCost.add(Rational.parse(units).mul(Rational.parse(cRate)));
    }
  }

  const origLow = inOrigLow.add(outOrigLow).add(fixedFee).add(creditCost);
  const origHigh = inOrigHigh && outOrigHigh ? inOrigHigh.add(outOrigHigh).add(fixedFee).add(creditCost) : null;
  const coldLow = inColdLow.add(outColdLow).add(fixedFee).add(creditCost);
  const coldHigh = inColdHigh && outColdHigh ? inColdHigh.add(outColdHigh).add(fixedFee).add(creditCost) : null;

  return {
    original: boundedCost(origLow, origHigh, `rate_card:${rateCard.rate_card_id}`, ev.evidence_ref),
    cold: boundedCost(coldLow, coldHigh, `rate_card_cold:${rateCard.rate_card_id}`, ev.evidence_ref),
  };
}

export function sumCostValues(values: readonly CostValue[], source: string): CostValue {
  if (values.length === 0) {
    return ratedCost(Rational.ZERO, source);
  }
  if (values.some((v) => v.status === 'conflict')) {
    return conflictCost(source);
  }

  let lowSum = Rational.ZERO;
  let highSum: Rational | null = Rational.ZERO;
  let anyMissing = false;
  let anyBounded = false;
  let anyAllocated = false;

  for (const v of values) {
    if (v.status === 'missing') {
      anyMissing = true;
      if (v.lower !== null) lowSum = lowSum.add(Rational.parse(v.lower));
      highSum = null;
      continue;
    }
    if (v.status === 'bounded') {
      anyBounded = true;
      lowSum = lowSum.add(v.lower !== null ? Rational.parse(v.lower) : Rational.ZERO);
      if (highSum !== null) {
        highSum = v.upper !== null ? highSum.add(Rational.parse(v.upper)) : null;
      }
      continue;
    }
    if (v.status === 'allocated') anyAllocated = true;
    const val = v.value !== null ? Rational.parse(v.value) : null;
    if (val === null) {
      anyMissing = true;
      highSum = null;
    } else {
      lowSum = lowSum.add(val);
      if (highSum !== null) highSum = highSum.add(val);
    }
  }

  if (anyMissing || highSum === null) {
    return {
      value: null,
      lower: lowSum.toExactString(),
      upper: null,
      status: 'missing',
      source,
      evidence_ref: null,
    };
  }
  if (anyBounded || !lowSum.eq(highSum)) {
    return boundedCost(lowSum, highSum, source);
  }
  return anyAllocated ? allocatedCost(lowSum, source) : ratedCost(lowSum, source);
}

export interface GeneralizedCostParams {
  wait_usd_per_hour: DecimalString;
  approval_minutes: DecimalString;
  clarification_minutes: DecimalString;
  attention_usd_per_hour: DecimalString;
}

/**
 * Optional generalized cost G_j = C_j + C^time_j + C^attention_j (Spec §8.4).
 */
export function computeGeneralizedCost(params: {
  service_cost: CostValue;
  wall_seconds: number | null;
  human_approvals: number | null;
  clarifications: number | null;
  policy: GeneralizedCostParams;
}): CostValue {
  if (
    params.service_cost.value === null ||
    params.wall_seconds === null ||
    params.human_approvals === null ||
    params.clarifications === null
  ) {
    return missingCost('generalized_missing_inputs');
  }
  const c = Rational.parse(params.service_cost.value);
  const vW = Rational.parse(params.policy.wait_usd_per_hour);
  const aMin = Rational.parse(params.policy.approval_minutes);
  const bMin = Rational.parse(params.policy.clarification_minutes);
  const vH = Rational.parse(params.policy.attention_usd_per_hour);

  const cTime = vW.mul(Rational.parse(params.wall_seconds)).div(Rational.fromFraction(3600));
  const attnMin = aMin.mul(Rational.fromFraction(params.human_approvals)).add(bMin.mul(Rational.fromFraction(params.clarifications)));
  const cAttn = vH.mul(attnMin).div(Rational.fromFraction(60));
  const g = c.add(cTime).add(cAttn);
  return allocatedCost(g, 'generalized_time_attention_model');
}

export interface ComputeCostRecordInput {
  execution: ExecutionRecord;
  track: Track;
  rate_card: RateCard;
  cost_policy: CostPolicy;
  measurement_version: string;
  gateway_events?: UsageEvent[];
  home_harvest_events?: UsageEvent[];
  gateway_confirms_complete?: boolean;
  judge_quota_pool_ids?: ReadonlySet<string>;
  judge_billing_identity_ids?: ReadonlySet<string>;
  generalized_policy?: GeneralizedCostParams;
}

/**
 * Compute immutable CostRecord for a single physical execution (Spec §8 & Runner CI-1..CI-6).
 */
export function computeExecutionCostRecord(input: ComputeCostRecordInput): CostRecord {
  const now = new Date().toISOString();
  const extracted = extractNormalizedUsageEvents({
    execution: input.execution,
    gateway_events: input.gateway_events,
    home_harvest_events: input.home_harvest_events,
    gateway_confirms_complete: input.gateway_confirms_complete,
  });

  const invariantViolations: string[] = [];

  // CI-6: Track P/H must have 0 lead/plan/model_check/decision events
  if (input.track === 'P' || input.track === 'H') {
    const forbidden = extracted.events.filter(
      (e) => e.component === 'lead' || e.component === 'plan' || e.component === 'model_check' || e.component === 'decision',
    );
    if (forbidden.length > 0) {
      invariantViolations.push(`CI-6 violated: ${forbidden.length} lead/team billing events in Track ${input.track}`);
    }
  }

  // CI-5: Judge events excluded from agent cost AND judge pool/identity must be disjoint from tested pools
  let billingSeparationStatus: 'verified' | 'conflict' = 'verified';
  const agentEvents = extracted.events.filter((e) => e.component !== 'judge');
  const testedPools = new Set<string>();
  const testedIdentities = new Set<string>();
  if (input.execution.config_build.quota_pool_id) testedPools.add(input.execution.config_build.quota_pool_id);
  for (const ev of agentEvents) {
    if (ev.quota_pool_id) testedPools.add(ev.quota_pool_id);
    if (ev.billing_identity_id) testedIdentities.add(ev.billing_identity_id);
  }
  const judgePools = new Set<string>(input.judge_quota_pool_ids ?? []);
  const judgeIdentities = new Set<string>(input.judge_billing_identity_ids ?? []);
  for (const ev of extracted.events) {
    if (ev.component === 'judge') {
      if (ev.quota_pool_id) judgePools.add(ev.quota_pool_id);
      if (ev.billing_identity_id) judgeIdentities.add(ev.billing_identity_id);
    }
  }
  for (const jp of judgePools) {
    if (testedPools.has(jp)) {
      billingSeparationStatus = 'conflict';
      invariantViolations.push(`CI-5 violated: judge quota_pool_id "${jp}" collides with tested agent pool`);
    }
  }
  for (const ji of judgeIdentities) {
    if (testedIdentities.has(ji)) {
      billingSeparationStatus = 'conflict';
      invariantViolations.push(`CI-5 violated: judge billing_identity_id "${ji}" collides with tested identity`);
    }
  }

  // Rate every agent event (CI-1: ONLY usage_events, never usage_raw)
  const ratedEvents: UsageEvent[] = agentEvents.map((ev) => {
    const r = rateUsageEvent(ev, input.rate_card, input.execution.config.model_route);
    return {
      ...ev,
      api_list_cost: r.original,
      api_list_cold_cost: r.cold,
    };
  });

  const hasConflict = extracted.source_conflicts.length > 0 || billingSeparationStatus === 'conflict' || invariantViolations.length > 0;

  let costApiList: CostValue;
  let costApiListCold: CostValue;
  if (hasConflict) {
    costApiList = conflictCost('cost_invariant_or_source_conflict');
    costApiListCold = conflictCost('cost_invariant_or_source_conflict');
  } else if (!extracted.usage_complete || ratedEvents.length === 0) {
    costApiList = missingCost('incomplete_or_missing_usage');
    costApiListCold = missingCost('incomplete_or_missing_usage');
  } else {
    costApiList = sumCostValues(
      ratedEvents.map((e) => e.api_list_cost ?? missingCost('unrated')),
      `api_list:${input.rate_card.rate_card_id}`,
    );
    costApiListCold = sumCostValues(
      ratedEvents.map((e) => e.api_list_cold_cost ?? missingCost('unrated')),
      `api_list_cold:${input.rate_card.rate_card_id}`,
    );
  }

  // Compute cache_read_input_fraction (Spec §8.2.1)
  let totalCacheRead = 0;
  let totalInputAll = 0;
  let allCacheKnown = ratedEvents.length > 0;
  for (const ev of ratedEvents) {
    const n = ev.normalized;
    if (n.input_uncached === null || n.cache_read === null) {
      allCacheKnown = false;
      break;
    }
    const writeSum = n.cache_write_by_class ? Object.values(n.cache_write_by_class).reduce((a, b) => a + b, 0) : 0;
    totalCacheRead += n.cache_read;
    totalInputAll += n.input_uncached + n.cache_read + writeSum;
  }
  const cacheReadInputFraction = allCacheKnown && totalInputAll > 0 ? totalCacheRead / totalInputAll : null;

  // Build price_cases across sensitivity_n_per_month x {original, cold} (Spec §8.3)
  const accountClass = input.execution.config_build.account_class;
  const planId = input.execution.config_build.billing_plan_id;
  const subPlan = planId ? input.cost_policy.subscription_plans[planId] : undefined;

  const nSet = Array.from(new Set([input.cost_policy.canonical_n_per_month, ...input.cost_policy.sensitivity_n_per_month])).sort(
    (a, b) => a - b,
  );

  const priceCases: PriceCaseExecutionCost[] = [];
  for (const nPerMonth of nSet) {
    for (const cachePrice of ['original', 'cold'] as const) {
      const caseId = makePriceCaseId(nPerMonth, cachePrice);
      const apiForCase = cachePrice === 'original' ? costApiList : costApiListCold;

      if (hasConflict) {
        priceCases.push({
          price_case_id: caseId,
          n_per_month: nPerMonth,
          cache_price: cachePrice,
          variable_cost: conflictCost('conflict'),
          fixed_allocation: conflictCost('conflict'),
          cost_ref: conflictCost('conflict'),
          capacity_status: accountClass === 'subscription' ? 'unverified' : 'not_applicable',
          evidence_ref: null,
        });
        continue;
      }

      if (accountClass === 'api_key' || accountClass === 'credits') {
        priceCases.push({
          price_case_id: caseId,
          n_per_month: nPerMonth,
          cache_price: cachePrice,
          variable_cost: apiForCase,
          fixed_allocation: ratedCost(Rational.ZERO, 'no_fixed_fee'),
          cost_ref: apiForCase,
          capacity_status: 'not_applicable',
          evidence_ref: null,
        });
      } else if (accountClass === 'subscription') {
        const capInfo = subPlan?.capacity_by_case[caseId];
        const capacityStatus: CapacityStatus = capInfo?.capacity_status ?? 'unverified';
        if (!subPlan || capacityStatus !== 'verified') {
          priceCases.push({
            price_case_id: caseId,
            n_per_month: nPerMonth,
            cache_price: cachePrice,
            variable_cost: missingCost('plan_capacity_unverified'),
            fixed_allocation: missingCost('plan_capacity_unverified'),
            cost_ref: missingCost('plan_capacity_unverified'),
            capacity_status: 'unverified',
            evidence_ref: capInfo?.evidence_ref ?? null,
          });
        } else {
          const fixedAlloc = Rational.parse(subPlan.fixed_fee_usd).div(Rational.fromFraction(nPerMonth));
          const overage = capInfo?.overage_usd_per_extra_task ? Rational.parse(capInfo.overage_usd_per_extra_task) : Rational.ZERO;
          const fixedVal = allocatedCost(fixedAlloc, `subscription_alloc:${planId}:N=${nPerMonth}`, capInfo?.evidence_ref ?? null);
          const varVal = ratedCost(overage, `subscription_overage:${planId}`, capInfo?.evidence_ref ?? null);
          const totalVal = allocatedCost(
            fixedAlloc.add(overage),
            `subscription_ref:${planId}:N=${nPerMonth}:${cachePrice}`,
            capInfo?.evidence_ref ?? null,
          );
          priceCases.push({
            price_case_id: caseId,
            n_per_month: nPerMonth,
            cache_price: cachePrice,
            variable_cost: varVal,
            fixed_allocation: fixedVal,
            cost_ref: totalVal,
            capacity_status: 'verified',
            evidence_ref: capInfo?.evidence_ref ?? null,
          });
        }
      } else {
        // local: requires explicit cost policy / verifiable zero-cost tariff (Spec §8.1)
        const zeroVerified = apiForCase.status === 'rated' && apiForCase.value !== null;
        priceCases.push({
          price_case_id: caseId,
          n_per_month: nPerMonth,
          cache_price: cachePrice,
          variable_cost: zeroVerified ? apiForCase : missingCost('local_cost_policy_missing'),
          fixed_allocation: ratedCost(Rational.ZERO, 'local_no_subscription'),
          cost_ref: zeroVerified ? apiForCase : missingCost('local_cost_policy_missing'),
          capacity_status: 'not_applicable',
          evidence_ref: null,
        });
      }
    }
  }

  const canonicalCaseId = makePriceCaseId(input.cost_policy.canonical_n_per_month, 'original');
  const canonicalColdId = makePriceCaseId(input.cost_policy.canonical_n_per_month, 'cold');
  const canonicalCase = priceCases.find((c) => c.price_case_id === canonicalCaseId)!;
  const canonicalColdCase = priceCases.find((c) => c.price_case_id === canonicalColdId)!;

  // Budget Guard (Spec v1.1 §8.8 & §14 Ruling 4):
  // Track P is ALWAYS posthoc; Track H is hard (when verifiable).
  // Uses cold_resource_cost (C_list,cold) against B_d = 3 * b_d. NEVER alters success/terminal_state!
  const guardMode: GuardMode = input.track === 'P' ? 'posthoc' : input.track === 'H' ? 'hard' : 'posthoc';
  const baselineStr = input.cost_policy.budget_baseline_usd_by_difficulty[input.execution.difficulty] ?? null;
  const calibrated = input.cost_policy.budget_calibration_status === 'calibrated' && baselineStr !== null;
  const cap = calibrated ? Rational.parse(baselineStr!).mul(Rational.fromFraction(input.cost_policy.budget_cap_multiplier)) : null;

  let guardVerdict: GuardVerdict = 'unknown';
  let budgetEligible: boolean | null = null;
  let guardComparable = false;
  let excessColdUsd: DecimalString | null = null;

  if (cap !== null && costApiListCold.status !== 'conflict') {
    const low = costApiListCold.lower !== null ? Rational.parse(costApiListCold.lower) : null;
    const high = costApiListCold.upper !== null ? Rational.parse(costApiListCold.upper) : null;
    if (low !== null && low.gt(cap)) {
      guardVerdict = 'exceeded';
      budgetEligible = false;
      guardComparable = true;
      excessColdUsd = low.sub(cap).toExactString();
    } else if (high !== null && high.lte(cap)) {
      guardVerdict = 'within';
      budgetEligible = true;
      guardComparable = true;
    } else {
      guardVerdict = 'unknown';
      budgetEligible = null;
      guardComparable = false;
    }
  }

  const wallSeconds = input.execution.timing.wall_ms_external / 1000;
  const humanApprovals = input.execution.process.approvals.human_required;
  const generalizedCost = input.generalized_policy
    ? computeGeneralizedCost({
        service_cost: canonicalCase.cost_ref,
        wall_seconds: wallSeconds,
        human_approvals: humanApprovals,
        clarifications: input.execution.process.clarifications,
        policy: input.generalized_policy,
      })
    : missingCost('generalized_policy_not_set');

  const cacheControl = input.execution.runner.cache_control_applied.verified
    ? ('disabled_verified' as const)
    : input.execution.config.model_route === 'native'
      ? ('provider_managed' as const)
      : ('unknown' as const);

  const batchWarmCache = ratedEvents.some((e) => e.batch_warm_cache === 'confirmed')
    ? ('confirmed' as const)
    : ratedEvents.some((e) => e.batch_warm_cache === 'possible')
      ? ('possible' as const)
      : ratedEvents.length > 0 && allCacheKnown && totalCacheRead === 0
        ? ('none' as const)
        : ('unknown' as const);

  const payload = {
    execution_id: input.execution.execution_id,
    measurement_version: input.measurement_version,
    rate_card_id: input.rate_card.rate_card_id,
    cost_policy_id: input.cost_policy.cost_policy_id,
    cache_policy_id: input.cost_policy.cache_policy_id,
    extractor_versions: extracted.extractor_versions,
    source_conflicts: extracted.source_conflicts,
    usage_events: ratedEvents,
    cache_control: cacheControl,
    cache_control_evidence_ref: null,
    cache_read_input_fraction: cacheReadInputFraction,
    batch_warm_cache: batchWarmCache,
    canonical_n_per_month: input.cost_policy.canonical_n_per_month,
    sensitivity_n_per_month: input.cost_policy.sensitivity_n_per_month,
    price_case_id: canonicalCaseId,
    billing_separation_status: billingSeparationStatus,
    billing_separation_evidence_ref: null,
    cost_api_list_usd: costApiList,
    cost_api_list_cold_usd: costApiListCold,
    cost_ref_cold_usd: canonicalColdCase.cost_ref,
    cost_ref_variable_usd: canonicalCase.variable_cost,
    cost_ref_fixed_allocation_usd: canonicalCase.fixed_allocation,
    cost_ref_usd: canonicalCase.cost_ref,
    cash_observed_usd: missingCost('no_provider_invoice_telemetry'),
    wall_seconds: wallSeconds,
    human_approvals: humanApprovals,
    cost_generalized_usd: generalizedCost,
    plan_capacity_status: canonicalCase.capacity_status,
    price_cases: priceCases,
    budget_guard: {
      calibration_ref: calibrated ? `cost_policy:${input.cost_policy.cost_policy_id}` : null,
      baseline_usd: baselineStr,
      cap_usd: cap ? cap.toExactString() : null,
      guard_mode: guardMode,
      guard_comparable: guardComparable,
      guard_verdict: guardVerdict,
      budget_eligible: budgetEligible,
      cold_resource_cost: costApiListCold,
      excess_cold_usd: excessColdUsd,
      terminated_by_cap: input.execution.terminal_state === 'budget_exceeded',
    },
    invariant_violations: invariantViolations,
  };

  const contentHash = sha256Object(payload);
  return {
    ...payload,
    cost_record_id: `cst_${contentHash.slice(0, 16)}`,
    content_hash: contentHash,
    created_at: now,
  };
}

/**
 * Assemble LogicalSlotResult from all physical executions of a slot (Spec §8.6, Runner CI-3 & CI-4).
 *
 * - Conditional capability metrics & costs use ONLY the terminal (`valid` or `invalid_integrity`) execution.
 * - Infra and contaminated physical execution variable costs go strictly into `infra_variable_cost_usd`
 *   and `contaminated_variable_cost_usd` and `operational_cost_ref_usd`, NEVER into `conditional_cost_ref_usd`.
 * - Subscription fixed allocation is amortized ONCE per logical slot (never multiplied by retries).
 */
export function assembleLogicalSlotResult(params: {
  slot: SlotManifestEntry;
  executions: readonly ExecutionRecord[];
  gradesByExecutionId: ReadonlyMap<string, GradeRecord>;
  costsByExecutionId: ReadonlyMap<string, CostRecord>;
  grader_freeze_id: string;
  measurement_version: string;
}): LogicalSlotResult {
  const ordered = [...params.executions].sort((a, b) => a.execution_index - b.execution_index);

  // Terminal execution is the valid or invalid_integrity execution (at most one per slot)
  const terminalExec = ordered.find((e) => e.validity === 'valid' || e.validity === 'invalid_integrity') ?? null;

  const terminalGrade = terminalExec ? (params.gradesByExecutionId.get(terminalExec.execution_id) ?? null) : null;
  const terminalCost = terminalExec ? (params.costsByExecutionId.get(terminalExec.execution_id) ?? null) : null;

  const infraExecs = ordered.filter((e) => e.validity === 'infra_error');
  const providerIncidentExecs = infraExecs.filter(
    (e) => e.infra_reason === 'B_provider_status_page' || e.infra_reason === 'B_provider_cross_pool_5xx',
  );
  const contamExecs = ordered.filter((e) => e.validity === 'invalid_contaminated');

  const infraVarCosts = infraExecs.map(
    (e) => params.costsByExecutionId.get(e.execution_id)?.cost_ref_variable_usd ?? missingCost('missing_infra_cost'),
  );
  const contamVarCosts = contamExecs.map(
    (e) => params.costsByExecutionId.get(e.execution_id)?.cost_ref_variable_usd ?? missingCost('missing_contaminated_cost'),
  );

  const infraVarTotal = sumCostValues(infraVarCosts, 'infra_variable_cost');
  const contamVarTotal = sumCostValues(contamVarCosts, 'contaminated_variable_cost');

  // Operational cost = sum of ALL physical execution variable costs + 1x fixed allocation
  const allVarCosts = ordered.map(
    (e) => params.costsByExecutionId.get(e.execution_id)?.cost_ref_variable_usd ?? missingCost('missing_exec_var_cost'),
  );
  const firstFixedAlloc =
    terminalCost?.cost_ref_fixed_allocation_usd ??
    (ordered[0] ? params.costsByExecutionId.get(ordered[0].execution_id)?.cost_ref_fixed_allocation_usd : null) ??
    ratedCost(Rational.ZERO, 'no_fixed_alloc');
  const operationalCostRef = sumCostValues([...allVarCosts, firstFixedAlloc], 'operational_cost_ref');

  const gradeRevisionSet = terminalGrade ? terminalGrade.content_hash.slice(0, 16) : 'unresolved';
  const unresolved = terminalExec === null || terminalGrade === null;

  // Determine confirmed integrity violation from GradeRecord human override as well
  const confirmedViolation = terminalExec?.validity === 'invalid_integrity' || terminalGrade?.integrity.human_verdict === 'violation';
  const terminalValidity = confirmedViolation ? 'invalid_integrity' : (terminalExec?.validity ?? null);

  const priceCasesMap: Record<string, PriceCaseExecutionCost> = {};
  if (terminalCost) {
    for (const pc of terminalCost.price_cases) {
      priceCasesMap[pc.price_case_id] = pc;
    }
  }

  // Terminal token buckets for C9 (`usage_mean_tokens`)
  let usageTokensTerminal: LogicalSlotResult['usage_tokens_terminal'] = null;
  if (terminalCost && terminalCost.usage_events.length > 0) {
    const sumBucket = (getter: (ev: UsageEvent) => number | null): number | null => {
      let acc = 0;
      for (const ev of terminalCost.usage_events) {
        if (ev.component === 'judge') continue;
        const v = getter(ev);
        if (v === null) return null;
        acc += v;
      }
      return acc;
    };
    usageTokensTerminal = {
      input_uncached: sumBucket((e) => e.normalized.input_uncached),
      cache_read: sumBucket((e) => e.normalized.cache_read),
      cache_write: sumBucket((e) =>
        e.normalized.cache_write_by_class ? Object.values(e.normalized.cache_write_by_class).reduce((a, b) => a + b, 0) : 0,
      ),
      output_nonreasoning: sumBucket((e) => e.normalized.output_nonreasoning),
      reasoning: sumBucket((e) => e.normalized.reasoning),
    };
  }

  const operationalElapsedSum = ordered.length > 0 ? ordered.reduce((acc, e) => acc + e.timing.wall_ms_external / 1000, 0) : null;

  return {
    slot_id: params.slot.slot_id,
    batch_id: params.slot.batch_id,
    config_id: params.slot.config_id,
    config_build_id: params.slot.config_build_id,
    task_id: params.slot.task_id,
    task_set: params.slot.task_set,
    task_family_id: params.slot.task_family_id,
    scenario: params.slot.scenario,
    difficulty: params.slot.difficulty,
    trial_index: params.slot.trial_index,
    wave_id: params.slot.wave_id,
    inference_block_id: params.slot.inference_block_id,
    grader_freeze_id: params.grader_freeze_id,
    grade_revision_set: gradeRevisionSet,
    measurement_version: params.measurement_version,
    executions: ordered.map((e) => e.execution_id),
    terminal_execution_id: terminalExec?.execution_id ?? null,
    unresolved,
    terminal_validity: terminalValidity,
    terminal_state: terminalExec?.terminal_state ?? null,
    failure_class: terminalExec?.failure_class ?? null,
    success: unresolved ? null : terminalGrade.success,
    quality: unresolved ? null : terminalGrade.quality,
    d_score: unresolved ? null : terminalGrade.d_score,
    budget_eligible: unresolved ? null : (terminalCost?.budget_guard.budget_eligible ?? null),
    operational_success: !unresolved && terminalGrade.success === true,
    conditional_cost_ref_usd: terminalCost?.cost_ref_usd ?? missingCost('unresolved_slot'),
    conditional_cost_ref_cold_usd: terminalCost?.cost_ref_cold_usd ?? missingCost('unresolved_slot'),
    conditional_cost_api_list_usd: terminalCost?.cost_api_list_usd ?? missingCost('unresolved_slot'),
    conditional_cost_api_list_cold_usd: terminalCost?.cost_api_list_cold_usd ?? missingCost('unresolved_slot'),
    operational_cost_ref_usd: operationalCostRef,
    infra_variable_cost_usd: infraVarTotal,
    contaminated_variable_cost_usd: contamVarTotal,
    infra_executions: infraExecs.length,
    provider_incident_executions: providerIncidentExecs.length,
    contaminated_executions: contamExecs.length,
    replacements_infra: ordered.filter((e, idx) => idx > 0 && ordered[idx - 1].validity === 'infra_error').length,
    replacements_contaminated: ordered.filter((e, idx) => idx > 0 && ordered[idx - 1].validity === 'invalid_contaminated').length,
    block_window_violated: ordered.some((e) => e.runner.schedule_block.violated),
    price_cases: priceCasesMap,
    conditional_wall_seconds: terminalExec ? terminalExec.timing.wall_ms_external / 1000 : null,
    operational_elapsed_seconds: operationalElapsedSum,
    operational_elapsed_source: operationalElapsedSum !== null ? 'sum_executions' : 'missing',
    human_approvals: terminalExec ? terminalExec.process.approvals.human_required : null,
    clarifications: terminalExec ? terminalExec.process.clarifications : null,
    usage_tokens_terminal: usageTokensTerminal,
    cache_read_input_fraction: terminalCost?.cache_read_input_fraction ?? null,
  };
}
