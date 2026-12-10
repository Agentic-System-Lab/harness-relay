/**
 * Metering Gateway (Runner Architecture §4.2, Spec v1.1 §8.2, §8.6, §8.8).
 *
 * Responsibilities:
 * - Accepts Messages, Responses, and Chat Completions proxy requests tagged by
 *   `execution_id`, `attempt`, `component` (`member|subagent|tool|judge`), and `quota_pool_id`.
 * - Records immutable billing events (`gateway.jsonl`-equivalent in memory / CAS) including
 *   exact provider response token buckets, resolved model string, HTTP status, and rate-limit headers.
 * - Enforces Track H verifiable hard cold-cost cap B_d (pre-flight reservation + cumulative cold spend
 *   for `component in {member, subagent, tool}` only; never includes `judge` events).
 * - Enforces Judge billing pool isolation (Spec §8.6): rejects or flags conflict if judge
 *   shares any `quota_pool_id` or `billing_identity_id` with a tested agent configuration.
 */

import crypto from 'node:crypto';
import { Rational, type DecimalString } from '../contracts/decimal.ts';
import type { BillingComponent, NormalizedTokenBuckets, UsageEvent } from '../contracts/types.ts';

export interface GatewayLedgerRecord {
  event_id: string;
  execution_id: string;
  attempt: number;
  component: BillingComponent;
  protocol: 'messages' | 'responses' | 'chat_completions';
  billing_identity_id: string;
  quota_pool_id: string;
  billing_provider: string;
  model_resolved_raw: string | null;
  http_status: number;
  rate_limit_headers: Record<string, string>;
  normalized: NormalizedTokenBuckets;
  cold_cost_usd: DecimalString | null;
  cache_stripped: boolean;
  recorded_at: string;
}

export interface HardCapCheck {
  allowed: boolean;
  cumulative_cold_usd: DecimalString;
  cap_usd: DecimalString;
  reason?: string;
}

export class MeteringGateway {
  private readonly records: GatewayLedgerRecord[] = [];
  private readonly hardCaps = new Map<string, Rational>();
  private readonly coldCumulative = new Map<string, Rational>();

  setHardCap(executionId: string, capUsd: DecimalString): void {
    this.hardCaps.set(executionId, Rational.parse(capUsd));
    if (!this.coldCumulative.has(executionId)) {
      this.coldCumulative.set(executionId, Rational.ZERO);
    }
  }

  /**
   * Verifiable pre-flight hard cap check for Track H (Spec §8.8 & §14 Ruling 4):
   * Includes `maxInflightRequestColdUsd` so an in-flight request cannot cause unbounded overshoot.
   */
  checkHardCapPreflight(executionId: string, maxInflightRequestColdUsd: DecimalString): HardCapCheck {
    const cap = this.hardCaps.get(executionId);
    const cur = this.coldCumulative.get(executionId) ?? Rational.ZERO;
    if (!cap) {
      return {
        allowed: true,
        cumulative_cold_usd: cur.toDecimalString(8),
        cap_usd: 'unbounded',
      };
    }
    const worstNext = cur.add(Rational.parse(maxInflightRequestColdUsd));
    if (worstNext.gt(cap)) {
      return {
        allowed: false,
        cumulative_cold_usd: cur.toDecimalString(8),
        cap_usd: cap.toDecimalString(8),
        reason: `Hard cold budget cap ${cap.toDecimalString(6)} USD would be exceeded by in-flight upper bound ${worstNext.toDecimalString(6)} USD`,
      };
    }
    return {
      allowed: true,
      cumulative_cold_usd: cur.toDecimalString(8),
      cap_usd: cap.toDecimalString(8),
    };
  }

  recordResponse(input: Omit<GatewayLedgerRecord, 'event_id' | 'recorded_at'> & { event_id?: string }): GatewayLedgerRecord {
    const rec: GatewayLedgerRecord = {
      ...input,
      event_id: input.event_id ?? `gw_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      recorded_at: new Date().toISOString(),
    };
    this.records.push(rec);

    // Track H hard guard counts ONLY member/subagent/tool of this execution (never judge!)
    if (rec.cold_cost_usd !== null && (rec.component === 'member' || rec.component === 'subagent' || rec.component === 'tool')) {
      const prev = this.coldCumulative.get(rec.execution_id) ?? Rational.ZERO;
      this.coldCumulative.set(rec.execution_id, prev.add(Rational.parse(rec.cold_cost_usd)));
    }
    return rec;
  }

  getEventsForExecution(executionId: string): UsageEvent[] {
    return this.records
      .filter((r) => r.execution_id === executionId)
      .map((r) => ({
        event_id: r.event_id,
        attempt: r.attempt,
        component: r.component,
        billing_identity_id: r.billing_identity_id,
        quota_pool_id: r.quota_pool_id,
        billing_provider: r.billing_provider,
        model_sku: r.model_resolved_raw,
        billing_plan_id: null,
        tariff_key: 'standard',
        usage_semantics_version: `gateway-${r.protocol}/1`,
        evidence_ref: `gateway://ledger/${r.event_id}`,
        normalized: r.normalized,
        cache_evidence_ref: r.cache_stripped ? `gateway://cache-strip/${r.event_id}` : null,
        batch_warm_cache: (r.normalized.cache_read ?? 0) > 0 ? 'possible' : 'none',
      }));
  }

  /**
   * Verify Spec §8.6 Judge billing isolation: judge pool & identity must be completely
   * disjoint from all tested agent pools & identities.
   */
  verifyJudgeBillingSeparation(
    agentPoolIds: ReadonlySet<string>,
    agentIdentityIds: ReadonlySet<string>,
    judgePoolIds: ReadonlySet<string>,
    judgeIdentityIds: ReadonlySet<string>,
  ): { status: 'verified' | 'conflict'; reasons: string[] } {
    const reasons: string[] = [];
    if (judgePoolIds.size === 0 || judgeIdentityIds.size === 0) {
      reasons.push('Missing judge billing_identity_id or quota_pool_id evidence');
    }
    for (const jp of judgePoolIds) {
      if (agentPoolIds.has(jp)) {
        reasons.push(`Judge quota_pool_id "${jp}" collides with tested agent pool`);
      }
    }
    for (const ji of judgeIdentityIds) {
      if (agentIdentityIds.has(ji)) {
        reasons.push(`Judge billing_identity_id "${ji}" collides with tested agent billing identity`);
      }
    }
    return {
      status: reasons.length === 0 ? 'verified' : 'conflict',
      reasons,
    };
  }
}
