export interface RationalValue {
  num: bigint;
  den: bigint;
}

export function parseRational(input: string | number | null | undefined): RationalValue | null;
export function parseNonNegativeDecimal(input: string): RationalValue | null;
export function compareRational(a: RationalValue, b: RationalValue): -1 | 0 | 1;
export function rationalToNumber(r: RationalValue): number;
export function sliceKey(comparisonScopeId: string, costAxis: string, priceCaseId: string, inferenceScope?: string): string;
export function getAvailableAxesForScope(bundle: unknown, comparisonScopeId: string): string[];
export function getAvailablePriceCasesForSlice(
  bundle: unknown,
  comparisonScopeId: string,
  costAxis: string,
): Array<{ price_case_id: string; n_per_month: number; cache_price: string }>;
export function resolveQueryForScope(
  bundle: unknown,
  comparisonScopeId: string,
  desired: { cost_axis: string; n_per_month: number; cache_price: string },
): {
  comparison_scope_id: string;
  cost_axis: string;
  price_case_id: string;
  n_per_month: number;
  cache_price: string;
  available_axes: string[];
  available_cases: Array<{ price_case_id: string; n_per_month: number; cache_price: string }>;
} | null;

export function selectBudgetWinners(
  candidates: Array<{ config_build_id: string; cost: RationalValue; success: RationalValue }>,
  budgetUsd: string,
): {
  status: 'ready' | 'no_affordable' | 'invalid_budget';
  affordable_build_ids: string[];
  winner_build_ids: string[];
  min_considered_cost_usd: number | null;
  winning_success_rate: number | null;
};

export function buildFrontierView(
  bundle: unknown,
  query: { comparison_scope_id: string; cost_axis: string; price_case_id: string; inference_scope?: string },
): {
  release: Record<string, unknown>;
  data_origin: string;
  scope: Record<string, unknown>;
  view_flags: string[];
  rows: Array<Record<string, unknown>>;
  point_frontier_groups: string[][];
  confirmed_frontier_groups: string[][];
  zero_cost_build_ids: string[];
} | null;

export function computeBudgetRecommendation(
  view: unknown,
  budgetUsd: string,
  constraints?: { exclude_unpinned?: boolean; max_wall_seconds?: string | number; min_success_pct?: string | number },
): {
  status: string;
  invalid_field?: string;
  winner_build_ids: string[];
  affordable_build_ids?: string[];
  min_considered_cost_usd?: number | null;
  winning_success_rate?: number | null;
  considered_count?: number;
  excluded_by_constraint: Record<string, string[]>;
} | null;

export function computePairContrast(
  bundle: unknown,
  query: { comparison_scope_id: string; cost_axis: string; price_case_id: string; inference_scope?: string },
  aBuildId: string,
  bBuildId: string,
): {
  a_build_id: string;
  b_build_id: string;
  d_cost: { estimate: number | null; lower: number | null; upper: number | null };
  d_success: { estimate: number | null; lower: number | null; upper: number | null };
  case_support: string;
  reverse_support: string;
  evidence_status: string;
} | null;

export function exportViewCsv(view: unknown): string;
export function agentColorVar(harness: string): string;
export function formatRateCardRows(rateCard: unknown): Array<Record<string, unknown>>;
export function formatSubscriptionRows(costPolicy: unknown): Array<Record<string, unknown>>;
export const COPY: Record<'en' | 'zh-TW', Record<string, unknown>>;
export function mountBenchmarkExplorer(root: Element, lang?: 'en' | 'zh-TW'): void;
