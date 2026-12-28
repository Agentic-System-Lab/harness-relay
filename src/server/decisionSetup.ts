import { createHash } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import {
  DECISION_MODEL_PRESETS,
  DEFAULT_DECISION_CONFIDENCE,
  type DecisionHardwareInfo,
  type DecisionModelSettings,
  type DecisionPresetId,
  type DecisionSetupStatus,
  type InstalledDecisionModel,
} from '../shared/types';
import { OLLAYA_PINNED_TAG } from '../shared/toolVersions';
import { testDecisionEndpoint } from './decisionModel';
import { relayPorts } from './relaySandbox';
import { DATA_DIR, type SettingsStore } from './settings';
import { applyToolTelemetryEnv, POWERSHELL_TELEMETRY_ENV } from './telemetry';

const execFileAsync = promisify(execFile);

/*
 * One-click standalone setup & process manager for open-source System 1 decision models via
 * `ollaya` (`ollaya-dev/ollaya`, Apache 2.0): single binary, zero Python required, supporting
 * macOS (Apple Silicon Metal/MLX), Windows (Vulkan/CUDA), and Linux (CUDA/ROCm/CPU).
 *
 * Note on release packaging: `ollaya`'s base archive (`ollaya-darwin-arm64.tgz`,
 * `ollaya-linux-amd64.tar.zst`, `ollaya-windows-amd64.zip`) contains `bin/ollaya`, while the
 * optional `-mlx` / `-cuda` / `-rocm` archives are companion GPU library overlays unpacked into
 * the same root directory (`lib/ollaya/...`).
 */

export const OLLAYA_RELEASE_TAG = OLLAYA_PINNED_TAG;
const OLLAYA_RELEASE_BASE = `https://github.com/ollaya-dev/ollaya/releases/download/${OLLAYA_RELEASE_TAG}`;

export interface OllayaArchive {
  filename: string;
  archive: 'tgz' | 'tar.zst' | 'zip';
  sha256: string;
  size: number;
}

/**
 * Official `ollaya-dev/ollaya` `v0.18.0` release archive digests and sizes (verified against GitHub
 * release metadata). Keep in sync whenever `OLLAYA_PINNED_TAG` in `src/shared/toolVersions.ts` moves.
 */
export const OLLAYA_ARCHIVE_SUMS: Record<string, { sha256: string; size: number }> = {
  'ollaya-darwin-arm64.tgz': {
    sha256: 'd6d57437f6f0b8c0f3a6be0b7459b32452046e6fc9f11b48612dab2b978d5912',
    size: 22_473_614,
  },
  'ollaya-darwin-arm64-mlx.tgz': {
    sha256: '065602b04f44c2971e9c1d7bd182f5de6197f5892bd144ebe38ca40990d54aff',
    size: 35_595_399,
  },
  'ollaya-linux-amd64.tar.zst': {
    sha256: '9d1d13cc16437a2748e1cc7af7e98cc31a5dea23a9cd82705f374abf49d7b084',
    size: 23_520_204,
  },
  'ollaya-linux-amd64-cuda.tar.zst': {
    sha256: 'b0aae9ee60769d93990e42e2d06baf29d3fa13a2301604ed717240901c47302a',
    size: 1_459_227_015,
  },
  'ollaya-linux-amd64-rocm.tar.zst': {
    sha256: 'e8107690b003cfb37ba159b518295544a39bc9e86bd4356758c549e5ccef621c',
    size: 47_974_197,
  },
  'ollaya-linux-arm64.tar.zst': {
    sha256: '80eeee5f3a6d1a26d887b739f9639ace397b9f68fdaba0559c2f67ca5293d0b3',
    size: 22_901_877,
  },
  'ollaya-linux-arm64-cuda.tar.zst': {
    sha256: '2da5d2cd8450dfd6ae597298431689fe7d0b4288451b7b1d82c0e49a13e01508',
    size: 1_557_891_938,
  },
  'ollaya-windows-amd64.zip': {
    sha256: '1ae38f48800ab2d9587f062118f4f5f844943986ae56f353a7157677332fa6ae',
    size: 53_040_008,
  },
  'ollaya-windows-amd64-cuda.zip': {
    sha256: 'd80d90b18cc83f37fb0b69df0557d22bbcef0528f2701ea357a98bbc1c431ffc',
    size: 1_496_404_141,
  },
};

function ollayaArchive(filename: string, archive: OllayaArchive['archive']): OllayaArchive {
  const sum = OLLAYA_ARCHIVE_SUMS[filename];
  if (!sum) throw new Error(`Missing pinned SHA-256 digest for ${filename}`);
  return { filename, archive, ...sum };
}

export interface OllayaAssetSpec {
  /** Base archive containing `bin/ollaya` (or `ollaya.exe`). */
  base: OllayaArchive;
  /** Optional GPU runtime overlay unpacked alongside `bin/ollaya` (e.g. MLX Metal / CUDA / ROCm). */
  addon?: OllayaArchive;
  gpuLabel: string;
}

/** Recommended default preset: `winnow-e4b` when a GPU is detected, otherwise `laya-auto` (Laya Auto Router). */
export function recommendedDecisionPreset(hasGpu: boolean): DecisionPresetId {
  return hasGpu ? 'winnow-e4b' : 'laya-auto';
}

