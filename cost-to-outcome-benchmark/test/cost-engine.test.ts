import { describe, expect, it } from 'vitest';
import { resolveEffectiveEffort } from '../src/contracts/hashing.ts';
import type { ExecutionRecord, GradeRecord, SlotManifestEntry, UsageEvent } from '../src/contracts/types.ts';
import { assembleLogicalSlotResult, computeExecutionCostRecord, rateUsageEvent } from '../src/cost/costEngine.ts';
import { MeteringGateway } from '../src/cost/gateway.ts';
import { createDefaultCostPolicy, createDefaultRateCard } from '../src/fixtures/pilotTasks.ts';

function makeBaseExecution(overrides: Partial<ExecutionRecord> = {}): ExecutionRecord {
  const now = '2026-12-10T01:00:00.000Z';
  return {
    execution_id: 'exec_test_1',
    slot_id: 'slot_test_1',
    batch_id: 'batch_1',
    task_id: 'fr-impl-01',
    task_set: 'frontier',
    scenario: 'impl',
    difficulty: 'L2',
    trial_index: 1,
    execution_index: 1,
    run_order: 1,
    run_order_actual: 1,
    profile: 'bench-v1',
    config_id: 'cfg_1',
    config_build_id: 'bld_1',
    config: {
      track: 'P',
      harness: 'codex',
      model_route: 'native',
      api_protocol: 'responses',
      model_id: 'gpt-5.2-20261101',
      effort_effective: 'medium',
      tool_profile: 'edit-shell',
    },
    config_build: {
      harness_version: '0.167.0',
      bin_path: '/usr/local/bin/codex',
      bin_sha256: 'sha256_codex',
      model_resolved_id: 'gpt-5.2-20261101',
      model_is_alias: false,
      model_family: 'openai',
      relay_commit: '20f349e',
      bench_profile_version: 'bench-v1@test',
      account_class: 'api_key',
      sandbox_class: 'cli_native',
      effort_requested: 'medium',
      billing_provider: 'openai',
      billing_plan_id: null,
      quota_pool_id: 'pool_agent_1',
      pool_equivalence_id: null,
    },
    wave_id: 'wave_1',
    inference_block_id: 'wave_1',
    planned_quota_pool_id: 'pool_agent_1',
    start_check: {
      workspace_start: 'fresh_snapshot',
      worktree_mode: 'shared',
      expected_base_tree: 'tree_base',
      start_snapshot: { commit: 'snap1', tree: 'tree_base', parent: 'commit1', source: 'runner_presend', taken_at: now },
      start_prep_failures: 0,
      session_start: 'new',
      evidence_ref: 'cas://start',
    },
    relay_base_crosscheck: 'match',
    relay_chain_check: 'not_applicable',
    final_snapshot: { commit: 'snap2', tree: 'tree_final' },
    validity: 'valid',
    terminal_state: 'completed',
    infra_reason: null,
    failure_class: null,
    quota_pool_concurrency_at_start: 1,
    error_evidence_ref: null,
    process: {
      model_turns: 2,
      tool_calls: { by_kind: { edit: 1 }, failed: 0 },
      approvals: { total: 1, human_required: 1, auto: 0, lead_reviewed: 0, outside_sandbox: 0, denied: 0, unclassified: 0 },
      approval_event_coverage: 'verified',
      approval_snapshots: [],
      clarifications: 0,
      autofix_attempts: 0,
      resume_retries: 0,
      infra_reruns: 0,
      contaminated_reruns: 0,
    },
    timing: { wall_ms_external: 20_000, relay_duration_ms: 19_500 },
    usage_raw: [
      {
        attempt: 1,
        adapter: 'codex',
        input_tokens: 100_000,
        output_tokens: 10_000,
        cost_usd: 0.99, // Deliberately fake CLI USD estimate — MUST NOT be used as C_list (T4)
        usd_source: 'cli_estimate',
        ai_credits: null,
        usage_complete: true,
        raw_event_refs: [],
      },
    ],
    harvested_usage_events: [
      {
        event_id: 'evt_shared_1',
        attempt: 1,
        component: 'member',
        billing_identity_id: 'bid_agent_1',
        quota_pool_id: 'pool_agent_1',
        billing_provider: 'openai',
        model_sku: 'gpt-5.2-20261101',
        billing_plan_id: null,
        tariff_key: 'standard',
        usage_semantics_version: 'codex-usage/1',
        evidence_ref: 'cas://gw',
        normalized: {
          input_uncached: 70_000,
          cache_read: 20_000,
          cache_write_by_class: { default: 10_000 },
          output_nonreasoning: 6_000,
          reasoning: 4_000,
          credits_by_class: null,
        },
        cache_evidence_ref: null,
        batch_warm_cache: 'possible',
      },
    ],
    runner: {
      runner_version: 'c2o-runner/0.1.0',
      state: 'done',
      state_history: [],
      pod: {
        pod_id: 'p1',
        runtime: 'fake',
        host_id: 'h1',
        cpu: 4,
        memory_gb: 8,
        created_at: now,
        destroyed_at: now,
        exit_reason: 'completed',
      },
      relay: { conversation_id: 'c1', data_dir_created_at: now, server_restarts: 0 },
      clocks: { dispatch_at: now, first_output_at: now, end_signal_at: now, frozen_at: now },
      sandbox_probe: { expected: 'cli_native', available: true, evidence_ref: 'cas://s' },
      settings_probe: {
        memory: false,
        suggestions: false,
        background_jobs: false,
        chat_titles: false,
        generative_ui: false,
        run_code: false,
        decision_model: false,
        evidence_ref: 'cas://set',
      },
      foreign_model_calls: 0,
      model_resolved_raw: ['gpt-5.2-20261101'],
      schedule_block: { segment: 1, window_start: now, window_end: now, violated: false },
      network: { policy: 'none', allow_hosts_ref: 'cas://a', egress_log_ref: 'cas://e', denied_attempts: 0 },
      home: { overlay_manifest_hash: 'h', harvest_ref: null },
      evidence: {
        events_ref: 'cas://ev',
        approvals_ref: 'cas://ap',
        gateway_ledger_ref: 'cas://gw',
        conversation_export_ref: 'cas://ce',
        cli_logs_ref: null,
        host_load_ref: 'cas://hl',
        workspace_frozen_tree: 'tree_final',
        workspace_tar_ref: 'cas://tar',
        final_diff_ref: 'cas://diff',
      },
      controller_outage_overlap: false,
      cache_control_applied: { method: null, verified: false },
    },
    ...overrides,
  };
}

