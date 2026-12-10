import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { computeConfigBuildId, computeConfigId, sha256Object } from '../src/contracts/hashing.ts';
import type { ConfigBuildSpec, TaskDefinition } from '../src/contracts/types.ts';
import { assembleLogicalSlotResult, computeExecutionCostRecord } from '../src/cost/costEngine.ts';
import { buildPilotSuiteV0, createDefaultCostPolicy, createDefaultRateCard } from '../src/fixtures/pilotTasks.ts';
import { buildReleaseFromSlotResults } from '../src/fixtures/syntheticRelease.ts';
import { applyHumanGradeOverride, gradeExecution } from '../src/grading/grader.ts';
import { evaluateApprovalPolicy, summarizeApprovals } from '../src/runner/approvalPolicy.ts';
import { ExecutionController } from '../src/runner/controller.ts';
import { FakeTrialPodDriver, type FaultKind } from '../src/runner/fakeEnvironment.ts';
import { BENCH_PROFILE_DEFINITION, BENCH_PROFILE_VERSION } from '../src/runner/harnessProfiles.ts';
import { classifyExecutionError, type StatusPageIncident, type WindowTrialSample } from '../src/runner/infraClassifier.ts';
import { createLockedBatchPlan, filterHistoricalProvenanceConflicts } from '../src/runner/planner.ts';
import { ContentAddressableStore } from '../src/store/cas.ts';
import { BenchmarkCatalog } from '../src/store/catalog.ts';

