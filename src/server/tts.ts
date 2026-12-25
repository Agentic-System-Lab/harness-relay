import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import {
  assignCloudVoice,
  assignKokoroSpeakerId,
  assignMlxKokoroVoice,
  buildOralBriefingContext,
  containsLikelySecret,
  detectTextLang,
  normalizeForKokoro,
  scrubSecretsForSpeech,
  ttsBriefingRoute,
  ttsCloudMaySend,
  ttsInstallGate,
  ttsInstallMayPublish,
  ttsLocalExecRoute,
  ttsLocalFailureKind,
  ttsSelectLocalBackend,
  ttsWarmupShouldRun,
} from '../shared/speechScript';
import { SHERPA_RELEASE_TAG } from '../shared/toolVersions';
import {
  API_BACKEND_LABEL,
  TTS_LOCAL_MODELS,
  TTS_MAX_CHARS,
  TTS_OPENAI_MODELS,
  TTS_OPENAI_VOICES,
  type ChatMessage,
  type Lang,
  type LoginState,
  type TtsBriefingModelOption,
  type TtsBriefingResult,
  type TtsBriefingStatus,
  type TtsCloudBackend,
  type TtsCloudStatus,
  type TtsHardwareInfo,
  type TtsJobStep,
  type TtsJobView,
  type TtsLocalBackendId,
  type TtsLocalBackendInfo,
  type TtsLocalEngineInfo,
  type TtsLocalModelId,
  type TtsSettingsUpdate,
  type TtsStatus,
  type TtsWarmupState,
  type TtsWarmupStatus,
} from '../shared/types';
import { API_BACKEND_HOST } from './backends';
import { CONFIG } from './config';
import { HttpError } from './errors';
import { fileExists, findOnPath } from './executable';
import { currentLang, t } from './i18n';
import { llmComplete, llmTarget, type LlmRequest, type LlmTarget } from './llmQuery';
import { pinnedSend, resolveAddresses, SYSTEM_NET, type McpNet } from './oauth/net';
import { runProcess, runSync, tail, type SpawnOptions, type SpawnResult } from './process';
import { relayTmpDir, RUN_TMP_PREFIXES, voiceFolder } from './protect';
import { isLocalHost, localAddresses, relayPorts } from './relaySandbox';
import type { SettingsStore } from './settings';
import {
  findPythonForTtsWorker,
  LocalTtsWorker,
  LocalWorkerError,
  MLX_KOKORO_MODEL_ID,
  MLX_KOKORO_MODEL_REVISION,
  MlxTtsWorker,
  sherpaCApiLibPath,
  WORKER_IDLE_MS,
  type LocalTtsWorkerInit,
  type MlxTtsWorkerInit,
} from './ttsWorker';
import { expandPath } from './validate';

/*
 * Voice output (TTS) & spoken oral briefings:
 *   - Phase 1: Browser Web Speech API (`mode: 'browser'`) — zero-install client-side fallback.
 *   - Phase 2: Cloud OpenAI-compatible `/audio/speech` (`mode: 'cloud'`) using Settings → Members → Model connections
 *              over host-pinned, no-redirect `pinnedSend()` with server-side API keys and secret-scrubbing gates.
 *   - Phase 3: Optional local neural TTS (`mode: 'local'`) via pinned `k2-fsa/sherpa-onnx` (`sherpa-onnx-offline-tts`)
 *              and Kokoro v1.1 multi-lang (zh+en, 103 speakers) downloaded with SHA-256 verification; plus spoken
 *              oral round briefings (`POST /api/conversations/:id/briefing`) via `llmComplete()` with rule-based fallback.
 */

export const TTS_SHERPA_TAG = SHERPA_RELEASE_TAG;
export const TTS_SHERPA_RELEASE_BASE = `https://github.com/k2-fsa/sherpa-onnx/releases/download/${TTS_SHERPA_TAG}`;
export const TTS_MODEL_RELEASE_BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models';

export interface TtsSherpaBuild {
  asset: string;
  size: number;
  sha256: string;
  /** Path to `sherpa-onnx-offline-tts(.exe)` inside the extracted archive. */
  bin: string;
  /** Shared-library directory inside the archive (`../lib` relative to `bin`). */
  libDir: string;
}

export const TTS_SHERPA_BUILDS: Record<string, TtsSherpaBuild> = {
  'darwin-arm64': {
    asset: `sherpa-onnx-${TTS_SHERPA_TAG}-osx-arm64-shared.tar.bz2`,
    size: 21_914_267,
    sha256: '14afb4ed15dc4f376c69be5a795039824e47f5ffcfc2488556f796ecaf420d07',
    bin: `sherpa-onnx-${TTS_SHERPA_TAG}-osx-arm64-shared/bin/sherpa-onnx-offline-tts`,
    libDir: `sherpa-onnx-${TTS_SHERPA_TAG}-osx-arm64-shared/lib`,
  },
  'darwin-x64': {
    asset: `sherpa-onnx-${TTS_SHERPA_TAG}-osx-x64-shared.tar.bz2`,
    size: 24_628_586,
    sha256: '8fdd4f2c4dcda061437f68b292ebee9f3be1f3ab0f533cbbd20be9730dae68f0',
    bin: `sherpa-onnx-${TTS_SHERPA_TAG}-osx-x64-shared/bin/sherpa-onnx-offline-tts`,
    libDir: `sherpa-onnx-${TTS_SHERPA_TAG}-osx-x64-shared/lib`,
  },
  'linux-x64': {
    asset: `sherpa-onnx-${TTS_SHERPA_TAG}-linux-x64-shared.tar.bz2`,
    size: 29_936_514,
    sha256: '615b1bf0140bf09051c15fde6579e48543696352ebd477217d2e69b49d9aec13',
    bin: `sherpa-onnx-${TTS_SHERPA_TAG}-linux-x64-shared/bin/sherpa-onnx-offline-tts`,
    libDir: `sherpa-onnx-${TTS_SHERPA_TAG}-linux-x64-shared/lib`,
  },
  'linux-arm64': {
    asset: `sherpa-onnx-${TTS_SHERPA_TAG}-linux-aarch64-shared-cpu.tar.bz2`,
    size: 29_516_176,
    sha256: 'c42748225180235bdd4ba10f8c4575b54beb8d5b26a5303bb3051026a0fe4e53',
    bin: `sherpa-onnx-${TTS_SHERPA_TAG}-linux-aarch64-shared-cpu/bin/sherpa-onnx-offline-tts`,
    libDir: `sherpa-onnx-${TTS_SHERPA_TAG}-linux-aarch64-shared-cpu/lib`,
  },
  'win32-x64': {
    asset: `sherpa-onnx-${TTS_SHERPA_TAG}-win-x64-shared-MD-Release.tar.bz2`,
    size: 27_162_680,
    sha256: 'dd1eea0b1f88733aefebd8397412b7f17d00fa1d44140f4c69d11f060c0156d5',
    bin: `sherpa-onnx-${TTS_SHERPA_TAG}-win-x64-shared-MD-Release/bin/sherpa-onnx-offline-tts.exe`,
    libDir: `sherpa-onnx-${TTS_SHERPA_TAG}-win-x64-shared-MD-Release/lib`,
  },
  'win32-arm64': {
    asset: `sherpa-onnx-${TTS_SHERPA_TAG}-win-arm64-shared-MD-Release.tar.bz2`,
    size: 25_332_370,
    sha256: '8ef2ef398704a254aa46c2118ce23cae155ca44f567d7e407cf8d98a659c6b749',
    bin: `sherpa-onnx-${TTS_SHERPA_TAG}-win-arm64-shared-MD-Release/bin/sherpa-onnx-offline-tts.exe`,
    libDir: `sherpa-onnx-${TTS_SHERPA_TAG}-win-arm64-shared-MD-Release/lib`,
  },
};

/**
 * Checks whether Linux/WSL2 user-space CUDA Runtime + cuBLAS + cuDNN 9 shared libraries required by
 * `sherpa-onnx` v2.0.3 GPU builds are present via `ldconfig -p` output or library directories.
 */
export function hasLinuxCudaRuntimeLibs(
  cudaMajor: 12 | 13,
  opts: {
    ldconfigOutput?: string;
    extraDirs?: readonly string[];
    checkFile?: (path: string) => boolean;
  },
): boolean {
  const required = [`libcudart.so.${cudaMajor}`, `libcublas.so.${cudaMajor}`, 'libcudnn.so.9'];
  const lines = (opts.ldconfigOutput ?? '').split('\n');
  const dirs = opts.extraDirs ?? [];
  const hasFile = opts.checkFile ?? fileExists;
  return required.every((lib) => {
    // Match exact library token at start of an `ldconfig -p` line and require x86-64 ABI when annotated.
    if (lines.some((line) => line.trimStart().startsWith(`${lib} `) && (!line.includes('(') || line.includes('x86-64')))) {
      return true;
    }
    return dirs.some((dir) => hasFile(join(dir, lib)));
  });
}

/** Pinned official `sherpa-onnx` v2.0.3 Linux x64 NVIDIA CUDA GPU shared archives. */
export const TTS_SHERPA_CUDA_BUILDS: Record<12 | 13, TtsSherpaBuild> = {
  12: {
    asset: `sherpa-onnx-${TTS_SHERPA_TAG}-cuda-12.x-cudnn-9.x-onnxruntime1.28.2-linux-x64-gpu.tar.bz2`,
    size: 396_153_128,
    sha256: '240afaa2788151d03be43da257c90c95400f298b8bc81e6934534cb97a25b483',
    bin: `sherpa-onnx-${TTS_SHERPA_TAG}-cuda-12.x-cudnn-9.x-onnxruntime1.28.2-linux-x64-gpu/bin/sherpa-onnx-offline-tts`,
    libDir: `sherpa-onnx-${TTS_SHERPA_TAG}-cuda-12.x-cudnn-9.x-onnxruntime1.28.2-linux-x64-gpu/lib`,
  },
  13: {
    asset: `sherpa-onnx-${TTS_SHERPA_TAG}-cuda-13.x-cudnn-9.x-onnxruntime1.28.2-linux-x64-gpu.tar.bz2`,
    size: 256_661_723,
    sha256: '2518e9d013436fcde8468c2e05f6d6e87e489b2d81de86bb57c6b2de7798bd55',
    bin: `sherpa-onnx-${TTS_SHERPA_TAG}-cuda-13.x-cudnn-9.x-onnxruntime1.28.2-linux-x64-gpu/bin/sherpa-onnx-offline-tts`,
    libDir: `sherpa-onnx-${TTS_SHERPA_TAG}-cuda-13.x-cudnn-9.x-onnxruntime1.28.2-linux-x64-gpu/lib`,
  },
};

/** Estimated disk footprint for isolated Apple Silicon MLX Metal venv (~540 MB) + Kokoro-82M-bf16 weights (~360 MB). */
export const TTS_MLX_ESTIMATED_BYTES = 900 * 1024 * 1024;
const TTS_MLX_VENV_BYTES = 540 * 1024 * 1024;
const TTS_MLX_WEIGHTS_BYTES = 360 * 1024 * 1024;
const MLX_AUDIO_PACKAGES = [
  'mlx-audio==0.6.13',
  'misaki[zh]==0.9.4',
  'espeakng-loader',
  'phonemizer-fork',
  'num2words',
  'spacy',
  'pip',
] as const;
const MLX_PREFETCH_SCRIPT =
  'import sys; from mlx_audio.tts.utils import load_model; load_model(sys.argv[1], revision=sys.argv[2]); print("ok")';
