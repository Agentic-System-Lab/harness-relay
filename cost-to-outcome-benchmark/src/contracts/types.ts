/**
 * Authoritative data contracts for Harness Relay Cost-to-Outcome Benchmark v1.
 *
 * Alignment hierarchy (Blueprint v1.1 + Slide Plan #30):
 *   1. Spec v1.1 (spec/cost-to-outcome-eval-spec.md) — authoritative for all eval,
 *      start verification (Ruling 1), multi-pool (Ruling 2), wave design (Ruling 3),
 *      guard policy (Ruling 4), cost, outcome, frontier, and statistical rules.
 *   2. Blueprint v1.1 (design/benchmark-blueprint.md §3) — frontier-release/1,
 *      bench-l0/1, bench-request/1, I1–I14, and meta/Track T hooks.
 *   3. Presentation v0.2 (design/frontier-presentation.md §7) — frontier-view/1,
 *      budget-recommendation/1, PairContrastView.
 *   4. Lead Team Routing v1.2 (design/lead-team-routing-design.md §1–§2) —
 *      routing-profile/1, LeadDigest, StaffingSuggestion.
 */

import type { BuiltinProvider } from '../../../src/shared/types.ts';
import type { DecimalString } from './decimal.ts';

export type HarnessProvider = BuiltinProvider;

export type Track = 'P' | 'H' | 'T';
export type PublicTrack = 'P' | 'H';

export type ScenarioId =
  'impl' | 'debug' | 'refactor_review' | 'automation' | 'legal_contract' | 'finance_audit' | 'regulatory_compliance' | 'business_ops';

export const SCENARIOS: readonly ScenarioId[] = [
  'impl',
  'debug',
  'refactor_review',
  'automation',
  'legal_contract',
  'finance_audit',
  'regulatory_compliance',
  'business_ops',
] as const;

export const ENGINEERING_SCENARIOS: readonly ScenarioId[] = ['impl', 'debug', 'refactor_review', 'automation'] as const;
export const PROFESSIONAL_DOMAIN_SCENARIOS: readonly ScenarioId[] = [
  'legal_contract',
  'finance_audit',
  'regulatory_compliance',
  'business_ops',
] as const;

export type ScenarioOrComposite = ScenarioId | 'composite';

export type Difficulty = 'L1' | 'L2' | 'L3' | 'L4';
export const DIFFICULTIES: readonly Difficulty[] = ['L1', 'L2', 'L3', 'L4'] as const;

export const DEFAULT_WALL_CLOCK_MIN: Record<Difficulty, number> = {
  L1: 15,
  L2: 30,
  L3: 60,
  L4: 120,
};

export type TaskSet = 'frontier' | 'anchor' | 'smoke' | 'dev' | 'meta';
export type CoreTaskSet = 'frontier' | 'anchor' | 'smoke' | 'dev';

export type ModelRoute = 'native' | 'endpoint' | 'relay_backend';
export type ApiProtocol = 'messages' | 'responses' | 'chat_completions' | 'acp_native';
export type AccountClass = 'api_key' | 'subscription' | 'credits' | 'local';
export type SandboxClass = 'cli_native' | 'relay_bwrap' | 'approval_only' | 'outer_only';

export type Validity = 'valid' | 'infra_error' | 'invalid_contaminated' | 'invalid_integrity';
export type TerminalState = 'completed' | 'timeout' | 'budget_exceeded' | 'agent_error' | 'unresolved_question';
export type InfraReason = 'A_eval_infra' | 'B_provider_status_page' | 'B_provider_cross_pool_5xx';
export type FailureClass = 'rate_limited' | 'provider_5xx' | 'other' | 'unknown';

export type CostStatus = 'rated' | 'allocated' | 'bounded' | 'missing' | 'conflict';
export type L0CostStatus = CostStatus | 'capacity_unverified';
export type CapacityStatus = 'verified' | 'unverified' | 'not_applicable';
export type CacheControl = 'disabled_verified' | 'provider_managed' | 'unknown';
export type BatchWarmCache = 'confirmed' | 'possible' | 'none' | 'unknown';
export type GuardMode = 'hard' | 'live_soft' | 'posthoc' | 'not_comparable';
export type GuardVerdict = 'within' | 'exceeded' | 'unknown';

export type CostAxis =
  | 'cost_ref_usd'
  | 'cost_ref_cold_usd'
  | 'cost_api_list_usd'
  | 'cost_api_list_cold_usd'
  | 'wall_seconds'
  | 'human_approvals'
  | 'cost_generalized_usd';

export type InferenceScope = 'fixed_suite' | 'task_cluster';
export type CachePriceMode = 'original' | 'cold';

export type FrontierInference = 'supported_dominated' | 'supported_nondominated' | 'uncertain' | 'insufficient_evidence' | 'singleton';

export type DriftStatus = 'supported_reproduction' | 'drift_detected' | 'inconclusive' | 'unverified';

export type WeightPresetName = 'equal' | 'engineer' | 'professional';

export const WEIGHT_PRESETS: Record<WeightPresetName, Record<ScenarioId, number>> = {
  equal: {
    impl: 0.125,
    debug: 0.125,
    refactor_review: 0.125,
    automation: 0.125,
    legal_contract: 0.125,
    finance_audit: 0.125,
    regulatory_compliance: 0.125,
    business_ops: 0.125,
  },
  // Hypothetical presets (Spec §2.3 — non-empirical; 50/50 balanced taxonomy per Phase 3 Decision 2)
  engineer: {
    impl: 0.25,
    debug: 0.25,
    refactor_review: 0.15,
    automation: 0.15,
    legal_contract: 0.05,
    finance_audit: 0.05,
    regulatory_compliance: 0.05,
    business_ops: 0.05,
  },
  professional: {
    impl: 0.025,
    debug: 0.025,
    refactor_review: 0.025,
    automation: 0.025,
    legal_contract: 0.225,
    finance_audit: 0.225,
    regulatory_compliance: 0.225,
    business_ops: 0.225,
  },
};

// ---------------------------------------------------------------------------
// Configuration & Build Identity (Spec §1.2, Blueprint §3.1)
// ---------------------------------------------------------------------------

export interface ConfigIdentity {
  track: Track;
  harness: HarnessProvider;
  model_route: ModelRoute;
  api_protocol: ApiProtocol;
  model_id: string;
  effort_effective: string;
  tool_profile: string;
}

export interface ConfigBuildSpec {
  config_id: string;
  config_build_id: string;
  config: ConfigIdentity;
  harness_version: string | null;
  bin_path: string;
  bin_sha256: string;
  model_resolved_id: string | null;
  model_resolved_raw?: string | null;
  model_is_alias: boolean;
  model_family: string;
  relay_commit: string;
  bench_profile_version: string;
  account_class: AccountClass;
  sandbox_class: SandboxClass;
  effort_requested: string | null;
  billing_provider: string | null;
  billing_plan_id: string | null;
  quota_pool_id: string | null;
  pool_equivalence_id: string | null;
  batch_id: string;
  build_flags: string[];
}