/** Picks the base `ollaya` binary archive plus any GPU runtime overlay for the current OS, arch, and GPU. */
export function selectOllayaAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  gpu: 'none' | 'nvidia' | 'rocm' = 'none',
): OllayaAssetSpec | undefined {
  if (platform === 'darwin' && arch === 'arm64') {
    return {
      base: ollayaArchive('ollaya-darwin-arm64.tgz', 'tgz'),
      addon: ollayaArchive('ollaya-darwin-arm64-mlx.tgz', 'tgz'),
      gpuLabel: 'Apple Silicon (Metal/MLX)',
    };
  }
  if (platform === 'linux' && arch === 'x64') {
    return {
      base: ollayaArchive('ollaya-linux-amd64.tar.zst', 'tar.zst'),
      ...(gpu === 'nvidia'
        ? { addon: ollayaArchive('ollaya-linux-amd64-cuda.tar.zst', 'tar.zst'), gpuLabel: 'NVIDIA CUDA' }
        : gpu === 'rocm'
          ? { addon: ollayaArchive('ollaya-linux-amd64-rocm.tar.zst', 'tar.zst'), gpuLabel: 'AMD ROCm' }
          : { gpuLabel: 'CPU' }),
    };
  }
  if (platform === 'linux' && arch === 'arm64') {
    return {
      base: ollayaArchive('ollaya-linux-arm64.tar.zst', 'tar.zst'),
      ...(gpu === 'nvidia'
        ? { addon: ollayaArchive('ollaya-linux-arm64-cuda.tar.zst', 'tar.zst'), gpuLabel: 'NVIDIA CUDA' }
        : { gpuLabel: 'CPU' }),
    };
  }
  if (platform === 'win32' && arch === 'x64') {
    return {
      base: ollayaArchive('ollaya-windows-amd64.zip', 'zip'),
      ...(gpu === 'nvidia'
        ? { addon: ollayaArchive('ollaya-windows-amd64-cuda.zip', 'zip'), gpuLabel: 'NVIDIA CUDA' }
        : { gpuLabel: 'Vulkan GPU / CPU' }),
    };
  }
  return undefined;
}

async function detectNvidiaGpu(): Promise<boolean> {
  if (process.platform === 'darwin') return false;
  return execFileAsync('nvidia-smi', ['-L'], { timeout: 3000 })
    .then(() => true)
    .catch(() => false);
}

let cachedHardware: Promise<DecisionHardwareInfo> | undefined;

/** Detects local GPU availability once per process and returns the recommended default preset. */
export function detectDecisionHardware(): Promise<DecisionHardwareInfo> {
  if (!cachedHardware) {
    cachedHardware = (async () => {
      if (process.platform === 'darwin' && process.arch === 'arm64') {
        return { hasGpu: true, gpuLabel: 'Apple Silicon (Metal/MLX)', recommendedPresetId: recommendedDecisionPreset(true) };
      }
      if (await detectNvidiaGpu()) {
        return { hasGpu: true, gpuLabel: 'NVIDIA CUDA', recommendedPresetId: recommendedDecisionPreset(true) };
      }
      if (process.platform === 'linux' && existsSync('/dev/kfd')) {
        return { hasGpu: true, gpuLabel: 'AMD ROCm', recommendedPresetId: recommendedDecisionPreset(true) };
      }
      return { hasGpu: false, gpuLabel: 'CPU', recommendedPresetId: recommendedDecisionPreset(false) };
    })();
  }
  return cachedHardware;
}

async function findOllayaOnPath(): Promise<string | undefined> {
  const bin = process.platform === 'win32' ? 'ollaya.exe' : 'ollaya';
  return execFileAsync(bin, ['--version'], { timeout: 3000 })
    .then(() => bin)
    .catch(() => undefined);
}

function findBinaryRecursive(dir: string, targetName: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isFile() && entry.name === targetName) return full;
    if (entry.isDirectory()) {
      const nested = findBinaryRecursive(full, targetName);
      if (nested) return nested;
    }
  }
  return undefined;
}

const SAFE_MODEL_NAME_RE = /^[a-zA-Z0-9._:/-]+$/;

/** Matches a model repo name against `ollaya list` output (which appends `:latest` to untagged repos). */
export function isModelInstalled(installed: readonly InstalledDecisionModel[], model: string): boolean {
  const trimmed = model.trim();
  if (!trimmed) return false;
  return installed.some((m) => m.name === trimmed || m.name === `${trimmed}:latest`);
}

/**
 * Whether a saved decision model config represents a Harness Relay-managed local `ollaya` preset
 * that should be restored automatically on server restart.
 *
 * Disabled configs, custom endpoints, authenticated endpoints (with an API key), and non-loopback
 * URLs are never auto-restored.
 */
export function managedDecisionPreset(cfg: DecisionModelSettings | undefined): (typeof DECISION_MODEL_PRESETS)[number] | undefined {
  if (!cfg || cfg.backend !== 'systemone') return undefined;
  if (!cfg.presetId || cfg.presetId === 'custom') return undefined;
  if (cfg.apiKey) return undefined;
  const preset = DECISION_MODEL_PRESETS.find((p) => p.id === cfg.presetId);
  if (!preset) return undefined;
  if (cfg.url) {
    try {
      const u = new URL(cfg.url);
      const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]' || u.hostname === '::1';
      if (u.protocol !== 'http:' || !loopback) return undefined;
      if (u.username || u.password || u.search || u.hash || (u.pathname && u.pathname !== '/')) return undefined;
    } catch {
      return undefined;
    }
  }
  return preset;
}

function isProcAlive(proc: ChildProcess | undefined): boolean {
  return Boolean(proc && proc.exitCode === null && proc.signalCode === null);
}

function warmupTargetsFor(model: string): string[] {
  return model === 'laya' ? ['laya:multilingual', 'laya:en'] : [model];
}

async function listOllayaModels(bin: string, root: string, modelsDir: string): Promise<InstalledDecisionModel[]> {
  const env: NodeJS.ProcessEnv = applyToolTelemetryEnv({ ...process.env, OLLAYA_MODELS: modelsDir });
  delete env.OLLAYA_HOST;
  const { stdout } = await execFileAsync(bin, ['list'], {
    cwd: root,
    env,
    timeout: 5_000,
  });
  return parseOllayaListOutput(stdout);
}