const MLX_OFFLINE_PROBE_SCRIPT =
  'import sys, wave, mlx_audio, misaki; from mlx_audio.tts.utils import load_model; load_model(sys.argv[1], revision=sys.argv[2]); print("ok")';

export interface TtsLocalModelSpec {
  asset: string;
  size: number;
  sha256: string;
  dirName: string;
  modelFile: string;
  repoUrl: string;
}

export const TTS_LOCAL_MODEL_SPECS: Record<TtsLocalModelId, TtsLocalModelSpec> = {
  'kokoro-int8-v1.1': {
    asset: 'kokoro-int8-multi-lang-v1_1.tar.bz2',
    size: 147_052_523,
    sha256: '259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c',
    dirName: 'kokoro-int8-multi-lang-v1_1',
    modelFile: 'model.int8.onnx',
    repoUrl: 'https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models',
  },
  'kokoro-v1.1': {
    asset: 'kokoro-multi-lang-v1_1.tar.bz2',
    size: 364_855_331,
    sha256: 'b78e1ac42b852e839cceaafbe88f66806bf5860992d1d7b9a3f2ad1198427aed',
    dirName: 'kokoro-multi-lang-v1_1',
    modelFile: 'model.onnx',
    repoUrl: 'https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models',
  },
};

const SPARE_BYTES = 256 * 1024 * 1024;
const SPEAK_TIMEOUT_MS = 60_000;
const WARM_AGAIN_MS = 10 * 60_000;
const WARMUP_TIMEOUT_MS = 45_000;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 32;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_BRIEFING_CACHE = 24;
const LOG_MAX = 32_000;

export interface TtsAudioResult {
  audio: Buffer;
  contentType: string;
  cached: boolean;
}

export interface TtsSpeakInput {
  text: string;
  speakerKey?: string;
  roster?: readonly string[];
  rate?: number;
  lang?: Lang;
  fromSecretCard?: boolean;
}

/** Injectable host boundaries for offline testing. */
export interface TtsHost {
  dir: string;
  provided: boolean;
  platform: NodeJS.Platform;
  arch: string;
  env: NodeJS.ProcessEnv;
  engineBaseUrl?: string;
  modelBaseUrl?: string;
  fetch: typeof fetch;
  run: (opts: SpawnOptions) => Promise<SpawnResult>;
  freeBytes: (dir: string) => number;
  net: McpNet;
  send: typeof pinnedSend;
  askBriefing: (target: LlmTarget, req: LlmRequest, signal?: AbortSignal) => Promise<{ text: string }>;
  /** Override Python 3 lookup for the resident C API / MLX worker (`null` disables, `undefined` auto-detects). */
  pythonBin?: string | null;
  /** Override `uv` lookup for isolated MLX venv creation (`null` disables `uv` and uses `python3 -m venv`). */
  uvBin?: string | null;
  /** Override detected platform/GPU hardware info (primarily for deterministic offline tests). */
  hardware?: TtsHardwareInfo;
  /** Override Linux/WSL2 user-space CUDA/cuDNN library probe (primarily for deterministic offline tests). */
  hasCudaLibs?: (cudaMajor: 12 | 13) => boolean;
  /** Override resident worker idle timeout in milliseconds (primarily for tests). */
  workerIdleMs?: number;
  /** Override per-chunk synthesis timeout in milliseconds (primarily for tests). */
  speakTimeoutMs?: number;
}

function defaultHost(): TtsHost {
  return {
    dir: join(voiceFolder(), 'tts'),
    provided: CONFIG.voiceProvided,
    platform: process.platform,
    arch: process.arch,
    env: process.env,
    fetch: (input, init) => fetch(input, init),
    run: runProcess,
    freeBytes: (dir) => {
      try {
        const s = statfsSync(dir);
        return s.bavail * s.bsize;
      } catch {
        return Number.MAX_SAFE_INTEGER;
      }
    },
    net: SYSTEM_NET,
    send: pinnedSend,
    askBriefing: (target, req, signal) => llmComplete(target, req, signal ?? new AbortController().signal),
  };
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

class TtsError extends Error {
  constructor(readonly render: () => string) {
    super(render());
  }
}

class TtsInstallJob {
  readonly id = randomUUID();
  readonly startedAt = Date.now();
  readonly abort = new AbortController();
  state: LoginState = 'running';
  step: TtsJobStep;
  received?: number;
  total?: number;
  bytesPerSecond?: number;
  finishedAt?: number;
  log = '';
  private renderError?: () => string;
  private dlStart = 0;

  constructor(
    readonly model: TtsLocalModelId,
    readonly backend: TtsLocalBackendId,
    readonly steps: TtsJobStep[],
  ) {
    this.step = steps[0]!;
  }

  begin(step: TtsJobStep): void {
    this.step = step;
    this.received = undefined;
    this.total = undefined;
    this.bytesPerSecond = undefined;
  }

  startDownload(total: number): void {
    this.received = 0;
    this.total = total;
    this.bytesPerSecond = undefined;
    this.dlStart = Date.now();
  }

  progress(received: number): void {
    this.received = received;
    const elapsed = (Date.now() - this.dlStart) / 1000;
    if (elapsed > 0.25) this.bytesPerSecond = Math.round(received / elapsed);
  }

  append(chunk: string): void {
    this.log += chunk;
    if (this.log.length > LOG_MAX) this.log = this.log.slice(-LOG_MAX);
  }

  finish(state: Exclude<LoginState, 'running'>, renderError?: () => string): void {
    this.state = state;
    this.finishedAt = Date.now();
    this.renderError = renderError;
  }

  view(): TtsJobView {
    return {
      id: this.id,
      model: this.model,
      backend: this.backend,
      state: this.state,
      steps: this.steps,
      step: this.step,
      received: this.received,
      total: this.total,
      bytesPerSecond: this.bytesPerSecond,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      log: this.log,
      error: this.renderError?.(),
    };
  }
}

interface CacheEntry {
  audio: Buffer;
  contentType: string;
}

const DEFAULT_BRIEFING_MODELS: Record<'openai' | 'anthropic' | 'xai', string> = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-haiku-4-5',
  xai: 'grok-3-mini',
};

function suggestedCloudTtsModels(endpointModels: readonly string[]): string[] {
  const ttsLike = endpointModels.filter((m) => /tts|speech|kokoro|orpheus|audio|voice/i.test(m));
  return Array.from(new Set([...ttsLike, ...TTS_OPENAI_MODELS]));
}

export class TtsService {
  private readonly host: TtsHost;
  private job?: TtsInstallJob;
  private readonly audioCache = new Map<string, CacheEntry>();
  private cacheBytes = 0;
  private readonly briefingCache = new Map<string, TtsBriefingResult>();
  private warming?: Promise<void>;
  private warmAbort?: AbortController;
  private warmModel?: TtsLocalModelId;
  private warmBackend?: TtsLocalBackendId;
  private warmedAt = 0;
  private warmedModel?: TtsLocalModelId;
  private warmedBackend?: TtsLocalBackendId;
  private warmupMs?: number;
  private warmupState: TtsWarmupState = 'idle';
  private warmupError?: string;
  private readonly worker: LocalTtsWorker;
  private readonly mlxWorker: MlxTtsWorker;
  private readonly brokenWorkers = new Set<string>();
  private localQueue: Promise<void> = Promise.resolve();
  private cachedHardware?: TtsHardwareInfo;
  private cachedCudaLibs = new Map<12 | 13, { ok: boolean; at: number }>();

  constructor(
    private readonly settings: SettingsStore,
    host?: Partial<TtsHost>,
  ) {
    this.host = { ...defaultHost(), ...host };
    const idleMs = this.host.workerIdleMs ?? WORKER_IDLE_MS;
    this.worker = new LocalTtsWorker(this.host.run, idleMs);
    this.mlxWorker = new MlxTtsWorker(this.host.run, idleMs);
  }

  /**
   * Serializes local ONNX synthesis and warmup calls so concurrent chunks never fight over CPU cores.
   * Aborted waiters reject immediately without blocking behind an active synthesis or starving later callers.
   */
  private enqueueLocal<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
    if (signal?.aborted) return Promise.reject(new HttpError(503, t().ttsCancelled));
    const prev = this.localQueue;
    let release!: () => void;
    this.localQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    return new Promise<T>((resolve, reject) => {
      let abortedEarly = false;
      const onAbort = () => {
        abortedEarly = true;
        reject(new HttpError(503, t().ttsCancelled));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      void prev.then(async () => {
        signal?.removeEventListener('abort', onAbort);
        if (abortedEarly || signal?.aborted) {
          release();
          if (!abortedEarly) reject(new HttpError(503, t().ttsCancelled));
          return;
        }
        try {
          resolve(await fn());
        } catch (err) {
          reject(err);
        } finally {
          release();
        }
      });
    });
  }

  private resolvePythonBin(): string | undefined {
    return this.host.pythonBin === null ? undefined : (this.host.pythonBin ?? findPythonForTtsWorker(this.host.env, this.host.platform));
  }

  private resolveUvBin(): string | undefined {
    return this.host.uvBin === null ? undefined : (this.host.uvBin ?? findOnPath('uv', this.host.env, this.host.platform));
  }

