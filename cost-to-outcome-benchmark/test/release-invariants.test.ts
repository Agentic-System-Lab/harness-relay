import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { computeConfigBuildId, computeConfigId, sha256Object } from '../src/contracts/hashing.ts';
import type { ConfigBuildSpec, FrontierRelease } from '../src/contracts/types.ts';
import { assembleLogicalSlotResult, computeExecutionCostRecord } from '../src/cost/costEngine.ts';
import { buildPilotSuiteV0, createDefaultCostPolicy, createDefaultRateCard } from '../src/fixtures/pilotTasks.ts';
import { buildReleaseFromSlotResults, createSyntheticExplorerRelease } from '../src/fixtures/syntheticRelease.ts';
import { gradeExecution } from '../src/grading/grader.ts';
import { exportBenchL0, validateReleaseInvariants } from '../src/release/releaseBuilder.ts';
import { BenchmarkViewService } from '../src/release/viewService.ts';
import { ExecutionController } from '../src/runner/controller.ts';
import { FakeTrialPodDriver } from '../src/runner/fakeEnvironment.ts';
import { BENCH_PROFILE_DEFINITION, BENCH_PROFILE_VERSION } from '../src/runner/harnessProfiles.ts';
import { createLockedBatchPlan } from '../src/runner/planner.ts';
import { ContentAddressableStore } from '../src/store/cas.ts';
import { BenchmarkCatalog } from '../src/store/catalog.ts';

