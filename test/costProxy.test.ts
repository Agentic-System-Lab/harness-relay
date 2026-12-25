import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createConnection } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_WORKSPACE_INDEX_MIN_FILES } from '../src/shared/types';
import { createApp } from '../src/server/app';
import { API_BACKEND_UPSTREAM, backendRun } from '../src/server/backends';
import { clineProviderSettings } from '../src/server/agents/cline';
import { codexFirstPartyOpenAiEligible, codexThreadRequest } from '../src/server/agents/codex';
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
import { gzipSync } from 'node:zlib';
import { BlockPatchStore, looksLikeErrorOutput, passJsonArray, passSearchGroup, passTestLog } from '../src/server/toolOutputCompact';
import {
  detectDialect,
  extractUsageFromResponse,
  LlmCostProxy,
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
    expect(gooseBackendHost({ model: 'openai/gpt-5.4', backends })).toBe('127.0.0.1:45678');

    // 3. Cline
    const clineProv = clineProviderSettings(runXai) as { providers: { xai: { settings: { baseUrl?: string } } } };
    expect(clineProv.providers.xai.settings.baseUrl).toBe(proxyUrl);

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
});
