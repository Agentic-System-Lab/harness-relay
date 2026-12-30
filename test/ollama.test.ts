import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BACKEND_LIMITS, OLLAMA_ENDPOINT_ID } from '../src/shared/types';
import {
  computeEffectiveMemoryBudget,
  estimateMemoryFromModelName,
  estimateRuntimeMemoryBytes,
  evaluateMemoryFit,
  formatMemoryBytes,
  mergeConnectedOllamaModels,
  ollamaDisconnectAllowed,
  ollamaInstallGate,
  ollamaMayCommitConnect,
  ollamaMayPublishInstall,
  ollamaMayWarmup,
  ollamaPrepareGate,
  ollamaUninstallGate,
  removeConnectedOllamaModel,
  sameOllamaModel,
  validOllamaModelName,
} from '../src/shared/ollama';
import {
  OLLAMA_ASSETS,
  OLLAMA_RELEASE_TAG,
  OllamaManager,
  isStrictlyInsideDir,
  loopbackOllamaUrl,
  parseLinuxMemAvailable,
  parseMacVmStat,
  parseNvidiaMemory,
  parseOllamaShowContext,
  selectOllamaAsset,
  selectOllamaAssets,
} from '../src/server/ollama';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

const dirs: string[] = [];
function tempDir(prefix = 'relay-ollama-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function waitForIdle(mgr: OllamaManager, settings: SettingsStore, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const s = await mgr.status(settings);
    if (s.operation.op === 'idle') return s;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('Timed out waiting for OllamaManager to become idle');
}

