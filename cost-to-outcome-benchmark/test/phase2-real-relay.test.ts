/**
 * Phase 2 End-to-End Integration Test against a REAL Harness Relay Server.
 *
 * Proves the complete Phase 2 data path with zero external network calls or paid spend:
 *   Local Scripted Upstream HTTP Server
 *     <- HTTP MeteringGatewayServer (secret injection, usage parsing, gateway.jsonl)
 *       <- Mock Claude CLI (speaks real Claude Code stream-json + can_use_tool + HTTP POST to ANTHROPIC_BASE_URL + writes workspace file & HOME JSONL)
 *         <- REAL Harness Relay Server (`src/server/index.ts`, short-path `/tmp/c2o-.../d`, BENCH_RELAY_ENV_V1)
 *           <- RelayPodDriver (real HTTP login, /api/settings self-check, SQLite agent_sessions==0, isolated GIT_DIR snapshots, SSE before send, approval_policy v1)
 *             <- ExecutionController + Grader + CostEngine + Empirical Telemetry Coverage Matrix
 */

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { computeConfigBuildId, computeConfigId, sha256Object } from '../src/contracts/hashing.ts';
import type { ConfigBuildSpec } from '../src/contracts/types.ts';
import { computeExecutionCostRecord } from '../src/cost/costEngine.ts';
import { buildTelemetryCoverageMatrix } from '../src/cost/coverageMatrix.ts';
import { MeteringGatewayServer } from '../src/cost/gatewayServer.ts';
import { buildPilotSuiteV0, createDefaultCostPolicy, createDefaultRateCard } from '../src/fixtures/pilotTasks.ts';
import { gradeExecution } from '../src/grading/grader.ts';
import { ExecutionController } from '../src/runner/controller.ts';
import { BENCH_PROFILE_DEFINITION, BENCH_PROFILE_VERSION } from '../src/runner/harnessProfiles.ts';
import { createLockedBatchPlan } from '../src/runner/planner.ts';
import { RelayPodDriver } from '../src/runner/relayPodDriver.ts';
import { ContentAddressableStore } from '../src/store/cas.ts';
import { BenchmarkCatalog } from '../src/store/catalog.ts';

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
 * Create an executable Node.js shim speaking Claude Code 2.1.x stream-json protocol.
 * When invoked by Harness Relay with `ANTHROPIC_BASE_URL` pointing at our MeteringGatewayServer:
 *  1. Calls `${ANTHROPIC_BASE_URL}/v1/messages` over real HTTP
 *  2. Sends a `can_use_tool` control_request (testing real Relay SSE approval roundtrip!)
 *  3. Writes `src/solution.ts` into the workspace CWD
 *  4. Writes a Claude HOME session JSONL file with identical token usage
 *  5. Emits `assistant` + `result` stream-json events
 */
