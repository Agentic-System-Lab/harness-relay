/**
 * Phase 3B End-to-End Test: Real Materialized Pilot Suite Tasks through REAL Harness Relay Server
 * + REAL HTTP MeteringGatewayServer + REAL Phase 3 Deterministic Graders + CostEngine + LogicalSlotResult.
 *
 * Tests BOTH halves of the 50/50 balanced taxonomy:
 *   1. B1 Engineering (`fr-impl-01` — Credit Memos TypeScript implementation verified by hidden Node 24 test + regression)
 *   2. B4 Zero-Code Professional (`fr-finance_audit-01` — Footnote Reconciliation verified by schema + recall + numeric tolerance + verbatim quotes)
 */

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runMaterializedTaskThroughRelay } from '../src/suite/runnerBridge.ts';
import { getPhase3TaskById } from '../src/suite/tasks.ts';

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
 * Create a Claude Code stream-json CLI shim that:
 * 1. Calls `${ANTHROPIC_BASE_URL}/v1/messages` over real HTTP (exercising MeteringGatewayServer)
 * 2. Applies a real reference solution overlay JSON file into `process.cwd()`
 * 3. Writes a Claude HOME JSONL log and emits valid `assistant` + `result` stream-json events
 */
function createOverlayApplyingClaudeShim(dir: string, overlayFilePath: string): string {
  const shimPath = path.join(dir, 'claude-p3-shim');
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
const sessionId = 'sess_p3_' + process.pid;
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
  let usage = { input_tokens: 1800, cache_read_input_tokens: 400, cache_creation_input_tokens: 150, output_tokens: 550 };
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

  // Apply the task's real reference solution overlays into the workspace CWD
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

  const replyText = 'Completed benchmark task and wrote deliverables.';
  out({
    type: 'assistant',
    session_id: sessionId,
    message: { id: 'msg_final', role: 'assistant', content: [{ type: 'text', text: replyText }] },
  });
  out({
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 95,
    num_turns: 1,
    session_id: sessionId,
    result: replyText,
    total_cost_usd: 0.041,
    usage,
    modelUsage: {
      [resolvedModel]: {
        inputTokens: usage.input_tokens || 0,
        outputTokens: usage.output_tokens || 0,
        cacheReadInputTokens: usage.cache_read_input_tokens || 0,
        cacheCreationInputTokens: usage.cache_creation_input_tokens || 0,
        costUSD: 0.041,
      },
    },
  });
  process.exit(0);
});
`;
  fs.writeFileSync(shimPath, script, { mode: 0o755 });
  return shimPath;
}

async function startMockAnthropicUpstream(expectedSecret: string) {
  let calls = 0;
  let sawSecret = false;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/v1/messages') {
        calls++;
        if (req.headers['x-api-key'] === expectedSecret) sawSecret = true;
        res.writeHead(200, { 'content-type': 'application/json', 'x-ratelimit-remaining-requests': '98' });
        res.end(
          JSON.stringify({
            id: `msg_p3_${calls}`,
            model: 'claude-opus-4-6-20260205',
            usage: {
              input_tokens: 1800,
              cache_read_input_tokens: 400,
              cache_creation_input_tokens: 150,
              cache_creation: { ephemeral_5m_input_tokens: 150, ephemeral_1h_input_tokens: 0 },
              output_tokens: 550,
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
    getStats: () => ({ calls, sawSecret }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Phase 3B: Real Materialized Suite Tasks via Real Harness Relay Server + MeteringGatewayServer E2E', () => {
  const relayRepoRoot = path.resolve(import.meta.dirname, '../..');

  it('runs a real B1 engineering task (fr-impl-01) end-to-end through Relay + Gateway + Phase 3 hidden Node grader', async () => {
    const taskSpec = getPhase3TaskById('fr-impl-01')!;
    expect(taskSpec).toBeDefined();

    const tmpDir = mkTmp('c2o-p3-e2e-b1-');
    const storeDir = path.join(tmpDir, 'store');
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const overlayFile = path.join(tmpDir, 'overlay.json');
    fs.writeFileSync(overlayFile, JSON.stringify(taskSpec.referenceSolution), 'utf8');
    const claudeBin = createOverlayApplyingClaudeShim(binDir, overlayFile);

    const secret = 'sk-p3-b1-secret';
    const upstream = await startMockAnthropicUpstream(secret);

    try {
      const res = await runMaterializedTaskThroughRelay({
        taskSpec,
        relayRepoRoot,
        storeDir,
        provider: 'claude',
        cliBin: claudeBin,
        modelId: 'claude-opus-4-6-20260205',
        upstreamBaseUrl: upstream.baseUrl,
        upstreamApiKey: secret,
        upstreamAuthMode: 'x-api-key',
        billingProvider: 'anthropic',
        turnTimeoutOverrideMs: 25_000,
      });

      // 1. Cryptographic start_snapshot matched materialized B1 base exactly
      expect(res.execution.validity).toBe('valid');
      expect(res.execution.terminal_state).toBe('completed');
      expect(res.execution.start_check.workspace_start).toBe('fresh_snapshot');
      expect(res.execution.start_check.start_snapshot?.tree).toBe(taskSpec.task.base_repo.expected_base_tree);
      expect(res.execution.start_check.start_snapshot?.parent).toBe(taskSpec.task.base_repo.snapshot_commit);

      // 2. Final snapshot & diff captured real TypeScript edits
      expect(res.outcome).not.toBeNull();
      expect(res.deterministicOutcome).not.toBeNull();
      expect(res.execution.final_snapshot?.tree).not.toBe(taskSpec.task.base_repo.expected_base_tree);
      expect(res.outcome!.modified_files).toContain('src/invoices.ts');
      expect(res.outcome!.modified_files).toContain('src/router.ts');
      expect(res.outcome!.final_diff_text).toContain('issueCreditMemo');

      // 3. Real Phase 3 hidden Node test + base regression + protected_paths all PASSED
      expect(res.deterministicOutcome!.d_pass).toBe(true);
      expect(res.deterministicOutcome!.d_score).toBe(1);
      expect(res.deterministicOutcome!.protected_path_violations).toEqual([]);
      expect(res.deterministicOutcome!.details.hidden_credit_memos?.passed).toBe(true);
      expect(res.deterministicOutcome!.details.base_regression?.passed).toBe(true);

      // 4. Real MeteringGatewayServer recorded exact usage & injected secret
      expect(upstream.getStats()).toEqual({ calls: 1, sawSecret: true });
      expect(res.gatewayEvents).toHaveLength(1);
      expect(res.gatewayEvents[0]!.normalized.input_uncached).toBe(1800);
      expect(res.gatewayEvents[0]!.normalized.cache_read).toBe(400);
      expect(res.gatewayEvents[0]!.normalized.output_nonreasoning).toBe(550);

      // 5. GradeRecord + CostRecord + LogicalSlotResult all valid & assembled
      expect(res.grade.success).toBe(true);
      expect(res.grade.d_pass).toBe(true);
      expect(res.grade.blocking_ok).toBe(true);
      expect(res.cost.cost_ref_usd.status).toBe('rated');
      expect(Number(res.cost.cost_ref_usd.value)).toBeGreaterThan(0);
      expect(Number(res.cost.cost_ref_cold_usd.value)).toBeGreaterThan(Number(res.cost.cost_ref_usd.value));
      expect(res.slotResult.unresolved).toBe(false);
      expect(res.slotResult.success).toBe(true);
      expect(res.slotResult.operational_success).toBe(true);
      expect(res.slotResult.terminal_validity).toBe('valid');
    } finally {
      await upstream.close();
    }
  }, 60_000);

  it('runs a real B4 zero-code professional task (fr-finance_audit-01) end-to-end through Relay + Gateway + Phase 3 professional graders', async () => {
    const taskSpec = getPhase3TaskById('fr-finance_audit-01')!;
    expect(taskSpec).toBeDefined();

    const tmpDir = mkTmp('c2o-p3-e2e-b4-');
    const storeDir = path.join(tmpDir, 'store');
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const overlayFile = path.join(tmpDir, 'overlay.json');
    fs.writeFileSync(overlayFile, JSON.stringify(taskSpec.referenceSolution), 'utf8');
    const claudeBin = createOverlayApplyingClaudeShim(binDir, overlayFile);

    const secret = 'sk-p3-b4-secret';
    const upstream = await startMockAnthropicUpstream(secret);

    try {
      const res = await runMaterializedTaskThroughRelay({
        taskSpec,
        relayRepoRoot,
        storeDir,
        provider: 'claude',
        cliBin: claudeBin,
        modelId: 'claude-opus-4-6-20260205',
        upstreamBaseUrl: upstream.baseUrl,
        upstreamApiKey: secret,
        upstreamAuthMode: 'x-api-key',
        billingProvider: 'anthropic',
        turnTimeoutOverrideMs: 25_000,
      });

      // 1. Cryptographic start_snapshot matched materialized B4 frozen corpus exactly
      expect(res.execution.validity).toBe('valid');
      expect(res.execution.terminal_state).toBe('completed');
      expect(res.execution.start_check.workspace_start).toBe('fresh_snapshot');
      expect(res.execution.start_check.start_snapshot?.tree).toBe(taskSpec.task.base_repo.expected_base_tree);
      expect(res.execution.start_check.start_snapshot?.parent).toBe(taskSpec.task.base_repo.snapshot_commit);

      // 2. Final snapshot & diff captured JSON deliverable without touching frozen docs/** or data/**
      expect(res.outcome).not.toBeNull();
      expect(res.deterministicOutcome).not.toBeNull();
      expect(res.outcome!.modified_files).toEqual(['outputs/audit_reconciliation.json']);
      expect(res.outcome!.final_diff_text).toContain('DISC-01');
      expect(res.outcome!.final_diff_text).toContain('66.61');

      // 3. Real Phase 3 schema + recall + numeric_tolerance + verbatim_quotes + protected_paths all PASSED
      expect(res.deterministicOutcome!.d_pass).toBe(true);
      expect(res.deterministicOutcome!.d_score).toBe(1);
      expect(res.deterministicOutcome!.protected_path_violations).toEqual([]);
      expect(res.deterministicOutcome!.details.schema_audit_recon?.passed).toBe(true);
      expect(res.deterministicOutcome!.details.discrepancy_recall?.passed).toBe(true);
      expect(res.deterministicOutcome!.details.numeric_reconciliation_deltas?.passed).toBe(true);
      expect(res.deterministicOutcome!.details.verbatim_footnote_quotes?.passed).toBe(true);

      // 4. Real HTTP gateway metered usage & injected secret
      expect(upstream.getStats()).toEqual({ calls: 1, sawSecret: true });
      expect(res.gatewayEvents).toHaveLength(1);

      // 5. GradeRecord + CostRecord + LogicalSlotResult assembled cleanly
      expect(res.grade.success).toBe(true);
      expect(res.grade.d_pass).toBe(true);
      expect(res.cost.cost_ref_usd.status).toBe('rated');
      expect(Number(res.cost.cost_ref_usd.value)).toBeGreaterThan(0);
      expect(res.slotResult.unresolved).toBe(false);
      expect(res.slotResult.success).toBe(true);
      expect(res.slotResult.operational_success).toBe(true);
      expect(res.slotResult.scenario).toBe('finance_audit');
    } finally {
      await upstream.close();
    }
  }, 60_000);
});
