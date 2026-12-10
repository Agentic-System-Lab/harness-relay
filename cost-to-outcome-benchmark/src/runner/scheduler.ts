/**
 * Quota-pool mutex scheduler, repeat_block window guard, replacement tracker,
 * and batch spend soft dispatch stop (Spec §4.2.1, §8.6, §14 Ruling 4; Runner §5.1–5.7).
 */

import { Rational, type DecimalString } from '../contracts/decimal.ts';
import type { BatchSpendStatus, SlotManifestEntry } from '../contracts/types.ts';

export const MAX_REPLACEMENTS_PER_SLOT = 2; // Shared cap across infra_error + invalid_contaminated (Spec §4.2, §8.6)

export interface ScheduledDispatch {
  slot: SlotManifestEntry;
  execution_index: number;
  is_replacement: boolean;
  block_window_violated: boolean;
  quota_pool_concurrency_at_start: number;
}

export class BatchScheduler {
  private readonly queue: Array<{ slot: SlotManifestEntry; execution_index: number; is_replacement: boolean }> = [];
  private readonly activePools = new Map<string, number>();
  private readonly replacementsUsed = new Map<string, number>();
  private readonly consecutiveRateLimits = new Map<string, number>();
  private readonly pausedPools = new Set<string>();
  private dispatchPausedReason: string | null = null;

  constructor(manifest: readonly SlotManifestEntry[]) {
    const ordered = [...manifest].sort((a, b) => a.run_order - b.run_order);
    for (const slot of ordered) {
      this.queue.push({ slot, execution_index: 1, is_replacement: false });
    }
  }

  pendingCount(): number {
    return this.queue.length;
  }

  pauseAll(reason: string): void {
    this.dispatchPausedReason = reason;
  }

  resumeAll(): void {
    this.dispatchPausedReason = null;
  }

  isPaused(): boolean {
    return this.dispatchPausedReason !== null;
  }

  pauseReason(): string | null {
    return this.dispatchPausedReason;
  }

  poolConcurrency(quotaPoolId: string): number {
    return this.activePools.get(quotaPoolId) ?? 0;
  }

  /**
   * Pick next dispatchable item respecting:
   * - Global pause / spend gate
   * - Per-quota-pool concurrency <= 1 (Spec §4.2.1)
   * - Paused pools (3 consecutive rate limits cooldown)
   * - Repeat-block segment hard window check (Runner §5.1 G2)
   */
  acquireNext(
    nowIso: string,
    spendGate: BatchSpendStatus['spend_gate'] = 'dispatch_allowed',
    allowOutOfWindowDispatch = true,
  ): ScheduledDispatch | null {
    if (this.dispatchPausedReason !== null) return null;
    if (spendGate !== 'dispatch_allowed') {
      this.dispatchPausedReason = `Batch spend gate: ${spendGate}`;
      return null;
    }

    const nowMs = Date.parse(nowIso);
    for (let i = 0; i < this.queue.length; i++) {
      const item = this.queue[i];
      const poolId = item.slot.planned_quota_pool_id;
      if (this.pausedPools.has(poolId)) continue;
      const inFlight = this.activePools.get(poolId) ?? 0;
      if (inFlight >= 1) continue; // Strict per-pool concurrency <= 1

      const winStart = Date.parse(item.slot.segment_window_start);
      const winEnd = Date.parse(item.slot.segment_window_end);
      const violated = nowMs < winStart || nowMs > winEnd;
      if (violated && !allowOutOfWindowDispatch) continue;

      this.queue.splice(i, 1);
      this.activePools.set(poolId, inFlight + 1);
      return {
        slot: item.slot,
        execution_index: item.execution_index,
        is_replacement: item.is_replacement,
        block_window_violated: violated,
        quota_pool_concurrency_at_start: inFlight + 1,
      };
    }

    return null;
  }

  releasePool(quotaPoolId: string): void {
    const cur = this.activePools.get(quotaPoolId) ?? 0;
    if (cur <= 1) this.activePools.delete(quotaPoolId);
    else this.activePools.set(quotaPoolId, cur - 1);
  }