  /** Detects GPU hardware once per service instance so local TTS can offer platform-appropriate accelerators. */
  private hardwareInfo(): TtsHardwareInfo {
    if (this.host.hardware) return this.host.hardware;
    const cached = this.cachedHardware;
    if (cached) {
      if (cached.gpu === 'cuda' && cached.cudaMajor) {
        // Re-evaluate CUDA runtime library readiness dynamically (respecting negative-cache TTL).
        const resolved = this.resolveCudaMajorWithLibs(cached.cudaMajor);
        return {
          ...cached,
          cudaMajor: resolved.major,
          gpuLabel: `NVIDIA CUDA (${resolved.major}.x)`,
          recommendedBackend: resolved.libsReady ? 'sherpa-cuda' : 'sherpa-cpu',
        };
      }
      return cached;
    }
    const { platform, arch, env } = this.host;
    const key = `${platform}-${arch}`;
    let info: TtsHardwareInfo;
    if (platform === 'darwin' && arch === 'arm64') {
      const hasMlxPython = Boolean(this.resolveUvBin() || this.resolvePythonBin());
      info = {
        platform: key,
        gpu: 'metal',
        gpuLabel: 'Apple Silicon (Metal / MLX)',
        recommendedBackend: hasMlxPython ? 'mlx-metal' : 'sherpa-cpu',
      };
    } else if (platform === 'linux' && platform === process.platform && arch === 'x64') {
      // Include /usr/lib/wsl/lib so NVIDIA CUDA on WSL2 is detected even in non-login shells.
      const smi = findOnPath('nvidia-smi', env, platform, ['/usr/lib/wsl/lib']);
      let driverMajor: 12 | 13 | undefined;
      let hasNvidia = false;
      if (smi) {
        try {
          const r = runSync(smi, [], { timeoutMs: 2500, env });
          if (r.status === 0 && r.stdout) {
            const m = /CUDA Version:\s*(\d+)/i.exec(r.stdout);
            const major = m ? Number(m[1]) : 0;
            if (major >= 12) {
              hasNvidia = true;
              driverMajor = major >= 13 ? 13 : 12;
            }
          }
        } catch {
          /* nvidia-smi probe unavailable */
        }
      }
      if (hasNvidia && driverMajor) {
        // Remember the highest driver-supported CUDA major; resolveCudaMajorWithLibs picks 12 when a CUDA 13
        // driver runs on a host with CUDA 12 Toolkit + cuDNN 9 installed.
        this.cachedHardware = {
          platform: key,
          gpu: 'cuda',
          gpuLabel: `NVIDIA CUDA (${driverMajor}.x)`,
          cudaMajor: driverMajor,
          recommendedBackend: 'sherpa-cpu',
        };
        const resolved = this.resolveCudaMajorWithLibs(driverMajor);
        return {
          ...this.cachedHardware,
          cudaMajor: resolved.major,
          gpuLabel: `NVIDIA CUDA (${resolved.major}.x)`,
          recommendedBackend: resolved.libsReady ? 'sherpa-cuda' : 'sherpa-cpu',
        };
      } else if (existsSync('/dev/kfd')) {
        info = { platform: key, gpu: 'rocm', gpuLabel: 'AMD ROCm (CPU TTS)', recommendedBackend: 'sherpa-cpu' };
      } else {
        info = { platform: key, gpu: 'none', gpuLabel: 'CPU', recommendedBackend: 'sherpa-cpu' };
      }
    } else {
      info = { platform: key, gpu: 'none', gpuLabel: 'CPU', recommendedBackend: 'sherpa-cpu' };
    }
    this.cachedHardware = info;
    return info;
  }

  /**
   * Resolves which CUDA major build to use for a driver supporting `driverMajor`:
   * CUDA 13 drivers run CUDA 12 Toolkits natively, so when CUDA 13 libs are absent we also check CUDA 12.
   */
  private resolveCudaMajorWithLibs(driverMajor: 12 | 13): { major: 12 | 13; libsReady: boolean } {
    if (this.hasLinuxCudaLibs(driverMajor)) return { major: driverMajor, libsReady: true };
    if (driverMajor === 13 && this.hasLinuxCudaLibs(12)) return { major: 12, libsReady: true };
    return { major: driverMajor, libsReady: false };
  }

  private get engineDir(): string {
    return join(this.host.dir, 'engine', TTS_SHERPA_TAG);
  }

  private get cudaEngineDir(): string {
    return join(this.host.dir, 'engine', `${TTS_SHERPA_TAG}-cuda`);
  }

  private get mlxDir(): string {
    return join(this.host.dir, 'mlx');
  }

  private get mlxPython(): string {
    return join(this.mlxDir, 'venv', 'bin', 'python');
  }

  private get mlxCacheDir(): string {
    return join(this.mlxDir, 'cache');
  }

  private get mlxReadyFile(): string {
    return join(this.mlxDir, '.ready');
  }

  private get mlxVenvReadyFile(): string {
    return join(this.mlxDir, '.venv-ready');
  }

  private hasMlxInstalled(): boolean {
    return fileExists(this.mlxPython) && fileExists(this.mlxReadyFile);
  }

  private mlxWorkerInit(): MlxTtsWorkerInit {
    const env: NodeJS.ProcessEnv = {
      ...this.host.env,
      HF_HOME: this.mlxCacheDir,
      HF_HUB_OFFLINE: '1',
      HF_HUB_DISABLE_TELEMETRY: '1',
      TOKENIZERS_PARALLELISM: 'false',
    };
    return {
      pythonBin: this.mlxPython,
      cwd: this.mlxDir,
      env,
      model: MLX_KOKORO_MODEL_ID,
      revision: MLX_KOKORO_MODEL_REVISION,
    };
  }

  private hasLinuxCudaLibs(cudaMajor: 12 | 13): boolean {
    if (this.host.hasCudaLibs) return this.host.hasCudaLibs(cudaMajor);
    const now = Date.now();
    const cached = this.cachedCudaLibs.get(cudaMajor);
    // Keep positive detections cached; expire negative detections after 30s so installing CUDA/cuDNN is picked up on refresh.
    if (cached && (cached.ok || now - cached.at < 30_000)) return cached.ok;
    if (this.host.platform !== 'linux' || this.host.platform !== process.platform || this.host.arch !== 'x64') {
      this.cachedCudaLibs.set(cudaMajor, { ok: false, at: now });
      return false;
    }
    let ldconfigOutput = '';
    const ldconfigBin = findOnPath('ldconfig', this.host.env, 'linux', ['/sbin', '/usr/sbin']);
    if (ldconfigBin) {
      try {
        const r = runSync(ldconfigBin, ['-p'], { timeoutMs: 2000, env: this.host.env });
        if (r.status === 0 && r.stdout) ldconfigOutput = r.stdout;
      } catch {
        /* ldconfig unavailable */
      }
    }
    const envDirs = (this.host.env.LD_LIBRARY_PATH ?? '').split(':').filter(Boolean);
    const extraDirs = [...envDirs, '/usr/local/cuda/lib64', `/usr/local/cuda-${cudaMajor}/lib64`, '/usr/lib/x86_64-linux-gnu'];
    const ok = hasLinuxCudaRuntimeLibs(cudaMajor, { ldconfigOutput, extraDirs });
    this.cachedCudaLibs.set(cudaMajor, { ok, at: now });
    return ok;
  }

  private cudaBuildForHost(): TtsSherpaBuild | undefined {
    const hw = this.hardwareInfo();
    if (this.host.platform !== 'linux' || this.host.arch !== 'x64' || hw.gpu !== 'cuda') return undefined;
    const { major } = this.resolveCudaMajorWithLibs(hw.cudaMajor === 13 ? 13 : 12);
    return TTS_SHERPA_CUDA_BUILDS[major];
  }

  private localCudaEngine(): TtsLocalEngineInfo {
    const hw = this.hardwareInfo();
    const build = this.cudaBuildForHost();
    if (!build) return { installed: false, supported: false };
    const { major, libsReady: hasLibs } = this.resolveCudaMajorWithLibs(hw.cudaMajor === 13 ? 13 : 12);
    const base: TtsLocalEngineInfo = {
      installed: false,
      supported: hasLibs,
      downloadSize: build.size,
      ...(!hasLibs ? { problem: t().ttsCudaLibsMissing(major) } : {}),
    };
    for (const candidate of [build, TTS_SHERPA_CUDA_BUILDS[12], TTS_SHERPA_CUDA_BUILDS[13]]) {
      const relayBin = join(this.cudaEngineDir, candidate.bin);
      if (fileExists(relayBin)) {
        return { ...base, installed: true, path: relayBin, source: 'relay', version: `${TTS_SHERPA_TAG}-cuda` };
      }
    }
    return base;
  }

  private localWorkerInit(
    engine: TtsLocalEngineInfo,
    modelId: TtsLocalModelId,
    dir: string,
    provider: 'cpu' | 'cuda' = 'cpu',
  ): { init?: LocalTtsWorkerInit; brokenKey: string } {
    const binPath = engine.path ?? '';
    const brokenKey = `${binPath}\0${modelId}\0${provider}`;
    const libPath = binPath ? sherpaCApiLibPath(binPath, this.host.platform) : undefined;
    const pythonBin = this.resolvePythonBin();
    const route = ttsLocalExecRoute({
      relayEngine: engine.source === 'relay',
      hasLib: Boolean(libPath),
      hasPython: Boolean(pythonBin),
      workerHealthy: !this.brokenWorkers.has(brokenKey),
    });
    if (route !== 'worker' || !binPath || !libPath || !pythonBin) {
      return { brokenKey };
    }
    const spec = TTS_LOCAL_MODEL_SPECS[modelId];
    const lexicons = ['lexicon-us-en.txt', 'lexicon-zh.txt'].map((f) => join(dir, f)).filter((p) => fileExists(p));
    const ruleFsts = ['date-zh.fst', 'number-zh.fst', 'phone-zh.fst'].map((f) => join(dir, f)).filter((p) => fileExists(p));
    return {
      brokenKey,
      init: {
        pythonBin,
        libPath,
        libDir: join(dirname(binPath), '..', 'lib'),
        binDir: dirname(binPath),
        cwd: dir,
        env: this.localEngineEnv(binPath),
        model: join(dir, spec.modelFile),
        voices: join(dir, 'voices.bin'),
        tokens: join(dir, 'tokens.txt'),
        lexicon: lexicons.join(','),
        ruleFsts: ruleFsts.join(','),
        threads: provider === 'cuda' ? 2 : Math.max(1, Math.min(6, availableParallelism())),
        provider,
      },
    };
  }

  private activeBackend(): TtsLocalBackendId {
    const hw = this.hardwareInfo();
    const cpuEngine = this.localEngine();
    const cudaEngine = this.localCudaEngine();
    const hasModel = this.hasModel(this.settings.tts.localModel);
    const hasMlxPython = Boolean(this.resolveUvBin() || this.resolvePythonBin());
    return ttsSelectLocalBackend({
      pref: this.settings.tts.localBackend,
      isAppleSilicon: this.host.platform === 'darwin' && this.host.arch === 'arm64',
      hasLinuxCuda:
        hw.gpu === 'cuda' && this.host.platform === 'linux' && this.host.arch === 'x64' && (cudaEngine.installed || cudaEngine.supported),
      mlxInstalled: this.hasMlxInstalled(),
      cudaInstalled: cudaEngine.installed && hasModel,
      cpuInstalled: cpuEngine.installed && hasModel,
      hasMlxPython,
    });
  }

  private isBackendReady(backend: TtsLocalBackendId, modelId: TtsLocalModelId): boolean {
    if (backend === 'mlx-metal') return this.hasMlxInstalled();
    if (backend === 'sherpa-cuda') return this.localCudaEngine().installed && this.hasModel(modelId);
    return this.localEngine().installed && this.hasModel(modelId);
  }