describe('shared/ollama pure helpers', () => {
  it('validates model names and normalizes :latest equivalence', () => {
    expect(validOllamaModelName('qwen3:8b')).toBe(true);
    expect(validOllamaModelName('hf.co/org/model:Q4_K_M')).toBe(true);
    expect(validOllamaModelName('llama3.1')).toBe(true);
    expect(validOllamaModelName('')).toBe(false);
    expect(validOllamaModelName('   ')).toBe(false);
    expect(validOllamaModelName('bad model')).toBe(false);
    expect(validOllamaModelName('../escape')).toBe(false);
    expect(validOllamaModelName('/abs')).toBe(false);
    expect(validOllamaModelName('trailing:')).toBe(false);

    expect(sameOllamaModel('llama3', 'llama3:latest')).toBe(true);
    expect(sameOllamaModel('qwen3:8b', 'qwen3:8b')).toBe(true);
    expect(sameOllamaModel('qwen3:8b', 'qwen3:14b')).toBe(false);
  });

  it('estimates runtime memory from disk size and model names', () => {
    expect(estimateRuntimeMemoryBytes(4 * GIB)).toBe(5 * GIB + 512 * MIB);
    expect(estimateRuntimeMemoryBytes(0)).toBe(0);
    // Preset match
    expect(estimateMemoryFromModelName('qwen3:8b')).toBe(Math.round(7.2 * GIB));
    // Custom param suffix heuristic
    const est70b = estimateMemoryFromModelName('llama3.3:70b')!;
    expect(est70b).toBeGreaterThan(50 * GIB);
    const estFp16 = estimateMemoryFromModelName('my-model:8b-fp16')!;
    const estQ4 = estimateMemoryFromModelName('my-model:8b-q4_K_M')!;
    expect(estFp16).toBeGreaterThan(estQ4 * 2);
    // Unrecognized tag without parameter size returns undefined (enforced mid-pull & post-pull)
    expect(estimateMemoryFromModelName('custom-mystery-model')).toBeUndefined();
  });

  it('computes effective memory budget for Apple Silicon, discrete GPU, and CPU hosts', () => {
    // Apple Silicon 32 GiB unified, 28 GiB available -> capped by 75% Metal limit (24 GiB)
    const macBudget = computeEffectiveMemoryBudget({
      totalRamBytes: 32 * GIB,
      availableRamBytes: 30 * GIB,
      unifiedMemory: true,
    });
    expect(macBudget).toBe(24 * GIB);

    // Apple Silicon 16 GiB under heavy load (6 GiB available, 0 evictable) -> 6 - 2.4 = 3.6 GiB
    const macTight = computeEffectiveMemoryBudget({
      totalRamBytes: 16 * GIB,
      availableRamBytes: 6 * GIB,
      unifiedMemory: true,
    });
    expect(macTight).toBeCloseTo(3.6 * GIB, -6);

    // Evictable Ollama models add back to available budget (capped by ceiling)
    const macEvict = computeEffectiveMemoryBudget({
      totalRamBytes: 16 * GIB,
      availableRamBytes: 6 * GIB,
      unifiedMemory: true,
      evictableOllamaBytes: 6 * GIB,
    });
    expect(macEvict).toBeGreaterThan(macTight);

    // Discrete NVIDIA GPU (16 GiB VRAM free + 32 GiB RAM with 20 GiB available)
    const gpuBudget = computeEffectiveMemoryBudget({
      totalRamBytes: 32 * GIB,
      availableRamBytes: 20 * GIB,
      unifiedMemory: false,
      gpuVramTotalBytes: 16 * GIB,
      gpuVramFreeBytes: 14 * GIB,
    });
    expect(gpuBudget).toBeGreaterThan(25 * GIB);

    // CPU-only 8 GiB RAM, 4 GiB available -> minus 1.5 GiB OS headroom = 2.5 GiB
    const cpuBudget = computeEffectiveMemoryBudget({
      totalRamBytes: 8 * GIB,
      availableRamBytes: 4 * GIB,
      unifiedMemory: false,
    });
    expect(cpuBudget).toBe(2.5 * GIB);
  });

  it('evaluates memory fit categories accurately', () => {
    expect(evaluateMemoryFit(4 * GIB, 16 * GIB)).toBe('fits');
    expect(evaluateMemoryFit(14.5 * GIB, 16 * GIB)).toBe('tight');
    expect(evaluateMemoryFit(17 * GIB, 16 * GIB)).toBe('insufficient');
    expect(evaluateMemoryFit(undefined, 16 * GIB)).toBe('unknown');
    expect(evaluateMemoryFit(4 * GIB, 0)).toBe('insufficient');
  });

  it('merges and removes connected Ollama models without duplicates', () => {
    const a = mergeConnectedOllamaModels([], 'qwen3:8b');
    expect(a).toEqual(['qwen3:8b']);
    const b = mergeConnectedOllamaModels(a, 'gemma4:e4b');
    expect(b).toEqual(['qwen3:8b', 'gemma4:e4b']);
    expect(mergeConnectedOllamaModels(b, 'qwen3:8b')).toEqual(['qwen3:8b', 'gemma4:e4b']);
    expect(removeConnectedOllamaModel(b, 'qwen3:8b')).toEqual(['gemma4:e4b']);
    expect(removeConnectedOllamaModel(['llama3:latest'], 'llama3')).toEqual([]);
    expect(formatMemoryBytes(2.5 * GIB)).toBe('2.5 GB');
    expect(formatMemoryBytes(512 * MIB)).toBe('512 MB');
  });

  it('enforces all pure gate functions', () => {
    expect(
      ollamaPrepareGate({ op: 'preparing', runtimeReady: true, modelNameValid: true, atModelLimit: false, memorySufficient: true }),
    ).toBe('refused-busy');
    expect(ollamaPrepareGate({ op: 'idle', runtimeReady: false, modelNameValid: true, atModelLimit: false, memorySufficient: true })).toBe(
      'refused-no-runtime',
    );
    expect(ollamaPrepareGate({ op: 'idle', runtimeReady: true, modelNameValid: false, atModelLimit: false, memorySufficient: true })).toBe(
      'refused-invalid-model',
    );
    expect(ollamaPrepareGate({ op: 'idle', runtimeReady: true, modelNameValid: true, atModelLimit: true, memorySufficient: true })).toBe(
      'refused-model-limit',
    );
    expect(ollamaPrepareGate({ op: 'idle', runtimeReady: true, modelNameValid: true, atModelLimit: false, memorySufficient: false })).toBe(
      'refused-insufficient-memory',
    );
    expect(ollamaPrepareGate({ op: 'idle', runtimeReady: true, modelNameValid: true, atModelLimit: false, memorySufficient: true })).toBe(
      'allowed',
    );
    expect(ollamaMayWarmup(true, true, true)).toBe(true);
    expect(ollamaMayWarmup(true, false, true)).toBe(false);
    expect(ollamaMayCommitConnect(true, true, true, true)).toBe(true);
    expect(ollamaMayCommitConnect(true, true, false, true)).toBe(false);
    expect(ollamaInstallGate('idle', false, true)).toBe('refused-not-user');
    expect(ollamaInstallGate('preparing', true, true)).toBe('refused-busy');
    expect(ollamaMayPublishInstall(false, true, true)).toBe(false);
    expect(ollamaUninstallGate('idle', false, true)).toBe('refused-system');
    expect(ollamaUninstallGate('idle', true, false)).toBe('refused-outside-data');
    expect(ollamaDisconnectAllowed('preparing', 'qwen3:8b', 'qwen3:8b')).toBe(false);
    expect(ollamaDisconnectAllowed('preparing', 'qwen3:8b', 'gemma4:e4b')).toBe(true);
  });
});

