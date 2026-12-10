/**
 * Empirical Telemetry Coverage Matrix (Phase 2 Acceptance — Blueprint §4, Runner §8).
 *
 * Compares observed telemetry across executions for each `(harness, model_route)` against
 * Inventory §2.3 expectations, checking:
 * - Usage completeness fraction (overall and on failed trials — T8)
 * - Exact bucket split availability (input_uncached / cache_read / reasoning — T3)
 * - Resolved model version presence (R5)
 * - Gateway vs CLI/HOME usage agreement (<= 1% or explicitly flagged `conflict`)
 */

import type { CostRecord, ExecutionRecord, HarnessProvider, ModelRoute } from '../contracts/types.ts';
import { HARNESS_PROFILES } from '../runner/harnessProfiles.ts';

export interface TelemetryCoverageRow {
  harness: HarnessProvider;
  model_route: ModelRoute;
  executions_observed: number;
  expected_has_usage: boolean;
  usage_event_fraction: number;
  exact_bucket_split_fraction: number;
  model_resolved_fraction: number;
  rated_or_allocated_cost_fraction: number;
  bounded_cost_fraction: number;
  missing_cost_fraction: number;
  conflict_count: number;
  max_gateway_vs_raw_rel_diff: number | null;
  matches_inventory_expectation: boolean;
  notes: string[];
}

export interface TelemetryCoverageMatrix {
  generated_at: string;
  total_executions: number;
  rows: TelemetryCoverageRow[];
  all_conflicts_handled: boolean;
}

export function buildTelemetryCoverageMatrix(
  executions: readonly ExecutionRecord[],
  costsByExecutionId: ReadonlyMap<string, CostRecord>,
): TelemetryCoverageMatrix {
  const groups = new Map<string, ExecutionRecord[]>();
  for (const ex of executions) {
    const key = `${ex.config.harness}|${ex.config.model_route}`;
    const list = groups.get(key) ?? [];
    list.push(ex);
    groups.set(key, list);
  }

  const rows: TelemetryCoverageRow[] = [];
  for (const [key, list] of groups.entries()) {
    const [harness, route] = key.split('|') as [HarnessProvider, ModelRoute];
    const profile = HARNESS_PROFILES[harness];
    const n = list.length;

    let withEvents = 0;
    let withExactBuckets = 0;
    let withResolvedModel = 0;
    let ratedOrAlloc = 0;
    let bounded = 0;
    let missing = 0;
    let conflicts = 0;
    let maxRelDiff: number | null = null;
    const notes: string[] = [];

    for (const ex of list) {
      const cost = costsByExecutionId.get(ex.execution_id);
      if (cost && cost.usage_events.length > 0) {
        withEvents++;
        const allExact = cost.usage_events.every(
          (e) =>
            e.normalized.input_uncached !== null &&
            e.normalized.cache_read !== null &&
            e.normalized.output_nonreasoning !== null &&
            e.normalized.reasoning !== null,
        );
        if (allExact) withExactBuckets++;
      }
      if (ex.config_build.model_resolved_id || ex.runner.model_resolved_raw.length > 0) {
        withResolvedModel++;
      }
      if (cost) {
        if (cost.cost_ref_usd.status === 'rated' || cost.cost_ref_usd.status === 'allocated') ratedOrAlloc++;
        else if (cost.cost_ref_usd.status === 'bounded') bounded++;
        else if (cost.cost_ref_usd.status === 'missing') missing++;
        else if (cost.cost_ref_usd.status === 'conflict') conflicts++;

        // Compute Gateway vs usage_raw relative diff when both exist
        if (cost.usage_events.length > 0 && ex.usage_raw.length > 0 && ex.usage_raw.every((r) => r.input_tokens !== null)) {
          const rawIn = ex.usage_raw.reduce((a, r) => a + (r.input_tokens ?? 0), 0);
          const evIn = cost.usage_events.reduce((a, e) => {
            const w = e.normalized.cache_write_by_class ? Object.values(e.normalized.cache_write_by_class).reduce((x, y) => x + y, 0) : 0;
            return a + (e.normalized.input_uncached ?? 0) + (e.normalized.cache_read ?? 0) + w;
          }, 0);
          const rel = Math.abs(evIn - rawIn) / Math.max(evIn, rawIn, 1);
          maxRelDiff = maxRelDiff === null ? rel : Math.max(maxRelDiff, rel);
        }
      }
    }

    const expectedHasUsage = profile.has_relay_usage || route === 'endpoint' || route === 'relay_backend';
    const observedHasUsage = withEvents > 0;
    const matchesInventory = expectedHasUsage === observedHasUsage;
    if (!matchesInventory) {
      notes.push(`Observed usage (${observedHasUsage}) differs from Inventory §2.3 expectation (${expectedHasUsage})`);
    }
    if (maxRelDiff !== null && maxRelDiff > 0.01 && conflicts === 0) {
      notes.push(`Gateway vs CLI relative diff ${(maxRelDiff * 100).toFixed(2)}% > 1% without conflict flag`);
    }

    rows.push({
      harness,
      model_route: route,
      executions_observed: n,
      expected_has_usage: expectedHasUsage,
      usage_event_fraction: n > 0 ? withEvents / n : 0,
      exact_bucket_split_fraction: n > 0 ? withExactBuckets / n : 0,
      model_resolved_fraction: n > 0 ? withResolvedModel / n : 0,
      rated_or_allocated_cost_fraction: n > 0 ? ratedOrAlloc / n : 0,
      bounded_cost_fraction: n > 0 ? bounded / n : 0,
      missing_cost_fraction: n > 0 ? missing / n : 0,
      conflict_count: conflicts,
      max_gateway_vs_raw_rel_diff: maxRelDiff,
      matches_inventory_expectation: matchesInventory,
      notes,
    });
  }

  return {
    generated_at: new Date().toISOString(),
    total_executions: executions.length,
    rows,
    all_conflicts_handled: rows.every(
      (r) => !(r.max_gateway_vs_raw_rel_diff !== null && r.max_gateway_vs_raw_rel_diff > 0.01 && r.conflict_count === 0),
    ),
  };
}
