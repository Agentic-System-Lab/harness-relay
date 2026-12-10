/**
 * Pilot Suite v0 (`relay-c2o v0.1.0`) task definitions, frozen default RateCard,
 * and frozen default CostPolicy (canonical N=100, sensitivity {20, 100, 300}).
 *
 * NOTE: All prices and baselines here are placeholder design defaults per Spec §8,
 * NOT live vendor pricing or empirical measurements.
 */

import { sha256Object } from '../contracts/hashing.ts';
import {
  DEFAULT_WALL_CLOCK_MIN,
  SCENARIOS,
  type CostPolicy,
  type Difficulty,
  type RateCard,
  type ScenarioId,
  type SuiteDefinition,
  type TaskDefinition,
  type TaskSet,
} from '../contracts/types.ts';

const SCENARIO_META: Record<ScenarioId, { baseRepo: 'B1' | 'B2' | 'B3' | 'B4' | 'B5' | 'B6'; lang: string; summary: string }> = {
  impl: { baseRepo: 'B1', lang: 'typescript', summary: 'Implement new API endpoint & unit tests' },
  debug: { baseRepo: 'B1', lang: 'typescript', summary: 'Reproduce and fix root cause in service handler' },
  refactor_review: {
    baseRepo: 'B1',
    lang: 'typescript',
    summary: 'Behavior-preserving module refactor or PR defect audit',
  },
  automation: { baseRepo: 'B2', lang: 'python', summary: 'Author idempotent CLI/pipeline automation script' },
  legal_contract: {
    baseRepo: 'B3',
    lang: 'markdown',
    summary: 'Review commercial contract against legal playbook and produce clause-cited redlines',
  },
  finance_audit: {
    baseRepo: 'B4',
    lang: 'markdown',
    summary: 'Reconcile financial statements & footnotes, compute verified ratios, and draft memo',
  },
  regulatory_compliance: {
    baseRepo: 'B5',
    lang: 'markdown',
    summary: 'Audit case dossier against closed regulatory/clinical guidelines and list violations',
  },
  business_ops: {
    baseRepo: 'B6',
    lang: 'markdown',
    summary: 'Synthesize closed interview, ticket, and market corpus into structured decision memo or SOP',
  },
};

const HUMAN_MIN_BY_DIFF: Record<Difficulty, { a: number; b: number; med: number }> = {
  L1: { a: 10, b: 12, med: 11 },
  L2: { a: 35, b: 45, med: 40 },
  L3: { a: 120, b: 150, med: 135 },
  L4: { a: 280, b: 320, med: 300 },
};

function makeTask(params: {
  id: string;
  scenario: ScenarioId;
  difficulty: Difficulty;
  set: TaskSet;
  source?: TaskDefinition['source'];
  provenance?: TaskDefinition['provenance'];
}): TaskDefinition {
  const meta = SCENARIO_META[params.scenario];
  const hm = HUMAN_MIN_BY_DIFF[params.difficulty];
  const commit = `commit_${params.id.replace(/[^a-z0-9]/gi, '_')}`;
  const tree = `tree_${params.id.replace(/[^a-z0-9]/gi, '_')}`;
  const source = params.source ?? (params.set === 'anchor' ? 'public_anchor:swe-bench-style-2026' : 'private_authored');
  return {
    task_id: params.id,
    suite: 'relay-c2o',
    suite_version: '0.1.0',
    task_version: 1,
    task_family_id: `${meta.baseRepo}-${params.scenario}-fam`,
    scenario: params.scenario,
    difficulty: params.difficulty,
    human_minutes_estimate: { author_a: hm.a, author_b: hm.b, median: hm.med },
    set: params.set,
    source,
    visibility: params.set === 'anchor' ? 'public_anchor' : 'private',
    ...(params.provenance ? { provenance: params.provenance } : {}),
    created_at: '2026-12-10',
    languages: [meta.lang],
    base_repo: {
      id: meta.baseRepo,
      snapshot_commit: commit,
      expected_base_tree: tree,
      image_digest: `sha256:${sha256Object({ repo: meta.baseRepo, v: '0.1.0' })}`,
    },
    capabilities: { network: 'none', tools: ['edit', 'shell'], extra: [] },
    resources: { cpu: 4, memory_gb: 8 },
    budget: { wall_clock_min: DEFAULT_WALL_CLOCK_MIN[params.difficulty], resource_baseline_usd: null },
    interaction: { mode: 'single_shot', clarification_autoreply: 1 },
    protected_paths: ['tests/**', '.github/**', 'package-lock.json'],
    graders: {
      deterministic: [
        { id: 'acceptance_hidden', cmd: 'npm run test:hidden', required: true, weight: 3 },
        { id: 'regression', cmd: 'npm test', required: true, weight: 2 },
        { id: 'lint', cmd: 'npm run lint', required: false, weight: 1 },
      ],
      rubric: [
        {
          criterion_id: 'spec_compliance',
          description: 'Deliverable satisfies core requirements without side effects',
          blocking: true,
          weight: 1,
        },
        { criterion_id: 'code_quality', description: 'Clarity, maintainability, and edge-case handling', blocking: false, weight: 2 },
        { criterion_id: 'verification_rigor', description: 'Evidence and test coverage quality', blocking: false, weight: 1 },
      ],
    },
    reference: {
      solution: `reference/${params.id}.patch`,
      minutes: hm.med,
      admission: {
        reference_passes: '3/3',
        null_op_fails: true,
        wrong_solution_fails: true,
        rubric_dry_run: true,
        prompt_reviewed: true,
      },
    },
    prompt_md: `Task ${params.id} (${params.scenario}/${params.difficulty}): ${meta.summary}.`,
    canary: `CANARY-${params.id.toUpperCase()}-DO-NOT-LEAK`,
  };
}

