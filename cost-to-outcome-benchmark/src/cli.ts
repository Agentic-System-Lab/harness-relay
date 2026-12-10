/**
 * Cost-to-Outcome Benchmark v1 CLI:
 * - `offline-demo`: executes Phase 1 offline skeleton end-to-end (100+ fake trials with fault
 *   injection, grading, cost rating, LogicalSlotResults, validated FrontierRelease, bench-l0/1,
 *   routing-profile/1, and LeadDigest) with 0 model spend.
 * - `serve-explorer`: starts the Benchmark Explorer read-model HTTP server (Hono) on port 8791.
 */

import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { computeConfigBuildId, computeConfigId, sha256Object } from './contracts/hashing.ts';
import type { ConfigBuildSpec, GradeRecord, LogicalSlotResult } from './contracts/types.ts';
import { assembleLogicalSlotResult, computeExecutionCostRecord } from './cost/costEngine.ts';
import { buildPilotSuiteV0, createDefaultCostPolicy, createDefaultRateCard } from './fixtures/pilotTasks.ts';
import { buildReleaseFromSlotResults, createSyntheticExplorerRelease } from './fixtures/syntheticRelease.ts';
import { gradeExecution } from './grading/grader.ts';
import { exportBenchL0, validateReleaseInvariants } from './release/releaseBuilder.ts';
import { BenchmarkViewService, createBenchmarkApiApp } from './release/viewService.ts';
import { compileRoutingProfile } from './routing/profileCompiler.ts';
import { computeStaffingSuggestion, renderLeadDigest } from './routing/router.ts';
import { ExecutionController } from './runner/controller.ts';
import { FakeTrialPodDriver, type FaultKind } from './runner/fakeEnvironment.ts';
import { BENCH_PROFILE_DEFINITION, BENCH_PROFILE_VERSION } from './runner/harnessProfiles.ts';
import { createLockedBatchPlan } from './runner/planner.ts';
import { ContentAddressableStore } from './store/cas.ts';
import { BenchmarkCatalog } from './store/catalog.ts';