export interface ConfigBuildPublic {
  config_id: string;
  config_build_id: string;
  track: PublicTrack;
  display_name: string;
  pool_ordinal: number;
  harness: HarnessProvider;
  harness_version: string | null;
  bin_sha256: string | null;
  model_id: string;
  model_resolved_id: string | null;
  model_is_alias: boolean;
  model_family: string;
  effort_requested: string | null;
  effort_effective: string;
  model_route: ModelRoute;
  api_protocol: ApiProtocol;
  tool_profile: string;
  account_class: AccountClass;
  billing_provider: string | null;
  billing_plan_id: string | null;
  sandbox_class: SandboxClass;
  batch_id: string;
  unpinned: boolean;
  build_flags: string[];
}

// ---------------------------------------------------------------------------
// Suite & Task Definition (Spec §3.1–3.3, Appendix B)
// ---------------------------------------------------------------------------

export interface ProvenanceSourceConfig {
  harness: HarnessProvider | string;
  model_resolved_id: string | null;
  model_family: string;
}

export interface DeterministicCheckSpec {
  id: string;
  cmd: string;
  required: boolean;
  weight: number;
}

export interface RubricCriterionSpec {
  criterion_id: string;
  description: string;
  blocking: boolean;
  weight: number;
}

export interface TaskDefinition {
  task_id: string;
  suite: string;
  suite_version: string;
  task_version: number;
  task_family_id: string;
  scenario: ScenarioId;
  difficulty: Difficulty;
  human_minutes_estimate: { author_a: number; author_b: number; median: number };
  set: TaskSet;
  source: 'private_authored' | 'relay_history_derived' | `public_anchor:${string}`;
  visibility: 'private' | 'public_anchor' | 'retired';
  provenance?: {
    source_conversation_hash: string | null;
    source_configs: ProvenanceSourceConfig[];
    conflict_checked_against: string | null;
  };
  created_at: string;
  languages: string[];
  base_repo: { id: string; snapshot_commit: string; expected_base_tree: string; image_digest: string };
  capabilities: {
    network: 'none' | 'mirror' | 'web';
    tools: string[];
    extra: string[];
  };
  resources: { cpu: number; memory_gb: number };
  budget: { wall_clock_min: number; resource_baseline_usd: DecimalString | null };
  interaction: { mode: 'single_shot'; clarification_autoreply: 1 };
  protected_paths: string[];
  graders: {
    deterministic: DeterministicCheckSpec[];
    rubric: RubricCriterionSpec[];
  };
  reference: {
    solution: string;
    minutes: number;
    admission: {
      reference_passes: string;
      null_op_fails: boolean;
      wrong_solution_fails: boolean;
      rubric_dry_run: boolean;
      prompt_reviewed: boolean;
    };
  };
  prompt_md: string;
  canary: string;
}

export interface SuiteDefinition {
  suite: string;
  suite_version: string;
  content_hash: string;
  tasks: TaskDefinition[];
}

// ---------------------------------------------------------------------------
// Cost Primitives & Rate Card (Spec §8.1–8.8, Appendix A)
// ---------------------------------------------------------------------------

export interface CostValue {
  value: DecimalString | null;
  lower: DecimalString | null;
  upper: DecimalString | null;
  status: CostStatus;
  source: string;
  evidence_ref: string | null;
}

export interface UsageRawEntry {
  attempt: number;
  adapter: HarnessProvider;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  usd_source: 'cli_estimate' | null;
  ai_credits: number | null;
  usage_complete: boolean;
  raw_event_refs: string[];
}

export type BillingComponent = 'member' | 'lead' | 'plan' | 'model_check' | 'decision' | 'subagent' | 'tool' | 'judge';

export interface NormalizedTokenBuckets {
  input_uncached: number | null;
  cache_read: number | null;
  cache_write_by_class: Record<string, number> | null;
  output_nonreasoning: number | null;
  reasoning: number | null;
  credits_by_class: Record<string, number> | null;
  /** Optional known total when individual input/output buckets cannot be split (for bounds [L, U]). */
  input_total_known?: number | null;
  output_total_known?: number | null;
  /** Explicit flags for which bucket types are structurally allowed in this total. */
  input_total_includes?: Array<'input_uncached' | 'cache_read' | 'cache_write'>;
  output_total_includes?: Array<'output_nonreasoning' | 'reasoning'>;
}

export interface UsageEvent {
  event_id: string;
  attempt: number;
  component: BillingComponent;
  billing_identity_id: string | null;
  quota_pool_id: string | null;
  billing_provider: string | null;
  model_sku: string | null;
  billing_plan_id: string | null;
  tariff_key: string | null;
  usage_semantics_version: string | null;
  evidence_ref: string | null;
  normalized: NormalizedTokenBuckets;
  cache_evidence_ref: string | null;
  batch_warm_cache: BatchWarmCache;
  api_list_cost?: CostValue;
  api_list_cold_cost?: CostValue;
}

export interface RateCardEntry {
  billing_provider: string;
  route: ModelRoute | '*';
  resolved_model_or_verified_sku: string;
  tier: string;
  effective_from: string;
  effective_to: string | null;
  unit: 'per_1m_tokens';
  bucket_rates: {
    input_uncached: DecimalString;
    cache_read: DecimalString | null;
    cache_write_by_class: Record<string, DecimalString>;
    output_nonreasoning: DecimalString;
    reasoning: DecimalString | null;
    cold_input?: DecimalString;
    cold_output?: DecimalString;
    cold_reasoning?: DecimalString | null;
  };
  fixed_fee: DecimalString;
  credit_rates?: Record<string, DecimalString>;
  source_url_or_contract_ref: string;
  source_hash: string;
  verified_at: string;
}

export interface RateCard {
  rate_card_id: string;
  currency: 'USD';
  price_as_of_utc: string;
  locked_at: string;
  entries: RateCardEntry[];
}

export interface SubscriptionPlanPolicy {
  billing_plan_id: string;
  billing_provider: string;
  period: 'month';
  fixed_fee_usd: DecimalString;
  /** Verifiable capacity status per N × cache_price case (frozen before scoring). */
  capacity_by_case: Record<
    string,
    {
      capacity_status: CapacityStatus;
      overage_usd_per_extra_task?: DecimalString | null;
      evidence_ref: string | null;
    }
  >;
}

export interface CostPolicy {
  cost_policy_id: string;
  rate_card_id: string;
  cache_policy_id: string;
  locked_at: string;
  canonical_n_per_month: number;
  sensitivity_n_per_month: number[];
  budget_baseline_usd_by_difficulty: Partial<Record<Difficulty, DecimalString | null>>;
  budget_calibration_status: 'calibrated' | 'uncalibrated';
  budget_cap_multiplier: 3;
  subscription_plans: Record<string, SubscriptionPlanPolicy>;
  batch_spend_limit_usd: DecimalString;
  frontier_bootstrap_frequency_min: number;
}

export interface PriceCaseExecutionCost {
  price_case_id: string;
  n_per_month: number;
  cache_price: CachePriceMode;
  variable_cost: CostValue;
  fixed_allocation: CostValue;
  cost_ref: CostValue;
  capacity_status: CapacityStatus;
  evidence_ref: string | null;
}

