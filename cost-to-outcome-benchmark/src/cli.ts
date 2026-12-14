/**
 * Cost-to-Outcome Benchmark CLI (Phase 1 + Phase 2 + Phase 3 + Phase 4):
 * - `offline-demo`: executes Phase 1 offline skeleton end-to-end (128 fake trials with fault
 *   injection, grading, cost rating, LogicalSlotResults, validated FrontierRelease, bench-l0/1,
 *   routing-profile/1, and LeadDigest) with 0 model spend.
 * - `serve-explorer`: starts the Benchmark Explorer read-model HTTP server (Hono) on port 8791
 *   (supports `--release <path/to/release.json>` to serve real campaign outputs directly).
 * - `gateway`: starts standalone MeteringGatewayServer (Anthropic/Responses/Chat reverse proxy).
 * - `drain-inbox`: drains `<storeDir>/requests/inbox/*.json` (`bench-request/1`) into SQLite Catalog.
 * - `smoke-relay`: spawns a real Harness Relay server + MeteringGatewayServer and runs a 1-trial
 *   smoke execution (supports `--provider`, `--bin`, `--upstream`, `--model`, `--api-key`, `--store`).
 * - `materialize-suite`: deterministically materializes frozen bases B1–B6 git repos + `manifest.json`.
 * - `verify-admission`: executes the Phase 3 governance, contamination, and 3/3 reference admission gate (supports `--set` & `--scenario`).
 * - `run-suite-smoke`: runs a materialized Phase 3 task end-to-end through a real Relay server + MeteringGatewayServer + Phase 3 deterministic grader.
 * - `run-campaign`: runs a multi-config Phase 4 campaign (`--mode materialized-sim|relay`, `--set frontier|smoke|dev|anchor`, `--per-scenario <n>`, `--out <dir>`) producing a validated FrontierRelease (I1–I14), bench-l0/1, routing-profile/1, and LeadDigest.
 * - `calibrate-budgets`: runs `smoke`/`dev` empirical budget baseline calibration (Spec §8.8) and prints the P90 b_d table per difficulty (L1–L4).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { computeConfigBuildId, computeConfigId, sha256Object } from './contracts/hashing.ts';
import {
  DIFFICULTIES,
  SCENARIOS,
  type ConfigBuildSpec,
  type Difficulty,
  type FrontierRelease,
  type GradeRecord,
  type HarnessProvider,
  type LogicalSlotResult,
  type ScenarioId,
  type TaskSet,
} from './contracts/types.ts';
import { assembleLogicalSlotResult, computeExecutionCostRecord } from './cost/costEngine.ts';
import { MeteringGatewayServer } from './cost/gatewayServer.ts';
import { buildPilotSuiteV0, createDefaultCostPolicy, createDefaultRateCard } from './fixtures/pilotTasks.ts';
import { buildReleaseFromSlotResults, createSyntheticExplorerRelease } from './fixtures/syntheticRelease.ts';
import { gradeExecution } from './grading/grader.ts';
import { exportBenchL0, validateReleaseInvariants } from './release/releaseBuilder.ts';
import { drainRequestInbox } from './release/requestInbox.ts';
import { buildSiteBundle, type SiteBundleDataOrigin, writeSiteBundle } from './release/siteExport.ts';
import { BenchmarkViewService, createBenchmarkApiApp } from './release/viewService.ts';
import { compileRoutingProfile } from './routing/profileCompiler.ts';
import { computeStaffingSuggestion, renderLeadDigest } from './routing/router.ts';
import { ExecutionController } from './runner/controller.ts';
import { FakeTrialPodDriver, type FaultKind } from './runner/fakeEnvironment.ts';
import { BENCH_PROFILE_DEFINITION, BENCH_PROFILE_VERSION } from './runner/harnessProfiles.ts';
import { createLockedBatchPlan } from './runner/planner.ts';
import { RelayPodDriver } from './runner/relayPodDriver.ts';
import { ContentAddressableStore } from './store/cas.ts';
import { BenchmarkCatalog } from './store/catalog.ts';
import { runSuiteAdmissionAsync } from './suite/admission.ts';
import { BASE_DEFINITIONS, BASE_IDS, materializeAllBases } from './suite/bases.ts';
import { calibrateSuiteBudgets, runSuiteCampaign, type CampaignMode, type CampaignTaskSet } from './suite/campaignRunner.ts';
import { runMaterializedTaskThroughRelay } from './suite/runnerBridge.ts';
import { getPhase3PilotTasks, getPhase3TaskById } from './suite/tasks.ts';

export function resolveSafeAssetPath(distUiDir: string, reqPath: string): string | null {
  const root = path.resolve(distUiDir);
  const rel = reqPath.replace(/^\/+/, '');
  const full = path.resolve(root, rel);
  if (!full.startsWith(root + path.sep)) return null;
  return full;
}

export function parsePositiveIntOption(raw: string | boolean | undefined, flagName: string, defaultValue?: number): number | undefined {
  if (raw === undefined) return defaultValue;
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error(`Invalid --${flagName} '${String(raw)}'. Must be a positive integer (>= 1).`);
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`Invalid --${flagName} '${raw}'. Must be a positive integer (>= 1).`);
  }
  return n;
}

export function parseDifficultiesOption(raw: string | boolean | undefined): Difficulty[] {
  if (raw === undefined) return [...DIFFICULTIES];
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error(`Invalid --difficulties '${String(raw)}'. Valid values: ${DIFFICULTIES.join(', ')}`);
  }
  const items = raw
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean);
  if (items.length === 0) {
    throw new Error(`Invalid --difficulties '${raw}'. Valid values: ${DIFFICULTIES.join(', ')}`);
  }
  for (const d of items) {
    if (!(DIFFICULTIES as readonly string[]).includes(d)) {
      throw new Error(`Invalid difficulty '${d}' in --difficulties. Valid values: ${DIFFICULTIES.join(', ')}`);
    }
  }
  return items as Difficulty[];
}

function parseOptionalStringFlag(args: Record<string, string | boolean>, flagName: string): string | undefined {
  const raw = args[flagName];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error(`Flag --${flagName} requires a non-empty value.`);
  }
  return raw.trim();
}

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        out[key] = next;
        i++;
      } else {
        out[key] = true;
      }
    }
  }
  return out;
}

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

function serveExplorer(port: number, releasePath?: string): void {
  const service = new BenchmarkViewService();
  let loadedLabel: string;
  if (releasePath) {
    const abs = path.resolve(releasePath);
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as FrontierRelease;
    service.registerRelease(parsed);
    loadedLabel = `campaign release ${parsed.release_id} (${abs})`;
  } else {
    const synth = createSyntheticExplorerRelease();
    service.registerRelease(synth);
    loadedLabel = `synthetic fixture release: ${synth.release_id}`;
  }

  const app = createBenchmarkApiApp(service);
  const distUiDir = path.resolve(import.meta.dirname, '../dist/ui');
  if (fs.existsSync(path.join(distUiDir, 'index.html'))) {
    app.get('/', (c) => c.html(fs.readFileSync(path.join(distUiDir, 'index.html'), 'utf8')));
    app.get('/assets/*', (c) => {
      const full = resolveSafeAssetPath(distUiDir, c.req.path);
      if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) return c.notFound();
      const ct = full.endsWith('.js') ? 'application/javascript' : full.endsWith('.css') ? 'text/css' : 'application/octet-stream';
      return c.body(fs.readFileSync(full), 200, { 'content-type': ct });
    });
  }

  console.log(`Benchmark Explorer API listening on http://127.0.0.1:${port}`);
  console.log(`Loaded ${loadedLabel}`);
  serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
}

async function runGateway(args: Record<string, string | boolean>): Promise<void> {
  const upstreamBaseUrl = String(args.upstream ?? process.env.UPSTREAM_BASE_URL ?? '');
  if (!upstreamBaseUrl) {
    console.error('Missing --upstream <url> (or UPSTREAM_BASE_URL)');
    process.exit(1);
  }
  const port = Number(args.port ?? process.env.GATEWAY_PORT ?? 8792);
  const apiKey = typeof args['api-key'] === 'string' ? args['api-key'] : process.env.GATEWAY_API_KEY;
  const billingProvider = typeof args['billing-provider'] === 'string' ? args['billing-provider'] : 'local_gateway';
  const ledgerPath = typeof args.ledger === 'string' ? args.ledger : process.env.GATEWAY_LEDGER;
  const rateCard = createDefaultRateCard(new Date().toISOString());

  const gw = new MeteringGatewayServer({
    rate_card: rateCard,
    upstream: {
      base_url: upstreamBaseUrl,
      api_key: apiKey,
      billing_provider: billingProvider,
    },
    ledger_file_path: ledgerPath,
  });
  await gw.start(port);
  console.log(`MeteringGatewayServer listening on ${gw.baseUrl} -> ${upstreamBaseUrl}`);
  if (ledgerPath) console.log(`Appending immutable JSONL ledger to: ${ledgerPath}`);
  process.on('SIGINT', async () => {
    await gw.stop();
    process.exit(0);
  });
}

function runDrainInbox(args: Record<string, string | boolean>): void {
  const storeDir = path.resolve(typeof args.store === 'string' ? args.store : path.resolve(import.meta.dirname, '../bench-store-demo'));
  fs.mkdirSync(storeDir, { recursive: true });
  const catalog = new BenchmarkCatalog(storeDir);
  try {
    const report = drainRequestInbox(storeDir, catalog);
    console.log(
      `Drained bench-request/1 inbox at ${path.join(storeDir, 'requests/inbox')}: scanned=${report.scanned}, accepted=${report.accepted}, rejected=${report.rejected}`,
    );
    for (const item of report.items) {
      console.log(`  - ${item.filename} -> ${item.request_id} [${item.status.state}] (${item.status.action})`);
    }
  } finally {
    catalog.close();
  }
}

async function runSmokeRelay(args: Record<string, string | boolean>): Promise<void> {
  const provider = (typeof args.provider === 'string' ? args.provider : 'claude') as HarnessProvider;
  const bin = typeof args.bin === 'string' ? args.bin : provider;
  const model = typeof args.model === 'string' ? args.model : 'claude-sonnet-4-6-20260205';
  const upstream = typeof args.upstream === 'string' ? args.upstream : (process.env.UPSTREAM_BASE_URL ?? '');
  const apiKey = typeof args['api-key'] === 'string' ? args['api-key'] : process.env.GATEWAY_API_KEY;
  const storeDir = path.resolve(typeof args.store === 'string' ? args.store : path.resolve(import.meta.dirname, '../bench-store-smoke'));
  const relayRepoDir = path.resolve(import.meta.dirname, '../..');

  fs.mkdirSync(storeDir, { recursive: true });
  const rateCard = createDefaultRateCard(new Date().toISOString());
  let gateway: MeteringGatewayServer | undefined;
  if (upstream) {
    gateway = new MeteringGatewayServer({
      rate_card: rateCard,
      upstream: {
        base_url: upstream,
        api_key: apiKey,
        billing_provider: 'local_gateway',
      },
      ledger_file_path: path.join(storeDir, 'gateway.jsonl'),
      default_models: [model],
    });
    await gateway.start(0);
  }

  try {
    const suite = buildPilotSuiteV0();
    const task = suite.tasks[0]!;
    const execId = `smoke_${Date.now()}`;
    const driver = new RelayPodDriver({
      relay_repo_root: relayRepoDir,
      gateway_server: gateway,
      cli_bins: { [provider]: bin },
      seed_files_for_task: () => ({
        'README.md': '# Smoke Repo\n',
        'src/index.ts': 'export const add = (a: number, b: number) => a + b;\n',
      }),
    });

    const probe = await driver.provisionAndProbe({
      execution_id: execId,
      task,
      harness: provider,
      sandbox_class: 'cli_native',
      attempt_prep: 1,
    });
    console.log('=== RelayPodDriver Probe ===');
    console.log(JSON.stringify(probe, null, 2));

    try {
      const outcome = await driver.runTrial({
        execution_id: execId,
        probe,
        task,
        harness: provider,
        model_id: model,
        model_resolved_id: model,
        billing_provider: gateway ? 'local_gateway' : provider,
        billing_plan_id: null,
        quota_pool_id: 'pool_smoke',
        onApproval: async () => ({ allow: true }),
        onClarification: async (idx) =>
          idx === 1 ? { action: 'reply', text: 'Proceed with default implementation.' } : { action: 'stop' },
      });
      console.log('=== RelayPodDriver Outcome ===');
      console.log(
        JSON.stringify(
          {
            terminal_state: outcome.terminal_state,
            modified_files: outcome.modified_files,
            harvested_usage_events: outcome.harvested_usage_events.length,
            usage_raw: outcome.usage_raw.length,
            approvals_seen: outcome.approvals_seen.length,
            foreign_model_calls: outcome.foreign_model_calls,
            error_text: outcome.error_text,
          },
          null,
          2,
        ),
      );
    } finally {
      await driver.destroyPod(probe.pod_id);
    }
  } finally {
    if (gateway) await gateway.stop();
  }
}

function runMaterializeSuite(args: Record<string, string | boolean>): void {
  const outDir = path.resolve(typeof args.out === 'string' ? args.out : path.resolve(import.meta.dirname, '../materialized-suite'));
  const materialized = materializeAllBases(outDir);
  const manifest = {
    suite: 'relay-c2o',
    suite_version: '0.1.0',
    generated_at: new Date().toISOString(),
    bases: Object.fromEntries(
      BASE_IDS.map((baseId) => {
        const m = materialized[baseId];
        const def = BASE_DEFINITIONS[baseId];
        return [
          baseId,
          {
            base_id: baseId,
            name: def.name,
            scenarios: def.scenarios,
            languages: def.languages,
            relative_dir: baseId,
            file_count: m.fileCount,
            snapshot_commit: m.snapshotCommit,
            expected_base_tree: m.expectedBaseTree,
          },
        ];
      }),
    ),
  };

  const manifestPath = path.join(outDir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  console.log(`=== Materialized Pilot Suite v0 Bases (B1–B6) ===`);
  console.log(`Output directory: ${outDir}`);
  for (const baseId of BASE_IDS) {
    const m = materialized[baseId];
    console.log(
      `  ${baseId} | files=${String(m.fileCount).padStart(2)} | commit=${m.snapshotCommit.slice(0, 12)} | tree=${m.expectedBaseTree.slice(0, 12)} | ${BASE_DEFINITIONS[baseId].name}`,
    );
  }
  console.log(`Manifest written: ${manifestPath}`);
}

async function runVerifyAdmission(args: Record<string, string | boolean>): Promise<void> {
  const VALID_SETS = ['smoke', 'dev', 'frontier', 'anchor', 'all'] as const;
  let scenarioFilter: ScenarioId | undefined;
  if (typeof args.scenario === 'string') {
    if (!SCENARIOS.includes(args.scenario as ScenarioId)) {
      console.error(`Invalid --scenario '${args.scenario}'. Valid values: ${SCENARIOS.join(', ')}`);
      process.exit(1);
    }
    scenarioFilter = args.scenario as ScenarioId;
  }

  let setFilter: TaskSet | undefined;
  if (typeof args.set === 'string') {
    if (!(VALID_SETS as readonly string[]).includes(args.set)) {
      console.error(`Invalid --set '${args.set}'. Valid values: ${VALID_SETS.join(', ')}`);
      process.exit(1);
    }
    if (args.set !== 'all') {
      setFilter = args.set as TaskSet;
    }
  }

  const startedAt = Date.now();
  const privateSuiteDir = parseOptionalStringFlag(args, 'private-suite');
  const tasks = getPhase3PilotTasks({
    privateSuiteDir,
    requirePrivateFrontier: setFilter === 'frontier',
  });
  const report = await runSuiteAdmissionAsync(tasks, { scenario: scenarioFilter, set: setFilter, runs: 3 });
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  const s = report.governance.summary;

  console.log('=== Phase 3 Pilot Suite v0 Admission & Contamination Gate ===');
  console.log(
    `Governance Gate: ${report.governance.passed ? 'PASS' : 'FAIL'} ` +
      `(total=${s.totalTasks}, frontier=${s.bySet.frontier}, smoke=${s.bySet.smoke}, dev=${s.bySet.dev}, anchor=${s.bySet.anchor}, eng=${s.engineeringCount}, pro=${s.professionalCount})`,
  );
  for (const err of report.governance.errors) {
    console.error(`  [GOV ERROR] ${err}`);
  }
  for (const warn of report.governance.warnings) {
    console.warn(`  [GOV WARN]  ${warn}`);
  }
  console.log('');

  const header = [
    'Task ID'.padEnd(28),
    'Scenario'.padEnd(22),
    'Set'.padEnd(9),
    'Base'.padEnd(5),
    'BaseFail'.padEnd(9),
    'Ref 3/3'.padEnd(8),
    'ProtOK'.padEnd(7),
    'Status',
  ].join(' | ');
  console.log(header);
  console.log('-'.repeat(header.length));

  for (const r of report.results) {
    const row = [
      r.task_id.padEnd(28),
      r.scenario.padEnd(22),
      r.set.padEnd(9),
      r.baseId.padEnd(5),
      (!r.basePasses ? 'YES' : 'NO').padEnd(9),
      `${r.referencePasses}/${r.referenceTotal}`.padEnd(8),
      (r.protectedViolations.length === 0 ? 'YES' : 'NO').padEnd(7),
      `${r.passed ? 'PASS' : 'FAIL'} (${r.durationMs}ms)`,
    ].join(' | ');
    console.log(row);
    if (!r.passed) {
      if (r.basePasses) {
        console.error(`    -> Unmodified base unexpectedly passed grading!`);
      }
      for (const detail of Object.values(r.lastReferenceOutcome.details)) {
        if (!detail.passed) {
          console.error(`    -> Ref check '${detail.id}' FAILED: ${detail.message}`);
          if (detail.output) console.error(`       ${detail.output.split('\n').slice(0, 6).join('\n       ')}`);
        }
      }
    }
  }

  console.log('');
  const passedCount = report.results.filter((r) => r.passed).length;
  console.log(
    `Admission Summary: ${passedCount}/${report.results.length} tasks passed in ${elapsedSec}s | Overall: ${report.passed ? 'PASS' : 'FAIL'}`,
  );
  if (!report.passed) {
    process.exit(1);
  }
}

async function runSuiteSmoke(args: Record<string, string | boolean>): Promise<void> {
  const taskId = parseOptionalStringFlag(args, 'task') ?? 'sm-impl-01';
  const privateSuiteDir = parseOptionalStringFlag(args, 'private-suite');
  const taskSpec = getPhase3TaskById(taskId, {
    privateSuiteDir,
    requirePrivateFrontier: taskId.startsWith('fr-'),
  });
  if (!taskSpec) {
    console.error(`Unknown Phase 3 task '${taskId}'. Example valid public IDs: sm-impl-01, sm-finance_audit-01, dev-legal_contract-01`);
    process.exit(1);
  }

  const provider = (typeof args.provider === 'string' ? args.provider : 'claude') as HarnessProvider;
  const bin = typeof args.bin === 'string' ? args.bin : undefined;
  const model = typeof args.model === 'string' ? args.model : 'claude-opus-4-6-20260205';
  const upstream = typeof args.upstream === 'string' ? args.upstream : process.env.UPSTREAM_BASE_URL;
  const apiKey = typeof args['api-key'] === 'string' ? args['api-key'] : process.env.GATEWAY_API_KEY;
  const storeDir = path.resolve(
    typeof args.store === 'string' ? args.store : path.resolve(import.meta.dirname, '../bench-store-suite-smoke'),
  );
  const relayRepoRoot = path.resolve(import.meta.dirname, '../..');

  const res = await runMaterializedTaskThroughRelay({
    taskSpec,
    relayRepoRoot,
    storeDir,
    provider,
    cliBin: bin,
    modelId: model,
    upstreamBaseUrl: upstream,
    upstreamApiKey: apiKey,
  });

  console.log(`=== Phase 3 Suite Smoke Complete (${taskSpec.task.task_id}) ===`);
  console.log(
    JSON.stringify(
      {
        task_id: taskSpec.task.task_id,
        scenario: taskSpec.task.scenario,
        set: taskSpec.task.set,
        base_id: taskSpec.baseId,
        validity: res.execution.validity,
        terminal_state: res.execution.terminal_state,
        start_snapshot_tree: res.execution.start_check.start_snapshot?.tree ?? null,
        final_snapshot_tree: res.execution.final_snapshot?.tree ?? null,
        modified_files: res.deterministicOutcome?.modified_files ?? [],
        protected_path_violations: res.deterministicOutcome?.protected_path_violations ?? [],
        d_pass: res.deterministicOutcome?.d_pass ?? false,
        d_score: res.deterministicOutcome?.d_score ?? null,
        grade_success: res.grade.success,
        cost_ref_usd: res.cost.cost_ref_usd,
        slot_success: res.slotResult.success,
        gateway_events: res.gatewayEvents.length,
      },
      null,
      2,
    ),
  );
}

async function runCampaignCli(args: Record<string, string | boolean>): Promise<void> {
  const modeRaw = typeof args.mode === 'string' ? args.mode : 'materialized-sim';
  if (modeRaw !== 'materialized-sim' && modeRaw !== 'relay') {
    console.error(`Invalid --mode '${modeRaw}'. Expected 'materialized-sim' or 'relay'.`);
    process.exit(1);
  }
  const mode: CampaignMode = modeRaw;

  const setRaw = typeof args.set === 'string' ? args.set : 'frontier';
  const VALID_SETS: readonly CampaignTaskSet[] = ['frontier', 'smoke', 'dev', 'anchor'];
  if (!(VALID_SETS as readonly string[]).includes(setRaw)) {
    console.error(`Invalid --set '${setRaw}'. Expected one of: ${VALID_SETS.join(', ')}.`);
    process.exit(1);
  }
  const set = setRaw as CampaignTaskSet;

  let scenarios: ScenarioId[] | undefined;
  if (typeof args.scenarios === 'string') {
    scenarios = args.scenarios
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean) as ScenarioId[];
    for (const sc of scenarios) {
      if (!SCENARIOS.includes(sc)) {
        console.error(`Invalid scenario '${sc}'. Valid values: ${SCENARIOS.join(', ')}`);
        process.exit(1);
      }
    }
  }

  let limitPerScenario: number | undefined;
  let repeatsPerTask: number;
  try {
    limitPerScenario = parsePositiveIntOption(args['per-scenario'], 'per-scenario');
    repeatsPerTask = parsePositiveIntOption(args.repeats, 'repeats', 1)!;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  const outDir = path.resolve(parseOptionalStringFlag(args, 'out') ?? path.resolve(import.meta.dirname, '../campaign-out'));
  const privateSuiteDir = parseOptionalStringFlag(args, 'private-suite');
  const relayRepoRoot = path.resolve(import.meta.dirname, '../..');

  const startedAt = Date.now();
  const res = await runSuiteCampaign({
    mode,
    set,
    scenarios,
    limitPerScenario,
    repeatsPerTask,
    outDir,
    privateSuiteDir,
    relayRepoRoot: mode === 'relay' ? relayRepoRoot : undefined,
    relayDefaults:
      mode === 'relay'
        ? {
            cliBin: typeof args.bin === 'string' ? args.bin : undefined,
            upstreamBaseUrl: typeof args.upstream === 'string' ? args.upstream : process.env.UPSTREAM_BASE_URL,
            upstreamApiKey: typeof args['api-key'] === 'string' ? args['api-key'] : process.env.GATEWAY_API_KEY,
          }
        : undefined,
  });
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  const s = res.summary;

  console.log(`=== Phase 4 Multi-Config Benchmark Campaign Complete (${elapsedSec}s) ===`);
  console.log(
    `Campaign: ${s.campaign_id} | Mode: ${s.mode} | Set: ${s.sets.join(',')} | Tasks graded: ${s.tasks_selected} | Configs: ${s.configs_evaluated} | Slots: ${s.planned_slots} | Executions: ${s.physical_executions}`,
  );
  console.log(
    `Release: ${s.release_id ?? 'none (non-frontier set)'} | Invariants I1-I14: ${s.invariants_passed === null ? 'N/A' : s.invariants_passed ? 'PASS (14/14)' : `FAIL (${s.invariant_violations.length} violations)`}`,
  );
  console.log('');

  const header = [
    'Config'.padEnd(42),
    'Passed'.padEnd(10),
    'PassRate'.padEnd(9),
    'MeanRef($)'.padEnd(11),
    'MeanCold($)'.padEnd(12),
    'CompositeFrontier',
  ].join(' | ');
  console.log(header);
  console.log('-'.repeat(header.length));
  for (const row of s.config_rows) {
    console.log(
      [
        row.display_name.slice(0, 42).padEnd(42),
        `${row.slots_passed}/${row.slots_total}`.padEnd(10),
        `${(row.pass_rate * 100).toFixed(1)}%`.padEnd(9),
        (row.mean_cost_ref_usd !== null ? `$${row.mean_cost_ref_usd.toFixed(4)}` : 'n/a').padEnd(11),
        (row.mean_cost_cold_usd !== null ? `$${row.mean_cost_cold_usd.toFixed(4)}` : 'n/a').padEnd(12),
        row.on_composite_frontier ? 'YES (Pareto)' : 'no',
      ].join(' | '),
    );
  }
  console.log('');
  const frontierNames = s.pareto_frontier_configs.composite.map(
    (id) => s.config_rows.find((r) => r.config_build_id === id)?.display_name ?? id,
  );
  console.log(`Pareto Frontier (composite): ${frontierNames.length > 0 ? frontierNames.join(', ') : 'none'}`);
  console.log('Output Files:');
  console.log(`  campaign-summary: ${s.output_files.campaign_summary}`);
  if (s.output_files.release) console.log(`  release.json:     ${s.output_files.release}`);
  if (s.output_files.bench_l0) console.log(`  bench-l0.json:    ${s.output_files.bench_l0}`);
  if (s.output_files.routing_profile) console.log(`  routing-profile:  ${s.output_files.routing_profile}`);
  if (s.output_files.lead_digest) console.log(`  lead-digest.md:   ${s.output_files.lead_digest}`);
}

async function runCalibrateBudgetsCli(args: Record<string, string | boolean>): Promise<void> {
  const outDir = path.resolve(typeof args.out === 'string' ? args.out : path.resolve(import.meta.dirname, '../calibration-out'));
  let limitPerScenario: number | undefined;
  let minPerStratum: number;
  let difficulties: Difficulty[];
  try {
    limitPerScenario = parsePositiveIntOption(args['per-scenario'], 'per-scenario');
    minPerStratum = parsePositiveIntOption(args['min-per-stratum'], 'min-per-stratum', 10)!;
    difficulties = parseDifficultiesOption(args.difficulties);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  const startedAt = Date.now();
  const camp = await runSuiteCampaign({
    mode: 'materialized-sim',
    sets: ['smoke', 'dev'],
    limitPerScenario,
    repeatsPerTask: 1,
    outDir,
  });

  const billingClassByBuildId = new Map(camp.configs.map((c) => [c.build.config_build_id, c.build.account_class]));
  const calOutPath = path.join(outDir, 'budget-calibration.json');
  const artifact = calibrateSuiteBudgets(camp.slotResults, camp.selectedTasks, {
    billingClassByBuildId,
    difficulties,
    minTrajectoriesPerStratum: minPerStratum,
    outFile: calOutPath,
  });
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);

  console.log(`=== Phase 4 Empirical Budget Baseline Calibration (Spec §8.8, ${elapsedSec}s) ===`);
  console.log(
    `Status: ${artifact.result.calibration_status.toUpperCase()} | Passing smoke/dev trajectories: ${artifact.eligible_passing_trajectories}/${artifact.trajectories_total} | Rejected heldout: ${artifact.rejected_heldout_trajectories}`,
  );
  console.log(`Billing classes: ${artifact.registered_billing_classes.join(', ')} | Min per stratum: ${minPerStratum}`);
  console.log(`SHA-256 hash: ${artifact.content_hash}`);
  console.log('');

  const header = [
    'Diff'.padEnd(6),
    'Passing'.padEnd(9),
    'b_floor ($)'.padEnd(12),
    'Max P90 ($)'.padEnd(13),
    'b_d ($)'.padEnd(12),
    'Cap 3*b_d ($)',
  ].join(' | ');
  console.log(header);
  console.log('-'.repeat(header.length));
  for (const d of DIFFICULTIES) {
    const b = artifact.result.baselines[d];
    const passCount = artifact.result.strata.filter((st) => st.difficulty === d).reduce((acc, st) => acc + st.passing_count, 0);
    console.log(
      [
        d.padEnd(6),
        String(passCount).padEnd(9),
        b.b_floor_usd.padEnd(12),
        (b.max_group_p90_usd ?? 'n/a').padEnd(13),
        (b.b_d_usd ?? 'uncalibrated').padEnd(12),
        b.cap_usd ?? 'uncalibrated',
      ].join(' | '),
    );
  }
  if (artifact.result.reasons.length > 0) {
    console.log('');
    console.log('Notes / Uncalibrated Strata:');
    for (const r of artifact.result.reasons) {
      console.log(`  - ${r}`);
    }
  }
  console.log(`\nFrozen calibration artifact written: ${calOutPath}`);
}

function runExportSiteCli(args: Record<string, string | boolean>): void {
  const outArg = parseOptionalStringFlag(args, 'out');
  const outFile = path.resolve(outArg ?? path.resolve(import.meta.dirname, '../../site/assets/benchmark-release.json'));
  const releaseArg = parseOptionalStringFlag(args, 'release');
  const rateCardArg = parseOptionalStringFlag(args, 'rate-card');
  const costPolicyArg = parseOptionalStringFlag(args, 'cost-policy');
  const originArg = parseOptionalStringFlag(args, 'origin');

  if (originArg !== undefined && originArg !== 'synthetic_pilot_fixture' && originArg !== 'published_empirical') {
    throw new Error(`Invalid --origin '${originArg}'. Expected 'synthetic_pilot_fixture' or 'published_empirical'.`);
  }

  const releasePath = releaseArg ? path.resolve(releaseArg) : undefined;
  const rateCardPath = rateCardArg ? path.resolve(rateCardArg) : undefined;
  const costPolicyPath = costPolicyArg ? path.resolve(costPolicyArg) : undefined;

  const release = releasePath ? (JSON.parse(fs.readFileSync(releasePath, 'utf8')) as FrontierRelease) : createSyntheticExplorerRelease();
  const rateCard = rateCardPath
    ? (JSON.parse(fs.readFileSync(rateCardPath, 'utf8')) as ReturnType<typeof createDefaultRateCard>)
    : createDefaultRateCard(release.created_at);
  const costPolicy = costPolicyPath
    ? (JSON.parse(fs.readFileSync(costPolicyPath, 'utf8')) as ReturnType<typeof createDefaultCostPolicy>)
    : createDefaultCostPolicy(rateCard.rate_card_id, release.created_at);

  const dataOrigin: SiteBundleDataOrigin = originArg ?? (releasePath !== undefined ? 'published_empirical' : 'synthetic_pilot_fixture');

  const bundle = buildSiteBundle({
    release,
    rate_card: rateCard,
    cost_policy: costPolicy,
    data_origin: dataOrigin,
  });
  writeSiteBundle(bundle, outFile);

  console.log(
    `Exported ${bundle.schema_version} (${bundle.data_origin}) release=${bundle.release.release_id} configs=${bundle.release.configs.length} scopes=${bundle.release.scope_catalog.length} rate_card_entries=${bundle.rate_card.entries.length} -> ${outFile}`,
  );
}

const isDirectRun = process.argv[1] ? path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)) : false;

if (isDirectRun) {
  const cmd = process.argv[2] ?? 'offline-demo';
  const args = parseArgs(process.argv.slice(3));

  if (cmd === 'offline-demo') {
    const storeDir = path.resolve(typeof args.store === 'string' ? args.store : path.resolve(import.meta.dirname, '../bench-store-demo'));
    await runOfflineDemo(storeDir);
  } else if (cmd === 'serve-explorer') {
    const port = Number(args.port ?? process.env.BENCH_PORT ?? 8791);
    const releasePath = typeof args.release === 'string' ? args.release : undefined;
    serveExplorer(port, releasePath);
  } else if (cmd === 'gateway') {
    await runGateway(args);
  } else if (cmd === 'drain-inbox') {
    runDrainInbox(args);
  } else if (cmd === 'smoke-relay') {
    await runSmokeRelay(args);
  } else if (cmd === 'materialize-suite') {
    runMaterializeSuite(args);
  } else if (cmd === 'verify-admission') {
    await runVerifyAdmission(args);
  } else if (cmd === 'run-suite-smoke') {
    await runSuiteSmoke(args);
  } else if (cmd === 'run-campaign') {
    await runCampaignCli(args);
  } else if (cmd === 'calibrate-budgets') {
    await runCalibrateBudgetsCli(args);
  } else if (cmd === 'export-site') {
    runExportSiteCli(args);
  } else {
    console.error(
      `Unknown command: ${cmd}. Use "offline-demo", "serve-explorer", "gateway", "drain-inbox", "smoke-relay", "materialize-suite", "verify-admission", "run-suite-smoke", "run-campaign", "calibrate-budgets", or "export-site".`,
    );
    process.exit(1);
  }
}
