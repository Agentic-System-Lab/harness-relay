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

  const checkNegativeBuckets = (source: string, ev: UsageEvent) => {
    const n = ev.normalized;
    const hasNegCacheWrite = n.cache_write_by_class !== null && Object.values(n.cache_write_by_class).some((v) => v < 0);
    const hasNegCredits = n.credits_by_class !== null && Object.values(n.credits_by_class).some((v) => v < 0);
    if (
      (n.input_uncached !== null && n.input_uncached < 0) ||
      (n.cache_read !== null && n.cache_read < 0) ||
      (n.output_nonreasoning !== null && n.output_nonreasoning < 0) ||
      (n.reasoning !== null && n.reasoning < 0) ||
      (n.input_total_known !== undefined && n.input_total_known !== null && n.input_total_known < 0) ||
      (n.output_total_known !== undefined && n.output_total_known !== null && n.output_total_known < 0) ||
      hasNegCacheWrite ||
      hasNegCredits
    ) {
      conflicts.push(`Negative token bucket in ${source} event ${ev.event_id}`);
    }
  };

  const dedupeSource = (source: string, list: UsageEvent[] | undefined): Map<string, UsageEvent> => {
    const map = new Map<string, UsageEvent>();
    if (!list) return map;
    for (const ev of list) {
      checkNegativeBuckets(source, ev);
      const prev = map.get(ev.event_id);
      if (!prev) {
        map.set(ev.event_id, ev);
      } else {
        const inA = eventInputTotal(prev);
        const inB = eventInputTotal(ev);
        if (inA !== null && inB !== null && relativeDiffExceeds(inA, inB, tol)) {
          conflicts.push(`Input token mismatch >${tol * 100}% for event ${ev.event_id}: ${source}=${inA} vs ${source}=${inB}`);
        }
        const outA = eventOutputTotal(prev);
        const outB = eventOutputTotal(ev);
        if (outA !== null && outB !== null && relativeDiffExceeds(outA, outB, tol)) {
          conflicts.push(`Output token mismatch >${tol * 100}% for event ${ev.event_id}: ${source}=${outA} vs ${source}=${outB}`);
        }
      }
    }
    return map;
  };

  const bySource: Array<{ name: string; map: Map<string, UsageEvent> }> = [
    { name: 'gateway', map: dedupeSource('gateway', input.gateway_events) },
    { name: 'home_harvest', map: dedupeSource('home_harvest', input.home_harvest_events) },
    { name: 'execution_harvest', map: dedupeSource('execution_harvest', input.execution.harvested_usage_events) },
  ].filter((s) => s.map.size > 0);

  // Strict source priority: gateway > home_harvest > execution_harvest (CI-2: never double-count across sources)
  const primary = bySource[0];
  const events = primary ? Array.from(primary.map.values()) : [];

  const sumMemberTotals = (evList: UsageEvent[]): { input: number | null; output: number | null } => {
    const memberEvs = evList.filter((e) => e.component === 'member' || e.component === 'subagent' || e.component === 'tool');
    if (memberEvs.length === 0) return { input: null, output: null };
    const ins = memberEvs.map(eventInputTotal);
    const outs = memberEvs.map(eventOutputTotal);
    return {
      input: ins.every((v) => v !== null) ? (ins as number[]).reduce((a, b) => a + b, 0) : null,
      output: outs.every((v) => v !== null) ? (outs as number[]).reduce((a, b) => a + b, 0) : null,
    };
  };

  // Cross-check primary source against every secondary source (by event_id AND aggregate totals > 1% tolerance)
  if (primary && bySource.length > 1) {
    const primaryTotals = sumMemberTotals(events);
    for (let i = 1; i < bySource.length; i++) {
      const sec = bySource[i]!;
      let anySharedEventId = false;
      for (const [evId, secEv] of sec.map.entries()) {
        const primEv = primary.map.get(evId);
        if (!primEv) continue;
        anySharedEventId = true;
        const inA = eventInputTotal(primEv);
        const inB = eventInputTotal(secEv);
        if (inA !== null && inB !== null && relativeDiffExceeds(inA, inB, tol)) {
          conflicts.push(`Input token mismatch >${tol * 100}% for event ${evId}: ${primary.name}=${inA} vs ${sec.name}=${inB}`);
        }
        const outA = eventOutputTotal(primEv);
        const outB = eventOutputTotal(secEv);
        if (outA !== null && outB !== null && relativeDiffExceeds(outA, outB, tol)) {
          conflicts.push(`Output token mismatch >${tol * 100}% for event ${evId}: ${primary.name}=${outA} vs ${sec.name}=${outB}`);
        }
      }
      if (!anySharedEventId) {
        const secTotals = sumMemberTotals(Array.from(sec.map.values()));
        if (primaryTotals.input !== null && secTotals.input !== null && relativeDiffExceeds(primaryTotals.input, secTotals.input, tol)) {
          conflicts.push(
            `Cross-source input total diverges >${tol * 100}%: ${primary.name}=${primaryTotals.input} vs ${sec.name}=${secTotals.input}`,
          );
        }
        if (
          primaryTotals.output !== null &&
          secTotals.output !== null &&
          relativeDiffExceeds(primaryTotals.output, secTotals.output, tol)
        ) {
          conflicts.push(
            `Cross-source output total diverges >${tol * 100}%: ${primary.name}=${primaryTotals.output} vs ${sec.name}=${secTotals.output}`,
          );
        }
      }
    }
  }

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