// ---------------------------------------------------------------------------
// Execution, Grading, Cost, LogicalSlot Layered Records (Runner §6.2, §6.5)
// ---------------------------------------------------------------------------

export interface StartSnapshot {
  commit: string;
  tree: string;
  parent: string | null;
  source: 'runner_presend';
  taken_at: string;
}

export interface ApprovalSnapshot {
  event_id: string;
  kind: string;
  target: string;
  outside_sandbox: boolean;
  outside_network_policy: boolean;
  pre_status: string;
  pre_auto: boolean;
  pre_review: boolean;
  human_required: boolean | null;
  response: 'approve' | 'deny';
  unclassified?: boolean;
  captured_at: string;
}

export type ExecutionState =
  | 'planned'
  | 'provisioning'
  | 'start_check'
  | 'running'
  | 'awaiting_clarification'
  | 'ending'
  | 'frozen'
  | 'collected'
  | 'classified'
  | 'grading'
  | 'done'
  | 'infra_failed'
  | 'contaminated'
  | 'replaced';

export interface ExecutionRecord {
  execution_id: string;
  slot_id: string;
  batch_id: string;
  task_id: string;
  task_set: TaskSet;
  scenario: ScenarioId;
  difficulty: Difficulty;
  trial_index: number;
  execution_index: number;
  run_order: number;
  run_order_actual: number;
  profile: 'bench-v1' | 'bench-team-v1';
  config_id: string;
  config_build_id: string;
  config: ConfigIdentity;
  config_build: Omit<ConfigBuildSpec, 'config_id' | 'config_build_id' | 'config' | 'batch_id' | 'build_flags'>;
  wave_id: string | null;
  inference_block_id: string | null;
  planned_quota_pool_id: string | null;
  start_check: {
    workspace_start: 'fresh_snapshot' | 'reused_worktree' | 'unknown';
    worktree_mode: 'shared';
    expected_base_tree: string;
    start_snapshot: StartSnapshot | null;
    start_prep_failures: number;
    session_start: 'new' | 'resumed' | 'unknown';
    evidence_ref: string;
  };
  relay_base_crosscheck: 'match' | 'mismatch' | 'no_changes';
  relay_chain_check: 'ok' | 'break' | 'not_applicable';
  final_snapshot: { commit: string; tree: string } | null;
  validity: Validity;
  terminal_state: TerminalState | null;
  infra_reason: InfraReason | null;
  failure_class: FailureClass | null;
  quota_pool_concurrency_at_start: number | null;
  error_evidence_ref: string | null;
  process: {
    model_turns: number;
    tool_calls: { by_kind: Record<string, number>; failed: number };
    approvals: {
      total: number;
      human_required: number | null;
      auto: number;
      lead_reviewed: number;
      outside_sandbox: number;
      denied: number;
      unclassified: number;
    };
    approval_event_coverage: 'verified' | 'unknown';
    approval_snapshots: ApprovalSnapshot[];
    clarifications: number;
    autofix_attempts: number;
    resume_retries: number;
    infra_reruns: number;
    contaminated_reruns: number;
  };
  timing: {
    wall_ms_external: number;
    relay_duration_ms: number | null;
  };
  usage_raw: UsageRawEntry[];
  /** Gateway / HOME / Relay harvested billing events before cost rating */
  harvested_usage_events: UsageEvent[];
  runner: {
    runner_version: string;
    state: ExecutionState;
    state_history: Array<{ state: ExecutionState; at: string }>;
    pod: {
      pod_id: string;
      runtime: string;
      host_id: string;
      cpu: number;
      memory_gb: number;
      created_at: string;
      destroyed_at: string | null;
      exit_reason: string | null;
    };
    relay: {
      conversation_id: string | null;
      data_dir_created_at: string;
      server_restarts: number;
    };
    clocks: {
      dispatch_at: string | null;
      first_output_at: string | null;
      end_signal_at: string | null;
      frozen_at: string | null;
    };
    sandbox_probe: { expected: SandboxClass; available: boolean; evidence_ref: string };
    settings_probe: {
      memory: boolean;
      suggestions: boolean;
      background_jobs: boolean;
      chat_titles: boolean;
      generative_ui: boolean;
      run_code: boolean;
      decision_model: boolean;
      evidence_ref: string;
    };
    foreign_model_calls: number | null;
    model_resolved_raw: string[];
    schedule_block: {
      segment: number;
      window_start: string;
      window_end: string;
      violated: boolean;
    };
    network: {
      policy: 'none' | 'mirror' | 'web';
      allow_hosts_ref: string;
      egress_log_ref: string;
      denied_attempts: number;
    };
    home: { overlay_manifest_hash: string; harvest_ref: string | null };
    evidence: {
      events_ref: string;
      approvals_ref: string;
      gateway_ledger_ref: string | null;
      conversation_export_ref: string;
      cli_logs_ref: string | null;
      host_load_ref: string;
      workspace_frozen_tree: string | null;
      workspace_tar_ref: string | null;
      final_diff_ref: string | null;
    };
    controller_outage_overlap: boolean;
    cache_control_applied: { method: string | null; verified: boolean };
    /** Audit flag when Spec §4.2 post-send crosscheck triggers host+wave pause */
    batch_audit_flagged?: boolean;
  };
}

export interface DeterministicCheckResult {
  id: string;
  required: boolean;
  weight: number;
  passed: boolean;
  log_ref: string;
}

export interface RubricJudgeVote {
  judge_id: string;
  judge_version: string;
  level: '0' | '1' | '2' | '3' | 'pass' | 'fail' | 'n/a' | 'cannot_determine';
  evidence: string;
}

export interface RubricCriterionResult {
  criterion_id: string;
  blocking: boolean;
  weight: number;
  judges: RubricJudgeVote[];
  final: 'pass' | 'fail' | 'n/a' | 'cannot_determine' | 0 | 1 | 2 | 3;
  source: 'judge' | 'human';
}

export interface GradeRecord {
  grade_id: string;
  execution_id: string;
  grader_freeze_id: string;
  revision: number;
  rescored: boolean;
  workspace_frozen_tree: string | null;
  d_checks: DeterministicCheckResult[];
  d_pass: boolean | null;
  d_score: number | null;
  rubric: RubricCriterionResult[];
  blocking_ok: boolean | null;
  quality: number | null;
  success: boolean | null;
  integrity: {
    flags: string[];
    scan_version: string;
    judge_verdict: 'clean' | 'suspect' | null;
    human_verdict: 'clean' | 'violation' | null;
  };
  eval_overhead: {
    judge_cost_usd: DecimalString | null;
    judge_billing_identity_ids: string[];
    judge_quota_pool_ids: string[];
    judge_billing_event_ids: string[];
    judge_billing_events_ref: string | null;
    human_audit_minutes: number | null;
    grader_wall_ms: number | null;
    cost_completeness: 'complete' | 'partial' | 'missing';
  };
  human_overrides: Array<{
    at: string;
    reviewer_id: string;
    reason: string;
    previous_revision: number;
  }>;
  content_hash: string;
  created_at: string;
}