  private localBackendsStatus(): TtsLocalBackendInfo[] {
    const hw = this.hardwareInfo();
    const cpuEngine = this.localEngine();
    const cudaEngine = this.localCudaEngine();
    const hasMlxPython = Boolean(this.resolveUvBin() || this.resolvePythonBin());
    const out: TtsLocalBackendInfo[] = [];
    if (this.host.platform === 'darwin' && this.host.arch === 'arm64') {
      out.push({
        id: 'mlx-metal',
        installed: this.hasMlxInstalled(),
        supported: this.hasMlxInstalled() || hasMlxPython,
        recommended: hw.recommendedBackend === 'mlx-metal',
        downloadSize: TTS_MLX_ESTIMATED_BYTES,
        ...(!hasMlxPython && !this.hasMlxInstalled() ? { problem: t().ttsMlxPythonRequired } : {}),
      });
    }
    if (this.host.platform === 'linux' && this.host.arch === 'x64' && hw.gpu === 'cuda') {
      out.push({
        id: 'sherpa-cuda',
        installed: cudaEngine.installed,
        supported: cudaEngine.installed || cudaEngine.supported,
        recommended: hw.recommendedBackend === 'sherpa-cuda' && (cudaEngine.installed || cudaEngine.supported),
        ...(cudaEngine.downloadSize ? { downloadSize: cudaEngine.downloadSize } : {}),
        ...(cudaEngine.problem && !cudaEngine.installed ? { problem: cudaEngine.problem } : {}),
      });
    }
    out.push({
      id: 'sherpa-cpu',
      installed: cpuEngine.installed,
      supported: cpuEngine.installed || cpuEngine.supported,
      recommended: hw.recommendedBackend === 'sherpa-cpu',
      ...(cpuEngine.downloadSize ? { downloadSize: cpuEngine.downloadSize } : {}),
      ...(cpuEngine.problem ? { problem: cpuEngine.problem } : {}),
    });
    return out;
  }

  private get modelsDir(): string {
    return join(this.host.dir, 'models');
  }

  private modelDir(id: TtsLocalModelId): string {
    return join(this.modelsDir, TTS_LOCAL_MODEL_SPECS[id].dirName);
  }

  private hasModel(id: TtsLocalModelId): boolean {
    const spec = TTS_LOCAL_MODEL_SPECS[id];
    const dir = this.modelDir(id);
    return fileExists(join(dir, spec.modelFile)) && fileExists(join(dir, 'voices.bin')) && fileExists(join(dir, 'tokens.txt'));
  }

  private localEngine(): TtsLocalEngineInfo {
    const { platform, arch, env } = this.host;
    const key = `${platform}-${arch}`;
    const build = TTS_SHERPA_BUILDS[key];
    const base: TtsLocalEngineInfo = {
      installed: false,
      supported: Boolean(build),
      ...(build ? { downloadSize: build.size } : {}),
    };
    const custom = this.settings.tts.localBin.trim();
    if (custom) {
      const path =
        custom.includes('/') || custom.includes('\\')
          ? fileExists(expandPath(custom))
            ? expandPath(custom)
            : undefined
          : findOnPath(custom, env, platform);
      return path ? { ...base, installed: true, path, source: 'custom' } : { ...base, problem: t().ttsBinNotFound(custom) };
    }
    if (build) {
      const relayBin = join(this.engineDir, build.bin);
      if (fileExists(relayBin)) {
        return { ...base, installed: true, path: relayBin, source: 'relay', version: TTS_SHERPA_TAG };
      }
    }
    const found = findOnPath('sherpa-onnx-offline-tts', env, platform);
    if (found) return { ...base, installed: true, path: found, source: 'path' };
    return base;
  }

  cloudStatus(): TtsCloudStatus {
    const rb = this.settings.backends.forRun();
    const openAiReady = Boolean(rb.apis.openai);
    const backends: TtsCloudBackend[] = [
      {
        id: 'openai',
        label: 'OpenAI',
        kind: 'openai',
        configured: openAiReady,
        models: [...TTS_OPENAI_MODELS],
      },
      ...rb.endpoints.map((e) => ({
        id: e.id,
        label: e.name || e.id,
        kind: 'endpoint' as const,
        configured: true,
        baseUrl: e.baseUrl,
        models: suggestedCloudTtsModels(e.models),
      })),
    ];
    const backend = this.settings.tts.cloudBackend || 'openai';
    const model = this.settings.tts.cloudModel.trim();
    const voice = this.settings.tts.cloudVoice.trim() || TTS_OPENAI_VOICES[0];
    const chosen = backends.find((b) => b.id === backend);
    let problem: string | undefined;
    if (!chosen) problem = t().ttsCloudMissingEndpoint(backend);
    else if (chosen.kind === 'openai' && !chosen.configured) problem = t().ttsCloudNeedsOpenAiKey;
    else if (!model) problem = t().ttsCloudNeedsModel;
    return {
      backend,
      model,
      voice,
      backends,
      ready: !problem,
      label: chosen?.label,
      problem,
    };
  }

  briefingStatus(): TtsBriefingStatus {
    const rb = this.settings.backends.forRun();
    const available: TtsBriefingModelOption[] = [];
    for (const api of ['openai', 'anthropic', 'xai'] as const) {
      if (rb.apis[api]) {
        const id = `${api}/${DEFAULT_BRIEFING_MODELS[api]}`;
        available.push({ id, label: `${API_BACKEND_LABEL[api]} · ${DEFAULT_BRIEFING_MODELS[api]}` });
      }
    }
    for (const ep of rb.endpoints) {
      for (const m of ep.models.slice(0, 6)) {
        available.push({ id: `${ep.id}/${m}`, label: `${ep.name || ep.id} · ${m}` });
      }
    }
    const configured = this.settings.tts.briefingModel.trim();
    if (configured === 'none') {
      return { model: 'none', available, ready: false };
    }
    let resolvedModel: string | undefined;
    let resolvedLabel: string | undefined;
    if (configured) {
      try {
        const target = llmTarget(rb, configured);
        resolvedModel = target.id;
        resolvedLabel = available.find((o) => o.id === target.id)?.label ?? target.id;
      } catch {
        resolvedModel = undefined;
      }
    } else if (available.length > 0) {
      resolvedModel = available[0]!.id;
      resolvedLabel = available[0]!.label;
    }
    return {
      model: configured,
      resolvedModel,
      resolvedLabel,
      available,
      ready: Boolean(resolvedModel),
    };
  }

  private localWarmupStatus(): TtsWarmupStatus {
    const model = this.settings.tts.localModel;
    const backend = this.activeBackend();
    const targetMatch = (m?: TtsLocalModelId, b?: TtsLocalBackendId) => b === backend && (backend === 'mlx-metal' || m === model);
    if (this.warmupState === 'warming' && targetMatch(this.warmModel, this.warmBackend)) {
      return { state: 'warming', model, backend };
    }
    if (this.warmupState === 'ready' && targetMatch(this.warmedModel, this.warmedBackend) && this.isBackendReady(backend, model)) {
      return { state: 'ready', model, backend, ...(this.warmupMs !== undefined ? { ms: this.warmupMs } : {}) };
    }
    if (this.warmupState === 'failed' && targetMatch(this.warmModel, this.warmBackend)) {
      return { state: 'failed', model, backend, ...(this.warmupError ? { error: this.warmupError } : {}) };
    }
    return { state: 'idle' };
  }

  private resetWarmup(): void {
    this.warmAbort?.abort();
    this.warmAbort = undefined;
    this.warming = undefined;
    this.warmModel = undefined;
    this.warmBackend = undefined;
    this.warmedAt = 0;
    this.warmedModel = undefined;
    this.warmedBackend = undefined;
    this.warmupMs = undefined;
    this.warmupState = 'idle';
    this.warmupError = undefined;
    this.worker.stop();
    this.mlxWorker.stop();
  }

  /**
   * Warms up the active local Kokoro backend in the background (resident MLX Metal GPU worker,
   * CUDA/CPU C API worker, or CLI page-cache warmup).
   */
  prepare(opts: { force?: boolean } = {}): TtsStatus {
    const s = this.settings.tts;
    const modelId = s.localModel;
    const backend = this.activeBackend();
    const localReady = this.isBackendReady(backend, modelId);
    const sameWarmTarget = this.warmBackend === backend && (backend === 'mlx-metal' || this.warmModel === modelId);
    const sameWarmedTarget = this.warmedBackend === backend && (backend === 'mlx-metal' || this.warmedModel === modelId);
    const alreadyWarming = Boolean(this.warming && sameWarmTarget);
    const warmFresh = Boolean(
      this.warmupState === 'ready' && sameWarmedTarget && this.warmedAt && Date.now() - this.warmedAt < WARM_AGAIN_MS,
    );
    const shouldRun = ttsWarmupShouldRun({
      mode: s.mode,
      localReady,
      installing: this.job?.state === 'running',
      alreadyWarming,
      warmFresh,
      force: Boolean(opts.force),
    });
    if (!shouldRun) return this.status();

    const engine = backend === 'sherpa-cuda' ? this.localCudaEngine() : this.localEngine();
    if (backend !== 'mlx-metal' && !engine.path) return this.status();

    this.warmAbort?.abort();
    const abort = new AbortController();
    this.warmAbort = abort;
    this.warmModel = modelId;
    this.warmBackend = backend;
    this.warmupState = 'warming';
    this.warmupError = undefined;
    this.warmupMs = undefined;
    const started = Date.now();

    this.warming = this.enqueueLocal(abort.signal, async () => {
      const tmpRoot = relayTmpDir();
      mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
      const tmpDir = mkdtempSync(join(tmpRoot, RUN_TMP_PREFIXES.tts));
      const outFile = join(tmpDir, 'warmup.wav');
      try {
        let ok: { ok: true } | { ok: false; detail: string };
        if (backend === 'mlx-metal') {
          const mlxInit = this.mlxWorkerInit();
          // Prime both Chinese ('z') and English ('a') Kokoro pipelines once so first real utterances hit ~0.05-0.07 RTF.
          await this.mlxWorker.speak(
            mlxInit,
            { text: '好', voice: 'zf_xiaobei', langCode: 'z', speed: 1, outFile },
            { timeoutMs: WARMUP_TIMEOUT_MS, signal: abort.signal },
          );
          await this.mlxWorker.speak(
            mlxInit,
            { text: 'ok', voice: 'af_heart', langCode: 'a', speed: 1, outFile },
            { timeoutMs: WARMUP_TIMEOUT_MS, signal: abort.signal },
          );
          ok = fileExists(outFile) ? { ok: true } : { ok: false, detail: 'mlx warmup produced no audio' };
        } else {
          const dir = this.modelDir(modelId);
          ok = await this.synthesizeLocalToFile(
            engine,
            engine.path!,
            modelId,
            dir,
            0,
            1,
            outFile,
            'ok',
            WARMUP_TIMEOUT_MS,
            abort.signal,
            backend === 'sherpa-cuda' ? 'cuda' : 'cpu',
          );
        }
        if (abort.signal.aborted || this.warmAbort !== abort) return;
        if (ok.ok) {
          this.warmedAt = Date.now();
          this.warmedModel = modelId;
          this.warmedBackend = backend;
          this.warmupMs = Math.max(1, Date.now() - started);
          this.warmupState = 'ready';
          this.warmupError = undefined;
        } else {
          this.warmupState = 'failed';
          this.warmupError = ok.detail.slice(0, 240);
        }
      } catch (err) {
        if (!abort.signal.aborted && this.warmAbort === abort) {
          this.warmupState = 'failed';
          this.warmupError = (err as Error).message.slice(0, 240);
        }
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
        if (this.warmAbort === abort) {
          this.warmAbort = undefined;
          this.warming = undefined;
          if (abort.signal.aborted && this.warmupState === 'warming') this.warmupState = 'idle';
        }
      }
    }).catch(() => undefined);

    return this.status();
  }