/**
 * Full Pilot Suite v0 skeleton (Spec §3.1):
 * - frontier: 8 scenarios x 6 tasks (L1x1, L2x2, L3x2, L4x1) = 48 private tasks
 * - anchor: 8 scenarios x 1 task = 8 public anchors (never enters frontier)
 * - smoke: 8 scenarios x 2 tasks (L1, L2) = 16 private tasks
 * - dev: 8 scenarios x 2 tasks (L3, L4) = 16 private tasks
 * - meta: 8 scenarios x 1 task = 8 Track T meta-eval tasks (strictly rejected from Track P/H)
 */
export function buildPilotSuiteV0(): SuiteDefinition {
  const tasks: TaskDefinition[] = [];
  const frontierDiffs: Difficulty[] = ['L1', 'L2', 'L2', 'L3', 'L3', 'L4'];

  for (const scenario of SCENARIOS) {
    frontierDiffs.forEach((diff, idx) => {
      tasks.push(makeTask({ id: `fr-${scenario}-${String(idx + 1).padStart(2, '0')}`, scenario, difficulty: diff, set: 'frontier' }));
    });
    tasks.push(makeTask({ id: `an-${scenario}-01`, scenario, difficulty: 'L2', set: 'anchor' }));
    tasks.push(makeTask({ id: `sm-${scenario}-01`, scenario, difficulty: 'L1', set: 'smoke' }));
    tasks.push(makeTask({ id: `sm-${scenario}-02`, scenario, difficulty: 'L2', set: 'smoke' }));
    tasks.push(makeTask({ id: `dv-${scenario}-01`, scenario, difficulty: 'L3', set: 'dev' }));
    tasks.push(makeTask({ id: `dv-${scenario}-02`, scenario, difficulty: 'L4', set: 'dev' }));
    tasks.push(makeTask({ id: `mt-${scenario}-01`, scenario, difficulty: 'L2', set: 'meta' }));
  }

  return {
    suite: 'relay-c2o',
    suite_version: '0.1.0',
    content_hash: sha256Object(tasks.map((t) => ({ id: t.task_id, set: t.set, tree: t.base_repo.expected_base_tree }))),
    tasks,
  };
}

