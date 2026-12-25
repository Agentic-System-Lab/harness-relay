import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createConnection } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_WORKSPACE_INDEX_MIN_FILES,
  type Conversation,
  type CustomAcpHarnessView,
  type CustomAcpProbeReport,
} from '../src/shared/types';
import { createApp } from '../src/server/app';
import { runners } from '../src/server/agents';
import { API_BACKEND_UPSTREAM, backendRun } from '../src/server/backends';
import { clineError, clineProviderSettings } from '../src/server/agents/cline';
import { codexFirstPartyOpenAiEligible, codexThreadRequest } from '../src/server/agents/codex';
import { customAcpRunner } from '../src/server/agents/customAcp';
import { GOOSE_API_HOST_ENV, gooseBackendHost, gooseHome, gooseUsesHttps, prepareGoose } from '../src/server/agents/goose';
import { grokFirstPartyProxyTargets } from '../src/server/agents/grok';
import { opencodeRunConfig } from '../src/server/agents/opencode';
import { openhandsAgentSettings } from '../src/server/agents/openhands';
import { piModelsJson } from '../src/server/agents/pi';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import type { AgentRunner, RunOptions } from '../src/server/agents/types';
import { gzipSync } from 'node:zlib';
import { BlockPatchStore, looksLikeErrorOutput, passJsonArray, passSearchGroup, passTestLog } from '../src/server/toolOutputCompact';
import {
  compactionCacheStatus,
  compactionRowShown,
  estimateCompactionSavedTokens,
  mergeCompactionUsage,
  parseCompactionUsage,
} from '../src/shared/compaction';
import {
  detectDialect,
  diffProxyMetrics,
  extractUsageFromResponse,
  LlmCostProxy,
  proxyCallCountsSavings,
  proxyRouteEligible,
  resolveProxyTargetUrl,
  rewriteRequestPayload,
} from '../src/server/llmCostProxy';

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

describe('toolOutputCompact (Phase 2)', () => {
  it('replaces repeated file re-reads with cross-tool pointers even after an edit shifts line numbers', () => {
    const store = new BlockPatchStore({ level: 'medium' });
    const lines = Array.from(
      { length: 80 },
      (_, i) => `${String(i + 1).padStart(5)}→export const line_${i + 1} = "value_${i + 1}_padding_for_size";`,
    );
    const firstRead = lines.join('\n');

    const r1 = store.compactBlock('call_1', firstRead, { label: 'Read src/app.ts' });
    expect(r1.changed).toBe(false);
    expect(r1.text).toBe(firstRead);

    // Insert 1 new line after line 30 (shifting lines 31..80 to 32..81!)
    const editedLines = [
      ...lines.slice(0, 30),
      '   31→export const INSERTED_LINE = "new_feature";',
      ...Array.from(
        { length: 50 },
        (_, i) => `${String(i + 32).padStart(5)}→export const line_${i + 31} = "value_${i + 31}_padding_for_size";`,
      ),
    ];
    const secondRead = editedLines.join('\n');
    const r2 = store.compactBlock('call_2', secondRead, { label: 'Read src/app.ts' });

    expect(r2.changed).toBe(true);
    expect(r2.pointerHits).toBe(2);
    expect(r2.pointerLinesSaved).toBe(80);
    expect(r2.text).toContain('[same 30 lines as output #1 (Read src/app.ts), lines 1-30]');
    expect(r2.text).toContain('export const INSERTED_LINE = "new_feature";');
    expect(r2.text).toContain('[same 50 lines as output #1 (Read src/app.ts), lines 31-80]');
    expect(r2.compactedChars).toBeLessThan(r2.rawChars * 0.15);

    // Idempotency: re-applying on a later turn returns the exact same frozen text (zero cache invalidation!)
    const r2Replay = store.compactBlock('call_2', secondRead, { label: 'Read src/app.ts' });
    expect(r2Replay.cached).toBe(true);
    expect(r2Replay.text).toBe(r2.text);
  });

  it('compacts verbose passing test logs while keeping failures and summary', () => {
    const log = [
      ...Array.from({ length: 24 }, (_, i) => ` ✓ test/suite.test.ts > case ${i + 1} passes cleanly (12ms)`),
      ' × test/suite.test.ts > case 25 fails with mismatch',
      '   AssertionError: expected 1 to be 2',
      ' Test Files  1 failed | 1 passed (2)',
      ' Tests  1 failed | 24 passed (25)',
    ].join('\n');
    const res = passTestLog(log);
    expect(res.changed).toBe(true);
    expect(res.text).toContain('[24 passing test lines omitted]');
    expect(res.text).toContain('AssertionError: expected 1 to be 2');
    expect(res.text).toContain('Tests  1 failed | 24 passed (25)');
  });

  it('groups grep output by file path', () => {
    const grep = Array.from(
      { length: 16 },
      (_, i) => `src/server/very/long/nested/module/orchestrator.ts:${100 + i}: const value_${i} = compute(${i});`,
    ).join('\n');
    const res = passSearchGroup(grep);
    expect(res.changed).toBe(true);
    expect(res.text.startsWith('src/server/very/long/nested/module/orchestrator.ts:\n')).toBe(true);
    expect(res.text.length).toBeLessThan(grep.length * 0.65);
  });

  it('compacts homogeneous JSON arrays in heavy mode', () => {
    const items = Array.from({ length: 30 }, (_, i) => ({
      id: `item_${i}`,
      name: `Service Record Number ${i}`,
      region: 'us-west-2',
      status: 'active',
      latencyMs: 10 + i,
    }));
    const raw = JSON.stringify({ rows: items }, null, 2);
    const res = passJsonArray(raw);
    expect(res.changed).toBe(true);
    expect(res.text).toContain('"_compacted_array": true');
    expect(res.text).toContain('"total_items": 30');
    expect(res.text).toContain('"omitted_items": 25');
  });

  it('never modifies error tool results', () => {
    const store = new BlockPatchStore({ level: 'heavy' });
    const errText = Array.from({ length: 40 }, (_, i) => ` ✓ line ${i}`).join('\n');
    const res = store.compactBlock('err_1', errText, { isError: true });
    expect(res.changed).toBe(false);
    expect(res.text).toBe(errText);
  });
});

