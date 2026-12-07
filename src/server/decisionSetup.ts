import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import {
  DECISION_MODEL_PRESETS,
  DEFAULT_DECISION_CONFIDENCE,
  type DecisionHardwareInfo,
  type DecisionPresetId,
  type DecisionSetupStatus,
} from '../shared/types';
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

async function downloadFile(url: string, dest: string, signal: AbortSignal): Promise<void> {
  const timeout = AbortSignal.timeout(180_000);
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.any([signal, timeout]) });
  if (!res.ok || !res.body) throw new Error(`Failed to download ${url} (HTTP ${res.status})`);
  await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(dest), { signal });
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
  private activeAbort: AbortController | undefined;
  private runId = 0;

  constructor(private dataDir = DATA_DIR) {}

  status(): DecisionSetupStatus {
    return { ...this.state };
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
    this.state = { status: 'idle' };
  }

  /**
   * Downloads `ollaya` (base binary + optional GPU runtime overlay if not already installed),
   * launches `ollaya serve` on `127.0.0.1`, pulls the selected open-source model, and saves the
   * connection in Settings automatically.
   */
  startSetup(presetId: DecisionPresetId, settings: SettingsStore): DecisionSetupStatus {
    const preset = DECISION_MODEL_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      throw new Error(`Unknown decision model preset: ${presetId}`);
    }
    this.stop();
    const myRun = this.runId;
    const ac = new AbortController();
    this.activeAbort = ac;
    this.state = {
      status: 'installing',
      presetId,
      model: preset.repo,
      message: `Checking ollaya runtime for ${preset.name}…`,
    };

    void this.runSetup(myRun, preset, settings, ac.signal).catch((err: unknown) => {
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

    const downloadAndExtract = async (item: OllayaArchive, label: string) => {
      this.state = {
        status: 'installing',
        presetId: preset.id,
        model: preset.repo,
        message: label,
      };
      const tmpArchive = join(root, `${item.filename}.${myRun}.tmp`);
      try {
        await downloadFile(`${OLLAYA_RELEASE_BASE}/${item.filename}`, tmpArchive, signal);
        if (this.runId !== myRun || signal.aborted) throw new Error('Setup cancelled');
        await extractArchive(tmpArchive, item.archive, installDir, signal);
      } finally {
        rmSync(tmpArchive, { force: true });
      }
    };

    await downloadAndExtract(asset.base, `Downloading ollaya ${OLLAYA_RELEASE_TAG} (${asset.gpuLabel})…`);
    if (asset.addon) {
      // GPU runtime overlay (e.g. MLX Metal / CUDA / ROCm); non-fatal if unavailable so CPU fallback still works.
      await downloadAndExtract(asset.addon, `Downloading ${asset.gpuLabel} runtime overlay…`).catch((err: unknown) => {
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
      if (this.proc === child) this.proc = undefined;
    });

    try {
      await waitForOllaya(url, child, () => spawnErr, signal);
      if (this.runId !== myRun || signal.aborted) {
        if (child.exitCode === null) child.kill('SIGTERM');
        return;
      }

      this.state = {
        status: 'starting',
        presetId: preset.id,
        url,
        model: preset.repo,
        message: `Pulling ${preset.repo}…`,
      };
      await execFileAsync(bin, ['pull', preset.repo], { cwd: root, env, timeout: 300_000, signal });
    } catch (err) {
      if (child.exitCode === null) child.kill('SIGTERM');
      const tail = stderrChunks.join('').trim().slice(-240);
      throw new Error(tail ? `${(err as Error).message}: ${tail}` : (err as Error).message);
    }

    if (this.runId !== myRun || signal.aborted) {
      if (child.exitCode === null) child.kill('SIGTERM');
      return;
    }

    const prev = settings.labs().decision;
    settings.setDecision({
      backend: 'systemone',
      presetId: preset.id,
      url,
      systemoneModel: preset.repo,
      minConfidence: prev?.minConfidence ?? DEFAULT_DECISION_CONFIDENCE,
      ...(prev?.gates ? { gates: prev.gates } : {}),
    });

    this.state = {
      status: 'ready',
      presetId: preset.id,
      url,
      model: preset.repo,
      message: `Connected to ${preset.name} via ollaya (${gpuLabel}) on ${url}`,
    };
  }
}