  status(): TtsStatus {
    const s = this.settings.tts;
    const cloud = this.cloudStatus();
    const hardware = this.hardwareInfo();
    const activeBackend = this.activeBackend();
    const engine = activeBackend === 'sherpa-cuda' ? this.localCudaEngine() : this.localEngine();
    const localReady = this.isBackendReady(activeBackend, s.localModel);
    const ready = s.mode === 'browser' ? true : s.mode === 'cloud' ? cloud.ready : localReady;
    return {
      ready,
      mode: s.mode,
      speechDepth: s.speechDepth,
      autoRead: s.autoRead,
      rate: s.rate,
      distinctVoices: s.distinctVoices,
      speakerCue: s.speakerCue,
      cloud,
      local: {
        ready: localReady,
        backend: s.localBackend,
        activeBackend,
        hardware,
        backends: this.localBackendsStatus(),
        engine,
        models: TTS_LOCAL_MODELS.map((id) => ({
          id,
          size: TTS_LOCAL_MODEL_SPECS[id].size,
          downloaded: this.hasModel(id),
          recommended: id === 'kokoro-v1.1',
          url: TTS_LOCAL_MODEL_SPECS[id].repoUrl,
        })),
        model: s.localModel,
        bin: s.localBin,
        dir: this.host.dir,
        ...(this.host.provided ? { provided: true as const } : {}),
        job: this.job?.view(),
        warmup: this.localWarmupStatus(),
      },
      briefing: this.briefingStatus(),
      platform: `${this.host.platform}-${this.host.arch}`,
    };
  }

  update(u: TtsSettingsUpdate): TtsStatus {
    const before = this.settings.tts;
    const next: TtsSettingsUpdate = { ...u };
    if (next.cloudBackend !== undefined && next.cloudModel === undefined) {
      const target = next.cloudBackend.trim() || 'openai';
      const curModel = before.cloudModel.trim();
      if (target === 'openai') {
        if (!curModel || !(TTS_OPENAI_MODELS as readonly string[]).includes(curModel)) next.cloudModel = TTS_OPENAI_MODELS[0];
      } else {
        const ep = this.settings.backends.forRun().endpoints.find((e) => e.id === target);
        if (ep) {
          const suggestions = suggestedCloudTtsModels(ep.models);
          if (!curModel || !suggestions.includes(curModel)) next.cloudModel = suggestions[0] ?? TTS_OPENAI_MODELS[0];
        }
      }
    }
    this.settings.setTts(next);
    const after = this.settings.tts;
    if (after.mode !== 'local') {
      if (this.warming) {
        this.warmAbort?.abort();
        this.warmAbort = undefined;
        this.warming = undefined;
        if (this.warmupState === 'warming') this.warmupState = 'idle';
      }
      this.worker.stop();
      this.mlxWorker.stop();
    } else {
      const switchedToLocal = before.mode !== 'local';
      const changedLocalTarget =
        before.localModel !== after.localModel || before.localBin !== after.localBin || before.localBackend !== after.localBackend;
      if (changedLocalTarget) {
        this.brokenWorkers.clear();
        this.resetWarmup();
      }
      if (switchedToLocal || changedLocalTarget) {
        return this.prepare({ force: changedLocalTarget });
      }
    }
    return this.status();
  }

  // --- Synthesis (Cloud / Local) ---------------------------------------------

  async speak(input: TtsSpeakInput, signal?: AbortSignal): Promise<TtsAudioResult> {
    const s = this.settings.tts;
    const lang = input.lang ?? currentLang();
    const rawText = input.text.trim();
    if (!rawText) throw new HttpError(400, t().ttsTextEmpty);
    if (rawText.length > TTS_MAX_CHARS) throw new HttpError(400, t().ttsTextTooLong(TTS_MAX_CHARS));
    if (input.fromSecretCard || containsLikelySecret(rawText)) {
      throw new HttpError(400, t().ttsSecretRefused);
    }
    const cleanText = scrubSecretsForSpeech(rawText, lang);
    const rate = clampRate(input.rate ?? s.rate);
    const speakerKey = input.speakerKey?.trim() || '__default__';
    const roster = input.roster ?? [];

    if (s.mode === 'browser') {
      throw new HttpError(400, t().ttsNotReady);
    }
    if (s.mode === 'cloud') {
      return this.speakCloud(cleanText, speakerKey, roster, rate, Boolean(input.fromSecretCard), signal);
    }
    return this.speakLocal(cleanText, speakerKey, roster, rate, lang, signal);
  }

  private cacheKey(parts: readonly string[]): string {
    return createHash('sha256').update(parts.join('\0')).digest('hex');
  }

  private getCached(key: string): CacheEntry | undefined {
    const hit = this.audioCache.get(key);
    if (!hit) return undefined;
    // Refresh LRU order
    this.audioCache.delete(key);
    this.audioCache.set(key, hit);
    return hit;
  }

  private putCached(key: string, entry: CacheEntry): void {
    if (entry.audio.length > MAX_CACHE_BYTES / 2) return;
    const prev = this.audioCache.get(key);
    if (prev) {
      this.cacheBytes -= prev.audio.length;
      this.audioCache.delete(key);
    }
    this.audioCache.set(key, entry);
    this.cacheBytes += entry.audio.length;
    while (this.audioCache.size > MAX_CACHE_ENTRIES || this.cacheBytes > MAX_CACHE_BYTES) {
      const oldest = this.audioCache.keys().next().value;
      if (oldest === undefined) break;
      const dropped = this.audioCache.get(oldest)!;
      this.audioCache.delete(oldest);
      this.cacheBytes -= dropped.audio.length;
    }
  }

