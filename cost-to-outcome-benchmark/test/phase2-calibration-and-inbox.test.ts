import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTelemetryCoverageMatrix } from '../src/cost/coverageMatrix.ts';
import { MeteringGatewayServer } from '../src/cost/gatewayServer.ts';
import { harvestHomeUsageEvents } from '../src/cost/homeHarvester.ts';
import { createDefaultRateCard } from '../src/fixtures/pilotTasks.ts';
import {
  drainRequestInbox,
  enqueueBenchRequestFile,
  readAcceptedBenchRequest,
  readBenchRequestStatus,
} from '../src/release/requestInbox.ts';
import { classifyExecutionError } from '../src/runner/infraClassifier.ts';
import { StatusPageArchiver } from '../src/runner/statusArchiver.ts';
import {
  calibrateBudgetBaselines,
  clopperPearsonOneSidedUpper,
  evaluateJudgeCalibration,
  quadraticWeightedKappa,
  type BudgetCalibrationTrajectory,
  type JudgeCalibrationSample,
} from '../src/stats/calibration.ts';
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

describe('Phase 2: Live HTTP MeteringGatewayServer', () => {
  it('proxies Messages, Responses, and Chat Completions with secret injection, cache stripping, rate-limit capture, Track H HTTP 402 cap, and JSONL ledger', async () => {
    const receivedUpstream: Array<{ url: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }> = [];
    const upstreamSrv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        receivedUpstream.push({ url: req.url ?? '/', headers: req.headers, body: parsed });

        if (req.url === '/v1/messages') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'x-ratelimit-remaining-requests': '42',
          });
          res.end(
            JSON.stringify({
              id: 'msg_1',
              model: 'claude-opus-4-6-20260205',
              usage: {
                input_tokens: 1000,
                cache_read_input_tokens: 400,
                cache_creation_input_tokens: 200,
                cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 0 },
                output_tokens: 300,
              },
              content: [{ type: 'text', text: 'ok' }],
            }),
          );
          return;
        }
        if (req.url === '/v1/responses') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'resp_1',
              model: 'gpt-5.2-20261101',
              usage: {
                input_tokens: 1500,
                input_tokens_details: { cached_tokens: 500 },
                output_tokens: 600,
                output_tokens_details: { reasoning_tokens: 250 },
              },
            }),
          );
          return;
        }
        if (req.url === '/v1/chat/completions') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl_1',
              model: 'qwen-3-coder-32b-20261015',
              usage: {
                prompt_tokens: 2000,
                prompt_tokens_details: { cached_tokens: 500 },
                completion_tokens: 400,
                completion_tokens_details: { reasoning_tokens: 100 },
              },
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
    const tmpDir = mkTmp('c2o-gw-');
    const ledgerPath = path.join(tmpDir, 'gateway.jsonl');
    const rateCard = createDefaultRateCard('2026-12-10T00:00:00.000Z');

    const gw = new MeteringGatewayServer({
      rate_card: rateCard,
      upstream: {
        base_url: `http://127.0.0.1:${upPort}`,
        api_key: 'sk-secret-never-in-pod',
        auth_mode: 'x-api-key',
        billing_provider: 'anthropic',
      },
      ledger_file_path: ledgerPath,
    });

    try {
      await gw.start(0);
      gw.registerExecution({
        execution_id: 'exec_gw_1',
        attempt: 1,
        component: 'member',
        billing_identity_id: 'bid_1',
        quota_pool_id: 'pool_1',
        billing_provider: 'anthropic',
        strip_prompt_cache: true,
      });

      // 1. Anthropic Messages with cache_control stripped + secret injected
      const r1 = await fetch(`${gw.endpointUrlFor('exec_gw_1', 'member')}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-opus-4-6-20260205',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'hi', cache_control: { type: 'ephemeral' } }] }],
        }),
      });
      expect(r1.status).toBe(200);
      expect(receivedUpstream[0]!.headers['x-api-key']).toBe('sk-secret-never-in-pod');
      expect(JSON.stringify(receivedUpstream[0]!.body)).not.toContain('cache_control');

      // 2. OpenAI Responses (inclusive tokens -> mutually exclusive buckets)
      const r2 = await fetch(`${gw.endpointUrlFor('exec_gw_1', 'member')}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-5.2-20261101', input: 'hello' }),
      });
      expect(r2.status).toBe(200);

      // 3. Chat Completions
      const r3 = await fetch(`${gw.endpointUrlFor('exec_gw_1', 'member')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'qwen-3-coder-32b-20261015', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(r3.status).toBe(200);

      // 4. Track H hard cold-cost cap -> pre-flight HTTP 402
      gw.registerExecution({
        execution_id: 'exec_track_h',
        attempt: 1,
        component: 'member',
        billing_identity_id: 'bid_h',
        quota_pool_id: 'pool_h',
        billing_provider: 'anthropic',
        hard_cap_usd: '0.001000',
        max_inflight_cold_usd: '0.010000',
      });
      const r4 = await fetch(`${gw.endpointUrlFor('exec_track_h', 'member')}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-4-6-20260205', messages: [{ role: 'user', content: 'blocked' }] }),
      });
      expect(r4.status).toBe(402);
      const r4Body = (await r4.json()) as { error?: { type?: string } };
      expect(r4Body.error?.type).toBe('budget_cap_exceeded');

      const events = gw.gateway.getEventsForExecution('exec_gw_1');
      expect(events).toHaveLength(3);
      expect(events[0]!.normalized.input_uncached).toBe(1000);
      expect(events[0]!.normalized.cache_read).toBe(400);
      expect(events[0]!.normalized.cache_write_by_class?.['5m']).toBe(200);
      expect(events[1]!.normalized.input_uncached).toBe(1000); // 1500 - 500
      expect(events[1]!.normalized.cache_read).toBe(500);
      expect(events[1]!.normalized.output_nonreasoning).toBe(350); // 600 - 250
      expect(events[1]!.normalized.reasoning).toBe(250);
      expect(events[2]!.normalized.input_uncached).toBe(1500); // 2000 - 500
      expect(events[2]!.normalized.output_nonreasoning).toBe(300); // 400 - 100

      const ledgerLines = fs.readFileSync(ledgerPath, 'utf8').trim().split('\n');
      expect(ledgerLines).toHaveLength(4);
      const firstRec = JSON.parse(ledgerLines[0]!) as { cache_stripped: boolean; rate_limit_headers: Record<string, string> };
      expect(firstRec.cache_stripped).toBe(true);
      expect(firstRec.rate_limit_headers['x-ratelimit-remaining-requests']).toBe('42');
      const capRec = JSON.parse(ledgerLines[3]!) as { http_status: number; cold_cost_usd: string };
      expect(capRec.http_status).toBe(402);
      expect(capRec.cold_cost_usd).toBe('0');
    } finally {
      await gw.stop();
      await new Promise<void>((resolve) => upstreamSrv.close(() => resolve()));
    }
  });
});

