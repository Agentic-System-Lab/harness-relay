/**
 * Phase 4 Comprehensive Test Suite (`test/phase4-campaign.test.ts`):
 *
 * 1. Full `materialized-sim` multi-config campaign over real materialized `frontier` tasks
 *    across all 8 scenarios (4 engineering + 4 zero-code professional) with REAL Phase 3
 *    deterministic graders -> validates ALL 14 Release Builder invariants (I1–I14),
 *    `bench-l0/1`, `routing-profile/1` v1.2, `LeadDigest`, output artifacts, and
 *    `BenchmarkViewService` (`frontier-view/1`, `budget-recommendation/1`, `PairContrastView`).
 * 2. Real `mode: 'relay'` 2-config x 2-task campaign (1 B1 engineering task + 1 B4
 *    `finance_audit` zero-code task) through a REAL spawned Harness Relay server +
 *    REAL `MeteringGatewayServer` verifying end-to-end multi-config grading, cost
 *    attribution, and empirical budget baseline calibration (`calibrateSuiteBudgets`).
 * 3. `calibrateSuiteBudgets` & `runSuiteJudgeCalibration` verification (nearest-rank P90
 *    baselines respecting `DEFAULT_B_FLOOR_USD`, heldout rejection, SHA-256 frozen JSON,
 *    and Spec §5.2 Clopper-Pearson UCB / QWK / repeat-stability gates).
 * 4. RB1–RB4 telemetry compatibility & CI-5 verification (legacy fallback, RB1 aiCredits
 *    & exclusive buckets, RB2 effective `runConfig` after fallback switch, RB3 `attempts[]`
 *    pre-reset spend summation under CI-5, RB4 `usageComplete: false` partial/incomplete
 *    detection & Gateway full-coverage override).
 */

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseDifficultiesOption, parsePositiveIntOption, resolveSafeAssetPath } from '../src/cli.ts';
import { Rational } from '../src/contracts/decimal.ts';
import { computeConfigBuildId, computeConfigId, sha256Object } from '../src/contracts/hashing.ts';
import { SCENARIOS, type ConfigBuildSpec, type ExecutionRecord, type LogicalSlotResult, type UsageEvent } from '../src/contracts/types.ts';
import { computeExecutionCostRecord } from '../src/cost/costEngine.ts';
import { extractNormalizedUsageEvents } from '../src/cost/extractors.ts';
import { MeteringGatewayServer } from '../src/cost/gatewayServer.ts';
import { createDefaultCostPolicy, createDefaultRateCard } from '../src/fixtures/pilotTasks.ts';
import { validateReleaseInvariants } from '../src/release/releaseBuilder.ts';
import { BenchmarkViewService, createBenchmarkApiApp } from '../src/release/viewService.ts';
import { FakeTrialPodDriver } from '../src/runner/fakeEnvironment.ts';
import { BENCH_PROFILE_VERSION } from '../src/runner/harnessProfiles.ts';
import { DEFAULT_B_FLOOR_USD, type JudgeCalibrationSample } from '../src/stats/calibration.ts';
import {
  calibrateSuiteBudgets,
  runSuiteCampaign,
  runSuiteJudgeCalibration,
  type CampaignConfigEntry,
} from '../src/suite/campaignRunner.ts';
import { runMaterializedTaskThroughRelay } from '../src/suite/runnerBridge.ts';
import { exportPrivateSuiteBundle, PRIVATE_SUITE_ENV_VAR } from '../src/suite/privateSuite.ts';
import { getPhase3PilotTasks, getPhase3TaskById, getPublicPilotTasks, type Phase3TaskSpec } from '../src/suite/tasks.ts';
import { extractRelayMessageTelemetry, verifyRb1ToRb4Compatibility } from '../src/suite/telemetryVerify.ts';

const tempDirs: string[] = [];
function mkTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

/**
 * Create a Claude Code stream-json CLI shim for real Relay multi-config testing that:
 * 1. Sends a real HTTP POST to `${ANTHROPIC_BASE_URL}/v1/messages` (through MeteringGatewayServer)
 * 2. Applies the task-specific reference solution overlay into `process.cwd()`
 * 3. Writes a Claude HOME JSONL session log and emits valid stream-json events
 */
function createTaskOverlayClaudeShim(dir: string, name: string, overlayFilePath: string): string {
  const shimPath = path.join(dir, name);
  const script = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const args = process.argv.slice(2);
const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

if (args.includes('--version')) {
  process.stdout.write('2.1.999 (Claude Code)\\n');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'apiKey', apiProvider: 'firstParty' }) + '\\n');
  process.exit(0);
}
if (args[0] === 'plugin' && args[1] === 'list') {
  process.stdout.write('[]\\n');
  process.exit(0);
}
if (args[0] === 'mcp' && args[1] === 'list') {
  process.stdout.write('No MCP servers configured.\\n');
  process.exit(0);
}

