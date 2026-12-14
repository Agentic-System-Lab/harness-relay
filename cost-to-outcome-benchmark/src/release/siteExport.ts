/**
 * Static Site Bundle Exporter (`benchmark-site-bundle/1`).
 *
 * Exports a validated `FrontierRelease` together with its auditable `RateCard` and `CostPolicy`
 * into a compact, deterministic static JSON bundle consumed by the public Benchmark Explorer
 * (`site/benchmark/` and `site/zh-TW/benchmark/`).
 *
 * Strictly enforces:
 * - All release invariants `I1–I14` via `validateReleaseInvariants(release)` (fails closed).
 * - Exact `Rational` strings (`exact_estimate`) preserved for unrounded budget selection & sorting.
 * - Honest provenance disclosure (`data_origin`: `'synthetic_pilot_fixture'` vs `'published_empirical'`,
 *   and per-entry `is_placeholder` flag on rate card rows).
 * - Zero private task payloads, prompts, hidden tests, or canaries.
 */

import fs from 'node:fs';
import path from 'node:path';
import type {
  AnchorResult,
  CachePriceMode,
  ConfigBuildPublic,
  CostAxis,
  CostPolicy,
  FrontierRelease,
  InferenceScope,
  Metric,
  RateCard,
  RateCardEntry,
  ScopeDescriptor,
} from '../contracts/types.ts';
import { validateReleaseInvariants } from './releaseBuilder.ts';

export type SiteBundleDataOrigin = 'synthetic_pilot_fixture' | 'published_empirical';

export interface SiteMetricCompact {
  estimate: number | null;
  exact_estimate: string | null;
  status: string;
  ci: [number, number] | null;
}

export interface SiteScopeRowCompact {
  config_build_id: string;
  x: SiteMetricCompact;
  y: SiteMetricCompact;
  cps: { estimate: number | null; status: string };
  wall_seconds: number | null;
  wall_seconds_exact: string | null;
  point_frontier: boolean | null;
  confirmed_frontier: boolean;
  flags: string[];
  rate_limited: number | null;
}

export interface SiteScopeSlice {
  comparison_scope_id: string;
  cost_axis: CostAxis;
  price_case_id: string;
  n_per_month: number;
  cache_price: CachePriceMode;
  inference_scope: InferenceScope;
  analysis_status: 'valid' | 'analysis_invalid';
  eligible_comparator_ids: string[];
  excluded_reasons: Record<string, string[]>;
  point_frontier_groups: string[][];
  confirmed_frontier_groups: string[][];
  zero_cost_build_ids: string[];
  rows: SiteScopeRowCompact[];
}

export interface SiteContrastCompact {
  a: string;
  b: string;
  dc: number | null;
  dcl: number | null;
  dch: number | null;
  ds: number | null;
  dsl: number | null;
  dsh: number | null;
  cs: string;
  rs: string;
  ev: string;
}

export interface SiteRateCardEntry extends RateCardEntry {
  is_placeholder: boolean;
}

export interface SiteRateCard extends Omit<RateCard, 'entries'> {
  has_placeholders: boolean;
  entries: SiteRateCardEntry[];
}

export interface BenchmarkSiteBundle {
  schema_version: 'benchmark-site-bundle/1';
  generated_at: string;
  data_origin: SiteBundleDataOrigin;
  release: {
    release_id: string;
    status: FrontierRelease['status'];
    supersedes: string | null;
    created_at: string;
    profile: FrontierRelease['profile'];
    lineage: FrontierRelease['lineage'];
    privacy: FrontierRelease['privacy'];
    disclosures: FrontierRelease['disclosures'];
    configs: ConfigBuildPublic[];
    scope_catalog: ScopeDescriptor[];
    anchors: AnchorResult[];
  };
  slices: Record<string, SiteScopeSlice>;
  contrasts: Record<string, SiteContrastCompact[]>;
  rate_card: SiteRateCard;
  cost_policy: CostPolicy;
}

export function sliceKey(comparisonScopeId: string, costAxis: CostAxis, priceCaseId: string, inferenceScope: InferenceScope): string {
  return `${comparisonScopeId}|${costAxis}|${priceCaseId}|${inferenceScope}`;
}

