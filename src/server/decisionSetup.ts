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
 * macOS (Apple Silicon Metal/MLX), Windows (Vulkan/CUDA), and Linux (CUDA/CPU).
 *
 * Mirrors `voice.ts`'s `whisper.cpp` pattern: reuses `ollaya` on PATH if present, otherwise
 * downloads the matching release binary into `<dataDir>/decision-model/bin/`, launches
 * `ollaya serve` bound strictly to `127.0.0.1:<ephemeralPort>`, pulls the chosen model via
 * `ollaya pull <model>`, and saves the connection in Settings automatically.
 */

export const OLLAYA_RELEASE_TAG = 'v0.18.0';
const OLLAYA_RELEASE_BASE = `https://github.com/ollaya-dev/ollaya/releases/download/${OLLAYA_RELEASE_TAG}`;

export interface OllayaAssetSpec {
  filename: string;
  archive: 'tgz' | 'tar.zst' | 'zip';
  gpuLabel: string;
}

/** Picks the best standalone `ollaya` release asset for the current OS, arch, and GPU. */
export function selectOllayaAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  hasNvidia = false,
): OllayaAssetSpec | undefined {
  if (platform === 'darwin' && arch === 'arm64') {
    return { filename: 'ollaya-darwin-arm64-mlx.tgz', archive: 'tgz', gpuLabel: 'Apple Silicon (Metal/MLX)' };
  }
  if (platform === 'linux' && arch === 'x64') {
    return hasNvidia
      ? { filename: 'ollaya-linux-amd64-cuda.tar.zst', archive: 'tar.zst', gpuLabel: 'NVIDIA CUDA' }
      : { filename: 'ollaya-linux-amd64.tar.zst', archive: 'tar.zst', gpuLabel: 'CPU' };
  }
  if (platform === 'linux' && arch === 'arm64') {
    return hasNvidia
      ? { filename: 'ollaya-linux-arm64-cuda.tar.zst', archive: 'tar.zst', gpuLabel: 'NVIDIA CUDA' }
      : { filename: 'ollaya-linux-arm64.tar.zst', archive: 'tar.zst', gpuLabel: 'CPU' };
  }
  if (platform === 'win32' && arch === 'x64') {
    return hasNvidia
      ? { filename: 'ollaya-windows-amd64-cuda.zip', archive: 'zip', gpuLabel: 'NVIDIA CUDA' }
      : { filename: 'ollaya-windows-amd64.zip', archive: 'zip', gpuLabel: 'Vulkan GPU / CPU' };
  }
  return undefined;
}

/** Recommended default preset: `winnow-e4b` when a GPU is detected, otherwise `laya-auto` (Laya Auto Router). */
export function recommendedDecisionPreset(hasGpu: boolean): DecisionPresetId {
  return hasGpu ? 'winnow-e4b' : 'laya-auto';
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

async function detectNvidiaGpu(): Promise<boolean> {
  if (process.platform === 'darwin') return false;
  return execFileAsync('nvidia-smi', ['-L'], { timeout: 3000 })
    .then(() => true)
    .catch(() => false);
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

async function downloadFile(url: string, dest: string): Promise<void> {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) });
  if (!res.ok || !res.body) throw new Error(`Failed to download ${url} (HTTP ${res.status})`);
  await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(dest));
}