export interface CostRecord {
  cost_record_id: string;
  execution_id: string;
  measurement_version: string;
  rate_card_id: string;
  cost_policy_id: string;
  cache_policy_id: string;
  extractor_versions: Record<string, string>;
  source_conflicts: string[];
  usage_events: UsageEvent[];
  cache_control: CacheControl;
  cache_control_evidence_ref: string | null;
  cache_read_input_fraction: number | null;
  batch_warm_cache: BatchWarmCache;
  canonical_n_per_month: number;
  sensitivity_n_per_month: number[];
  price_case_id: string;
  billing_separation_status: 'verified' | 'conflict';
  billing_separation_evidence_ref: string | null;
  cost_api_list_usd: CostValue;
  cost_api_list_cold_usd: CostValue;
  cost_ref_cold_usd: CostValue;
  cost_ref_variable_usd: CostValue;
  cost_ref_fixed_allocation_usd: CostValue;
  cost_ref_usd: CostValue;
  cash_observed_usd: CostValue;
  wall_seconds: number | null;
  human_approvals: number | null;
  cost_generalized_usd: CostValue;
  plan_capacity_status: CapacityStatus;
  price_cases: PriceCaseExecutionCost[];
  budget_guard: {
    calibration_ref: string | null;
    baseline_usd: DecimalString | null;
    cap_usd: DecimalString | null;
    guard_mode: GuardMode;
    guard_comparable: boolean;
    guard_verdict: GuardVerdict;
    budget_eligible: boolean | null;
    cold_resource_cost: CostValue;
    excess_cold_usd: DecimalString | null;
    terminated_by_cap: boolean;
  };
  invariant_violations: string[];
  content_hash: string;
  created_at: string;
}

export interface LogicalSlotResult {
  slot_id: string;
  batch_id: string;
  config_id: string;
  config_build_id: string;
  task_id: string;
  task_set: TaskSet;
  task_family_id: string;
  scenario: ScenarioId;
  difficulty: Difficulty;
  trial_index: number;
  wave_id: string | null;
  inference_block_id: string | null;
  grader_freeze_id: string;
  grade_revision_set: string;
  measurement_version: string;
  executions: string[];
  terminal_execution_id: string | null;
  unresolved: boolean;
  terminal_validity: Validity | null;
  terminal_state: TerminalState | null;
  failure_class: FailureClass | null;
  success: boolean | null;
  quality: number | null;
  d_score: number | null;
  budget_eligible: boolean | null;
  operational_success: boolean;
  conditional_cost_ref_usd: CostValue;
  conditional_cost_ref_cold_usd: CostValue;
  conditional_cost_api_list_usd: CostValue;
  conditional_cost_api_list_cold_usd: CostValue;
  operational_cost_ref_usd: CostValue;
  infra_variable_cost_usd: CostValue;
  contaminated_variable_cost_usd: CostValue;
  infra_executions: number;
  provider_incident_executions: number;
  contaminated_executions: number;
  replacements_infra: number;
  replacements_contaminated: number;
  block_window_violated: boolean;
  price_cases: Record<string, PriceCaseExecutionCost>;
  conditional_wall_seconds: number | null;
  operational_elapsed_seconds: number | null;
  operational_elapsed_source: 'elapsed' | 'sum_executions' | 'missing';
  human_approvals: number | null;
  clarifications: number | null;
  usage_tokens_terminal: {
    input_uncached: number | null;
    cache_read: number | null;
    cache_write: number | null;
    output_nonreasoning: number | null;
    reasoning: number | null;
  } | null;
  cache_read_input_fraction: number | null;
}

// ---------------------------------------------------------------------------
// Batch Plan & Manifest (Runner §6.5, Spec §6.5, §8.6)
// ---------------------------------------------------------------------------

export interface SlotManifestEntry {
  slot_id: string;
  batch_id: string;
  config_id: string;
  config_build_id: string;
  task_id: string;
  task_set: TaskSet;
  task_family_id: string;
  scenario: ScenarioId;
  difficulty: Difficulty;
  trial_index: number;
  run_order: number;
  wave_id: string;
  inference_block_id: string;
  repeat_block_segment: number;
  segment_window_start: string;
  segment_window_end: string;
  planned_quota_pool_id: string;
}

export interface BatchPlan {
  batch_id: string;
  track: Track;
  suite_version: string;
  task_set: TaskSet;
  experiment_id: string | null;
  comparison_set: string[];
  freezes: {
    grader_freeze_id: string;
    cost_policy_id: string;
    rate_card_id: string;
    cache_policy_id: string;
    bench_profile_version: string;
    inference_plan_id: string;
  };
  window: { start: string; end: string };
  schedule_seed: number;
  repeat_block_design: { kind: 'per_task_trial_index'; segments: number };
  pools: Array<{ quota_pool_id: string; config_build_id: string; billing_plan_id: string | null }>;
  pod_spec: { runtime: 'runsc' | 'kata' | 'docker' | 'fake'; cpu: number; memory_gb: number };
  slot_manifest_hash: string;
  experiment_budget_usd: DecimalString | null;
  status: 'draft' | 'locked' | 'running' | 'paused' | 'complete';
  created_at: string;
  locked_at: string | null;
}

export interface BatchSpendStatus {
  batch_id: string;
  batch_spend_limit_usd: DecimalString;
  incurred_committed_usd: CostValue;
  inflight_reserve_usd: CostValue;
  parallel_pool_overhead_usd: CostValue;
  spend_gate: 'dispatch_allowed' | 'limit_reached' | 'spend_unverified';
  spend_evidence_ref: string;
  spent_as_of: string;
  planned_slots: number;
  terminal_slots: number;
}

// ---------------------------------------------------------------------------
// Statistical & Frontier Contracts (Spec Appendix A, Blueprint §3.3)
// ---------------------------------------------------------------------------

export interface CI {
  lower: number | null;
  upper: number | null;
  confidence: number;
  method: string;
  scope: InferenceScope | 'simultaneous_pair' | 'local_cp';
  valid: boolean;
}

export interface Metric {
  estimate: number | null;
  /** Exact decimal string preserved alongside display number for zero-drift backend comparisons */
  exact_estimate?: DecimalString | null;
  coverage: number;
  identification_bounds: [number | null, number | null];
  fixed_suite_ci: CI | null;
  task_cluster_ci: CI | null;
  status: string;
}