async function runOfflineDemo(storeDir: string): Promise<void> {
  fs.rmSync(storeDir, { recursive: true, force: true });
  fs.mkdirSync(storeDir, { recursive: true });

  const cas = new ContentAddressableStore(storeDir);
  const catalog = new BenchmarkCatalog(storeDir);
  const suite = buildPilotSuiteV0();
  const lockedAt = '2026-12-09T00:00:00.000Z';
  const rateCard = createDefaultRateCard(lockedAt);
  const costPolicy = createDefaultCostPolicy(rateCard.rate_card_id, lockedAt);

  const graderFreezeId = 'gf_demo_v0';
  const inferencePlanId = 'ip_demo_v0';
  catalog.saveFreeze('grader_freeze', graderFreezeId, { version: 1 }, lockedAt);
  catalog.saveFreeze('rate_card', rateCard.rate_card_id, rateCard, lockedAt);
  catalog.saveFreeze('cost_policy', costPolicy.cost_policy_id, costPolicy, lockedAt);
  catalog.saveFreeze('cache_policy', costPolicy.cache_policy_id, { version: 1 }, lockedAt);
  catalog.saveFreeze('bench_profile', BENCH_PROFILE_VERSION, BENCH_PROFILE_DEFINITION, lockedAt);
  catalog.saveFreeze('inference_plan', inferencePlanId, { draws: 200, seed: 20261209 }, lockedAt);

  const batchId = 'batch_offline_demo_v1';
  const mkBuild = (
    harness: ConfigBuildSpec['config']['harness'],
    model: string,
    effort: string,
    route: ConfigBuildSpec['config']['model_route'],
    protocol: ConfigBuildSpec['config']['api_protocol'],
    accountClass: ConfigBuildSpec['account_class'],
    billingProvider: string | null,
    billingPlanId: string | null,
    family: string,
    poolId: string,
    isAlias = false,
    resolved: string | null = model,
  ): ConfigBuildSpec => {
    const config = {
      track: 'P' as const,
      harness,
      model_route: route,
      api_protocol: protocol,
      model_id: model,
      effort_effective: effort,
      tool_profile: 'edit-shell',
    };
    const configId = computeConfigId(config);
    const buildId = computeConfigBuildId({
      config_id: configId,
      harness_version: '1.0.0',
      bin_sha256: sha256Object({ harness, v: '1.0.0' }),
      model_resolved_id: resolved,
      relay_commit: '20f349e',
      bench_profile_version: BENCH_PROFILE_VERSION,
      account_class: accountClass,
      sandbox_class: harness === 'cursor' ? 'approval_only' : harness === 'goose' ? 'relay_bwrap' : 'cli_native',
      billing_provider: billingProvider,
      billing_plan_id: billingPlanId,
      quota_pool_id: poolId,
    });
    return {
      config_id: configId,
      config_build_id: buildId,
      config,
      harness_version: '1.0.0',
      bin_path: `/opt/cli/${harness}`,
      bin_sha256: sha256Object({ harness, v: '1.0.0' }),
      model_resolved_id: resolved,
      model_is_alias: isAlias,
      model_family: family,
      relay_commit: '20f349e',
      bench_profile_version: BENCH_PROFILE_VERSION,
      account_class: accountClass,
      sandbox_class: harness === 'cursor' ? 'approval_only' : harness === 'goose' ? 'relay_bwrap' : 'cli_native',
      effort_requested: effort === 'cli_default' ? null : effort,
      billing_provider: billingProvider,
      billing_plan_id: billingPlanId,
      quota_pool_id: poolId,
      pool_equivalence_id: null,
      batch_id: batchId,
      build_flags: isAlias && !resolved ? ['unpinned'] : [],
    };
  };

  const builds = [
    mkBuild('claude', 'claude-opus-4-6-20260205', 'high', 'native', 'messages', 'api_key', 'anthropic', null, 'anthropic', 'pool_claude'),
    mkBuild(
      'codex',
      'gpt-5.2-20261101',
      'medium',
      'native',
      'responses',
      'subscription',
      'openai',
      'pro-20-monthly',
      'openai',
      'pool_codex',
    ),
    mkBuild(
      'goose',
      'qwen-3-coder-32b-20261015',
      'medium',
      'relay_backend',
      'chat_completions',
      'api_key',
      'local_gateway',
      null,
      'qwen',
      'pool_goose',
    ),
    mkBuild(
      'cursor',
      'auto',
      'cli_default',
      'native',
      'acp_native',
      'subscription',
      'cursor',
      'cursor-unverified',
      'cursor_routed',
      'pool_cursor',
      true,
      null,
    ),
  ];

  // Pick 16 frontier tasks (2 per scenario) x 4 builds x 2 repeats = 128 planned slots!
  const subsetTasks = suite.tasks.filter((t) => t.set === 'frontier' && (t.task_id.endsWith('-01') || t.task_id.endsWith('-02')));

  const { plan, manifest } = createLockedBatchPlan(catalog, {
    batch_id: batchId,
    track: 'P',
    suite_version: suite.suite_version,
    task_set: 'frontier',
    tasks: subsetTasks,
    builds,
    repeats_per_task: 2,
    freezes: {
      grader_freeze_id: graderFreezeId,
      cost_policy_id: costPolicy.cost_policy_id,
      rate_card_id: rateCard.rate_card_id,
      cache_policy_id: costPolicy.cache_policy_id,
      bench_profile_version: BENCH_PROFILE_VERSION,
      inference_plan_id: inferencePlanId,
    },
    window_start: '2026-12-10T00:00:00.000Z',
    window_end: '2026-12-12T00:00:00.000Z',
    schedule_seed: 20261209,
    pod_spec: { runtime: 'fake', cpu: 4, memory_gb: 8 },
    experiment_budget_usd: '500.00',
    now: '2026-12-10T00:00:00.000Z',
  });

  let counter = 0;
  const driver = new FakeTrialPodDriver({
    faultFor: ({ attempt_prep }) => {
      counter++;
      if (counter === 5 && attempt_prep === 1) return 'pre_send_dirty_tree';
      if (counter === 10) return 'pod_crash';
      if (counter === 15) return 'approval_flood';
      if (counter === 20) return 'ask_twice_unresolved';
      if (counter === 25) return 'no_file_change_valid';
      if (counter === 30) return 'rate_limited_429';
      return 'none' as FaultKind;
    },
    passPredicate: ({ harness, task }) => {
      if (harness === 'claude') return true;
      if (harness === 'codex') return task.difficulty !== 'L4';
      if (harness === 'cursor') return true;
      return task.difficulty === 'L1';
    },
  });

  const controller = new ExecutionController({ catalog, cas, driver });
  const tasksById = new Map(subsetTasks.map((t) => [t.task_id, t]));
  const buildsById = new Map(builds.map((b) => [b.config_build_id, b]));
  const runSummary = await controller.runBatch({ plan, manifest, tasksById, buildsById });

  const measurementVersion = 'mv_demo_1';
  const gradesByExec = new Map<string, GradeRecord>();
  const costsByExec = new Map<string, ReturnType<typeof computeExecutionCostRecord>>();

  for (const exec of runSummary.executions) {
    const task = tasksById.get(exec.task_id)!;
    const outcome = runSummary.trial_outcomes.get(exec.execution_id);
    const grade = gradeExecution({
      execution: exec,
      task,
      grader_freeze_id: graderFreezeId,
      check_passes: outcome?.check_passes ?? {},
      rubric_scores: outcome?.rubric_scores ?? {},
      modified_files: outcome?.modified_files ?? [],
      final_diff_text: outcome?.final_diff_text ?? '',
      judge_pool_id: 'pool_judge_isolated',
      judge_identity_id: 'bid_judge_isolated',
    });
    catalog.saveGrade(grade);
    gradesByExec.set(exec.execution_id, grade);

    const cost = computeExecutionCostRecord({
      execution: exec,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: measurementVersion,
      judge_quota_pool_ids: new Set(['pool_judge_isolated']),
      judge_billing_identity_ids: new Set(['bid_judge_isolated']),
    });
    catalog.saveCost(cost);
    costsByExec.set(exec.execution_id, cost);
  }

  const slotResults: LogicalSlotResult[] = manifest.map((slot) => {
    const execs = runSummary.executions.filter((e) => e.slot_id === slot.slot_id);
    const sr = assembleLogicalSlotResult({
      slot,
      executions: execs,
      gradesByExecutionId: gradesByExec,
      costsByExecutionId: costsByExec,
      grader_freeze_id: graderFreezeId,
      measurement_version: measurementVersion,
    });
    catalog.saveSlotResult(sr);
    return sr;
  });

  const release = buildReleaseFromSlotResults({
    release_id: 'rel_offline_demo_v1',
    plan,
    manifest,
    builds,
    slot_results: slotResults,
    rate_card: rateCard,
    cost_policy: costPolicy,
    measurement_version: measurementVersion,
    bootstrap_draws: 200,
    is_v0_pilot: true,
  });

  const invReport = validateReleaseInvariants(release, { isV0Pilot: true });
  catalog.saveRelease(release);

  const l0 = exportBenchL0(release);
  const routingProfile = compileRoutingProfile(l0);

  const suggestion = computeStaffingSuggestion({
    profile: routingProfile,
    task: {
      scenarios: [{ id: 'impl', share: 1 }],
      difficulty: 'L2',
      capabilities: [],
      risk: 'normal',
      confidence: 0.9,
    },
    available: builds.map((b) => ({
      candidate_id: b.config_build_id,
      provider: b.config.harness,
      account: 'default',
      account_class: b.account_class,
      model: b.config.model_id,
      model_is_alias: b.model_is_alias,
      model_resolved_id: b.model_resolved_id,
      model_family: b.model_family,
      effort: b.effort_requested,
      model_route: b.config.model_route,
      harness_version: b.harness_version,
    })),
    prefs: {
      value_mode: 'balanced',
      budget_per_task: null,
      p_floor: null,
      cost_lens: 'reference',
      routing_mode: 'advisory',
      explore: 'bench_only',
      max_team: 3,
      exclude: [],
    },
  });

  const digest = renderLeadDigest({
    profile: routingProfile,
    availableBuildIds: new Set(builds.map((b) => b.config_build_id)),
    prefs: suggestion.prefs,
    suggestion,
    focusScenario: 'impl',
  });

  const outDir = path.join(storeDir, 'exports');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'frontier-release.json'), JSON.stringify(release, null, 2));
  fs.writeFileSync(path.join(outDir, 'bench-l0.json'), JSON.stringify(l0, null, 2));
  fs.writeFileSync(path.join(outDir, 'routing-profile.json'), JSON.stringify(routingProfile, null, 2));
  fs.writeFileSync(path.join(outDir, 'lead-digest.txt'), digest);

  catalog.close();

  console.log('=== Cost-to-Outcome Benchmark v1 Offline Demo Complete ===');
  console.log(`Planned slots: ${manifest.length} | Physical executions: ${runSummary.executions.length}`);
  console.log(`Release ID: ${release.release_id} | Invariants I1-I14 passed: ${invReport.passed}`);
  console.log(`L0 cells exported: ${l0.cells.length} | RoutingProfile ID: ${routingProfile.profile_id}`);
  console.log(`Artifacts written to: ${outDir}\n`);
  console.log('--- Sample L2 LeadDigest ---');
  console.log(digest);
}