describe('server/ollama parsers & path safety', () => {
  it('selects the verified Ollama 0.40.26 Linux archive for Settings', () => {
    expect(selectOllamaAsset('linux', 'x64')).toMatchObject({
      url: 'https://github.com/ollama/ollama/releases/download/v0.40.26/ollama-linux-amd64.tar.zst',
      size: 1_757_318_934,
      sha256: 'af4d3fd9162092b20626fcf1c28903d45fffe4b32a58a10343121467122a802d',
    });
  });

  it('parses macOS vm_stat, Linux /proc/meminfo, nvidia-smi, and /api/show context', () => {
    const vmStat = [
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
      'Pages free:                               100000.',
      'Pages active:                             300000.',
      'Pages inactive:                           200000.',
      'Pages speculative:                         10000.',
      'Pages purgeable:                           40000.',
    ].join('\n');
    expect(parseMacVmStat(vmStat)).toBe(350_000 * 16384);

    const meminfo = 'MemTotal:       32768000 kB\nMemFree:         1000000 kB\nMemAvailable:   20480000 kB\n';
    expect(parseLinuxMemAvailable(meminfo)).toBe(20_480_000 * 1024);

    expect(parseNvidiaMemory('16384, 14000\n')).toEqual({
      totalBytes: 16384 * MIB,
      freeBytes: 14000 * MIB,
    });

    expect(parseOllamaShowContext({ parameters: 'temperature 0.7\nnum_ctx 16384\n' })).toBe(16384);
    expect(parseOllamaShowContext({ model_info: { 'qwen3.context_length': 40960 } })).toBe(40960);
    expect(parseOllamaShowContext({})).toBeUndefined();
  });

  it('restricts loopbackOllamaUrl to loopback hosts and checks strict directory containment', () => {
    expect(loopbackOllamaUrl('127.0.0.1:11434')).toBe('http://127.0.0.1:11434');
    expect(loopbackOllamaUrl('http://localhost:11434')).toBe('http://localhost:11434');
    expect(loopbackOllamaUrl('http://10.0.0.5:11434')).toBeUndefined();
    expect(loopbackOllamaUrl('http://user:pass@127.0.0.1:11434')).toBeUndefined();

    const base = tempDir();
    const child = join(base, 'ollama');
    mkdirSync(child);
    expect(isStrictlyInsideDir(base, child)).toBe(true);
    expect(isStrictlyInsideDir(base, base)).toBe(false);
    expect(isStrictlyInsideDir(base, join(base, '..', 'escape'))).toBe(false);
    if (process.platform !== 'win32') {
      const outside = tempDir();
      const link = join(base, 'link-out');
      symlinkSync(outside, link);
      expect(isStrictlyInsideDir(base, link)).toBe(false);
    }
  });

  it('selects pinned SHA-256 Ollama release assets across platforms', () => {
    expect(selectOllamaAsset('darwin', 'arm64')?.filename).toBe('ollama-darwin.tgz');
    expect(selectOllamaAsset('darwin', 'x64')?.filename).toBe('ollama-darwin.tgz');
    expect(selectOllamaAsset('linux', 'x64', false)?.filename).toBe('ollama-linux-amd64.tar.zst');
    expect(selectOllamaAssets('linux', 'x64', true).map((a) => a.filename)).toEqual([
      'ollama-linux-amd64.tar.zst',
      'ollama-linux-amd64-rocm.tar.zst',
    ]);
    expect(selectOllamaAsset('linux', 'arm64')?.filename).toBe('ollama-linux-arm64.tar.zst');
    expect(selectOllamaAsset('win32', 'x64')?.filename).toBe('ollama-windows-amd64.zip');
    expect(selectOllamaAsset('win32', 'arm64')?.filename).toBe('ollama-windows-arm64.zip');
    expect(selectOllamaAsset('freebsd', 'x64')).toBeUndefined();
    for (const [p, a] of [
      ['darwin', 'arm64'],
      ['linux', 'x64'],
      ['linux', 'arm64'],
      ['win32', 'x64'],
      ['win32', 'arm64'],
    ] as const) {
      expect(selectOllamaAsset(p, a)?.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
  });
});

describe('OllamaManager & /api/backends/ollama routes', () => {
  function setupHarness(
    opts: {
      ramGib?: number;
      availGib?: number;
      tags?: { name: string; size: number }[];
      pullEvents?: Record<string, unknown>[];
      warmupOk?: boolean;
      warmupError?: string;
      warmupResponse?: { status: number; body: string };
      warmupGate?: Promise<void>;
      systemRunning?: boolean;
      checksumOk?: boolean;
      probeOk?: boolean;
    } = {},
  ) {
    const dataDir = tempDir();
    const db = openDatabase(join(dataDir, 'relay.db'));
    const settings = new SettingsStore(db);
    const store = new Store(db);
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const orchestrator = new Orchestrator(store, hub, settings);
    const tags = [...(opts.tags ?? [])];
    const calls = { pull: 0, warmup: 0, show: 0 };
    let managedRunning = false;
    const daemonStop = vi.fn(() => {
      managedRunning = false;
    });

    const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/version')) {
        if (opts.systemRunning || managedRunning) {
          return new Response(JSON.stringify({ version: '0.40.24' }), { status: 200 });
        }
        throw new Error('ECONNREFUSED');
      }
      if (url.endsWith('/api/ps')) {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }
      if (url.endsWith('/api/tags')) {
        return new Response(JSON.stringify({ models: tags }), { status: 200 });
      }
      if (url.endsWith('/api/pull')) {
        calls.pull++;
        const reqBody = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
        const events = opts.pullEvents ?? [
          { status: 'downloading', digest: 'sha256:abc', total: 2 * GIB, completed: 1 * GIB },
          { status: 'downloading', digest: 'sha256:abc', total: 2 * GIB, completed: 2 * GIB },
          { status: 'success' },
        ];
        if (reqBody.model && !tags.some((t) => sameOllamaModel(t.name, reqBody.model!))) {
          const blobTotal = events.find((e) => typeof e.total === 'number' && (e.total as number) >= 1_000_000)?.total ?? 2 * GIB;
          tags.push({ name: reqBody.model, size: Number(blobTotal) });
        }
        return new Response(events.map((e) => JSON.stringify(e)).join('\n') + '\n', { status: 200 });
      }
      if (url.endsWith('/api/generate')) {
        calls.warmup++;
        if (opts.warmupGate) await opts.warmupGate;
        if (opts.warmupResponse) {
          return new Response(opts.warmupResponse.body, { status: opts.warmupResponse.status });
        }
        if (opts.warmupOk === false) {
          return new Response(JSON.stringify({ error: opts.warmupError ?? 'out of memory' }), { status: 500 });
        }
        return new Response(JSON.stringify({ done: true, response: 'hi' }), { status: 200 });
      }
      if (url.endsWith('/api/show')) {
        calls.show++;
        return new Response(JSON.stringify({ parameters: 'num_ctx 32768' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const mgr = new OllamaManager(dataDir, {
      platform: 'darwin',
      arch: 'arm64',
      env: { OLLAMA_HOST: 'http://127.0.0.1:11434' },
      fetch: fakeFetch,
      freePort: async () => 19434,
      findSystemBinary: () => undefined,
      probeHostMemory: async () => ({
        totalRamBytes: (opts.ramGib ?? 32) * GIB,
        availableRamBytes: (opts.availGib ?? 28) * GIB,
        unifiedMemory: true,
      }),
      downloadAndVerify: async (_asset, dest, _sig, onProg) => {
        writeFileSync(dest, 'fake-archive');
        onProg(100, 100);
        return opts.checksumOk ?? true;
      },
      extractArchive: async (_archive, _type, destDir) => {
        mkdirSync(destDir, { recursive: true });
        const bin = join(destDir, 'ollama');
        writeFileSync(bin, '#!/bin/sh\necho ollama version is 0.40.24\n');
        chmodSync(bin, 0o755);
      },
      probeBinary: async () => ((opts.probeOk ?? true) ? '0.40.24' : undefined),
      startDaemon: () => {
        managedRunning = true;
        return { stop: daemonStop, stderrTail: () => '' };
      },
      pollIntervalMs: 10,
    });

    const app = createApp({ auth: null, store, settings, hub, orchestrator, providers, ollama: mgr });
    const req = (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { Host: '127.0.0.1:8789', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

    return {
      dataDir,
      db,
      settings,
      providers,
      mgr,
      app,
      req,
      calls,
      daemonStop,
      close: () => {
        mgr.stop();
        db.close();
      },
    };
  }

  it('installs managed Ollama with SHA-256 verification and uninstalls cleanly', async () => {
    const h = setupHarness();
    try {
      const before = await (await h.req('GET', '/api/backends/ollama')).json();
      expect(before.runtime.source).toBe('none');
      expect(before.runtime.managedInstalled).toBe(false);

      const installRes = await h.req('POST', '/api/backends/ollama/install', {});
      expect(installRes.status).toBe(200);
      const afterInstall = await waitForIdle(h.mgr, h.settings);
      expect(afterInstall.operation.error).toBeUndefined();
      expect(afterInstall.runtime.source).toBe('managed');
      expect(afterInstall.runtime.managedInstalled).toBe(true);
      expect(afterInstall.runtime.running).toBe(true);
      expect(existsSync(join(h.dataDir, 'ollama', 'runtime', OLLAMA_RELEASE_TAG, 'ollama'))).toBe(true);

      // Connect a model on the managed daemon, then uninstall -> removes runtime AND managed endpoint.
      const connRes = await h.req('POST', '/api/backends/ollama/models', { model: 'qwen3:4b' });
      expect(connRes.status).toBe(200);
      const afterConn = await waitForIdle(h.mgr, h.settings);
      expect(afterConn.connectedModels.map((m) => m.name)).toEqual(['qwen3:4b']);

      const unRes = await h.req('DELETE', '/api/backends/ollama/install', {});
      expect(unRes.status).toBe(200);
      const unBody = await unRes.json();
      expect(unBody.ollama.runtime.managedInstalled).toBe(false);
      expect(unBody.backends.endpoints.find((e: { id: string }) => e.id === OLLAMA_ENDPOINT_ID)).toBeUndefined();
      expect(existsSync(join(h.dataDir, 'ollama'))).toBe(false);
      expect(h.daemonStop).toHaveBeenCalled();
    } finally {
      h.close();
    }
  });

  it('aborts installation when SHA-256 checksum fails or binary probe fails', async () => {
    const badSha = setupHarness({ checksumOk: false });
    try {
      await badSha.req('POST', '/api/backends/ollama/install', {});
      const done = await waitForIdle(badSha.mgr, badSha.settings);
      expect(done.operation.error).toContain('SHA-256');
      expect(done.runtime.managedInstalled).toBe(false);
    } finally {
      badSha.close();
    }

    const badProbe = setupHarness({ probeOk: false });
    try {
      await badProbe.req('POST', '/api/backends/ollama/install', {});
      const done = await waitForIdle(badProbe.mgr, badProbe.settings);
      expect(done.operation.error).toBeTruthy();
      expect(done.runtime.managedInstalled).toBe(false);
    } finally {
      badProbe.close();
    }
  });

  it('refuses pre-flight insufficient memory without pulling or warming up', async () => {
    const h = setupHarness({ ramGib: 8, availGib: 6, systemRunning: true });
    try {
      // 8 GiB Apple Silicon -> effective budget ~4.5 GiB; qwen3:32b needs ~26 GiB -> 400 immediately
      const res = await h.req('POST', '/api/backends/ollama/models', { model: 'qwen3:32b' });
      expect(res.status).toBe(400);
      expect(h.calls.pull).toBe(0);
      expect(h.calls.warmup).toBe(0);
      expect(h.settings.backends.view().endpoints).toHaveLength(0);
    } finally {
      h.close();
    }
  });

  it('aborts mid-pull when an unrecognized model weight blob exceeds available memory', async () => {
    const h = setupHarness({
      ramGib: 16,
      availGib: 12,
      systemRunning: true,
      pullEvents: [{ status: 'downloading', digest: 'sha256:huge', total: 20 * GIB, completed: 100 * MIB }],
    });
    try {
      const res = await h.req('POST', '/api/backends/ollama/models', { model: 'mystery-huge' });
      expect(res.status).toBe(200);
      const done = await waitForIdle(h.mgr, h.settings);
      expect(done.operation.error).toBeTruthy();
      expect(h.calls.warmup).toBe(0);
      expect(done.connectedModels).toEqual([]);
    } finally {
      h.close();
    }
  });

  it('refuses to connect a model when warm-up fails', async () => {
    const h = setupHarness({
      ramGib: 32,
      availGib: 28,
      systemRunning: true,
      tags: [{ name: 'qwen3:4b', size: 2.5 * GIB }],
      warmupOk: false,
      warmupError: 'CUDA out of memory',
    });
    try {
      const res = await h.req('POST', '/api/backends/ollama/models', { model: 'qwen3:4b' });
      expect(res.status).toBe(200);
      const done = await waitForIdle(h.mgr, h.settings);
      expect(h.calls.warmup).toBe(1);
      expect(done.operation.error).toContain('CUDA out of memory');
      expect(done.connectedModels).toEqual([]);
      expect(h.settings.backends.view().endpoints).toHaveLength(0);
    } finally {
      h.close();
    }
  });

  it('connects multiple models sequentially with warm-up and disconnects individually', async () => {
    const h = setupHarness({
      ramGib: 32,
      availGib: 28,
      systemRunning: true,
      tags: [
        { name: 'qwen3:4b', size: 2.5 * GIB },
        { name: 'gemma4:e4b', size: 4.5 * GIB },
      ],
    });
    try {
      // Connect first model
      expect((await h.req('POST', '/api/backends/ollama/models', { model: 'qwen3:4b' })).status).toBe(200);
      const s1 = await waitForIdle(h.mgr, h.settings);
      expect(s1.connectedModels.map((m) => m.name)).toEqual(['qwen3:4b']);
      expect(s1.connectedModels[0]!.warmupMs).toBeGreaterThanOrEqual(1);
      expect(s1.connectedModels[0]!.contextWindow).toBe(32768);

      // Connect second model -> BOTH stay connected
      expect((await h.req('POST', '/api/backends/ollama/models', { model: 'gemma4:e4b' })).status).toBe(200);
      const s2 = await waitForIdle(h.mgr, h.settings);
      expect(s2.connectedModels.map((m) => m.name)).toEqual(['qwen3:4b', 'gemma4:e4b']);
      expect(h.calls.warmup).toBe(2);

      // Disconnect first model -> second remains connected
      const d1 = await h.req('DELETE', '/api/backends/ollama/models', { model: 'qwen3:4b' });
      expect(d1.status).toBe(200);
      const d1Body = await d1.json();
      expect(d1Body.ollama.connectedModels.map((m: { name: string }) => m.name)).toEqual(['gemma4:e4b']);

      // Disconnect last model -> endpoint removed cleanly
      const d2 = await h.req('DELETE', '/api/backends/ollama/models', { model: 'gemma4:e4b' });
      expect(d2.status).toBe(200);
      const d2Body = await d2.json();
      expect(d2Body.ollama.connectedModels).toEqual([]);
      expect(d2Body.backends.endpoints.find((e: { id: string }) => e.id === OLLAMA_ENDPOINT_ID)).toBeUndefined();
    } finally {
      h.close();
    }
  });

  it('enforces single-flight concurrency across every conflicting route (table-driven)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const h = setupHarness({
      ramGib: 32,
      availGib: 28,
      systemRunning: true,
      tags: [
        { name: 'qwen3:4b', size: 2.5 * GIB },
        { name: 'gemma4:e4b', size: 4.5 * GIB },
      ],
      warmupGate: gate,
    });
    try {
      // Start preparing model 1 (blocks in warm-up)
      const first = await h.req('POST', '/api/backends/ollama/models', { model: 'qwen3:4b' });
      expect(first.status).toBe(200);

      // Every conflicting entry point MUST return 409 Conflict with zero side effects
      const conflicting: [string, string, Record<string, unknown>][] = [
        ['POST', '/api/backends/ollama/models', { model: 'gemma4:e4b' }],
        ['POST', '/api/backends/ollama/models', { model: 'qwen3:4b' }],
        ['POST', '/api/backends/ollama/install', {}],
        ['DELETE', '/api/backends/ollama/install', {}],
        ['DELETE', '/api/backends/ollama/models', { model: 'qwen3:4b' }],
      ];
      for (const [method, path, payload] of conflicting) {
        const res = await h.req(method, path, payload);
        expect(res.status, `${method} ${path}`).toBe(409);
      }
      expect(h.settings.backends.view().endpoints).toHaveLength(0);

      // Cancel releases the lock cleanly without connecting the model
      const cancelRes = await h.req('POST', '/api/backends/ollama/cancel', {});
      expect(cancelRes.status).toBe(200);
      const afterCancel = await cancelRes.json();
      expect(afterCancel.operation.op).toBe('idle');
      expect(afterCancel.connectedModels).toEqual([]);
      release();
    } finally {
      h.close();
    }
  });

  it('preserves a remote custom endpoint named ollama by using ollama-local', async () => {
    const h = setupHarness({
      ramGib: 32,
      availGib: 28,
      systemRunning: true,
      tags: [{ name: 'qwen3:4b', size: 2.5 * GIB }],
    });
    try {
      h.settings.backends.putEndpoint('ollama', {
        name: 'Remote Ollama',
        baseUrl: 'http://10.0.0.5:11434/v1',
        models: ['remote-model'],
      });
      const st = await (await h.req('GET', '/api/backends/ollama')).json();
      expect(st.runtime.endpointId).toBe('ollama-local');

      expect((await h.req('POST', '/api/backends/ollama/models', { model: 'qwen3:4b' })).status).toBe(200);
      await waitForIdle(h.mgr, h.settings);
      const eps = h.settings.backends.view().endpoints;
      expect(eps.find((e) => e.id === 'ollama')?.baseUrl).toBe('http://10.0.0.5:11434/v1');
      expect(eps.find((e) => e.id === 'ollama-local')?.models).toEqual(['qwen3:4b']);
    } finally {
      h.close();
    }
  });

  it('refuses connecting beyond BACKEND_LIMITS.maxModels', async () => {
    const h = setupHarness({
      ramGib: 32,
      availGib: 28,
      systemRunning: true,
      tags: [{ name: 'qwen3:4b', size: 2.5 * GIB }],
    });
    try {
      const fullModels = Array.from({ length: BACKEND_LIMITS.maxModels }, (_, i) => `m${i}`);
      h.settings.backends.putEndpoint(OLLAMA_ENDPOINT_ID, {
        name: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: fullModels,
      });
      const res = await h.req('POST', '/api/backends/ollama/models', { model: 'qwen3:4b' });
      expect(res.status).toBe(400);
      expect(h.calls.warmup).toBe(0);
    } finally {
      h.close();
    }
  });

  it('restores a managed Ollama daemon on startup, updates the loopback port, and preserves reported context limits', async () => {
    const h = setupHarness();
    try {
      await h.req('POST', '/api/backends/ollama/install', {});
      await waitForIdle(h.mgr, h.settings);
      h.settings.backends.putEndpoint(
        OLLAMA_ENDPOINT_ID,
        {
          name: 'Ollama',
          baseUrl: 'http://127.0.0.1:19999/v1',
          models: ['qwen3:4b'],
        },
        { 'qwen3:4b': { context: 32768 } },
      );
      // Simulate server restart: stop daemon, restore on fresh port 19434
      h.mgr.stop();
      const changed = vi.fn();
      const restored = await h.mgr.restore(h.settings, changed);
      expect(restored).toBe(true);
      expect(changed).toHaveBeenCalledTimes(1);
      const ep = h.settings.backends.view().endpoints.find((e) => e.id === OLLAMA_ENDPOINT_ID);
      expect(ep?.baseUrl).toBe('http://127.0.0.1:19434/v1');
      expect(ep?.limits?.['qwen3:4b']?.reported?.context).toBe(32768);
    } finally {
      h.close();
    }
  });

  it('installs both base Linux x64 and ROCm overlay archives on AMD ROCm hosts', async () => {
    const assets = selectOllamaAssets('linux', 'x64', true);
    expect(assets.map((a) => a.filename)).toEqual(['ollama-linux-amd64.tar.zst', 'ollama-linux-amd64-rocm.tar.zst']);
    expect(selectOllamaAssets('linux', 'x64', false).map((a) => a.filename)).toEqual(['ollama-linux-amd64.tar.zst']);

    const downloaded: string[] = [];
    const extracted: string[] = [];
    const dir = tempDir();
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    let runningUrl: string | undefined;
    const mgr = new OllamaManager(dir, {
      platform: 'linux',
      arch: 'x64',
      selectAssets: () => assets,
      downloadAndVerify: async (asset, dest) => {
        downloaded.push(asset.filename);
        writeFileSync(dest, 'stub', 'utf8');
        return true;
      },
      extractArchive: async (archivePath, _type, destDir) => {
        extracted.push(archivePath);
        mkdirSync(join(destDir, 'bin'), { recursive: true });
        if (archivePath.endsWith('ollama-linux-amd64.tar.zst')) {
          writeFileSync(join(destDir, 'bin', 'ollama'), '#!/bin/sh\necho ok\n', 'utf8');
        } else {
          mkdirSync(join(destDir, 'lib', 'ollama', 'rocm'), { recursive: true });
          writeFileSync(join(destDir, 'lib', 'ollama', 'rocm', 'libggml.so'), 'rocm', 'utf8');
        }
      },
      probeBinary: async () => '0.40.24',
      freePort: async () => 19436,
      startDaemon: (_bin, host) => {
        runningUrl = `http://${host}`;
        return { stop: () => (runningUrl = undefined), stderrTail: () => '' };
      },
      fetch: async (input) => {
        const u = String(input);
        if (runningUrl && u === `${runningUrl}/api/version`) {
          return new Response(JSON.stringify({ version: '0.40.24' }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      },
      pollIntervalMs: 5,
    });
    try {
      await mgr.startInstall(settings, true);
      const st = await waitForIdle(mgr, settings);
      expect(st.operation.error).toBeUndefined();
      expect(st.runtime.managedInstalled).toBe(true);
      expect(downloaded).toEqual(['ollama-linux-amd64.tar.zst', 'ollama-linux-amd64-rocm.tar.zst']);
      expect(extracted).toHaveLength(2);
    } finally {
      mgr.stop();
      db.close();
    }
  });

  it('rejects intermediate HTTP redirects and oversized archive responses during download', async () => {
    const dir = tempDir();
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    try {
      const mgrHttp = new OllamaManager(dir, {
        platform: 'darwin',
        arch: 'arm64',
        fetch: async () => new Response(null, { status: 302, headers: { location: 'http://evil.example/ollama.tgz' } }),
      });
      await mgrHttp.startInstall(settings, true);
      const s1 = await waitForIdle(mgrHttp, settings);
      expect(s1.operation.error).toMatch(/HTTPS/i);
      mgrHttp.stop();

      const smallAsset = { ...OLLAMA_ASSETS.darwin, size: 16, url: 'https://example.com/ollama-darwin.tgz' };
      const mgrBig = new OllamaManager(dir, {
        platform: 'darwin',
        arch: 'arm64',
        selectAssets: () => [smallAsset],
        fetch: async () =>
          new Response(new Uint8Array(64), {
            status: 200,
            headers: { 'content-length': '64' },
          }),
      });
      await mgrBig.startInstall(settings, true);
      const s2 = await waitForIdle(mgrBig, settings);
      expect(s2.operation.error).toMatch(/exceeded expected size/i);
      mgrBig.stop();
    } finally {
      db.close();
    }
  });

  it('never wedges the single-flight lock on pre-flight exceptions or cancel races', async () => {
    const dir = tempDir();
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    try {
      let failProbe = true;
      const mgr = new OllamaManager(dir, {
        probeHostMemory: async () => {
          if (failProbe) throw new Error('probe boom');
          return { totalRamBytes: 32 * GIB, availableRamBytes: 24 * GIB, unifiedMemory: true };
        },
        findSystemBinary: () => undefined,
        fetch: async () => new Response('down', { status: 503 }),
      });
      await expect(mgr.prepareModel('qwen3:4b', settings, () => {})).rejects.toThrow('probe boom');
      failProbe = false;
      expect((await mgr.status(settings)).operation.op).toBe('idle');

      let releaseProbe!: () => void;
      const gate = new Promise<void>((r) => {
        releaseProbe = r;
      });
      let firstProbe = true;
      const mgr2 = new OllamaManager(dir, {
        probeHostMemory: async () => {
          if (firstProbe) {
            firstProbe = false;
            await gate;
          }
          return { totalRamBytes: 32 * GIB, availableRamBytes: 24 * GIB, unifiedMemory: true };
        },
        findSystemBinary: () => '/usr/local/bin/ollama',
        probeBinary: async () => '0.40.24',
        fetch: async () => new Response('down', { status: 503 }),
      });
      const pending = mgr2.prepareModel('qwen3:4b', settings, () => {});
      await new Promise((r) => setTimeout(r, 10));
      await mgr2.cancel(settings);
      releaseProbe();
      await pending;
      await new Promise((r) => setTimeout(r, 20));
      expect((await mgr2.status(settings)).operation.op).toBe('idle');
      mgr.stop();
      mgr2.stop();
    } finally {
      db.close();
    }
  });

  it('preserves system OLLAMA_MODELS when starting stopped system Ollama and restores system Ollama on restart', async () => {
    const dir = tempDir();
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    const seenModelsDirs: (string | undefined)[] = [];
    let runningUrl: string | undefined;
    const mgr = new OllamaManager(dir, {
      findSystemBinary: () => '/usr/local/bin/ollama',
      probeBinary: async () => '0.40.24',
      probeHostMemory: async () => ({ totalRamBytes: 32 * GIB, availableRamBytes: 24 * GIB, unifiedMemory: true }),
      freePort: async () => 19437,
      startDaemon: (_bin, host, modelsDir) => {
        seenModelsDirs.push(modelsDir);
        runningUrl = `http://${host}`;
        return { stop: () => (runningUrl = undefined), stderrTail: () => '' };
      },
      fetch: async (input) => {
        const u = String(input);
        if (runningUrl && u.startsWith(runningUrl)) {
          if (u.endsWith('/api/version')) return new Response(JSON.stringify({ version: '0.40.24' }), { status: 200 });
          if (u.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }), { status: 200 });
          if (u.endsWith('/api/tags'))
            return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b', size: 2.5 * GIB }] }), { status: 200 });
          if (u.endsWith('/api/generate')) return new Response(JSON.stringify({ done: true }), { status: 200 });
          if (u.endsWith('/api/show')) return new Response(JSON.stringify({ parameters: 'num_ctx 16384' }), { status: 200 });
        }
        return new Response('down', { status: 503 });
      },
      pollIntervalMs: 5,
    });
    try {
      await mgr.prepareModel('qwen3:4b', settings, () => {});
      await waitForIdle(mgr, settings);
      expect(seenModelsDirs).toEqual([undefined]);

      mgr.stop();
      settings.backends.putEndpoint(
        OLLAMA_ENDPOINT_ID,
        { name: 'Ollama', baseUrl: 'http://127.0.0.1:19998/v1', models: ['qwen3:4b'] },
        { 'qwen3:4b': { context: 16384 } },
      );
      const restored = await mgr.restore(settings, () => {});
      expect(restored).toBe(true);
      expect(seenModelsDirs).toEqual([undefined, undefined]);
      const ep = settings.backends.view().endpoints.find((e) => e.id === OLLAMA_ENDPOINT_ID);
      expect(ep?.baseUrl).toBe('http://127.0.0.1:19437/v1');
      expect(ep?.limits?.['qwen3:4b']?.reported?.context).toBe(16384);
    } finally {
      mgr.stop();
      db.close();
    }
  });

  it('rejects non-JSON or done!==true warm-up responses, normalizes :latest context/latency, and reports system daemon accurately', async () => {
    const hBad = setupHarness({
      ramGib: 32,
      availGib: 24,
      systemRunning: true,
      tags: [{ name: 'qwen3:4b', size: 2.5 * GIB }],
      warmupResponse: { status: 200, body: '{}' },
    });
    try {
      await hBad.req('POST', '/api/backends/ollama/models', { model: 'qwen3:4b' });
      const st = await waitForIdle(hBad.mgr, hBad.settings);
      expect(st.operation.error).toMatch(/unexpected response/i);
      expect(st.connectedModels).toEqual([]);
    } finally {
      hBad.close();
    }

    const hTag = setupHarness({
      ramGib: 32,
      availGib: 24,
      systemRunning: true,
      tags: [{ name: 'llama3:latest', size: 4 * GIB }],
    });
    try {
      hTag.settings.backends.putEndpoint(OLLAMA_ENDPOINT_ID, {
        name: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['llama3:latest'],
      });
      await hTag.req('POST', '/api/backends/ollama/models', { model: 'llama3' });
      const st = await waitForIdle(hTag.mgr, hTag.settings);
      expect(st.connectedModels).toHaveLength(1);
      expect(st.connectedModels[0]!.name).toBe('llama3:latest');
      expect(st.connectedModels[0]!.warmupMs).toBeGreaterThanOrEqual(1);
      expect(st.connectedModels[0]!.contextWindow).toBe(32768);
      // Even if a managed binary exists on disk, a running system daemon on 11434 reports source='system'
      mkdirSync(join(hTag.dataDir, 'ollama', 'runtime', OLLAMA_RELEASE_TAG), { recursive: true });
      writeFileSync(join(hTag.dataDir, 'ollama', 'runtime', OLLAMA_RELEASE_TAG, 'ollama'), '#!/bin/sh\n', 'utf8');
      const sysCheck = await hTag.mgr.status(hTag.settings);
      expect(sysCheck.runtime.source).toBe('system');
      expect(sysCheck.runtime.managedInstalled).toBe(true);
    } finally {
      hTag.close();
    }
  });

  it('streams /api/pull over real node:http in production mode and aborts mid-pull when weights exceed memory', async () => {
    const dir = tempDir();
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    let abortedEarly = false;
    const srv = createServer((req, res) => {
      if (req.url === '/api/version') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ version: '0.40.24' }));
        return;
      }
      if (req.url === '/api/ps' || req.url === '/api/tags') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ models: [] }));
        return;
      }
      if (req.url === '/api/pull') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(JSON.stringify({ status: 'downloading', digest: 'sha256:huge', total: 40 * GIB, completed: 1024 }) + '\n');
        const t = setTimeout(() => {
          if (!res.writableEnded) res.end(JSON.stringify({ status: 'success' }) + '\n');
        }, 5000);
        res.on('close', () => {
          abortedEarly = !res.writableEnded;
          clearTimeout(t);
        });
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const mgr = new OllamaManager(dir, {
      env: { ...process.env, OLLAMA_HOST: `http://127.0.0.1:${port}` },
      probeHostMemory: async () => ({ totalRamBytes: 16 * GIB, availableRamBytes: 8 * GIB, unifiedMemory: true }),
    });
    try {
      await mgr.prepareModel('mystery-giant:latest', settings, () => {});
      const st = await waitForIdle(mgr, settings);
      expect(st.operation.error).toMatch(/Not enough free memory|記憶體不足/i);
      expect(abortedEarly).toBe(true);
      expect(st.connectedModels).toEqual([]);
    } finally {
      mgr.stop();
      await new Promise<void>((r) => srv.close(() => r()));
      db.close();
    }
  });
});