describe('LlmCostProxy (Phase 2)', () => {
  it('rewrites Anthropic & OpenAI requests while preserving prompt prefix stability across turns', () => {
    const store = new BlockPatchStore({ level: 'medium' });
    const fileText = Array.from({ length: 60 }, (_, i) => `${i + 1}→const field_${i} = "some_long_content_${i}";`).join('\n');

    const turn1 = {
      model: 'claude-haiku-4-5',
      messages: [
        { role: 'user', content: 'Inspect foo.ts' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: 'foo.ts' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: fileText }] },
      ],
    };
    const r1 = rewriteRequestPayload('anthropic', turn1, store);
    expect(r1.compactedThisTurn).toBe(0);

    // Turn 2 re-reads foo.ts with 1 line changed -> compacted via cross-tool pointers, and turn 1 messages stay hash-identical!
    const edited = fileText.replace('const field_25 = "some_long_content_25";', 'const field_25 = "CHANGED";');
    const turn2 = {
      model: 'claude-haiku-4-5',
      messages: [
        ...turn1.messages,
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_2', name: 'Read', input: { file_path: 'foo.ts' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_2', content: edited }] },
      ],
    };
    const r2 = rewriteRequestPayload('anthropic', turn2, store);
    expect(r2.compactedThisTurn).toBe(1);
    expect(r2.messageHashes.slice(0, 3)).toEqual(r1.messageHashes);
  });

  it('extracts usage from Anthropic SSE streams and forwards end-to-end over loopback HTTP', async () => {
    const sse = [
      'event: message_start',
      'data: {"type":"message_start","message":{"usage":{"input_tokens":12,"cache_creation_input_tokens":500,"cache_read_input_tokens":4200,"output_tokens":1}}}',
      '',
      'event: message_delta',
      'data: {"type":"message_delta","usage":{"output_tokens":88}}',
      '',
    ].join('\n');
    expect(extractUsageFromResponse('text/event-stream', sse)).toEqual({
      inputTokens: 12,
      cacheCreationTokens: 500,
      cacheReadTokens: 4200,
      outputTokens: 88,
    });

    const receivedBodies: Array<Record<string, unknown>> = [];
    const upstream: Server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        receivedBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(sse);
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()));
    cleanup.push(() => new Promise((r) => upstream.close(() => r())));

    const proxy = new LlmCostProxy();
    await proxy.start();
    cleanup.push(() => proxy.stop());

    const upPort = (upstream.address() as AddressInfo).port;
    const route = proxy.createRoute(`http://127.0.0.1:${upPort}`, { level: 'medium' });

    const bigFile = Array.from({ length: 50 }, (_, i) => `${i + 1}→const alpha_${i} = "payload_${i}";`).join('\n');
    const req1 = {
      model: 'claude-haiku-4-5',
      messages: [
        { role: 'user', content: 'read' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: bigFile }] },
      ],
    };
    const res1 = await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify(req1),
    });
    expect(res1.status).toBe(200);
    await res1.text();

    const req2 = {
      model: 'claude-haiku-4-5',
      messages: [
        ...req1.messages,
        { role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'a.ts' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: bigFile }] },
      ],
    };
    const res2 = await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify(req2),
    });
    expect(res2.status).toBe(200);
    await res2.text();

    const m = route.metrics();
    expect(m.llmCalls).toBe(2);
    expect(m.cacheReadTokens).toBe(8400);
    expect(m.outputTokens).toBe(176);
    expect(m.prefixStableTurns).toBe(1);
    expect(m.prefixDriftTurns).toBe(0);
    expect(m.patchStats.pointerHits).toBe(1);
    expect(m.patchStats.savedChars).toBeGreaterThan(1500);
    expect(JSON.stringify(receivedBodies[1])).toContain('[same 50 lines as output #1');

    // Security: Origin header rejected with 403
    const bad = await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: '{}',
    });
    expect(bad.status).toBe(403);

    // Closed route rejected with 404
    route.close();
    const closed = await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(closed.status).toBe(404);
  });

  it('rewrites OpenAI Chat Completions and OpenAI Responses tool outputs with cross-tool pointers', () => {
    const bigFile = Array.from({ length: 40 }, (_, i) => `${i + 1}→export const entry_${i} = "content_${i}";`).join('\n');

    const chatStore = new BlockPatchStore({ level: 'medium' });
    const chatTurn1 = {
      model: 'gpt-4.1',
      messages: [
        { role: 'user', content: 'read file' },
        { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'Read', arguments: '{"path":"x.ts"}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: bigFile },
      ],
    };
    rewriteRequestPayload('openai-chat', chatTurn1, chatStore);
    const chatTurn2 = {
      model: 'gpt-4.1',
      messages: [
        ...chatTurn1.messages,
        { role: 'assistant', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'Read', arguments: '{"path":"x.ts"}' } }] },
        { role: 'tool', tool_call_id: 'c2', content: bigFile },
      ],
    };
    const chatRes2 = rewriteRequestPayload('openai-chat', chatTurn2, chatStore);
    expect(chatRes2.compactedThisTurn).toBe(1);
    expect(JSON.stringify(chatRes2.payload)).toContain('[same 40 lines as output #1 (Read x.ts), lines 1-40]');

    const respStore = new BlockPatchStore({ level: 'medium' });
    const respTurn1 = {
      model: 'gpt-5',
      input: [
        { type: 'function_call', call_id: 'r1', name: 'Read', arguments: '{"path":"y.ts"}' },
        { type: 'function_call_output', call_id: 'r1', output: bigFile },
      ],
    };
    rewriteRequestPayload('openai-responses', respTurn1, respStore);
    const respTurn2 = {
      model: 'gpt-5',
      input: [
        ...respTurn1.input,
        { type: 'function_call', call_id: 'r2', name: 'Read', arguments: '{"path":"y.ts"}' },
        { type: 'function_call_output', call_id: 'r2', output: bigFile },
      ],
    };
    const respRes2 = rewriteRequestPayload('openai-responses', respTurn2, respStore);
    expect(respRes2.compactedThisTurn).toBe(1);
    expect(JSON.stringify(respRes2.payload)).toContain('[same 40 lines as output #1 (Read y.ts), lines 1-40]');
  });

  it('persists Token cost optimization settings via /api/cost-optimization/settings and defaults to ON', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-cost-api-'));
    const db = openDatabase(join(dir, 'relay.db'));
    cleanup.push(async () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const settings = new SettingsStore(db);
    // Explicit production defaults (independent of test/setup.ts env overrides) are ON.
    expect(
      settings.costOptimization({
        costProxy: 'medium',
        workspaceIndex: true,
        workspaceIndexMinFiles: DEFAULT_WORKSPACE_INDEX_MIN_FILES,
        workspaceIndexMaxFileKb: 2048,
        workspaceIndexMaxFiles: 10_000,
      }),
    ).toEqual({
      costProxy: 'medium',
      costProxySource: 'default',
      workspaceIndex: true,
      workspaceIndexSource: 'default',
      workspaceIndexMinFiles: 10,
      workspaceIndexMaxFileKb: 2048,
      workspaceIndexMaxFiles: 10_000,
    });

    const store = new Store(db);
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const orchestrator = new Orchestrator(store, hub, settings);
    const app = createApp({ auth: null, store, orchestrator, providers, hub, settings });
    const host = { Host: '127.0.0.1:8787' };
    const put = (body: unknown) => ({
      method: 'PUT',
      headers: { ...host, Origin: 'http://127.0.0.1:8787', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const r1 = await app.request('/api/cost-optimization/settings', { headers: host });
    expect(r1.status).toBe(200);

    const r2 = await app.request(
      '/api/cost-optimization/settings',
      put({
        costProxy: 'heavy',
        workspaceIndex: true,
        workspaceIndexMinFiles: 50,
        workspaceIndexMaxFileKb: 4096,
        workspaceIndexMaxFiles: 25_000,
      }),
    );
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual({
      costProxy: 'heavy',
      costProxySource: 'saved',
      workspaceIndex: true,
      workspaceIndexSource: 'saved',
      workspaceIndexMinFiles: 50,
      workspaceIndexMaxFileKb: 4096,
      workspaceIndexMaxFiles: 25_000,
    });

    const r3 = await app.request('/api/cost-optimization/settings', put({ costProxy: 'off', workspaceIndex: false }));
    expect(r3.status).toBe(200);
    expect(await r3.json()).toMatchObject({
      costProxy: 'off',
      workspaceIndex: false,
      workspaceIndexMinFiles: 50,
      workspaceIndexMaxFileKb: 4096,
      workspaceIndexMaxFiles: 25_000,
    });

    const badLevel = await app.request('/api/cost-optimization/settings', put({ costProxy: 'invalid' }));
    expect(badLevel.status).toBe(400);
    const badMin = await app.request('/api/cost-optimization/settings', put({ workspaceIndexMinFiles: -1 }));
    expect(badMin.status).toBe(400);
    const badMaxKb = await app.request('/api/cost-optimization/settings', put({ workspaceIndexMaxFileKb: 32 }));
    expect(badMaxKb.status).toBe(400);
    const badMaxFiles = await app.request('/api/cost-optimization/settings', put({ workspaceIndexMaxFiles: 50 }));
    expect(badMaxFiles.status).toBe(400);
    const empty = await app.request('/api/cost-optimization/settings', put({}));
    expect(empty.status).toBe(400);
  });

  it('deduplicates /v1 on custom endpoints, rejects path traversal, and keeps count_tokens passthrough', async () => {
    expect(detectDialect('/v1/messages')).toBe('anthropic');
    expect(detectDialect('/messages')).toBe('anthropic');
    expect(detectDialect('/v1/messages/count_tokens')).toBe('passthrough');
    expect(detectDialect('/v1/chat/completions')).toBe('openai-chat');
    expect(detectDialect('/chat/completions')).toBe('openai-chat');
    expect(detectDialect('/v1/responses')).toBe('openai-responses');
    expect(detectDialect('/responses')).toBe('openai-responses');

    expect(resolveProxyTargetUrl(API_BACKEND_UPSTREAM.anthropic, '/messages')).toBe('https://api.anthropic.com/v1/messages');
    expect(resolveProxyTargetUrl(API_BACKEND_UPSTREAM.anthropic, '/v1/messages')).toBe('https://api.anthropic.com/v1/messages');

    expect(resolveProxyTargetUrl('http://localhost:11434/v1', '/v1/messages')).toBe('http://localhost:11434/v1/messages');
    expect(resolveProxyTargetUrl('http://localhost:11434', '/v1/messages')).toBe('http://localhost:11434/v1/messages');
    expect(resolveProxyTargetUrl('http://localhost:11434/v1', '/../admin')).toBeUndefined();
    expect(resolveProxyTargetUrl('http://localhost:11434/v1', '/%2e%2e/admin')).toBeUndefined();

    const seenPaths: string[] = [];
    const seenEncodings: Array<string | undefined> = [];
    let dropStream = false;
    const upstream: Server = createServer((req, res) => {
      seenPaths.push(req.url ?? '');
      seenEncodings.push(req.headers['content-encoding']);
      req.resume();
      req.on('end', () => {
        if (dropStream) {
          dropStream = false;
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('event: message_start\ndata: {}\n\n');
          res.socket?.destroy();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    cleanup.push(() => new Promise<void>((r) => upstream.close(() => r())));
    const upPort = (upstream.address() as AddressInfo).port;

    const proxy = new LlmCostProxy();
    await proxy.start();
    cleanup.push(() => proxy.stop());
    const route = proxy.createRoute(`http://127.0.0.1:${upPort}/v1`, { level: 'medium' });

    // 1. /v1 upstream + /v1/messages must NOT become /v1/v1/messages
    const r1 = await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'qwen', messages: [] }),
    });
    expect(r1.status).toBe(200);
    expect(seenPaths[0]).toBe('/v1/messages');

    // 2. count_tokens is passthrough and does NOT increment llmCalls
    const r2 = await fetch(`${route.baseUrl}/v1/messages/count_tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'qwen', messages: [] }),
    });
    expect(r2.status).toBe(200);
    expect(route.metrics().llmCalls).toBe(1);

    // 3. Raw path traversal rejected with 400 (httpRequest avoids WHATWG URL client-side normalization)
    const traversalStatus = await new Promise<number>((resolve, reject) => {
      const parsed = new URL(route.baseUrl);
      const req = httpRequest(
        { hostname: '127.0.0.1', port: parsed.port, path: `${parsed.pathname}/%2e%2e/secret`, method: 'GET' },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(traversalStatus).toBe(400);

    // 4. Compressed request preserves Content-Encoding untouched
    const gz = gzipSync(Buffer.from(JSON.stringify({ model: 'qwen', messages: [] })));
    const r4 = await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      body: gz,
    });
    expect(r4.status).toBe(200);
    expect(seenEncodings[seenEncodings.length - 1]).toBe('gzip');

    // 5. Mid-stream upstream socket reset does not crash the proxy; subsequent request succeeds
    dropStream = true;
    await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'qwen', messages: [] }),
    }).catch(() => undefined);

    const r5 = await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'qwen', messages: [] }),
    });
    expect(r5.status).toBe(200);
  });

  it('prevents cross-tool pointers from blinding subagents or post-compaction turns, and preserves OpenAI error outputs', () => {
    const bigFile = Array.from({ length: 45 }, (_, i) => `${i + 1}→export const line_${i} = "payload_${i}";`).join('\n');
    const store = new BlockPatchStore({ level: 'medium' });

    // Main conversation Turn 1 reads bigFile
    const mainTurn1 = {
      model: 'claude-opus-5-6',
      messages: [
        { role: 'assistant', content: [{ type: 'tool_use', id: 'main-1', name: 'Read', input: { file_path: 'big.ts' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'main-1', content: bigFile }] },
      ],
    };
    rewriteRequestPayload('anthropic', mainTurn1, store);

    // Subagent on the same route has an independent messages array WITHOUT main-1 -> must receive FULL file
    const subagentReq = {
      model: 'claude-opus-5-6',
      messages: [
        { role: 'assistant', content: [{ type: 'tool_use', id: 'sub-1', name: 'Read', input: { file_path: 'big.ts' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'sub-1', content: bigFile }] },
      ],
    };
    const subRes = rewriteRequestPayload('anthropic', subagentReq, store);
    expect(JSON.stringify(subRes.payload)).not.toContain('[same ');
    expect(JSON.stringify(subRes.payload)).toContain('export const line_0');

    // Main conversation Turn 2 WITH main-1 still present -> DOES get pointer
    const mainTurn2 = {
      model: 'claude-opus-5-6',
      messages: [
        ...mainTurn1.messages,
        { role: 'assistant', content: [{ type: 'tool_use', id: 'main-2', name: 'Read', input: { file_path: 'big.ts' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'main-2', content: bigFile }] },
      ],
    };
    const m2Res = rewriteRequestPayload('anthropic', mainTurn2, store);
    expect(JSON.stringify(m2Res.payload)).toContain('[same 45 lines as output #1');

    // Post-compaction Turn 3: main-1 was evicted from messages -> main-2 re-read must NOT return dangling pointer
    const postCompactTurn = {
      model: 'claude-opus-5-6',
      messages: [
        { role: 'user', content: 'Summary of earlier work' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'main-2', name: 'Read', input: { file_path: 'big.ts' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'main-2', content: bigFile }] },
      ],
    };
    const m3Res = rewriteRequestPayload('anthropic', postCompactTurn, store);
    expect(JSON.stringify(m3Res.payload)).not.toContain('[same ');
    expect(JSON.stringify(m3Res.payload)).toContain('export const line_0');

    // OpenAI error output protection (no explicit is_error boolean)
    const traceback = `Traceback (most recent call last):\n${Array.from({ length: 30 }, (_, i) => `  File "app.py", line ${i + 1}, in fn\n    raise ValueError("bad ${i}")`).join('\n')}`;
    expect(looksLikeErrorOutput(traceback)).toBe(true);
    expect(looksLikeErrorOutput('Exit code: 1\nFAIL src/a.test.ts')).toBe(true);
    expect(looksLikeErrorOutput(bigFile)).toBe(false);

    const oaStore = new BlockPatchStore({ level: 'medium' });
    const oaErr1 = {
      model: 'gpt-6.3-astra',
      messages: [
        { role: 'assistant', tool_calls: [{ id: 'e1', type: 'function', function: { name: 'Bash', arguments: '{"cmd":"pytest"}' } }] },
        { role: 'tool', tool_call_id: 'e1', content: traceback },
        { role: 'assistant', tool_calls: [{ id: 'e2', type: 'function', function: { name: 'Bash', arguments: '{"cmd":"pytest"}' } }] },
        { role: 'tool', tool_call_id: 'e2', content: traceback },
      ],
    };
    const oaRes = rewriteRequestPayload('openai-chat', oaErr1, oaStore);
    expect(oaRes.compactedThisTurn).toBe(0);
    expect(JSON.stringify(oaRes.payload)).not.toContain('[same ');
  });

  it('rejects WebSocket upgrades with 426 on admitted routes (and 403 on bad host/Origin) so Codex falls back to HTTP SSE', async () => {
    const proxy = new LlmCostProxy();
    const port = await proxy.start();
    cleanup.push(() => proxy.stop());
    const route = proxy.createRoute('https://api.openai.com/v1', { level: 'medium' });
    const routePath = new URL(route.baseUrl).pathname;

    const sendUpgrade = (rawReq: string) =>
      new Promise<string>((resolve, reject) => {
        const sock = createConnection({ host: '127.0.0.1', port }, () => sock.write(rawReq));
        let out = '';
        sock.on('data', (d) => (out += d.toString('utf8')));
        sock.on('end', () => resolve(out));
        sock.on('error', reject);
      });

    const validResp = await sendUpgrade(
      `GET ${routePath}/responses HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    expect(validResp.startsWith('HTTP/1.1 426 ')).toBe(true);

    const badOriginResp = await sendUpgrade(
      `GET ${routePath}/responses HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: https://evil.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    expect(badOriginResp.startsWith('HTTP/1.1 403 ')).toBe(true);

    const badRouteResp = await sendUpgrade(
      `GET /r/unknown_route_123456789/responses HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    expect(badRouteResp.startsWith('HTTP/1.1 404 ')).toBe(true);
  });

  it('checks first-party eligibility for Codex (API key only, never ChatGPT OAuth) and Grok (respecting custom overrides)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-cli-proxy-'));
    cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));

    // Codex: env API key eligible, custom OPENAI_BASE_URL excluded
    const codexEmpty = join(dir, 'codex-empty');
    mkdirSync(codexEmpty, { recursive: true });
    expect(codexFirstPartyOpenAiEligible({ CODEX_HOME: codexEmpty, OPENAI_API_KEY: 'sk-1' })).toBe(true);
    expect(codexFirstPartyOpenAiEligible({ CODEX_HOME: codexEmpty, CODEX_API_KEY: 'sk-2' })).toBe(true);
    expect(codexFirstPartyOpenAiEligible({ CODEX_HOME: codexEmpty })).toBe(false);
    expect(
      codexFirstPartyOpenAiEligible({
        CODEX_HOME: codexEmpty,
        OPENAI_API_KEY: 'sk-1',
        OPENAI_BASE_URL: 'https://proxy.corp.example/v1',
      }),
    ).toBe(false);

    // Codex: ChatGPT OAuth in auth.json is NOT eligible; apikey mode IS eligible
    const codexChatgpt = join(dir, 'codex-chatgpt');
    mkdirSync(codexChatgpt, { recursive: true });
    writeFileSync(join(codexChatgpt, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'tok' } }));
    expect(codexFirstPartyOpenAiEligible({ CODEX_HOME: codexChatgpt })).toBe(false);

    const codexApiAuth = join(dir, 'codex-apiauth');
    mkdirSync(codexApiAuth, { recursive: true });
    writeFileSync(join(codexApiAuth, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-saved' }));
    expect(codexFirstPartyOpenAiEligible({ CODEX_HOME: codexApiAuth })).toBe(true);

    // Codex: custom model_provider or openai_base_url in config.toml disables proxy
    const codexCustomCfg = join(dir, 'codex-custom');
    mkdirSync(codexCustomCfg, { recursive: true });
    writeFileSync(join(codexCustomCfg, 'config.toml'), 'model_provider = "azure"\n');
    expect(codexFirstPartyOpenAiEligible({ CODEX_HOME: codexCustomCfg, OPENAI_API_KEY: 'sk-1' })).toBe(false);

    // Codex thread request carries openai_base_url when codexOpenAiBaseUrl is set
    const req = codexThreadRequest({
      cwd: dir,
      permission: 'edit',
      systemPrompt: 'sys',
      codexOpenAiBaseUrl: 'http://127.0.0.1:45555/r/tok12345678901234',
    });
    expect((req.params.config as Record<string, unknown>).openai_base_url).toBe('http://127.0.0.1:45555/r/tok12345678901234');

    // Grok: defaults eligible; custom GROK_MODELS_BASE_URL or [endpoints] overrides respected
    const grokDefault = join(dir, 'grok-default');
    mkdirSync(grokDefault, { recursive: true });
    expect(grokFirstPartyProxyTargets({ GROK_HOME: grokDefault })).toEqual({ cliChatProxy: true, xaiApi: true });
    expect(grokFirstPartyProxyTargets({ GROK_HOME: grokDefault, GROK_MODELS_BASE_URL: 'https://vllm.local/v1' })).toEqual({
      cliChatProxy: false,
      xaiApi: false,
    });
    expect(grokFirstPartyProxyTargets({ GROK_HOME: grokDefault, GROK_XAI_API_BASE_URL: 'https://custom-xai.example/v1' })).toEqual({
      cliChatProxy: true,
      xaiApi: false,
    });

    const grokCustomCfg = join(dir, 'grok-custom');
    mkdirSync(grokCustomCfg, { recursive: true });
    writeFileSync(join(grokCustomCfg, 'config.toml'), '[endpoints]\ncli_chat_proxy_base_url = "https://grok-corp.example/v1"\n');
    expect(grokFirstPartyProxyTargets({ GROK_HOME: grokCustomCfg })).toEqual({ cliChatProxy: false, xaiApi: true });
  });

  it('routes all five open agents (OpenCode, Goose, Cline, OpenHands, Pi) on API backends through apiBaseUrls', () => {
    const proxyUrl = 'http://127.0.0.1:45678/r/openroute1234567890';
    const backends = {
      apis: { openai: 'sk-o', anthropic: 'sk-a', xai: 'sk-x' },
      apiBaseUrls: { openai: proxyUrl, anthropic: proxyUrl, xai: proxyUrl },
      endpoints: [],
    };

    const runOpenai = backendRun(backends, 'openai/gpt-5.4', 'OpenCode');
    const runAnthropic = backendRun(backends, 'anthropic/claude-sonnet-4-5', 'Pi');
    const runXai = backendRun(backends, 'xai/grok-4', 'Cline');
    expect(runOpenai.apiBaseUrl).toBe(proxyUrl);
    expect(runOpenai.hosts).toEqual(['127.0.0.1:45678']);
    expect(runAnthropic.apiBaseUrl).toBe(proxyUrl);
    expect(runXai.apiBaseUrl).toBe(proxyUrl);

    // 1. OpenCode
    const ocCfg = opencodeRunConfig({ permission: 'edit' }, runAnthropic, []);
    expect((ocCfg.provider as Record<string, { options: { baseURL: string } }>).anthropic.options.baseURL).toBe(proxyUrl);

    // 2. Goose
    const tmpDir = mkdtempSync(join(tmpdir(), 'relay-goose-proxy-'));
    cleanup.push(async () => rmSync(tmpDir, { recursive: true, force: true }));
    const gEnv: NodeJS.ProcessEnv = { ...runOpenai.env };
    const gState = join(tmpDir, 'state');
    mkdirSync(gState, { recursive: true });
    prepareGoose({
      o: {
        bin: 'goose',
        env: gEnv,
        prompt: 'hi',
        systemPrompt: '',
        cwd: tmpDir,
        permission: 'full',
        signal: new AbortController().signal,
        onEvent: () => {},
      },
      run: runOpenai,
      home: { root: tmpDir, state: gState, ...gooseHome(tmpDir, gState) },
      env: gEnv,
      sandboxed: false,
      tmpDir,
      state: {},
    });
    expect(gEnv[GOOSE_API_HOST_ENV.openai]).toBe(proxyUrl);
    expect(gooseUsesHttps(runOpenai)).toBe(false);
    // Error-reporting host never leaks the internal loopback proxy URL for first-party API backends.
    expect(gooseBackendHost({ model: 'openai/gpt-5.4', backends })).toBe('api.openai.com');

    // 3. Cline
    const clineProv = clineProviderSettings(runXai) as { providers: { xai: { settings: { baseUrl?: string } } } };
    expect(clineProv.providers.xai.settings.baseUrl).toBe(proxyUrl);
    const clineConnErr = clineError(new Error('ECONNREFUSED'), runXai);
    expect(clineConnErr.message).not.toContain('127.0.0.1');
    expect(clineConnErr.message).toContain('xai');

    // 4. OpenHands
    const ohCfg = openhandsAgentSettings(runAnthropic, null, 'full') as { llm: { base_url?: string } };
    expect(ohCfg.llm.base_url).toBe(proxyUrl);

    // 5. Pi (known and unknown model)
    const piKnown = piModelsJson(runOpenai, undefined, true) as { providers: { openai: { baseUrl?: string } } };
    expect(piKnown.providers.openai.baseUrl).toBe(proxyUrl);
    const piUnknown = piModelsJson(runAnthropic, 'medium', false) as {
      providers: { anthropic: { baseUrl?: string; models: Array<{ baseUrl?: string }> } };
    };
    expect(piUnknown.providers.anthropic.baseUrl).toBe(proxyUrl);
    expect(piUnknown.providers.anthropic.models[0]!.baseUrl).toBe(proxyUrl);

    // Eligibility gate
    expect(proxyRouteEligible({ proxyReady: true, isCustomEndpoint: false, isSupportedFirstParty: false, isOpenApiBackend: true })).toBe(
      true,
    );
    expect(proxyRouteEligible({ proxyReady: false, isCustomEndpoint: false, isSupportedFirstParty: false, isOpenApiBackend: true })).toBe(
      false,
    );

    // Array-shaped tool outputs in openai-chat and openai-responses are compacted safely too
    const repeated = Array.from({ length: 30 }, (_, i) => `export const arr_line_${i} = ${i * 100}; // pad`).join('\n');
    const chatArrStore = new BlockPatchStore({ level: 'medium' });
    const chatArr = rewriteRequestPayload(
      'openai-chat',
      {
        model: 'grok-4',
        messages: [
          { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{"path":"a.ts"}' } }] },
          { role: 'tool', tool_call_id: 'c1', content: [{ type: 'text', text: repeated }] },
          { role: 'assistant', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'read', arguments: '{"path":"a.ts"}' } }] },
          { role: 'tool', tool_call_id: 'c2', content: [{ type: 'text', text: repeated }] },
        ],
      },
      chatArrStore,
    );
    expect(chatArr.compactedThisTurn).toBe(1);
    expect(JSON.stringify(chatArr.payload)).toContain('[same 30 lines as output #1');

    const respArrStore = new BlockPatchStore({ level: 'medium' });
    const respArr = rewriteRequestPayload(
      'openai-responses',
      {
        model: 'gpt-5.4',
        input: [
          { type: 'function_call', call_id: 'r1', name: 'read', arguments: '{"path":"a.ts"}' },
          { type: 'function_call_output', call_id: 'r1', output: [{ type: 'input_text', text: repeated }] },
          { type: 'function_call', call_id: 'r2', name: 'read', arguments: '{"path":"a.ts"}' },
          { type: 'function_call_output', call_id: 'r2', output: [{ type: 'input_text', text: repeated }] },
        ],
      },
      respArrStore,
    );
    expect(respArr.compactedThisTurn).toBe(1);
    expect(JSON.stringify(respArr.payload)).toContain('[same 30 lines as output #1');

    // JSON-wrapped multiline tool outputs (e.g. Cline read_files with ` 1 | code` prefixes) compact & fold cleanly
    const clineFile = Array.from({ length: 40 }, (_, i) => ` ${i + 1} | export const cline_line_${i} = ${i * 10};`).join('\n');
    const clineFileShifted = Array.from({ length: 40 }, (_, i) => ` ${i + 3} | export const cline_line_${i} = ${i * 10};`).join('\n');
    const clineStore = new BlockPatchStore({ level: 'medium' });
    const w1 = JSON.stringify([{ query: 'mod.ts', result: clineFile }]);
    const w2 = JSON.stringify([{ query: 'mod.ts', result: clineFileShifted }]);
    const wErr = JSON.stringify([{ query: 'mod.ts', error: 'ENOENT', result: clineFileShifted }]);
    const cr1 = clineStore.compactBlock('cl1', w1, { label: 'read_files' });
    expect(cr1.changed).toBe(false);
    const cr2 = clineStore.compactBlock('cl2', w2, { label: 'read_files', visibleCallIds: new Set(['cl1']) });
    expect(cr2.changed).toBe(true);
    expect(cr2.pointerHits).toBe(1);
    expect(cr2.pointerLinesSaved).toBe(40);
    const parsedCr2 = JSON.parse(cr2.text) as Array<{ query: string; result: string }>;
    expect(parsedCr2[0]!.result).toContain('[same 40 lines as output #1');
    // Error-flagged JSON item is never modified
    const crErr = clineStore.compactBlock('cl3', wErr, { label: 'read_files', visibleCallIds: new Set(['cl1', 'cl2']) });
    expect(crErr.changed).toBe(false);
    expect(crErr.text).toBe(wErr);
  });

  it('hardens WebSocket upgrade (426 Upgrade header, non-loopback Host 403, abrupt reset) and multi-part/custom tool outputs', async () => {
    const proxy = new LlmCostProxy();
    const port = await proxy.start();
    cleanup.push(() => proxy.stop());
    const route = proxy.createRoute('https://api.openai.com/v1', { level: 'medium' });
    const routePath = new URL(route.baseUrl).pathname;

    const sendUpgrade = (rawReq: string) =>
      new Promise<string>((resolve, reject) => {
        const sock = createConnection({ host: '127.0.0.1', port }, () => sock.write(rawReq));
        let out = '';
        sock.on('data', (d) => (out += d.toString('utf8')));
        sock.on('end', () => resolve(out));
        sock.on('error', reject);
      });

    // 426 includes Upgrade: HTTP/1.1 header
    const validResp = await sendUpgrade(
      `GET ${routePath}/responses HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    expect(validResp.startsWith('HTTP/1.1 426 ')).toBe(true);
    expect(validResp).toContain('Upgrade: HTTP/1.1\r\n');

    // Non-loopback Host header rejected with 403
    const badHostResp = await sendUpgrade(
      `GET ${routePath}/responses HTTP/1.1\r\nHost: evil.example:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    expect(badHostResp.startsWith('HTTP/1.1 403 ')).toBe(true);

    // Abrupt client TCP reset during upgrade must not crash the proxy
    await new Promise<void>((resolve) => {
      const sock = createConnection({ host: '127.0.0.1', port }, () => {
        sock.write(
          `GET ${routePath}/responses HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        );
        sock.resetAndDestroy();
      });
      sock.on('close', () => resolve());
      sock.on('error', () => resolve());
    });
    const afterReset = await sendUpgrade(
      `GET ${routePath}/responses HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    expect(afterReset.startsWith('HTTP/1.1 426 ')).toBe(true);

    // Multi-part error protection: an error marker in part 0 protects part 1 in both openai-chat and openai-responses
    const repeated = Array.from({ length: 30 }, (_, i) => `export const multi_line_${i} = ${i}; // padding`).join('\n');
    const chatErrStore = new BlockPatchStore({ level: 'medium' });
    const chatErr = rewriteRequestPayload(
      'openai-chat',
      {
        model: 'grok-4',
        messages: [
          { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'c1', content: [{ type: 'text', text: repeated }] },
          { role: 'assistant', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'bash', arguments: '{}' } }] },
          {
            role: 'tool',
            tool_call_id: 'c2',
            content: [
              { type: 'text', text: 'Exit code: 1\nFAIL src/a.test.ts' },
              { type: 'text', text: repeated },
            ],
          },
        ],
      },
      chatErrStore,
    );
    expect(chatErr.compactedThisTurn).toBe(0);
    expect(JSON.stringify(chatErr.payload)).not.toContain('[same ');

    // openai-responses custom_tool_call_output and local_shell_call_output are compacted too
    const customRespStore = new BlockPatchStore({ level: 'medium' });
    const customResp = rewriteRequestPayload(
      'openai-responses',
      {
        model: 'gpt-5.4',
        input: [
          { type: 'custom_tool_call', call_id: 'ct1', name: 'apply_patch' },
          { type: 'custom_tool_call_output', call_id: 'ct1', output: repeated },
          { type: 'local_shell_call', call_id: 'sh1' },
          { type: 'local_shell_call_output', call_id: 'sh1', output: repeated },
        ],
      },
      customRespStore,
    );
    expect(customResp.compactedThisTurn).toBe(1);
    expect(JSON.stringify(customResp.payload)).toContain('[same 30 lines as output #1');
  });

  it('handles Codex/Grok TOML & auth edge cases fail-closed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-toml-edge-'));
    cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));

    // ChatGPT OAuth auth.json + ambient OPENAI_API_KEY must stay ineligible; CODEX_API_KEY overrides auth.json
    const codexOauth = join(dir, 'codex-oauth');
    mkdirSync(codexOauth, { recursive: true });
    writeFileSync(join(codexOauth, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'tok' } }));
    expect(codexFirstPartyOpenAiEligible({ CODEX_HOME: codexOauth, OPENAI_API_KEY: 'sk-ambient' })).toBe(false);
    expect(codexFirstPartyOpenAiEligible({ CODEX_HOME: codexOauth, CODEX_API_KEY: 'sk-explicit' })).toBe(true);

    // Single-quoted TOML, comments, dotted keys, inline table, profiles, forced_login_method, oss_provider, oversized config
    const cases: Array<[string, string]> = [
      ['single-quote-provider', "model_provider = 'azure' # comment\n"],
      ['dotted-base-url', "model_providers.openai.base_url = 'https://proxy.example/v1'\n"],
      ['inline-table', 'model_providers = { openai = { base_url = "https://proxy.example/v1" } }\n'],
      ['profile-override', 'profile = "corp"\n[profiles.corp]\nmodel_provider = "azure"\n'],
      ['forced-chatgpt', 'forced_login_method = "chatgpt"\n'],
      ['oss-provider', 'oss_provider = "ollama"\n'],
      ['oversized', 'x = "' + 'a'.repeat(300 * 1024) + '"\n'],
    ];
    for (const [name, toml] of cases) {
      const home = join(dir, `codex-${name}`);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'config.toml'), toml);
      expect(codexFirstPartyOpenAiEligible({ CODEX_HOME: home, OPENAI_API_KEY: 'sk-1' }), name).toBe(false);
    }

    // Standard first-party openai provider with comment stays eligible
    const codexOk = join(dir, 'codex-ok');
    mkdirSync(codexOk, { recursive: true });
    writeFileSync(join(codexOk, 'config.toml'), "model_provider = 'openai' # default\n");
    expect(codexFirstPartyOpenAiEligible({ CODEX_HOME: codexOk, OPENAI_API_KEY: 'sk-1' })).toBe(true);

    // Grok: XAI_API_BASE_URL, single quotes, dotted keys, models_base_url, oversized config
    const grokBase = join(dir, 'grok-base');
    mkdirSync(grokBase, { recursive: true });
    expect(grokFirstPartyProxyTargets({ GROK_HOME: grokBase, XAI_API_BASE_URL: 'https://xai-corp.example/v1' })).toEqual({
      cliChatProxy: true,
      xaiApi: false,
    });

    const grokDotted = join(dir, 'grok-dotted');
    mkdirSync(grokDotted, { recursive: true });
    writeFileSync(join(grokDotted, 'config.toml'), "endpoints.cli_chat_proxy_base_url = 'https://corp.example/v1' # override\n");
    expect(grokFirstPartyProxyTargets({ GROK_HOME: grokDotted })).toEqual({ cliChatProxy: false, xaiApi: true });

    const grokModelsUrl = join(dir, 'grok-models');
    mkdirSync(grokModelsUrl, { recursive: true });
    writeFileSync(join(grokModelsUrl, 'config.toml'), 'models_base_url = "https://local.example/v1"\n');
    expect(grokFirstPartyProxyTargets({ GROK_HOME: grokModelsUrl })).toEqual({ cliChatProxy: false, xaiApi: false });

    const grokBig = join(dir, 'grok-big');
    mkdirSync(grokBig, { recursive: true });
    writeFileSync(join(grokBig, 'config.toml'), 'a = "' + 'z'.repeat(300 * 1024) + '"\n');
    expect(grokFirstPartyProxyTargets({ GROK_HOME: grokBig })).toEqual({ cliChatProxy: false, xaiApi: false });
  });

  it('preserves all-error JSON wrappers in heavy mode and does not corrupt pipe-delimited numeric tables', () => {
    // 20 error-flagged JSON items in heavy mode must NOT fall through to passJsonArray and must NOT be indexed
    const store = new BlockPatchStore({ level: 'heavy' });
    const body = Array.from({ length: 15 }, (_, i) => ` ${i + 1} | const err_ctx_${i} = ${i};`).join('\n');
    const errItems = Array.from({ length: 20 }, (_, i) => ({ query: `f${i}.ts`, error: 'ENOENT', result: body }));
    const errJson = JSON.stringify(errItems);
    const rErr = store.compactBlock('e1', errJson, { label: 'read_files' });
    expect(rErr.changed).toBe(false);
    expect(rErr.text).toBe(errJson);

    // Later non-error read of the same body must NOT fold against the unindexed error output
    const okJson = JSON.stringify([{ query: 'f0.ts', result: body }]);
    const rOk = store.compactBlock('ok1', okJson, { label: 'read_files', visibleCallIds: new Set(['e1']) });
    expect(rOk.changed).toBe(false);
    expect(rOk.text).not.toContain('[same ');

    // Multi-column pipe tables (`10 | src/app.ts | 120`) must NOT strip the leading number column
    const tableStore = new BlockPatchStore({ level: 'medium' });
    const table1 = Array.from({ length: 30 }, (_, i) => `${i + 10} | src/mod_${i}.ts | ${i * 5}`).join('\n');
    const table2 = Array.from({ length: 30 }, (_, i) => `${i + 900} | src/mod_${i}.ts | ${i * 5}`).join('\n');
    tableStore.compactBlock('t1', table1, { label: 'query' });
    const t2Res = tableStore.compactBlock('t2', table2, { label: 'query', visibleCallIds: new Set(['t1']) });
    expect(t2Res.changed).toBe(false);
    expect(t2Res.text).toBe(table2);
  });

  it('wires apiBaseUrl into custom ACP harnesses in backend authMode and routes providers through Orchestrator', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-orch-proxy-'));
    cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));

    // 1. Custom ACP runner in authMode: 'backend' passes apiBaseUrl into OPENAI_BASE_URL / ANTHROPIC_BASE_URL / xAI
    const envEchoScript = join(dir, 'echo-acp.mjs');
    writeFileSync(
      envEchoScript,
      `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (req.method === 'session/new') {
    send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 's1' } });
  } else if (req.method === 'session/prompt') {
    const summary = JSON.stringify({
      OPENAI_BASE_URL: process.env.OPENAI_BASE_URL ?? null,
      ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL ?? null,
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: summary } } },
    });
    send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } });
  }
});
`,
    );

    const proxyUrl = 'http://127.0.0.1:45679/r/customacproute12345';
    const probe: CustomAcpProbeReport = {
      checkedAt: 1,
      verdict: 'pass',
      checks: [],
      capabilities: {
        agentName: 'Acme',
        agentVersion: '1.0.0',
        modes: [],
        models: [],
        efforts: [],
        sessionResume: false,
        loadSession: false,
        mcpHttp: false,
        imagePrompt: false,
        sandboxOk: true,
        modelVia: 'none',
      },
    };
    const harness: CustomAcpHarnessView = {
      id: 'acme-backend',
      provider: 'acp:acme-backend',
      name: 'Acme Backend',
      bin: process.execPath,
      args: [envEchoScript],
      authMode: 'backend',
      defaultModel: 'openai/gpt-5.4',
      warningsAcknowledged: false,
      createdAt: 1,
      updatedAt: 1,
      probe,
    };
    const runner = customAcpRunner(harness);
    const runEnvCheck = async (model: string) => {
      let reply = '';
      await runner.run({
        bin: harness.bin,
        env: { ...process.env, RELAY_DATA_DIR: dir },
        backends: {
          apis: { openai: 'sk-o', anthropic: 'sk-a', xai: 'sk-x' },
          apiBaseUrls: { openai: proxyUrl, anthropic: proxyUrl, xai: proxyUrl },
          endpoints: [],
        },
        model,
        prompt: 'hi',
        systemPrompt: '',
        cwd: dir,
        permission: 'full',
        signal: new AbortController().signal,
        onEvent: (e) => {
          if (e.type === 'text') reply += e.text;
        },
      });
      return JSON.parse(reply) as { OPENAI_BASE_URL: string | null; ANTHROPIC_BASE_URL: string | null };
    };
    expect(await runEnvCheck('openai/gpt-5.4')).toEqual({ OPENAI_BASE_URL: proxyUrl, ANTHROPIC_BASE_URL: null });
    expect(await runEnvCheck('anthropic/claude-sonnet-4-5')).toEqual({ OPENAI_BASE_URL: null, ANTHROPIC_BASE_URL: proxyUrl });
    expect(await runEnvCheck('xai/grok-4')).toEqual({ OPENAI_BASE_URL: proxyUrl, ANTHROPIC_BASE_URL: null });

    // 2. Orchestrator routes Codex (API key vs OAuth), Grok, Pi (API backend), and Custom ACP (backend vs own)
    const db = openDatabase(join(dir, 'relay.db'));
    cleanup.push(async () => db.close());
    const store = new Store(db);
    const settings = new SettingsStore(db);
    settings.backends.setApiKey('openai', 'sk-o-test');
    settings.backends.setApiKey('anthropic', 'sk-a-test');
    settings.setCostOptimization({ costProxy: 'medium' });
    settings.setLimits({ turnRetries: 0, modelSwitches: 0 });

    const acpBackend = settings.customAcp.save({
      id: 'acp-backend',
      name: 'ACP Backend',
      bin: process.execPath,
      args: [envEchoScript],
      authMode: 'backend',
      defaultModel: 'anthropic/claude-sonnet-4-5',
      probe,
      warningsAcknowledged: false,
      createdAt: 1,
      updatedAt: 1,
    });
    const acpOwn = settings.customAcp.save({
      id: 'acp-own',
      name: 'ACP Own',
      bin: process.execPath,
      args: [envEchoScript],
      authMode: 'own',
      probe,
      warningsAcknowledged: false,
      createdAt: 1,
      updatedAt: 1,
    });

    const proxy = new LlmCostProxy();
    await proxy.start();
    cleanup.push(() => proxy.stop());

    const captured = new Map<string, RunOptions>();
    const fakeRunner = (provider: 'codex' | 'grok' | 'pi'): AgentRunner => ({
      provider,
      run: async (o) => {
        captured.set(provider, o);
        o.onEvent({ type: 'text', text: 'ok' });
        return { sessionId: `sess-${provider}` };
      },
    });
    const prevRunners = { codex: runners.codex, grok: runners.grok, pi: runners.pi };
    runners.codex = fakeRunner('codex');
    runners.grok = fakeRunner('grok');
    runners.pi = fakeRunner('pi');
    cleanup.push(async () => {
      runners.codex = prevRunners.codex;
      runners.grok = prevRunners.grok;
      runners.pi = prevRunners.pi;
    });

    const codexHomeApi = join(dir, 'codex-api');
    mkdirSync(codexHomeApi, { recursive: true });
    writeFileSync(join(codexHomeApi, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-c' }));
    const grokHome = join(dir, 'grok-home');
    mkdirSync(grokHome, { recursive: true });

    const envKeys = [
      'CODEX_HOME',
      'GROK_HOME',
      'OPENAI_BASE_URL',
      'ANTHROPIC_BASE_URL',
      'GROK_CLI_CHAT_PROXY_BASE_URL',
      'GROK_XAI_API_BASE_URL',
      'GROK_MODELS_BASE_URL',
      'XAI_API_BASE_URL',
      'RELAY_DATA_DIR',
    ] as const;
    const savedEnv: Partial<Record<(typeof envKeys)[number], string | undefined>> = {};
    for (const k of envKeys) savedEnv[k] = process.env[k];
    cleanup.push(async () => {
      for (const k of envKeys) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
      }
    });
    process.env.CODEX_HOME = codexHomeApi;
    process.env.GROK_HOME = grokHome;
    process.env.RELAY_DATA_DIR = dir;
    delete process.env.OPENAI_BASE_URL;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.GROK_CLI_CHAT_PROXY_BASE_URL;
    delete process.env.GROK_XAI_API_BASE_URL;
    delete process.env.GROK_MODELS_BASE_URL;
    delete process.env.XAI_API_BASE_URL;

    const hub = new Hub();
    const orch = new Orchestrator(store, hub, settings);
    orch.costProxy = proxy;
    cleanup.push(async () => {
      orch.stopAll();
      await orch.settled(5000);
    });

    const conv: Conversation = {
      id: 'conv-orch-proxy',
      title: 'Proxy routing',
      createdAt: 0,
      updatedAt: 0,
      agents: [
        { id: 'c', name: 'Codex', provider: 'codex', role: '' },
        { id: 'g', name: 'Grok', provider: 'grok', role: '' },
        { id: 'p', name: 'Pi', provider: 'pi', model: 'openai/gpt-5.4', role: '' },
        { id: 'ab', name: 'AcpBack', provider: acpBackend.provider, model: 'anthropic/claude-sonnet-4-5', role: '' },
        { id: 'ao', name: 'AcpOwn', provider: acpOwn.provider, role: '' },
      ],
      settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'full', cwd: dir },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    store.create(conv);

    const runTurn = async (mention: string) => {
      await orch.send(conv.id, mention);
      await vi.waitFor(() => expect(orch.isRunning(conv.id)).toBe(false), { timeout: 10_000, interval: 50 });
    };
    await runTurn('@Codex hi');
    await runTurn('@Grok hi');
    await runTurn('@Pi hi');
    await runTurn('@AcpBack hi');
    await runTurn('@AcpOwn hi');

    const proxyPrefix = `http://127.0.0.1:${proxy.listeningPort()}/r/`;
    expect(captured.get('codex')?.codexOpenAiBaseUrl?.startsWith(proxyPrefix)).toBe(true);
    expect(captured.get('grok')?.env.GROK_CLI_CHAT_PROXY_BASE_URL?.startsWith(proxyPrefix)).toBe(true);
    expect(captured.get('grok')?.env.GROK_XAI_API_BASE_URL?.startsWith(proxyPrefix)).toBe(true);
    expect(captured.get('pi')?.backends?.apiBaseUrls?.openai?.startsWith(proxyPrefix)).toBe(true);

    const latest = store.get(conv.id)!;
    const replyOf = (agentId: string) => {
      const msg = latest.messages.find((m) => m.author.kind === 'agent' && m.author.agentId === agentId);
      return JSON.parse(msg!.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')) as {
        OPENAI_BASE_URL: string | null;
        ANTHROPIC_BASE_URL: string | null;
      };
    };
    expect(replyOf('ab').ANTHROPIC_BASE_URL?.startsWith(proxyPrefix)).toBe(true);
    expect(replyOf('ao')).toEqual({ OPENAI_BASE_URL: null, ANTHROPIC_BASE_URL: null });
  });

  it('tracks 2xx-only requestSavedChars across calls, computes non-overlapping turn deltas, and persists compaction metadata', async () => {
    let statusCode = 200;
    const upstream = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'msg_1',
            type: 'message',
            usage: { input_tokens: 500, output_tokens: 40 },
          }),
        );
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    cleanup.push(() => new Promise<void>((r) => upstream.close(() => r())));
    const upstreamPort = (upstream.address() as AddressInfo).port;

    const proxy = new LlmCostProxy();
    await proxy.start();
    cleanup.push(() => proxy.stop());
    const route = proxy.createRoute(`http://127.0.0.1:${upstreamPort}`, { level: 'medium' });

    const bigFile = Array.from({ length: 60 }, (_, i) => `${i + 1}→export const field_${i} = "repeated_payload_${i}";`).join('\n');
    const turn1Call1 = {
      model: 'claude-sonnet-4',
      messages: [
        { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'Read', input: { file_path: 'src/a.ts' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: bigFile }] },
      ],
    };
    const turn1Call2 = {
      model: 'claude-sonnet-4',
      messages: [
        ...turn1Call1.messages,
        { role: 'assistant', content: [{ type: 'tool_use', id: 'c2', name: 'Read', input: { file_path: 'src/a.ts' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c2', content: bigFile }] },
      ],
    };

    const t1Before = route.metrics();
    await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(turn1Call1),
    });
    await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(turn1Call2),
    });
    const t1After = route.metrics();
    const t1Delta = diffProxyMetrics(t1Before, t1After)!;
    expect(t1Delta).toBeDefined();
    expect(t1Delta.llmCalls).toBe(2);
    expect(t1Delta.compactedBlocks).toBe(1);
    expect(t1Delta.pointerHits).toBe(1);
    expect(t1Delta.savedChars).toBeGreaterThan(2000);
    expect(t1Delta.requestSavedChars).toBe(t1Delta.savedChars);
    expect(t1Delta.prefixStableTurns).toBe(1);
    expect(t1Delta.prefixDriftTurns).toBe(0);
    expect(compactionRowShown(t1Delta)).toBe(true);
    expect(compactionCacheStatus(t1Delta)).toBe('stable');
    expect(estimateCompactionSavedTokens(t1Delta.requestSavedChars)).toBeGreaterThan(500);

    // Turn 2: first a failed 429 request (must NOT credit requestSavedChars), then a 200 request reusing cached patch!
    const t2Before = route.metrics();
    const turn2Call = {
      model: 'claude-sonnet-4',
      messages: [
        ...turn1Call2.messages,
        { role: 'assistant', content: [{ type: 'text', text: 'Working...' }] },
        { role: 'user', content: 'Continue' },
      ],
    };
    statusCode = 429;
    await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(turn2Call),
    });
    expect(diffProxyMetrics(t2Before, route.metrics())!.requestSavedChars).toBe(0);

    statusCode = 200;
    await fetch(`${route.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(turn2Call),
    });
    const t2Delta = diffProxyMetrics(t2Before, route.metrics())!;
    expect(t2Delta.llmCalls).toBe(2);
    // No NEW blocks compacted in Turn 2, yet Turn 1's cached patch saved chars on the 200 call!
    expect(t2Delta.compactedBlocks).toBe(0);
    expect(t2Delta.savedChars).toBe(0);
    expect(t2Delta.requestSavedChars).toBe(t1Delta.savedChars);
    expect(compactionRowShown(t2Delta)).toBe(true);

    // Merging retry/repair attempts sums counters accurately.
    const merged = mergeCompactionUsage(t1Delta, t2Delta)!;
    expect(merged.llmCalls).toBe(4);
    expect(merged.requestSavedChars).toBe(t1Delta.savedChars * 2);

    // Pure helpers edge cases
    expect(proxyCallCountsSavings({ isPassthrough: false, statusOk: true, hasSavedChars: true })).toBe(true);
    expect(proxyCallCountsSavings({ isPassthrough: false, statusOk: false, hasSavedChars: true })).toBe(false);
    expect(estimateCompactionSavedTokens(0)).toBe(0);
    expect(estimateCompactionSavedTokens(-10)).toBe(0);
    expect(estimateCompactionSavedTokens(Number.NaN)).toBe(0);
    expect(estimateCompactionSavedTokens(1)).toBe(1);
    expect(estimateCompactionSavedTokens(4000)).toBe(1000);
    expect(compactionCacheStatus({ prefixStableTurns: 0, prefixDriftTurns: 0 })).toBe('none');
    expect(compactionCacheStatus({ prefixStableTurns: 2, prefixDriftTurns: 1 })).toBe('drift');
    expect(parseCompactionUsage(null)).toBeUndefined();
    expect(parseCompactionUsage({ llmCalls: -1 })).toBeUndefined();
    expect(parseCompactionUsage({ ...t1Delta, level: 'bogus' })?.level).toBeUndefined();

    // SQLite persistence round-trip (schema migration #93) + malformed JSON resilience
    const db = openDatabase(':memory:');
    cleanup.push(async () => db.close());
    const store = new Store(db);
    const conv = {
      id: 'c_compact',
      title: 'Compaction test',
      createdAt: 1000,
      updatedAt: 1000,
      agents: [{ id: 'a1', name: 'Claude', provider: 'claude' as const, role: 'Dev' }],
      messages: [
        {
          id: 'm1',
          author: { kind: 'agent' as const, agentId: 'a1' },
          agentName: 'Claude',
          provider: 'claude' as const,
          createdAt: 1000,
          status: 'done' as const,
          parts: [{ type: 'text' as const, text: 'Done' }],
          meta: { round: 1, inputTokens: 12_000, outputTokens: 500, costUsd: 0.05, compaction: t1Delta },
        },
      ],
      settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 4, cwd: '/tmp', permission: 'read-only' as const },
      agentState: {},
      worktrees: {},
      allowRules: [],
    };
    store.create(conv);
    store.saveMessage(conv.id, conv.messages[0]!, true);
    const reloaded = new Store(db).get(conv.id)!;
    expect(reloaded.messages[0]!.meta?.compaction).toEqual(t1Delta);

    // Corrupted JSON in messages.compaction must be ignored cleanly rather than crashing load.
    db.prepare('UPDATE messages SET compaction = ? WHERE id = ?').run('{bad json', 'm1');
    const safeReload = new Store(db).get(conv.id)!;
    expect(safeReload.messages[0]!.meta?.compaction).toBeUndefined();
    expect(safeReload.messages[0]!.meta?.inputTokens).toBe(12_000);
  });

  it('isolates prefix stability across cache_control moves, auxiliary/subagent threads, and non-2xx/network errors (H1/M1)', async () => {
    let statusCode = 200;
    const upstream = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'msg_h1', type: 'message', usage: { input_tokens: 100, output_tokens: 20 } }));
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    cleanup.push(() => new Promise<void>((r) => upstream.close(() => r())));
    const port = (upstream.address() as AddressInfo).port;

    const proxy = new LlmCostProxy();
    await proxy.start();
    cleanup.push(() => proxy.stop());
    const route = proxy.createRoute(`http://127.0.0.1:${port}`, { level: 'medium' });

    const post = (messages: unknown[]) =>
      fetch(`${route.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'claude-sonnet-4', messages }),
      }).then((r) => r.text());

    // 1) A 429 retry before the first 200 on the same prompt must NOT falsely credit prefixStableTurns.
    const msg0WithCache = {
      role: 'user',
      content: [{ type: 'text', text: 'Main task prompt', cache_control: { type: 'ephemeral' } }],
    };
    statusCode = 429;
    await post([msg0WithCache]);
    statusCode = 200;
    await post([msg0WithCache]);
    expect(route.metrics().prefixStableTurns).toBe(0);
    expect(route.metrics().prefixDriftTurns).toBe(0);

    // 2) An unrelated 1-message auxiliary Haiku classifier call on the same route must NOT drift or overwrite the main baseline.
    await post([{ role: 'user', content: 'Classify title for this chat' }]);
    expect(route.metrics().prefixStableTurns).toBe(0);
    expect(route.metrics().prefixDriftTurns).toBe(0);

    // 3) Main Call 2 moves `cache_control` off messages[0] onto messages[2]: must count as STABLE (not drift!).
    const msg0NoCache = { role: 'user', content: [{ type: 'text', text: 'Main task prompt' }] };
    const msg1 = { role: 'assistant', content: [{ type: 'text', text: 'Inspecting files...' }] };
    const msg2WithCache = {
      role: 'user',
      content: [{ type: 'text', text: 'Next step', cache_control: { type: 'ephemeral' } }],
    };
    await post([msg0NoCache, msg1, msg2WithCache]);
    expect(route.metrics().prefixStableTurns).toBe(1);
    expect(route.metrics().prefixDriftTurns).toBe(0);

    // 4) An interleaved 2-turn subagent thread on the same route tracks its own baseline without drifting main.
    const sub0 = { role: 'user', content: 'Subagent explore prompt' };
    await post([sub0]);
    await post([sub0, { role: 'assistant', content: 'Done exploring' }, { role: 'user', content: 'Summarize' }]);
    expect(route.metrics().prefixStableTurns).toBe(2);
    expect(route.metrics().prefixDriftTurns).toBe(0);

    // 5) Genuine mid-history mutation on the main thread DOES increment prefixDriftTurns.
    const msg1Mutated = { role: 'assistant', content: [{ type: 'text', text: 'REWRITTEN HISTORY' }] };
    await post([msg0NoCache, msg1Mutated, msg2WithCache, { role: 'assistant', content: 'Ok' }]);
    expect(route.metrics().prefixDriftTurns).toBe(1);

    // 6) Network failure / unreachable upstream before any response: diffProxyMetrics returns undefined (never persists llmCalls: 0).
    const deadServer = createServer(() => {});
    await new Promise<void>((r) => deadServer.listen(0, '127.0.0.1', r));
    const deadPort = (deadServer.address() as AddressInfo).port;
    await new Promise<void>((r) => deadServer.close(() => r()));
    const deadRoute = proxy.createRoute(`http://127.0.0.1:${deadPort}`, { level: 'medium' });
    const bigFile = Array.from({ length: 50 }, (_, i) => `${i + 1}→export const k_${i} = "val_${i}";`).join('\n');
    const beforeDead = deadRoute.metrics();
    const deadRes = await fetch(`${deadRoute.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'claude-sonnet-4',
        messages: [
          { role: 'assistant', content: [{ type: 'tool_use', id: 'd1', name: 'Read', input: { file_path: 'a.ts' } }] },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'd1', content: bigFile }] },
          { role: 'assistant', content: [{ type: 'tool_use', id: 'd2', name: 'Read', input: { file_path: 'a.ts' } }] },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'd2', content: bigFile }] },
        ],
      }),
    });
    expect(deadRes.status).toBe(502);
    expect(diffProxyMetrics(beforeDead, deadRoute.metrics())).toBeUndefined();
  });
});