export function isPlaceholderRateCardEntry(entry: RateCardEntry): boolean {
  return entry.source_url_or_contract_ref.startsWith('placeholder://') || entry.source_hash.startsWith('sha256:placeholder');
}

function compactMetric(m: Metric): SiteMetricCompact {
  const ci =
    m.fixed_suite_ci && m.fixed_suite_ci.valid && m.fixed_suite_ci.lower !== null && m.fixed_suite_ci.upper !== null
      ? ([m.fixed_suite_ci.lower, m.fixed_suite_ci.upper] as [number, number])
      : null;
  return {
    estimate: m.estimate,
    exact_estimate: m.exact_estimate ?? null,
    status: m.status,
    ci,
  };
}

function metricForAxis(metrics: FrontierRelease['scopes'][number]['result']['metrics'], axis: CostAxis): Metric {
  switch (axis) {
    case 'cost_ref_usd':
      return metrics.cost_ref_mean_usd;
    case 'cost_ref_cold_usd':
      return metrics.cost_ref_cold_mean_usd;
    case 'cost_api_list_usd':
      return metrics.cost_api_list_mean_usd;
    case 'cost_api_list_cold_usd':
      return metrics.cost_api_list_cold_mean_usd;
    case 'wall_seconds':
      return metrics.wall_mean_seconds;
    case 'human_approvals':
      return metrics.human_approvals_mean;
    case 'cost_generalized_usd':
      return metrics.cost_generalized_mean_usd;
  }
}