export interface ScopeResult {
  comparison_scope_id: string;
  comparison_family_id: string;
  profile: 'bench-v1';
  task_set: 'frontier';
  grader_freeze_id: string;
  config_id: string;
  config_build_id: string;
  track: Track;
  suite_version: string;
  scenario: ScenarioOrComposite;
  difficulty_filter: Difficulty[];
  scenario_weights: Record<ScenarioId, number>;
  rate_card_id: string;
  cost_policy_id: string;
  measurement_version: string;
  cache_policy_id: string;
  price_case_id: string;
  n_per_month: number;
  cache_price: CachePriceMode;
  cost_axis: CostAxis;
  outcome_axis: 'success_rate';
  counts: {
    tasks: number;
    task_families: number;
    repeats_by_task: Record<string, number>;
    independent_units: number | null;
    quota_pools: number;
    planned_quota_pools: number;
    wave_count: number | null;
    independent_time_blocks: number | null;
    batch_window_hours: number;
    planned_slots: number;
    terminal_slots: number;
    infra_executions: number;
    contaminated_executions: number;
    unresolved_slots: number;
    priced_slot_fraction: number;
    budget_eligible_slots: number;
    budget_ineligible_slots: number;
    budget_eligibility_unknown_slots: number;
    priced_fraction_by_terminal_state: Record<string, number | null>;
  };
  metrics: {
    success_rate: Metric;
    quality: Metric;
    quality_given_success: Metric;
    d_score: Metric;
    pass_all_by_k: Record<number, Metric>;
    cost_ref_mean_usd: Metric;
    cost_ref_cold_mean_usd: Metric;
    cost_api_list_mean_usd: Metric;
    cost_api_list_cold_mean_usd: Metric;
    cache_read_input_fraction: Metric;
    cost_generalized_mean_usd: Metric;
    cost_per_success_usd: Metric;
    cost_p50_usd: Metric;
    cost_p95_usd: Metric;
    wall_mean_seconds: Metric;
    wall_p50_seconds: Metric;
    wall_p95_seconds: Metric;
    human_approvals_mean: Metric;
    human_touch_rate: Metric;
    clarifications_mean: Metric;
    integrity_violation_rate: Metric;
    terminal_error_rates: Record<TerminalState, Metric>;
    timeout_rate: Metric;
    budget_ineligible_rate: Metric;
    budget_eligibility_unknown_rate: Metric;
    contaminated_execution_rate: Metric;
    infra_execution_rate: Metric;
    provider_incident_rate: Metric;
    unresolved_slot_rate: Metric;
    operational_success_rate: Metric;
    operational_cost_ref_mean_usd: Metric;
    operational_elapsed_mean_seconds: Metric;
  };
  inference: {
    planned_comparators: string[];
    eligible_comparators: string[];
    excluded_reasons: Record<string, string>;
    analysis_status: 'valid' | 'analysis_invalid';
    budget_eligible: boolean | null;
    point_frontier: boolean | null;
    confirmed_frontier: boolean;
    frontier_inference: FrontierInference;
    inference_scope: InferenceScope;
    frontier_bootstrap_frequency: number | null;
    bootstrap_frequency_min_required: number;
    bootstrap_frequency_by_case: Record<string, number | null>;
    price_case_inference_ref: string;
    local_variance_guard_ref: string | null;
    local_guard_K: number;
    power_validation_ref: string | null;
    power_status: 'verified' | 'insufficient' | 'unverified';
    provisional: boolean;
    flags: string[];
    reference_pool_load_status_by_case: Record<string, 'verified' | 'exceeded' | 'unverified' | 'not_applicable'>;
    reference_pool_load_evidence_ref: string | null;
    pool_diagnostics_ref: string | null;
    wave_diagnostics_ref: string | null;
    resampling_design: 'whole_balanced_block' | 'partial_wave_multiplier_diagnostic' | 'task_cluster' | 'other_validated';
    bootstrap_seed: number;
    bootstrap_draws: number;
    comparisons_ref: string;
    judge_audit_ref: string;
  };
  measured_at: string;
  last_verified_at: string | null;
  review_due_at: string;
  drift_status: DriftStatus;
}

export interface ScopeDescriptor {
  comparison_scope_id: string;
  comparison_family_id: string;
  track: PublicTrack;
  task_set: 'frontier';
  task_source_classes: Array<'private_authored' | 'relay_history_derived'>;
  suite_version: string;
  batch_ids: string[];
  window: { start: string; end: string };
  scenario: ScenarioOrComposite;
  difficulty_filter: Difficulty[];
  scenario_weights: Record<ScenarioId, number>;
  weight_preset: WeightPresetName | null;
  cost_axes: CostAxis[];
  price_cases: Array<{
    price_case_id: string;
    n_per_month: number;
    cache_price: CachePriceMode;
    canonical: boolean;
  }>;
  inference_scopes: InferenceScope[];
  guard_mode: GuardMode;
  registration: 'preregistered' | 'exploratory';
  planned_comparators: string[];
  analysis_status: 'valid' | 'analysis_invalid';
  provisional: boolean;
  scope_flags: string[];
}

export interface ScopeSummary {
  comparison_scope_id: string;
  comparison_family_id: string;
  cost_axis: CostAxis;
  price_case_id: string;
  inference_scope: InferenceScope;
  eligible_comparators: string[];
  excluded_reasons: Record<string, string[]>;
  point_frontier_groups: string[][];
  confirmed_frontier_groups: string[][];
  zero_cost_build_ids: string[];
  min_frequency_across_cases: number | null;
}

export interface ScopeExtension {
  cost_eligibility: {
    all_slots_priced: boolean;
    slot_status_counts: Record<CostStatus, number>;
    missing_reasons: Record<string, number>;
    known_cost_subtotal_usd: DecimalString | null;
    scope_cost_bounds: { lower: DecimalString | null; upper: DecimalString | null };
    capacity_status: CapacityStatus;
    billing_terms: {
      F_p_usd: DecimalString | null;
      period: string | null;
      n_per_month: number;
      overage_rule_ref: string | null;
      rate_card_id: string;
      price_as_of: string;
    };
    cache: {
      cache_control: CacheControl;
      batch_warm_cache: BatchWarmCache;
      cache_read_input_fraction: Metric;
    };
    guard: {
      guard_mode: GuardMode;
      baseline_usd_by_difficulty: Partial<Record<Difficulty, DecimalString | null>>;
      cap_multiplier: 3;
      calibration_status: 'calibrated' | 'uncalibrated';
      exceeded_slots: number;
      unknown_slots: number;
    };
    judge_billing_separation: 'verified' | 'conflict';
  };
  reliability: {
    rate_limited: Metric;
    physical: {
      planned_slots: number;
      executions: number;
      infra_executions: number;
      provider_incident_executions: number;
      contaminated_executions: number;
      replacements_infra: number;
      replacements_contaminated: number;
      unresolved_slots: number;
      block_window_violations: number;
    };
    experiment_spend_known_usd: DecimalString | null;
  };
  integrity: {
    violation_rate: Metric;
    flagged: number;
    human_confirmed: number;
    scan_coverage: number;
    random_audit_coverage: number;
  };
  time_cap: {
    timeout_rate_by_difficulty: Partial<Record<Difficulty, Metric>>;
    time_capped: boolean;
    capped_difficulties: Difficulty[];
  };
  usage_mean_tokens: {
    input_uncached: Metric;
    cache_read: Metric;
    cache_write: Metric;
    output_nonreasoning: Metric;
    reasoning: Metric;
  };
  frontier_witness: {
    point_dominators: string[];
    supported_dominators: string[];
  };
  reproduction_ref: string | null;
}

export type DominanceSupport = 'supports' | 'excludes' | 'undetermined' | 'not_comparable';