const modelIdx = args.indexOf('--model');
const requestedModel = modelIdx >= 0 ? args[modelIdx + 1] : 'claude-opus-4-6-20260205';
const sessionId = 'sess_p4_' + process.pid;
let busy = false;

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let m;
  try { m = JSON.parse(line); } catch { return; }

  if (m.type === 'control_request') {
    const sub = m.request && m.request.subtype;
    out({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: sub === 'initialize' ? { claude_code_version: '2.1.999', commands: [], agents: [], models: [] } : {},
      },
    });
    return;
  }

  if (m.type !== 'user' || busy) return;
  busy = true;

  out({
    type: 'system',
    subtype: 'init',
    session_id: sessionId,
    cwd: process.cwd(),
    tools: ['Bash', 'Read', 'Write', 'Edit'],
    mcp_servers: [],
    model: requestedModel,
    permissionMode: 'acceptEdits',
  });

  const baseUrl = (process.env.ANTHROPIC_BASE_URL || '').replace(/\\/+$/, '');
  let usage = { input_tokens: 2000, cache_read_input_tokens: 400, cache_creation_input_tokens: 100, output_tokens: 600 };
  let resolvedModel = requestedModel;
  if (baseUrl) {
    const res = await fetch(baseUrl + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: requestedModel,
        max_tokens: 512,
        messages: [{ role: 'user', content: 'Complete the assigned benchmark task.' }],
      }),
    });
    const body = await res.json();
    if (body && body.usage) usage = body.usage;
    if (body && body.model) resolvedModel = body.model;
  }

  const overlays = JSON.parse(fs.readFileSync(${JSON.stringify(overlayFilePath)}, 'utf8'));
  for (const [relPath, content] of Object.entries(overlays)) {
    const target = path.resolve(process.cwd(), relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }

  const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const projDir = path.join(claudeHome, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(
    path.join(projDir, sessionId + '.jsonl'),
    JSON.stringify({ type: 'assistant', message: { model: resolvedModel, usage } }) + '\\n',
    'utf8',
  );

  const replyText = 'Completed Phase 4 Relay campaign task.';
  out({
    type: 'assistant',
    session_id: sessionId,
    message: { id: 'msg_final', role: 'assistant', content: [{ type: 'text', text: replyText }] },
  });
  out({
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 85,
    num_turns: 1,
    session_id: sessionId,
    result: replyText,
    total_cost_usd: 0.035,
    usage,
    modelUsage: {
      [resolvedModel]: {
        inputTokens: usage.input_tokens || 0,
        outputTokens: usage.output_tokens || 0,
        cacheReadInputTokens: usage.cache_read_input_tokens || 0,
        cacheCreationInputTokens: usage.cache_creation_input_tokens || 0,
        costUSD: 0.035,
      },
    },
  });
  process.exit(0);
});
`;
  fs.writeFileSync(shimPath, script, { mode: 0o755 });
  return shimPath;
}

async function startMultiModelMockAnthropicUpstream(expectedSecret: string) {
  let calls = 0;
  const modelsRequested: string[] = [];
  let allSawSecret = true;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/v1/messages') {
        calls++;
        if (req.headers['x-api-key'] !== expectedSecret) allSawSecret = false;
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
        const model = parsed.model ?? 'claude-opus-4-6-20260205';
        modelsRequested.push(model);
        const isOpus = model.includes('opus');
        res.writeHead(200, { 'content-type': 'application/json', 'x-ratelimit-remaining-requests': '97' });
        res.end(
          JSON.stringify({
            id: `msg_p4_${calls}`,
            model,
            usage: {
              input_tokens: isOpus ? 6_000 : 4_000,
              cache_read_input_tokens: isOpus ? 1_200 : 800,
              cache_creation_input_tokens: 300,
              cache_creation: { ephemeral_5m_input_tokens: 300, ephemeral_1h_input_tokens: 0 },
              output_tokens: isOpus ? 1_800 : 1_200,
            },
            content: [{ type: 'text', text: 'Done' }],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    getStats: () => ({ calls, allSawSecret, modelsRequested }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function makeRelayBuild(batchId: string, modelId: string, poolId: string): ConfigBuildSpec {
  const config = {
    track: 'P' as const,
    harness: 'claude' as const,
    model_route: 'endpoint' as const,
    api_protocol: 'messages' as const,
    model_id: modelId,
    effort_effective: 'cli_default',
    tool_profile: 'edit-shell',
  };
  const configId = computeConfigId(config);
  const binSha = sha256Object({ modelId, v: 'phase4-relay' });
  return {
    config_id: configId,
    config_build_id: computeConfigBuildId({
      config_id: configId,
      harness_version: '2.1.999',
      bin_sha256: binSha,
      model_resolved_id: modelId,
      relay_commit: 'phase4-test',
      bench_profile_version: BENCH_PROFILE_VERSION,
      account_class: 'api_key',
      sandbox_class: 'cli_native',
      billing_provider: 'anthropic',
      billing_plan_id: null,
      quota_pool_id: poolId,
    }),
    config,
    harness_version: '2.1.999',
    bin_path: '/tmp/claude-shim',
    bin_sha256: binSha,
    model_resolved_id: modelId,
    model_is_alias: false,
    model_family: 'anthropic',
    relay_commit: 'phase4-test',
    bench_profile_version: BENCH_PROFILE_VERSION,
    account_class: 'api_key',
    sandbox_class: 'cli_native',
    effort_requested: null,
    billing_provider: 'anthropic',
    billing_plan_id: null,
    quota_pool_id: poolId,
    pool_equivalence_id: null,
    batch_id: batchId,
    build_flags: [],
  };
}

function createTempPrivateFrontierFixtureDir(): string {
  const dir = mkTmp('c2o-p4-priv-fixture-');
  const publicTasks = getPublicPilotTasks();
  const synthFrontier: Phase3TaskSpec[] = [];
  for (const sc of SCENARIOS) {
    const devs = publicTasks.filter((t) => t.task.scenario === sc && t.task.set === 'dev');
    devs.forEach((dev, idx) => {
      synthFrontier.push({
        ...dev,
        task: {
          ...dev.task,
          task_id: `fr-${sc}-fixture-0${idx + 1}`,
          task_family_id: `fam-fr-${sc}-fixture-0${idx + 1}`,
          set: 'frontier',
          visibility: 'private',
          source: 'private_authored',
        },
      });
    });
  }
  exportPrivateSuiteBundle(synthFrontier, dir);
  return dir;
}

describe('Phase 4: Multi-Config Campaign, Real FrontierRelease, Calibration & RB1–RB4 Telemetry', () => {
  // ── Test 1 ────────────────────────────────────────────────────────────────
  it('Test 1: runs a full materialized-sim multi-config frontier campaign across all 8 scenarios, passes I1–I14, and serves cleanly via BenchmarkViewService', async () => {
    // Fail closed when frontier is requested without privateSuiteDir or BENCH_PRIVATE_SUITE_DIR
    const prevEnv = process.env[PRIVATE_SUITE_ENV_VAR];
    delete process.env[PRIVATE_SUITE_ENV_VAR];
    try {
      await expect(
        runSuiteCampaign({
          mode: 'materialized-sim',
          set: 'frontier',
          outDir: mkTmp('c2o-p4-no-priv-'),
        }),
      ).rejects.toThrow(/harness-relay-pro/);
    } finally {
      if (prevEnv !== undefined) process.env[PRIVATE_SUITE_ENV_VAR] = prevEnv;
    }

    const privateSuiteDir = createTempPrivateFrontierFixtureDir();
    const outDir = mkTmp('c2o-p4-sim-');
    const res = await runSuiteCampaign({
      mode: 'materialized-sim',
      set: 'frontier',
      privateSuiteDir,
      limitPerScenario: 2, // 8 scenarios x 2 tasks = 16 real materialized tasks x 4 configs = 64 real-graded slots
      repeatsPerTask: 1,
      outDir,
      bootstrapDraws: 80,
    });

    // 1. All 8 scenarios (4 engineering + 4 zero-code professional) covered and graded for real
    expect(res.summary.scenarios_covered).toEqual([...SCENARIOS]);
    expect(res.selectedTasks).toHaveLength(16);
    expect(res.configs).toHaveLength(4);
    expect(res.manifest).toHaveLength(64);
    expect(res.slotResults).toHaveLength(64);
    expect(res.slotResults.every((s) => !s.unresolved && s.terminal_validity === 'valid')).toBe(true);
    expect(res.deterministicOutcomes.size).toBe(64);

    // Confirm real Phase 3 deterministic checks actually ran (both passing & failing configs verified by real graders!)
    const anyPassed = res.slotResults.some((s) => s.success === true);
    const anyFailed = res.slotResults.some((s) => s.success === false);
    expect(anyPassed).toBe(true);
    expect(anyFailed).toBe(true);

    // 2. FrontierRelease validated against ALL 14 Release Builder invariants (I1–I14)
    expect(res.release).not.toBeNull();
    expect(res.invariantReport?.passed).toBe(true);
    expect(res.invariantReport?.violations).toEqual([]);
    const doubleCheck = validateReleaseInvariants(res.release!, { isV0Pilot: true });
    expect(doubleCheck.passed).toBe(true);
    expect(res.summary.pareto_frontier_configs.composite.length).toBeGreaterThanOrEqual(1);

    // 3. bench-l0/1, routing-profile/1 v1.2, and LeadDigest all generated & written to disk
    expect(res.benchL0?.schema_version).toBe('bench-l0/1');
    expect(res.benchL0?.builds).toHaveLength(4);
    expect(res.benchL0?.cells.length).toBe(32); // 4 builds x 8 scenarios
    expect(res.routingProfile?.schema_version).toBe('routing-profile/1');
    expect(res.routingProfile?.configs).toHaveLength(4);
    expect(res.leadDigest).toContain('BENCH DIGEST');
    expect(res.leadDigest).toContain('profile=bench-v1');

    for (const filePath of [
      res.summary.output_files.release,
      res.summary.output_files.bench_l0,
      res.summary.output_files.routing_profile,
      res.summary.output_files.lead_digest,
      res.summary.output_files.campaign_summary,
    ]) {
      expect(filePath).not.toBeNull();
      expect(fs.existsSync(filePath!)).toBe(true);
    }

    // 4. BenchmarkViewService serves the real materialized release cleanly:
    //    frontier-view/1, budget-recommendation/1, PairContrastView, and HTTP API routes
    const service = new BenchmarkViewService();
    const diskRelease = JSON.parse(fs.readFileSync(res.summary.output_files.release!, 'utf8'));
    service.registerRelease(diskRelease);

    const compositeScope = diskRelease.scope_catalog.find((s: { scenario: string }) => s.scenario === 'composite');
    expect(compositeScope).toBeDefined();

    const viewRes = service.getFrontierView({
      release_id: diskRelease.release_id,
      comparison_scope_id: compositeScope.comparison_scope_id,
      cost_axis: 'cost_ref_usd',
      price_case_id: 'N100_original',
      inference_scope: 'fixed_suite',
    });
    expect(viewRes.error).toBeUndefined();
    expect(viewRes.view?.schema_version).toBe('frontier-view/1');
    expect(viewRes.view?.rows).toHaveLength(4);
    expect(viewRes.view?.rows.every((r) => r.plot_state === 'eligible_point')).toBe(true);
    expect(viewRes.view?.point_frontier_groups.length).toBeGreaterThanOrEqual(1);

    // Budget recommendation at generous budget selects the highest-success eligible build
    const recRes = service.getBudgetRecommendation({
      release_id: diskRelease.release_id,
      comparison_scope_id: compositeScope.comparison_scope_id,
      cost_axis: 'cost_ref_usd',
      price_case_id: 'N100_original',
      inference_scope: 'fixed_suite',
      budget_usd: '5.00',
    });
    expect(recRes.error).toBeUndefined();
    expect(recRes.recommendation?.schema_version).toBe('budget-recommendation/1');
    expect(recRes.recommendation?.status).toBe('ready');
    expect(recRes.recommendation?.winner_build_ids.length).toBeGreaterThanOrEqual(1);

    // PairContrastView works in both A-B and exact B-A reversed direction
    const buildA = res.configs[0]!.build.config_build_id;
    const buildB = res.configs[3]!.build.config_build_id;
    const contrastAB = service.getPairContrast({
      release_id: diskRelease.release_id,
      comparison_scope_id: compositeScope.comparison_scope_id,
      cost_axis: 'cost_ref_usd',
      price_case_id: 'N100_original',
      inference_scope: 'fixed_suite',
      a_build_id: buildA,
      b_build_id: buildB,
    });
    const contrastBA = service.getPairContrast({
      release_id: diskRelease.release_id,
      comparison_scope_id: compositeScope.comparison_scope_id,
      cost_axis: 'cost_ref_usd',
      price_case_id: 'N100_original',
      inference_scope: 'fixed_suite',
      a_build_id: buildB,
      b_build_id: buildA,
    });
    expect(contrastAB).not.toBeNull();
    expect(contrastBA).not.toBeNull();
    expect(contrastAB!.d_cost.estimate).toBeCloseTo(-(contrastBA!.d_cost.estimate ?? 0), 8);
    expect(contrastAB!.d_success.estimate).toBeCloseTo(-(contrastBA!.d_success.estimate ?? 0), 8);

    // Verify Hono Explorer HTTP endpoint returns 200 for the real release
    const app = createBenchmarkApiApp(service);
    const httpRes = await app.request(`/api/benchmark/releases/${diskRelease.release_id}/scopes`);
    expect(httpRes.status).toBe(200);
  }, 60_000);

  // ── Test 2 ────────────────────────────────────────────────────────────────
  it('Test 2: runs a real mode=relay 2-config x 2-task campaign (B1 engineering + B4 finance_audit) via real Harness Relay + MeteringGatewayServer + budget calibration', async () => {
    const relayRepoRoot = path.resolve(import.meta.dirname, '../..');
    const tmpDir = mkTmp('c2o-p4-relay-');
    const outDir = path.join(tmpDir, 'out');
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });

    // Pick 1 B1 engineering task (smoke/L1) and 1 B4 finance_audit zero-code task (dev/L2)
    const b1Task = getPhase3TaskById('sm-impl-01')!;
    const b4Task = getPhase3TaskById('dev-finance_audit-01')!;
    expect(b1Task.baseId).toBe('B1');
    expect(b4Task.baseId).toBe('B4');

    const overlayFiles = new Map<string, string>();
    const shimByTask = new Map<string, string>();
    for (const spec of [b1Task, b4Task]) {
      const ovPath = path.join(tmpDir, `overlay-${spec.task.task_id}.json`);
      fs.writeFileSync(ovPath, JSON.stringify(spec.referenceSolution), 'utf8');
      overlayFiles.set(spec.task.task_id, ovPath);
      shimByTask.set(spec.task.task_id, createTaskOverlayClaudeShim(binDir, `claude-${spec.task.task_id}`, ovPath));
    }

    const secret = 'sk-p4-relay-campaign-secret';
    const upstream = await startMultiModelMockAnthropicUpstream(secret);
    const rateCard = createDefaultRateCard('2026-12-14T00:00:00.000Z');
    const costPolicy = createDefaultCostPolicy(rateCard.rate_card_id, '2026-12-14T00:00:00.000Z');
    const gateway = new MeteringGatewayServer({
      rate_card: rateCard,
      upstream: {
        base_url: upstream.baseUrl,
        api_key: secret,
        auth_mode: 'x-api-key',
        billing_provider: 'anthropic',
      },
      ledger_file_path: path.join(tmpDir, 'gateway.jsonl'),
      default_models: ['claude-opus-4-6-20260205', 'claude-sonnet-4-6-20260217'],
    });
    await gateway.start(0);

    try {
      const batchTag = 'p4_relay_2x2';
      const configs: CampaignConfigEntry[] = [
        {
          build: makeRelayBuild(batchTag, 'claude-opus-4-6-20260205', 'pool_p4_opus'),
          relay: {
            cliBinForTask: (spec: Phase3TaskSpec) => shimByTask.get(spec.task.task_id)!,
            gatewayServer: gateway,
            turnTimeoutOverrideMs: 25_000,
          },
        },
        {
          build: makeRelayBuild(batchTag, 'claude-sonnet-4-6-20260217', 'pool_p4_sonnet'),
          relay: {
            cliBinForTask: (spec: Phase3TaskSpec) => shimByTask.get(spec.task.task_id)!,
            gatewayServer: gateway,
            turnTimeoutOverrideMs: 25_000,
          },
        },
      ];

      const camp = await runSuiteCampaign({
        mode: 'relay',
        taskIds: [b1Task.task.task_id, b4Task.task.task_id],
        repeatsPerTask: 1,
        configs,
        outDir,
        rateCard,
        costPolicy,
        relayRepoRoot,
      });

      // All 4 real Relay + Gateway executions completed and passed real Phase 3 deterministic graders
      expect(camp.executions).toHaveLength(4);
      expect(camp.slotResults).toHaveLength(4);
      expect(camp.slotResults.every((s) => !s.unresolved && s.success === true)).toBe(true);
      expect(camp.costs.every((c) => c.cost_ref_usd.status === 'rated' && Number(c.cost_ref_usd.value) > 0)).toBe(true);

      // Upstream saw all 4 real HTTP calls with secret injected for BOTH models
      const upStats = upstream.getStats();
      expect(upStats.calls).toBe(4);
      expect(upStats.allSawSecret).toBe(true);
      expect(upStats.modelsRequested.filter((m) => m.includes('opus'))).toHaveLength(2);
      expect(upStats.modelsRequested.filter((m) => m.includes('sonnet'))).toHaveLength(2);

      // Opus costs strictly more than Sonnet on the same real tasks
      const opusRow = camp.summary.config_rows.find((r) => r.model_id.includes('opus'))!;
      const sonnetRow = camp.summary.config_rows.find((r) => r.model_id.includes('sonnet'))!;
      expect(opusRow.mean_cost_ref_usd!).toBeGreaterThan(sonnetRow.mean_cost_ref_usd!);

      // Empirical budget baseline calibration directly from the real Relay smoke/dev slot results
      const calPath = path.join(outDir, 'relay-budget-calibration.json');
      const cal = calibrateSuiteBudgets(camp.slotResults, camp.selectedTasks, {
        difficulties: ['L1', 'L2'],
        minTrajectoriesPerStratum: 2,
        outFile: calPath,
      });
      expect(cal.result.calibration_status).toBe('calibrated');
      expect(cal.eligible_passing_trajectories).toBe(4);
      expect(cal.rejected_heldout_trajectories).toBe(0);
      // Since mock costs are < $0.25 / $0.75, b_d strictly respects DEFAULT_B_FLOOR_USD!
      expect(Rational.parse(cal.result.baselines.L1.b_d_usd!).eq(Rational.parse(DEFAULT_B_FLOOR_USD.L1))).toBe(true);
      expect(Rational.parse(cal.result.baselines.L2.b_d_usd!).eq(Rational.parse(DEFAULT_B_FLOOR_USD.L2))).toBe(true);
      expect(cal.content_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(fs.existsSync(calPath)).toBe(true);
    } finally {
      await gateway.stop();
      await upstream.close();
    }
  }, 120_000);

  // ── Test 3 ────────────────────────────────────────────────────────────────
  it('Test 3: verifies calibrateSuiteBudgets (nearest-rank P90, DEFAULT_B_FLOOR_USD, heldout rejection) and runSuiteJudgeCalibration (Spec §5.2 thresholds)', () => {
    const allTasks = getPublicPilotTasks();
    const smokeL1 = allTasks.find((t) => t.task.set === 'smoke' && t.task.difficulty === 'L1')!;
    const devL2 = allTasks.find((t) => t.task.set === 'dev' && t.task.difficulty === 'L2')!;
    const devL3 = allTasks.find((t) => t.task.set === 'dev' && t.task.difficulty === 'L3')!;
    const frontierL3: Phase3TaskSpec = {
      ...devL3,
      task: {
        ...devL3.task,
        task_id: 'fr-cal-fixture-l3',
        task_family_id: 'fam-fr-cal-fixture-l3',
        set: 'frontier',
        visibility: 'private',
        source: 'private_authored',
      },
    };

    const mkSlot = (
      id: string,
      taskId: string,
      taskSet: LogicalSlotResult['task_set'],
      difficulty: LogicalSlotResult['difficulty'],
      coldCost: string,
      success = true,
    ): LogicalSlotResult => ({
      slot_id: `slot_${id}`,
      batch_id: 'batch_cal',
      config_id: 'cfg_cal',
      config_build_id: 'bld_cal',
      task_id: taskId,
      task_set: taskSet,
      task_family_id: 'fam_cal',
      scenario: 'impl',
      difficulty,
      trial_index: 1,
      wave_id: 'wave_1',
      inference_block_id: 'wave_1',
      grader_freeze_id: 'gf_1',
      grade_revision_set: 'rev_1',
      measurement_version: 'mv_1',
      executions: [`exec_${id}`],
      terminal_execution_id: `exec_${id}`,
      unresolved: false,
      terminal_validity: 'valid',
      terminal_state: 'completed',
      failure_class: null,
      success,
      quality: success ? 1 : 0,
      d_score: success ? 1 : 0,
      budget_eligible: true,
      operational_success: success,
      conditional_cost_ref_usd: { value: coldCost, lower: coldCost, upper: coldCost, status: 'rated', source: 'rc', evidence_ref: null },
      conditional_cost_ref_cold_usd: {
        value: coldCost,
        lower: coldCost,
        upper: coldCost,
        status: 'rated',
        source: 'rc',
        evidence_ref: null,
      },
      conditional_cost_api_list_usd: {
        value: coldCost,
        lower: coldCost,
        upper: coldCost,
        status: 'rated',
        source: 'rc',
        evidence_ref: null,
      },
      conditional_cost_api_list_cold_usd: {
        value: coldCost,
        lower: coldCost,
        upper: coldCost,
        status: 'rated',
        source: 'rc',
        evidence_ref: null,
      },
      conditional_wall_seconds: 10,
      human_approvals: 0,
      clarifications: 0,
      cache_read_input_fraction: 0,
      usage_tokens_terminal: null,
      price_cases: {},
      infra_executions: 0,
      provider_incident_executions: 0,
      contaminated_executions: 0,
      replacements_infra: 0,
      replacements_contaminated: 0,
      infra_variable_cost_usd: { value: '0', lower: '0', upper: '0', status: 'rated', source: 'rc', evidence_ref: null },
      contaminated_variable_cost_usd: { value: '0', lower: '0', upper: '0', status: 'rated', source: 'rc', evidence_ref: null },
      operational_cost_ref_usd: { value: coldCost, lower: coldCost, upper: coldCost, status: 'rated', source: 'rc', evidence_ref: null },
      operational_elapsed_seconds: 10,
      operational_elapsed_source: 'sum_executions',
      block_window_violated: false,
    });

    // 10 L1 smoke trajectories below floor ($0.05..$0.14 -> P90=$0.13 < floor $0.25 -> b_L1 = $0.25!)
    // 10 L2 dev trajectories above floor ($0.50..$1.40 -> nearest-rank P90 = 9th of 10 = $1.30 > floor $0.75 -> b_L2 = $1.30!)
    // + 12 frontier L3 trajectories that MUST be rejected as heldout!
    const slots: LogicalSlotResult[] = [];
    for (let i = 1; i <= 10; i++) {
      slots.push(mkSlot(`l1_${i}`, smokeL1.task.task_id, 'smoke', 'L1', (0.04 + i * 0.01).toFixed(2)));
      slots.push(mkSlot(`l2_${i}`, devL2.task.task_id, 'dev', 'L2', (0.4 + i * 0.1).toFixed(2)));
    }
    for (let i = 1; i <= 12; i++) {
      slots.push(mkSlot(`l3_heldout_${i}`, frontierL3.task.task_id, 'frontier', 'L3', '9.99'));
    }

    // Calibrating on L1, L2 -> calibrated, with exact nearest-rank P90 & DEFAULT_B_FLOOR_USD enforcement
    const calL1L2 = calibrateSuiteBudgets(slots, [smokeL1, devL2, frontierL3], {
      difficulties: ['L1', 'L2'],
      minTrajectoriesPerStratum: 10,
    });
    expect(calL1L2.result.calibration_status).toBe('calibrated');
    expect(calL1L2.rejected_heldout_trajectories).toBe(12);
    expect(calL1L2.result.baselines.L1.max_group_p90_usd).toBe('0.13');
    expect(calL1L2.result.baselines.L1.b_d_usd).toBe('0.25'); // floor wins!
    expect(calL1L2.result.baselines.L1.cap_usd).toBe('0.75'); // 3 * 0.25
    expect(calL1L2.result.baselines.L2.max_group_p90_usd).toBe('1.3');
    expect(calL1L2.result.baselines.L2.b_d_usd).toBe('1.3'); // P90 > floor ($0.75)!
    expect(calL1L2.result.baselines.L2.cap_usd).toBe('3.9'); // 3 * 1.30
    expect(JSON.parse(calL1L2.frozen_json).content_hash).toBe(calL1L2.content_hash);

    // Calibrating across L1..L4 MUST remain uncalibrated because L3 only had heldout (frontier) slots!
    const calAll = calibrateSuiteBudgets(slots, [smokeL1, devL2, frontierL3]);
    expect(calAll.result.calibration_status).toBe('uncalibrated');
    expect(calAll.result.reasons.some((r) => r.includes('L3') && r.includes('0 passing smoke/dev'))).toBe(true);

    // Judge calibration: passing Spec §5.2 sample set (35 gold-fail w/ 0 false-pass, 25 gold-pass w/ 0 false-fail, high QWK & repeat stability)
    const goodSamples: JudgeCalibrationSample[] = [];
    for (let i = 0; i < 35; i++) {
      const sc = i % 2; // 0 or 1
      goodSamples.push({
        sample_id: `gf_${i}`,
        gold_blocking: 'fail',
        judge_blocking: 'fail',
        gold_non_blocking_score: sc,
        judge_non_blocking_score: sc,
        repeat_judge_blocking: 'fail',
        repeat_judge_non_blocking_score: sc,
      });
    }
    for (let i = 0; i < 25; i++) {
      const sc = 2 + (i % 2); // 2 or 3
      goodSamples.push({
        sample_id: `gp_${i}`,
        gold_blocking: 'pass',
        judge_blocking: 'pass',
        gold_non_blocking_score: sc,
        judge_non_blocking_score: sc,
        repeat_judge_blocking: 'pass',
        repeat_judge_non_blocking_score: sc,
      });
    }

    const admitted = runSuiteJudgeCalibration(goodSamples, { human_human_kappa: 0.85 });
    expect(admitted.verdict).toBe('ADMITTED');
    expect(admitted.freeze_eligible).toBe(true);
    expect(admitted.report.false_pass_ucb95!).toBeLessThanOrEqual(0.1);
    expect(admitted.report.false_fail_ucb95!).toBeLessThanOrEqual(0.15);
    expect(admitted.report.quadratic_weighted_kappa!).toBeGreaterThanOrEqual(0.75);
    expect(admitted.report.repeat_stability).toBe(1);
    expect(admitted.content_hash).toMatch(/^[a-f0-9]{64}$/);

    // Judge calibration: failing Spec §5.2 (false passes violate 95% Clopper-Pearson UCB <= 0.10 & low kappa)
    const badSamples = goodSamples.map((s, idx) =>
      idx < 4 ? { ...s, judge_blocking: 'pass' as const, judge_non_blocking_score: 3, repeat_judge_blocking: 'fail' as const } : s,
    );
    const rejected = runSuiteJudgeCalibration(badSamples, { human_human_kappa: 0.85 });
    expect(rejected.verdict).toBe('REJECTED');
    expect(rejected.freeze_eligible).toBe(false);
    expect(rejected.report.failures.some((f) => f.includes('Blocking false-pass'))).toBe(true);
  });

  // ── Test 4 ────────────────────────────────────────────────────────────────
  it('Test 4: verifies RB1–RB4 telemetry compatibility & CI-5 enforcement (legacy fallback, RB1 aiCredits, RB2 runConfig, RB3 attempts[] summation, RB4 usageComplete=false)', () => {
    // 4a. Built-in compatibility verification matrix passes 5/5 checks
    const matrix = verifyRb1ToRb4Compatibility();
    expect(matrix.passed).toBe(true);
    expect(matrix.checks).toHaveLength(5);
    expect(matrix.checks.every((c) => c.passed)).toBe(true);

    const rateCard = createDefaultRateCard('2026-12-14T00:00:00.000Z');
    const costPolicy = createDefaultCostPolicy(rateCard.rate_card_id, '2026-12-14T00:00:00.000Z');

    // 4b. Legacy MessageMeta without RB1–RB4 fields falls back cleanly without error
    const legacy = extractRelayMessageTelemetry(
      { round: 1, durationMs: 2500, costUsd: 0.05, inputTokens: 3000, outputTokens: 800 },
      { harness: 'claude', executionId: 'exec_leg', billingProvider: 'anthropic', defaultModelSku: 'claude-opus-4-6-20260205' },
    );
    expect(legacy.schemaMode).toBe('legacy');
    expect(legacy.usageComplete).toBe(true);
    expect(legacy.completenessStatus).toBe('complete');
    expect(legacy.effectiveRunConfig).toBeNull();
    expect(legacy.totalAiCredits).toBeNull();
    // Legacy input/output preserve null-vs-0 T5 semantics (no fabricated cache_read=0)
    expect(legacy.metaUsageEvents[0]!.normalized.cache_read).toBeNull();
    expect(legacy.metaUsageEvents[0]!.normalized.input_total_known).toBe(3000);

    // 4c. RB1 aiCredits + mutually-exclusive buckets preserved cleanly
    const rb1 = extractRelayMessageTelemetry(
      {
        inputTokens: 15_000,
        cacheReadTokens: 5_000,
        cacheWriteTtl5mTokens: 2_000,
        outputTokens: 2_500,
        reasoningTokens: 750,
        aiCredits: 3.25,
      },
      { harness: 'copilot', executionId: 'exec_rb1_t4', billingProvider: 'github' },
    );
    expect(rb1.detectedCapabilities.rb1_rich_usage).toBe(true);
    expect(rb1.totalAiCredits).toBe(3.25);
    expect(rb1.metaUsageEvents[0]!.normalized.credits_by_class).toEqual({ ai_credits: 3.25 });
    expect(rb1.metaUsageEvents[0]!.normalized.cache_write_by_class).toEqual({ '5m': 2_000 });
    expect(rb1.metaUsageEvents[0]!.normalized.reasoning).toBe(750);

    // 4d. RB2 effective runConfig captured even after fallback switch
    const rb2 = extractRelayMessageTelemetry(
      {
        inputTokens: 4_000,
        cacheReadTokens: 0,
        outputTokens: 800,
        reasoningTokens: 0,
        usageComplete: true,
        runConfig: {
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          modelResolved: 'claude-sonnet-4-6-20260217',
          effort: 'medium',
          permission: 'edit',
          account: 'fallback-acct',
          fallbackSwitchCount: 1,
        },
        attempts: [
          {
            attemptIndex: 0,
            outcome: 'error',
            errorKind: 'overloaded',
            usage: { inputTokens: 2_000, cacheReadTokens: 0, outputTokens: 200, reasoningTokens: 0 },
            usageComplete: true,
            runConfig: {
              provider: 'claude',
              model: 'claude-opus-4-6',
              modelResolved: 'claude-opus-4-6-20260205',
              effort: 'high',
              permission: 'edit',
              account: 'primary-acct',
            },
          },
        ],
      },
      { harness: 'claude', executionId: 'exec_rb2_t4', billingProvider: 'anthropic' },
    );
    expect(rb2.detectedCapabilities.rb2_run_config).toBe(true);
    expect(rb2.fallbackSwitched).toBe(true);
    expect(rb2.effectiveRunConfig?.modelResolved).toBe('claude-sonnet-4-6-20260217');
    expect(rb2.effectiveRunConfig?.account).toBe('fallback-acct');
    expect(rb2.attemptRunConfigs).toHaveLength(2);

    // 4e. RB3 meta.attempts[] failed-attempt spend strictly summed into total cost under CI-5
    const rb3 = extractRelayMessageTelemetry(
      {
        inputTokens: 10_000,
        cacheReadTokens: 0,
        outputTokens: 2_000,
        reasoningTokens: 0,
        usageComplete: true,
        attempts: [
          {
            attemptIndex: 0,
            outcome: 'error',
            errorKind: 'resume_failed',
            usage: { inputTokens: 10_000, cacheReadTokens: 0, outputTokens: 2_000, reasoningTokens: 0 },
            usageComplete: true,
          },
          {
            attemptIndex: 1,
            outcome: 'aborted',
            errorKind: 'transient_reset',
            usage: { inputTokens: 5_000, cacheReadTokens: 0, outputTokens: 1_000, reasoningTokens: 0 },
            usageComplete: true,
          },
        ],
      },
      {
        harness: 'claude',
        executionId: 'exec_rb3_t4',
        billingProvider: 'anthropic',
        defaultModelSku: 'claude-opus-4-6-20260205',
      },
    );
    expect(rb3.attemptCount).toBe(3);
    expect(rb3.priorFailedAttemptCount).toBe(2);
    // Total across 3 attempts = 25k input ($0.125) + 5k output ($0.125) = $0.25 exact!
    const baseExec = {
      execution_id: 'exec_rb3_t4',
      slot_id: 'slot_rb3_t4',
      batch_id: 'batch_t4',
      task_id: 'sm-impl-01',
      task_set: 'smoke' as const,
      scenario: 'impl' as const,
      difficulty: 'L1' as const,
      trial_index: 1,
      execution_index: 1,
      run_order: 1,
      run_order_actual: 1,
      profile: 'bench-v1' as const,
      config_id: 'cfg_t4',
      config_build_id: 'bld_t4',
      config: {
        track: 'P' as const,
        harness: 'claude' as const,
        model_route: 'endpoint' as const,
        api_protocol: 'messages' as const,
        model_id: 'claude-opus-4-6-20260205',
        effort_effective: 'high',
        tool_profile: 'edit-shell',
      },
      config_build: {
        harness_version: '2.1.10',
        bin_path: '/opt/claude',
        bin_sha256: 'sha',
        model_resolved_id: 'claude-opus-4-6-20260205',
        model_is_alias: false,
        model_family: 'anthropic',
        relay_commit: 't4',
        bench_profile_version: BENCH_PROFILE_VERSION,
        account_class: 'api_key' as const,
        sandbox_class: 'cli_native' as const,
        effort_requested: 'high',
        billing_provider: 'anthropic',
        billing_plan_id: null,
        quota_pool_id: 'pool_t4',
        pool_equivalence_id: null,
      },
      wave_id: 'wave_1',
      inference_block_id: 'wave_1',
      planned_quota_pool_id: 'pool_t4',
      start_check: {
        workspace_start: 'fresh_snapshot' as const,
        worktree_mode: 'shared' as const,
        expected_base_tree: 't0',
        start_snapshot: { commit: 'c0', tree: 't0', parent: 'c0', source: 'runner_presend' as const, taken_at: '2026-12-14T00:00:00.000Z' },
        start_prep_failures: 0,
        session_start: 'new' as const,
        evidence_ref: 'cas://s',
      },
      relay_base_crosscheck: 'match' as const,
      relay_chain_check: 'not_applicable' as const,
      final_snapshot: { commit: 'c1', tree: 't1' },
      validity: 'valid' as const,
      terminal_state: 'completed' as const,
      infra_reason: null,
      failure_class: null,
      quota_pool_concurrency_at_start: 1,
      error_evidence_ref: null,
      process: {
        model_turns: 3,
        tool_calls: { by_kind: {}, failed: 0 },
        approvals: { total: 0, human_required: 0, auto: 0, lead_reviewed: 0, outside_sandbox: 0, denied: 0, unclassified: 0 },
        approval_event_coverage: 'verified' as const,
        approval_snapshots: [],
        clarifications: 0,
        autofix_attempts: 0,
        resume_retries: 2,
        infra_reruns: 0,
        contaminated_reruns: 0,
      },
      timing: { wall_ms_external: 9000, relay_duration_ms: 8500 },
      usage_raw: rb3.usageRawEntries,
      harvested_usage_events: rb3.metaUsageEvents,
      runner: {
        runner_version: 'c2o-runner/0.1.0',
        state: 'done' as const,
        state_history: [],
        pod: {
          pod_id: 'p1',
          runtime: 'fake' as const,
          host_id: 'h1',
          cpu: 4,
          memory_gb: 8,
          created_at: '2026-12-14T00:00:00.000Z',
          destroyed_at: '2026-12-14T00:00:00.000Z',
          exit_reason: 'completed',
        },
        relay: { conversation_id: 'c1', data_dir_created_at: '2026-12-14T00:00:00.000Z', server_restarts: 0 },
        clocks: {
          dispatch_at: '2026-12-14T00:00:00.000Z',
          first_output_at: '2026-12-14T00:00:00.000Z',
          end_signal_at: '2026-12-14T00:00:00.000Z',
          frozen_at: '2026-12-14T00:00:00.000Z',
        },
        sandbox_probe: { expected: 'cli_native' as const, available: true, evidence_ref: 'cas://sp' },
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
        model_resolved_raw: ['claude-opus-4-6-20260205'],
        schedule_block: {
          segment: 1,
          window_start: '2026-12-14T00:00:00.000Z',
          window_end: '2026-12-14T01:00:00.000Z',
          violated: false,
        },
        network: { policy: 'none' as const, allow_hosts_ref: 'cas://a', egress_log_ref: 'cas://e', denied_attempts: 0 },
        home: { overlay_manifest_hash: 'h', harvest_ref: null },
        evidence: {
          events_ref: 'cas://ev',
          approvals_ref: 'cas://ap',
          gateway_ledger_ref: 'cas://gw',
          conversation_export_ref: 'cas://ce',
          cli_logs_ref: null,
          host_load_ref: 'cas://hl',
          workspace_frozen_tree: 't1',
          workspace_tar_ref: 'cas://tar',
          final_diff_ref: 'cas://diff',
        },
        controller_outage_overlap: false,
        cache_control_applied: { method: null, verified: false },
      },
    } satisfies ExecutionRecord;

    const rb3Cost = computeExecutionCostRecord({
      execution: baseExec,
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv_t4',
    });
    expect(rb3Cost.cost_ref_usd.status).toBe('rated');
    expect(Rational.parse(rb3Cost.cost_ref_usd.value!).eq(Rational.parse('0.25'))).toBe(true);

    // 4f. RB4 usageComplete=false flagged partial/incomplete unless Gateway confirms full coverage
    const rb4Partial = extractRelayMessageTelemetry(
      { inputTokens: 6_000, cacheReadTokens: 0, outputTokens: 500, reasoningTokens: 0, usageComplete: false },
      {
        harness: 'claude',
        executionId: 'exec_rb4_partial',
        billingProvider: 'anthropic',
        defaultModelSku: 'claude-opus-4-6-20260205',
      },
    );
    expect(rb4Partial.completenessStatus).toBe('partial');
    expect(rb4Partial.usageComplete).toBe(false);

    const rb4Empty = extractRelayMessageTelemetry(
      { usageComplete: false },
      { harness: 'claude', executionId: 'exec_rb4_empty', billingProvider: 'anthropic' },
    );
    expect(rb4Empty.completenessStatus).toBe('unverifiable_incomplete');
    expect(rb4Empty.usageComplete).toBe(false);

    const partialCost = computeExecutionCostRecord({
      execution: {
        ...baseExec,
        execution_id: 'exec_rb4_partial',
        usage_raw: rb4Partial.usageRawEntries,
        harvested_usage_events: rb4Partial.metaUsageEvents,
      },
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv_t4',
    });
    expect(partialCost.cost_ref_usd.status).toBe('missing');

    // When Gateway independently confirms full request coverage -> rated cleanly
    const gwFull: UsageEvent = {
      event_id: 'gw_full_rb4',
      attempt: 1,
      component: 'member',
      billing_identity_id: 'bid_gw',
      quota_pool_id: 'pool_t4',
      billing_provider: 'anthropic',
      model_sku: 'claude-opus-4-6-20260205',
      billing_plan_id: null,
      tariff_key: 'standard',
      usage_semantics_version: 'claude-usage/1',
      evidence_ref: 'cas://gw-full',
      normalized: {
        input_uncached: 10_000,
        cache_read: 0,
        cache_write_by_class: {},
        output_nonreasoning: 2_000,
        reasoning: 0,
        credits_by_class: null,
      },
      cache_evidence_ref: null,
      batch_warm_cache: 'none',
    };
    const gwConfirmedCost = computeExecutionCostRecord({
      execution: { ...baseExec, execution_id: 'exec_rb4_gw', usage_raw: rb4Partial.usageRawEntries, harvested_usage_events: [gwFull] },
      track: 'P',
      rate_card: rateCard,
      cost_policy: costPolicy,
      measurement_version: 'mv_t4',
      gateway_events: [gwFull],
      gateway_confirms_complete: true,
    });
    expect(gwConfirmedCost.cost_ref_usd.status).toBe('rated');
    expect(Rational.parse(gwConfirmedCost.cost_ref_usd.value!).eq(Rational.parse('0.1'))).toBe(true);
  });

  // ── Test 5: HIGH-1 (Campaign build preservation, infra retries, unresolved relay trial) ──
  it('Test 5 (HIGH-1): preserves full ConfigBuildSpec, multi-execution infra retries, and unresolved relay slots without crashing', async () => {
    const tmpDir = mkTmp('c2o-p4-high1-');
    const outDir = path.join(tmpDir, 'out');
    const taskA = getPhase3TaskById('sm-impl-01')!;
    const taskB = getPhase3TaskById('sm-impl-02')!;

    // Subscription build with explicit effort_effective, billing_plan_id, quota_pool_id, model_route
    const subConfig = {
      track: 'P' as const,
      harness: 'codex' as const,
      model_route: 'native' as const,
      api_protocol: 'responses' as const,
      model_id: 'gpt-5.2-20261101',
      effort_effective: 'high',
      tool_profile: 'edit-shell',
    };
    const subConfigId = computeConfigId(subConfig);
    const subBuild: ConfigBuildSpec = {
      config_id: subConfigId,
      config_build_id: computeConfigBuildId({
        config_id: subConfigId,
        harness_version: '0.170.0',
        bin_sha256: 'sha_h1_sub',
        model_resolved_id: 'gpt-5.2-20261101',
        relay_commit: 'high1-test',
        bench_profile_version: BENCH_PROFILE_VERSION,
        account_class: 'subscription',
        sandbox_class: 'cli_native',
        billing_provider: 'openai',
        billing_plan_id: 'pro-20-monthly',
        quota_pool_id: 'pool_h1_sub_custom',
      }),
      config: subConfig,
      harness_version: '0.170.0',
      bin_path: '/opt/codex',
      bin_sha256: 'sha_h1_sub',
      model_resolved_id: 'gpt-5.2-20261101',
      model_is_alias: false,
      model_family: 'openai',
      relay_commit: 'high1-test',
      bench_profile_version: BENCH_PROFILE_VERSION,
      account_class: 'subscription',
      sandbox_class: 'cli_native',
      effort_requested: 'high',
      billing_provider: 'openai',
      billing_plan_id: 'pro-20-monthly',
      quota_pool_id: 'pool_h1_sub_custom',
      pool_equivalence_id: null,
      batch_id: 'batch_h1',
      build_flags: [],
    };

    const rateCard = createDefaultRateCard('2026-12-14T00:00:00.000Z');
    const costPolicy = createDefaultCostPolicy(rateCard.rate_card_id, '2026-12-14T00:00:00.000Z');

    // Task A: 1st attempt crashes (infra_error), 2nd replacement succeeds!
    // Task B: all 3 attempts crash -> exhausted infra retries -> unresolved LogicalSlotResult (must NOT crash campaign!)
    const attemptsByTask = new Map<string, number>();
    const camp = await runSuiteCampaign({
      mode: 'relay',
      taskIds: [taskA.task.task_id, taskB.task.task_id],
      repeatsPerTask: 1,
      configs: [
        {
          build: subBuild,
          relay: {
            driverOverrideForSlot: (spec) =>
              new FakeTrialPodDriver({
                faultFor: () => {
                  const n = (attemptsByTask.get(spec.task.task_id) ?? 0) + 1;
                  attemptsByTask.set(spec.task.task_id, n);
                  if (spec.task.task_id === taskA.task.task_id) {
                    return n === 1 ? 'controller_restart' : 'none';
                  }
                  return 'pod_crash';
                },
              }),
          },
        },
      ],
      outDir,
      rateCard,
      costPolicy,
      relayRepoRoot: path.resolve(import.meta.dirname, '../..'),
    });

    // Full subscription ConfigBuildSpec preserved (NOT fabricated api_key build!)
    expect(camp.executions.every((e) => e.config_id === subConfigId)).toBe(true);
    expect(camp.executions.every((e) => e.config.effort_effective === 'high')).toBe(true);
    expect(camp.executions.every((e) => e.config_build.account_class === 'subscription')).toBe(true);
    expect(camp.executions.every((e) => e.config_build.billing_plan_id === 'pro-20-monthly')).toBe(true);
    expect(camp.executions.every((e) => e.config_build.quota_pool_id === 'pool_h1_sub_custom')).toBe(true);

    // Task A preserved BOTH executions (infra retry + valid terminal) into LogicalSlotResult
    const slotA = camp.slotResults.find((s) => s.task_id === taskA.task.task_id)!;
    expect(slotA.unresolved).toBe(false);
    expect(slotA.executions).toHaveLength(2);
    expect(slotA.infra_executions).toBe(1);
    expect(slotA.replacements_infra).toBe(1);
    expect(slotA.conditional_cost_ref_usd.status).toBe('allocated');
    expect(slotA.conditional_cost_ref_usd.value).toBe('0.2');
    expect(slotA.operational_cost_ref_usd.value).toBe('0.2');

    // Task B exhausted infra retries -> structured unresolved slot without crashing campaign!
    const slotB = camp.slotResults.find((s) => s.task_id === taskB.task.task_id)!;
    expect(slotB.unresolved).toBe(true);
    expect(slotB.executions).toHaveLength(3);
    expect(slotB.infra_executions).toBe(3);
    expect(slotB.success).toBeNull();

    // LOW-2: config_rows reports unresolved_slots and excludes unresolved from pass_rate denominator
    const row = camp.summary.config_rows[0]!;
    expect(row.slots_total).toBe(2);
    expect(row.unresolved_slots).toBe(1);
    expect(row.slots_passed).toBe(1);
    expect(row.pass_rate).toBe(1);
  });

  // ── Test 6: HIGH-2 (Real E2E RelayPodDriver + runnerBridge -> computeExecutionCostRecord RB4 & >1% conflict) ──
  it('Test 6 (HIGH-2): E2E through RelayPodDriver + runnerBridge passes gateway_events, home_harvest_events, and gateway_confirms_complete into computeExecutionCostRecord', async () => {
    const relayRepoRoot = path.resolve(import.meta.dirname, '../..');
    const tmpDir = mkTmp('c2o-p4-high2-');
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });

    const taskSpec = getPhase3TaskById('sm-impl-01')!;
    const overlayFile = path.join(tmpDir, 'overlay.json');
    fs.writeFileSync(overlayFile, JSON.stringify(taskSpec.referenceSolution), 'utf8');

    // Helper creating a Claude shim where:
    // - mode='rb4_incomplete_cli': omits usage from Claude `result` event (so usage_raw has usage_complete=false!)
    //   while sending real HTTP request through MeteringGatewayServer (matching HOME JSONL)
    // - mode='home_divergence': writes inflated token counts (> 1% divergence) into HOME JSONL while Gateway sees true counts
    const createHigh2Shim = (name: string, mode: 'rb4_incomplete_cli' | 'home_divergence'): string => {
      const shimPath = path.join(binDir, name);
      const script = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const args = process.argv.slice(2);
const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
if (args.includes('--version')) { process.stdout.write('2.1.999 (Claude Code)\\n'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') { process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'apiKey', apiProvider: 'firstParty' }) + '\\n'); process.exit(0); }
if (args[0] === 'plugin' && args[1] === 'list') { process.stdout.write('[]\\n'); process.exit(0); }
if (args[0] === 'mcp' && args[1] === 'list') { process.stdout.write('No MCP servers configured.\\n'); process.exit(0); }

const modelIdx = args.indexOf('--model');
const requestedModel = modelIdx >= 0 ? args[modelIdx + 1] : 'claude-opus-4-6-20260205';
const sessionId = 'sess_h2_' + process.pid;
let busy = false;

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.type === 'control_request') {
    const sub = m.request && m.request.subtype;
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: sub === 'initialize' ? { claude_code_version: '2.1.999', commands: [], agents: [], models: [] } : {} } });
    return;
  }
  if (m.type !== 'user' || busy) return;
  busy = true;
  out({ type: 'system', subtype: 'init', session_id: sessionId, cwd: process.cwd(), tools: ['Bash', 'Read', 'Write', 'Edit'], mcp_servers: [], model: requestedModel, permissionMode: 'acceptEdits' });

  const baseUrl = (process.env.ANTHROPIC_BASE_URL || '').replace(/\\/+$/, '');
  let usage = { input_tokens: 4000, cache_read_input_tokens: 800, cache_creation_input_tokens: 200, output_tokens: 1000 };
  let resolvedModel = requestedModel;
  if (baseUrl) {
    const res = await fetch(baseUrl + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: requestedModel, max_tokens: 512, messages: [{ role: 'user', content: 'Solve task.' }] }),
    });
    const body = await res.json();
    if (body && body.usage) usage = body.usage;
    if (body && body.model) resolvedModel = body.model;
  }

  const overlays = JSON.parse(fs.readFileSync(${JSON.stringify(overlayFile)}, 'utf8'));
  for (const [relPath, content] of Object.entries(overlays)) {
    const target = path.resolve(process.cwd(), relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }

  const homeUsage = ${JSON.stringify(mode)} === 'home_divergence'
    ? { ...usage, input_tokens: (usage.input_tokens || 0) * 3 }
    : usage;
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const projDir = path.join(claudeHome, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, sessionId + '.jsonl'), JSON.stringify({ type: 'assistant', message: { model: resolvedModel, usage: homeUsage } }) + '\\n', 'utf8');

  const replyText = 'Done.';
  out({ type: 'assistant', session_id: sessionId, message: { id: 'msg_final', role: 'assistant', content: [{ type: 'text', text: replyText }] } });
  if (${JSON.stringify(mode)} === 'rb4_incomplete_cli') {
    // Deliberately omit usage/modelUsage in CLI result so Relay MessageMeta has usageComplete=false!
    out({ type: 'result', subtype: 'success', is_error: false, duration_ms: 60, num_turns: 1, session_id: sessionId, result: replyText });
  } else {
    out({
      type: 'result', subtype: 'success', is_error: false, duration_ms: 60, num_turns: 1, session_id: sessionId, result: replyText,
      total_cost_usd: 0.05, usage,
      modelUsage: { [resolvedModel]: { inputTokens: usage.input_tokens || 0, outputTokens: usage.output_tokens || 0, cacheReadInputTokens: usage.cache_read_input_tokens || 0, cacheCreationInputTokens: usage.cache_creation_input_tokens || 0, costUSD: 0.05 } },
    });
  }
  process.exit(0);
});
`;
      fs.writeFileSync(shimPath, script, { mode: 0o755 });
      return shimPath;
    };

    const rb4Shim = createHigh2Shim('claude-rb4', 'rb4_incomplete_cli');
    const divShim = createHigh2Shim('claude-div', 'home_divergence');

    const secret = 'sk-p4-high2-secret';
    const upstream = await startMultiModelMockAnthropicUpstream(secret);
    try {
      // 6a. RB4 gateway_confirms_complete override E2E: CLI omitted usage -> usage_raw.usage_complete=false,
      //     yet Gateway confirmed complete coverage -> computeExecutionCostRecord rates cost_ref_usd cleanly!
      const rb4Res = await runMaterializedTaskThroughRelay({
        taskSpec,
        relayRepoRoot,
        storeDir: path.join(tmpDir, 'store-rb4'),
        provider: 'claude',
        cliBin: rb4Shim,
        modelId: 'claude-opus-4-6-20260205',
        upstreamBaseUrl: upstream.baseUrl,
        upstreamApiKey: secret,
        upstreamAuthMode: 'x-api-key',
        billingProvider: 'anthropic',
        turnTimeoutOverrideMs: 25_000,
      });
      expect(rb4Res.execution.usage_raw.every((r) => r.usage_complete === false)).toBe(true);
      expect(rb4Res.gatewayEvents).toHaveLength(1);
      expect(rb4Res.homeHarvestEvents).toHaveLength(1);
      expect(rb4Res.outcome?.gateway_confirms_complete).toBe(true);
      expect(rb4Res.cost.source_conflicts).toEqual([]);
      expect(rb4Res.cost.cost_ref_usd.status).toBe('rated');
      expect(Number(rb4Res.cost.cost_ref_usd.value)).toBeGreaterThan(0);

      // 6b. Cross-source >1% divergence E2E: RelayPodDriver keeps BOTH gateway & home events,
      //     runnerBridge passes both into computeExecutionCostRecord -> conflict detected!
      const divRes = await runMaterializedTaskThroughRelay({
        taskSpec,
        relayRepoRoot,
        storeDir: path.join(tmpDir, 'store-div'),
        provider: 'claude',
        cliBin: divShim,
        modelId: 'claude-opus-4-6-20260205',
        upstreamBaseUrl: upstream.baseUrl,
        upstreamApiKey: secret,
        upstreamAuthMode: 'x-api-key',
        billingProvider: 'anthropic',
        turnTimeoutOverrideMs: 25_000,
      });
      expect(divRes.gatewayEvents).toHaveLength(1);
      expect(divRes.homeHarvestEvents).toHaveLength(1);
      expect(divRes.cost.source_conflicts.some((c) => c.includes('Cross-source input total diverges'))).toBe(true);
      expect(divRes.cost.cost_ref_usd.status).toBe('conflict');
    } finally {
      await upstream.close();
    }
  }, 120_000);

  // ── Test 7: MEDIUM-2, MEDIUM-3, MEDIUM-4, LOW-1, LOW-2 ───────────────────
  it('Test 7 (MED-2/3/4 & LOW-1/2): verifies telemetry negative/dedup fixes, multi-effort no-collision, heldout billing isolation, and CLI validation', async () => {
    // MEDIUM-2a: Negative token remainders & negative cacheWrite counts propagate to extractors.ts as conflicts (no silent clamping)
    const negCodex = extractRelayMessageTelemetry(
      {
        inputTokens: 1_000,
        cacheReadTokens: 1_500, // remainder = -500!
        outputTokens: 200,
        reasoningTokens: 350, // remainder = -150!
        usageSemantics: 'codex_inclusive',
        usageComplete: true,
      },
      { harness: 'codex', executionId: 'exec_neg_codex', defaultModelSku: 'gpt-5.2-20261101' },
    );
    expect(negCodex.metaUsageEvents[0]!.normalized.input_uncached).toBe(-500);
    expect(negCodex.metaUsageEvents[0]!.normalized.output_nonreasoning).toBe(-150);

    const negCacheWrite = extractRelayMessageTelemetry(
      {
        inputTokens: 2_000,
        cacheReadTokens: 100,
        cacheWriteTokens: 150,
        cacheWriteTtl5mTokens: 200, // default remainder = -50!
        outputTokens: 300,
        reasoningTokens: 0,
        usageSemantics: 'exclusive',
        usageComplete: true,
      },
      { harness: 'claude', executionId: 'exec_neg_cw', defaultModelSku: 'claude-opus-4-6-20260205' },
    );
    expect(negCacheWrite.metaUsageEvents[0]!.normalized.cache_write_by_class?.default).toBe(-50);
    // rawInputTotalForUsageRaw matches buildNormalizedBuckets total (2000 + 100 + 150 = 2250)
    expect(negCacheWrite.usageRawEntries[0]!.input_tokens).toBe(2_250);

    // Confirm extractNormalizedUsageEvents detects negative cache_write_by_class as a conflict!
    const dummyExecForNeg = {
      execution_id: 'exec_neg_cw',
      config: { harness: 'claude' as const },
      usage_raw: negCacheWrite.usageRawEntries,
      harvested_usage_events: negCacheWrite.metaUsageEvents,
    } as unknown as ExecutionRecord;
    const negExtracted = extractNormalizedUsageEvents({ execution: dummyExecForNeg });
    expect(negExtracted.source_conflicts.some((c) => c.includes('Negative token bucket'))).toBe(true);

    // MEDIUM-2b: topAlreadyInAttempts does NOT falsely deduplicate when inputTokens/outputTokens/aiCredits are undefined but costUsd/cache differ
    const dedupCheck = extractRelayMessageTelemetry(
      {
        costUsd: 0.12,
        cacheReadTokens: 800,
        attempts: [
          {
            attemptIndex: 0,
            outcome: 'ok',
            usage: { costUsd: 0.05, cacheReadTokens: 200 },
          },
        ],
      },
      { harness: 'claude', executionId: 'exec_dedup_diff' },
    );
    expect(dedupCheck.attemptCount).toBe(2);
    expect(dedupCheck.totals.cost_usd_cli_estimate).toBeCloseTo(0.17, 6);
    expect(dedupCheck.totals.cache_read_tokens).toBe(1_000);

    // MEDIUM-3: Multi-effort configs sharing the SAME harness, model_id, and quota_pool_id never collide in MaterializedSimPodDriver
    const sharedPool = 'pool_shared_multi_effort';
    const makeEffortBuild = (effort: string): ConfigBuildSpec => {
      const config = {
        track: 'P' as const,
        harness: 'claude' as const,
        model_route: 'native' as const,
        api_protocol: 'messages' as const,
        model_id: 'claude-sonnet-4-6-20260217',
        effort_effective: effort,
        tool_profile: 'edit-shell',
      };
      const configId = computeConfigId(config);
      return {
        config_id: configId,
        config_build_id: computeConfigBuildId({
          config_id: configId,
          harness_version: '2.1.10',
          bin_sha256: 'sha_me',
          model_resolved_id: 'claude-sonnet-4-6-20260217',
          relay_commit: 'med3',
          bench_profile_version: BENCH_PROFILE_VERSION,
          account_class: 'api_key',
          sandbox_class: 'cli_native',
          billing_provider: 'anthropic',
          billing_plan_id: null,
          quota_pool_id: sharedPool,
        }),
        config,
        harness_version: '2.1.10',
        bin_path: '/opt/claude',
        bin_sha256: 'sha_me',
        model_resolved_id: 'claude-sonnet-4-6-20260217',
        model_is_alias: false,
        model_family: 'anthropic',
        relay_commit: 'med3',
        bench_profile_version: BENCH_PROFILE_VERSION,
        account_class: 'api_key',
        sandbox_class: 'cli_native',
        effort_requested: effort,
        billing_provider: 'anthropic',
        billing_plan_id: null,
        quota_pool_id: sharedPool,
        pool_equivalence_id: null,
        batch_id: 'batch_med3',
        build_flags: [],
      };
    };

    const lowBuild = makeEffortBuild('low');
    const highBuild = makeEffortBuild('high');
    const privateSuiteDirMed3 = createTempPrivateFrontierFixtureDir();
    const outDirMed3 = mkTmp('c2o-p4-med3-');
    const med3Camp = await runSuiteCampaign({
      mode: 'materialized-sim',
      sets: ['smoke', 'frontier'],
      privateSuiteDir: privateSuiteDirMed3,
      scenarios: ['impl'],
      limitPerScenario: 1,
      configs: [
        {
          build: lowBuild,
          simProfile: {
            shouldPass: () => false,
            estimateUsage: () => ({ input_uncached: 5_000, cache_read: 0, output_nonreasoning: 500, wall_ms: 4_000 }),
          },
        },
        {
          build: highBuild,
          simProfile: {
            shouldPass: () => true,
            estimateUsage: () => ({ input_uncached: 20_000, cache_read: 0, output_nonreasoning: 3_000, wall_ms: 12_000 }),
          },
        },
      ],
      outDir: outDirMed3,
      bootstrapDraws: 30,
    });

    // lowBuild failed every slot while highBuild passed every slot (zero collision despite identical harness+model+quota_pool!)
    const lowSlots = med3Camp.slotResults.filter((s) => s.config_build_id === lowBuild.config_build_id);
    const highSlots = med3Camp.slotResults.filter((s) => s.config_build_id === highBuild.config_build_id);
    expect(lowSlots.every((s) => s.success === false)).toBe(true);
    expect(highSlots.every((s) => s.success === true)).toBe(true);

    // LOW-2: when frontier is included alongside smoke, config_rows is scoped to frontier!
    const lowRow = med3Camp.summary.config_rows.find((r) => r.config_build_id === lowBuild.config_build_id)!;
    const highRow = med3Camp.summary.config_rows.find((r) => r.config_build_id === highBuild.config_build_id)!;
    expect(lowRow.slots_total).toBe(1); // 1 frontier task (not 2 smoke+frontier!)
    expect(lowRow.pass_rate).toBe(0);
    expect(highRow.slots_total).toBe(1);
    expect(highRow.pass_rate).toBe(1);

    // MEDIUM-4: calibrateSuiteBudgets excludes heldout billing classes & requires cold_cost_usd !== null for eligible_passing_trajectories
    const smokeTask = getPhase3TaskById('sm-impl-01')!;
    const frontierTask = getPhase3TaskById('fr-impl-fixture-01', { privateSuiteDir: privateSuiteDirMed3 })!;
    const baseSlot = highSlots[0]!;
    const smokePricedSlot: LogicalSlotResult = {
      ...baseSlot,
      slot_id: 's_smoke_ok',
      task_id: smokeTask.task.task_id,
      task_set: 'smoke',
      difficulty: 'L1',
      config_build_id: 'bld_api',
      success: true,
    };
    const smokeUnpricedSlot: LogicalSlotResult = {
      ...smokePricedSlot,
      slot_id: 's_smoke_unpriced',
      terminal_execution_id: 'exec_unpriced',
      conditional_cost_api_list_cold_usd: { value: null, lower: null, upper: null, status: 'missing', source: 'none', evidence_ref: null },
      conditional_cost_ref_cold_usd: { value: null, lower: null, upper: null, status: 'missing', source: 'none', evidence_ref: null },
    };
    const heldoutSubSlot: LogicalSlotResult = {
      ...baseSlot,
      slot_id: 's_heldout_sub',
      task_id: frontierTask.task.task_id,
      task_set: 'frontier',
      difficulty: 'L3',
      config_build_id: 'bld_heldout_sub',
      success: true,
    };

    const calMed4Heldout = calibrateSuiteBudgets([smokePricedSlot, heldoutSubSlot], [smokeTask, frontierTask], {
      billingClassByBuildId: { bld_api: 'api_key', bld_heldout_sub: 'subscription' },
      difficulties: ['L1'],
      minTrajectoriesPerStratum: 1,
    });
    expect(calMed4Heldout.registered_billing_classes).toEqual(['api_key']); // subscription from heldout NOT added!
    expect(calMed4Heldout.eligible_passing_trajectories).toBe(1);
    expect(calMed4Heldout.rejected_heldout_trajectories).toBe(1);
    expect(calMed4Heldout.result.calibration_status).toBe('calibrated');

    const calMed4Unpriced = calibrateSuiteBudgets([smokePricedSlot, smokeUnpricedSlot, heldoutSubSlot], [smokeTask, frontierTask], {
      billingClassByBuildId: { bld_api: 'api_key', bld_heldout_sub: 'subscription' },
      difficulties: ['L1'],
      minTrajectoriesPerStratum: 1,
    });
    expect(calMed4Unpriced.registered_billing_classes).toEqual(['api_key']);
    expect(calMed4Unpriced.eligible_passing_trajectories).toBe(1); // unpriced smoke passing slot NOT counted!
    expect(calMed4Unpriced.result.calibration_status).toBe('uncalibrated');

    // LOW-1: CLI safe asset path & strict flag validation
    const distDir = path.resolve('/tmp/fake-dist-ui');
    expect(resolveSafeAssetPath(distDir, '/assets/app.js')).toBe(path.join(distDir, 'assets', 'app.js'));
    expect(resolveSafeAssetPath(distDir, '/assets/../../etc/passwd')).toBeNull();
    expect(resolveSafeAssetPath(distDir, '/../package.json')).toBeNull();

    expect(parsePositiveIntOption('3', 'repeats', 1)).toBe(3);
    expect(parsePositiveIntOption(undefined, 'repeats', 1)).toBe(1);
    for (const bad of ['0', '-1', '1.5', 'NaN', 'abc', true]) {
      expect(() => parsePositiveIntOption(bad, 'repeats', 1)).toThrow(/Invalid --repeats/);
    }
    expect(parseDifficultiesOption('L1,L4')).toEqual(['L1', 'L4']);
    expect(() => parseDifficultiesOption('L1,L5')).toThrow(/Invalid difficulty/);
    expect(() => parseDifficultiesOption('')).toThrow(/Invalid --difficulties/);
  }, 60_000);
});
