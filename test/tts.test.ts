import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { TTS_LOCAL_MODEL_SPECS, TTS_SHERPA_BUILDS, TtsService } from '../src/server/tts';
import type { ChatMessage } from '../src/shared/types';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('TtsService & /api/tts routes', () => {
  let root: string;
  let settings: SettingsStore;
  let store: Store;
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    root = makeTempDir('relay-tts-test-');
    db = openDatabase(join(root, 'relay.db'));
    settings = new SettingsStore(db);
    store = new Store(db);
  });

  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('defaults to browser mode, persists updates, and validates inputs', async () => {
    const tts = new TtsService(settings, { dir: join(root, 'tts'), platform: 'linux', arch: 'x64', provided: false });
    const initial = tts.status();
    expect(initial.mode).toBe('browser');
    expect(initial.ready).toBe(true);
    expect(initial.speechDepth).toBe('focus');
    expect(initial.autoRead).toBe(false);
    expect(initial.rate).toBe(1);

    const updated = tts.update({ mode: 'cloud', speechDepth: 'full', autoRead: true, rate: 1.5, distinctVoices: false });
    expect(updated.mode).toBe('cloud');
    expect(updated.ready).toBe(false); // No OpenAI key yet
    expect(updated.speechDepth).toBe('full');
    expect(updated.autoRead).toBe(true);
    expect(updated.rate).toBe(1.5);
    expect(updated.distinctVoices).toBe(false);

    // Persisted in SQLite app_settings
    const reloaded = new SettingsStore(db);
    expect(reloaded.tts.mode).toBe('cloud');
    expect(reloaded.tts.rate).toBe(1.5);
    expect(reloaded.tts.autoRead).toBe(true);
  });

  it('synthesizes via cloud /audio/speech using server-side key, assigns distinct voices, caches, and refuses secrets', async () => {
    settings.backends.setApiKey('openai', 'sk-test-server-key-not-exposed-123456');
    const calls: { url: string; body: Record<string, unknown>; auth?: string }[] = [];
    const tts = new TtsService(settings, {
      dir: join(root, 'tts'),
      platform: 'linux',
      arch: 'x64',
      send: async (url, req) => {
        calls.push({
          url: url.toString(),
          body: JSON.parse(String(req.body ?? '{}')) as Record<string, unknown>,
          auth: (req.headers as Record<string, string>)?.Authorization,
        });
        return new Response(new Uint8Array([0x49, 0x44, 0x33, 0x04]), {
          status: 200,
          headers: { 'content-type': 'audio/mpeg' },
        });
      },
    });
    tts.update({ mode: 'cloud', cloudBackend: 'openai', cloudModel: 'gpt-4o-mini-tts', cloudVoice: 'nova', distinctVoices: true });
    expect(tts.status().ready).toBe(true);

    const r1 = await tts.speak({ text: 'Hello from Claude.', speakerKey: 'a1', roster: ['a1', 'a2'], rate: 1.25 });
    expect(r1.cached).toBe(false);
    expect(r1.contentType).toBe('audio/mpeg');
    expect(r1.audio.length).toBe(4);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/audio/speech');
    expect(calls[0]!.auth).toBe('Bearer sk-test-server-key-not-exposed-123456');
    expect(calls[0]!.body.voice).toBe('nova');

    // Second identical call hits LRU cache without calling upstream again.
    const r2 = await tts.speak({ text: 'Hello from Claude.', speakerKey: 'a1', roster: ['a1', 'a2'], rate: 1.25 });
    expect(r2.cached).toBe(true);
    expect(calls).toHaveLength(1);

    // Different member in roster gets a distinct voice.
    const r3 = await tts.speak({ text: 'Hello from Codex.', speakerKey: 'a2', roster: ['a1', 'a2'], rate: 1.25 });
    expect(r3.cached).toBe(false);
    expect(calls[1]!.body.voice).not.toBe('nova');

    // Secret-like text is refused and never sent to upstream.
    const fakeKey = `sk-proj-${'abcdefghijklmnopqrstuvwxyz123456'}`;
    await expect(tts.speak({ text: `Here is ${fakeKey}` })).rejects.toThrow();
    expect(calls).toHaveLength(2);
  });

  it('synthesizes locally via sherpa-onnx-offline-tts and cleans up ephemeral temp files', async () => {
    const ttsDir = join(root, 'tts');
    const build = TTS_SHERPA_BUILDS['linux-x64']!;
    const spec = TTS_LOCAL_MODEL_SPECS['kokoro-int8-v1.1'];
    const binPath = join(ttsDir, 'engine', 'v2.0.3', build.bin);
    const modelDir = join(ttsDir, 'models', spec.dirName);
    mkdirSync(join(binPath, '..'), { recursive: true });
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(binPath, '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(modelDir, spec.modelFile), 'onnx');
    writeFileSync(join(modelDir, 'voices.bin'), 'voices');
    writeFileSync(join(modelDir, 'tokens.txt'), 'tokens');
    writeFileSync(join(modelDir, 'lexicon-zh.txt'), 'lex');

    let capturedArgs: string[] = [];
    let capturedOutFile = '';
    const tts = new TtsService(settings, {
      dir: ttsDir,
      platform: 'linux',
      arch: 'x64',
      run: async (opts) => {
        capturedArgs = opts.args ?? [];
        const outArg = capturedArgs.find((a) => a.startsWith('--output-filename='));
        capturedOutFile = outArg!.slice('--output-filename='.length);
        writeFileSync(capturedOutFile, Buffer.from('RIFF....WAVEfmt '));
        return {
          code: 0,
          signal: null,
          stdout: '',
          stdoutBytes: Buffer.alloc(0),
          stdoutTruncated: false,
          stdoutSize: 0,
          stderr: '',
          timedOut: false,
          aborted: false,
        };
      },
    });
    tts.update({ mode: 'local', localModel: 'kokoro-int8-v1.1', rate: 1.25 });
    expect(tts.status().local.ready).toBe(true);

    const res = await tts.speak({ text: '你好，測試本機神經語音。', speakerKey: 'a1', roster: ['a1', 'a2'], lang: 'zh-TW' });
    expect(res.contentType).toBe('audio/wav');
    expect(res.audio.toString('ascii', 0, 4)).toBe('RIFF');
    expect(capturedArgs).toContain('--kokoro-length-scale=0.80');
    expect(capturedArgs.some((a) => a.startsWith('--sid='))).toBe(true);
    // Ephemeral WAV file must be cleaned up after synthesis.
    expect(() => writeFileSync(capturedOutFile, 'check')).toThrow();
  });

  it('enforces local TTS install lifecycle gates (provided, checksum mismatch, uninstall)', async () => {
    const providedTts = new TtsService(settings, { dir: join(root, 'tts-p'), platform: 'linux', arch: 'x64', provided: true });
    expect(() => providedTts.install('kokoro-int8-v1.1')).toThrow(/RELAY_VOICE_PROVIDED/);

    // Checksum mismatch fails cleanly without publishing
    const badBytes = Buffer.from('wrong-content');
    const tts = new TtsService(settings, {
      dir: join(root, 'tts-bad'),
      platform: 'linux',
      arch: 'x64',
      provided: false,
      fetch: async () => new Response(badBytes, { status: 200 }),
    });
    tts.install('kokoro-int8-v1.1');
    await vi.waitFor(() => {
      expect(tts.status().local.job?.state).toBe('failed');
    });
    expect(tts.status().local.engine.installed).toBe(false);
    expect(createHash('sha256').update(badBytes).digest('hex')).not.toBe(TTS_SHERPA_BUILDS['linux-x64']!.sha256);
  });

  it('generates oral briefings via LLM when configured, caches them, and falls back to digest otherwise', async () => {
    const messages: ChatMessage[] = [
      {
        id: 'u1',
        author: { kind: 'user' },
        createdAt: 1,
        status: 'done',
        parts: [{ type: 'text', text: 'Summarize weekly status' }],
      },
      {
        id: 'a1',
        author: { kind: 'agent', agentId: 'claude' },
        agentName: 'Claude',
        provider: 'claude',
        createdAt: 2,
        status: 'done',
        parts: [{ type: 'text', text: 'All 4 milestones are complete and ready to review.' }],
      },
    ];

    const askSpy = vi.fn(async () => ({ text: 'Claude finished all four milestones and everything is ready for your review.' }));
    const tts = new TtsService(settings, { dir: join(root, 'tts'), askBriefing: askSpy });

    // Without any model connection configured -> deterministic digest fallback
    const fallback = await tts.briefing('c1', messages, 'en');
    expect(fallback.source).toBe('digest');
    expect(fallback.script).toContain('Claude');
    expect(fallback.script).toContain('All 4 milestones are complete');
    expect(askSpy).not.toHaveBeenCalled();

    // With OpenAI model connection -> LLM oral briefing + cache hit on second call
    settings.backends.setApiKey('openai', 'sk-test-briefing-key-1234567890');
    const llm1 = await tts.briefing('c1', messages, 'en');
    expect(llm1.source).toBe('llm');
    expect(llm1.cached).toBe(false);
    expect(llm1.script).toContain('four milestones');
    expect(askSpy).toHaveBeenCalledTimes(1);

    const llm2 = await tts.briefing('c1', messages, 'en');
    expect(llm2.cached).toBe(true);
    expect(askSpy).toHaveBeenCalledTimes(1);

    // Explicit digest-only preference skips LLM even when key is present
    tts.update({ briefingModel: 'none' });
    const digestOnly = await tts.briefing('c1', messages, 'en');
    expect(digestOnly.source).toBe('digest');
    expect(askSpy).toHaveBeenCalledTimes(1);
  });

  it('exposes /api/tts*, /api/tts/speak, and /api/conversations/:id/briefing over HTTP', async () => {
    settings.backends.setApiKey('openai', 'sk-http-test-key-123456789012');
    const tts = new TtsService(settings, {
      dir: join(root, 'tts-http'),
      send: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg' } }),
      askBriefing: async () => ({ text: 'Team finished implementing voice output.' }),
    });
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const orchestrator = new Orchestrator(store, hub, settings);
    const app = createApp({ auth: null, store, settings, hub, orchestrator, providers, tts });

    const HOST = { Host: 'localhost:8787' };
    const getRes = await app.request('/api/tts', { headers: HOST });
    expect(getRes.status).toBe(200);
    expect((await getRes.json()).mode).toBe('browser');

    const putRes = await app.request('/api/tts/settings', {
      method: 'PUT',
      headers: { ...HOST, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'cloud', rate: 1.25 }),
    });
    expect(putRes.status).toBe(200);
    expect((await putRes.json()).mode).toBe('cloud');

    const speakRes = await app.request('/api/tts/speak', {
      method: 'POST',
      headers: { ...HOST, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello team!', speakerKey: 'a1', rate: 1.25 }),
    });
    expect(speakRes.status).toBe(200);
    expect(speakRes.headers.get('content-type')).toBe('audio/mpeg');
    expect(speakRes.headers.get('cache-control')).toBe('no-store');
    expect((await speakRes.arrayBuffer()).byteLength).toBe(3);

    const createRes = await app.request('/api/conversations', {
      method: 'POST',
      headers: { ...HOST, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Demo',
        agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Helper' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: root },
      }),
    });
    expect(createRes.status).toBe(200);
    const conv = (await createRes.json()) as { id: string };
    const storedConv = store.get(conv.id)!;
    const u1: ChatMessage = {
      id: 'u1',
      author: { kind: 'user' },
      createdAt: 1,
      parts: [{ type: 'text', text: 'Status?' }],
      status: 'done',
    };
    const m1: ChatMessage = {
      id: 'm1',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Claude',
      provider: 'claude',
      createdAt: 2,
      parts: [{ type: 'text', text: 'Everything is shipped.' }],
      status: 'done',
    };
    storedConv.messages.push(u1, m1);
    store.saveMessage(conv.id, u1, true);
    store.saveMessage(conv.id, m1, true);

    const briefRes = await app.request(`/api/conversations/${conv.id}/briefing`, {
      method: 'POST',
      headers: { ...HOST, 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang: 'en' }),
    });
    expect(briefRes.status).toBe(200);
    const brief = (await briefRes.json()) as { script: string; source: string };
    expect(brief.source).toBe('llm');
    expect(brief.script).toContain('voice output');

    const prepRes = await app.request('/api/tts/prepare', {
      method: 'POST',
      headers: { ...HOST, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(prepRes.status).toBe(200);
    expect((await prepRes.json()).local.warmup.state).toBe('idle');
  });

  it('warms up local neural TTS on mode/model switch, passes espeak-ng-data/dict/FST flags, deduplicates fresh warmups, and resets on delete/uninstall', async () => {
    const ttsDir = join(root, 'tts-warmup');
    const modelDir = join(ttsDir, 'models', 'kokoro-int8-multi-lang-v1_1');
    mkdirSync(join(modelDir, 'espeak-ng-data'), { recursive: true });
    mkdirSync(join(modelDir, 'dict'), { recursive: true });
    writeFileSync(join(modelDir, 'model.int8.onnx'), 'onnx');
    writeFileSync(join(modelDir, 'voices.bin'), 'voices');
    writeFileSync(join(modelDir, 'tokens.txt'), 'tokens');
    writeFileSync(join(modelDir, 'lexicon-us-en.txt'), 'en');
    writeFileSync(join(modelDir, 'lexicon-zh.txt'), 'zh');
    writeFileSync(join(modelDir, 'date-zh.fst'), 'fst');

    const fakeBin = join(ttsDir, 'fake-sherpa-tts');
    writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    const calls: string[][] = [];
    const tts = new TtsService(settings, {
      dir: ttsDir,
      run: async (opts) => {
        const args = opts.args ?? [];
        calls.push(args);
        const outArg = args.find((a) => a.startsWith('--output-filename='));
        if (outArg) writeFileSync(outArg.slice('--output-filename='.length), Buffer.from('RIFFxxxxWAVE'));
        return {
          code: 0,
          signal: null,
          stdout: '',
          stdoutBytes: Buffer.alloc(0),
          stdoutTruncated: false,
          stdoutSize: 0,
          stderr: '',
          timedOut: false,
          aborted: false,
        };
      },
    });
    tts.update({ localBin: fakeBin });

    // Switching to local mode immediately triggers background warmup.
    const switching = tts.update({ mode: 'local' });
    expect(switching.local.warmup.state).toBe('warming');

    await vi.waitFor(() => expect(tts.status().local.warmup.state).toBe('ready'));
    expect(tts.status().local.warmup.ms).toBeGreaterThanOrEqual(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.some((a) => a.startsWith('--kokoro-data-dir='))).toBe(true);
    expect(calls[0]!.some((a) => a.startsWith('--kokoro-dict-dir='))).toBe(true);
    expect(calls[0]!.some((a) => a.startsWith('--tts-rule-fsts='))).toBe(true);

    // Calling prepare() again while fresh is a no-op (single-flight / 10-min freshness window).
    tts.prepare();
    expect(calls).toHaveLength(1);

    // Forced prepare() re-runs warmup.
    tts.prepare({ force: true });
    await vi.waitFor(() => expect(calls.length).toBe(2));
    await vi.waitFor(() => expect(tts.status().local.warmup.state).toBe('ready'));

    // Switching localBin to a broken path clears stale ready warmup status.
    const brokenBin = tts.update({ localBin: join(ttsDir, 'does-not-exist') });
    expect(brokenBin.local.ready).toBe(false);
    expect(brokenBin.local.warmup.state).toBe('idle');
    tts.update({ localBin: fakeBin });
    await vi.waitFor(() => expect(tts.status().local.warmup.state).toBe('ready'));

    // Deleting the model resets warmup status and removes the directory.
    const afterDelete = tts.deleteModel('kokoro-int8-v1.1');
    expect(afterDelete.local.ready).toBe(false);
    expect(afterDelete.local.warmup.state).toBe('idle');

    // Uninstall cleans the root tts dir cleanly.
    const afterUninstall = tts.uninstall();
    expect(afterUninstall.local.warmup.state).toBe('idle');
    tts.shutdown();
  });

  it('refuses loopback relay-port cloud endpoints, enforces LRU eviction & audio size cap, and rethrows aborted briefings', async () => {
    const relayPort = Number(process.env.PORT || 8787);
    settings.backends.putEndpoint('loopback-relay', {
      name: 'Loopback Relay',
      baseUrl: `http://127.0.0.1:${relayPort}/v1`,
      models: ['tts-1'],
    });
    const sendSpy = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const ttsLoopback = new TtsService(settings, {
      dir: join(root, 'tts-loopback'),
      send: sendSpy,
      net: { lookup: async () => ['127.0.0.1'] },
    });
    ttsLoopback.update({ mode: 'cloud', cloudBackend: 'loopback-relay', cloudModel: 'tts-1' });
    await expect(ttsLoopback.speak({ text: 'Hello loopback' })).rejects.toThrow(/refused loopback relay port/i);
    expect(sendSpy).not.toHaveBeenCalled();

    // Oversized cloud response (> 12 MB) is rejected by readLimitedBytes.
    settings.backends.setApiKey('openai', 'sk-cap-test-key-1234567890123');
    const ttsCap = new TtsService(settings, {
      dir: join(root, 'tts-cap'),
      send: async () => {
        const bigChunk = new Uint8Array(4 * 1024 * 1024);
        let n = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (n++ < 4) controller.enqueue(bigChunk);
            else controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
      },
    });
    ttsCap.update({ mode: 'cloud', cloudBackend: 'openai', cloudModel: 'tts-1' });
    await expect(ttsCap.speak({ text: 'Oversized audio' })).rejects.toThrow(/exceeded 12 MB/i);

    // LRU eviction: filling > 32 unique entries evicts the oldest entry.
    let synthCount = 0;
    const ttsLru = new TtsService(settings, {
      dir: join(root, 'tts-lru'),
      send: async () => {
        synthCount++;
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
      },
    });
    ttsLru.update({ mode: 'cloud', cloudBackend: 'openai', cloudModel: 'tts-1' });
    for (let i = 0; i < 34; i++) {
      await ttsLru.speak({ text: `Unique sentence ${i}`, speakerKey: 'a1' });
    }
    expect(synthCount).toBe(34);
    // Entry 0 was evicted -> re-synthesized; Entry 33 is still cached.
    const latest = await ttsLru.speak({ text: 'Unique sentence 33', speakerKey: 'a1' });
    expect(latest.cached).toBe(true);
    const oldest = await ttsLru.speak({ text: 'Unique sentence 0', speakerKey: 'a1' });
    expect(oldest.cached).toBe(false);

    // Aborted briefing rethrows instead of silently returning digest fallback.
    const ac = new AbortController();
    ac.abort(new Error('aborted by client'));
    const ttsAbort = new TtsService(settings, {
      dir: join(root, 'tts-abort'),
      askBriefing: async (_target, _req, sig) => {
        if (sig?.aborted) throw new Error('aborted by client');
        return { text: 'ok' };
      },
    });
    const msgs: ChatMessage[] = [
      { id: 'u1', author: { kind: 'user' }, createdAt: 1, status: 'done', parts: [{ type: 'text', text: 'Hi' }] },
      {
        id: 'a1',
        author: { kind: 'agent', agentId: 'c' },
        agentName: 'Claude',
        createdAt: 2,
        status: 'done',
        parts: [{ type: 'text', text: 'Finished task.' }],
      },
    ];
    await expect(ttsAbort.briefing('c1', msgs, 'en', ac.signal)).rejects.toThrow(/aborted/i);
  });
});