export interface PairContrast {
  contrast_id: string;
  comparison_scope_id: string;
  comparison_family_id: string;
  inference_scope: InferenceScope;
  price_case_id: string;
  cost_axis: CostAxis;
  a_build_id: string;
  b_build_id: string;
  direction: 'a_minus_b';
  d_cost: { estimate: number | null; exact_estimate?: DecimalString | null; simultaneous_ci: CI | null };
  d_success: { estimate: number | null; exact_estimate?: DecimalString | null; simultaneous_ci: CI | null };
  evidence_status: 'supported' | 'diagnostic' | 'unavailable';
  support_a_dominates_b: DominanceSupport;
  support_b_dominates_a: DominanceSupport;
  family: { M: number; K: number; alpha_split: string; band_method: string };
  flags: string[];
  local_variance_guard_ref: string | null;
  power_validation_ref: string | null;
}

export interface AnchorResult {
  anchor_result_id: string;
  task_set: 'anchor';
  track: 'P';
  suite_version: string;
  scenario: ScenarioId;
  config_build_id: string;
  anchor_sources: Array<{ source: string; published_at: string }>;
  counts: { tasks: number; planned_slots: number; terminal_slots: number };
  metrics: { success_rate: Metric; quality: Metric; cost_ref_mean_usd: Metric };
  private_minus_anchor_success: Metric | null;
  frontier_fields: 'not_applicable';
  flags: string[];
}

export interface Disclosures {
  tasks: {
    by_scenario: Partial<Record<ScenarioId, number>>;
    by_difficulty: Partial<Record<Difficulty, number>>;
    visibility: 'private';
  };
  execution: {
    time_caps_min: Record<Difficulty, number>;
    resources: string;
    network_policy: string;
    approval_policy_version: string;
    single_shot: true;
    window: { start: string; end: string };
  };
  cost: {
    currency: 'USD';
    rate_card_id: string;
    cost_policy_id: string;
    price_as_of: string;
    canonical_n: number;
    sensitivity_n: number[];
    cache_policy_id: string;
    cost_boundary_note: string;
  };
  grading: {
    grader_freeze_id: string;
    judge_panel_summary: string;
    human_audit: { random: number; mandatory: number; decisive: number; override_rate: number };
  };
  integrity: {
    violation_rate_by_config: Record<string, number>;
    contaminated_executions_by_config: Record<string, number>;
  };
  reliability: {
    rate_limited_share_by_config: Record<string, number>;
    infra_execution_rate: number;
    unresolved_slots: number;
  };
}

export interface FrontierRelease {
  schema_version: 'frontier-release/1';
  release_id: string;
  status: 'draft' | 'published' | 'superseded';
  supersedes: string | null;
  created_at: string;
  profile: 'bench-v1';
  lineage: {
    suite_version: string;
    relay_commit: string;
    bench_profile_version: string;
    grader_freeze_id: string;
    measurement_version: string;
    analysis_id: string;
    batch_ids: string[];
    window: { start: string; end: string };
  };
  configs: ConfigBuildPublic[];
  scope_catalog: ScopeDescriptor[];
  scope_summaries: ScopeSummary[];
  scopes: Array<{ result: ScopeResult; ext: ScopeExtension }>;
  contrasts_ref: string;
  contrasts: PairContrast[];
  price_case_inference_ref: string;
  anchors: AnchorResult[];
  weight_presets: Record<WeightPresetName, Record<ScenarioId, number>>;
  disclosures: Disclosures;
  flags_glossary_ref: string;
  privacy: { contains_private_task_content: false; whitelist_version: string };
}

// ---------------------------------------------------------------------------
// bench-l0/1 & bench-request/1 (Blueprint §3.4–3.5)
// ---------------------------------------------------------------------------

export interface L0Cost {
  metric: Metric;
  status: L0CostStatus;
  bounds: { lower: DecimalString | null; upper: DecimalString | null };
}

export interface L0Build extends ConfigBuildPublic {
  composite_scope_id: string;
  freshness: {
    measured_at: string;
    last_verified_at: string | null;
    review_due_at: string;
    drift_status: DriftStatus;
  };
}

export interface L0Cell {
  cell_id: string;
  config_build_id: string;
  config_id: string;
  scenario: ScenarioId;
  difficulty: 'all' | Difficulty;
  comparison_scope_id: string;
  comparison_family_id: string;
  price_case_id: string;
  inference_scope: 'fixed_suite';
  cost_scope: 'scenario' | 'difficulty';
  p: Metric | null;
  cost_coverage: number;
  quality: Metric | null;
  counts: { n_tasks: number; r_min: number; r_max: number; independent_units: number | null };
  cost: {
    ref: L0Cost;
    ref_cold: L0Cost;
    api_list: L0Cost;
    cps: {
      estimate: number | null;
      status: 'finite' | 'no_observed_success' | 'undefined';
      ci: CI | null;
    };
  };
  usage_mean_tokens: { I: Metric; R: Metric; W: Metric; O: Metric; H: Metric } | null;
  frontier: {
    point_frontier: boolean | null;
    confirmed_frontier: boolean;
    inference: FrontierInference;
    bootstrap_frequency: number | null;
    frequency_by_case: Record<string, number | null>;
    point_dominators: string[];
    supported_dominators: string[];
    dominated_by: Array<{
      witness_config_build_id: string;
      scope_id: string;
      inference: 'supported_dominated' | 'point_only';
    }>;
    contrasts_ref: string;
  };
  process: {
    timeout_rate: Metric;
    time_capped: boolean;
    pass3: Metric | null;
    unresolved_question_rate: Metric;
    infra_execution_rate: Metric;
    provider_incident_rate: Metric;
    unresolved_slot_rate: Metric;
    approvals_mean: Metric;
    wall_p50_seconds: Metric;
    integrity_violation_rate: Metric;
    budget_ineligible_rate: Metric;
    rate_limited: Metric;
  };
  eligibility: {
    budget_eligible: boolean | null;
    all_slots_priced: boolean;
    capacity_status: CapacityStatus;
  };
  flags: string[];
  freshness: {
    measured_at: string;
    last_verified_at: string | null;
    review_due_at: string;
    drift_status: DriftStatus;
  };
}

export interface L0HarnessGap {
  label: 'harness_combination_gap';
  model_resolved_id: string;
  base_build_id: string;
  other_build_id: string;
  harness_pair: [HarnessProvider, HarnessProvider];
  effort_effective_pair: [string, string];
  api_protocol_pair: [ApiProtocol, ApiProtocol];
  d_cost_api_list: { estimate: number | null; simultaneous_ci: CI | null };
  d_success: { estimate: number | null; simultaneous_ci: CI | null };
  flags: string[];
}

export interface BenchL0Export {
  schema_version: 'bench-l0/1';
  release_id: string;
  analysis_id: string;
  generated_at: string;
  header: {
    profile: 'bench-v1';
    track: 'P';
    suite_version: string;
    relay_commit: string;
    bench_profile_version: string;
    grader_freeze_id: string;
    cost_policy_id: string;
    rate_card_id: string;
    price_as_of: string;
    cache_policy_id: string;
    canonical_n: number;
    sensitivity_n: number[];
    status: 'provisional' | 'confirmatory';
    batch_ids: string[];
    window: { start: string; end: string };
  };
  builds: L0Build[];
  cells: L0Cell[];
  track_h: L0HarnessGap[];
}