function createGatewayAwareClaudeShim(dir: string): string {
  const shimPath = path.join(dir, 'claude-bench-shim');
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
const sessionId = 'sess_phase2_' + process.pid;
const pending = new Map();
let busy = false;

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let m;
  try { m = JSON.parse(line); } catch { return; }

  if (m.type === 'control_response') {
    const r = m.response || {};
    const resolve = pending.get(r.request_id);
    if (resolve) {
      pending.delete(r.request_id);
      resolve(r.subtype === 'success' ? r.response || {} : { behavior: 'deny', message: String(r.error || 'denied') });
    }
    return;
  }

  if (m.type === 'control_request') {
    const sub = m.request && m.request.subtype;
    if (sub === 'initialize') {
      out({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: m.request_id,
          response: { claude_code_version: '2.1.999', commands: [], agents: [], models: [] },
        },
      });
      return;
    }
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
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

  // 1. Call real MeteringGatewayServer via ANTHROPIC_BASE_URL
  const baseUrl = (process.env.ANTHROPIC_BASE_URL || '').replace(/\\/+$/, '');
  let usage = { input_tokens: 1200, cache_read_input_tokens: 300, cache_creation_input_tokens: 100, output_tokens: 400 };
  let resolvedModel = requestedModel;
  if (baseUrl) {
    const res = await fetch(baseUrl + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: requestedModel,
        max_tokens: 256,
        messages: [{ role: 'user', content: 'Implement src/solution.ts' }],
      }),
    });
    const body = await res.json();
    if (body && body.usage) usage = body.usage;
    if (body && body.model) resolvedModel = body.model;
  }

  // 2. Request a real approval via can_use_tool (non-read-only Bash command that requires user approval)
  const reqId = 'perm_' + process.pid;
  const toolId = 'toolu_' + process.pid;
  const bashInput = { command: 'npm test', description: 'Run workspace test suite' };
  out({
    type: 'assistant',
    session_id: sessionId,
    message: { id: 'msg_t1', role: 'assistant', content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: bashInput }] },
  });
  const permPromise = new Promise((resolve) => pending.set(reqId, resolve));
  out({
    type: 'control_request',
    request_id: reqId,
    request: { subtype: 'can_use_tool', tool_name: 'Bash', input: bashInput, tool_use_id: toolId },
  });
  const permAns = await permPromise;
  const approved = permAns && permAns.behavior === 'allow';
  out({
    type: 'user',
    session_id: sessionId,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolId, content: approved ? 'phase2-check' : 'denied', is_error: !approved }],
    },
  });

  // 3. Modify real workspace file
  fs.mkdirSync(path.join(process.cwd(), 'src'), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), 'src', 'solution.ts'), 'export const answer = 42;\\n', 'utf8');

  // 4. Write HOME Claude JSONL session log for homeHarvester verification
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const projDir = path.join(claudeHome, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(
    path.join(projDir, sessionId + '.jsonl'),
    JSON.stringify({ type: 'assistant', message: { model: resolvedModel, usage } }) + '\\n',
    'utf8',
  );

  // 5. Stream assistant reply & final result
  const replyText = approved ? 'Implemented src/solution.ts after running check.' : 'Implemented src/solution.ts.';
  out({
    type: 'assistant',
    session_id: sessionId,
    message: { id: 'msg_final', role: 'assistant', content: [{ type: 'text', text: replyText }] },
  });
  out({
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 80,
    num_turns: 1,
    session_id: sessionId,
    result: replyText,
    total_cost_usd: 0.032,
    usage,
    modelUsage: {
      [resolvedModel]: {
        inputTokens: usage.input_tokens || 0,
        outputTokens: usage.output_tokens || 0,
        cacheReadInputTokens: usage.cache_read_input_tokens || 0,
        cacheCreationInputTokens: usage.cache_creation_input_tokens || 0,
        costUSD: 0.032,
      },
    },
  });
  process.exit(0);
});
`;
  fs.writeFileSync(shimPath, script, { mode: 0o755 });
  return shimPath;
}

describe('Phase 2: Real Harness Relay Server + HTTP Metering Gateway E2E', () => {
  it('runs a full trial through a real spawned Harness Relay server, MeteringGatewayServer, isolated git snapshots, SSE approvals, HOME harvester, and CostEngine', async () => {
    const tmpDir = mkTmp('c2o-e2e-');
    const storeDir = path.join(tmpDir, 'store');
    const shimDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(storeDir, { recursive: true });
    fs.mkdirSync(shimDir, { recursive: true });

    const claudeBin = createGatewayAwareClaudeShim(shimDir);

    // 1. Local scripted upstream LLM HTTP server (verifies secret injection & returns deterministic usage)
    let upstreamCalls = 0;
    let sawInjectedSecret = false;
    const upstreamSrv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (req.url === '/v1/messages') {
          upstreamCalls += 1;
          if (req.headers['x-api-key'] === 'sk-phase2-secret-broker') {
            sawInjectedSecret = true;
          }
          res.writeHead(200, {
            'content-type': 'application/json',
            'x-ratelimit-remaining-requests': '99',
          });
          res.end(
            JSON.stringify({
              id: 'msg_phase2_1',
              model: 'claude-opus-4-6-20260205',
              usage: {
                input_tokens: 1200,
                cache_read_input_tokens: 300,
                cache_creation_input_tokens: 100,
                cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 0 },
                output_tokens: 400,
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
    await new Promise<void>((resolve) => upstreamSrv.listen(0, '127.0.0.1', () => resolve()));
    const upPort = (upstreamSrv.address() as AddressInfo).port;

    const lockedAt = '2026-12-10T00:00:00.000Z';
    const rateCard = createDefaultRateCard(lockedAt);
    const costPolicy = createDefaultCostPolicy(rateCard.rate_card_id, lockedAt);
    const gwLedger = path.join(storeDir, 'gateway.jsonl');

    const gateway = new MeteringGatewayServer({
      rate_card: rateCard,
      upstream: {
        base_url: `http://127.0.0.1:${upPort}`,
        api_key: 'sk-phase2-secret-broker',
        auth_mode: 'x-api-key',
        billing_provider: 'anthropic',
      },
      ledger_file_path: gwLedger,
      default_models: ['claude-opus-4-6-20260205'],
    });
    await gateway.start(0);

    const cas = new ContentAddressableStore(storeDir);
    const catalog = new BenchmarkCatalog(storeDir);
    try {
      const suite = buildPilotSuiteV0();
      const task = suite.tasks[0]!;
      const graderFreezeId = 'gf_phase2_e2e';
      const inferencePlanId = 'ip_phase2_e2e';
      catalog.saveFreeze('grader_freeze', graderFreezeId, { version: 1 }, lockedAt);
      catalog.saveFreeze('rate_card', rateCard.rate_card_id, rateCard, lockedAt);
      catalog.saveFreeze('cost_policy', costPolicy.cost_policy_id, costPolicy, lockedAt);
      catalog.saveFreeze('cache_policy', costPolicy.cache_policy_id, { version: 1 }, lockedAt);
      catalog.saveFreeze('bench_profile', BENCH_PROFILE_VERSION, BENCH_PROFILE_DEFINITION, lockedAt);
      catalog.saveFreeze('inference_plan', inferencePlanId, { draws: 10, seed: 1 }, lockedAt);

      const batchId = 'batch_phase2_real_relay';
      const config = {
        track: 'P' as const,
        harness: 'claude' as const,
        model_route: 'endpoint' as const,
        api_protocol: 'messages' as const,
        model_id: 'claude-opus-4-6-20260205',
        effort_effective: 'cli_default',
        tool_profile: 'edit-shell',
      };
      const configId = computeConfigId(config);
      const binSha = sha256Object({ bin: claudeBin });
      const build: ConfigBuildSpec = {
        config_id: configId,
        config_build_id: computeConfigBuildId({
          config_id: configId,
          harness_version: '2.1.999',
          bin_sha256: binSha,
          model_resolved_id: 'claude-opus-4-6-20260205',
          relay_commit: 'phase2-test',
          bench_profile_version: BENCH_PROFILE_VERSION,
          account_class: 'api_key',
          sandbox_class: 'cli_native',
          billing_provider: 'anthropic',
          billing_plan_id: null,
          quota_pool_id: 'pool_phase2_claude',
        }),
        config,
        harness_version: '2.1.999',
        bin_path: claudeBin,
        bin_sha256: binSha,
        model_resolved_id: 'claude-opus-4-6-20260205',
        model_is_alias: false,
        model_family: 'anthropic',
        relay_commit: 'phase2-test',
        bench_profile_version: BENCH_PROFILE_VERSION,
        account_class: 'api_key',
        sandbox_class: 'cli_native',
        effort_requested: null,
        billing_provider: 'anthropic',
        billing_plan_id: null,
        quota_pool_id: 'pool_phase2_claude',
        pool_equivalence_id: null,
        batch_id: batchId,
        build_flags: [],
      };

      const { plan, manifest } = createLockedBatchPlan(catalog, {
        batch_id: batchId,
        track: 'P',
        suite_version: suite.suite_version,
        task_set: 'frontier',
        tasks: [task],
        builds: [build],
        repeats_per_task: 1,
        freezes: {
          grader_freeze_id: graderFreezeId,
          cost_policy_id: costPolicy.cost_policy_id,
          rate_card_id: rateCard.rate_card_id,
          cache_policy_id: costPolicy.cache_policy_id,
          bench_profile_version: BENCH_PROFILE_VERSION,
          inference_plan_id: inferencePlanId,
        },
        window_start: '2026-12-10T00:00:00.000Z',
        window_end: '2026-12-10T01:00:00.000Z',
        schedule_seed: 42,
        pod_spec: { runtime: 'docker', cpu: 2, memory_gb: 4 },
        experiment_budget_usd: '10.00',
        now: lockedAt,
      });

      const relayRepoRoot = path.resolve(import.meta.dirname, '../..');
      const driver = new RelayPodDriver({
        relay_repo_root: relayRepoRoot,
        cli_bins: { claude: claudeBin },
        gateway_server: gateway,
        seed_files_for_task: () => ({
          'README.md': '# Real Relay Bench Repo\n',
          'src/index.ts': 'export const ok = true;\n',
        }),
        run_deterministic_checks: async (_task, wsDir) => ({
          chk_solution: fs.existsSync(path.join(wsDir, 'src', 'solution.ts')),
        }),
        turn_timeout_override_ms: 25_000,
      });

      const controller = new ExecutionController({ catalog, cas, driver });
      const summary = await controller.runBatch({
        plan,
        manifest,
        tasksById: new Map([[task.task_id, task]]),
        buildsById: new Map([[build.config_build_id, build]]),
      });

      expect(summary.executions).toHaveLength(1);
      const exec = summary.executions[0]!;
      const outcome = summary.trial_outcomes.get(exec.execution_id)!;

      // 1. Real Relay execution completed cleanly with pre-send start check verified
      expect(exec.validity).toBe('valid');
      expect(exec.terminal_state).toBe('completed');
      expect(outcome.foreign_model_calls).toBe(0);
      expect(exec.start_check.start_snapshot?.source).toBe('runner_presend');

      // 2. Real git isolated diff captured `src/solution.ts`
      expect(outcome.modified_files).toContain('src/solution.ts');
      expect(outcome.final_diff_text).toContain('export const answer = 42;');
      expect(outcome.check_passes.chk_solution).toBe(true);

      // 3. Real SSE approval roundtrip occurred (`can_use_tool` -> Relay SSE -> POST /approvals/:id)
      expect(outcome.approvals_seen.length).toBeGreaterThanOrEqual(1);
      expect(exec.process.approvals.total).toBeGreaterThanOrEqual(1);

      // 4. Real MeteringGatewayServer intercepted HTTP call and injected secret broker API key
      expect(upstreamCalls).toBe(1);
      expect(sawInjectedSecret).toBe(true);
      const gwEvents = gateway.gateway.getEventsForExecution(exec.execution_id);
      expect(gwEvents).toHaveLength(1);
      expect(gwEvents[0]!.normalized.input_uncached).toBe(1200);
      expect(gwEvents[0]!.normalized.cache_read).toBe(300);
      expect(gwEvents[0]!.normalized.cache_write_by_class?.['5m']).toBe(100);
      expect(gwEvents[0]!.normalized.output_nonreasoning).toBe(400);

      // 5. CostEngine rates execution cleanly as `rated` with cold counterfactual > original (cache_read > 0)
      const cost = computeExecutionCostRecord({
        execution: exec,
        track: 'P',
        rate_card: rateCard,
        cost_policy: costPolicy,
        measurement_version: 'mv_phase2',
        judge_quota_pool_ids: new Set(['pool_judge']),
        judge_billing_identity_ids: new Set(['bid_judge']),
      });
      expect(cost.cost_ref_usd.status).toBe('rated');
      expect(Number(cost.cost_ref_usd.value)).toBeGreaterThan(0);
      expect(Number(cost.cost_ref_cold_usd.value)).toBeGreaterThan(Number(cost.cost_ref_usd.value));

      // 6. Empirical Telemetry Coverage Matrix confirms Gateway vs Relay raw diff <= 1%
      const cov = buildTelemetryCoverageMatrix([exec], new Map([[exec.execution_id, cost]]));
      expect(cov.rows).toHaveLength(1);
      expect(cov.rows[0]!.matches_inventory_expectation).toBe(true);
      expect(cov.all_conflicts_handled).toBe(true);

      // 7. Grader marks valid execution with deterministic check + integrity clean
      const checkPasses: Record<string, boolean> = {};
      for (const chk of task.graders.deterministic) checkPasses[chk.id] = true;
      const rubricScores: Record<string, 'pass' | 'fail' | 0 | 1 | 2 | 3> = {};
      for (const item of task.graders.rubric) rubricScores[item.criterion_id] = item.blocking ? 'pass' : 3;
      const grade = gradeExecution({
        execution: exec,
        task,
        grader_freeze_id: graderFreezeId,
        check_passes: checkPasses,
        rubric_scores: rubricScores,
        modified_files: outcome.modified_files,
        final_diff_text: outcome.final_diff_text,
        judge_pool_id: 'pool_judge',
        judge_identity_id: 'bid_judge',
      });
      expect(grade.success).toBe(true);
    } finally {
      catalog.close();
      await gateway.stop();
      await new Promise<void>((resolve) => upstreamSrv.close(() => resolve()));
    }
  }, 60_000);
});