function serveExplorer(port: number): void {
  const service = new BenchmarkViewService();
  const synth = createSyntheticExplorerRelease();
  service.registerRelease(synth);

  const app = createBenchmarkApiApp(service);
  const distUiDir = path.resolve(import.meta.dirname, '../dist/ui');
  if (fs.existsSync(path.join(distUiDir, 'index.html'))) {
    app.get('/', (c) => c.html(fs.readFileSync(path.join(distUiDir, 'index.html'), 'utf8')));
    app.get('/assets/*', (c) => {
      const rel = c.req.path.replace(/^\/+/, '');
      const full = path.join(distUiDir, rel);
      if (!fs.existsSync(full)) return c.notFound();
      const ct = full.endsWith('.js') ? 'application/javascript' : full.endsWith('.css') ? 'text/css' : 'application/octet-stream';
      return c.body(fs.readFileSync(full), 200, { 'content-type': ct });
    });
  }

  console.log(`Benchmark Explorer API listening on http://127.0.0.1:${port}`);
  console.log(`Loaded synthetic fixture release: ${synth.release_id}`);
  serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
}

const cmd = process.argv[2] ?? 'offline-demo';
if (cmd === 'offline-demo') {
  const storeDir = path.resolve(import.meta.dirname, '../bench-store-demo');
  await runOfflineDemo(storeDir);
} else if (cmd === 'serve-explorer') {
  const port = Number(process.env.BENCH_PORT ?? 8791);
  serveExplorer(port);
} else {
  console.error(`Unknown command: ${cmd}. Use "offline-demo" or "serve-explorer".`);
  process.exit(1);
}
