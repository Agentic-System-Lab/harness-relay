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
  type DecisionPresetId,
  type DecisionSetupStatus,
  type InstalledDecisionModel,
} from '../shared/types';
import { testDecisionEndpoint } from './decisionModel';
import { DATA_DIR, type SettingsStore } from './settings';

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

export const OLLAYA_RELEASE_TAG = 'v0.18.0';
const OLLAYA_RELEASE_BASE = `https://github.com/ollaya-dev/ollaya/releases/download/${OLLAYA_RELEASE_TAG}`;

export interface OllayaArchive {
  filename: string;
  archive: 'tgz' | 'tar.zst' | 'zip';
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
      base: { filename: 'ollaya-darwin-arm64.tgz', archive: 'tgz' },
      addon: { filename: 'ollaya-darwin-arm64-mlx.tgz', archive: 'tgz' },
      gpuLabel: 'Apple Silicon (Metal/MLX)',
    };
  }
  if (platform === 'linux' && arch === 'x64') {
    return {
      base: { filename: 'ollaya-linux-amd64.tar.zst', archive: 'tar.zst' },
      ...(gpu === 'nvidia'
        ? { addon: { filename: 'ollaya-linux-amd64-cuda.tar.zst', archive: 'tar.zst' as const }, gpuLabel: 'NVIDIA CUDA' }
        : gpu === 'rocm'
          ? { addon: { filename: 'ollaya-linux-amd64-rocm.tar.zst', archive: 'tar.zst' as const }, gpuLabel: 'AMD ROCm' }
          : { gpuLabel: 'CPU' }),
    };
  }
  if (platform === 'linux' && arch === 'arm64') {
    return {
      base: { filename: 'ollaya-linux-arm64.tar.zst', archive: 'tar.zst' },
      ...(gpu === 'nvidia'
        ? { addon: { filename: 'ollaya-linux-arm64-cuda.tar.zst', archive: 'tar.zst' as const }, gpuLabel: 'NVIDIA CUDA' }
        : { gpuLabel: 'CPU' }),
    };
  }
  if (platform === 'win32' && arch === 'x64') {
    return {
      base: { filename: 'ollaya-windows-amd64.zip', archive: 'zip' },
      ...(gpu === 'nvidia'
        ? { addon: { filename: 'ollaya-windows-amd64-cuda.zip', archive: 'zip' as const }, gpuLabel: 'NVIDIA CUDA' }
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

async function downloadFile(
  url: string,
  dest: string,
  signal: AbortSignal,
  onProgress?: (received: number, total: number) => void,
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
    const res = await fetch(url, { redirect: 'follow', signal: combined });
    if (!res.ok || !res.body) throw new Error(`Failed to download ${url} (HTTP ${res.status})`);
    const total = Number(res.headers.get('content-length') ?? 0) || 0;
    let received = 0;
    let lastEmit = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bump();
        received += chunk.length;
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
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -Path '${archivePath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
        ],
        { timeout: 60_000, signal },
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
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal.aborted) throw new Error('Setup cancelled');
    const spawnErr = getSpawnError();
    if (spawnErr) throw new Error(`Failed to start ollaya: ${spawnErr.message}`);
    if (proc.exitCode !== null) {
      throw new Error(`ollaya serve exited early (code ${proc.exitCode})`);
    }
    try {
      const res = await fetch(`${url}/api/version`, { signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) });
      if (res.ok) return;
    } catch {
      /* daemon starting */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('Timed out waiting for ollaya serve to become ready');
}

export class DecisionModelManager {
  private state: DecisionSetupStatus = { status: 'idle' };
  private proc: ChildProcess | undefined;
  private running: { url: string; bin: string; gpuLabel: string; host: string; modelsDir: string } | undefined;
  private activeAbort: AbortController | undefined;
  private runId = 0;

  constructor(private dataDir = DATA_DIR) {}

  status(): DecisionSetupStatus {
    return { ...this.state };
  }

  private managedBinary(): string | undefined {
    const targetName = process.platform === 'win32' ? 'ollaya.exe' : 'ollaya';
    return findBinaryRecursive(join(this.dataDir, 'decision-model', 'runtime'), targetName);
  }

  /** Inspects disk for Harness Relay's managed `ollaya` binary and downloaded models. */
  async inspect(): Promise<{ runtimeInstalled: boolean; installedModels: InstalledDecisionModel[] }> {
    const root = join(this.dataDir, 'decision-model');
    const modelsDir = join(root, 'models');
    const managed = this.managedBinary();
    const bin = managed ?? (await findOllayaOnPath());
    let installedModels: InstalledDecisionModel[] = [];
    if (bin && existsSync(modelsDir)) {
      try {
        const { stdout } = await execFileAsync(bin, ['list'], {
          cwd: root,
          env: { ...process.env, OLLAYA_MODELS: modelsDir },
          timeout: 5_000,
        });
        installedModels = parseOllayaListOutput(stdout);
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
    const bin = this.managedBinary() ?? (await findOllayaOnPath());
    if (!bin) throw new Error('ollaya is not installed');
    await execFileAsync(bin, ['rm', trimmed], {
      cwd: root,
      env: { ...process.env, OLLAYA_MODELS: modelsDir },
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
    if (this.proc && this.proc.exitCode === null) {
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
    const reuse = this.proc && this.proc.exitCode === null && this.running ? this.running : undefined;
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

    void job.catch((err: unknown) => {
      if (this.runId !== myRun) return;
      this.state = {
        status: 'error',
        presetId,
        model: preset.repo,
        error: (err as Error).message.slice(0, 400),
      };
    });

    return this.status();
  }

  private async ensureOllayaBinary(
    myRun: number,
    root: string,
    preset: (typeof DECISION_MODEL_PRESETS)[number],
    signal: AbortSignal,
  ): Promise<{ bin: string; gpuLabel: string }> {
    const onPath = await findOllayaOnPath();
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
        await downloadFile(`${OLLAYA_RELEASE_BASE}/${item.filename}`, tmpArchive, signal, (received, total) => {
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
        });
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

    const port = await findFreePort();
    const host = `127.0.0.1:${port}`;
    const url = `http://${host}`;
    const env = { ...process.env, OLLAYA_HOST: host, OLLAYA_MODELS: modelsDir };

    this.state = {
      status: 'starting',
      presetId: preset.id,
      url,
      model: preset.repo,
      progress: 40,
      message: `Starting ollaya daemon (${gpuLabel}) on ${url}…`,
    };

    const stderrChunks: string[] = [];
    let spawnErr: Error | undefined;
    const child = spawn(bin, ['serve'], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
    child.on('error', (err) => {
      spawnErr = err;
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderrChunks.length < 20) stderrChunks.push(d.toString('utf8'));
    });
    this.proc = child;
    child.on('exit', () => {
      if (this.proc === child) {
        this.proc = undefined;
        this.running = undefined;
      }
    });

    try {
      await waitForOllaya(url, child, () => spawnErr, signal);
      if (this.runId !== myRun || signal.aborted) {
        if (child.exitCode === null) child.kill('SIGTERM');
        return;
      }
      const running = { url, bin, gpuLabel, host, modelsDir };
      this.running = running;
      await this.pullAndConnect(myRun, preset, settings, signal, running, 45);
    } catch (err) {
      if (child.exitCode === null) child.kill('SIGTERM');
      this.running = undefined;
      const tail = stderrChunks.join('').trim().slice(-240);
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
    const env = { ...process.env, OLLAYA_HOST: running.host, OLLAYA_MODELS: running.modelsDir };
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

    // Warm up model weights in RAM/GPU with a dry-run /v1/systemone call so the very first user
    // question runs at hot latency (~30–40ms) and any runtime/model failure surfaces immediately.
    const warmupTargets = preset.repo === 'laya' ? ['laya:multilingual', 'laya:en'] : [preset.repo];
    let lastWarmMs = 0;
    for (let i = 0; i < warmupTargets.length; i++) {
      if (this.runId !== myRun || signal.aborted) return;
      const target = warmupTargets[i]!;
      this.state = {
        status: 'starting',
        presetId: preset.id,
        url: running.url,
        model: preset.repo,
        progress: 96 + Math.min(3, i * 2),
        message: `Warming up ${target}…`,
      };
      const warm = await testDecisionEndpoint(
        { backend: 'systemone', url: running.url, systemoneModel: target },
        signal,
        undefined,
        60_000,
      );
      if (this.runId !== myRun || signal.aborted) return;
      if (!warm.ok) {
        throw new Error(`Model warm-up failed for ${target}: ${warm.error}`);
      }
      lastWarmMs = warm.latencyMs;
    }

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