const tmpDirs: string[] = [];
function mkTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c2o-inv-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Release Builder Invariants I1–I14, analysis_invalid Negative Test, L0 & bench-request/1', () => {
  it('passes all I1–I14 on synthetic Explorer release and rejects privacy leaks (I13), I2, I5, I12 violations', () => {
    const rel = createSyntheticExplorerRelease();
    expect(validateReleaseInvariants(rel, { isV0Pilot: true }).passed).toBe(true);

    // Negative I13: leak a private field (`quota_pool_id`) into release
    const leaked = structuredClone(rel) as unknown as Record<string, unknown>;
    (leaked.disclosures as Record<string, unknown>).quota_pool_id = 'secret_pool_123';
    const rI13 = validateReleaseInvariants(leaked as unknown as FrontierRelease);
    expect(rI13.passed).toBe(false);
    expect(rI13.violations.some((v) => v.invariant === 'I13')).toBe(true);

    // Negative I2: confirmed_frontier=true while provisional=true
    const badI2 = structuredClone(rel);
    badI2.scopes[0].result.inference.confirmed_frontier = true;
    const rI2 = validateReleaseInvariants(badI2);
    expect(rI2.passed).toBe(false);
    expect(rI2.violations.some((v) => v.invariant === 'I2')).toBe(true);

    // Negative I12: contradictory mutual dominance support
    const badI12 = structuredClone(rel);
    badI12.contrasts[0].support_a_dominates_b = 'supports';
    badI12.contrasts[0].support_b_dominates_a = 'supports';
    const rI12 = validateReleaseInvariants(badI12);
    expect(rI12.passed).toBe(false);
    expect(rI12.violations.some((v) => v.invariant === 'I12')).toBe(true);
  });

  it('Phase 3 negative acceptance: deleting ONE failed slot flips entire scope to analysis_invalid and empties frontier', async () => {
    const storeDir = mkTmpDir();
    const cas = new ContentAddressableStore(storeDir);
    const catalog = new BenchmarkCatalog(storeDir);
    const suite = buildPilotSuiteV0();
    const lockedAt = '2026-12-09T00:00:00.000Z';
    const rc = createDefaultRateCard(lockedAt);
    const cp = createDefaultCostPolicy(rc.rate_card_id, lockedAt);

    catalog.saveFreeze('grader_freeze', 'gf1', {}, lockedAt);
    catalog.saveFreeze('rate_card', rc.rate_card_id, rc, lockedAt);
    catalog.saveFreeze('cost_policy', cp.cost_policy_id, cp, lockedAt);
    catalog.saveFreeze('cache_policy', cp.cache_policy_id, {}, lockedAt);
    catalog.saveFreeze('bench_profile', BENCH_PROFILE_VERSION, BENCH_PROFILE_DEFINITION, lockedAt);
    catalog.saveFreeze('inference_plan', 'ip1', {}, lockedAt);

    const build: ConfigBuildSpec = {
      config_id: computeConfigId({
        track: 'P',
        harness: 'claude',
        model_route: 'native',
        api_protocol: 'messages',
        model_id: 'claude-sonnet-4-6-20260217',
        effort_effective: 'medium',
        tool_profile: 'edit-shell',
      }),
      config_build_id: '',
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
      bin_sha256: sha256Object({ h: 'claude' }),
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
      batch_id: 'b_del_test',
      build_flags: [],
    };
    build.config_build_id = computeConfigBuildId({
      config_id: build.config_id,
      harness_version: build.harness_version,
      bin_sha256: build.bin_sha256,
      model_resolved_id: build.model_resolved_id,
      relay_commit: build.relay_commit,
      bench_profile_version: build.bench_profile_version,
      account_class: build.account_class,
      sandbox_class: build.sandbox_class,
      billing_provider: build.billing_provider,
      billing_plan_id: build.billing_plan_id,
      quota_pool_id: build.quota_pool_id,
    });

    const implTasks = suite.tasks.filter((t) => t.set === 'frontier' && t.scenario === 'impl').slice(0, 4);
    const { plan, manifest } = createLockedBatchPlan(catalog, {
      batch_id: 'b_del_test',
      track: 'P',
      suite_version: '0.1.0',
      task_set: 'frontier',
      tasks: implTasks,
      builds: [build],
      repeats_per_task: 2,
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
      schedule_seed: 7,
      pod_spec: { runtime: 'fake', cpu: 4, memory_gb: 8 },
    });

    const driver = new FakeTrialPodDriver({
      faultFor: ({ task }) => (task.task_id === implTasks[0].task_id ? 'timeout' : 'none'),
    });
    const controller = new ExecutionController({ catalog, cas, driver });
    const tasksById = new Map(implTasks.map((t) => [t.task_id, t]));
    const summary = await controller.runBatch({ plan, manifest, tasksById, buildsById: new Map([[build.config_build_id, build]]) });

    const grades = new Map();
    const costs = new Map();
    for (const ex of summary.executions) {
      const out = summary.trial_outcomes.get(ex.execution_id);
      grades.set(
        ex.execution_id,
        gradeExecution({
          execution: ex,
          task: tasksById.get(ex.task_id)!,
          grader_freeze_id: 'gf1',
          check_passes: out?.check_passes ?? {},
          rubric_scores: out?.rubric_scores ?? {},
          modified_files: out?.modified_files ?? [],
          final_diff_text: out?.final_diff_text ?? '',
          judge_pool_id: 'pool_j',
          judge_identity_id: 'bid_j',
        }),
      );
      costs.set(
        ex.execution_id,
        computeExecutionCostRecord({ execution: ex, track: 'P', rate_card: rc, cost_policy: cp, measurement_version: 'mv1' }),
      );
    }

    const allSlotResults = manifest.map((slot) =>
      assembleLogicalSlotResult({
        slot,
        executions: summary.executions.filter((e) => e.slot_id === slot.slot_id),
        gradesByExecutionId: grades,
        costsByExecutionId: costs,
        grader_freeze_id: 'gf1',
        measurement_version: 'mv1',
      }),
    );

    // Deliberately delete ONE failed slot from the analysis copy!
    const failedSlotIdx = allSlotResults.findIndex((s) => s.success === false);
    expect(failedSlotIdx).toBeGreaterThanOrEqual(0);
    const tampered = allSlotResults.filter((_, idx) => idx !== failedSlotIdx);

    const invalidRelease = buildReleaseFromSlotResults({
      release_id: 'rel_tampered_invalid',
      plan,
      manifest,
      builds: [build],
      slot_results: tampered,
      rate_card: rc,
      cost_policy: cp,
      measurement_version: 'mv1',
      scenarios_to_emit: ['impl'],
      price_cases_to_emit: [{ n_per_month: 100, cache_price: 'original' }],
      cost_axes_to_emit: ['cost_ref_usd'],
      bootstrap_draws: 40,
    });

    expect(invalidRelease.scope_catalog[0].analysis_status).toBe('analysis_invalid');
    expect(invalidRelease.scope_summaries[0].point_frontier_groups).toEqual([]);
    expect(invalidRelease.scope_summaries[0].confirmed_frontier_groups).toEqual([]);
    expect(invalidRelease.scopes[0].result.inference.point_frontier).toBeNull();

    // Budget recommendation on analysis_invalid scope MUST return status='invalid_scope'
    const svc = new BenchmarkViewService();
    svc.registerRelease(invalidRelease);
    const rec = svc.getBudgetRecommendation({
      release_id: invalidRelease.release_id,
      comparison_scope_id: invalidRelease.scope_catalog[0].comparison_scope_id,
      cost_axis: 'cost_ref_usd',
      price_case_id: 'N100_original',
      inference_scope: 'fixed_suite',
      budget_usd: '1.00',
    });
    expect(rec.recommendation?.status).toBe('invalid_scope');
    catalog.close();
  });

  it('exports bench-l0/1 purely and deduplicates/validates bench-request/1', () => {
    const rel = createSyntheticExplorerRelease();
    const l0 = exportBenchL0(rel);
    expect(l0.schema_version).toBe('bench-l0/1');
    expect(l0.header.status).toBe('provisional');
    expect(l0.builds.length).toBe(8);
    expect(l0.cells.length).toBe(8 * 8); // 8 Track P configs x 8 scenarios
    expect(l0.track_h.length).toBeGreaterThan(0);
    expect(l0.track_h.every((g) => g.label === 'harness_combination_gap')).toBe(true);

    // bench-request/1 deduplication & forbidden-field rejection
    const storeDir = mkTmpDir();
    const catalog = new BenchmarkCatalog(storeDir);

    const rejected = catalog.submitBenchRequest({
      schema_version: 'bench-request/1',
      request_id: 'r_bad',
      requested_by: { system: 'routing-profile', profile_id: 'rp_1' },
      target: { config_build_id: l0.builds[0].config_build_id, config_key: null },
      scenario: 'impl',
      difficulty: null,
      reason: 'review_due',
      priority: 'normal',
      first_seen_at: '2026-12-10T00:00:00.000Z',
      occurrence_count: 1,
      created_at: '2026-12-10T00:00:00.000Z',
      prompt: 'SECRET USER CONVERSATION', // FORBIDDEN!
    });
    expect(rejected.accepted).toBe(false);
    expect(rejected.status.state).toBe('rejected');

    const req1 = catalog.submitBenchRequest({
      schema_version: 'bench-request/1',
      request_id: 'r_1',
      requested_by: { system: 'routing-profile', profile_id: 'rp_1' },
      target: { config_build_id: l0.builds[0].config_build_id, config_key: null },
      scenario: 'impl',
      difficulty: null,
      reason: 'review_due',
      priority: 'normal',
      first_seen_at: '2026-12-10T00:00:00.000Z',
      occurrence_count: 1,
      created_at: '2026-12-10T00:00:00.000Z',
    });
    expect(req1.accepted).toBe(true);
    expect(req1.status.action).toBe('targeted_reproduction');

    // Duplicate (target, scenario) upgrades priority and increments occurrence_count without creating second row
    const req2 = catalog.submitBenchRequest({
      schema_version: 'bench-request/1',
      request_id: 'r_2',
      requested_by: { system: 'routing-profile', profile_id: 'rp_1' },
      target: { config_build_id: l0.builds[0].config_build_id, config_key: null },
      scenario: 'impl',
      difficulty: null,
      reason: 'review_due',
      priority: 'high',
      first_seen_at: '2026-12-10T01:00:00.000Z',
      occurrence_count: 2,
      created_at: '2026-12-10T01:00:00.000Z',
    });
    expect(req2.accepted).toBe(true);
    expect(req2.request?.priority).toBe('high');
    expect(req2.request?.occurrence_count).toBe(3);
    expect(catalog.listBenchRequests().length).toBe(1);

    catalog.close();
  });

  it('MEDIUM-5 & LOW-1: unverified-capacity subscription passes Invariant I7 on cost_api_list_usd and planner rejects invalid repeats_per_task', async () => {
    const storeDir = mkTmpDir();
    const cas = new ContentAddressableStore(storeDir);
    const catalog = new BenchmarkCatalog(storeDir);
    const suite = buildPilotSuiteV0();
    const now = '2026-12-10T00:00:00.000Z';
    const rc = createDefaultRateCard(now);
    const cp = createDefaultCostPolicy(rc.rate_card_id, now);
    catalog.saveFreeze('grader_freeze', 'gf1', { v: 1 }, now);
    catalog.saveFreeze('rate_card', rc.rate_card_id, rc, now);
    catalog.saveFreeze('cost_policy', cp.cost_policy_id, cp, now);
    catalog.saveFreeze('cache_policy', cp.cache_policy_id, { v: 1 }, now);
    catalog.saveFreeze('bench_profile', BENCH_PROFILE_VERSION, BENCH_PROFILE_DEFINITION, now);
    catalog.saveFreeze('inference_plan', 'ip1', { draws: 40 }, now);

    // Subscription plan whose capacity is NOT in cost_policy -> cost_ref is 'missing' (unverified),
    // while cost_api_list_usd is 'rated' from token usage!
    const config = {
      track: 'P' as const,
      harness: 'codex' as const,
      model_route: 'native' as const,
      api_protocol: 'responses' as const,
      model_id: 'gpt-5.2-20261101',
      effort_effective: 'medium',
      tool_profile: 'edit-shell',
    };
    const configId = computeConfigId(config);
    const subBuild: ConfigBuildSpec = {
      config_id: configId,
      config_build_id: computeConfigBuildId({
        config_id: configId,
        harness_version: '0.170.0',
        bin_sha256: 'sha_sub',
        model_resolved_id: 'gpt-5.2-20261101',
        relay_commit: '20f349e',
        bench_profile_version: BENCH_PROFILE_VERSION,
        account_class: 'subscription',
        sandbox_class: 'cli_native',
        billing_provider: 'openai',
        billing_plan_id: 'unverified-enterprise-plan',
        quota_pool_id: 'pool_unverified_sub',
      }),
      config,
      harness_version: '0.170.0',
      bin_path: '/opt/codex',
      bin_sha256: 'sha_sub',
      model_resolved_id: 'gpt-5.2-20261101',
      model_is_alias: false,
      model_family: 'openai',
      relay_commit: '20f349e',
      bench_profile_version: BENCH_PROFILE_VERSION,
      account_class: 'subscription',
      sandbox_class: 'cli_native',
      effort_requested: 'medium',
      billing_provider: 'openai',
      billing_plan_id: 'unverified-enterprise-plan',
      quota_pool_id: 'pool_unverified_sub',
      pool_equivalence_id: null,
      batch_id: 'b_sub_i7',
      build_flags: [],
    };

    const tasks = suite.tasks.filter((t) => t.set === 'frontier' && t.scenario === 'impl').slice(0, 2);

    // LOW-1: planner strictly rejects NaN, Infinity, non-integer, and < 1 repeats_per_task
    for (const badRepeats of [0, -2, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        createLockedBatchPlan(catalog, {
          batch_id: `b_bad_${String(badRepeats)}`,
          track: 'P',
          suite_version: suite.suite_version,
          task_set: 'frontier',
          tasks,
          builds: [subBuild],
          repeats_per_task: badRepeats,
          freezes: {
            grader_freeze_id: 'gf1',
            cost_policy_id: cp.cost_policy_id,
            rate_card_id: rc.rate_card_id,
            cache_policy_id: cp.cache_policy_id,
            bench_profile_version: BENCH_PROFILE_VERSION,
            inference_plan_id: 'ip1',
          },
          window_start: now,
          window_end: '2026-12-11T00:00:00.000Z',
          schedule_seed: 7,
          pod_spec: { runtime: 'fake', cpu: 4, memory_gb: 8 },
          now,
        }),
      ).toThrow(/repeats_per_task/);
    }

    const { plan, manifest } = createLockedBatchPlan(catalog, {
      batch_id: 'b_sub_i7',
      track: 'P',
      suite_version: suite.suite_version,
      task_set: 'frontier',
      tasks,
      builds: [subBuild],
      repeats_per_task: 2,
      freezes: {
        grader_freeze_id: 'gf1',
        cost_policy_id: cp.cost_policy_id,
        rate_card_id: rc.rate_card_id,
        cache_policy_id: cp.cache_policy_id,
        bench_profile_version: BENCH_PROFILE_VERSION,
        inference_plan_id: 'ip1',
      },
      window_start: now,
      window_end: '2026-12-11T00:00:00.000Z',
      schedule_seed: 7,
      pod_spec: { runtime: 'fake', cpu: 4, memory_gb: 8 },
      now,
    });

    const driver = new FakeTrialPodDriver({ faultFor: () => 'none' });
    const ctrl = new ExecutionController({ catalog, cas, driver });
    const run = await ctrl.runBatch({
      plan,
      manifest,
      tasksById: new Map(tasks.map((t) => [t.task_id, t])),
      buildsById: new Map([[subBuild.config_build_id, subBuild]]),
    });

    const grades = new Map(
      run.executions.map((e) => [
        e.execution_id,
        gradeExecution({
          execution: e,
          task: tasks.find((t) => t.task_id === e.task_id)!,
          grader_freeze_id: 'gf1',
          check_passes: run.trial_outcomes.get(e.execution_id)?.check_passes ?? {},
          rubric_scores: run.trial_outcomes.get(e.execution_id)?.rubric_scores ?? {},
          modified_files: ['src/solution.ts'],
          final_diff_text: 'diff',
          judge_pool_id: 'pool_judge_1',
          judge_identity_id: 'bid_judge_1',
        }),
      ]),
    );
    const costs = new Map(
      run.executions.map((e) => [
        e.execution_id,
        computeExecutionCostRecord({ execution: e, track: 'P', rate_card: rc, cost_policy: cp, measurement_version: 'mv1' }),
      ]),
    );

    // Confirm cost_ref is missing (unverified capacity) while cost_api_list_usd is rated
    expect(Array.from(costs.values()).every((c) => c.cost_ref_usd.status === 'missing')).toBe(true);
    expect(Array.from(costs.values()).every((c) => c.cost_api_list_usd.status === 'rated')).toBe(true);

    const slotResults = manifest.map((slot) =>
      assembleLogicalSlotResult({
        slot,
        executions: run.executions.filter((e) => e.slot_id === slot.slot_id),
        gradesByExecutionId: grades,
        costsByExecutionId: costs,
        grader_freeze_id: 'gf1',
        measurement_version: 'mv1',
      }),
    );

    const rel = buildReleaseFromSlotResults({
      release_id: 'rel_sub_i7',
      plan,
      manifest,
      builds: [subBuild],
      slot_results: slotResults,
      rate_card: rc,
      cost_policy: cp,
      measurement_version: 'mv1',
      scenarios_to_emit: ['impl'],
      price_cases_to_emit: [{ n_per_month: 100, cache_price: 'original' }],
      cost_axes_to_emit: ['cost_ref_usd', 'cost_api_list_usd'],
      bootstrap_draws: 30,
    });

    const inv = validateReleaseInvariants(rel, { isV0Pilot: true });
    expect(inv.passed).toBe(true);
    expect(inv.violations).toEqual([]);

    const apiListScope = rel.scopes.find((s) => s.result.cost_axis === 'cost_api_list_usd')!;
    const refScope = rel.scopes.find((s) => s.result.cost_axis === 'cost_ref_usd')!;
    expect(apiListScope.ext.cost_eligibility.all_slots_priced).toBe(true);
    expect(apiListScope.ext.cost_eligibility.slot_status_counts.rated).toBe(4);
    expect(refScope.ext.cost_eligibility.all_slots_priced).toBe(false);
    expect(refScope.ext.cost_eligibility.slot_status_counts.missing).toBe(4);
    catalog.close();
  });
});