describe('Phase 2: HOME Harvesters & Empirical Telemetry Coverage Matrix', () => {
  it('harvests claude, codex (inclusive subtraction), and cline (null-vs-0) session logs and checks Gateway-vs-CLI diff <= 1%', () => {
    const homeDir = mkTmp('c2o-home-');

    // Claude JSONL
    const claudeDir = path.join(homeDir, '.claude', 'projects', 'proj-a');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, 'sess1.jsonl'),
      JSON.stringify({
        type: 'assistant',
        message: {
          model: 'claude-opus-4-6-20260205',
          usage: {
            input_tokens: 1000,
            cache_read_input_tokens: 200,
            cache_creation_input_tokens: 100,
            output_tokens: 400,
          },
        },
      }) + '\n',
    );
    const claudeEvents = harvestHomeUsageEvents({
      harness: 'claude',
      home_dir: homeDir,
      execution_id: 'e1',
      billing_provider: 'anthropic',
      quota_pool_id: 'pool_c',
      model_sku: 'claude-opus-4-6-20260205',
    });
    expect(claudeEvents).toHaveLength(1);
    expect(claudeEvents[0]!.normalized.input_uncached).toBe(1000);
    expect(claudeEvents[0]!.normalized.cache_read).toBe(200);

    // Codex JSONL (inclusive cached_input_tokens & reasoning_output_tokens)
    const codexDir = path.join(homeDir, '.codex', 'sessions');
    fs.mkdirSync(codexDir, { recursive: true });
    fs.writeFileSync(
      path.join(codexDir, 'rollout-1.jsonl'),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: {
              input_tokens: 2000,
              cached_input_tokens: 600,
              output_tokens: 500,
              reasoning_output_tokens: 150,
            },
          },
        },
      }) + '\n',
    );
    const codexEvents = harvestHomeUsageEvents({
      harness: 'codex',
      home_dir: homeDir,
      execution_id: 'e2',
      billing_provider: 'openai',
      quota_pool_id: 'pool_x',
      model_sku: 'gpt-5.2-20261101',
    });
    expect(codexEvents).toHaveLength(1);
    expect(codexEvents[0]!.normalized.input_uncached).toBe(1400);
    expect(codexEvents[0]!.normalized.cache_read).toBe(600);
    expect(codexEvents[0]!.normalized.output_nonreasoning).toBe(350);
    expect(codexEvents[0]!.normalized.reasoning).toBe(150);

    // Cline JSON (omitted cache fields MUST stay null, never 0)
    const clineDir = path.join(homeDir, '.cline', 'data', 'tasks', 't1');
    fs.mkdirSync(clineDir, { recursive: true });
    fs.writeFileSync(
      path.join(clineDir, 'api_conversation_history.json'),
      JSON.stringify([{ usage: { inputTokens: 800, outputTokens: 200 } }]),
    );
    const clineEvents = harvestHomeUsageEvents({
      harness: 'cline',
      home_dir: homeDir,
      execution_id: 'e3',
      billing_provider: 'anthropic',
      quota_pool_id: 'pool_cl',
      model_sku: 'claude-opus-4-6-20260205',
    });
    expect(clineEvents).toHaveLength(1);
    expect(clineEvents[0]!.normalized.input_uncached).toBeNull();
    expect(clineEvents[0]!.normalized.input_total_known).toBe(800);
    expect(clineEvents[0]!.normalized.cache_read).toBeNull();
    expect(clineEvents[0]!.normalized.cache_write_by_class).toBeNull();

    // Empirical Telemetry Coverage Matrix: pass when <= 1%, detect discrepancy when > 1%
    const mkFakeExec = (id: string, harness: 'claude' | 'codex', rawInput: number) =>
      ({
        execution_id: id,
        config: { harness, model_route: 'endpoint' },
        config_build: { model_resolved_id: harness === 'claude' ? 'claude-opus-4-6-20260205' : 'gpt-5.2-20261101' },
        runner: { model_resolved_raw: [] },
        usage_raw: [{ source: 'relay_msg_meta', input_tokens: rawInput, output_tokens: 400 }],
      }) as unknown as Parameters<typeof buildTelemetryCoverageMatrix>[0][number];
    const mkFakeCost = (id: string, status: 'rated' | 'conflict', events: typeof claudeEvents) =>
      ({
        execution_id: id,
        usage_events: events,
        cost_ref_usd: { status },
      }) as unknown as Parameters<typeof buildTelemetryCoverageMatrix>[1] extends ReadonlyMap<string, infer V> ? V : never;

    const matrix = buildTelemetryCoverageMatrix(
      [mkFakeExec('e1', 'claude', 1300), mkFakeExec('e2', 'codex', 2500)],
      new Map([
        ['e1', mkFakeCost('e1', 'rated', claudeEvents)],
        ['e2', mkFakeCost('e2', 'conflict', codexEvents)],
      ]),
    );
    const claudeRow = matrix.rows.find((r) => r.harness === 'claude')!;
    const codexRow = matrix.rows.find((r) => r.harness === 'codex')!;
    expect(claudeRow.max_gateway_vs_raw_rel_diff).toBe(0);
    expect(claudeRow.matches_inventory_expectation).toBe(true);
    expect(codexRow.conflict_count).toBe(1);
    expect(codexRow.max_gateway_vs_raw_rel_diff!).toBeGreaterThan(0.01);
    expect(matrix.all_conflicts_handled).toBe(true);
  });
});