/** Parses `ollaya list` tabular output (`NAME  ID  SIZE  MODIFIED`) into model entries. */
export function parseOllayaListOutput(output: string): InstalledDecisionModel[] {
  const models: InstalledDecisionModel[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^NAME\s+/i.test(line)) continue;
    const cols = line.split(/\s{2,}/);
    const name = cols[0]?.trim();
    const size = cols[2]?.trim() ?? '';
    if (name && SAFE_MODEL_NAME_RE.test(name)) {
      models.push({ name, size });
    }
  }
  return models;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** Trusted HTTPS hosts allowed when downloading standalone `ollaya` GitHub release assets. */
const OLLAYA_ALLOWED_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);

/** Follows redirects manually while requiring HTTPS and an allowlisted GitHub release host on every hop. */
export async function fetchOllayaHttpsOnly(url: string, signal: AbortSignal, fetchFn: typeof fetch = fetch): Promise<Response> {
  let current = url;
  const MAX_REDIRECTS = 5;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      throw new Error('ollaya download URL is invalid');
    }
    if (parsed.protocol !== 'https:') {
      throw new Error(hop === 0 ? 'ollaya download URL must use HTTPS' : 'ollaya download redirected off HTTPS');
    }
    if (!OLLAYA_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new Error(`ollaya download host is not allowed: ${parsed.hostname}`);
    }
    const res = await fetchFn(current, { redirect: 'manual', signal });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      void res.body?.cancel().catch(() => undefined);
      if (!loc) throw new Error(`HTTP ${res.status} without Location`);
      current = new URL(loc, parsed).toString();
      continue;
    }
    if (res.url) {
      let finalUrl: URL;
      try {
        finalUrl = new URL(res.url);
      } catch {
        void res.body?.cancel().catch(() => undefined);
        throw new Error('ollaya download returned invalid final URL');
      }
      if (finalUrl.protocol !== 'https:') {
        void res.body?.cancel().catch(() => undefined);
        throw new Error('ollaya download redirected off HTTPS');
      }
      if (!OLLAYA_ALLOWED_HOSTS.has(finalUrl.hostname.toLowerCase())) {
        void res.body?.cancel().catch(() => undefined);
        throw new Error(`ollaya download host is not allowed: ${finalUrl.hostname}`);
      }
    }
    return res;
  }
  throw new Error('ollaya download exceeded redirect limit');
}