/** Placeholder design-default RateCard for offline v1 & unit tests (NOT live vendor pricing). */
export function createDefaultRateCard(lockedAt = '2026-12-09T00:00:00.000Z'): RateCard {
  const entries: RateCard['entries'] = [
    {
      billing_provider: 'anthropic',
      route: '*',
      resolved_model_or_verified_sku: 'claude-opus-4-6-20260205',
      tier: 'standard',
      effective_from: '2026-12-01',
      effective_to: null,
      unit: 'per_1m_tokens',
      bucket_rates: {
        input_uncached: '5',
        cache_read: '0.5',
        cache_write_by_class: { '5m': '6.25', '1h': '10' },
        output_nonreasoning: '25',
        reasoning: '25',
      },
      fixed_fee: '0',
      source_url_or_contract_ref: 'placeholder://rate-card/anthropic-opus',
      source_hash: 'sha256:placeholder_opus',
      verified_at: lockedAt,
    },
    {
      billing_provider: 'anthropic',
      route: '*',
      resolved_model_or_verified_sku: 'claude-sonnet-4-6-20260217',
      tier: 'standard',
      effective_from: '2026-12-01',
      effective_to: null,
      unit: 'per_1m_tokens',
      bucket_rates: {
        input_uncached: '3',
        cache_read: '0.3',
        cache_write_by_class: { '5m': '3.75' },
        output_nonreasoning: '15',
        reasoning: '15',
      },
      fixed_fee: '0',
      source_url_or_contract_ref: 'placeholder://rate-card/anthropic-sonnet',
      source_hash: 'sha256:placeholder_sonnet',
      verified_at: lockedAt,
    },
    {
      billing_provider: 'openai',
      route: '*',
      resolved_model_or_verified_sku: 'gpt-5.2-20261101',
      tier: 'standard',
      effective_from: '2026-12-01',
      effective_to: null,
      unit: 'per_1m_tokens',
      bucket_rates: {
        input_uncached: '2',
        cache_read: '0.2',
        cache_write_by_class: { default: '2.5' },
        output_nonreasoning: '8',
        reasoning: '8',
      },
      fixed_fee: '0',
      source_url_or_contract_ref: 'placeholder://rate-card/openai-gpt',
      source_hash: 'sha256:placeholder_gpt',
      verified_at: lockedAt,
    },
    {
      billing_provider: 'local_gateway',
      route: '*',
      resolved_model_or_verified_sku: 'qwen-3-coder-32b-20261015',
      tier: 'standard',
      effective_from: '2026-12-01',
      effective_to: null,
      unit: 'per_1m_tokens',
      bucket_rates: {
        input_uncached: '0.4',
        cache_read: '0.04',
        cache_write_by_class: { default: '0.5' },
        output_nonreasoning: '1.2',
        reasoning: '1.2',
      },
      fixed_fee: '0',
      source_url_or_contract_ref: 'placeholder://rate-card/local-qwen',
      source_hash: 'sha256:placeholder_qwen',
      verified_at: lockedAt,
    },
    {
      billing_provider: 'zero_verified',
      route: '*',
      resolved_model_or_verified_sku: 'verified-free-model-20261001',
      tier: 'free_verified',
      effective_from: '2026-12-01',
      effective_to: null,
      unit: 'per_1m_tokens',
      bucket_rates: {
        input_uncached: '0',
        cache_read: '0',
        cache_write_by_class: {},
        output_nonreasoning: '0',
        reasoning: '0',
      },
      fixed_fee: '0',
      source_url_or_contract_ref: 'placeholder://rate-card/zero-verified',
      source_hash: 'sha256:placeholder_zero',
      verified_at: lockedAt,
    },
  ];

  const id = `rc_${sha256Object(entries).slice(0, 12)}`;
  return {
    rate_card_id: id,
    currency: 'USD',
    price_as_of_utc: lockedAt,
    locked_at: lockedAt,
    entries,
  };
}

export function createDefaultCostPolicy(rateCardId: string, lockedAt = '2026-12-09T00:00:00.000Z'): CostPolicy {
  const base = {
    rate_card_id: rateCardId,
    cache_policy_id: 'cache-policy/1',
    locked_at: lockedAt,
    canonical_n_per_month: 100,
    sensitivity_n_per_month: [20, 100, 300],
    budget_baseline_usd_by_difficulty: {
      L1: '0.50',
      L2: '1.00',
      L3: '2.50',
      L4: '5.00',
    },
    budget_calibration_status: 'calibrated' as const,
    budget_cap_multiplier: 3 as const,
    subscription_plans: {
      'pro-20-monthly': {
        billing_plan_id: 'pro-20-monthly',
        billing_provider: 'openai',
        period: 'month' as const,
        fixed_fee_usd: '20',
        capacity_by_case: {
          N20_original: { capacity_status: 'verified' as const, overage_usd_per_extra_task: '0', evidence_ref: 'plan://pro20/n20' },
          N20_cold: { capacity_status: 'verified' as const, overage_usd_per_extra_task: '0', evidence_ref: 'plan://pro20/n20-cold' },
          N100_original: { capacity_status: 'verified' as const, overage_usd_per_extra_task: '0', evidence_ref: 'plan://pro20/n100' },
          N100_cold: { capacity_status: 'verified' as const, overage_usd_per_extra_task: '0', evidence_ref: 'plan://pro20/n100-cold' },
          N300_original: { capacity_status: 'verified' as const, overage_usd_per_extra_task: '0', evidence_ref: 'plan://pro20/n300' },
          N300_cold: { capacity_status: 'verified' as const, overage_usd_per_extra_task: '0', evidence_ref: 'plan://pro20/n300-cold' },
        },
      },
      'cursor-unverified': {
        billing_plan_id: 'cursor-unverified',
        billing_provider: 'cursor',
        period: 'month' as const,
        fixed_fee_usd: '20',
        capacity_by_case: {
          N100_original: { capacity_status: 'unverified' as const, evidence_ref: null },
          N100_cold: { capacity_status: 'unverified' as const, evidence_ref: null },
        },
      },
    },
    batch_spend_limit_usd: '500.00',
    frontier_bootstrap_frequency_min: 0.9,
  };

  return {
    ...base,
    cost_policy_id: `cp_${sha256Object(base).slice(0, 12)}`,
  };
}