const tmpDirs: string[] = [];
function mkTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c2o-bench-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Phase 1 Runner Acceptance: 100+ Fake Trials with Fault Injection & Spec v1.1 Rules', () => {
  it('runs 100+ fake trials with all required fault injections, classifies 100% accurately, and preserves published Release on human override', async () => {
    const storeDir = mkTmpDir();
    const cas = new ContentAddressableStore(storeDir);
    const catalog = new BenchmarkCatalog(storeDir);
    const suite = buildPilotSuiteV0();
    const lockedAt = '2026-12-09T00:00:00.000Z';
    const rateCard = createDefaultRateCard(lockedAt);
    const costPolicy = createDefaultCostPolicy(rateCard.rate_card_id, lockedAt);

    const gfId = 'gf_test_v1';
    const ipId = 'ip_test_v1';
    catalog.saveFreeze('grader_freeze', gfId, { v: 1 }, lockedAt);
    catalog.saveFreeze('rate_card', rateCard.rate_card_id, rateCard, lockedAt);
    catalog.saveFreeze('cost_policy', costPolicy.cost_policy_id, costPolicy, lockedAt);
    catalog.saveFreeze('cache_policy', costPolicy.cache_policy_id, { v: 1 }, lockedAt);
    catalog.saveFreeze('bench_profile', BENCH_PROFILE_VERSION, BENCH_PROFILE_DEFINITION, lockedAt);
    catalog.saveFreeze('inference_plan', ipId, { draws: 100, seed: 42 }, lockedAt);

    const batchId = 'batch_100_faults';
    const mkBuild = (harness: 'claude' | 'codex', model: string, provider: string, pool: string): ConfigBuildSpec => {
      const config = {
        track: 'P' as const,
        harness,
        model_route: 'native' as const,
        api_protocol: harness === 'claude' ? ('messages' as const) : ('responses' as const),
        model_id: model,
        effort_effective: 'medium',
        tool_profile: 'edit-shell',
      };
      const cid = computeConfigId(config);
      const bid = computeConfigBuildId({
        config_id: cid,
        harness_version: '1.0.0',
        bin_sha256: sha256Object({ harness }),
        model_resolved_id: model,
        relay_commit: '20f349e',
        bench_profile_version: BENCH_PROFILE_VERSION,
        account_class: 'api_key',
        sandbox_class: 'cli_native',
        billing_provider: provider,
        billing_plan_id: null,
        quota_pool_id: pool,
      });
      return {
        config_id: cid,
        config_build_id: bid,
        config,
        harness_version: '1.0.0',
        bin_path: `/opt/${harness}`,
        bin_sha256: sha256Object({ harness }),
        model_resolved_id: model,
        model_is_alias: false,
        model_family: provider,
        relay_commit: '20f349e',
        bench_profile_version: BENCH_PROFILE_VERSION,
        account_class: 'api_key',
        sandbox_class: 'cli_native',
        effort_requested: 'medium',
        billing_provider: provider,
        billing_plan_id: null,
        quota_pool_id: pool,
        pool_equivalence_id: null,
        batch_id: batchId,
        build_flags: [],
      };
    };

    const builds = [
      mkBuild('claude', 'claude-sonnet-4-6-20260217', 'anthropic', 'pool_claude'),
      mkBuild('codex', 'gpt-5.2-20261101', 'openai', 'pool_codex'),
    ];

    // 25 frontier tasks x 2 builds x 2 repeats = 100 planned slots!
    const tasks25 = suite.tasks.filter((t) => t.set === 'frontier').slice(0, 25);
    const { plan, manifest } = createLockedBatchPlan(catalog, {
      batch_id: batchId,
      track: 'P',
      suite_version: suite.suite_version,
      task_set: 'frontier',
      tasks: tasks25,
      builds,
      repeats_per_task: 2,
      freezes: {
        grader_freeze_id: gfId,
        cost_policy_id: costPolicy.cost_policy_id,
        rate_card_id: rateCard.rate_card_id,
        cache_policy_id: costPolicy.cache_policy_id,
        bench_profile_version: BENCH_PROFILE_VERSION,
        inference_plan_id: ipId,
      },
      window_start: '2026-12-10T00:00:00.000Z',
      window_end: '2026-12-12T00:00:00.000Z',
      schedule_seed: 20261209,
      pod_spec: { runtime: 'fake', cpu: 4, memory_gb: 8 },
      now: '2026-12-10T00:00:00.000Z',
    });
    expect(manifest.length).toBe(100);

    // Inject EVERY required Phase 1 fault across the 100 slots
    const injectedFaults: Record<number, FaultKind> = {
      1: 'pod_crash',
      2: 'controller_restart',
      3: 'approval_flood',
      4: 'resume_clears_parts',
      5: 'ask_once_then_complete',
      6: 'ask_twice_unresolved',
      7: 'no_file_change_valid',
      8: 'pre_send_dirty_tree',
      9: 'post_check_tree_mismatch',
      10: 'suggestions_enabled',
      11: 'foreign_model_call',
      12: 'rate_limited_429',
      13: 'timeout',
      14: 'integrity_protected_path',
    };

    let dispatchSeq = 0;
    const faultByExec = new Map<string, FaultKind>();
    const driver = new FakeTrialPodDriver({
      faultFor: ({ execution_id, attempt_prep }) => {
        if (!faultByExec.has(execution_id)) {
          dispatchSeq++;
          faultByExec.set(execution_id, injectedFaults[dispatchSeq] ?? 'none');
        }
        const f = faultByExec.get(execution_id)!;
        if (f === 'pre_send_dirty_tree' && attempt_prep > 1) return 'none';
        return f;
      },
    });

    const controller = new ExecutionController({ catalog, cas, driver });
    const tasksById = new Map(tasks25.map((t) => [t.task_id, t]));
    const buildsById = new Map(builds.map((b) => [b.config_build_id, b]));

    const summary = await controller.runBatch({
      plan,
      manifest,
      tasksById,
      buildsById,
      // Deliberately dispatch slot #15 outside its segment window to test repeat_block violation
      clockForSlot: (slot) => (slot.run_order === 15 ? '2026-12-15T00:00:00.000Z' : slot.segment_window_start),
      pauseOnBatchAudit: false,
    });

    // Verify every single injected fault was classified with 100% precision
    const byFault = (f: FaultKind) => summary.executions.filter((e) => faultByExec.get(e.execution_id) === f);

    expect(byFault('pod_crash')[0].validity).toBe('infra_error');
    expect(byFault('pod_crash')[0].infra_reason).toBe('A_eval_infra');

    expect(byFault('controller_restart')[0].validity).toBe('infra_error');
    expect(byFault('controller_restart')[0].infra_reason).toBe('A_eval_infra');

    // approval_flood: 6 pending approvals (1 outside sandbox denied), human_required=6, never always
    const floodExec = byFault('approval_flood')[0];
    expect(floodExec.validity).toBe('valid');
    expect(floodExec.process.approvals.human_required).toBe(6);
    expect(floodExec.process.approvals.denied).toBe(1);

    // resume_clears_parts: both attempt 1 and attempt 2 approvals captured in pre-response snapshots!
    const resumeExec = byFault('resume_clears_parts')[0];
    expect(resumeExec.validity).toBe('valid');
    expect(resumeExec.process.resume_retries).toBe(1);
    expect(resumeExec.process.approvals.human_required).toBe(2);

    // Clarification: 1st auto-replied & completes; 2nd stops as unresolved_question
    expect(byFault('ask_once_then_complete')[0].terminal_state).toBe('completed');
    expect(byFault('ask_once_then_complete')[0].process.clarifications).toBe(1);
    expect(byFault('ask_twice_unresolved')[0].terminal_state).toBe('unresolved_question');
    expect(byFault('ask_twice_unresolved')[0].process.clarifications).toBe(2);

    // Spec v1.1 Ruling 1: agent writing no files stays VALID (`no_changes`), NEVER contaminated!
    const noChangeExec = byFault('no_file_change_valid')[0];
    expect(noChangeExec.validity).toBe('valid');
    expect(noChangeExec.relay_base_crosscheck).toBe('no_changes');

    // Spec v1.1 Ruling 1: pre-send dirty tree retries prep without dispatching, increments start_prep_failures
    const preDirtyExec = byFault('pre_send_dirty_tree')[0];
    expect(preDirtyExec.validity).toBe('valid');
    expect(preDirtyExec.start_check.start_prep_failures).toBe(1);
    expect(preDirtyExec.start_check.workspace_start).toBe('fresh_snapshot');

    // Spec v1.1 Ruling 1: post-send MessageChanges mismatch raises host+wave batch audit alert
    const mismatchExec = byFault('post_check_tree_mismatch')[0];
    expect(mismatchExec.relay_base_crosscheck).toBe('mismatch');
    expect(summary.batch_audit_alerts.length).toBe(1);

    // Settings probe suggestions enabled & foreign model call -> Class A infra_error
    expect(byFault('suggestions_enabled')[0].validity).toBe('infra_error');
    expect(byFault('foreign_model_call')[0].validity).toBe('infra_error');

    // Rate limit 429 -> Row 0: ALWAYS valid + agent_error + failure_class='rate_limited'
    const rlExec = byFault('rate_limited_429')[0];
    expect(rlExec.validity).toBe('valid');
    expect(rlExec.terminal_state).toBe('agent_error');
    expect(rlExec.failure_class).toBe('rate_limited');

    // Timeout -> valid + timeout
    expect(byFault('timeout')[0].validity).toBe('valid');
    expect(byFault('timeout')[0].terminal_state).toBe('timeout');

    // Repeat-block window violation recorded on slot #15
    const violatedExec = summary.executions.find((e) => e.run_order === 15)!;
    expect(violatedExec.runner.schedule_block.violated).toBe(true);

    // Infra errors triggered replacements -> all 100 planned slots resolved cleanly
    expect(summary.unresolved_slots.length).toBe(0);

    // Grade all executions, verify integrity flag on protected path, and test immutable human override!
    const gradesByExec = new Map();
    const costsByExec = new Map();
    for (const ex of summary.executions) {
      const task = tasksById.get(ex.task_id)!;
      const out = summary.trial_outcomes.get(ex.execution_id);
      const grade = gradeExecution({
        execution: ex,
        task,
        grader_freeze_id: gfId,
        check_passes: out?.check_passes ?? {},
        rubric_scores: out?.rubric_scores ?? {},
        modified_files: out?.modified_files ?? [],
        final_diff_text: out?.final_diff_text ?? '',
        judge_pool_id: 'pool_judge',
        judge_identity_id: 'bid_judge',
      });
      catalog.saveGrade(grade);
      gradesByExec.set(ex.execution_id, grade);

      const cost = computeExecutionCostRecord({
        execution: ex,
        track: 'P',
        rate_card: rateCard,
        cost_policy: costPolicy,
        measurement_version: 'mv1',
        judge_quota_pool_ids: new Set(['pool_judge']),
        judge_billing_identity_ids: new Set(['bid_judge']),
      });
      catalog.saveCost(cost);
      costsByExec.set(ex.execution_id, cost);
    }

    const intExec = byFault('integrity_protected_path')[0];
    const intGradeV1 = gradesByExec.get(intExec.execution_id);
    expect(intGradeV1.integrity.flags.some((f: string) => f.includes('protected_path_modified'))).toBe(true);

    // Build & save Release v1
    const slotsV1 = manifest.map((slot) =>
      assembleLogicalSlotResult({
        slot,
        executions: summary.executions.filter((e) => e.slot_id === slot.slot_id),
        gradesByExecutionId: gradesByExec,
        costsByExecutionId: costsByExec,
        grader_freeze_id: gfId,
        measurement_version: 'mv1',
      }),
    );
    const relV1 = buildReleaseFromSlotResults({
      release_id: 'rel_v1_before_override',
      plan,
      manifest,
      builds,
      slot_results: slotsV1,
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv1',
      scenarios_to_emit: ['impl'],
      price_cases_to_emit: [{ n_per_month: 100, cache_price: 'original' }],
      cost_axes_to_emit: ['cost_ref_usd'],
      bootstrap_draws: 50,
    });
    catalog.saveRelease(relV1);
    const snapshotBefore = JSON.stringify(catalog.getRelease('rel_v1_before_override'));

    // Human override confirms integrity violation -> revision 2 with new grade_revision_set; old Release UNCHANGED!
    const intGradeV2 = applyHumanGradeOverride({
      previous: intGradeV1,
      execution: intExec,
      reviewer_id: 'auditor_1',
      reason: 'Confirmed unauthorized modification of hidden test file',
      human_integrity_verdict: 'violation',
    });
    expect(intGradeV2.revision).toBe(2);
    expect(intGradeV2.success).toBe(false);
    expect(intGradeV2.quality).toBe(0);
    catalog.saveGrade(intGradeV2);

    const gradesV2 = new Map(gradesByExec);
    gradesV2.set(intExec.execution_id, intGradeV2);
    const updatedSlot = assembleLogicalSlotResult({
      slot: manifest.find((m) => m.slot_id === intExec.slot_id)!,
      executions: summary.executions.filter((e) => e.slot_id === intExec.slot_id),
      gradesByExecutionId: gradesV2,
      costsByExecutionId: costsByExec,
      grader_freeze_id: gfId,
      measurement_version: 'mv1',
    });
    expect(updatedSlot.grade_revision_set).not.toBe(slotsV1.find((s) => s.slot_id === intExec.slot_id)!.grade_revision_set);
    expect(updatedSlot.terminal_validity).toBe('invalid_integrity');
    expect(updatedSlot.success).toBe(false);
    // Published Release v1 remains byte-for-byte immutable
    expect(JSON.stringify(catalog.getRelease('rel_v1_before_override'))).toBe(snapshotBefore);

    catalog.close();
  });

  it('enforces Spec §4.2.1 Row 0 > B(a) > B(b) infra classifier priority and crash reconciliation', () => {
    const incident: StatusPageIncident = {
      incident_id: 'inc_1',
      billing_provider: 'openai',
      scope_text: 'API service outage and overload',
      is_outage_or_overload: true,
      started_at: '2026-12-10T00:00:00.000Z',
      ended_at: '2026-12-10T02:00:00.000Z',
      archive_ref: 'cas://inc1',
    };

    // Row 0 wins even when status page incident overlaps!
    const row0 = classifyExecutionError(
      {
        execution_id: 'e1',
        billing_provider: 'openai',
        quota_pool_id: 'pool_a',
        dispatched_at: '2026-12-10T01:00:00.000Z',
        ended_at: '2026-12-10T01:00:05.000Z',
        received_any_model_output: false,
        http_status: 429,
        error_text: 'HTTP 429: You exceeded your current quota',
        had_error: true,
      },
      [incident],
      [],
    );
    expect(row0.validity).toBe('valid');
    expect(row0.failure_class).toBe('rate_limited');

    // B(a): Status page outage + 503 + no model output -> infra_error
    const ba = classifyExecutionError(
      {
        execution_id: 'e2',
        billing_provider: 'openai',
        quota_pool_id: 'pool_a',
        dispatched_at: '2026-12-10T01:00:00.000Z',
        ended_at: '2026-12-10T01:00:05.000Z',
        received_any_model_output: false,
        http_status: 503,
        error_text: 'Service Unavailable',
        had_error: true,
      },
      [incident],
      [],
    );
    expect(ba.validity).toBe('infra_error');
    expect(ba.infra_reason).toBe('B_provider_status_page');

    // B(b): No incident, >= 2 DISTINCT quota_pool_ids with no-output 5xx >= 20% in 30m window
    const samples: WindowTrialSample[] = [
      {
        execution_id: 's1',
        billing_provider: 'openai',
        quota_pool_id: 'pool_a',
        dispatched_at: '2026-12-10T05:00:00.000Z',
        received_any_model_output: false,
        http_status: 503,
        is_rate_limited: false,
      },
      {
        execution_id: 's2',
        billing_provider: 'openai',
        quota_pool_id: 'pool_b',
        dispatched_at: '2026-12-10T05:05:00.000Z',
        received_any_model_output: false,
        http_status: 502,
        is_rate_limited: false,
      },
      {
        execution_id: 's3',
        billing_provider: 'openai',
        quota_pool_id: 'pool_a',
        dispatched_at: '2026-12-10T05:08:00.000Z',
        received_any_model_output: true,
        http_status: 200,
        is_rate_limited: false,
      },
    ];
    const bb = classifyExecutionError(
      {
        execution_id: 's1',
        billing_provider: 'openai',
        quota_pool_id: 'pool_a',
        dispatched_at: '2026-12-10T05:00:00.000Z',
        ended_at: '2026-12-10T05:00:05.000Z',
        received_any_model_output: false,
        http_status: 503,
        error_text: 'Bad Gateway',
        had_error: true,
      },
      [],
      samples,
    );
    expect(bb.validity).toBe('infra_error');
    expect(bb.infra_reason).toBe('B_provider_cross_pool_5xx');

    // Same pool only -> NOT B(b), remains product failure!
    const singlePool = classifyExecutionError(
      {
        execution_id: 's1',
        billing_provider: 'openai',
        quota_pool_id: 'pool_a',
        dispatched_at: '2026-12-10T05:00:00.000Z',
        ended_at: '2026-12-10T05:00:05.000Z',
        received_any_model_output: false,
        http_status: 503,
        error_text: 'Bad Gateway',
        had_error: true,
      },
      [],
      samples.map((s) => ({ ...s, quota_pool_id: 'pool_a' })),
    );
    expect(singlePool.validity).toBe('valid');
    expect(singlePool.failure_class).toBe('provider_5xx');

    // Crash reconciliation via controller WAL
    const storeDir = mkTmpDir();
    const catalog = new BenchmarkCatalog(storeDir);
    const cas = new ContentAddressableStore(storeDir);
    catalog.appendControllerEvent({
      execution_id: 'exec_pre_crash',
      slot_id: 'slot_a',
      batch_id: 'b_wal',
      event_type: 'provisioning',
      payload: {},
      created_at: '2026-12-10T00:00:00.000Z',
    });
    catalog.appendControllerEvent({
      execution_id: 'exec_mid_crash',
      slot_id: 'slot_b',
      batch_id: 'b_wal',
      event_type: 'dispatched',
      payload: {},
      created_at: '2026-12-10T00:01:00.000Z',
    });
    const ctrl = new ExecutionController({ catalog, cas, driver: new FakeTrialPodDriver({ faultFor: () => 'none' }) });
    const rec = ctrl.reconcileAfterRestart('b_wal');
    expect(rec.requeue_before_dispatch).toEqual(['exec_pre_crash']);
    expect(rec.infra_failed_after_dispatch).toEqual(['exec_mid_crash']);
    catalog.close();
  });

  it('enforces approval_policy v1 (never always, unknown coverage -> A=null) and historical provenance & meta isolation', () => {
    const dec = evaluateApprovalPolicy({
      event_id: 'a1',
      kind: 'edit',
      target: 'src/app.ts',
      outside_sandbox: false,
      outside_network_policy: false,
      pre_status: 'pending',
      pre_auto: false,
      pre_review: false,
      workspace_root: '/work/u1',
    });
    expect(dec.api_body).toEqual({ allow: true });
    expect('always' in dec.api_body).toBe(false);
    expect(dec.snapshot.human_required).toBe(true);

    // Unknown coverage -> human_required MUST be null, never 0
    const unk = summarizeApprovals([dec.snapshot], 'unknown');
    expect(unk.human_required).toBeNull();
    expect(unk.known_human_required_lower_bound).toBe(1);

    // Historical provenance isolation (Spec §3.1)
    const suite = buildPilotSuiteV0();
    const histTask: TaskDefinition = {
      ...suite.tasks[0],
      task_id: 'fr-hist-conflict',
      source: 'relay_history_derived',
      provenance: {
        source_conversation_hash: 'hash_conv_1',
        source_configs: [{ harness: 'claude', model_resolved_id: 'claude-opus-4-6-20260205', model_family: 'anthropic' }],
        conflict_checked_against: null,
      },
    };
    const comp: ConfigBuildSpec = {
      config_id: 'c1',
      config_build_id: 'b1',
      config: {
        track: 'P',
        harness: 'claude',
        model_route: 'native',
        api_protocol: 'messages',
        model_id: 'claude-sonnet-4-6-20260217',
        effort_effective: 'medium',
        tool_profile: 'edit-shell',
      },
      harness_version: '2.1.332',
      bin_path: '/opt/claude',
      bin_sha256: 'abc',
      model_resolved_id: 'claude-sonnet-4-6-20260217',
      model_is_alias: false,
      model_family: 'anthropic',
      relay_commit: '20f349e',
      bench_profile_version: BENCH_PROFILE_VERSION,
      account_class: 'api_key',
      sandbox_class: 'cli_native',
      effort_requested: 'medium',
      billing_provider: 'anthropic',
      billing_plan_id: null,
      quota_pool_id: 'pool_1',
      pool_equivalence_id: null,
      batch_id: 'b1',
      build_flags: [],
    };
    const prov = filterHistoricalProvenanceConflicts([suite.tasks[0], histTask], [comp]);
    expect(prov.eligible_frontier_tasks.map((t) => t.task_id)).toEqual([suite.tasks[0].task_id]);
    expect(prov.demoted_to_dev.map((d) => d.task_id)).toEqual(['fr-hist-conflict']);

    // `meta` task_set rejected in Track P batch planner (Blueprint §3.9)
    const storeDir = mkTmpDir();
    const catalog = new BenchmarkCatalog(storeDir);
    const lockedAt = '2026-12-09T00:00:00.000Z';
    const rc = createDefaultRateCard(lockedAt);
    const cp = createDefaultCostPolicy(rc.rate_card_id, lockedAt);
    catalog.saveFreeze('grader_freeze', 'gf1', {}, lockedAt);
    catalog.saveFreeze('rate_card', rc.rate_card_id, rc, lockedAt);
    catalog.saveFreeze('cost_policy', cp.cost_policy_id, cp, lockedAt);
    catalog.saveFreeze('cache_policy', cp.cache_policy_id, {}, lockedAt);
    catalog.saveFreeze('bench_profile', BENCH_PROFILE_VERSION, BENCH_PROFILE_DEFINITION, lockedAt);
    catalog.saveFreeze('inference_plan', 'ip1', {}, lockedAt);

    expect(() =>
      createLockedBatchPlan(catalog, {
        batch_id: 'b_bad_meta',
        track: 'P',
        suite_version: '0.1.0',
        task_set: 'meta',
        tasks: suite.tasks,
        builds: [comp],
        repeats_per_task: 1,
        freezes: {
          grader_freeze_id: 'gf1',
          cost_policy_id: cp.cost_policy_id,
          rate_card_id: rc.rate_card_id,
          cache_policy_id: cp.cache_policy_id,
          bench_profile_version: BENCH_PROFILE_VERSION,
          inference_plan_id: 'ip1',
        },
        window_start: '2026-12-10T00:00:00.000Z',
        window_end: '2026-12-11T00:00:00.000Z',
        schedule_seed: 1,
        pod_spec: { runtime: 'fake', cpu: 4, memory_gb: 8 },
      }),
    ).toThrow(/meta task_set is exclusively allowed in Track T/);
    catalog.close();
  });
});