export type BenchRequestReason = 'review_due' | 'drift_suspected' | 'unmeasured' | 'alias_unresolved' | 'cost_missing' | 'low_coverage';

export interface BenchRequest {
  schema_version: 'bench-request/1';
  request_id: string;
  requested_by: { system: 'routing-profile'; profile_id: string | null };
  target: {
    config_build_id: string | null;
    config_key: {
      harness: HarnessProvider;
      model_id: string;
      effort_requested: string | null;
      model_route: ModelRoute;
      account_class: AccountClass;
    } | null;
  };
  scenario: ScenarioId | null;
  difficulty: Difficulty | null;
  reason: BenchRequestReason;
  priority: 'high' | 'normal' | 'low';
  first_seen_at: string;
  occurrence_count: number;
  created_at: string;
}

export interface BenchRequestStatus {
  request_id: string;
  state: 'received' | 'rejected' | 'queued' | 'scheduled' | 'done' | 'declined';
  action: 'targeted_reproduction' | 'smoke_gate_and_delta' | 'telemetry_fix' | 'none';
  batch_id: string | null;
  decline_reason: string | null;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Presentation Read Models (Part 2 §7.3: frontier-view/1, budget-recommendation/1)
// ---------------------------------------------------------------------------

export interface DecisionConstraint {
  metric: 'quality' | 'pass_all_by_k.3' | 'wall_mean_seconds' | 'wall_p95_seconds' | 'human_approvals_mean' | 'integrity_violation_rate';
  operator: 'gte' | 'lte';
  threshold: DecimalString;
}

export interface FrontierViewRow {
  config: ConfigBuildPublic;
  result: ScopeResult | null;
  ext: ScopeExtension | null;
  x: Metric | null;
  y: Metric | null;
  plot_state: 'eligible_point' | 'diagnostic_only' | 'unknown_coordinate' | 'not_measured';
  exclusion_reasons: string[];
  effective_flags: string[];
  rate_limited: Metric | null;
  display_order: number;
  disclosure_ref: string | null;
}

export interface FrontierViewModel {
  schema_version: 'frontier-view/1';
  release: Pick<FrontierRelease, 'release_id' | 'status' | 'supersedes' | 'created_at' | 'profile' | 'lineage'>;
  source_mode: 'published' | 'historical' | 'exploratory';
  explore_id: string | null;
  scope: {
    comparison_scope_id: string;
    comparison_family_id: string;
    track: Track;
    task_set: 'frontier';
    scenario: ScenarioOrComposite;
    difficulty_filter: Difficulty[];
    scenario_weights: Record<ScenarioId, number>;
    cost_axis: CostAxis;
    outcome_axis: 'success_rate';
    price_case_id: string;
    n_per_month: number;
    cache_price: CachePriceMode;
    inference_scope: InferenceScope;
    cost_policy_id: string;
    rate_card_id: string;
    cache_policy_id: string;
    grader_freeze_id: string;
    measurement_version: string;
    analysis_status: 'valid' | 'analysis_invalid';
    planned_comparator_ids: string[];
    eligible_comparator_ids: string[];
    excluded_reasons: Record<string, string>;
  };
  view_flags: string[];
  rows: FrontierViewRow[];
  point_frontier_groups: string[][];
  confirmed_frontier_groups: string[][];
  zero_cost_build_ids: string[];
  reference_resources: {
    price_cases_ref: string | null;
    comparisons_ref: string | null;
    disclosures_ref: string;
    anchors_ref: string | null;
  };
  warnings: Array<{ code: string; message: string; affected_build_ids: string[] }>;
}

export interface BudgetRecommendation {
  schema_version: 'budget-recommendation/1';
  release_id: string;
  comparison_scope_id: string;
  comparison_family_id: string;
  price_case_id: string;
  cost_axis: CostAxis;
  budget_usd: DecimalString;
  source_mode: 'published' | 'historical' | 'exploratory';
  explore_id: string | null;
  status: 'ready' | 'no_affordable' | 'no_eligible' | 'invalid_scope' | 'unavailable';
  planned_comparator_ids: string[];
  considered_build_ids: string[];
  affordable_build_ids: string[];
  winner_build_ids: string[];
  excluded_reasons: Record<string, string[]>;
  min_considered_cost_usd: DecimalString | null;
  winning_success_rate: number | null;
  flags: string[];
  evaluated_at: string;
}

export interface PairContrastView {
  comparison_scope_id: string;
  comparison_family_id: string;
  inference_scope: InferenceScope;
  price_case_id: string;
  cost_axis: CostAxis;
  a_build_id: string;
  b_build_id: string;
  direction: 'a_minus_b';
  d_cost: { estimate: number | null; simultaneous_ci: CI | null };
  d_success: { estimate: number | null; simultaneous_ci: CI | null };
  evidence_status: 'supported' | 'diagnostic' | 'unavailable';
  case_support: 'supports_a_dominates_b' | 'excludes_a_dominates_b' | 'undetermined' | 'not_comparable';
  reverse_support: 'supports_b_dominates_a' | 'excludes_b_dominates_a' | 'undetermined' | 'not_comparable';
  flags: string[];
  exclusion_reasons: string[];
  local_variance_guard_ref: string | null;
  power_validation_ref: string | null;
}

// ---------------------------------------------------------------------------
// Lead Team Routing Contracts (Routing v1.2 §1–§2: routing-profile/1)
// ---------------------------------------------------------------------------

export type RoutingFlag =
  | 'provisional'
  | 'unpinned'
  | 'time_capped'
  | 'suite_amended'
  | 'high_influence'
  | 'analysis_invalid'
  | 'ci_unreliable'
  | 'cross_batch'
  | 'wide';

export type RoutingPos = 'FC' | 'FP' | 'UN' | 'DM' | 'NC' | 'NA' | 'EX';
export type TrustTier = 'T0' | 'T1' | 'T2' | 'T3' | 'T4';
export type StabilityGrade = 'S1' | 'S2' | 'S3' | 'S?';

export interface Est {
  est: number;
  lo: number | null;
  hi: number | null;
  ci_valid: boolean;
  coverage: number;
}

export interface Money {
  usd: number | null;
  lo: number | null;
  hi: number | null;
  status: L0CostStatus;
}

export interface RoutingCell {
  pos: RoutingPos;
  trust: Exclude<TrustTier, 'T4'>;
  flags: RoutingFlag[];
  provisional_reasons: string[];
  freshness: {
    measured_at: string;
    last_verified_at: string | null;
    review_due_at: string;
    drift_status: DriftStatus;
  };
  scope_id: string;
  point_dominators: string[];
  supported_dominators: string[];
  inference: FrontierInference;
  frontier_freq: number | null;
  p: Est | null;
  q: Est | null;
  cost_ref: Money;
  cost_ref_cold: Money;
  cost_api_list: Money;
  cost_coverage: number;
  budget_eligible: boolean | null;
  usage_mean_tokens: Record<'I' | 'R' | 'W' | 'O' | 'H', { est: number | null; lo: number | null; hi: number | null }> | null;
  cps: { est: number | null; status: 'finite' | 'no_observed_success' | 'undefined' };
  n_tasks: number;
  r: number;
  stab: StabilityGrade;
  by_difficulty: Partial<Record<Difficulty, { p: Est | null; n_tasks: number; usable: boolean; cost_scope: 'scenario' }>>;
  process: {
    timeout_rate: number | null;
    unresolved_question_rate: number | null;
    pass3: Est | null;
    consistency: number | null;
    infra_execution_rate: number | null;
    unresolved_slot_rate: number | null;
    approvals_mean: number | null;
    t_p50_s: number | null;
    integrity_violation_rate: number | null;
    budget_ineligible_rate: number | null;
  };
}

export interface RoutingConfigEntry {
  config_build_id: string;
  config_id: string;
  pool_ordinal: number | null;
  scope_id: string;
  batch_id: string;
  display: string;
  join: {
    harness: HarnessProvider;
    model_id: string;
    model_resolved_id: string | null;
    model_is_alias: boolean;
    model_family: string;
    effort_effective: string;
    effort_requested: string | null;
    model_route: ModelRoute;
    api_protocol: ApiProtocol;
    tool_profile: string;
    account_class: AccountClass;
    harness_version: string | null;
    bin_sha256: string | null;
    sandbox_class: SandboxClass;
  };
  freshness: {
    measured_at: string;
    last_verified_at: string | null;
    review_due_at: string;
    drift_status: DriftStatus;
  };
  flags: RoutingFlag[];
  provisional_reasons: string[];
  trust: Exclude<TrustTier, 'T4'>;
  stability: StabilityGrade;
  strengths: string[];
  weaknesses: string[];
  cells: Partial<Record<ScenarioId, RoutingCell>>;
}

export interface RoutingProfile {
  schema_version: 'routing-profile/1';
  profile_id: string;
  compiled_at: string;
  expires_at: string;
  condition: {
    profile: 'bench-v1';
    track: 'P';
    suite_version: string;
    relay_commit: string;
    bench_profile_version: string;
    grader_freeze_id: string;
    cost_policy_id: string;
    rate_card_id: string;
    price_as_of: string;
    canonical_N: number;
    cache_policy_id: string;
    status: 'provisional' | 'confirmatory';
  };
  scenarios: Array<{ id: ScenarioId; m_s: number; r: number; has_confirmed_frontier: boolean }>;
  configs: RoutingConfigEntry[];
  harness_gaps: L0HarnessGap[];
  model_aliases: Array<{
    provider: HarnessProvider;
    model_option_id: string;
    endpoint?: string;
    model_resolved_id: string;
    observed_at: string;
  }>;
  compile_warnings: string[];
}

export type ReasonCode =
  | 'R-BAL'
  | 'R-TIE-TIER'
  | 'R-TIE-CONT'
  | 'R-TIE-STAB'
  | 'R-TIE-COST'
  | 'R-SOLO'
  | 'R-COLLAB'
  | 'R-REV-L3'
  | 'R-REV-p'
  | 'R-REV-RISK'
  | 'R-REV-Q'
  | 'R-DIV'
  | 'R-EXPLORE'
  | 'R-NC-Q'
  | 'R-LENS-MARGINAL'
  | 'R-FLOOR-RELAXED'
  | 'R-ABSTAIN';

export type RoutingMarker =
  | 'reviewer_safety_override'
  | 'reviewer_unavailable'
  | 'cost_unknown'
  | 'no_data'
  | 'multi_build'
  | 'needs_confirmation'
  | 'no_feasible_assignment'
  | 'over_budget'
  | 'team_cost_unknown';

export interface TaskProfile {
  scenarios: Array<{ id: ScenarioId | `other:${string}`; share: number }>;
  difficulty: Difficulty | 'unknown';
  capabilities: Array<'web' | 'browser' | 'computer_use' | 'mcp' | 'run_code'>;
  risk: 'normal' | 'high';
  confidence: number;
}

export interface AvailableCandidate {
  candidate_id: string;
  provider: HarnessProvider;
  account: string | null;
  account_class: AccountClass;
  model: string;
  model_is_alias?: boolean;
  model_resolved_id?: string | null;
  model_family?: string;
  effort: string | null;
  model_route: ModelRoute;
  harness_version: string | null;
  in_current_team?: boolean;
  is_lead?: boolean;
  /** For marginal_paid lens: explicit quota confirmation (H-R5: unknown never becomes 0) */
  quota_verified_remaining?: boolean;
  quota_near_limit?: boolean;
  known_overage_usd?: number | null;
  capabilities?: Array<'web' | 'browser' | 'computer_use' | 'mcp' | 'run_code'>;
}

export interface RoutingPreference {
  value_mode: 'economy' | 'balanced' | 'quality';
  budget_per_task: number | null;
  p_floor: number | null;
  cost_lens: 'reference' | 'api_list' | 'marginal_paid';
  routing_mode: 'off' | 'advisory' | 'guarded' | 'auto';
  explore: 'off' | 'bench_only' | 'field';
  max_team: number;
  exclude: string[];
  weight_preset?: WeightPresetName;
}

export interface StaffingSuggestion {
  decision_id: string;
  profile_id: string | null;
  policy_version: string;
  routing_mode: 'off' | 'advisory' | 'guarded' | 'auto';
  task: TaskProfile;
  prefs: RoutingPreference;
  members: Array<{
    slot_id: string;
    candidate_id: string;
    kind: 'primary' | 'collaborator' | 'reviewer' | 'explorer';
    provider: HarnessProvider;
    account: string | null;
    model: string;
    effort_requested: string | null;
    effort_effective: string | null;
    scenario: ScenarioId;
    difficulty: Difficulty;
    evidence: null | {
      config_build_id: string;
      scope_id: string;
      tier: 'T1' | 'T2' | 'T3' | 'T4';
      ladder: 'E0' | 'E1' | 'E2' | 'E3';
      prior: 'P1' | 'P2' | 'P3' | null;
      pos: RoutingPos;
      p_tilde: number;
      c_tilde: number | null;
      U: number | null;
      provisional_reasons: string[];
    };
    reasons: ReasonCode[];
    markers: RoutingMarker[];
    alternatives: Array<{ display: string; U: number | null; why_not: string }>;
  }>;
  pending: Array<{
    kind: 'nc_quality' | 'floor_relaxed';
    display: string;
    p_tilde: number;
    note: string;
  }>;
  team_cost: {
    total: number | null;
    parts: Array<{
      item: 'primary' | 'collab' | 'reviewer' | 'plan' | 'classifier' | 'system1' | 'probe';
      usd: number | null;
      source: string;
    }>;
    budget_ok: boolean | null;
  };
  lead_alone: boolean;
  abstained_parts: Array<{ role: 'primary' | 'collaborator' | 'reviewer'; scenario: string; ladder: 'E4' | 'E5' | 'E6' }>;
  bench_requests: BenchRequest[];
}