describe('Cost Engine, CI-1..CI-6 Invariants, Bounds, and Gateway', () => {
  const rateCard = createDefaultRateCard();
  const costPolicy = createDefaultCostPolicy(rateCard.rate_card_id);

  it('reuses Relay endpointEffort() directly for effort_effective (T2)', () => {
    expect(resolveEffectiveEffort('grok', 'endpoint', 'high')).toBe('dropped');
    expect(resolveEffectiveEffort('codex', 'endpoint', 'xhigh')).toBe('medium');
    expect(resolveEffectiveEffort('claude', 'endpoint', 'high')).toBe('high');
    expect(resolveEffectiveEffort('claude', 'native', null)).toBe('cli_default');
  });

  it('enforces CI-1, CI-2, CI-5, CI-6 on synthetic ledger', () => {
    const exec = makeBaseExecution();

    // CI-2: Duplicate event_id in both Gateway and HOME harvest counted ONCE (0.249, NOT 0.498)
    const dupRes = computeExecutionCostRecord({
      execution: exec,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv1',
      gateway_events: exec.harvested_usage_events,
      home_harvest_events: exec.harvested_usage_events,
      judge_quota_pool_ids: new Set(['pool_judge_isolated']),
      judge_billing_identity_ids: new Set(['bid_judge_isolated']),
    });
    expect(dupRes.cost_ref_usd.status).toBe('rated');
    expect(dupRes.cost_ref_usd.value).toBe('0.249');
    expect(dupRes.cost_ref_cold_usd.value).toBe('0.28');
    expect(dupRes.billing_separation_status).toBe('verified');

    // CI-1: usage_raw diverges > 1% from usage_events -> conflict (never picks cheaper)
    const conflictExec = makeBaseExecution({
      usage_raw: [{ ...exec.usage_raw[0], input_tokens: 150_000 }],
    });
    const conflictRes = computeExecutionCostRecord({
      execution: conflictExec,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv1',
    });
    expect(conflictRes.cost_ref_usd.status).toBe('conflict');
    expect(conflictRes.cost_ref_usd.value).toBeNull();

    // CI-5: Judge quota_pool_id collides with agent pool -> conflict!
    const judgeCollide = computeExecutionCostRecord({
      execution: exec,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv1',
      judge_quota_pool_ids: new Set(['pool_agent_1']),
      judge_billing_identity_ids: new Set(['bid_judge_isolated']),
    });
    expect(judgeCollide.billing_separation_status).toBe('conflict');
    expect(judgeCollide.cost_ref_usd.status).toBe('conflict');

    // CI-6: Lead/plan event inside Track P -> conflict!
    const foreignExec = makeBaseExecution({
      harvested_usage_events: [
        ...exec.harvested_usage_events,
        { ...exec.harvested_usage_events[0], event_id: 'evt_lead_leak', component: 'lead' },
      ],
    });
    const foreignRes = computeExecutionCostRecord({
      execution: foreignExec,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv1',
    });
    expect(foreignRes.invariant_violations.some((v) => v.includes('CI-6'))).toBe(true);
    expect(foreignRes.cost_ref_usd.status).toBe('conflict');
  });

  it('enforces CI-3 & CI-4: excludes infra/contaminated replacements from conditional_cost_ref_usd and amortizes subscription once', () => {
    const subExec1Infra = makeBaseExecution({
      execution_id: 'exec_infra_1',
      execution_index: 1,
      validity: 'infra_error',
      terminal_state: null,
      infra_reason: 'A_eval_infra',
      config_build: {
        ...makeBaseExecution().config_build,
        account_class: 'subscription',
        billing_plan_id: 'pro-20-monthly',
      },
    });
    const subExec2Valid = makeBaseExecution({
      execution_id: 'exec_valid_2',
      execution_index: 2,
      validity: 'valid',
      terminal_state: 'completed',
      config_build: {
        ...makeBaseExecution().config_build,
        account_class: 'subscription',
        billing_plan_id: 'pro-20-monthly',
      },
    });

    const c1 = computeExecutionCostRecord({
      execution: subExec1Infra,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv1',
    });
    const c2 = computeExecutionCostRecord({
      execution: subExec2Valid,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv1',
    });

    const g2: GradeRecord = {
      grade_id: 'g2',
      execution_id: 'exec_valid_2',
      grader_freeze_id: 'gf1',
      revision: 1,
      rescored: false,
      workspace_frozen_tree: 'tree_final',
      d_checks: [],
      d_pass: true,
      d_score: 1,
      rubric: [],
      blocking_ok: true,
      quality: 0.9,
      success: true,
      integrity: { flags: [], scan_version: 'integrity-scan/1', judge_verdict: 'clean', human_verdict: null },
      eval_overhead: {
        judge_cost_usd: '0.01',
        judge_billing_identity_ids: ['bid_j'],
        judge_quota_pool_ids: ['pool_j'],
        judge_billing_event_ids: ['je1'],
        judge_billing_events_ref: null,
        human_audit_minutes: null,
        grader_wall_ms: 500,
        cost_completeness: 'complete',
      },
      human_overrides: [],
      content_hash: 'hash_g2',
      created_at: '2026-12-10T01:05:00.000Z',
    };

    const slot: SlotManifestEntry = {
      slot_id: 'slot_test_1',
      batch_id: 'batch_1',
      config_id: 'cfg_1',
      config_build_id: 'bld_1',
      task_id: 'fr-impl-01',
      task_set: 'frontier',
      task_family_id: 'fam1',
      scenario: 'impl',
      difficulty: 'L2',
      trial_index: 1,
      run_order: 1,
      wave_id: 'wave_1',
      inference_block_id: 'wave_1',
      repeat_block_segment: 1,
      segment_window_start: '2026-12-10T00:00:00.000Z',
      segment_window_end: '2026-12-11T00:00:00.000Z',
      planned_quota_pool_id: 'pool_agent_1',
    };

    const sr = assembleLogicalSlotResult({
      slot,
      executions: [subExec1Infra, subExec2Valid],
      gradesByExecutionId: new Map([['exec_valid_2', g2]]),
      costsByExecutionId: new Map([
        ['exec_infra_1', c1],
        ['exec_valid_2', c2],
      ]),
      grader_freeze_id: 'gf1',
      measurement_version: 'mv1',
    });

    // Conditional cost = 1x F/N ($20/100 = $0.20), NOT 2x!
    expect(sr.conditional_cost_ref_usd.status).toBe('allocated');
    expect(sr.conditional_cost_ref_usd.value).toBe('0.2');
    expect(sr.operational_cost_ref_usd.value).toBe('0.2');
    expect(sr.infra_executions).toBe(1);
    expect(sr.replacements_infra).toBe(1);
    expect(sr.success).toBe(true);
  });

  it('computes Spec §8.2 identification bounds [0.02, 0.20] when input cache split is unknown', () => {
    const ev: UsageEvent = {
      event_id: 'evt_unsplit',
      attempt: 1,
      component: 'member',
      billing_identity_id: 'bid_1',
      quota_pool_id: 'pool_1',
      billing_provider: 'openai',
      model_sku: 'gpt-5.2-20261101',
      billing_plan_id: null,
      tariff_key: 'standard',
      usage_semantics_version: 'test/1',
      evidence_ref: null,
      normalized: {
        input_uncached: null,
        cache_read: null,
        cache_write_by_class: null,
        output_nonreasoning: 0,
        reasoning: 0,
        credits_by_class: null,
        input_total_known: 100_000,
        input_total_includes: ['input_uncached', 'cache_read'],
      },
      cache_evidence_ref: null,
      batch_warm_cache: 'unknown',
    };
    const rated = rateUsageEvent(ev, rateCard, 'native');
    expect(rated.original.status).toBe('bounded');
    expect(rated.original.value).toBeNull();
    expect(rated.original.lower).toBe('0.02');
    expect(rated.original.upper).toBe('0.2');
  });

  it('matches Spec §11.7 Example 2b: posthoc cold > B_d sets budget_eligible=false without altering success', () => {
    const tightPolicy = {
      ...costPolicy,
      // B_d = 3 * 0.08666... -> use baseline 0.086 so cap = 0.258 USD (< 0.28 cold, > 0.249 warm!)
      budget_baseline_usd_by_difficulty: { L1: '0.086', L2: '0.086', L3: '0.086', L4: '0.086' },
    };
    const exec = makeBaseExecution();
    const costRec = computeExecutionCostRecord({
      execution: exec,
      track: 'P',
      rate_card: rateCard,
      cost_policy: tightPolicy,
      measurement_version: 'mv1',
    });

    expect(costRec.cost_ref_usd.value).toBe('0.249');
    expect(costRec.cost_ref_cold_usd.value).toBe('0.28');
    expect(costRec.budget_guard.guard_mode).toBe('posthoc');
    expect(costRec.budget_guard.guard_verdict).toBe('exceeded');
    expect(costRec.budget_guard.budget_eligible).toBe(false);
    expect(costRec.budget_guard.terminated_by_cap).toBe(false);
    // Original terminal_state stays 'completed'
    expect(exec.terminal_state).toBe('completed');
  });

  it('enforces verifiable Track H hard cap and judge billing pool isolation in MeteringGateway', () => {
    const gw = new MeteringGateway();
    gw.setHardCap('exec_h1', '0.30');

    expect(gw.checkHardCapPreflight('exec_h1', '0.15').allowed).toBe(true);
    gw.recordResponse({
      execution_id: 'exec_h1',
      attempt: 1,
      component: 'member',
      protocol: 'messages',
      billing_identity_id: 'bid_h',
      quota_pool_id: 'pool_h',
      billing_provider: 'local_gateway',
      model_resolved_raw: 'qwen-3-coder-32b-20261015',
      http_status: 200,
      rate_limit_headers: {},
      normalized: {
        input_uncached: 50_000,
        cache_read: 0,
        cache_write_by_class: {},
        output_nonreasoning: 5_000,
        reasoning: 0,
        credits_by_class: null,
      },
      cold_cost_usd: '0.20',
      cache_stripped: true,
    });
    // Judge call on separate pool must NEVER count toward member hard cap
    gw.recordResponse({
      execution_id: 'exec_h1',
      attempt: 1,
      component: 'judge',
      protocol: 'messages',
      billing_identity_id: 'bid_judge',
      quota_pool_id: 'pool_judge',
      billing_provider: 'anthropic',
      model_resolved_raw: 'claude-sonnet-4-6-20260217',
      http_status: 200,
      rate_limit_headers: {},
      normalized: {
        input_uncached: 100_000,
        cache_read: 0,
        cache_write_by_class: {},
        output_nonreasoning: 10_000,
        reasoning: 0,
        credits_by_class: null,
      },
      cold_cost_usd: '0.50',
      cache_stripped: true,
    });

    // Cumulative member cold spend is still 0.20 -> +0.08 allowed, +0.15 rejected!
    expect(gw.checkHardCapPreflight('exec_h1', '0.08').allowed).toBe(true);
    expect(gw.checkHardCapPreflight('exec_h1', '0.15').allowed).toBe(false);

    expect(
      gw.verifyJudgeBillingSeparation(new Set(['pool_h']), new Set(['bid_h']), new Set(['pool_judge']), new Set(['bid_judge'])).status,
    ).toBe('verified');
    expect(
      gw.verifyJudgeBillingSeparation(new Set(['pool_h']), new Set(['bid_h']), new Set(['pool_h']), new Set(['bid_judge'])).status,
    ).toBe('conflict');
  });
});