  private async speakCloud(
    text: string,
    speakerKey: string,
    roster: readonly string[],
    rate: number,
    fromSecretCard: boolean,
    signal?: AbortSignal,
  ): Promise<TtsAudioResult> {
    const cloud = this.cloudStatus();
    const s = this.settings.tts;
    const allowed = ttsCloudMaySend({
      mode: s.mode,
      backendReady: cloud.ready,
      hasText: text.length > 0,
      withinLimit: text.length <= TTS_MAX_CHARS,
      hasSecret: containsLikelySecret(text),
      fromSecretCard,
    });
    if (!allowed) {
      throw new HttpError(cloud.ready ? 400 : 503, cloud.problem ?? t().ttsNotReady);
    }
    const rb = this.settings.backends.forRun();
    let baseUrl: string;
    let key: string | undefined;
    if (cloud.backend === 'openai') {
      baseUrl = `https://${API_BACKEND_HOST.openai}/v1`;
      key = rb.apis.openai;
    } else {
      const ep = rb.endpoints.find((e) => e.id === cloud.backend);
      if (!ep) throw new HttpError(503, t().ttsCloudMissingEndpoint(cloud.backend));
      baseUrl = ep.baseUrl;
      key = ep.apiKey || undefined;
    }
    const voice = assignCloudVoice(speakerKey, roster, cloud.voice, s.distinctVoices);
    const keyHash = this.cacheKey(['cloud', cloud.backend, cloud.model, voice, rate.toFixed(2), text]);
    const hit = this.getCached(keyHash);
    if (hit) return { ...hit, cached: true };

    const url = new URL(`${baseUrl.replace(/\/+$/, '')}/audio/speech`);
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    let addresses: string[] | undefined;
    if (cloud.backend !== 'openai' && relayPorts().includes(port)) {
      addresses = await resolveAddresses(url, this.host.net);
      const own = localAddresses();
      if (addresses.some((a) => isLocalHost(a, own))) {
        throw new HttpError(400, t().ttsSpeakFailed('refused loopback relay port'));
      }
    }

    let res: Response;
    let body: Buffer;
    try {
      res = await this.host.send(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg, audio/wav, application/octet-stream',
            ...(key ? { Authorization: `Bearer ${key}` } : {}),
          },
          body: JSON.stringify({
            model: cloud.model,
            input: text,
            voice,
            response_format: 'mp3',
            speed: rate,
          }),
          timeoutMs: SPEAK_TIMEOUT_MS,
          signal,
        },
        addresses,
      );
      body = await readLimitedBytes(res, MAX_AUDIO_BYTES, signal);
    } catch (err) {
      throw new HttpError(503, t().ttsSpeakFailed((err as Error).message));
    }

    if (res.status < 200 || res.status >= 300) {
      const detail = extractErrorDetail(body, res.status);
      throw new HttpError(503, t().ttsSpeakFailed(detail));
    }
    const rawCt = res.headers.get('content-type');
    const contentType = rawCt && /^audio\//i.test(rawCt) ? rawCt.split(';')[0]!.trim() : 'audio/mpeg';
    if (body.length === 0) throw new HttpError(503, t().ttsSpeakFailed('empty audio response'));
    const entry: CacheEntry = { audio: body, contentType };
    this.putCached(keyHash, entry);
    return { ...entry, cached: false };
  }

  private localTtsArgs(
    modelId: TtsLocalModelId,
    dir: string,
    sid: number,
    rate: number,
    outFile: string,
    text: string,
    provider: 'cpu' | 'cuda' = 'cpu',
  ): string[] {
    const spec = TTS_LOCAL_MODEL_SPECS[modelId];
    const lexicons = ['lexicon-us-en.txt', 'lexicon-zh.txt'].map((f) => join(dir, f)).filter((p) => fileExists(p));
    const ruleFsts = ['date-zh.fst', 'number-zh.fst', 'phone-zh.fst'].map((f) => join(dir, f)).filter((p) => fileExists(p));
    // sherpa-onnx Kokoro length_scale is inverse speed (larger = slower, smaller = faster).
    const lengthScale = Math.max(0.45, Math.min(1.6, 1 / rate)).toFixed(2);
    const threads = String(provider === 'cuda' ? 2 : Math.max(1, Math.min(6, availableParallelism())));
    const safeText = text.startsWith('-') ? ` ${text}` : text;
    return [
      `--kokoro-model=${join(dir, spec.modelFile)}`,
      `--kokoro-voices=${join(dir, 'voices.bin')}`,
      `--kokoro-tokens=${join(dir, 'tokens.txt')}`,
      ...(lexicons.length > 0 ? [`--kokoro-lexicon=${lexicons.join(',')}`] : []),
      ...(ruleFsts.length > 0 ? [`--tts-rule-fsts=${ruleFsts.join(',')}`] : []),
      ...(provider !== 'cpu' ? [`--provider=${provider}`] : []),
      `--kokoro-length-scale=${lengthScale}`,
      `--num-threads=${threads}`,
      `--sid=${sid}`,
      `--output-filename=${outFile}`,
      '--',
      safeText,
    ];
  }

  /**
   * Synthesizes `text` into `outFile` using the resident C API worker when eligible, falling back
   * transparently to the `sherpa-onnx-offline-tts` CLI if the worker is unavailable or fails startup.
   */
  private async synthesizeLocalToFile(
    engine: TtsLocalEngineInfo,
    binPath: string,
    modelId: TtsLocalModelId,
    dir: string,
    sid: number,
    rate: number,
    outFile: string,
    text: string,
    timeoutMs: number,
    signal?: AbortSignal,
    provider: 'cpu' | 'cuda' = 'cpu',
  ): Promise<{ ok: true } | { ok: false; kind: 'cancelled' | 'timeout' | 'failed'; detail: string }> {
    const { init, brokenKey } = this.localWorkerInit(engine, modelId, dir, provider);
    if (init) {
      try {
        await this.worker.speak(init, { text, sid, speed: rate, outFile }, { timeoutMs, signal });
        if (fileExists(outFile)) return { ok: true };
        return { ok: false, kind: 'failed', detail: 'worker produced no wav output' };
      } catch (err) {
        if (err instanceof LocalWorkerError) {
          if (err.code === 'aborted') return { ok: false, kind: 'cancelled', detail: t().ttsCancelled };
          if (err.code === 'timeout') return { ok: false, kind: 'timeout', detail: t().ttsTimedOut };
          if (err.code === 'init-failed' || err.code === 'crashed') {
            // Fall back to CLI for this engine/model rather than failing user playback.
            this.brokenWorkers.add(brokenKey);
            this.worker.stop();
          } else {
            return { ok: false, kind: 'failed', detail: err.message };
          }
        } else {
          this.brokenWorkers.add(brokenKey);
          this.worker.stop();
        }
      }
    }

    const args = this.localTtsArgs(modelId, dir, sid, rate, outFile, text, provider);
    const env = this.localEngineEnv(binPath);
    const r = await this.host.run({
      bin: binPath,
      args,
      env,
      cwd: dir,
      signal,
      timeoutMs,
    });
    const outcome = ttsLocalFailureKind({
      aborted: r.aborted,
      timedOut: r.timedOut,
      exitOk: r.code === 0,
      hasOutput: fileExists(outFile),
    });
    if (outcome === 'ok') return { ok: true };
    if (outcome === 'cancelled') return { ok: false, kind: 'cancelled', detail: t().ttsCancelled };
    if (outcome === 'timeout') return { ok: false, kind: 'timeout', detail: t().ttsTimedOut };
    if (provider === 'cuda') {
      // CUDA runtime libraries may be absent on the host; retry the same binary on CPU before failing.
      const cpuArgs = this.localTtsArgs(modelId, dir, sid, rate, outFile, text, 'cpu');
      const rCpu = await this.host.run({
        bin: binPath,
        args: cpuArgs,
        env,
        cwd: dir,
        signal,
        timeoutMs,
      });
      const cpuOutcome = ttsLocalFailureKind({
        aborted: rCpu.aborted,
        timedOut: rCpu.timedOut,
        exitOk: rCpu.code === 0,
        hasOutput: fileExists(outFile),
      });
      if (cpuOutcome === 'ok') return { ok: true };
      if (cpuOutcome === 'cancelled') return { ok: false, kind: 'cancelled', detail: t().ttsCancelled };
      if (cpuOutcome === 'timeout') return { ok: false, kind: 'timeout', detail: t().ttsTimedOut };
    }
    const detail = tail(r.stderr || r.stdout, 400) || `exit ${r.code}`;
    return { ok: false, kind: 'failed', detail };
  }

  private async speakLocal(
    text: string,
    speakerKey: string,
    roster: readonly string[],
    rate: number,
    lang: Lang,
    signal?: AbortSignal,
  ): Promise<TtsAudioResult> {
    const modelId = this.settings.tts.localModel;
    const backend = this.activeBackend();
    if (!this.isBackendReady(backend, modelId)) {
      throw new HttpError(503, t().ttsNotReady);
    }
    const effectiveLang = detectTextLang(text, lang);
    const normalized = normalizeForKokoro(text, effectiveLang) || text;
    const sid = assignKokoroSpeakerId(speakerKey, roster, effectiveLang, this.settings.tts.distinctVoices);
    const mlxVoice = assignMlxKokoroVoice(speakerKey, roster, effectiveLang, this.settings.tts.distinctVoices);
    const keyHash = this.cacheKey([
      'local',
      backend,
      backend === 'mlx-metal' ? MLX_KOKORO_MODEL_ID : modelId,
      backend === 'mlx-metal' ? mlxVoice : String(sid),
      rate.toFixed(2),
      normalized,
    ]);
    const hit = this.getCached(keyHash);
    if (hit) return { ...hit, cached: true };

    const timeoutMs = this.host.speakTimeoutMs ?? SPEAK_TIMEOUT_MS;
    return this.enqueueLocal(signal, async () => {
      const hitAfterWait = this.getCached(keyHash);
      if (hitAfterWait) return { ...hitAfterWait, cached: true };

      const tmpRoot = relayTmpDir();
      mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
      const tmpDir = mkdtempSync(join(tmpRoot, RUN_TMP_PREFIXES.tts));
      const outFile = join(tmpDir, 'out.wav');
      try {
        let res: { ok: true } | { ok: false; kind: 'cancelled' | 'timeout' | 'failed'; detail: string };
        let usedBackend: TtsLocalBackendId = backend;
        if (backend === 'mlx-metal') {
          try {
            await this.mlxWorker.speak(
              this.mlxWorkerInit(),
              { text: normalized, voice: mlxVoice, langCode: effectiveLang === 'zh-TW' ? 'z' : 'a', speed: rate, outFile },
              { timeoutMs, signal },
            );
            res = fileExists(outFile) ? { ok: true } : { ok: false, kind: 'failed', detail: 'mlx worker produced no wav output' };
          } catch (err) {
            if (err instanceof LocalWorkerError && err.code === 'aborted') {
              res = { ok: false, kind: 'cancelled', detail: t().ttsCancelled };
            } else if (err instanceof LocalWorkerError && err.code === 'timeout') {
              res = { ok: false, kind: 'timeout', detail: t().ttsTimedOut };
            } else {
              // If sherpa-cpu + model is also installed, transparently fall back to CPU so playback keeps working.
              const cpuEngine = this.localEngine();
              if (cpuEngine.installed && cpuEngine.path && this.hasModel(modelId)) {
                usedBackend = 'sherpa-cpu';
                res = await this.synthesizeLocalToFile(
                  cpuEngine,
                  cpuEngine.path,
                  modelId,
                  this.modelDir(modelId),
                  sid,
                  rate,
                  outFile,
                  normalized,
                  timeoutMs,
                  signal,
                  'cpu',
                );
              } else {
                res = { ok: false, kind: 'failed', detail: err instanceof Error ? err.message : String(err) };
              }
            }
          }
        } else {
          const engine = backend === 'sherpa-cuda' ? this.localCudaEngine() : this.localEngine();
          if (!engine.installed || !engine.path) throw new HttpError(503, t().ttsNotReady);
          res = await this.synthesizeLocalToFile(
            engine,
            engine.path,
            modelId,
            this.modelDir(modelId),
            sid,
            rate,
            outFile,
            normalized,
            timeoutMs,
            signal,
            backend === 'sherpa-cuda' ? 'cuda' : 'cpu',
          );
          if (!res.ok && res.kind === 'failed' && backend === 'sherpa-cuda') {
            const cpuEngine = this.localEngine();
            if (cpuEngine.installed && cpuEngine.path && this.hasModel(modelId)) {
              usedBackend = 'sherpa-cpu';
              res = await this.synthesizeLocalToFile(
                cpuEngine,
                cpuEngine.path,
                modelId,
                this.modelDir(modelId),
                sid,
                rate,
                outFile,
                normalized,
                timeoutMs,
                signal,
                'cpu',
              );
            }
          }
        }

        if (!res.ok) {
          if (res.kind === 'cancelled') throw new HttpError(503, t().ttsCancelled);
          if (res.kind === 'timeout') throw new HttpError(503, t().ttsTimedOut);
          throw new HttpError(503, t().ttsSpeakFailed(res.detail));
        }
        const audio = readFileSync(outFile);
        if (audio.length === 0) throw new HttpError(503, t().ttsSpeakFailed('empty wav output'));
        this.warmedAt = Date.now();
        this.warmedModel = modelId;
        this.warmedBackend = usedBackend;
        if (this.warmupState !== 'warming') {
          this.warmupState = 'ready';
          this.warmupError = undefined;
        }
        const entry: CacheEntry = { audio, contentType: 'audio/wav' };
        this.putCached(keyHash, entry);
        return { ...entry, cached: false };
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  }

  private localEngineEnv(binPath: string): NodeJS.ProcessEnv {
    const libDir = join(dirname(binPath), '..', 'lib');
    const env: NodeJS.ProcessEnv = { ...this.host.env };
    if (this.host.platform === 'darwin') {
      env.DYLD_LIBRARY_PATH = env.DYLD_LIBRARY_PATH ? `${libDir}:${env.DYLD_LIBRARY_PATH}` : libDir;
    } else if (this.host.platform === 'win32') {
      env.PATH = env.PATH ? `${libDir};${env.PATH}` : libDir;
    } else {
      const hw = this.hardwareInfo();
      const extraCudaDirs =
        hw.gpu === 'cuda'
          ? [
              '/usr/lib/wsl/lib',
              '/usr/local/cuda/lib64',
              `/usr/local/cuda-${hw.cudaMajor === 13 ? 13 : 12}/lib64`,
              '/usr/local/cuda-12/lib64',
            ].filter((d) => existsSync(d))
          : existsSync('/usr/lib/wsl/lib')
            ? ['/usr/lib/wsl/lib']
            : [];
      const existing = (env.LD_LIBRARY_PATH ?? '').split(':').filter(Boolean);
      const merged = [...new Set([libDir, ...extraCudaDirs, ...existing])];
      env.LD_LIBRARY_PATH = merged.join(':');
    }
    return env;
  }

  // --- Phase 3: Spoken Oral Round Briefing -----------------------------------

  async briefing(
    convId: string,
    messages: readonly ChatMessage[],
    lang: Lang = currentLang(),
    signal?: AbortSignal,
  ): Promise<TtsBriefingResult> {
    const ctx = buildOralBriefingContext(messages, lang);
    const status = this.briefingStatus();
    const route = ttsBriefingRoute({
      hasContent: ctx.hasContent,
      modelReady: status.ready && Boolean(status.resolvedModel),
      secretsScrubbed: ctx.secretsScrubbed,
    });
    if (route === 'empty') {
      throw new HttpError(400, t().ttsBriefingEmpty);
    }
    const cacheKey = this.cacheKey(['briefing', convId, lang, route, status.resolvedModel ?? '', ctx.promptContext]);
    const cached = this.briefingCache.get(cacheKey);
    if (cached) return { ...cached, cached: true };

    if (route === 'digest') {
      const result: TtsBriefingResult = { script: ctx.fallbackScript, source: 'digest', cached: false };
      this.putBriefingCache(cacheKey, result);
      return result;
    }

    const rb = this.settings.backends.forRun();
    try {
      const target = llmTarget(rb, status.resolvedModel!);
      const system =
        lang === 'zh-TW'
          ? '你是 Harness Relay 的口語簡報助理。請根據以下團隊最新一輪的討論紀錄，用自然、流暢的繁體中文口語，寫一段約 120 到 260 字的口頭重點回報，讓使用者閉著眼睛用聽的就能理解：1) 哪些成員做了什麼、最終結論是什麼；2) 有沒有需要使用者決定的事或風險。不要使用 Markdown 符號、項目符號、程式碼、URL 或括號編號，直接輸出自然口語段落。'
          : 'You are Harness Relay’s spoken briefing assistant. Based on the latest team round below, write a concise, natural spoken briefing in English (about 60 to 130 words) so the user can understand the outcome purely by listening: 1) who worked on what and the main conclusion; 2) anything waiting for the user’s decision or any flagged risks. Do not use Markdown, bullets, code syntax, URLs, or numbered lists — write plain natural spoken prose only.';
      const ans = await this.host.askBriefing(target, { system, prompt: ctx.promptContext, maxTokens: 450 }, signal);
      const cleaned = scrubSecretsForSpeech(ans.text.trim(), lang);
      if (cleaned) {
        const result: TtsBriefingResult = {
          script: cleaned,
          source: 'llm',
          model: target.id,
          cached: false,
        };
        this.putBriefingCache(cacheKey, result);
        return result;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      // Graceful fallback to deterministic rule-based digest so listening never breaks on transient LLM errors.
    }

    const fallback: TtsBriefingResult = { script: ctx.fallbackScript, source: 'digest', cached: false };
    this.putBriefingCache(cacheKey, fallback);
    return fallback;
  }

  private putBriefingCache(key: string, result: TtsBriefingResult): void {
    this.briefingCache.delete(key);
    this.briefingCache.set(key, result);
    while (this.briefingCache.size > MAX_BRIEFING_CACHE) {
      const oldest = this.briefingCache.keys().next().value;
      if (oldest === undefined) break;
      this.briefingCache.delete(oldest);
    }
  }

  // --- Phase 3: Local neural TTS install lifecycle ---------------------------

  install(model: TtsLocalModelId, requestedBackend?: TtsLocalBackendId): TtsStatus {
    const backend = requestedBackend ?? this.activeBackend();
    const isMlx = backend === 'mlx-metal';
    const isCuda = backend === 'sherpa-cuda';
    const hasMlxPython = Boolean(this.resolveUvBin() || this.resolvePythonBin());
    const engine = isCuda ? this.localCudaEngine() : this.localEngine();
    const supported = isMlx
      ? this.host.platform === 'darwin' && this.host.arch === 'arm64' && (this.hasMlxInstalled() || hasMlxPython)
      : engine.installed || engine.supported;
    const gate = ttsInstallGate({
      provided: this.host.provided,
      busy: this.job?.state === 'running',
      supported,
    });
    if (gate === 'refuse-provided') throw new HttpError(409, t().ttsProvided);
    if (gate === 'refuse-busy') throw new HttpError(409, t().ttsBusy);
    if (!isMlx && !engine.installed && engine.problem) throw new HttpError(400, engine.problem);
    if (gate === 'refuse-unsupported') {
      throw new HttpError(400, t().ttsUnsupportedPlatform(`${this.host.platform}-${this.host.arch}`));
    }

    const build = isMlx ? undefined : isCuda ? this.cudaBuildForHost() : TTS_SHERPA_BUILDS[`${this.host.platform}-${this.host.arch}`];
    const spec = TTS_LOCAL_MODEL_SPECS[model];
    const steps: TtsJobStep[] = [];
    let need = 0;
    if (isMlx) {
      if (!fileExists(this.mlxPython) || !fileExists(this.mlxVenvReadyFile)) {
        steps.push('engine');
        need += TTS_MLX_VENV_BYTES;
      }
      steps.push('model', 'check');
      need += TTS_MLX_WEIGHTS_BYTES;
    } else {
      if (!engine.installed) {
        if (!build) throw new HttpError(400, t().ttsUnsupportedPlatform(`${this.host.platform}-${this.host.arch}`));
        steps.push('engine');
        need += build.size * 3;
      }
      if (!this.hasModel(model)) {
        steps.push('model');
        need += spec.size * 2;
      }
      steps.push('check');
    }
    if (need > 0) {
      mkdirSync(this.host.dir, { recursive: true });
      const free = this.host.freeBytes(this.host.dir);
      if (free < need + SPARE_BYTES) throw new HttpError(400, t().ttsNoSpace(formatSize(need), formatSize(free)));
    }
    const job = new TtsInstallJob(model, backend, steps);
    this.job = job;
    void this.runInstallJob(job, build);
    return this.status();
  }

  cancel(): TtsStatus {
    if (this.host.provided) throw new HttpError(409, t().ttsProvided);
    if (this.job?.state !== 'running') throw new HttpError(409, t().ttsNoJob);
    this.job.abort.abort();
    return this.status();
  }

  deleteModel(id: TtsLocalModelId): TtsStatus {
    if (this.host.provided) throw new HttpError(409, t().ttsProvided);
    if (this.job?.state === 'running' && this.job.model === id) throw new HttpError(409, t().ttsModelBusy);
    if ((this.warmModel === id && this.warmBackend !== 'mlx-metal') || (this.warmedModel === id && this.warmedBackend !== 'mlx-metal')) {
      this.resetWarmup();
    }
    if (this.settings.tts.localModel === id) this.worker.stop();
    this.brokenWorkers.clear();
    rmSync(this.modelDir(id), { recursive: true, force: true });
    rmSync(`${this.modelDir(id)}.tmp`, { recursive: true, force: true });
    return this.status();
  }

  uninstall(): TtsStatus {
    if (this.host.provided) throw new HttpError(409, t().ttsProvided);
    if (this.job?.state === 'running') throw new HttpError(409, t().ttsBusy);
    this.brokenWorkers.clear();
    this.resetWarmup();
    rmSync(this.host.dir, { recursive: true, force: true });
    this.job = undefined;
    return this.status();
  }

  shutdown(): void {
    if (this.job?.state === 'running') this.job.abort.abort();
    this.warmAbort?.abort();
    this.worker.stop();
    this.mlxWorker.stop();
  }

  private async runInstallJob(job: TtsInstallJob, build: TtsSherpaBuild | undefined): Promise<void> {
    try {
      for (const step of job.steps) {
        if (job.abort.signal.aborted) throw new Error('aborted');
        job.begin(step);
        if (job.backend === 'mlx-metal') {
          if (step === 'engine') await this.installMlxEngine(job);
          else if (step === 'model') await this.installMlxModel(job);
          else await this.checkMlxInstalled(job);
        } else {
          if (step === 'engine') await this.installEngine(job, build!, job.backend === 'sherpa-cuda' ? this.cudaEngineDir : this.engineDir);
          else if (step === 'model') await this.installModel(job);
          else await this.checkInstalled(job);
        }
      }
      this.brokenWorkers.clear();
      const patch: Partial<TtsSettingsUpdate> = {};
      if (job.backend !== 'mlx-metal' && this.settings.tts.localModel !== job.model) patch.localModel = job.model;
      // Preserve 'auto' (which already selects an installed GPU backend via ttsSelectLocalBackend).
      if (this.settings.tts.localBackend !== 'auto' && this.settings.tts.localBackend !== job.backend) {
        patch.localBackend = job.backend;
      }
      if (Object.keys(patch).length > 0) this.settings.setTts(patch);
      job.finish('success');
      if (this.settings.tts.mode === 'local') this.prepare({ force: true });
    } catch (err) {
      if (job.abort.signal.aborted) job.finish('cancelled', () => t().ttsCancelled);
      else job.finish('failed', err instanceof TtsError ? err.render : () => (err as Error).message);
    }
  }

  private async installMlxEngine(job: TtsInstallJob): Promise<void> {
    mkdirSync(this.mlxDir, { recursive: true });
    const venvDir = join(this.mlxDir, 'venv');
    const uvBin = this.resolveUvBin();
    const pythonBin = this.resolvePythonBin();
    if (!uvBin && !pythonBin) {
      throw new TtsError(() => t().ttsEngineBroken(t().ttsMlxPythonRequired));
    }
    rmSync(venvDir, { recursive: true, force: true });
    rmSync(this.mlxVenvReadyFile, { force: true });
    rmSync(this.mlxReadyFile, { force: true });
    try {
      if (uvBin) {
        job.append(`$ uv venv ${venvDir}\n`);
        const v = await this.host.run({
          bin: uvBin,
          args: ['venv', '--python', '3.12', venvDir],
          env: this.host.env,
          signal: job.abort.signal,
          timeoutMs: 2 * 60 * 1000,
        });
        if (v.aborted) throw new Error('aborted');
        if (v.code !== 0) {
          // Retry with default Python if 3.12 isn't available locally.
          const v2 = await this.host.run({
            bin: uvBin,
            args: ['venv', venvDir],
            env: this.host.env,
            signal: job.abort.signal,
            timeoutMs: 2 * 60 * 1000,
          });
          if (v2.aborted) throw new Error('aborted');
          if (v2.code !== 0) throw new TtsError(() => t().ttsEngineBroken(tail(v2.stderr || v2.stdout, 400) || `uv venv exit ${v2.code}`));
        }
        job.append(`$ uv pip install ${MLX_AUDIO_PACKAGES.join(' ')}\n`);
        const ins = await this.host.run({
          bin: uvBin,
          args: ['pip', 'install', '--python', this.mlxPython, ...MLX_AUDIO_PACKAGES],
          env: this.host.env,
          signal: job.abort.signal,
          timeoutMs: 10 * 60 * 1000,
        });
        if (ins.aborted) throw new Error('aborted');
        if (ins.code !== 0) throw new TtsError(() => t().ttsEngineBroken(tail(ins.stderr || ins.stdout, 400) || `uv pip exit ${ins.code}`));
      } else {
        job.append(`$ ${pythonBin} -m venv ${venvDir}\n`);
        const v = await this.host.run({
          bin: pythonBin!,
          args: ['-m', 'venv', venvDir],
          env: this.host.env,
          signal: job.abort.signal,
          timeoutMs: 2 * 60 * 1000,
        });
        if (v.aborted) throw new Error('aborted');
        if (v.code !== 0) throw new TtsError(() => t().ttsEngineBroken(tail(v.stderr || v.stdout, 400) || `venv exit ${v.code}`));
        job.append(`$ pip install ${MLX_AUDIO_PACKAGES.join(' ')}\n`);
        const ins = await this.host.run({
          bin: this.mlxPython,
          args: ['-m', 'pip', 'install', '--upgrade', ...MLX_AUDIO_PACKAGES],
          env: this.host.env,
          signal: job.abort.signal,
          timeoutMs: 10 * 60 * 1000,
        });
        if (ins.aborted) throw new Error('aborted');
        if (ins.code !== 0) throw new TtsError(() => t().ttsEngineBroken(tail(ins.stderr || ins.stdout, 400) || `pip exit ${ins.code}`));
      }
      // Pre-install spaCy English model so English utterances never download packages at synthesis time.
      job.append('$ python -m spacy download en_core_web_sm\n');
      const sp = await this.host.run({
        bin: this.mlxPython,
        args: ['-m', 'spacy', 'download', 'en_core_web_sm'],
        env: this.host.env,
        signal: job.abort.signal,
        timeoutMs: 5 * 60 * 1000,
      });
      if (sp.aborted) throw new Error('aborted');
      if (sp.code !== 0) job.append(`(optional en_core_web_sm skipped: ${tail(sp.stderr || sp.stdout, 160)})\n`);
      writeFileSync(this.mlxVenvReadyFile, `${MLX_AUDIO_PACKAGES.join('\n')}\n`);
    } catch (err) {
      // Remove any half-built venv so retries re-run the engine step cleanly and no 600 MB orphan remains.
      rmSync(venvDir, { recursive: true, force: true });
      rmSync(this.mlxVenvReadyFile, { force: true });
      throw err;
    }
  }

  private async installMlxModel(job: TtsInstallJob): Promise<void> {
    mkdirSync(this.mlxCacheDir, { recursive: true });
    job.append(`$ prefetch ${MLX_KOKORO_MODEL_ID}@${MLX_KOKORO_MODEL_REVISION}\n`);
    const r = await this.host.run({
      bin: this.mlxPython,
      args: ['-u', '-X', 'utf8', '-c', MLX_PREFETCH_SCRIPT, MLX_KOKORO_MODEL_ID, MLX_KOKORO_MODEL_REVISION],
      env: { ...this.host.env, HF_HOME: this.mlxCacheDir, HF_HUB_DISABLE_TELEMETRY: '1', TOKENIZERS_PARALLELISM: 'false' },
      cwd: this.mlxDir,
      signal: job.abort.signal,
      timeoutMs: 10 * 60 * 1000,
    });
    if (r.aborted) throw new Error('aborted');
    if (r.code !== 0) {
      throw new TtsError(() => t().ttsDownloadFailed(MLX_KOKORO_MODEL_ID, tail(r.stderr || r.stdout, 400) || `exit ${r.code}`));
    }
  }

  private async checkMlxInstalled(job: TtsInstallJob): Promise<void> {
    const extractOk = fileExists(this.mlxPython) && fileExists(this.mlxVenvReadyFile);
    const probe = await this.host.run({
      bin: this.mlxPython,
      args: ['-u', '-X', 'utf8', '-c', MLX_OFFLINE_PROBE_SCRIPT, MLX_KOKORO_MODEL_ID, MLX_KOKORO_MODEL_REVISION],
      env: {
        ...this.host.env,
        HF_HOME: this.mlxCacheDir,
        HF_HUB_OFFLINE: '1',
        HF_HUB_DISABLE_TELEMETRY: '1',
        TOKENIZERS_PARALLELISM: 'false',
      },
      cwd: this.mlxDir,
      signal: job.abort.signal,
      timeoutMs: 60_000,
    });
    const probeOk = !probe.aborted && probe.code === 0;
    const mayPublish = ttsInstallMayPublish({
      downloadOk: extractOk,
      sha256Ok: extractOk,
      extractOk,
      probeOk,
      notCancelled: !job.abort.signal.aborted,
    });
    if (!mayPublish) {
      rmSync(this.mlxReadyFile, { force: true });
      throw new TtsError(() => t().ttsEngineBroken(tail(probe.stderr || probe.stdout, 400) || `exit ${probe.code}`));
    }
    writeFileSync(this.mlxReadyFile, `${MLX_KOKORO_MODEL_ID}@${MLX_KOKORO_MODEL_REVISION}\n`);
  }

  private async installEngine(job: TtsInstallJob, build: TtsSherpaBuild, targetDir: string): Promise<void> {
    const dir = join(this.host.dir, 'engine');
    mkdirSync(dir, { recursive: true });
    const archive = join(dir, build.asset);
    const base = (this.host.engineBaseUrl ?? TTS_SHERPA_RELEASE_BASE).replace(/\/+$/, '');
    const url = `${base}/${build.asset}`;
    job.append(`${url}\n`);
    const dl = await this.downloadVerified(job, url, archive, build.size, build.sha256, build.asset);
    const unpacked = `${targetDir}.tmp`;
    rmSync(unpacked, { recursive: true, force: true });
    mkdirSync(unpacked, { recursive: true });
    job.append(`$ tar -xf ${build.asset}\n`);
    const r = await this.host.run({
      bin: 'tar',
      args: ['-xf', archive, '-C', unpacked],
      env: this.host.env,
      signal: job.abort.signal,
      timeoutMs: 5 * 60 * 1000,
    });
    rmSync(archive, { force: true });
    if (r.aborted) {
      rmSync(unpacked, { recursive: true, force: true });
      throw new Error('aborted');
    }
    const binPath = join(unpacked, build.bin);
    const extractOk = r.code === 0 && fileExists(binPath);
    if (!extractOk) {
      rmSync(unpacked, { recursive: true, force: true });
      const detail = tail(r.stderr || r.stdout, 400) || `${build.bin} missing`;
      throw new TtsError(() => t().ttsExtractFailed(detail));
    }
    if (this.host.platform !== 'win32') chmodSync(binPath, 0o755);
    const probe = await this.host.run({
      bin: binPath,
      args: ['--help'],
      env: this.localEngineEnv(binPath),
      signal: job.abort.signal,
      timeoutMs: 30_000,
    });
    const probeOk = !probe.aborted && (probe.code === 0 || /usage|kokoro|output-filename/i.test(`${probe.stdout}${probe.stderr}`));
    const mayPublish = ttsInstallMayPublish({
      downloadOk: dl.downloadOk,
      sha256Ok: dl.sha256Ok,
      extractOk,
      probeOk,
      notCancelled: !job.abort.signal.aborted,
    });
    if (!mayPublish) {
      rmSync(unpacked, { recursive: true, force: true });
      const detail = tail(`${probe.stderr}${probe.stdout}`, 400) || `exit ${probe.code}`;
      throw new TtsError(() => t().ttsEngineBroken(detail));
    }
    rmSync(targetDir, { recursive: true, force: true });
    renameSync(unpacked, targetDir);
  }

  private async installModel(job: TtsInstallJob): Promise<void> {
    const spec = TTS_LOCAL_MODEL_SPECS[job.model];
    mkdirSync(this.modelsDir, { recursive: true });
    const archive = join(this.modelsDir, spec.asset);
    const base = (this.host.modelBaseUrl ?? TTS_MODEL_RELEASE_BASE).replace(/\/+$/, '');
    const url = `${base}/${spec.asset}`;
    job.append(`${url}\n`);
    const dl = await this.downloadVerified(job, url, archive, spec.size, spec.sha256, spec.asset);
    const unpacked = join(this.modelsDir, `${spec.dirName}.tmp`);
    rmSync(unpacked, { recursive: true, force: true });
    mkdirSync(unpacked, { recursive: true });
    job.append(`$ tar -xf ${spec.asset}\n`);
    const r = await this.host.run({
      bin: 'tar',
      args: ['-xf', archive, '-C', unpacked],
      env: this.host.env,
      signal: job.abort.signal,
      timeoutMs: 10 * 60 * 1000,
    });
    rmSync(archive, { force: true });
    if (r.aborted) {
      rmSync(unpacked, { recursive: true, force: true });
      throw new Error('aborted');
    }
    const extractedDir = join(unpacked, spec.dirName);
    const extractOk =
      r.code === 0 &&
      fileExists(join(extractedDir, spec.modelFile)) &&
      fileExists(join(extractedDir, 'voices.bin')) &&
      fileExists(join(extractedDir, 'tokens.txt'));
    const mayPublish = ttsInstallMayPublish({
      downloadOk: dl.downloadOk,
      sha256Ok: dl.sha256Ok,
      extractOk,
      probeOk: extractOk,
      notCancelled: !job.abort.signal.aborted,
    });
    if (!mayPublish) {
      rmSync(unpacked, { recursive: true, force: true });
      const detail = tail(r.stderr || r.stdout, 400) || `${spec.modelFile} missing`;
      throw new TtsError(() => t().ttsExtractFailed(detail));
    }
    const target = this.modelDir(job.model);
    rmSync(target, { recursive: true, force: true });
    renameSync(extractedDir, target);
    rmSync(unpacked, { recursive: true, force: true });
  }

  private async checkInstalled(job: TtsInstallJob): Promise<void> {
    const engine = job.backend === 'sherpa-cuda' ? this.localCudaEngine() : this.localEngine();
    if (!engine.installed || !engine.path) throw new TtsError(() => engine.problem ?? t().ttsNotReady);
    if (!this.hasModel(job.model)) throw new TtsError(() => t().ttsNotReady);
    job.append(`$ ${engine.path} --help\n`);
    const r = await this.host.run({
      bin: engine.path,
      args: ['--help'],
      env: this.localEngineEnv(engine.path),
      signal: job.abort.signal,
      timeoutMs: 30_000,
    });
    if (r.aborted) throw new Error('aborted');
    const out = `${r.stdout}${r.stderr}`;
    if (r.code !== 0 && !/usage|kokoro|output-filename/i.test(out)) {
      throw new TtsError(() => t().ttsEngineBroken(tail(out, 400) || `exit ${r.code}`));
    }
  }

  private async downloadVerified(
    job: TtsInstallJob,
    url: string,
    dest: string,
    bytes: number,
    sha256: string,
    name: string,
  ): Promise<{ downloadOk: boolean; sha256Ok: boolean }> {
    const signal = job.abort.signal;
    const part = `${dest}.part`;
    job.startDownload(bytes);
    let res: Response;
    try {
      res = await this.host.fetch(url, { signal });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new TtsError(() => t().ttsDownloadFailed(name, (err as Error).message));
    }
    if (!res.ok || !res.body) throw new TtsError(() => t().ttsDownloadFailed(name, `HTTP ${res.status}`));
    const hash = createHash('sha256');
    let received = 0;
    try {
      await pipeline(
        Readable.fromWeb(res.body as unknown as WebReadableStream),
        new Transform({
          transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback) {
            hash.update(chunk);
            received += chunk.length;
            if (received > bytes) return done(new Error(`more than ${bytes} bytes`));
            job.progress(received);
            done(null, chunk);
          },
        }),
        createWriteStream(part, { mode: 0o644 }),
        { signal },
      );
    } catch (err) {
      rmSync(part, { force: true });
      if (signal.aborted) throw err;
      throw new TtsError(() => t().ttsDownloadFailed(name, (err as Error).message));
    }
    const sha256Ok = received === bytes && hash.digest('hex') === sha256;
    if (!sha256Ok) {
      rmSync(part, { force: true });
      throw new TtsError(() => t().ttsChecksumMismatch(name));
    }
    renameSync(part, dest);
    return { downloadOk: true, sha256Ok: true };
  }
}

function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.max(0.5, Math.min(2, Math.round(rate * 100) / 100));
}

async function readLimitedBytes(res: Response, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const onAbort = () => void reader.cancel().catch(() => undefined);
  signal?.addEventListener('abort', onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`audio response exceeded ${Math.round(maxBytes / (1024 * 1024))} MB`);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

function extractErrorDetail(body: Buffer, status: number): string {
  const text = body.toString('utf8').trim();
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } | unknown };
    if (parsed && typeof parsed.error === 'object' && parsed.error !== null && 'message' in parsed.error) {
      return String((parsed.error as { message: unknown }).message).slice(0, 300);
    }
    if (typeof parsed?.error === 'string') return parsed.error.slice(0, 300);
  } catch {
    /* not JSON */
  }
  return text.slice(0, 300) || `HTTP ${status}`;
}
