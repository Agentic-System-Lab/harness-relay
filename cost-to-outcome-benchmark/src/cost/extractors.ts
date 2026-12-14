/**
 * Usage Extractors & Normalization (Runner §4.3, Spec §8.2, Inventory §2.3 T3–T8).
 *
 * Source priority: Gateway ledger > HOME session harvest > Relay MessageMeta.
 * Rules:
 * - Deduplicate across sources by `event_id` (CI-2).
 * - Cross-source total divergence > 1% -> mark `conflict` (never pick the cheaper one).
 * - Preserve null vs 0 semantics (Cline omission is null, never 0; Cursor/Muse have no usage).
 * - Never add `usage_raw` totals onto `usage_events` (CI-1).
 */

import type { ExecutionRecord, UsageEvent } from '../contracts/types.ts';
import { HARNESS_PROFILES } from '../runner/harnessProfiles.ts';

export interface MultiSourceUsageInput {
  execution: ExecutionRecord;
  gateway_events?: UsageEvent[];
  home_harvest_events?: UsageEvent[];
  /** Explicit signal that MeteringGatewayServer independently observed complete request coverage (RB4/CI-5). */
  gateway_confirms_complete?: boolean;
  conflict_tolerance?: number; // default 0.01 (1%)
}

export interface UsageExtractionOutput {
  events: UsageEvent[];
  extractor_versions: Record<string, string>;
  source_conflicts: string[];
  usage_complete: boolean;
}

function eventInputTotal(ev: UsageEvent): number | null {
  const n = ev.normalized;
  if (n.input_total_known !== undefined && n.input_total_known !== null) return n.input_total_known;
  if (n.input_uncached === null) return null;
  const cacheRead = n.cache_read ?? 0;
  const cacheWrite = n.cache_write_by_class ? Object.values(n.cache_write_by_class).reduce((a, b) => a + b, 0) : 0;
  return n.input_uncached + cacheRead + cacheWrite;
}

function eventOutputTotal(ev: UsageEvent): number | null {
  const n = ev.normalized;
  if (n.output_total_known !== undefined && n.output_total_known !== null) return n.output_total_known;
  if (n.output_nonreasoning === null) return null;
  return n.output_nonreasoning + (n.reasoning ?? 0);
}

function relativeDiffExceeds(a: number, b: number, tol: number): boolean {
  const denom = Math.max(Math.abs(a), Math.abs(b), 1);
  return Math.abs(a - b) / denom > tol;
}

/**
 * Extract and reconcile normalized `usage_events` for an execution across sources.
 */
export function extractNormalizedUsageEvents(input: MultiSourceUsageInput): UsageExtractionOutput {
  const harness = input.execution.config.harness;
  const profile = HARNESS_PROFILES[harness];
  const tol = input.conflict_tolerance ?? 0.01;
  const conflicts: string[] = [];

  // Deduplicate by event_id with strict source priority: gateway > home_harvest > execution.harvested_usage_events
  const merged = new Map<string, { source: string; event: UsageEvent }>();

  const addSource = (source: string, list: UsageEvent[] | undefined) => {
    if (!list) return;
    for (const ev of list) {
      // Negative token values or backward deltas are immediate usage conflicts (Spec §8.2)
      const n = ev.normalized;
      if (
        (n.input_uncached !== null && n.input_uncached < 0) ||
        (n.cache_read !== null && n.cache_read < 0) ||
        (n.output_nonreasoning !== null && n.output_nonreasoning < 0) ||
        (n.reasoning !== null && n.reasoning < 0)
      ) {
        conflicts.push(`Negative token bucket in ${source} event ${ev.event_id}`);
      }

      const prev = merged.get(ev.event_id);
      if (!prev) {
        merged.set(ev.event_id, { source, event: ev });
      } else {
        // Cross-check totals between higher-priority source and lower-priority source
        const inA = eventInputTotal(prev.event);
        const inB = eventInputTotal(ev);
        if (inA !== null && inB !== null && relativeDiffExceeds(inA, inB, tol)) {
          conflicts.push(`Input token mismatch >${tol * 100}% for event ${ev.event_id}: ${prev.source}=${inA} vs ${source}=${inB}`);
        }
        const outA = eventOutputTotal(prev.event);
        const outB = eventOutputTotal(ev);
        if (outA !== null && outB !== null && relativeDiffExceeds(outA, outB, tol)) {
          conflicts.push(`Output token mismatch >${tol * 100}% for event ${ev.event_id}: ${prev.source}=${outA} vs ${source}=${outB}`);
        }
      }
    }
  };

  addSource('gateway', input.gateway_events);
  addSource('home_harvest', input.home_harvest_events);
  addSource('execution_harvest', input.execution.harvested_usage_events);

  const events = Array.from(merged.values()).map((v) => v.event);

  // Cross-check total against usage_raw when both are present and complete (CI-1 check)
  const rawComplete = input.execution.usage_raw.length > 0 && input.execution.usage_raw.every((r) => r.usage_complete);
  if (rawComplete && events.length > 0) {
    const rawInSum = input.execution.usage_raw.reduce((a, r) => a + (r.input_tokens ?? 0), 0);
    const rawOutSum = input.execution.usage_raw.reduce((a, r) => a + (r.output_tokens ?? 0), 0);
    const allRawHaveIn = input.execution.usage_raw.every((r) => r.input_tokens !== null);
    const allRawHaveOut = input.execution.usage_raw.every((r) => r.output_tokens !== null);

    const memberEvents = events.filter((e) => e.component === 'member' || e.component === 'subagent' || e.component === 'tool');
    const evInTotals = memberEvents.map(eventInputTotal);
    const evOutTotals = memberEvents.map(eventOutputTotal);

    if (allRawHaveIn && evInTotals.every((v) => v !== null)) {
      const evInSum = (evInTotals as number[]).reduce((a, b) => a + b, 0);
      if (relativeDiffExceeds(evInSum, rawInSum, tol)) {
        conflicts.push(`usage_events input total (${evInSum}) diverges >${tol * 100}% from usage_raw (${rawInSum})`);
      }
    }
    if (allRawHaveOut && evOutTotals.every((v) => v !== null)) {
      const evOutSum = (evOutTotals as number[]).reduce((a, b) => a + b, 0);
      if (relativeDiffExceeds(evOutSum, rawOutSum, tol)) {
        conflicts.push(`usage_events output total (${evOutSum}) diverges >${tol * 100}% from usage_raw (${rawOutSum})`);
      }
    }
  }

  // Missing usage for Cursor / Muse or incomplete failed trials (RB4/CI-5)
  const gatewayCoversComplete = input.gateway_confirms_complete === true && (input.gateway_events?.length ?? 0) > 0;
  const usageComplete =
    profile.has_relay_usage && events.length > 0 && (gatewayCoversComplete || input.execution.usage_raw.length === 0 || rawComplete);

  return {
    events,
    extractor_versions: { [harness]: profile.usage_semantics_version },
    source_conflicts: conflicts,
    usage_complete: usageComplete,
  };
}