async function extractArchive(archivePath: string, archiveType: OllayaAssetSpec['archive'], destDir: string): Promise<void> {
  mkdirSync(destDir, { recursive: true });
  if (archiveType === 'tgz') {
    await execFileAsync('tar', ['-xzf', archivePath, '-C', destDir], { timeout: 60_000 });
  } else if (archiveType === 'tar.zst') {
    await execFileAsync('tar', ['--zstd', '-xf', archivePath, '-C', destDir], { timeout: 60_000 });
  } else {
    if (process.platform === 'win32') {
      await execFileAsync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -Path '${archivePath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
        ],
        { timeout: 60_000 },
      );
    } else {
      await execFileAsync('unzip', ['-o', archivePath, '-d', destDir], { timeout: 60_000 });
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

async function waitForOllaya(url: string, proc: ChildProcess, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`ollaya serve exited early (code ${proc.exitCode})`);
    }
    try {
      const res = await fetch(`${url}/api/version`, { signal: AbortSignal.timeout(1500) });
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
  private runId = 0;

  constructor(private dataDir = DATA_DIR) {}

  status(): DecisionSetupStatus {
    return { ...this.state };
  }

  stop(): void {
    this.runId++;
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
   * Downloads `ollaya` (if not already installed), launches `ollaya serve` on `127.0.0.1`,
   * pulls the selected open-source model, and saves the connection in Settings automatically.
   */
  startSetup(presetId: DecisionPresetId, settings: SettingsStore): DecisionSetupStatus {
    const preset = DECISION_MODEL_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      throw new Error(`Unknown decision model preset: ${presetId}`);
    }
    this.stop();
    const myRun = this.runId;
    this.state = {
      status: 'installing',
      presetId,
      model: preset.repo,
      message: `Checking ollaya runtime for ${preset.name}…`,
    };

    void this.runSetup(myRun, preset, settings).catch((err: unknown) => {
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
  ): Promise<{ bin: string; gpuLabel: string }> {
    const onPath = await findOllayaOnPath();
    if (onPath) return { bin: onPath, gpuLabel: 'system ollaya' };

    const targetName = process.platform === 'win32' ? 'ollaya.exe' : 'ollaya';
    const binDir = join(root, 'bin');
    const existing = findBinaryRecursive(binDir, targetName);
    if (existing) return { bin: existing, gpuLabel: 'managed ollaya' };

    const hasNvidia = await detectNvidiaGpu();
    const asset = selectOllayaAsset(process.platform, process.arch, hasNvidia);
    if (!asset) {
      throw new Error(
        `No prebuilt ollaya binary for ${process.platform}/${process.arch}. Install ollaya manually or use a custom SystemOne endpoint.`,
      );
    }

    this.state = {
      status: 'installing',
      presetId: preset.id,
      model: preset.repo,
      message: `Downloading ollaya ${OLLAYA_RELEASE_TAG} (${asset.gpuLabel})…`,
    };
    const archivePath = join(root, asset.filename);
    try {
      await downloadFile(`${OLLAYA_RELEASE_BASE}/${asset.filename}`, archivePath);
      if (this.runId !== myRun) throw new Error('cancelled');
      await extractArchive(archivePath, asset.archive, binDir);
    } finally {
      rmSync(archivePath, { force: true });
    }

    const bin = findBinaryRecursive(binDir, targetName);
    if (!bin) throw new Error(`Downloaded archive did not contain ${targetName}`);
    if (process.platform !== 'win32') chmodSync(bin, 0o755);
    return { bin, gpuLabel: asset.gpuLabel };
  }

  private async runSetup(myRun: number, preset: (typeof DECISION_MODEL_PRESETS)[number], settings: SettingsStore): Promise<void> {
    const root = join(this.dataDir, 'decision-model');
    const modelsDir = join(root, 'models');
    mkdirSync(modelsDir, { recursive: true });

    const { bin, gpuLabel } = await this.ensureOllayaBinary(myRun, root, preset);
    if (this.runId !== myRun) return;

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
    const child = spawn(bin, ['serve'], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderrChunks.length < 20) stderrChunks.push(d.toString('utf8'));
    });
    this.proc = child;
    child.on('exit', () => {
      if (this.proc === child) this.proc = undefined;
    });

    try {
      await waitForOllaya(url, child);
      if (this.runId !== myRun) {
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
      await execFileAsync(bin, ['pull', preset.repo], { cwd: root, env, timeout: 300_000 });
    } catch (err) {
      if (child.exitCode === null) child.kill('SIGTERM');
      const tail = stderrChunks.join('').trim().slice(-240);
      throw new Error(tail ? `${(err as Error).message}: ${tail}` : (err as Error).message);
    }

    if (this.runId !== myRun) {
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