describe('Phase 2: StatusPageArchiver -> InfraClassifier B(a) & Row 0 priority', () => {
  it('archives Statuspage v2 JSON into CAS and feeds classifyExecutionError()', () => {
    const storeDir = mkTmp('c2o-status-');
    const cas = new ContentAddressableStore(storeDir);
    const archiver = new StatusPageArchiver(cas);
    const snap = archiver.archivePayload('anthropic', 'https://status.anthropic.com/api/v2/incidents.json', {
      incidents: [
        {
          id: 'inc_anth_503',
          name: 'Elevated API errors on Messages API',
          impact: 'major',
          started_at: '2026-12-10T10:00:00.000Z',
          resolved_at: '2026-12-10T10:45:00.000Z',
          components: [{ name: 'Messages API', status: 'major_outage' }],
        },
      ],
    });

    expect(snap.archive_ref).toMatch(/^cas:\/\/sha256\//);
    expect(snap.incidents).toHaveLength(1);
    expect(snap.incidents[0]!.is_outage_or_overload).toBe(true);

    // HTTP 503 + no model output overlapping archived incident -> B(a) infra_error
    const c1 = classifyExecutionError(
      {
        execution_id: 'exec_503',
        billing_provider: 'anthropic',
        quota_pool_id: 'pool_1',
        dispatched_at: '2026-12-10T10:15:00.000Z',
        ended_at: '2026-12-10T10:15:10.000Z',
        received_any_model_output: false,
        http_status: 503,
        error_text: 'Service Unavailable',
        had_error: true,
      },
      archiver.allIncidents(),
      [],
    );
    expect(c1.validity).toBe('infra_error');
    expect(c1.infra_reason).toBe('B_provider_status_page');

    // Row 0 STILL overrides overlapping status page incident when account quota header is 0
    const c2 = classifyExecutionError(
      {
        execution_id: 'exec_429',
        billing_provider: 'anthropic',
        quota_pool_id: 'pool_1',
        dispatched_at: '2026-12-10T10:20:00.000Z',
        ended_at: '2026-12-10T10:20:05.000Z',
        received_any_model_output: false,
        http_status: 429,
        error_text: 'Rate limit exceeded',
        error_headers: { 'x-ratelimit-remaining-requests': '0' },
        had_error: true,
      },
      archiver.allIncidents(),
      [],
    );
    expect(c2.validity).toBe('valid');
    expect(c2.failure_class).toBe('rate_limited');
  });
});

describe('Phase 2: File-Based bench-request/1 Inbox Processor', () => {
  it('accepts valid requests, deduplicates (target, scenario), and quarantines forbidden/malformed files', () => {
    const storeDir = mkTmp('c2o-inbox-');
    const catalog = new BenchmarkCatalog(storeDir);

    enqueueBenchRequestFile(storeDir, {
      schema_version: 'bench-request/1',
      request_id: 'req_001',
      created_at: '2026-12-10T01:00:00.000Z',
      source: 'relay_lead',
      reason: 'unmeasured',
      priority: 'normal',
      occurrence_count: 2,
      scenario: 'impl',
      target: { config_build_id: 'cb_123' },
    });
    // Duplicate (target, scenario) with higher priority -> merges into req_001
    enqueueBenchRequestFile(storeDir, {
      schema_version: 'bench-request/1',
      request_id: 'req_002',
      created_at: '2026-12-10T01:05:00.000Z',
      source: 'relay_lead',
      reason: 'unmeasured',
      priority: 'high',
      occurrence_count: 3,
      scenario: 'impl',
      target: { config_build_id: 'cb_123' },
    });
    // Forbidden field `prompt` -> rejected & quarantined
    enqueueBenchRequestFile(storeDir, {
      schema_version: 'bench-request/1',
      request_id: 'req_bad',
      created_at: '2026-12-10T01:06:00.000Z',
      source: 'relay_lead',
      reason: 'unmeasured',
      priority: 'normal',
      occurrence_count: 1,
      scenario: 'impl',
      target: { config_build_id: 'cb_999' },
      prompt: 'secret user conversation must be blocked',
    });
    // Malformed JSON
    fs.writeFileSync(path.join(storeDir, 'requests', 'inbox', 'req_corrupt.json'), '{not-valid-json', 'utf8');

    const report = drainRequestInbox(storeDir, catalog);
    expect(report.scanned).toBe(4);
    expect(report.accepted).toBe(2);
    expect(report.rejected).toBe(2);

    // Inbox is now empty
    expect(fs.readdirSync(path.join(storeDir, 'requests', 'inbox'))).toHaveLength(0);
    // Rejected files moved out of inbox
    expect(fs.readdirSync(path.join(storeDir, 'requests', 'rejected')).sort()).toEqual(['req_bad.json', 'req_corrupt.json']);

    const merged = readAcceptedBenchRequest(storeDir, 'req_001');
    expect(merged?.priority).toBe('high');
    expect(merged?.occurrence_count).toBe(5);
    expect(readBenchRequestStatus(storeDir, 'req_001')?.state).toBe('queued');
    expect(readBenchRequestStatus(storeDir, 'req_bad')?.state).toBe('rejected');

    catalog.close();
  });
});

describe('Phase 2: Judge Calibration (§5.2) & Budget Baseline b_d (§8.8)', () => {
  it('enforces exact Clopper-Pearson UCB95, quadratic-weighted kappa, and repeat stability', () => {
    // 0/30 -> 1 - 0.05^(1/30) ≈ 0.09503 <= 0.10
    expect(clopperPearsonOneSidedUpper(0, 30, 0.05)).toBeLessThanOrEqual(0.1);
    // 4/40 -> well above 0.10
    expect(clopperPearsonOneSidedUpper(4, 40, 0.05)).toBeGreaterThan(0.15);
    // Perfect agreement -> kappa = 1
    expect(quadraticWeightedKappa([0, 1, 2, 3], [0, 1, 2, 3], 0, 3)).toBe(1);

    const passingSamples: JudgeCalibrationSample[] = [
      ...Array.from({ length: 30 }, (_, i) => ({
        sample_id: `f_${i}`,
        gold_blocking: 'fail' as const,
        judge_blocking: 'fail' as const,
        gold_non_blocking_score: i % 4,
        judge_non_blocking_score: i % 4,
        repeat_judge_blocking: 'fail' as const,
        repeat_judge_non_blocking_score: i % 4,
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        sample_id: `p_${i}`,
        gold_blocking: 'pass' as const,
        judge_blocking: 'pass' as const,
        gold_non_blocking_score: (i % 3) + 1,
        judge_non_blocking_score: (i % 3) + 1,
        repeat_judge_blocking: 'pass' as const,
        repeat_judge_non_blocking_score: (i % 3) + 1,
      })),
    ];
    const okReport = evaluateJudgeCalibration(passingSamples, { human_human_kappa: 0.85 });
    expect(okReport.freeze_eligible).toBe(true);
    expect(okReport.failures).toEqual([]);

    // Inject 2 false passes out of 30 -> UCB95 > 0.10 -> fails freeze gate
    const badSamples = passingSamples.map((s, idx) => (idx < 2 ? { ...s, judge_blocking: 'pass' as const } : s));
    const badReport = evaluateJudgeCalibration(badSamples, { human_human_kappa: 0.85 });
    expect(badReport.freeze_eligible).toBe(false);
    expect(badReport.failures.some((f) => f.includes('false-pass'))).toBe(true);
  });

  it('computes nearest-rank P90 b_d and 3*b_d cap from smoke/dev only, marking uncalibrated when <10 or missing cold cost', () => {
    const mkTraj = (
      id: string,
      split: 'smoke' | 'dev' | 'heldout',
      bc: 'api_key' | 'subscription',
      difficulty: 'L1' | 'L2',
      cost: string | null,
    ): BudgetCalibrationTrajectory => ({
      execution_id: id,
      split,
      billing_class: bc,
      difficulty,
      passed: true,
      cold_cost_usd: cost,
    });

    const trajs: BudgetCalibrationTrajectory[] = [];
    for (let i = 1; i <= 10; i++) {
      // api_key L1: 0.10..1.00 -> P90 = 0.90
      trajs.push(mkTraj(`a1_${i}`, 'dev', 'api_key', 'L1', (i * 0.1).toFixed(2)));
      // subscription L1: 0.05..0.50 -> P90 = 0.45
      trajs.push(mkTraj(`s1_${i}`, 'smoke', 'subscription', 'L1', (i * 0.05).toFixed(2)));
      // api_key L2: 0.05..0.50 -> P90 = 0.45 (below floor 0.75 -> floor wins!)
      trajs.push(mkTraj(`a2_${i}`, 'dev', 'api_key', 'L2', (i * 0.05).toFixed(2)));
      // subscription L2: 0.04..0.40 -> P90 = 0.36
      trajs.push(mkTraj(`s2_${i}`, 'dev', 'subscription', 'L2', (i * 0.04).toFixed(2)));
    }
    // Heldout trajectory with huge cost MUST be ignored!
    trajs.push(mkTraj('heldout_huge', 'heldout', 'api_key', 'L1', '999.00'));

    const res = calibrateBudgetBaselines(trajs, {
      registered_billing_classes: ['api_key', 'subscription'],
      difficulties: ['L1', 'L2'],
    });
    expect(res.calibration_status).toBe('calibrated');
    expect(res.baselines.L1.b_d_usd).toBe('0.9');
    expect(res.baselines.L1.cap_usd).toBe('2.7');
    expect(res.baselines.L2.b_d_usd).toBe('0.75'); // floor wins over 0.45
    expect(res.baselines.L2.cap_usd).toBe('2.25');

    // Missing cold cost on one trajectory -> uncalibrated
    const missingRes = calibrateBudgetBaselines(
      trajs.map((t, idx) => (idx === 0 ? { ...t, cold_cost_usd: null } : t)),
      { registered_billing_classes: ['api_key', 'subscription'], difficulties: ['L1', 'L2'] },
    );
    expect(missingRes.calibration_status).toBe('uncalibrated');
    expect(missingRes.baselines.L1.b_d_usd).toBeNull();
  });
});