  /**
   * Schedule a replacement execution for `infra_error` or `invalid_contaminated`.
   * Returns false if the shared cap (2 replacements = 3 total executions) is exhausted -> slot becomes unresolved.
   */
  scheduleReplacement(slot: SlotManifestEntry): boolean {
    const used = this.replacementsUsed.get(slot.slot_id) ?? 0;
    if (used >= MAX_REPLACEMENTS_PER_SLOT) {
      return false;
    }
    const nextUsed = used + 1;
    this.replacementsUsed.set(slot.slot_id, nextUsed);
    this.queue.push({
      slot,
      execution_index: 1 + nextUsed,
      is_replacement: true,
    });
    return true;
  }

  recordRateLimit(quotaPoolId: string, isRateLimited: boolean): boolean {
    if (!isRateLimited) {
      this.consecutiveRateLimits.set(quotaPoolId, 0);
      return false;
    }
    const next = (this.consecutiveRateLimits.get(quotaPoolId) ?? 0) + 1;
    this.consecutiveRateLimits.set(quotaPoolId, next);
    if (next >= 3) {
      this.pausedPools.add(quotaPoolId);
      return true;
    }
    return false;
  }

  resumePool(quotaPoolId: string): void {
    this.pausedPools.delete(quotaPoolId);
    this.consecutiveRateLimits.set(quotaPoolId, 0);
  }
}

/**
 * Evaluate batch spend soft dispatch stop (Spec v1.1 §8.6 & §14 Ruling 4).
 * Unknown spend/reserve NEVER defaults to 0 -> returns `spend_unverified` and pauses dispatch.
 */
export function evaluateBatchSpendGate(params: {
  batch_id: string;
  limit_usd: DecimalString;
  incurred_usd: DecimalString | null;
  inflight_reserve_usd: DecimalString | null;
  parallel_pool_overhead_usd: DecimalString | null;
  planned_slots: number;
  terminal_slots: number;
  evidence_ref: string;
  as_of?: string;
}): BatchSpendStatus {
  const now = params.as_of ?? new Date().toISOString();
  const limit = Rational.parse(params.limit_usd);

  let spendGate: BatchSpendStatus['spend_gate'];
  if (params.incurred_usd === null || params.inflight_reserve_usd === null) {
    spendGate = 'spend_unverified';
  } else {
    const projected = Rational.parse(params.incurred_usd).add(Rational.parse(params.inflight_reserve_usd));
    spendGate = projected.gte(limit) ? 'limit_reached' : 'dispatch_allowed';
  }

  return {
    batch_id: params.batch_id,
    batch_spend_limit_usd: params.limit_usd,
    incurred_committed_usd: {
      value: params.incurred_usd,
      lower: params.incurred_usd,
      upper: params.incurred_usd,
      status: params.incurred_usd === null ? 'missing' : 'rated',
      source: 'experiment_ledger',
      evidence_ref: params.evidence_ref,
    },
    inflight_reserve_usd: {
      value: params.inflight_reserve_usd,
      lower: params.inflight_reserve_usd,
      upper: params.inflight_reserve_usd,
      status: params.inflight_reserve_usd === null ? 'missing' : 'rated',
      source: 'inflight_conservative_reserve',
      evidence_ref: params.evidence_ref,
    },
    parallel_pool_overhead_usd: {
      value: params.parallel_pool_overhead_usd,
      lower: params.parallel_pool_overhead_usd,
      upper: params.parallel_pool_overhead_usd,
      status: params.parallel_pool_overhead_usd === null ? 'missing' : 'rated',
      source: 'parallel_pool_procurement_classification',
      evidence_ref: params.evidence_ref,
    },
    spend_gate: spendGate,
    spend_evidence_ref: params.evidence_ref,
    spent_as_of: now,
    planned_slots: params.planned_slots,
    terminal_slots: params.terminal_slots,
  };
}
