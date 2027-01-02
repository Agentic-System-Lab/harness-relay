import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import type { SpawnOptions, SpawnResult } from '../src/server/process';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import {
  BUILTIN_TW_REF_VOICE_TEXT,
  isNvidiaUnifiedMemoryOutput,
  parseNvidiaPrimaryGpuMemory,
  parseNvidiaSmiCudaVersion,
  resolveCudaWheelTag,
  TTS_CUDA_ESTIMATED_BYTES,
  TTS_CUDA_REQUIRED_MEMORY_BYTES,
  TTS_LOCAL_MODEL_SPECS,
  TTS_MLX_REQUIRED_MEMORY_BYTES,
  TTS_SHERPA_BUILDS,
  TTS_SHERPA_TAG,
  TtsService,
} from '../src/server/tts';
import {
  CUDA_QWEN_MODEL_ID,
  CUDA_QWEN_MODEL_REVISION,
  CUDA_TTS_WORKER_SCRIPT,
  MLX_QWEN_MODEL_ID,
  MLX_QWEN_MODEL_REVISION,
  QWEN_TTS_BASE_MODEL_ID,
  QWEN_TTS_BASE_MODEL_REVISION,
} from '../src/server/ttsWorker';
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
    const binPath = join(ttsDir, 'engine', TTS_SHERPA_TAG, build.bin);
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
      pythonBin: null,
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
    expect(tts.status().local.models.find((m) => m.id === 'kokoro-v1.1')?.recommended).toBe(true);
    expect(tts.status().local.models.find((m) => m.id === 'kokoro-int8-v1.1')?.recommended).toBe(false);

    const res = await tts.speak({ text: '你好，「測試」進度 50%。', speakerKey: 'a1', roster: ['a1', 'a2'], lang: 'zh-TW' });
    expect(res.contentType).toBe('audio/wav');
    expect(res.audio.toString('ascii', 0, 4)).toBe('RIFF');
    expect(capturedArgs).toContain('--kokoro-length-scale=0.80');
    expect(capturedArgs.some((a) => a.startsWith('--sid='))).toBe(true);
    // Kokoro text normalization converts Traditional brackets & `%` before synthesis.
    expect(capturedArgs.at(-1)).toBe('你好，“測試”進度 百分之50。');
    // Ephemeral WAV file must be cleaned up after synthesis.
    expect(() => writeFileSync(capturedOutFile, 'check')).toThrow();
  });

  it('reports synthesis timeouts clearly instead of leaking benign OOV stderr warnings', async () => {
    const ttsDir = join(root, 'tts-timeout');
    const build = TTS_SHERPA_BUILDS['linux-x64']!;
    const spec = TTS_LOCAL_MODEL_SPECS['kokoro-v1.1'];
    const binPath = join(ttsDir, 'engine', TTS_SHERPA_TAG, build.bin);
    const modelDir = join(ttsDir, 'models', spec.dirName);
    mkdirSync(join(binPath, '..'), { recursive: true });
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(binPath, '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(modelDir, spec.modelFile), 'onnx');
    writeFileSync(join(modelDir, 'voices.bin'), 'voices');
    writeFileSync(join(modelDir, 'tokens.txt'), 'tokens');

    const tts = new TtsService(settings, {
      dir: ttsDir,
      platform: 'linux',
      arch: 'x64',
      pythonBin: null,
      run: async () => ({
        code: null,
        signal: 'SIGTERM',
        stdout: 'sample=68034, progress=0.333333\n',
        stdoutBytes: Buffer.alloc(0),
        stdoutTruncated: false,
        stdoutSize: 0,
        stderr: "offline-tts-kokoro-impl.h:726 OOV character skipped: '「'\n",
        timedOut: true,
        aborted: false,
      }),
    });
    tts.update({ mode: 'local', localModel: 'kokoro-v1.1' });

    await expect(tts.speak({ text: '這是一個會逾時的長句子測試。', lang: 'zh-TW' })).rejects.toThrow(/timed out|逾時/i);
    await expect(tts.speak({ text: '這是一個會逾時的長句子測試。', lang: 'zh-TW' })).rejects.not.toThrow(/OOV character skipped/);
  });

  it('reuses a resident stdio C API worker across utterances, serializes requests, shuts down cleanly, and falls back to CLI on init failure', async () => {
    const ttsDir = join(root, 'tts-worker');
    const build = TTS_SHERPA_BUILDS['linux-x64']!;
    const spec = TTS_LOCAL_MODEL_SPECS['kokoro-v1.1'];
    const binPath = join(ttsDir, 'engine', TTS_SHERPA_TAG, build.bin);
    const libPath = join(ttsDir, 'engine', TTS_SHERPA_TAG, build.libDir, 'libsherpa-onnx-c-api.so');
    const modelDir = join(ttsDir, 'models', spec.dirName);
    mkdirSync(join(binPath, '..'), { recursive: true });
    mkdirSync(join(libPath, '..'), { recursive: true });
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(binPath, '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(libPath, 'elf');
    writeFileSync(join(modelDir, spec.modelFile), 'onnx');
    writeFileSync(join(modelDir, 'voices.bin'), 'voices');
    writeFileSync(join(modelDir, 'tokens.txt'), 'tokens');

    let workerSpawns = 0;
    let workerQuits = 0;
    let cliSpawns = 0;
    let inFlightSpeaks = 0;
    let maxConcurrentSpeaks = 0;
    const workerReqSpeeds: number[] = [];
    let failWorkerInit = false;

    const tts = new TtsService(settings, {
      dir: ttsDir,
      platform: 'linux',
      arch: 'x64',
      pythonBin: '/usr/bin/python3',
      workerIdleMs: 60_000,
      run: async (opts) => {
        if (opts.bin === '/usr/bin/python3') {
          workerSpawns++;
          const stdin = new PassThrough();
          const fakeChild = Object.assign(new EventEmitter(), { stdin }) as unknown as ChildProcess;
          return await new Promise((resolve) => {
            let done = false;
            const finish = (code: number | null, aborted = false) => {
              if (done) return;
              done = true;
              resolve({
                code,
                signal: aborted ? 'SIGTERM' : null,
                stdout: '',
                stdoutBytes: Buffer.alloc(0),
                stdoutTruncated: false,
                stdoutSize: 0,
                stderr: failWorkerInit ? 'ctypes load failed' : '',
                timedOut: false,
                aborted,
              });
            };
            opts.signal?.addEventListener('abort', () => finish(null, true), { once: true });
            opts.onSpawn?.(fakeChild);
            let buf = '';
            stdin.on('data', (chunk: Buffer) => {
              buf += chunk.toString('utf8');
              const lines = buf.split('\n');
              buf = lines.pop() ?? '';
              for (const line of lines) {
                if (!line.trim()) continue;
                const req = JSON.parse(line) as { op: string; id?: number; speed?: number; out?: string };
                if (req.op === 'quit') {
                  workerQuits++;
                  finish(0);
                } else if (req.op === 'init') {
                  if (failWorkerInit) {
                    opts.onLine?.(JSON.stringify({ ok: false, error: 'dlopen failed' }));
                    finish(1);
                  } else {
                    opts.onLine?.(JSON.stringify({ ok: true, ready: true, sampleRate: 24000, numSpeakers: 103 }));
                  }
                } else if (req.op === 'speak') {
                  inFlightSpeaks++;
                  maxConcurrentSpeaks = Math.max(maxConcurrentSpeaks, inFlightSpeaks);
                  workerReqSpeeds.push(req.speed ?? 1);
                  setTimeout(() => {
                    if (req.out) writeFileSync(req.out, Buffer.from('RIFF....WAVEfmt '));
                    inFlightSpeaks--;
                    opts.onLine?.(JSON.stringify({ ok: true, id: req.id, samples: 2400, sampleRate: 24000 }));
                  }, 15);
                }
              }
            });
          });
        }
        // CLI fallback path
        cliSpawns++;
        const outArg = (opts.args ?? []).find((a) => a.startsWith('--output-filename='));
        if (outArg) writeFileSync(outArg.slice('--output-filename='.length), Buffer.from('RIFF....WAVEfmt '));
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

    tts.update({ mode: 'local', localModel: 'kokoro-v1.1' });
    await vi.waitFor(() => expect(tts.status().local.warmup.state).toBe('ready'));
    expect(workerSpawns).toBe(1);
    expect(cliSpawns).toBe(0);

    // Concurrent calls share the single resident worker and execute strictly serially (never fighting for CPU).
    const [a, b] = await Promise.all([
      tts.speak({ text: '第一段語音。', speakerKey: 'a1', rate: 1, lang: 'zh-TW' }),
      tts.speak({ text: '第二段語音。', speakerKey: 'a1', rate: 1.5, lang: 'zh-TW' }),
    ]);
    expect(a.contentType).toBe('audio/wav');
    expect(b.contentType).toBe('audio/wav');
    expect(workerSpawns).toBe(1);
    expect(maxConcurrentSpeaks).toBe(1);
    expect(workerReqSpeeds).toEqual([1, 1, 1.5]); // warmup + chunk 1 + chunk 2

    // Shutdown cleanly sends quit and stops the worker (simulating Harness Relay restart).
    tts.shutdown();
    expect(workerQuits).toBe(1);

    // If worker initialization fails after restart, TtsService falls back seamlessly to CLI without error.
    failWorkerInit = true;
    const c = await tts.speak({ text: '第三段降級測試。', speakerKey: 'a1', rate: 1, lang: 'zh-TW' });
    expect(c.contentType).toBe('audio/wav');
    expect(workerSpawns).toBe(2);
    expect(cliSpawns).toBe(1);

    // Subsequent calls skip the broken worker and go directly to CLI until model/config changes.
    const d = await tts.speak({ text: '第四段直接走命令列。', speakerKey: 'a1', rate: 1, lang: 'zh-TW' });
    expect(d.contentType).toBe('audio/wav');
    expect(workerSpawns).toBe(2);
    expect(cliSpawns).toBe(2);
  });

  it('handles resident worker idle exit/respawn, mid-speak crash fallback, timeout recovery, queued/in-flight aborts, and custom localBin bypass', async () => {
    const ttsDir = join(root, 'tts-worker-edge');
    const build = TTS_SHERPA_BUILDS['linux-x64']!;
    const spec = TTS_LOCAL_MODEL_SPECS['kokoro-v1.1'];
    const binPath = join(ttsDir, 'engine', TTS_SHERPA_TAG, build.bin);
    const libPath = join(ttsDir, 'engine', TTS_SHERPA_TAG, build.libDir, 'libsherpa-onnx-c-api.so');
    const modelDir = join(ttsDir, 'models', spec.dirName);
    mkdirSync(join(binPath, '..'), { recursive: true });
    mkdirSync(join(libPath, '..'), { recursive: true });
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(binPath, '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(libPath, 'elf');
    writeFileSync(join(modelDir, spec.modelFile), 'onnx');
    writeFileSync(join(modelDir, 'voices.bin'), 'voices');
    writeFileSync(join(modelDir, 'tokens.txt'), 'tokens');

    type WorkerBehavior = 'ok' | 'hang-speak' | 'crash-speak' | 'slow-speak';
    let behavior: WorkerBehavior = 'ok';
    let workerSpawns = 0;
    let workerQuits = 0;
    let cliSpawns = 0;
    let lastInitMsg: Record<string, unknown> | undefined;

    const makeRun =
      () =>
      async (opts: SpawnOptions): Promise<SpawnResult> => {
        if (opts.bin === '/usr/bin/python3') {
          workerSpawns++;
          const stdin = new PassThrough();
          const fakeChild = Object.assign(new EventEmitter(), { stdin }) as unknown as ChildProcess;
          return await new Promise<SpawnResult>((resolve) => {
            let done = false;
            const finish = (code: number | null, aborted = false) => {
              if (done) return;
              done = true;
              resolve({
                code,
                signal: aborted ? 'SIGTERM' : null,
                stdout: '',
                stdoutBytes: Buffer.alloc(0),
                stdoutTruncated: false,
                stdoutSize: 0,
                stderr: '',
                timedOut: false,
                aborted,
              });
            };
            opts.signal?.addEventListener('abort', () => finish(null, true), { once: true });
            opts.onSpawn?.(fakeChild);
            let buf = '';
            stdin.on('data', (chunk: Buffer) => {
              buf += chunk.toString('utf8');
              const lines = buf.split('\n');
              buf = lines.pop() ?? '';
              for (const line of lines) {
                if (!line.trim()) continue;
                const req = JSON.parse(line) as Record<string, unknown>;
                if (req.op === 'quit') {
                  workerQuits++;
                  finish(0);
                } else if (req.op === 'init') {
                  lastInitMsg = req;
                  opts.onLine?.(JSON.stringify({ ok: true, ready: true, sampleRate: 24000, numSpeakers: 103 }));
                } else if (req.op === 'speak') {
                  const out = String(req.out ?? '');
                  if (behavior === 'crash-speak') {
                    finish(139);
                  } else if (behavior === 'hang-speak') {
                    // Intentionally never responds so timeout/abort triggers.
                  } else if (behavior === 'slow-speak') {
                    setTimeout(() => {
                      if (!done && out) writeFileSync(out, Buffer.from('RIFF....WAVEfmt '));
                      if (!done) opts.onLine?.(JSON.stringify({ ok: true, id: req.id, samples: 1200, sampleRate: 24000 }));
                    }, 45);
                  } else {
                    if (out) writeFileSync(out, Buffer.from('RIFF....WAVEfmt '));
                    opts.onLine?.(JSON.stringify({ ok: true, id: req.id, samples: 1200, sampleRate: 24000 }));
                  }
                }
              }
            });
          });
        }
        cliSpawns++;
        const outArg = (opts.args ?? []).find((a) => a.startsWith('--output-filename='));
        if (outArg) writeFileSync(outArg.slice('--output-filename='.length), Buffer.from('RIFF....WAVEfmt '));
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
      };

    // 1. Idle timeout exits worker cleanly and next speak transparently respawns it (and passes binDir).
    const tts = new TtsService(settings, {
      dir: ttsDir,
      platform: 'linux',
      arch: 'x64',
      pythonBin: '/usr/bin/python3',
      workerIdleMs: 40,
      speakTimeoutMs: 120,
      run: makeRun(),
    });
    tts.update({ mode: 'local', localModel: 'kokoro-v1.1' });
    await vi.waitFor(() => expect(tts.status().local.warmup.state).toBe('ready'));
    expect(lastInitMsg?.binDir).toBe(join(ttsDir, 'engine', TTS_SHERPA_TAG, build.bin, '..'));
    await vi.waitFor(() => expect(workerQuits).toBeGreaterThanOrEqual(1));
    const afterIdle = await tts.speak({ text: '閒置後自動重啟。', speakerKey: 'a1', lang: 'zh-TW' });
    expect(afterIdle.contentType).toBe('audio/wav');
    expect(workerSpawns).toBe(2);
    expect(cliSpawns).toBe(0);

    // 2. Worker synthesis timeout stops hung worker, returns timeout error (no CLI fallback), and does NOT poison brokenWorkers.
    behavior = 'hang-speak';
    await expect(tts.speak({ text: '會逾時的語句。', speakerKey: 'a1', lang: 'zh-TW' })).rejects.toThrow(/timed out|逾時/i);
    expect(cliSpawns).toBe(0);
    behavior = 'ok';
    const recovered = await tts.speak({ text: '逾時後重新啟動成功。', speakerKey: 'a1', lang: 'zh-TW' });
    expect(recovered.contentType).toBe('audio/wav');
    expect(workerSpawns).toBe(3);
    expect(cliSpawns).toBe(0);

    // 3. Aborting a queued waiter rejects immediately without starving the following request; aborting in-flight stops worker without CLI fallback.
    behavior = 'slow-speak';
    const pFirst = tts.speak({ text: '第一段慢慢合成。', speakerKey: 'a1', lang: 'zh-TW' });
    const queuedAc = new AbortController();
    const pQueued = tts.speak({ text: '排隊中被取消。', speakerKey: 'a1', lang: 'zh-TW' }, queuedAc.signal);
    const pThird = tts.speak({ text: '排在取消後面的段落。', speakerKey: 'a1', lang: 'zh-TW' });
    queuedAc.abort();
    await expect(pQueued).rejects.toThrow(/cancel|取消/i);
    const [rFirst, rThird] = await Promise.all([pFirst, pThird]);
    expect(rFirst.audio.length).toBeGreaterThan(0);
    expect(rThird.audio.length).toBeGreaterThan(0);
    expect(cliSpawns).toBe(0);

    behavior = 'hang-speak';
    const inFlightAc = new AbortController();
    const pInFlight = tts.speak({ text: '執行中被取消。', speakerKey: 'a1', lang: 'zh-TW' }, inFlightAc.signal);
    setTimeout(() => inFlightAc.abort(), 15);
    await expect(pInFlight).rejects.toThrow(/cancel|取消/i);
    expect(cliSpawns).toBe(0);

    // 4. Worker crash mid-speak transparently falls back to CLI and pins brokenWorkers for that engine/model.
    behavior = 'crash-speak';
    const crashedFallback = await tts.speak({ text: '中途崩潰自動退回命令列。', speakerKey: 'a1', lang: 'zh-TW' });
    expect(crashedFallback.contentType).toBe('audio/wav');
    expect(cliSpawns).toBe(1);

    // 5. Custom localBin bypasses resident C API worker even when C API lib & Python are present (ABI safety).
    const spawnsBeforeCustom = workerSpawns;
    const cliBeforeCustom = cliSpawns;
    tts.update({ localBin: binPath });
    const customRes = await tts.speak({ text: '### +++', speakerKey: 'a1', lang: 'en' });
    expect(customRes.contentType).toBe('audio/wav');
    expect(workerSpawns).toBe(spawnsBeforeCustom);
    expect(cliSpawns).toBeGreaterThan(cliBeforeCustom);
    tts.shutdown();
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

  it('warms up local neural TTS on mode/model switch, omits deprecated v2.0.3 flags, deduplicates fresh warmups, and resets on delete/uninstall', async () => {
    const ttsDir = join(root, 'tts-warmup');
    const modelDir = join(ttsDir, 'models', 'kokoro-multi-lang-v1_1');
    mkdirSync(join(modelDir, 'espeak-ng-data'), { recursive: true });
    mkdirSync(join(modelDir, 'dict'), { recursive: true });
    writeFileSync(join(modelDir, 'model.onnx'), 'onnx');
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
    // Deprecated sherpa-onnx >= v2.0.0 flags are omitted; lexicon & rule FSTs are preserved.
    expect(calls[0]!.some((a) => a.startsWith('--kokoro-data-dir='))).toBe(false);
    expect(calls[0]!.some((a) => a.startsWith('--kokoro-dict-dir='))).toBe(false);
    expect(calls[0]!.some((a) => a.startsWith('--kokoro-lexicon='))).toBe(true);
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
    const afterDelete = tts.deleteModel('kokoro-v1.1');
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

  it('differentiates local inference backends by platform and GPU (Apple Silicon MLX Qwen3-TTS 0.6B, NVIDIA CUDA Qwen3-TTS 0.6B, and CPU Kokoro fallback)', async () => {
    const mlxRoot = join(root, 'tts-mlx');
    const mlxPython = join(mlxRoot, 'mlx', 'venv', 'bin', 'python');
    const mlxSpawns: string[] = [];
    const mlxSpeakReqs: Array<{ language: string; voice: string; text: string }> = [];
    let mlxInitModel: unknown;
    let mlxQuits = 0;
    let failMlxSpeak = false;

    const mlxTts = new TtsService(settings, {
      dir: mlxRoot,
      platform: 'darwin',
      arch: 'arm64',
      uvBin: '/usr/local/bin/uv',
      pythonBin: '/usr/bin/python3',
      probeMemory: () => ({ totalRamBytes: 32 * 1024 ** 3, availableRamBytes: 24 * 1024 ** 3, unifiedMemory: true }),
      run: async (opts): Promise<SpawnResult> => {
        mlxSpawns.push(opts.bin);
        if (opts.bin === '/usr/local/bin/uv' && opts.args[0] === 'venv') {
          mkdirSync(join(mlxRoot, 'mlx', 'venv', 'bin'), { recursive: true });
          writeFileSync(mlxPython, '#!/bin/sh\n', { mode: 0o755 });
        }
        if (opts.bin === mlxPython && opts.keepStdinOpen) {
          const stdin = new PassThrough();
          const fakeChild = Object.assign(new EventEmitter(), { stdin }) as unknown as ChildProcess;
          return await new Promise<SpawnResult>((resolve) => {
            let done = false;
            const finish = (code: number | null, aborted = false) => {
              if (done) return;
              done = true;
              resolve({
                code,
                signal: aborted ? 'SIGTERM' : null,
                stdout: '',
                stdoutBytes: Buffer.alloc(0),
                stdoutTruncated: false,
                stdoutSize: 0,
                stderr: '',
                timedOut: false,
                aborted,
              });
            };
            opts.signal?.addEventListener('abort', () => finish(null, true), { once: true });
            opts.onSpawn?.(fakeChild);
            let buf = '';
            stdin.on('data', (chunk: Buffer) => {
              buf += chunk.toString('utf8');
              const lines = buf.split('\n');
              buf = lines.pop() ?? '';
              for (const line of lines) {
                if (!line.trim()) continue;
                const req = JSON.parse(line) as Record<string, unknown>;
                if (req.op === 'quit') {
                  mlxQuits++;
                  finish(0);
                } else if (req.op === 'init') {
                  mlxInitModel = req.model;
                  opts.onLine?.(JSON.stringify({ ok: true, ready: true, sampleRate: 24000 }));
                } else if (req.op === 'speak') {
                  if (failMlxSpeak) {
                    opts.onLine?.(JSON.stringify({ ok: false, id: req.id, error: 'metal oom' }));
                  } else {
                    mlxSpeakReqs.push({
                      language: String(req.language),
                      voice: String(req.voice),
                      text: String(req.text ?? ''),
                    });
                    if (req.out) writeFileSync(String(req.out), Buffer.from('RIFF....WAVEfmt '));
                    opts.onLine?.(JSON.stringify({ ok: true, id: req.id, samples: 2400, sampleRate: 24000 }));
                  }
                }
              }
            });
          });
        }
        const outArg = (opts.args ?? []).find((a) => a.startsWith('--output-filename='));
        if (outArg) writeFileSync(outArg.slice('--output-filename='.length), Buffer.from('RIFF....WAVEfmt '));
        return {
          code: 0,
          signal: null,
          stdout: 'ok\n',
          stdoutBytes: Buffer.alloc(0),
          stdoutTruncated: false,
          stdoutSize: 0,
          stderr: '',
          timedOut: false,
          aborted: false,
        };
      },
    });

    const stApple = mlxTts.status();
    expect(stApple.local.hardware.gpu).toBe('metal');
    expect(stApple.local.hardware.recommendedBackend).toBe('mlx-metal');
    expect(stApple.local.backends.map((b) => b.id)).toEqual(['mlx-metal', 'sherpa-cpu']);

    mlxTts.update({ mode: 'local' });
    mlxTts.install('kokoro-v1.1', 'mlx-metal');
    await vi.waitFor(() => expect(mlxTts.status().local.job?.state).toBe('success'));
    await vi.waitFor(() => expect(mlxTts.status().local.warmup.state).toBe('ready'));
    expect(mlxTts.status().local.activeBackend).toBe('mlx-metal');
    expect(mlxInitModel).toBe(MLX_QWEN_MODEL_ID);
    expect(mlxSpeakReqs.map((r) => r.language)).toEqual(['Chinese']);

    const zhOut = await mlxTts.speak({ text: '測試蘋果晶片加速。', speakerKey: 'a1', roster: ['a1', 'a2'], rate: 1.25, lang: 'zh-TW' });
    expect(zhOut.audio.toString('ascii', 0, 4)).toBe('RIFF');
    // Qwen3-TTS synthesizes at 1.0x so the browser applies exact playbackRate (1.25x) and caches across rates.
    expect(zhOut.synthesizedRate).toBe(1);
    expect(mlxSpeakReqs.at(-1)?.language).toBe('Chinese');
    expect(['Vivian', 'Serena', 'Uncle_Fu', 'Ryan', 'Aiden']).toContain(mlxSpeakReqs.at(-1)?.voice);

    // Verify zh-TW terminology normalization runs before GPU synthesis (e.g., 內存/默認/代碼 -> 記憶體/預設/程式碼).
    const zhNormOut = await mlxTts.speak({
      text: '默認使用本地內存加載代碼和配置文件。',
      speakerKey: 'a1',
      roster: ['a1'],
      rate: 1,
      lang: 'zh-TW',
    });
    expect(zhNormOut.audio.toString('ascii', 0, 4)).toBe('RIFF');
    expect(mlxSpeakReqs.at(-1)?.text).toBe('預設使用本地記憶體載入程式碼和設定檔。');
    const zhFastHit = await mlxTts.speak({ text: '測試蘋果晶片加速。', speakerKey: 'a1', roster: ['a1', 'a2'], rate: 1.5, lang: 'zh-TW' });
    expect(zhFastHit.cached).toBe(true);
    expect(zhFastHit.synthesizedRate).toBe(1);
    // While the resident MLX worker is active, its own memory footprint is credited back (like Ollama's evictable bytes).
    expect(mlxTts.status().local.backends.find((b) => b.id === 'mlx-metal')?.fit).toBe('fits');

    const cpuBuild = TTS_SHERPA_BUILDS['darwin-arm64']!;
    const cpuBin = join(mlxRoot, 'engine', TTS_SHERPA_TAG, cpuBuild.bin);
    const modelDir = join(mlxRoot, 'models', TTS_LOCAL_MODEL_SPECS['kokoro-v1.1'].dirName);
    mkdirSync(join(cpuBin, '..'), { recursive: true });
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(cpuBin, '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(modelDir, 'model.onnx'), 'onnx');
    writeFileSync(join(modelDir, 'voices.bin'), 'voices');
    writeFileSync(join(modelDir, 'tokens.txt'), 'tokens');

    failMlxSpeak = true;
    const fallbackOut = await mlxTts.speak({ text: '失敗時自動退回中央處理器。', speakerKey: 'a1', rate: 1.25, lang: 'zh-TW' });
    expect(fallbackOut.audio.toString('ascii', 0, 4)).toBe('RIFF');
    expect(fallbackOut.synthesizedRate).toBe(1.25);
    expect(mlxSpawns).toContain(cpuBin);

    mlxTts.update({ localBackend: 'sherpa-cpu' });
    expect(mlxTts.status().local.activeBackend).toBe('sherpa-cpu');
    expect(mlxQuits).toBeGreaterThanOrEqual(1);
    mlxTts.shutdown();

    // Linux/Windows x64 + NVIDIA CUDA GPU: installs isolated PyTorch CUDA + qwen-tts venv and runs Qwen3-TTS 0.6B offline.
    const cudaRoot = join(root, 'tts-cuda');
    const cudaPython = join(cudaRoot, 'cuda', 'venv', 'bin', 'python');
    let cudaInitModel: unknown;
    let cudaInitRev: unknown;
    let cudaTorchIndexArg: string | undefined;
    const cudaWorkerEnvs: Array<NodeJS.ProcessEnv | undefined> = [];
    const cudaSpeakReqs: Array<{ language: string; voice: string }> = [];

    const cudaTts = new TtsService(settings, {
      dir: cudaRoot,
      platform: 'linux',
      arch: 'x64',
      uvBin: '/usr/local/bin/uv',
      pythonBin: '/usr/bin/python3',
      hardware: {
        platform: 'linux-x64',
        gpu: 'cuda',
        gpuLabel: 'NVIDIA CUDA (12.x)',
        cudaMajor: 12,
        cudaWheelTag: 'cu128',
        recommendedBackend: 'qwen-cuda',
      },
      probeMemory: () => ({
        totalRamBytes: 32 * 1024 ** 3,
        availableRamBytes: 24 * 1024 ** 3,
        unifiedMemory: false,
        gpuVramTotalBytes: 16 * 1024 ** 3,
        gpuVramFreeBytes: 12 * 1024 ** 3,
      }),
      run: async (opts): Promise<SpawnResult> => {
        if (opts.bin === '/usr/local/bin/uv' && opts.args[0] === 'venv') {
          mkdirSync(join(cudaRoot, 'cuda', 'venv', 'bin'), { recursive: true });
          writeFileSync(cudaPython, '#!/bin/sh\n', { mode: 0o755 });
        }
        if (opts.bin === '/usr/local/bin/uv' && opts.args[0] === 'pip') {
          const idx = opts.args.indexOf('--index-url');
          if (idx >= 0) cudaTorchIndexArg = opts.args[idx + 1];
        }
        if (opts.bin === cudaPython && opts.keepStdinOpen) {
          cudaWorkerEnvs.push(opts.env);
          const stdin = new PassThrough();
          const fakeChild = Object.assign(new EventEmitter(), { stdin }) as unknown as ChildProcess;
          return await new Promise<SpawnResult>((resolve) => {
            let done = false;
            const finish = (code: number | null, aborted = false) => {
              if (done) return;
              done = true;
              resolve({
                code,
                signal: aborted ? 'SIGTERM' : null,
                stdout: '',
                stdoutBytes: Buffer.alloc(0),
                stdoutTruncated: false,
                stdoutSize: 0,
                stderr: '',
                timedOut: false,
                aborted,
              });
            };
            opts.signal?.addEventListener('abort', () => finish(null, true), { once: true });
            opts.onSpawn?.(fakeChild);
            let buf = '';
            stdin.on('data', (chunk: Buffer) => {
              buf += chunk.toString('utf8');
              const lines = buf.split('\n');
              buf = lines.pop() ?? '';
              for (const line of lines) {
                if (!line.trim()) continue;
                const req = JSON.parse(line) as Record<string, unknown>;
                if (req.op === 'quit') finish(0);
                else if (req.op === 'init') {
                  cudaInitModel = req.model;
                  cudaInitRev = req.revision;
                  opts.onLine?.(JSON.stringify({ ok: true, ready: true, device: 'cuda:0' }));
                } else if (req.op === 'speak') {
                  cudaSpeakReqs.push({ language: String(req.language), voice: String(req.voice) });
                  if (req.out) writeFileSync(String(req.out), Buffer.from('RIFF....WAVEfmt '));
                  opts.onLine?.(JSON.stringify({ ok: true, id: req.id, samples: 2400, sampleRate: 24000 }));
                }
              }
            });
          });
        }
        return {
          code: 0,
          signal: null,
          stdout: 'ok\n',
          stdoutBytes: Buffer.alloc(0),
          stdoutTruncated: false,
          stdoutSize: 0,
          stderr: '',
          timedOut: false,
          aborted: false,
        };
      },
    });
    cudaTts.update({ mode: 'local', localBackend: 'auto' });
    cudaTts.install('kokoro-v1.1', 'qwen-cuda');
    await vi.waitFor(() => expect(cudaTts.status().local.job?.state).toBe('success'));
    await vi.waitFor(() => expect(cudaTts.status().local.warmup.state).toBe('ready'));
    expect(cudaTts.status().local.activeBackend).toBe('qwen-cuda');
    expect(cudaTorchIndexArg).toBe('https://download.pytorch.org/whl/cu128');
    expect(cudaInitModel).toBe(CUDA_QWEN_MODEL_ID);
    expect(cudaInitRev).toBe(CUDA_QWEN_MODEL_REVISION);
    expect(cudaWorkerEnvs[0]?.HF_HUB_OFFLINE).toBe('1');
    expect(cudaWorkerEnvs[0]?.HF_HUB_DISABLE_TELEMETRY).toBe('1');
    expect(cudaWorkerEnvs[0]?.GRADIO_ANALYTICS_ENABLED).toBe('False');
    expect(cudaWorkerEnvs[0]?.DO_NOT_TRACK).toBe('1');

    const cudaRes = await cudaTts.speak({ text: 'CUDA GPU acceleration test.', speakerKey: 'a1', rate: 1.5, lang: 'en' });
    expect(cudaRes.audio.toString('ascii', 0, 4)).toBe('RIFF');
    expect(cudaRes.synthesizedRate).toBe(1);
    expect(cudaSpeakReqs.at(-1)?.language).toBe('English');
    expect(['Ryan', 'Aiden', 'Vivian', 'Serena', 'Uncle_Fu']).toContain(cudaSpeakReqs.at(-1)?.voice);
    cudaTts.shutdown();
  });

  it('recovers cleanly from mid-pip MLX install failure, enforces offline GPU env & RELAY_VOICE_PROVIDED, validates backend inputs, and maps CUDA driver versions', async () => {
    // 1. Mid-pip failure removes broken venv so retry re-runs engine step and succeeds (and preserves 'auto' preference).
    const retryRoot = join(root, 'tts-mlx-retry');
    const retryPython = join(retryRoot, 'mlx', 'venv', 'bin', 'python');
    let pipAttempts = 0;
    const workerEnvs: Array<NodeJS.ProcessEnv | undefined> = [];
    const retryTts = new TtsService(settings, {
      dir: retryRoot,
      platform: 'darwin',
      arch: 'arm64',
      uvBin: '/usr/local/bin/uv',
      pythonBin: '/usr/bin/python3',
      probeMemory: () => ({ totalRamBytes: 32 * 1024 ** 3, availableRamBytes: 24 * 1024 ** 3, unifiedMemory: true }),
      run: async (opts): Promise<SpawnResult> => {
        if (opts.bin === '/usr/local/bin/uv' && opts.args[0] === 'venv') {
          mkdirSync(join(retryRoot, 'mlx', 'venv', 'bin'), { recursive: true });
          writeFileSync(retryPython, '#!/bin/sh\n', { mode: 0o755 });
        }
        if (opts.bin === '/usr/local/bin/uv' && opts.args[0] === 'pip') {
          pipAttempts++;
          if (pipAttempts === 1) {
            return {
              code: 1,
              signal: null,
              stdout: '',
              stdoutBytes: Buffer.alloc(0),
              stdoutTruncated: false,
              stdoutSize: 0,
              stderr: 'network dropped mid-pip',
              timedOut: false,
              aborted: false,
            };
          }
        }
        if (opts.bin === retryPython && opts.keepStdinOpen) {
          workerEnvs.push(opts.env);
          const stdin = new PassThrough();
          const fakeChild = Object.assign(new EventEmitter(), { stdin }) as unknown as ChildProcess;
          return await new Promise<SpawnResult>((resolve) => {
            let done = false;
            const finish = (code: number | null, aborted = false) => {
              if (done) return;
              done = true;
              resolve({
                code,
                signal: aborted ? 'SIGTERM' : null,
                stdout: '',
                stdoutBytes: Buffer.alloc(0),
                stdoutTruncated: false,
                stdoutSize: 0,
                stderr: '',
                timedOut: false,
                aborted,
              });
            };
            opts.signal?.addEventListener('abort', () => finish(null, true), { once: true });
            opts.onSpawn?.(fakeChild);
            let buf = '';
            stdin.on('data', (chunk: Buffer) => {
              buf += chunk.toString('utf8');
              const lines = buf.split('\n');
              buf = lines.pop() ?? '';
              for (const line of lines) {
                if (!line.trim()) continue;
                const req = JSON.parse(line) as Record<string, unknown>;
                if (req.op === 'quit') finish(0);
                else if (req.op === 'init') opts.onLine?.(JSON.stringify({ ok: true, ready: true, sampleRate: 24000 }));
                else if (req.op === 'speak') {
                  if (req.out) writeFileSync(String(req.out), Buffer.from('RIFF....WAVEfmt '));
                  opts.onLine?.(JSON.stringify({ ok: true, id: req.id, samples: 1200, sampleRate: 24000 }));
                }
              }
            });
          });
        }
        return {
          code: 0,
          signal: null,
          stdout: 'ok\n',
          stdoutBytes: Buffer.alloc(0),
          stdoutTruncated: false,
          stdoutSize: 0,
          stderr: '',
          timedOut: false,
          aborted: false,
        };
      },
    });

    retryTts.update({ mode: 'local', localBackend: 'auto' });
    retryTts.install('kokoro-v1.1', 'mlx-metal');
    await vi.waitFor(() => expect(retryTts.status().local.job?.state).toBe('failed'));
    // Broken venv must be cleaned up on failure so retry re-runs 'engine' instead of skipping to 'model'.
    expect(existsSync(retryPython)).toBe(false);

    retryTts.install('kokoro-v1.1', 'mlx-metal');
    await vi.waitFor(() => expect(retryTts.status().local.job?.state).toBe('success'));
    await vi.waitFor(() => expect(retryTts.status().local.warmup.state).toBe('ready'));
    expect(pipAttempts).toBe(2);
    // Installing MLX while localBackend === 'auto' preserves 'auto' (activeBackend is still 'mlx-metal').
    expect(retryTts.status().local.backend).toBe('auto');
    expect(retryTts.status().local.activeBackend).toBe('mlx-metal');
    // Runtime worker runs strictly offline with telemetry disabled.
    expect(workerEnvs[0]?.HF_HUB_OFFLINE).toBe('1');
    expect(workerEnvs[0]?.HF_HUB_DISABLE_TELEMETRY).toBe('1');
    expect(workerEnvs[0]?.DO_NOT_TRACK).toBe('1');
    // Stale Kokoro .ready marker is not treated as installed Qwen3-TTS 0.6B.
    writeFileSync(join(retryRoot, 'mlx', '.ready'), 'mlx-community/Kokoro-82M-bf16@old\n');
    expect(retryTts.status().local.ready).toBe(false);
    writeFileSync(join(retryRoot, 'mlx', '.ready'), `${MLX_QWEN_MODEL_ID}@${MLX_QWEN_MODEL_REVISION}\n`);
    expect(retryTts.status().local.ready).toBe(true);
    retryTts.shutdown();

    // 2. RELAY_VOICE_PROVIDED refuses MLX and CUDA installs.
    const providedTts = new TtsService(settings, {
      dir: join(root, 'tts-provided-gpu'),
      platform: 'darwin',
      arch: 'arm64',
      pythonBin: '/usr/bin/python3',
      provided: true,
    });
    expect(() => providedTts.install('kokoro-v1.1', 'mlx-metal')).toThrow(/RELAY_VOICE_PROVIDED/);
    providedTts.shutdown();

    // 3. HTTP routes reject invalid localBackend and backend values (including backend: 'auto' on /install),
    // and accept legacy 'sherpa-cuda' migrated to 'qwen-cuda'.
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const orchestrator = new Orchestrator(store, hub, settings);
    const httpTts = new TtsService(settings, { dir: join(root, 'tts-http-val') });
    const httpApp = createApp({ auth: null, store, settings, hub, orchestrator, providers, tts: httpTts });
    const HOST = { Host: 'localhost:8787', 'Content-Type': 'application/json' };
    const badSettings = await httpApp.request('/api/tts/settings', {
      method: 'PUT',
      headers: HOST,
      body: JSON.stringify({ localBackend: 'rocm-invalid' }),
    });
    expect(badSettings.status).toBe(400);
    const badInstall = await httpApp.request('/api/tts/install', {
      method: 'POST',
      headers: HOST,
      body: JSON.stringify({ backend: 'auto' }),
    });
    expect(badInstall.status).toBe(400);
    const legacyCuda = await httpApp.request('/api/tts/settings', {
      method: 'PUT',
      headers: HOST,
      body: JSON.stringify({ localBackend: 'sherpa-cuda' }),
    });
    expect(legacyCuda.status).toBe(200);
    expect(((await legacyCuda.json()) as { local: { backend: string } }).local.backend).toBe('qwen-cuda');
    httpTts.shutdown();

    // 4. CUDA worker runtime failure falls back transparently to installed CPU sherpa-onnx.
    const cudaFbRoot = join(root, 'tts-cuda-cpu-fallback');
    const cudaFbPython = join(cudaFbRoot, 'cuda', 'venv', 'bin', 'python');
    mkdirSync(join(cudaFbRoot, 'cuda', 'venv', 'bin'), { recursive: true });
    writeFileSync(cudaFbPython, '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(cudaFbRoot, 'cuda', '.ready'), `${CUDA_QWEN_MODEL_ID}@${CUDA_QWEN_MODEL_REVISION}\n`);
    const cpuBuild = TTS_SHERPA_BUILDS['linux-x64']!;
    const cpuBin = join(cudaFbRoot, 'engine', TTS_SHERPA_TAG, cpuBuild.bin);
    const cpuModelDir = join(cudaFbRoot, 'models', TTS_LOCAL_MODEL_SPECS['kokoro-v1.1'].dirName);
    mkdirSync(join(cpuBin, '..'), { recursive: true });
    mkdirSync(cpuModelDir, { recursive: true });
    writeFileSync(cpuBin, '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(cpuModelDir, 'model.onnx'), 'onnx');
    writeFileSync(join(cpuModelDir, 'voices.bin'), 'voices');
    writeFileSync(join(cpuModelDir, 'tokens.txt'), 'tokens');

    const fbSpawns: string[] = [];
    const cudaFbTts = new TtsService(settings, {
      dir: cudaFbRoot,
      platform: 'linux',
      arch: 'x64',
      pythonBin: null,
      hardware: {
        platform: 'linux-x64',
        gpu: 'cuda',
        gpuLabel: 'NVIDIA CUDA (12.x)',
        cudaMajor: 12,
        cudaWheelTag: 'cu128',
        recommendedBackend: 'qwen-cuda',
      },
      probeMemory: () => ({
        totalRamBytes: 32 * 1024 ** 3,
        availableRamBytes: 24 * 1024 ** 3,
        unifiedMemory: false,
        gpuVramTotalBytes: 16 * 1024 ** 3,
        gpuVramFreeBytes: 12 * 1024 ** 3,
      }),
      run: async (opts): Promise<SpawnResult> => {
        fbSpawns.push(opts.bin);
        if (opts.bin === cudaFbPython && opts.keepStdinOpen) {
          return {
            code: 1,
            signal: null,
            stdout: '',
            stdoutBytes: Buffer.alloc(0),
            stdoutTruncated: false,
            stdoutSize: 0,
            stderr: 'CUDA out of memory',
            timedOut: false,
            aborted: false,
          };
        }
        const outArg = opts.args.find((a) => a.startsWith('--output-filename='));
        if (outArg) writeFileSync(outArg.slice('--output-filename='.length), Buffer.from('RIFF....WAVEfmt '));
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
    cudaFbTts.update({ mode: 'local', localBackend: 'qwen-cuda', localModel: 'kokoro-v1.1' });
    const fbRes = await cudaFbTts.speak({ text: 'Fallback from CUDA OOM.', speakerKey: 'a1', rate: 1.25, lang: 'en' });
    expect(fbRes.audio.toString('ascii', 0, 4)).toBe('RIFF');
    expect(fbRes.synthesizedRate).toBe(1.25);
    expect(fbSpawns).toContain(cudaFbPython);
    // CPU fallback must NOT poison the GPU cache key (which omits rate).
    const fbRes2 = await cudaFbTts.speak({ text: 'Fallback from CUDA OOM.', speakerKey: 'a1', rate: 1, lang: 'en' });
    expect(fbRes2.cached).toBe(false);
    expect(fbRes2.synthesizedRate).toBe(1);
    expect(fbSpawns).toContain(cpuBin);
    cudaFbTts.shutdown();

    // 5. Cross-platform nvidia-smi CUDA version parsing & PyTorch wheel selection (Linux x64/arm64 + Windows x64).
    expect(parseNvidiaSmiCudaVersion('| NVIDIA-SMI 570.12  Driver Version: 570.12  CUDA Version: 12.8 |')).toEqual({
      major: 12,
      minor: 8,
    });
    expect(parseNvidiaSmiCudaVersion('| NVIDIA-SMI 580.178.04  Driver Version: 580.178.04  CUDA Version: 13.0 |')).toEqual({
      major: 13,
      minor: 0,
    });
    expect(parseNvidiaSmiCudaVersion('| NVIDIA-SMI 470.00  CUDA Version: 11.4 |')).toBeUndefined();
    expect(resolveCudaWheelTag(13, 0)).toBe('cu130');
    expect(resolveCudaWheelTag(12, 8)).toBe('cu128');
    expect(resolveCudaWheelTag(12, 6)).toBe('cu126');
    expect(resolveCudaWheelTag(12, 4)).toBe('cu124');
    expect(resolveCudaWheelTag(12, 1)).toBe('cu121');
    expect(resolveCudaWheelTag(12, 0)).toBeUndefined();
    expect(resolveCudaWheelTag(11, 8)).toBeUndefined();
    // Linux arm64 (e.g. NVIDIA GB10 / DGX Spark, Grace, Jetson): PyTorch publishes official aarch64 CUDA wheels from cu126+.
    expect(resolveCudaWheelTag(13, 0, 'arm64', 'linux')).toBe('cu130');
    expect(resolveCudaWheelTag(12, 8, 'arm64', 'linux')).toBe('cu128');
    expect(resolveCudaWheelTag(12, 6, 'arm64', 'linux')).toBe('cu126');
    expect(resolveCudaWheelTag(12, 4, 'arm64', 'linux')).toBeUndefined();
    expect(resolveCudaWheelTag(12, 1, 'arm64', 'linux')).toBeUndefined();
    // Windows arm64 & macOS never resolve a CUDA wheel tag.
    expect(resolveCudaWheelTag(13, 0, 'arm64', 'win32')).toBeUndefined();
    expect(resolveCudaWheelTag(13, 0, 'arm64', 'darwin')).toBeUndefined();

    // Unified-memory nvidia-smi output detection (NVIDIA GB10 / DGX Spark reports `[N/A], [N/A]`) and primary GPU (`cuda:0`) bounds.
    expect(isNvidiaUnifiedMemoryOutput('[N/A], [N/A]\n')).toBe(true);
    expect(isNvidiaUnifiedMemoryOutput('N/A, N/A\n')).toBe(true);
    expect(isNvidiaUnifiedMemoryOutput('[Not Supported], [Not Supported]\n')).toBe(true);
    expect(isNvidiaUnifiedMemoryOutput('Not Supported, Not Supported\n')).toBe(true);
    // Multi-GPU where cuda:0 is unified `[N/A]` and cuda:1 is discrete must inspect cuda:0 only.
    expect(parseNvidiaPrimaryGpuMemory('[N/A], [N/A]\n16384, 12288\n')).toBeUndefined();
    expect(isNvidiaUnifiedMemoryOutput('[N/A], [N/A]\n16384, 12288\n')).toBe(true);
    // Empty second column must not coerce to 0 MiB free.
    expect(parseNvidiaPrimaryGpuMemory('16384, \n')).toBeUndefined();
    expect(isNvidiaUnifiedMemoryOutput('16384, 12288\n')).toBe(false);
    expect(isNvidiaUnifiedMemoryOutput('[N/A, N/A]\n')).toBe(false);
    expect(isNvidiaUnifiedMemoryOutput('')).toBe(false);
    expect(isNvidiaUnifiedMemoryOutput('error message\n')).toBe(false);

    // Linux arm64 NVIDIA GB10 / DGX Spark (CUDA 13.0, unified memory): selects qwen-cuda, installs cu130 wheels
    // (including fallback when cudaWheelTag is omitted), resolves snapshot locally in offline probe/worker,
    // computes unified memory fit, and refuses install if unified memory is insufficient.
    const armCudaRoot = join(root, 'tts-linux-arm64-cuda');
    const armCudaPython = join(armCudaRoot, 'cuda', 'venv', 'bin', 'python');
    let armTorchIndexArg: string | undefined;
    let armProbeScript: string | undefined;
    const armCudaTts = new TtsService(settings, {
      dir: armCudaRoot,
      platform: 'linux',
      arch: 'arm64',
      pythonBin: '/usr/bin/python3',
      uvBin: '/home/user/.local/bin/uv',
      hardware: {
        platform: 'linux-arm64',
        gpu: 'cuda',
        gpuLabel: 'NVIDIA CUDA (13.x)',
        cudaMajor: 13,
        recommendedBackend: 'qwen-cuda',
      },
      probeMemory: () => ({
        totalRamBytes: 121 * 1024 ** 3,
        availableRamBytes: 109 * 1024 ** 3,
        unifiedMemory: true,
      }),
      run: async (opts) => {
        if (opts.bin === '/home/user/.local/bin/uv' && opts.args[0] === 'venv') {
          mkdirSync(join(armCudaRoot, 'cuda', 'venv', 'bin'), { recursive: true });
          writeFileSync(armCudaPython, '#!/bin/sh\n', { mode: 0o755 });
        }
        if (opts.bin === '/home/user/.local/bin/uv' && opts.args[0] === 'pip') {
          const idx = opts.args.indexOf('--index-url');
          if (idx >= 0) armTorchIndexArg = opts.args[idx + 1];
        }
        if (opts.bin === armCudaPython && !opts.keepStdinOpen && opts.args.includes('-c')) {
          const script = opts.args[opts.args.indexOf('-c') + 1] ?? '';
          if (script.includes('Qwen3TTSModel')) armProbeScript = script;
        }
        return {
          code: 0,
          signal: null,
          stdout: 'ok\n',
          stdoutBytes: Buffer.from('ok\n'),
          stdoutTruncated: false,
          stdoutSize: 3,
          stderr: '',
          aborted: false,
          timedOut: false,
        };
      },
    });
    armCudaTts.update({ mode: 'local', localBackend: 'auto' });
    const armSt = armCudaTts.status();
    expect(armSt.local.activeBackend).toBe('qwen-cuda');
    expect(armSt.local.hardware.unifiedMemory).toBe(true);
    expect(armSt.local.hardware.gpuMemoryTotalBytes).toBe(121 * 1024 ** 3);
    expect(armSt.local.hardware.gpuMemoryAvailableBytes).toBeGreaterThan(80 * 1024 ** 3);
    const armBackend = armSt.local.backends.find((b) => b.id === 'qwen-cuda');
    expect(armBackend?.supported).toBe(true);
    expect(armBackend?.recommended).toBe(true);
    expect(armBackend?.fit).toBe('fits');
    armCudaTts.install('kokoro-v1.1', 'qwen-cuda');
    await vi.waitFor(() => expect(armCudaTts.status().local.job?.state).toBe('success'));
    expect(armTorchIndexArg).toBe('https://download.pytorch.org/whl/cu130');
    // Both offline CUDA probe and resident worker must resolve the pinned snapshot locally via
    // snapshot_download(..., local_files_only=True) before Qwen3TTSModel.from_pretrained()
    // (qwen-tts==0.1.1 drops `revision` when loading speech_tokenizer/config.json).
    expect(armProbeScript).toContain('snapshot_download(sys.argv[1], revision=(sys.argv[2] or None), local_files_only=True)');
    expect(armProbeScript).toContain('Qwen3TTSModel.from_pretrained(snap,');
    expect(CUDA_TTS_WORKER_SCRIPT).toContain('snapshot_download(model_id, revision=rev, local_files_only=True)');
    expect(CUDA_TTS_WORKER_SCRIPT).toContain('Qwen3TTSModel.from_pretrained(model_path, **kwargs)');
    armCudaTts.shutdown();

    // Linux arm64 unified memory insufficient (< 3.5 GiB available): downgrades recommendation to CPU and refuses install.
    const armLowMemTts = new TtsService(settings, {
      dir: join(root, 'tts-linux-arm64-low-mem'),
      platform: 'linux',
      arch: 'arm64',
      pythonBin: '/usr/bin/python3',
      hardware: {
        platform: 'linux-arm64',
        gpu: 'cuda',
        gpuLabel: 'NVIDIA CUDA (13.x)',
        cudaMajor: 13,
        cudaWheelTag: 'cu130',
        recommendedBackend: 'qwen-cuda',
      },
      probeMemory: () => ({
        totalRamBytes: 8 * 1024 ** 3,
        availableRamBytes: 2 * 1024 ** 3,
        unifiedMemory: true,
      }),
    });
    const armLowSt = armLowMemTts.status();
    const armLowInfo = armLowSt.local.backends.find((b) => b.id === 'qwen-cuda');
    expect(armLowSt.local.hardware.unifiedMemory).toBe(true);
    expect(armLowInfo?.fit).toBe('insufficient');
    expect(armLowInfo?.recommended).toBe(false);
    expect(armLowSt.local.hardware.recommendedBackend).toBe('sherpa-cpu');
    expect(() => armLowMemTts.install('kokoro-v1.1', 'qwen-cuda')).toThrow(/memory|記憶體/i);
    armLowMemTts.shutdown();

    // Linux arm64 with discrete GPU VRAM reported uses discrete VRAM (not unified RAM, even if base hardware hinted unifiedMemory).
    const armDiscreteTts = new TtsService(settings, {
      dir: join(root, 'tts-linux-arm64-discrete'),
      platform: 'linux',
      arch: 'arm64',
      pythonBin: '/usr/bin/python3',
      hardware: {
        platform: 'linux-arm64',
        gpu: 'cuda',
        gpuLabel: 'NVIDIA CUDA (12.x)',
        cudaMajor: 12,
        cudaWheelTag: 'cu128',
        unifiedMemory: true,
        recommendedBackend: 'qwen-cuda',
      },
      probeMemory: () => ({
        totalRamBytes: 128 * 1024 ** 3,
        availableRamBytes: 100 * 1024 ** 3,
        unifiedMemory: false,
        gpuVramTotalBytes: 24 * 1024 ** 3,
        gpuVramFreeBytes: 20 * 1024 ** 3,
      }),
    });
    const armDiscreteSt = armDiscreteTts.status();
    expect(armDiscreteSt.local.hardware.unifiedMemory).toBeUndefined();
    expect(armDiscreteSt.local.hardware.gpuMemoryTotalBytes).toBe(24 * 1024 ** 3);
    expect(armDiscreteSt.local.hardware.gpuMemoryAvailableBytes).toBe(20 * 1024 ** 3);
    armDiscreteTts.shutdown();

    // Linux x64 with unavailable VRAM never falls back to host RAM or leaks unifiedMemory: true (stays unknown).
    const x64UnknownVramTts = new TtsService(settings, {
      dir: join(root, 'tts-linux-x64-unknown-vram'),
      platform: 'linux',
      arch: 'x64',
      pythonBin: '/usr/bin/python3',
      hardware: {
        platform: 'linux-x64',
        gpu: 'cuda',
        gpuLabel: 'NVIDIA CUDA (12.x)',
        cudaMajor: 12,
        cudaWheelTag: 'cu128',
        unifiedMemory: true,
        recommendedBackend: 'qwen-cuda',
      },
      probeMemory: () => ({
        totalRamBytes: 64 * 1024 ** 3,
        availableRamBytes: 50 * 1024 ** 3,
        unifiedMemory: true,
      }),
    });
    const x64UnknownSt = x64UnknownVramTts.status();
    expect(x64UnknownSt.local.hardware.unifiedMemory).toBeUndefined();
    expect(x64UnknownSt.local.hardware.gpuMemoryAvailableBytes).toBeUndefined();
    expect(x64UnknownSt.local.backends.find((b) => b.id === 'qwen-cuda')?.fit).toBe('unknown');
    x64UnknownVramTts.shutdown();

    // Windows x64 NVIDIA CUDA GPU: supported when Python/uv is present, uses Scripts/python.exe, refuses when Python missing.
    const winCudaTts = new TtsService(settings, {
      dir: join(root, 'tts-win-cuda'),
      platform: 'win32',
      arch: 'x64',
      pythonBin: 'C:\\Python312\\python.exe',
      uvBin: null,
      hardware: {
        platform: 'win32-x64',
        gpu: 'cuda',
        gpuLabel: 'NVIDIA CUDA (12.x)',
        cudaMajor: 12,
        cudaWheelTag: 'cu128',
        recommendedBackend: 'qwen-cuda',
      },
    });
    winCudaTts.update({ mode: 'local', localBackend: 'auto' });
    const winSt = winCudaTts.status();
    expect(winSt.local.activeBackend).toBe('qwen-cuda');
    const winBackend = winSt.local.backends.find((b) => b.id === 'qwen-cuda');
    expect(winBackend?.supported).toBe(true);
    expect(winBackend?.downloadSize).toBe(TTS_CUDA_ESTIMATED_BYTES);
    winCudaTts.shutdown();

    const cudaNoPythonTts = new TtsService(settings, {
      dir: join(root, 'tts-cuda-no-python'),
      platform: 'linux',
      arch: 'x64',
      pythonBin: null,
      uvBin: null,
      hardware: {
        platform: 'linux-x64',
        gpu: 'cuda',
        gpuLabel: 'NVIDIA CUDA (12.x)',
        cudaMajor: 12,
        cudaWheelTag: 'cu128',
        recommendedBackend: 'sherpa-cpu',
      },
    });
    cudaNoPythonTts.update({ mode: 'local', localBackend: 'auto' });
    const noPyStatus = cudaNoPythonTts.status();
    expect(noPyStatus.local.activeBackend).toBe('sherpa-cpu');
    const noPyCuda = noPyStatus.local.backends.find((b) => b.id === 'qwen-cuda');
    expect(noPyCuda?.supported).toBe(false);
    expect(noPyCuda?.problem).toMatch(/Python 3|uv/i);
    expect(() => cudaNoPythonTts.install('kokoro-v1.1', 'qwen-cuda')).toThrow(/Python 3|uv/i);
    cudaNoPythonTts.shutdown();

    // 6. GPU/RAM memory-fit detection (mirrors Ollama's fits / tight / insufficient badges & preflight gate).
    expect(parseNvidiaPrimaryGpuMemory('16384, 12288\n8192, 4096\n')).toEqual({
      totalBytes: 16384 * 1024 * 1024,
      freeBytes: 12288 * 1024 * 1024,
    });
    expect(parseNvidiaPrimaryGpuMemory('not valid\n')).toBeUndefined();

    const gib = 1024 ** 3;
    // NVIDIA GPU with 12 GB free VRAM -> fits; 4 GB free VRAM (3.5 / 4 = 87.5% > 85%) -> tight; 2 GB free VRAM -> insufficient.
    const cudaFitsTts = new TtsService(settings, {
      dir: join(root, 'tts-cuda-mem-fits'),
      platform: 'linux',
      arch: 'x64',
      pythonBin: '/usr/bin/python3',
      hardware: {
        platform: 'linux-x64',
        gpu: 'cuda',
        gpuLabel: 'NVIDIA CUDA (12.x)',
        cudaMajor: 12,
        cudaWheelTag: 'cu128',
        recommendedBackend: 'qwen-cuda',
      },
      probeMemory: () => ({
        totalRamBytes: 32 * gib,
        availableRamBytes: 24 * gib,
        unifiedMemory: false,
        gpuVramTotalBytes: 16 * gib,
        gpuVramFreeBytes: 12 * gib,
      }),
    });
    const cudaFitsSt = cudaFitsTts.status();
    const cudaFitsInfo = cudaFitsSt.local.backends.find((b) => b.id === 'qwen-cuda');
    expect(cudaFitsInfo?.fit).toBe('fits');
    expect(cudaFitsInfo?.requiredMemoryBytes).toBe(TTS_CUDA_REQUIRED_MEMORY_BYTES);
    expect(cudaFitsInfo?.availableMemoryBytes).toBe(12 * gib);
    expect(cudaFitsSt.local.hardware.gpuMemoryTotalBytes).toBe(16 * gib);
    expect(cudaFitsSt.local.hardware.gpuMemoryAvailableBytes).toBe(12 * gib);
    expect(cudaFitsSt.local.models.every((m) => m.fit === 'fits')).toBe(true);
    cudaFitsTts.shutdown();

    const cudaTightTts = new TtsService(settings, {
      dir: join(root, 'tts-cuda-mem-tight'),
      platform: 'linux',
      arch: 'x64',
      pythonBin: '/usr/bin/python3',
      hardware: {
        platform: 'linux-x64',
        gpu: 'cuda',
        gpuLabel: 'NVIDIA CUDA (12.x)',
        cudaMajor: 12,
        cudaWheelTag: 'cu128',
        recommendedBackend: 'qwen-cuda',
      },
      probeMemory: () => ({
        totalRamBytes: 16 * gib,
        availableRamBytes: 10 * gib,
        unifiedMemory: false,
        gpuVramTotalBytes: 6 * gib,
        gpuVramFreeBytes: 4 * gib,
      }),
    });
    expect(cudaTightTts.status().local.backends.find((b) => b.id === 'qwen-cuda')?.fit).toBe('tight');
    cudaTightTts.shutdown();

    const cudaLowTts = new TtsService(settings, {
      dir: join(root, 'tts-cuda-mem-low'),
      platform: 'linux',
      arch: 'x64',
      pythonBin: '/usr/bin/python3',
      hardware: {
        platform: 'linux-x64',
        gpu: 'cuda',
        gpuLabel: 'NVIDIA CUDA (12.x)',
        cudaMajor: 12,
        cudaWheelTag: 'cu128',
        recommendedBackend: 'qwen-cuda',
      },
      probeMemory: () => ({
        totalRamBytes: 16 * gib,
        availableRamBytes: 10 * gib,
        unifiedMemory: false,
        gpuVramTotalBytes: 4 * gib,
        gpuVramFreeBytes: 2 * gib,
      }),
    });
    const cudaLowSt = cudaLowTts.status();
    const cudaLowInfo = cudaLowSt.local.backends.find((b) => b.id === 'qwen-cuda');
    expect(cudaLowInfo?.fit).toBe('insufficient');
    expect(cudaLowInfo?.recommended).toBe(false);
    expect(cudaLowSt.local.hardware.recommendedBackend).toBe('sherpa-cpu');
    expect(() => cudaLowTts.install('kokoro-v1.1', 'qwen-cuda')).toThrow(/memory|記憶體/i);
    cudaLowTts.shutdown();

    // Apple Silicon unified memory: 8 GB Mac with only 3 GB free (< 2.8 GB after OS headroom) -> insufficient; 24 GB Mac -> fits.
    const mlxLowTts = new TtsService(settings, {
      dir: join(root, 'tts-mlx-mem-low'),
      platform: 'darwin',
      arch: 'arm64',
      pythonBin: '/usr/bin/python3',
      probeMemory: () => ({
        totalRamBytes: 8 * gib,
        availableRamBytes: 3 * gib,
        unifiedMemory: true,
      }),
    });
    const mlxLowSt = mlxLowTts.status();
    const mlxLowInfo = mlxLowSt.local.backends.find((b) => b.id === 'mlx-metal');
    expect(mlxLowInfo?.fit).toBe('insufficient');
    expect(mlxLowInfo?.requiredMemoryBytes).toBe(TTS_MLX_REQUIRED_MEMORY_BYTES);
    expect(mlxLowSt.local.hardware.recommendedBackend).toBe('sherpa-cpu');
    expect(() => mlxLowTts.install('kokoro-v1.1', 'mlx-metal')).toThrow(/memory|記憶體/i);
    mlxLowTts.shutdown();
  });

  it('supports Qwen3-TTS 0.6B-Base zero-shot multilingual Taiwanese voice cloning and custom reference audio', async () => {
    const gib = 1024 ** 3;
    const baseDir = join(root, 'tts-qwen-base');
    const mlxPython = join(baseDir, 'mlx', 'venv', 'bin', 'python');
    const seenPayloads: Array<Record<string, unknown>> = [];
    const seenPrefetches: string[] = [];

    const tts = new TtsService(settings, {
      dir: baseDir,
      platform: 'darwin',
      arch: 'arm64',
      pythonBin: '/usr/bin/python3',
      uvBin: null,
      probeMemory: () => ({
        totalRamBytes: 24 * gib,
        availableRamBytes: 18 * gib,
        unifiedMemory: true,
      }),
      run: async (opts: SpawnOptions): Promise<SpawnResult> => {
        if (opts.args[0] === '-m' && opts.args[1] === 'venv') {
          mkdirSync(join(baseDir, 'mlx', 'venv', 'bin'), { recursive: true });
          writeFileSync(mlxPython, '#!/bin/sh\n', { mode: 0o755 });
        } else if (opts.bin === mlxPython && opts.args.includes('-c')) {
          const cIdx = opts.args.indexOf('-c');
          const repoId = opts.args[cIdx + 2];
          if (repoId && repoId.includes('/')) {
            seenPrefetches.push(repoId);
            mkdirSync(join(baseDir, 'mlx', 'cache', 'hub', `models--${repoId.replaceAll('/', '--')}`), { recursive: true });
          }
        }
        if (opts.bin === mlxPython && opts.keepStdinOpen) {
          return await new Promise<SpawnResult>((resolve) => {
            const stdin = new PassThrough();
            let settled = false;
            const finish = (code: number | null, aborted = false) => {
              if (settled) return;
              settled = true;
              resolve({
                code,
                signal: null,
                stdout: '',
                stdoutBytes: Buffer.alloc(0),
                stdoutTruncated: false,
                stdoutSize: 0,
                stderr: '',
                timedOut: false,
                aborted,
              });
            };
            const fakeChild = Object.assign(new EventEmitter(), {
              stdin,
              kill: () => {
                finish(null, true);
                return true;
              },
            }) as unknown as ChildProcess;
            opts.signal?.addEventListener('abort', () => finish(null, true), { once: true });
            opts.onSpawn?.(fakeChild);
            let buf = '';
            stdin.on('data', (chunk: Buffer) => {
              buf += chunk.toString('utf8');
              const lines = buf.split('\n');
              buf = lines.pop() ?? '';
              for (const line of lines) {
                if (!line.trim()) continue;
                const req = JSON.parse(line) as Record<string, unknown>;
                if (req.op === 'quit') finish(0);
                else if (req.op === 'init') {
                  opts.onLine?.(JSON.stringify({ ok: true, ready: true }));
                } else if (req.op === 'speak') {
                  seenPayloads.push(req);
                  if (typeof req.out === 'string') {
                    writeFileSync(req.out, Buffer.from(`RIFF${String(seenPayloads.length).padStart(4, '0')}WAVEfmt `));
                  }
                  opts.onLine?.(JSON.stringify({ ok: true, id: req.id, samples: 2400, sampleRate: 24000 }));
                }
              }
            });
          });
        }
        return {
          code: 0,
          signal: null,
          stdout: 'ok\n',
          stdoutBytes: Buffer.from('ok\n'),
          stdoutTruncated: false,
          stdoutSize: 3,
          stderr: '',
          timedOut: false,
          aborted: false,
        };
      },
    });

    const hub = new Hub();
    const providers = new ProviderService(settings);
    const orchestrator = new Orchestrator(store, hub, settings);
    const app = createApp({ auth: null, store, settings, hub, orchestrator, providers, tts });
    const HOST = { Host: 'localhost:8787', 'Content-Type': 'application/json' };

    // Initial status exposes Qwen3-TTS-12Hz-0.6B-Base plus bundled Taiwanese reference voice.
    const init = tts.status();
    expect(init.local.gpuModel).toBe('qwen3-base-0.6b');
    expect(init.local.gpuModels.map((m) => m.id)).toEqual(['qwen3-base-0.6b']);
    expect(init.local.gpuModels[0]?.recommended).toBe(true);
    expect(init.local.gpuModels[0]?.voiceClone).toBe(true);
    expect(init.local.refVoice).toEqual({
      source: 'builtin-tw',
      text: BUILTIN_TW_REF_VOICE_TEXT,
      hasCustomAudio: false,
    });

    // Bundled Taiwanese reference WAV is readable via GET /api/tts/ref-voice/audio.
    const builtinWavRes = await app.request('/api/tts/ref-voice/audio', { headers: { Host: 'localhost:8787' } });
    expect(builtinWavRes.status).toBe(200);
    expect(builtinWavRes.headers.get('content-type')).toBe('audio/wav');
    const builtinBytes = Buffer.from(await builtinWavRes.arrayBuffer());
    expect(builtinBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(builtinBytes.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(builtinBytes.length).toBeGreaterThan(10_000);

    // Install qwen3-base-0.6b (runs engine + model + check).
    tts.update({ mode: 'local', localBackend: 'mlx-metal' });
    const job1 = tts.install('kokoro-v1.1', 'mlx-metal', 'qwen3-base-0.6b');
    expect(job1.local.job?.gpuModel).toBe('qwen3-base-0.6b');
    expect(job1.local.job?.steps).toEqual(['engine', 'model', 'check']);
    await vi.waitFor(() => expect(tts.status().local.job?.state).toBe('success'));
    expect(tts.status().local.gpuModel).toBe('qwen3-base-0.6b');
    expect(tts.status().local.ready).toBe(true);
    expect(seenPrefetches).toContain(QWEN_TTS_BASE_MODEL_ID);
    expect(existsSync(join(baseDir, 'mlx', '.ready'))).toBe(true);
    expect(tts.status().local.gpuModels.find((m) => m.id === 'qwen3-base-0.6b')?.downloaded).toBe(true);

    // Wait for warmup, then speak with built-in Taiwanese reference audio.
    await vi.waitFor(() => expect(tts.status().local.warmup.state).toBe('ready'));
    seenPayloads.length = 0;
    const sp1 = await tts.speak({ text: '這是台灣口音測試。', speakerKey: 'a1', lang: 'zh-TW' });
    expect(sp1.synthesizedRate).toBe(1);
    expect(seenPayloads.length).toBe(1);
    expect(String(seenPayloads[0]?.refAudio)).toMatch(/tts-ref-tw-female\.wav$/);
    expect(seenPayloads[0]?.refText).toBe(BUILTIN_TW_REF_VOICE_TEXT);

    // Reject invalid reference voice uploads (non-WAV header or missing transcript).
    const badWav = await app.request('/api/tts/ref-voice', {
      method: 'POST',
      headers: HOST,
      body: JSON.stringify({ audioBase64: Buffer.alloc(2048, 0x41).toString('base64'), text: '測試' }),
    });
    expect(badWav.status).toBe(400);
    const validWav = Buffer.alloc(2048);
    validWav.write('RIFF', 0, 'ascii');
    validWav.writeUInt32LE(2040, 4);
    validWav.write('WAVE', 8, 'ascii');
    const missingText = await app.request('/api/tts/ref-voice', {
      method: 'POST',
      headers: HOST,
      body: JSON.stringify({ audioBase64: validWav.toString('base64'), text: '   ' }),
    });
    expect(missingText.status).toBe(400);

    // Upload valid custom Taiwanese WAV + transcript -> invalidates cache and passes custom refAudio to worker.
    const customText = '今天台北的天氣很舒服，我們一起確認專案進度。';
    const okUpload = await app.request('/api/tts/ref-voice', {
      method: 'POST',
      headers: HOST,
      body: JSON.stringify({ audioBase64: validWav.toString('base64'), text: customText }),
    });
    expect(okUpload.status).toBe(200);
    const upSt = (await okUpload.json()) as ReturnType<TtsService['status']>;
    expect(upSt.local.refVoice).toEqual({
      source: 'custom',
      text: customText,
      hasCustomAudio: true,
      customBytes: 2048,
    });

    const sp2 = await tts.speak({ text: '這是台灣口音測試。', speakerKey: 'a1', lang: 'zh-TW' });
    expect(sp2.cached).toBe(false);
    expect(String(seenPayloads.at(-1)?.refAudio)).toMatch(/ref-voice[\\/]custom\.wav$/);
    expect(seenPayloads.at(-1)?.refText).toBe(customText);

    // Reset reverts cleanly to built-in Taiwanese voice.
    const resetRes = await app.request('/api/tts/ref-voice', { method: 'DELETE', headers: HOST });
    expect(resetRes.status).toBe(200);
    expect(tts.status().local.refVoice.source).toBe('builtin-tw');

    // Deleting qwen3-base-0.6b via HTTP removes its marker and HF cache folder, and reinstalling reuses existing venv.
    expect(QWEN_TTS_BASE_MODEL_REVISION.length).toBe(40);
    const delRes = await app.request('/api/tts/gpu-models/qwen3-base-0.6b', {
      method: 'DELETE',
      headers: HOST,
    });
    expect(delRes.status).toBe(200);
    const afterDel = (await delRes.json()) as ReturnType<TtsService['status']>;
    expect(afterDel.local.gpuModel).toBe('qwen3-base-0.6b');
    expect(afterDel.local.gpuModels.find((m) => m.id === 'qwen3-base-0.6b')?.downloaded).toBe(false);
    expect(existsSync(join(baseDir, 'mlx', '.ready'))).toBe(false);
    expect(existsSync(join(baseDir, 'mlx', 'cache', 'hub', `models--${QWEN_TTS_BASE_MODEL_ID.replaceAll('/', '--')}`))).toBe(false);

    const job2 = tts.install('kokoro-v1.1', 'mlx-metal', 'qwen3-base-0.6b');
    expect(job2.local.job?.steps).toEqual(['model', 'check']);
    await vi.waitFor(() => expect(tts.status().local.job?.state).toBe('success'));
    expect(tts.status().local.ready).toBe(true);
    expect(seenPrefetches).toContain(MLX_QWEN_MODEL_ID);

    tts.shutdown();
  });
});