async function downloadFile(
  url: string,
  dest: string,
  expected: { sha256: string; size: number },
  signal: AbortSignal,
  onProgress?: (received: number, total: number) => void,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const stall = new AbortController();
  const STALL_MS = 180_000;
  let timer = setTimeout(() => stall.abort(new Error('Download stalled (no data for 3 minutes)')), STALL_MS);
  const bump = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stall.abort(new Error('Download stalled (no data for 3 minutes)')), STALL_MS);
  };
  const combined = AbortSignal.any([signal, stall.signal]);
  try {
    const res = await fetchOllayaHttpsOnly(url, combined, fetchFn);
    if (!res.ok || !res.body) throw new Error(`Failed to download ${url} (HTTP ${res.status})`);
    const contentLength = Number(res.headers.get('content-length') ?? 0) || 0;
    const maxBytes = expected.size > 0 ? expected.size : Number.MAX_SAFE_INTEGER;
    if (contentLength > maxBytes) {
      void res.body.cancel().catch(() => undefined);
      throw new Error('ollaya archive exceeded expected size');
    }
    const total = contentLength || expected.size;
    const hash = createHash('sha256');
    let received = 0;
    let lastEmit = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bump();
        received += chunk.length;
        if (received > maxBytes) {
          cb(new Error('ollaya archive exceeded expected size'));
          return;
        }
        hash.update(chunk);
        const now = Date.now();
        if (onProgress && (now - lastEmit >= 150 || (total > 0 && received >= total))) {
          lastEmit = now;
          onProgress(received, total);
        }
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), meter, createWriteStream(dest), {
      signal: combined,
    });
    if (onProgress) onProgress(received, total || received);
    const actualSha = hash.digest('hex');
    if (actualSha !== expected.sha256) {
      throw new Error(`Checksum mismatch for ${url}: expected ${expected.sha256}, got ${actualSha}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Streams `POST /api/pull` over `node:http` with an inactivity stall timer (reset on every chunk)
 * instead of a fixed total timeout, so multi-GB model downloads never abort while data is flowing
 * and are not subject to undici's default body/headers timeouts.
 */
function streamLocalPull(
  url: string,
  repo: string,
  signal: AbortSignal,
  onProgress: (ratio: number | undefined, detail: string) => void,
): Promise<'ok' | 'unsupported'> {
  return new Promise((resolve, reject) => {
    const target = new URL('/api/pull', url);
    const payload = JSON.stringify({ model: repo, stream: true });
    const STALL_MS = 300_000;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      fn();
    };
    const bump = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        req.destroy();
        finish(() => reject(new Error('Model pull stalled (no progress for 5 minutes)')));
      }, STALL_MS);
    };
    const onAbort = () => {
      req.destroy();
      finish(() => reject(new Error('Setup cancelled')));
    };
    const req = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        bump();
        const status = res.statusCode ?? 0;
        if (status === 404 || status === 405) {
          res.resume();
          finish(() => resolve('unsupported'));
          return;
        }
        if (status < 200 || status >= 300) {
          let errBody = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            if (errBody.length < 300) errBody += chunk;
          });
          res.on('end', () =>
            finish(() => reject(new Error(`ollaya /api/pull returned HTTP ${status}${errBody ? `: ${errBody.slice(0, 160)}` : ''}`))),
          );
          res.on('error', (err) => finish(() => reject(err)));
          return;
        }
        let buf = '';
        const largeLayers = new Map<string, { completed: number; total: number }>();
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          bump();
          buf += chunk;
          let nl = buf.indexOf('\n');
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) {
              try {
                const ev = JSON.parse(line) as {
                  status?: string;
                  digest?: string;
                  total?: number;
                  completed?: number;
                  error?: string;
                };
                if (ev.error) {
                  req.destroy();
                  finish(() => reject(new Error(ev.error)));
                  return;
                }
                if (typeof ev.total === 'number' && ev.total > 0 && typeof ev.completed === 'number') {
                  const completed = Math.min(ev.total, Math.max(0, ev.completed));
                  if (ev.total >= 1_000_000) {
                    const key = ev.digest || `${ev.status ?? 'blob'}:${ev.total}`;
                    largeLayers.set(key, { completed, total: ev.total });
                    let sumDone = 0;
                    let sumTotal = 0;
                    for (const layer of largeLayers.values()) {
                      sumDone += layer.completed;
                      sumTotal += layer.total;
                    }
                    const ratio = sumTotal > 0 ? Math.min(1, sumDone / sumTotal) : 0;
                    onProgress(ratio, `${formatBytes(completed)} / ${formatBytes(ev.total)}`);
                  } else {
                    // Tiny manifest/config blobs (<1 MB) shouldn't snap the progress bar to 95%.
                    onProgress(undefined, `${formatBytes(completed)} / ${formatBytes(ev.total)}`);
                  }
                } else if (ev.status) {
                  onProgress(undefined, ev.status);
                }
              } catch {
                /* ignore non-JSON line */
              }
            }
            nl = buf.indexOf('\n');
          }
        });
        res.on('end', () => finish(() => resolve('ok')));
        res.on('error', (err) => finish(() => reject(err)));
      },
    );
    req.on('error', (err) => finish(() => reject(err)));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    bump();
    req.end(payload);
  });
}

/**
 * Pulls a model from `ollaya`, preferring the Ollama-compatible streaming HTTP `/api/pull`
 * endpoint for exact byte-level progress and falling back to `ollaya pull` CLI output parsing.
 */
async function pullModelWithProgress(
  url: string,
  bin: string,
  repo: string,
  root: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  onProgress: (ratio: number | undefined, detail: string) => void,
): Promise<void> {
  const outcome = await streamLocalPull(url, repo, signal, onProgress);
  if (outcome === 'ok') return;

  // Fallback: run `ollaya pull <repo>` and parse percentage markers from stdout/stderr.
  await new Promise<void>((resolve, reject) => {
    const child = spawn(bin, ['pull', repo], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const onAbort = () => {
      if (child.exitCode === null) child.kill('SIGTERM');
    };
    signal.addEventListener('abort', onAbort, { once: true });
    let tail = '';
    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      tail = (tail + text).slice(-400);
      const match = /(\d{1,3})%/.exec(text);
      if (match) {
        const pct = Math.min(100, Math.max(0, Number(match[1])));
        onProgress(pct / 100, `${pct}%`);
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (e) => {
      signal.removeEventListener('abort', onAbort);
      reject(e);
    });
    child.on('exit', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) reject(new Error('Setup cancelled'));
      else if (code === 0) resolve();
      else reject(new Error(`ollaya pull failed (code ${code})${tail.trim() ? `: ${tail.trim().slice(-160)}` : ''}`));
    });
  });
}

async function extractArchive(
  archivePath: string,
  archiveType: OllayaArchive['archive'],
  destDir: string,
  signal: AbortSignal,
): Promise<void> {
  mkdirSync(destDir, { recursive: true });
  if (archiveType === 'tgz') {
    await execFileAsync('tar', ['-xzf', archivePath, '-C', destDir], { timeout: 60_000, signal });
  } else if (archiveType === 'tar.zst') {
    await execFileAsync('tar', ['--zstd', '-xf', archivePath, '-C', destDir], { timeout: 60_000, signal });
  } else {
    if (process.platform === 'win32') {
      await execFileAsync(
        'powershell',
        ['-NoProfile', '-Command', 'Expand-Archive -LiteralPath $env:RELAY_ARCHIVE -DestinationPath $env:RELAY_DEST -Force'],
        {
          timeout: 60_000,
          signal,
          env: applyToolTelemetryEnv(
            { ...process.env, RELAY_ARCHIVE: archivePath, RELAY_DEST: destDir },
            POWERSHELL_TELEMETRY_ENV,
            undefined,
            'win32',
          ),
        },
      );
    } else {
      await execFileAsync('unzip', ['-o', archivePath, '-d', destDir], { timeout: 60_000, signal });
    }
  }
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForOllaya(
  url: string,
  proc: ChildProcess,
  getSpawnError: () => Error | undefined,
  signal: AbortSignal,
  timeoutMs = 45_000,
  fetchFn: typeof fetch = fetch,
  pollIntervalMs = 400,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal.aborted) throw new Error('Setup cancelled');
    const spawnErr = getSpawnError();
    if (spawnErr) throw new Error(`Failed to start ollaya: ${spawnErr.message}`);
    if (!isProcAlive(proc)) {
      const why = proc.signalCode ? `signal ${proc.signalCode}` : `code ${proc.exitCode}`;
      throw new Error(`ollaya serve exited early (${why})`);
    }
    try {
      const res = await fetchFn(`${url}/api/version`, { signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) });
      if (res.ok) return;
    } catch {
      /* daemon starting */
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }
  throw new Error('Timed out waiting for ollaya serve to become ready');
}

export interface DecisionSetupDeps {
  findOnPath?: () => Promise<string | undefined>;
  listModels?: (bin: string, root: string, modelsDir: string) => Promise<InstalledDecisionModel[]>;
  freePort?: () => Promise<number>;
  spawn?: typeof spawn;
  fetch?: typeof fetch;
  testEndpoint?: typeof testDecisionEndpoint;
  relayPorts?: () => number[];
  pollIntervalMs?: number;
}

export class DecisionModelManager {
  private state: DecisionSetupStatus = { status: 'idle' };
  private proc: ChildProcess | undefined;
  private running: { url: string; bin: string; gpuLabel: string; host: string; modelsDir: string } | undefined;
  private activeAbort: AbortController | undefined;
  private runId = 0;
  private exitAttached = false;
  private readonly onProcessExit = () => this.stop();
  private readonly deps: Required<DecisionSetupDeps>;

  constructor(
    private dataDir = DATA_DIR,
    deps: DecisionSetupDeps = {},
  ) {
    this.deps = {
      findOnPath: deps.findOnPath ?? findOllayaOnPath,
      listModels: deps.listModels ?? listOllayaModels,
      freePort: deps.freePort ?? findFreePort,
      spawn: deps.spawn ?? spawn,
      fetch: deps.fetch ?? ((...args) => fetch(...args)),
      testEndpoint: deps.testEndpoint ?? testDecisionEndpoint,
      relayPorts: deps.relayPorts ?? relayPorts,
      pollIntervalMs: deps.pollIntervalMs ?? 400,
    };
  }

  private attachExitCleanup(): void {
    if (this.exitAttached) return;
    this.exitAttached = true;
    process.once('exit', this.onProcessExit);
  }

  private detachExitCleanup(): void {
    if (!this.exitAttached) return;
    this.exitAttached = false;
    process.off('exit', this.onProcessExit);
  }

  status(): DecisionSetupStatus {
    return { ...this.state };
  }

  private managedBinary(): string | undefined {
    const targetName = process.platform === 'win32' ? 'ollaya.exe' : 'ollaya';
    return findBinaryRecursive(join(this.dataDir, 'decision-model', 'runtime'), targetName);
  }

  private async findExistingBinary(root: string): Promise<{ bin: string; gpuLabel: string } | undefined> {
    const onPath = await this.deps.findOnPath();
    if (onPath) return { bin: onPath, gpuLabel: 'system ollaya' };
    const targetName = process.platform === 'win32' ? 'ollaya.exe' : 'ollaya';
    const versioned = findBinaryRecursive(join(root, 'runtime', OLLAYA_RELEASE_TAG), targetName);
    if (versioned) return { bin: versioned, gpuLabel: 'managed ollaya' };
    const managed = this.managedBinary();
    if (managed) return { bin: managed, gpuLabel: 'managed ollaya' };
    return undefined;
  }

  /** Inspects disk for Harness Relay's managed `ollaya` binary and downloaded models. */
  async inspect(): Promise<{ runtimeInstalled: boolean; installedModels: InstalledDecisionModel[] }> {
    const root = join(this.dataDir, 'decision-model');
    const modelsDir = join(root, 'models');
    const managed = this.managedBinary();
    const bin = managed ?? (await this.deps.findOnPath());
    let installedModels: InstalledDecisionModel[] = [];
    if (bin && existsSync(modelsDir)) {
      try {
        installedModels = await this.deps.listModels(bin, root, modelsDir);
      } catch {
        /* ignore list errors when runtime is mid-install */
      }
    }
    return { runtimeInstalled: Boolean(managed), installedModels };
  }

  /** Removes a single downloaded model from Harness Relay's managed `ollaya` store. */
  async deleteModel(name: string, settings: SettingsStore): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed || trimmed.includes('..') || !SAFE_MODEL_NAME_RE.test(trimmed)) {
      throw new Error('Invalid model name');
    }
    const root = join(this.dataDir, 'decision-model');
    const modelsDir = join(root, 'models');
    const bin = this.managedBinary() ?? (await this.deps.findOnPath());
    if (!bin) throw new Error('ollaya is not installed');
    const env: NodeJS.ProcessEnv = applyToolTelemetryEnv({ ...process.env, OLLAYA_MODELS: modelsDir });
    delete env.OLLAYA_HOST;
    await execFileAsync(bin, ['rm', trimmed], {
      cwd: root,
      env,
      timeout: 30_000,
    });
    const activeModel = this.state.model;
    const matchesActive = activeModel && (trimmed === activeModel || trimmed === `${activeModel}:latest`);
    if (matchesActive && this.state.status === 'ready') {
      this.state = { status: 'idle' };
    }
    const cur = settings.decisionModel();
    if (
      cur &&
      cur.presetId !== 'custom' &&
      cur.systemoneModel &&
      (trimmed === cur.systemoneModel || trimmed === `${cur.systemoneModel}:latest`)
    ) {
      settings.setDecision({ backend: 'off' });
    }
  }

  /** Stops `ollaya serve`, deletes Harness Relay's managed `ollaya` binary + all models, and disables preset config. */
  async uninstall(settings: SettingsStore): Promise<void> {
    this.stop();
    const root = join(this.dataDir, 'decision-model');
    rmSync(root, { recursive: true, force: true });
    const cur = settings.decisionModel();
    if (cur && cur.presetId !== 'custom') {
      settings.setDecision({ backend: 'off' });
    }
  }

  stop(): void {
    this.runId++;
    this.activeAbort?.abort();
    this.activeAbort = undefined;
    this.detachExitCleanup();
    if (this.proc && isProcAlive(this.proc)) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
    this.proc = undefined;
    this.running = undefined;
    this.state = { status: 'idle' };
  }

  /** Kills and clears `child` only if it still belongs to `myRun` (never kills a daemon adopted by a newer run). */
  private cleanupOwnedChild(child: ChildProcess | undefined, myRun: number): void {
    if (!child || this.runId !== myRun || this.proc !== child) return;
    if (isProcAlive(child)) {
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
    this.proc = undefined;
    this.running = undefined;
    this.detachExitCleanup();
  }

  /**
   * Restores a previously connected managed `ollaya` preset on server startup using only the
   * binary and model weights already on disk (never downloads binaries or pulls models over the
   * network). If the previous daemon is still reachable (e.g. after a hard crash), reconnects
   * without spawning a duplicate; otherwise spawns a fresh `ollaya serve`, warms up the model,
   * and updates the saved loopback URL while keeping all other decision settings intact.
   */
  async restore(settings: SettingsStore): Promise<boolean> {
    if (isProcAlive(this.proc)) return false;
    if (this.activeAbort || this.state.status === 'installing' || this.state.status === 'starting' || this.state.status === 'ready') {
      return false;
    }
    const cfg = settings.decisionModel();
    const preset = managedDecisionPreset(cfg);
    if (!cfg || !preset) return false;

    const myRun = ++this.runId;
    const ac = new AbortController();
    this.activeAbort = ac;
    const signal = ac.signal;
    const targetModel = cfg.systemoneModel?.trim() || preset.repo;
    const matchesTarget = (latest: DecisionModelSettings | undefined): boolean => {
      const latestPreset = managedDecisionPreset(latest);
      if (!latest || !latestPreset || latestPreset.id !== preset.id) return false;
      return (latest.systemoneModel?.trim() || preset.repo) === targetModel;
    };
    let startedRestore = false;
    let spawnedChild: ChildProcess | undefined;

    try {
      const root = join(this.dataDir, 'decision-model');
      const modelsDir = join(root, 'models');
      const found = await this.findExistingBinary(root);
      if (this.runId !== myRun || signal.aborted || !found) return false;
      if (!existsSync(modelsDir)) return false;

      let installed: InstalledDecisionModel[];
      try {
        installed = await this.deps.listModels(found.bin, root, modelsDir);
      } catch {
        return false;
      }
      if (this.runId !== myRun || signal.aborted) return false;
      if (!isModelInstalled(installed, targetModel)) return false;

      startedRestore = true;
      this.state = {
        status: 'starting',
        presetId: preset.id,
        ...(cfg.url ? { url: cfg.url } : {}),
        model: targetModel,
        progress: 15,
        message: `Restoring ${preset.name} via ollaya…`,
      };

      // If an earlier daemon is still alive on the saved loopback URL (e.g. after SIGKILL),
      // verify it answers `/v1/systemone` for every warm-up target and reconnect instead of
      // spawning a duplicate process. Skip probing if Harness Relay itself is bound to that port.
      if (cfg.url) {
        const savedUrl = new URL(cfg.url);
        const savedPort = Number(savedUrl.port || 80);
        if (!this.deps.relayPorts().includes(savedPort)) {
          const savedBase = cfg.url.replace(/\/+$/, '');
          try {
            const ver = await this.deps.fetch(`${savedBase}/api/version`, {
              signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
            });
            if (ver.ok) {
              const targets = warmupTargetsFor(targetModel);
              let allOk = true;
              let lastLatencyMs = 0;
              for (const target of targets) {
                const probe = await this.deps.testEndpoint({ ...cfg, systemoneModel: target }, signal, undefined, 10_000);
                if (this.runId !== myRun || signal.aborted) return false;
                if (!probe.ok) {
                  allOk = false;
                  break;
                }
                lastLatencyMs = probe.latencyMs;
              }
              if (allOk) {
                const latest = settings.decisionModel();
                if (!matchesTarget(latest)) {
                  if (this.runId === myRun) this.state = { status: 'idle' };
                  return false;
                }
                this.state = {
                  status: 'ready',
                  presetId: preset.id,
                  url: cfg.url,
                  model: targetModel,
                  progress: 100,
                  message: `Reconnected to ${preset.name} via ollaya on ${cfg.url} (${lastLatencyMs} ms)`,
                };
                return true;
              }
            }
          } catch {
            /* expected after clean shutdown: old port is no longer listening */
          }
        }
      }
      if (this.runId !== myRun || signal.aborted) return false;

      const { child, running } = await this.spawnOllayaDaemon(
        myRun,
        root,
        modelsDir,
        found.bin,
        found.gpuLabel,
        preset,
        targetModel,
        signal,
      );
      spawnedChild = child;
      if (this.runId !== myRun || signal.aborted) return false;

      const lastWarmMs = await this.warmUpModel(myRun, preset, targetModel, running.url, signal, 65);
      if (this.runId !== myRun || signal.aborted) return false;

      // Never clobber settings if the user disabled or changed the decision model while restore ran.
      const latest = settings.decisionModel();
      if (!matchesTarget(latest)) {
        if (this.proc === child) this.stop();
        else if (this.runId === myRun) this.state = { status: 'idle' };
        return false;
      }

      settings.setDecision({
        backend: 'systemone',
        presetId: preset.id,
        url: running.url,
        systemoneModel: targetModel,
        minConfidence: latest!.minConfidence ?? DEFAULT_DECISION_CONFIDENCE,
        ...(latest!.gates ? { gates: latest!.gates } : {}),
      });

      this.state = {
        status: 'ready',
        presetId: preset.id,
        url: running.url,
        model: targetModel,
        progress: 100,
        message: `Restored ${preset.name} via ollaya (${running.gpuLabel}) on ${running.url} (warmed up in ${lastWarmMs} ms)`,
      };
      return true;
    } catch (err) {
      // Only clean up `spawnedChild` if it still belongs to this run (never kill a daemon
      // adopted by a newer `startSetup()` call).
      this.cleanupOwnedChild(spawnedChild, myRun);
      if (this.runId !== myRun || signal.aborted) return false;
      console.warn('[decision-setup] auto-restore failed:', (err as Error).message);
      if (startedRestore) {
        this.state = {
          status: 'error',
          presetId: preset.id,
          model: targetModel,
          error: (err as Error).message.slice(0, 400),
        };
      }
      return false;
    } finally {
      if (this.activeAbort === ac) this.activeAbort = undefined;
    }
  }

  /**
   * Downloads `ollaya` (base binary + optional GPU runtime overlay if not already installed),
   * launches `ollaya serve` on `127.0.0.1`, pulls the selected open-source model, and saves the
   * connection in Settings automatically. When `ollaya serve` is already running, reuses the
   * running daemon and only pulls + switches to the newly selected model.
   */
  startSetup(presetId: DecisionPresetId, settings: SettingsStore): DecisionSetupStatus {
    const preset = DECISION_MODEL_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      throw new Error(`Unknown decision model preset: ${presetId}`);
    }
    const reuse = isProcAlive(this.proc) && this.running ? this.running : undefined;
    if (reuse) {
      this.runId++;
      this.activeAbort?.abort();
    } else {
      this.stop();
    }
    const myRun = this.runId;
    const ac = new AbortController();
    this.activeAbort = ac;
    this.state = {
      status: reuse ? 'starting' : 'installing',
      presetId,
      ...(reuse ? { url: reuse.url } : {}),
      model: preset.repo,
      progress: reuse ? 5 : 2,
      message: reuse ? `Pulling ${preset.repo}…` : `Checking ollaya runtime for ${preset.name}…`,
    };

    const job = reuse
      ? this.pullAndConnect(myRun, preset, settings, ac.signal, reuse, 5)
      : this.runSetup(myRun, preset, settings, ac.signal);

    void job
      .catch((err: unknown) => {
        if (this.runId !== myRun) return;
        this.state = {
          status: 'error',
          presetId,
          model: preset.repo,
          error: (err as Error).message.slice(0, 400),
        };
      })
      .finally(() => {
        if (this.activeAbort === ac) this.activeAbort = undefined;
      });

    return this.status();
  }

  private async ensureOllayaBinary(
    myRun: number,
    root: string,
    preset: (typeof DECISION_MODEL_PRESETS)[number],
    signal: AbortSignal,
  ): Promise<{ bin: string; gpuLabel: string }> {
    const onPath = await this.deps.findOnPath();
    if (onPath) return { bin: onPath, gpuLabel: 'system ollaya' };

    const targetName = process.platform === 'win32' ? 'ollaya.exe' : 'ollaya';
    // Versioned directory so bumping OLLAYA_RELEASE_TAG never runs a stale cached binary.
    const installDir = join(root, 'runtime', OLLAYA_RELEASE_TAG);
    const existing = findBinaryRecursive(installDir, targetName);
    if (existing) return { bin: existing, gpuLabel: 'managed ollaya' };

    const hw = await detectDecisionHardware();
    const gpu: 'none' | 'nvidia' | 'rocm' = hw.gpuLabel === 'NVIDIA CUDA' ? 'nvidia' : hw.gpuLabel === 'AMD ROCm' ? 'rocm' : 'none';
    const asset = selectOllayaAsset(process.platform, process.arch, gpu);
    if (!asset) {
      throw new Error(
        `No prebuilt ollaya binary for ${process.platform}/${process.arch}. Install ollaya manually or use a custom SystemOne endpoint.`,
      );
    }

    const downloadAndExtract = async (item: OllayaArchive, label: string, startPct: number, endPct: number) => {
      const dlEnd = Math.max(startPct + 1, endPct - 2);
      this.state = {
        status: 'installing',
        presetId: preset.id,
        model: preset.repo,
        progress: startPct,
        message: label,
      };
      const tmpArchive = join(root, `${item.filename}.${myRun}.tmp`);
      try {
        await downloadFile(
          `${OLLAYA_RELEASE_BASE}/${item.filename}`,
          tmpArchive,
          { sha256: item.sha256, size: item.size },
          signal,
          (received, total) => {
            if (this.runId !== myRun || signal.aborted) return;
            const ratio = total > 0 ? Math.min(1, received / total) : 0;
            const pct = Math.round(startPct + ratio * (dlEnd - startPct));
            const sizeNote = total > 0 ? ` (${formatBytes(received)} / ${formatBytes(total)})` : ` (${formatBytes(received)})`;
            this.state = {
              status: 'installing',
              presetId: preset.id,
              model: preset.repo,
              progress: pct,
              message: `${label}${sizeNote}`,
            };
          },
        );
        if (this.runId !== myRun || signal.aborted) throw new Error('Setup cancelled');
        this.state = {
          status: 'installing',
          presetId: preset.id,
          model: preset.repo,
          progress: dlEnd,
          message: `Extracting ${item.filename}…`,
        };
        await extractArchive(tmpArchive, item.archive, installDir, signal);
        this.state = {
          status: 'installing',
          presetId: preset.id,
          model: preset.repo,
          progress: endPct,
          message: `Extracted ${item.filename}`,
        };
      } finally {
        rmSync(tmpArchive, { force: true });
      }
    };

    await downloadAndExtract(asset.base, `Downloading ollaya ${OLLAYA_RELEASE_TAG} (${asset.gpuLabel})…`, 4, asset.addon ? 26 : 36);
    if (asset.addon) {
      // GPU runtime overlay (e.g. MLX Metal / CUDA / ROCm); non-fatal if unavailable so CPU fallback still works.
      await downloadAndExtract(asset.addon, `Downloading ${asset.gpuLabel} runtime overlay…`, 27, 38).catch((err: unknown) => {
        if (signal.aborted || this.runId !== myRun) throw err;
        console.warn('[decision-setup] GPU overlay download skipped:', (err as Error).message);
      });
    }

    const bin = findBinaryRecursive(installDir, targetName);
    if (!bin) throw new Error(`Downloaded archive did not contain ${targetName}`);
    if (process.platform !== 'win32') chmodSync(bin, 0o755);
    return { bin, gpuLabel: asset.gpuLabel };
  }

  private async spawnOllayaDaemon(
    myRun: number,
    root: string,
    modelsDir: string,
    bin: string,
    gpuLabel: string,
    preset: (typeof DECISION_MODEL_PRESETS)[number],
    model: string,
    signal: AbortSignal,
  ): Promise<{
    child: ChildProcess;
    running: { url: string; bin: string; gpuLabel: string; host: string; modelsDir: string };
    stderrTail: () => string;
  }> {
    const port = await this.deps.freePort();
    if (this.runId !== myRun || signal.aborted) throw new Error('Setup cancelled');
    const host = `127.0.0.1:${port}`;
    const url = `http://${host}`;
    const env = applyToolTelemetryEnv({ ...process.env, OLLAYA_HOST: host, OLLAYA_MODELS: modelsDir });

    this.state = {
      status: 'starting',
      presetId: preset.id,
      url,
      model,
      progress: 40,
      message: `Starting ollaya daemon (${gpuLabel}) on ${url}…`,
    };

    const stderrChunks: string[] = [];
    const stderrTail = () => stderrChunks.join('').trim().slice(-240);
    let spawnErr: Error | undefined;
    const child = this.deps.spawn(bin, ['serve'], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
    child.on('error', (err) => {
      spawnErr = err;
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderrChunks.length < 20) stderrChunks.push(d.toString('utf8'));
    });
    this.proc = child;
    this.attachExitCleanup();
    child.on('exit', () => {
      if (this.proc === child) {
        this.proc = undefined;
        this.running = undefined;
        this.detachExitCleanup();
        if (this.state.status === 'ready') {
          this.state = { status: 'idle' };
        }
      }
    });

    try {
      await waitForOllaya(url, child, () => spawnErr, signal, 45_000, this.deps.fetch, this.deps.pollIntervalMs);
      if (this.runId !== myRun || signal.aborted) {
        if (isProcAlive(child)) child.kill('SIGTERM');
        throw new Error('Setup cancelled');
      }
      const running = { url, bin, gpuLabel, host, modelsDir };
      this.running = running;
      return { child, running, stderrTail };
    } catch (err) {
      if (isProcAlive(child)) child.kill('SIGTERM');
      if (this.proc === child) {
        this.proc = undefined;
        this.running = undefined;
        this.detachExitCleanup();
      }
      const tail = stderrTail();
      throw new Error(tail ? `${(err as Error).message}: ${tail}` : (err as Error).message);
    }
  }

  private async warmUpModel(
    myRun: number,
    preset: (typeof DECISION_MODEL_PRESETS)[number],
    model: string,
    url: string,
    signal: AbortSignal,
    baseProgress = 96,
  ): Promise<number> {
    // Warm up model weights in RAM/GPU with a dry-run /v1/systemone call so the very first user
    // question runs at hot latency (~30–40ms) and any runtime/model failure surfaces immediately.
    const warmupTargets = warmupTargetsFor(model);
    let lastWarmMs = 0;
    for (let i = 0; i < warmupTargets.length; i++) {
      if (this.runId !== myRun || signal.aborted) throw new Error('Setup cancelled');
      const target = warmupTargets[i]!;
      this.state = {
        status: 'starting',
        presetId: preset.id,
        url,
        model,
        progress: Math.min(99, baseProgress + i * Math.max(2, Math.floor((99 - baseProgress) / warmupTargets.length))),
        message: `Warming up ${target}…`,
      };
      const warm = await this.deps.testEndpoint({ backend: 'systemone', url, systemoneModel: target }, signal, undefined, 60_000);
      if (this.runId !== myRun || signal.aborted) throw new Error('Setup cancelled');
      if (!warm.ok) {
        throw new Error(`Model warm-up failed for ${target}: ${warm.error}`);
      }
      lastWarmMs = warm.latencyMs;
    }
    return lastWarmMs;
  }

  private async runSetup(
    myRun: number,
    preset: (typeof DECISION_MODEL_PRESETS)[number],
    settings: SettingsStore,
    signal: AbortSignal,
  ): Promise<void> {
    const root = join(this.dataDir, 'decision-model');
    const modelsDir = join(root, 'models');
    mkdirSync(modelsDir, { recursive: true });

    const { bin, gpuLabel } = await this.ensureOllayaBinary(myRun, root, preset, signal);
    if (this.runId !== myRun || signal.aborted) return;

    const { child, running, stderrTail } = await this.spawnOllayaDaemon(myRun, root, modelsDir, bin, gpuLabel, preset, preset.repo, signal);
    if (this.runId !== myRun || signal.aborted) return;
    try {
      await this.pullAndConnect(myRun, preset, settings, signal, running, 45);
    } catch (err) {
      this.cleanupOwnedChild(child, myRun);
      const tail = stderrTail();
      throw new Error(tail ? `${(err as Error).message}: ${tail}` : (err as Error).message);
    }
  }

  private async pullAndConnect(
    myRun: number,
    preset: (typeof DECISION_MODEL_PRESETS)[number],
    settings: SettingsStore,
    signal: AbortSignal,
    running: { url: string; bin: string; gpuLabel: string; host: string; modelsDir: string },
    startPct: number,
  ): Promise<void> {
    const root = join(this.dataDir, 'decision-model');
    const env = applyToolTelemetryEnv({ ...process.env, OLLAYA_HOST: running.host, OLLAYA_MODELS: running.modelsDir });
    this.state = {
      status: 'starting',
      presetId: preset.id,
      url: running.url,
      model: preset.repo,
      progress: startPct,
      message: `Pulling ${preset.repo}…`,
    };
    let lastPullPct = startPct;
    const span = 95 - startPct;
    await pullModelWithProgress(running.url, running.bin, preset.repo, root, env, signal, (ratio, detail) => {
      if (this.runId !== myRun || signal.aborted) return;
      const pct = ratio !== undefined ? Math.round(startPct + ratio * span) : lastPullPct;
      lastPullPct = pct;
      this.state = {
        status: 'starting',
        presetId: preset.id,
        url: running.url,
        model: preset.repo,
        progress: pct,
        message: `Pulling ${preset.repo}… ${detail}`,
      };
    });

    if (this.runId !== myRun || signal.aborted) return;

    const lastWarmMs = await this.warmUpModel(myRun, preset, preset.repo, running.url, signal, 96);
    if (this.runId !== myRun || signal.aborted) return;

    const prev = settings.labs().decision;
    settings.setDecision({
      backend: 'systemone',
      presetId: preset.id,
      url: running.url,
      systemoneModel: preset.repo,
      minConfidence: prev?.minConfidence ?? DEFAULT_DECISION_CONFIDENCE,
      ...(prev?.gates ? { gates: prev.gates } : {}),
    });

    this.state = {
      status: 'ready',
      presetId: preset.id,
      url: running.url,
      model: preset.repo,
      progress: 100,
      message: `Connected to ${preset.name} via ollaya (${running.gpuLabel}) on ${running.url} (warmed up in ${lastWarmMs} ms)`,
    };
  }
}