export function buildSiteBundle(params: {
  release: FrontierRelease;
  rate_card: RateCard;
  cost_policy: CostPolicy;
  data_origin: SiteBundleDataOrigin;
  generated_at?: string;
}): BenchmarkSiteBundle {
  const check = validateReleaseInvariants(params.release);
  if (!check.passed) {
    throw new Error(
      `Refusing to export invalid FrontierRelease (${params.release.release_id}): ${check.violations.map((v) => `${v.invariant}: ${v.message}`).join('; ')}`,
    );
  }

  if (params.cost_policy.rate_card_id !== params.rate_card.rate_card_id) {
    throw new Error(
      `CostPolicy rate_card_id (${params.cost_policy.rate_card_id}) does not match RateCard (${params.rate_card.rate_card_id})`,
    );
  }

  if (params.data_origin === 'published_empirical') {
    if (params.release.disclosures.cost.rate_card_id !== params.rate_card.rate_card_id) {
      throw new Error(
        `Published release discloses rate_card_id=${params.release.disclosures.cost.rate_card_id}, but exported RateCard is ${params.rate_card.rate_card_id}`,
      );
    }
    if (params.release.scopes.some((s) => s.result.cost_policy_id !== params.cost_policy.cost_policy_id)) {
      throw new Error(`Published release scope cost_policy_id does not match exported CostPolicy (${params.cost_policy.cost_policy_id})`);
    }
  }

  const summaryByKey = new Map(
    params.release.scope_summaries.map((s) => [sliceKey(s.comparison_scope_id, s.cost_axis, s.price_case_id, s.inference_scope), s]),
  );

  const groupedRows = new Map<string, Array<(typeof params.release.scopes)[number]>>();
  for (const item of params.release.scopes) {
    const k = sliceKey(
      item.result.comparison_scope_id,
      item.result.cost_axis,
      item.result.price_case_id,
      item.result.inference.inference_scope,
    );
    const list = groupedRows.get(k);
    if (list) list.push(item);
    else groupedRows.set(k, [item]);
  }

  const slices: Record<string, SiteScopeSlice> = {};
  for (const [k, items] of groupedRows.entries()) {
    const first = items[0]!.result;
    const summary = summaryByKey.get(k);
    const excludedReasons: Record<string, string[]> = {};
    if (summary) {
      for (const [bid, reasons] of Object.entries(summary.excluded_reasons)) {
        if (reasons.length > 0) excludedReasons[bid] = [...reasons];
      }
    } else {
      for (const [bid, reason] of Object.entries(first.inference.excluded_reasons)) {
        if (reason) excludedReasons[bid] = [reason];
      }
    }

    const analysisStatus: 'valid' | 'analysis_invalid' = items.some((i) => i.result.inference.analysis_status === 'analysis_invalid')
      ? 'analysis_invalid'
      : 'valid';

    slices[k] = {
      comparison_scope_id: first.comparison_scope_id,
      cost_axis: first.cost_axis,
      price_case_id: first.price_case_id,
      n_per_month: first.n_per_month,
      cache_price: first.cache_price,
      inference_scope: first.inference.inference_scope,
      analysis_status: analysisStatus,
      eligible_comparator_ids: summary?.eligible_comparators ?? first.inference.eligible_comparators,
      excluded_reasons: excludedReasons,
      point_frontier_groups: summary?.point_frontier_groups ?? [],
      confirmed_frontier_groups: summary?.confirmed_frontier_groups ?? [],
      zero_cost_build_ids: summary?.zero_cost_build_ids ?? [],
      rows: items.map(({ result, ext }) => ({
        config_build_id: result.config_build_id,
        x: compactMetric(metricForAxis(result.metrics, result.cost_axis)),
        y: compactMetric(result.metrics.success_rate),
        cps: {
          estimate: result.metrics.cost_per_success_usd.estimate,
          status: result.metrics.cost_per_success_usd.status,
        },
        wall_seconds: result.metrics.wall_mean_seconds.estimate,
        wall_seconds_exact: result.metrics.wall_mean_seconds.exact_estimate ?? null,
        point_frontier: result.inference.point_frontier,
        confirmed_frontier: result.inference.confirmed_frontier,
        flags: result.inference.flags,
        rate_limited: ext.reliability.rate_limited.estimate,
      })),
    };
  }

  const contrasts: Record<string, SiteContrastCompact[]> = {};
  for (const c of params.release.contrasts) {
    const k = sliceKey(c.comparison_scope_id, c.cost_axis, c.price_case_id, c.inference_scope);
    const compact: SiteContrastCompact = {
      a: c.a_build_id,
      b: c.b_build_id,
      dc: c.d_cost.estimate,
      dcl: c.d_cost.simultaneous_ci?.lower ?? null,
      dch: c.d_cost.simultaneous_ci?.upper ?? null,
      ds: c.d_success.estimate,
      dsl: c.d_success.simultaneous_ci?.lower ?? null,
      dsh: c.d_success.simultaneous_ci?.upper ?? null,
      cs: c.support_a_dominates_b,
      rs: c.support_b_dominates_a,
      ev: c.evidence_status,
    };
    if (!contrasts[k]) contrasts[k] = [];
    contrasts[k]!.push(compact);
  }

  const entries: SiteRateCardEntry[] = params.rate_card.entries.map((entry) => ({
    ...entry,
    is_placeholder: isPlaceholderRateCardEntry(entry),
  }));
  const hasPlaceholders = entries.some((e) => e.is_placeholder);

  if (params.data_origin === 'published_empirical' && hasPlaceholders) {
    throw new Error(
      'Refusing to export data_origin="published_empirical" with placeholder rate card entries; pass an audited --rate-card or --origin synthetic_pilot_fixture',
    );
  }

  return {
    schema_version: 'benchmark-site-bundle/1',
    generated_at: params.generated_at ?? params.release.created_at,
    data_origin: params.data_origin,
    release: {
      release_id: params.release.release_id,
      status: params.release.status,
      supersedes: params.release.supersedes,
      created_at: params.release.created_at,
      profile: params.release.profile,
      lineage: params.release.lineage,
      privacy: params.release.privacy,
      disclosures: params.release.disclosures,
      configs: params.release.configs,
      scope_catalog: params.release.scope_catalog,
      anchors: params.release.anchors,
    },
    slices,
    contrasts,
    rate_card: {
      ...params.rate_card,
      has_placeholders: hasPlaceholders,
      entries,
    },
    cost_policy: params.cost_policy,
  };
}

export function writeSiteBundle(bundle: BenchmarkSiteBundle, outFile: string): void {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  // Compact single-line JSON keeps the static webpage payload tiny (~200–400 KB instead of ~18 MB).
  fs.writeFileSync(outFile, `${JSON.stringify(bundle)}\n`, 'utf8');
}
