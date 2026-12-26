import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, freemem, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { fileURLToPath } from 'node:url';
import { computeEffectiveMemoryBudget, evaluateMemoryFit } from '../shared/ollama';
import {
  assignCloudVoice,
  assignKokoroSpeakerId,
  assignQwenTtsVoice,
  buildOralBriefingContext,
  containsLikelySecret,
  detectTextLang,
  normalizeForKokoro,
  normalizeZhTwTermsForSpeech,
  scrubSecretsForSpeech,
  ttsBriefingRoute,
  ttsCloudMaySend,
  ttsCudaMemorySource,
  ttsCudaPlatformSupported,
  ttsInstallGate,
  ttsInstallMayPublish,
  ttsLocalExecRoute,
  ttsLocalFailureKind,
  ttsResolveCudaWheelTag,
  ttsSelectLocalBackend,
  ttsWarmupShouldRun,
} from '../shared/speechScript';
import { SHERPA_RELEASE_TAG } from '../shared/toolVersions';
import {
  API_BACKEND_LABEL,
  TTS_GPU_MODELS,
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
  type TtsCudaWheelTag,
  type TtsGpuModelId,
  type TtsGpuModelInfo,
  type TtsHardwareInfo,
  type TtsJobStep,
  type TtsJobView,
  type TtsLocalBackendId,
  type TtsLocalBackendInfo,
  type TtsLocalEngineInfo,
  type TtsLocalModelId,
  type TtsMemoryFit,
  type TtsRefVoiceInfo,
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
import { parseLinuxMemAvailable, parseMacVmStat } from './ollama';
import { runProcess, runSync, tail, type SpawnOptions, type SpawnResult } from './process';
import { relayTmpDir, RUN_TMP_PREFIXES, voiceFolder } from './protect';
import { isLocalHost, localAddresses, relayPorts } from './relaySandbox';
import type { SettingsStore } from './settings';
import {
  CudaTtsWorker,
  findPythonForTtsWorker,
  LocalTtsWorker,
  LocalWorkerError,
  MlxTtsWorker,
  QWEN_TTS_BASE_MODEL_ID,
  QWEN_TTS_BASE_MODEL_REVISION,
  sherpaCApiLibPath,
  WORKER_IDLE_MS,
  type CudaTtsWorkerInit,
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

/** Parses `CUDA Version: <major>.<minor>` from `nvidia-smi` output. */
export function parseNvidiaSmiCudaVersion(stdout: string): { major: number; minor: number } | undefined {
  const m = /CUDA Version:\s*(\d+)(?:\.(\d+))?/i.exec(stdout);
  if (!m) return undefined;
  const major = Number(m[1]);
  const minor = m[2] ? Number(m[2]) : 0;
  if (!Number.isFinite(major) || major < 12) return undefined;
  return { major, minor: Number.isFinite(minor) ? minor : 0 };
}

/** Maps a driver's max supported CUDA version to the newest compatible PyTorch CUDA wheel index tag. */
export function resolveCudaWheelTag(
  major: number,
  minor = 0,
  arch: string = 'x64',
  platform: NodeJS.Platform = 'linux',
): TtsCudaWheelTag | undefined {
  return ttsResolveCudaWheelTag(platform, arch, major, minor);
}

/** Parses `nvidia-smi --query-gpu=memory.total,memory.free --format=csv,noheader,nounits` for primary GPU (`cuda:0`, MiB). */
export function parseNvidiaPrimaryGpuMemory(stdout: string): { totalBytes: number; freeBytes: number } | undefined {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const rawParts = line.split(',').map((s) => s.trim());
    if (rawParts.length < 2 || !rawParts[0] || !rawParts[1]) return undefined;
    const totalMib = Number(rawParts[0]);
    const freeMib = Number(rawParts[1]);
    if (Number.isFinite(totalMib) && Number.isFinite(freeMib) && totalMib > 0 && freeMib >= 0) {
      return {
        totalBytes: Math.round(totalMib * 1024 * 1024),
        freeBytes: Math.round(freeMib * 1024 * 1024),
      };
    }
    return undefined;
  }
  return undefined;
}

/**
 * True when `nvidia-smi --query-gpu=memory.total,memory.free --format=csv,noheader,nounits`
 * explicitly reports `[N/A]` / `Not Supported` for the primary GPU (`cuda:0`, unified-memory NVIDIA
 * SoCs such as NVIDIA GB10 / DGX Spark or Jetson, where GPU and CPU share system RAM).
 */
export function isNvidiaUnifiedMemoryOutput(stdout: string): boolean {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length < 2) return false;
    return parts.slice(0, 2).every((p) => /^(?:\[(?:n\/a|not supported)\]|(?:n\/a|not supported))$/i.test(p));
  }
  return false;
}

const GIB = 1024 ** 3;

/** Estimated runtime unified memory needed for Qwen3-TTS-12Hz-0.6B-Base (bf16) on Apple Silicon Metal (~3.2 GiB). */
export const TTS_MLX_REQUIRED_MEMORY_BYTES = Math.round(3.2 * GIB);

/** Estimated runtime GPU VRAM needed for Qwen3-TTS-12Hz-0.6B-Base (bf16/fp16) on NVIDIA CUDA (~3.5 GiB). */
export const TTS_CUDA_REQUIRED_MEMORY_BYTES = Math.round(3.5 * GIB);

/** Estimated disk footprint for Apple Silicon MLX Metal venv (~540 MB) + Qwen3-TTS-12Hz-0.6B-Base weights (~2.4 GB). */
const TTS_MLX_VENV_BYTES = 540 * 1024 * 1024;
const TTS_MLX_WEIGHTS_BYTES = 2_520_000_000;
export const TTS_MLX_ESTIMATED_BYTES = TTS_MLX_VENV_BYTES + TTS_MLX_WEIGHTS_BYTES;
const MLX_AUDIO_PACKAGES = ['mlx-audio==0.6.13', 'pip'] as const;

/** Estimated disk footprint for NVIDIA CUDA PyTorch + qwen-tts venv (~2.7 GB) + Qwen3-TTS-12Hz-0.6B-Base weights (~2.4 GB). */
const TTS_CUDA_VENV_BYTES = 2_900_000_000;
const TTS_CUDA_WEIGHTS_BYTES = 2_520_000_000;
export const TTS_CUDA_ESTIMATED_BYTES = TTS_CUDA_VENV_BYTES + TTS_CUDA_WEIGHTS_BYTES;
const CUDA_TORCH_PACKAGES = ['torch', 'torchaudio'] as const;
const CUDA_QWEN_PACKAGES = ['qwen-tts==0.1.1'] as const;

export interface TtsGpuModelSpec {
  repoId: string;
  revision: string;
  size: number;
  repoUrl: string;
  mlxRequiredMemoryBytes: number;
  cudaRequiredMemoryBytes: number;
  readyMarkerFile: string;
  voiceClone?: true;
}

export const TTS_GPU_MODEL_SPECS: Record<TtsGpuModelId, TtsGpuModelSpec> = {
  'qwen3-base-0.6b': {
    repoId: QWEN_TTS_BASE_MODEL_ID,
    revision: QWEN_TTS_BASE_MODEL_REVISION,
    size: 2_520_000_000,
    repoUrl: `https://huggingface.co/${QWEN_TTS_BASE_MODEL_ID}`,
    mlxRequiredMemoryBytes: TTS_MLX_REQUIRED_MEMORY_BYTES,
    cudaRequiredMemoryBytes: TTS_CUDA_REQUIRED_MEMORY_BYTES,
    readyMarkerFile: '.ready',
    voiceClone: true,
  },
};

/** Exact spoken transcript of the bundled Apache-2.0 Taiwanese Mandarin reference clip (`assets/tts-ref-tw-female.wav`). */
export const BUILTIN_TW_REF_VOICE_TEXT = '在密碼學中，加密是將明文資訊改變為難以讀取的密文內容。';

function resolveBuiltinTwRefAudioPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const direct = join(here, 'assets', 'tts-ref-tw-female.wav');
  if (fileExists(direct)) return direct;
  const up = join(here, '..', 'server', 'assets', 'tts-ref-tw-female.wav');
  if (fileExists(up)) return up;
  return direct;
}

function hfHubCacheDirName(repoId: string): string {
  return `models--${repoId.replaceAll('/', '--')}`;
}

const HF_PREFETCH_SCRIPT =
  'import sys; from huggingface_hub import snapshot_download; snapshot_download(sys.argv[1], revision=sys.argv[2]); print("ok")';
const MLX_OFFLINE_PROBE_SCRIPT =
  'import sys, wave, mlx_audio; from mlx_audio.tts.utils import load_model; load_model(sys.argv[1], revision=sys.argv[2]); print("ok")';
const CUDA_OFFLINE_PROBE_SCRIPT =
  'import sys, wave, torch; from huggingface_hub import snapshot_download; from qwen_tts import Qwen3TTSModel; assert torch.cuda.is_available(), "CUDA GPU unavailable"; snap = snapshot_download(sys.argv[1], revision=(sys.argv[2] or None), local_files_only=True); Qwen3TTSModel.from_pretrained(snap, device_map="cuda:0", dtype=(torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16), attn_implementation="sdpa", local_files_only=True); print("ok")';

export interface TtsLocalModelSpec {
  asset: string;
  size: number;
  sha256: string;
  dirName: string;
  modelFile: string;
  repoUrl: string;
  requiredMemoryBytes: number;
}

export const TTS_LOCAL_MODEL_SPECS: Record<TtsLocalModelId, TtsLocalModelSpec> = {
  'kokoro-int8-v1.1': {
    asset: 'kokoro-int8-multi-lang-v1_1.tar.bz2',
    size: 147_052_523,
    sha256: '259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c',
    dirName: 'kokoro-int8-multi-lang-v1_1',
    modelFile: 'model.int8.onnx',
    repoUrl: 'https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models',
    requiredMemoryBytes: Math.round(0.6 * GIB),
  },
  'kokoro-v1.1': {
    asset: 'kokoro-multi-lang-v1_1.tar.bz2',
    size: 364_855_331,
    sha256: 'b78e1ac42b852e839cceaafbe88f66806bf5860992d1d7b9a3f2ad1198427aed',
    dirName: 'kokoro-multi-lang-v1_1',
    modelFile: 'model.onnx',
    repoUrl: 'https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models',
    requiredMemoryBytes: Math.round(1.0 * GIB),
  },
};

const SPARE_BYTES = 256 * 1024 * 1024;
const SPEAK_TIMEOUT_MS = 90_000;
const WARM_AGAIN_MS = 10 * 60_000;
const WARMUP_TIMEOUT_MS = 90_000;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 32;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_BRIEFING_CACHE = 24;
const LOG_MAX = 32_000;

export interface TtsAudioResult {
  audio: Buffer;
  contentType: string;
  cached: boolean;
  /** Playback rate baked into `audio` (1 for Qwen3-TTS GPU backends so the browser applies `playbackRate`). */
  synthesizedRate: number;
}

export interface TtsSpeakInput {
  text: string;
  speakerKey?: string;
  roster?: readonly string[];
  rate?: number;
  lang?: Lang;
  fromSecretCard?: boolean;
}

export interface TtsMemoryProbe {
  totalRamBytes: number;
  availableRamBytes: number;
  unifiedMemory: boolean;
  gpuVramTotalBytes?: number;
  gpuVramFreeBytes?: number;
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
  /** Override Python 3 lookup for the resident C API / GPU workers (`null` disables, `undefined` auto-detects). */
  pythonBin?: string | null;
  /** Override `uv` lookup for isolated GPU venv creation (`null` disables `uv` and uses `python3 -m venv`). */
  uvBin?: string | null;
  /** Override detected platform/GPU hardware info (primarily for deterministic offline tests). */
  hardware?: TtsHardwareInfo;
  /** Override host RAM / GPU VRAM probing (primarily for deterministic offline tests). */
  probeMemory?: () => TtsMemoryProbe;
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
    readonly gpuModel?: TtsGpuModelId,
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
      ...(this.gpuModel ? { gpuModel: this.gpuModel } : {}),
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
  synthesizedRate: number;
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
  private warmGpuModel?: TtsGpuModelId;
  private warmBackend?: TtsLocalBackendId;
  private warmedAt = 0;
  private warmedModel?: TtsLocalModelId;
  private warmedGpuModel?: TtsGpuModelId;
  private warmedBackend?: TtsLocalBackendId;
  private warmupMs?: number;
  private warmupState: TtsWarmupState = 'idle';
  private warmupError?: string;
  private readonly worker: LocalTtsWorker;
  private readonly mlxWorker: MlxTtsWorker;
  private readonly cudaWorker: CudaTtsWorker;
  private readonly brokenWorkers = new Set<string>();
  private localQueue: Promise<void> = Promise.resolve();
  private cachedHardware?: TtsHardwareInfo;
  private cachedMemory?: { probe: TtsMemoryProbe; at: number };

  constructor(
    private readonly settings: SettingsStore,
    host?: Partial<TtsHost>,
  ) {
    this.host = { ...defaultHost(), ...host };
    const idleMs = this.host.workerIdleMs ?? WORKER_IDLE_MS;
    this.worker = new LocalTtsWorker(this.host.run, idleMs);
    this.mlxWorker = new MlxTtsWorker(this.host.run, idleMs);
    this.cudaWorker = new CudaTtsWorker(this.host.run, idleMs);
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

  /** Probes host RAM and GPU VRAM (cached briefly, mirroring Ollama's host memory detection). */
  private probeHostMemory(): TtsMemoryProbe {
    if (this.host.probeMemory) return this.host.probeMemory();
    const now = Date.now();
    if (this.cachedMemory && now - this.cachedMemory.at < 10_000) return this.cachedMemory.probe;
    const { platform, arch, env } = this.host;
    const sameHost = platform === process.platform && arch === process.arch;
    const totalRamBytes = totalmem();
    let availableRamBytes = freemem();
    let unifiedMemory = platform === 'darwin' && arch === 'arm64';
    if (sameHost && platform === 'darwin') {
      try {
        const r = runSync('/usr/bin/vm_stat', [], { timeoutMs: 2000, env });
        if (r.status === 0 && r.stdout) {
          const parsed = parseMacVmStat(r.stdout);
          if (parsed !== undefined) availableRamBytes = Math.min(totalRamBytes, parsed);
        }
      } catch {
        /* fallback to freemem */
      }
    } else if (sameHost && platform === 'linux') {
      try {
        const parsed = parseLinuxMemAvailable(readFileSync('/proc/meminfo', 'utf8'));
        if (parsed !== undefined) availableRamBytes = Math.min(totalRamBytes, parsed);
      } catch {
        /* fallback to freemem */
      }
    }
    let gpuVramTotalBytes: number | undefined;
    let gpuVramFreeBytes: number | undefined;
    if (sameHost && ttsCudaPlatformSupported(platform, arch)) {
      const smi = findOnPath('nvidia-smi', env, platform, platform === 'linux' ? ['/usr/lib/wsl/lib'] : undefined);
      if (smi) {
        try {
          const r = runSync(smi, ['--query-gpu=memory.total,memory.free', '--format=csv,noheader,nounits'], { timeoutMs: 2500, env });
          if (r.status === 0 && r.stdout) {
            const parsed = parseNvidiaPrimaryGpuMemory(r.stdout);
            if (parsed) {
              gpuVramTotalBytes = parsed.totalBytes;
              gpuVramFreeBytes = parsed.freeBytes;
            } else if (platform === 'linux' && arch === 'arm64' && isNvidiaUnifiedMemoryOutput(r.stdout)) {
              unifiedMemory = true;
            }
          }
        } catch {
          /* nvidia-smi memory query unavailable */
        }
      }
    }
    const probe: TtsMemoryProbe = {
      totalRamBytes,
      availableRamBytes,
      unifiedMemory,
      ...(gpuVramTotalBytes !== undefined ? { gpuVramTotalBytes, gpuVramFreeBytes } : {}),
    };
    this.cachedMemory = { probe, at: now };
    return probe;
  }

  private effectiveMemoryBudgets(hw: TtsHardwareInfo): {
    gpuTotalBytes?: number;
    gpuAvailableBytes?: number;
    ramAvailableBytes: number;
    unifiedMemory?: boolean;
  } {
    if (this.host.hardware && !this.host.probeMemory && (hw.gpuMemoryAvailableBytes !== undefined || hw.ramAvailableBytes !== undefined)) {
      return {
        gpuTotalBytes: hw.gpuMemoryTotalBytes,
        gpuAvailableBytes: hw.gpuMemoryAvailableBytes,
        ramAvailableBytes: hw.ramAvailableBytes ?? computeEffectiveMemoryBudget({ ...this.probeHostMemory(), unifiedMemory: false }),
        ...(hw.unifiedMemory ? { unifiedMemory: true } : {}),
      };
    }
    const mem = this.probeHostMemory();
    // Mirror Ollama's `evictableOllamaBytes`: memory already held by our own active resident TTS worker
    // is reusable/already-allocated for this model so warming up never causes the model to mark itself insufficient.
    const cpuHeld = this.worker.isActive() ? TTS_LOCAL_MODEL_SPECS[this.settings.tts.localModel].requiredMemoryBytes : 0;
    const activeGpuSpec = TTS_GPU_MODEL_SPECS[this.settings.tts.localGpuModel];
    const mlxHeld = this.mlxWorker.isActive() ? activeGpuSpec.mlxRequiredMemoryBytes : 0;
    const cudaHeld = this.cudaWorker.isActive() ? activeGpuSpec.cudaRequiredMemoryBytes : 0;
    const ramAvailableBytes = computeEffectiveMemoryBudget({
      totalRamBytes: mem.totalRamBytes,
      availableRamBytes: mem.availableRamBytes,
      unifiedMemory: false,
      evictableOllamaBytes: cpuHeld,
    });
    if (hw.gpu === 'metal') {
      const gpuAvailableBytes = computeEffectiveMemoryBudget({
        totalRamBytes: mem.totalRamBytes,
        availableRamBytes: mem.availableRamBytes,
        unifiedMemory: true,
        evictableOllamaBytes: mlxHeld,
      });
      return { gpuTotalBytes: mem.totalRamBytes, gpuAvailableBytes, ramAvailableBytes, unifiedMemory: true };
    }
    if (hw.gpu === 'cuda') {
      const hasDiscreteVram = Boolean(mem.gpuVramTotalBytes && mem.gpuVramTotalBytes > 0);
      const memSource = ttsCudaMemorySource(
        this.host.platform,
        this.host.arch,
        hasDiscreteVram,
        mem.unifiedMemory || Boolean(hw.unifiedMemory),
      );
      if (memSource === 'discrete-vram') {
        // PyTorch CUDA loads Qwen3-TTS strictly onto cuda:0 VRAM (no CPU RAM layer offload).
        const total = mem.gpuVramTotalBytes!;
        const free = mem.gpuVramFreeBytes !== undefined && mem.gpuVramFreeBytes >= 0 ? mem.gpuVramFreeBytes : total;
        return {
          gpuTotalBytes: total,
          gpuAvailableBytes: Math.min(total, free + cudaHeld),
          ramAvailableBytes,
        };
      }
      if (memSource === 'unified-ram') {
        // Unified-memory Linux ARM64 NVIDIA SoCs (e.g. GB10 / DGX Spark, Jetson) share host RAM with CUDA.
        const gpuAvailableBytes = computeEffectiveMemoryBudget({
          totalRamBytes: mem.totalRamBytes,
          availableRamBytes: mem.availableRamBytes,
          unifiedMemory: true,
          evictableOllamaBytes: cudaHeld,
        });
        return { gpuTotalBytes: mem.totalRamBytes, gpuAvailableBytes, ramAvailableBytes, unifiedMemory: true };
      }
      return {
        gpuTotalBytes: undefined,
        gpuAvailableBytes: undefined,
        ramAvailableBytes,
      };
    }
    return {
      gpuTotalBytes: hw.gpuMemoryTotalBytes,
      gpuAvailableBytes: hw.gpuMemoryAvailableBytes,
      ramAvailableBytes,
      ...(hw.unifiedMemory ? { unifiedMemory: true } : {}),
    };
  }

  /** Detects GPU hardware once per service instance and enriches it with live GPU/RAM memory budgets. */
  private hardwareInfo(): TtsHardwareInfo {
    let base: TtsHardwareInfo;
    if (this.host.hardware) {
      base = this.host.hardware;
    } else if (this.cachedHardware) {
      base = this.cachedHardware;
    } else {
      const { platform, arch, env } = this.host;
      const key = `${platform}-${arch}`;
      const hasGpuPython = Boolean(this.resolveUvBin() || this.resolvePythonBin());
      if (platform === 'darwin' && arch === 'arm64') {
        base = {
          platform: key,
          gpu: 'metal',
          gpuLabel: 'Apple Silicon (Metal / MLX)',
          unifiedMemory: true,
          recommendedBackend: hasGpuPython ? 'mlx-metal' : 'sherpa-cpu',
        };
      } else if (ttsCudaPlatformSupported(platform, arch) && platform === process.platform && arch === process.arch) {
        // Include /usr/lib/wsl/lib on Linux so NVIDIA CUDA on WSL2 is detected even in non-login shells.
        const smi = findOnPath('nvidia-smi', env, platform, platform === 'linux' ? ['/usr/lib/wsl/lib'] : undefined);
        let cudaVer: { major: number; minor: number } | undefined;
        if (smi) {
          try {
            const r = runSync(smi, [], { timeoutMs: 2500, env });
            if (r.status === 0 && r.stdout) cudaVer = parseNvidiaSmiCudaVersion(r.stdout);
          } catch {
            /* nvidia-smi probe unavailable */
          }
        }
        const wheelTag = cudaVer ? resolveCudaWheelTag(cudaVer.major, cudaVer.minor, arch, platform) : undefined;
        if (cudaVer && wheelTag) {
          const major: 12 | 13 = cudaVer.major >= 13 ? 13 : 12;
          base = {
            platform: key,
            gpu: 'cuda',
            gpuLabel: `NVIDIA CUDA (${major}.x)`,
            cudaMajor: major,
            cudaWheelTag: wheelTag,
            recommendedBackend: hasGpuPython ? 'qwen-cuda' : 'sherpa-cpu',
          };
        } else if (platform === 'linux' && existsSync('/dev/kfd')) {
          base = { platform: key, gpu: 'rocm', gpuLabel: 'AMD ROCm (CPU TTS)', recommendedBackend: 'sherpa-cpu' };
        } else {
          base = { platform: key, gpu: 'none', gpuLabel: 'CPU', recommendedBackend: 'sherpa-cpu' };
        }
      } else {
        base = { platform: key, gpu: 'none', gpuLabel: 'CPU', recommendedBackend: 'sherpa-cpu' };
      }
      this.cachedHardware = base;
    }

    const budgets = this.effectiveMemoryBudgets(base);
    let recommendedBackend = base.recommendedBackend;
    if (recommendedBackend === 'mlx-metal' && budgets.gpuAvailableBytes !== undefined) {
      if (evaluateMemoryFit(TTS_MLX_REQUIRED_MEMORY_BYTES, budgets.gpuAvailableBytes) === 'insufficient') {
        recommendedBackend = 'sherpa-cpu';
      }
    } else if (recommendedBackend === 'qwen-cuda' && budgets.gpuAvailableBytes !== undefined) {
      if (evaluateMemoryFit(TTS_CUDA_REQUIRED_MEMORY_BYTES, budgets.gpuAvailableBytes) === 'insufficient') {
        recommendedBackend = 'sherpa-cpu';
      }
    }
    const { unifiedMemory: _ignoredUnified, ...baseRest } = base;
    return {
      ...baseRest,
      recommendedBackend,
      ...(budgets.unifiedMemory ? { unifiedMemory: true } : {}),
      ...(budgets.gpuTotalBytes !== undefined ? { gpuMemoryTotalBytes: budgets.gpuTotalBytes } : {}),
      ...(budgets.gpuAvailableBytes !== undefined ? { gpuMemoryAvailableBytes: budgets.gpuAvailableBytes } : {}),
      ramAvailableBytes: budgets.ramAvailableBytes,
    };
  }

  private get engineDir(): string {
    return join(this.host.dir, 'engine', TTS_SHERPA_TAG);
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

  private gpuReadyMarker(id: TtsGpuModelId): string {
    const spec = TTS_GPU_MODEL_SPECS[id];
    return `${spec.repoId}@${spec.revision}`;
  }

  private mlxReadyFile(id: TtsGpuModelId = this.settings.tts.localGpuModel): string {
    return join(this.mlxDir, TTS_GPU_MODEL_SPECS[id].readyMarkerFile);
  }

  private get mlxVenvReadyFile(): string {
    return join(this.mlxDir, '.venv-ready');
  }

  private hasMlxModel(id: TtsGpuModelId = this.settings.tts.localGpuModel): boolean {
    const markerFile = this.mlxReadyFile(id);
    if (!fileExists(this.mlxPython) || !fileExists(markerFile)) return false;
    try {
      return readFileSync(markerFile, 'utf8').trim() === this.gpuReadyMarker(id);
    } catch {
      return false;
    }
  }

  private hasAnyMlxModel(): boolean {
    return TTS_GPU_MODELS.some((id) => this.hasMlxModel(id));
  }

  private get cudaDir(): string {
    return join(this.host.dir, 'cuda');
  }

  private get cudaPython(): string {
    return this.host.platform === 'win32'
      ? join(this.cudaDir, 'venv', 'Scripts', 'python.exe')
      : join(this.cudaDir, 'venv', 'bin', 'python');
  }

  private get cudaCacheDir(): string {
    return join(this.cudaDir, 'cache');
  }

  private cudaReadyFile(id: TtsGpuModelId = this.settings.tts.localGpuModel): string {
    return join(this.cudaDir, TTS_GPU_MODEL_SPECS[id].readyMarkerFile);
  }

  private get cudaVenvReadyFile(): string {
    return join(this.cudaDir, '.venv-ready');
  }

  private hasCudaModel(id: TtsGpuModelId = this.settings.tts.localGpuModel): boolean {
    const markerFile = this.cudaReadyFile(id);
    if (!fileExists(this.cudaPython) || !fileExists(markerFile)) return false;
    try {
      return readFileSync(markerFile, 'utf8').trim() === this.gpuReadyMarker(id);
    } catch {
      return false;
    }
  }

  private hasAnyCudaModel(): boolean {
    return TTS_GPU_MODELS.some((id) => this.hasCudaModel(id));
  }

  private get refVoiceDir(): string {
    return join(this.host.dir, 'ref-voice');
  }

  private get customRefVoiceFile(): string {
    return join(this.refVoiceDir, 'custom.wav');
  }

  private hasCustomRefVoice(): boolean {
    try {
      const st = lstatSync(this.customRefVoiceFile);
      return st.isFile() && st.size > 44;
    } catch {
      return false;
    }
  }

  refVoiceStatus(): TtsRefVoiceInfo {
    const hasCustom = this.hasCustomRefVoice();
    const customText = this.settings.tts.localRefVoiceText.trim();
    if (hasCustom && customText) {
      let customBytes: number | undefined;
      try {
        customBytes = statSync(this.customRefVoiceFile).size;
      } catch {
        /* ignore */
      }
      return {
        source: 'custom',
        text: customText,
        hasCustomAudio: true,
        ...(customBytes !== undefined ? { customBytes } : {}),
      };
    }
    return {
      source: 'builtin-tw',
      text: BUILTIN_TW_REF_VOICE_TEXT,
      hasCustomAudio: false,
    };
  }

  private activeRefVoice(): { audioPath: string; text: string; cacheTag: string } {
    const info = this.refVoiceStatus();
    if (info.source === 'custom') {
      let mtime = 0;
      try {
        mtime = Math.floor(statSync(this.customRefVoiceFile).mtimeMs);
      } catch {
        /* ignore */
      }
      return {
        audioPath: this.customRefVoiceFile,
        text: info.text,
        cacheTag: `custom:${mtime}:${info.text}`,
      };
    }
    return {
      audioPath: resolveBuiltinTwRefAudioPath(),
      text: BUILTIN_TW_REF_VOICE_TEXT,
      cacheTag: `builtin-tw:${BUILTIN_TW_REF_VOICE_TEXT}`,
    };
  }

  saveRefVoice(audio: Buffer, text: string): TtsStatus {
    mkdirSync(this.refVoiceDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.customRefVoiceFile}.tmp`;
    writeFileSync(tmp, audio, { mode: 0o600 });
    renameSync(tmp, this.customRefVoiceFile);
    this.settings.setTts({ localRefVoiceText: text.trim() });
    this.audioCache.clear();
    this.cacheBytes = 0;
    return this.status();
  }

  resetRefVoice(): TtsStatus {
    rmSync(this.customRefVoiceFile, { force: true });
    rmSync(`${this.customRefVoiceFile}.tmp`, { force: true });
    this.settings.setTts({ localRefVoiceText: '' });
    this.audioCache.clear();
    this.cacheBytes = 0;
    return this.status();
  }

  refVoiceAudio(): { audio: Buffer; contentType: string } {
    const active = this.activeRefVoice();
    try {
      const st = lstatSync(active.audioPath);
      if (!st.isFile()) throw new Error('not a regular file');
      return { audio: readFileSync(active.audioPath), contentType: 'audio/wav' };
    } catch {
      throw new HttpError(404, t().ttsRefVoiceInvalid);
    }
  }

  private gpuOfflineEnv(cacheDir: string): NodeJS.ProcessEnv {
    return {
      ...this.host.env,
      HF_HOME: cacheDir,
      HF_HUB_OFFLINE: '1',
      HF_HUB_DISABLE_TELEMETRY: '1',
      GRADIO_ANALYTICS_ENABLED: 'False',
      DO_NOT_TRACK: '1',
      TOKENIZERS_PARALLELISM: 'false',
    };
  }

  private gpuInstallEnv(cacheDir?: string): NodeJS.ProcessEnv {
    return {
      ...this.host.env,
      ...(cacheDir ? { HF_HOME: cacheDir } : {}),
      HF_HUB_DISABLE_TELEMETRY: '1',
      GRADIO_ANALYTICS_ENABLED: 'False',
      DO_NOT_TRACK: '1',
      PIP_DISABLE_PIP_VERSION_CHECK: '1',
      TOKENIZERS_PARALLELISM: 'false',
    };
  }

  private mlxWorkerInit(gpuModel: TtsGpuModelId = this.settings.tts.localGpuModel): MlxTtsWorkerInit {
    const spec = TTS_GPU_MODEL_SPECS[gpuModel];
    return {
      pythonBin: this.mlxPython,
      cwd: this.mlxDir,
      env: this.gpuOfflineEnv(this.mlxCacheDir),
      model: spec.repoId,
      revision: spec.revision,
    };
  }

  private cudaWorkerInit(gpuModel: TtsGpuModelId = this.settings.tts.localGpuModel): CudaTtsWorkerInit {
    const spec = TTS_GPU_MODEL_SPECS[gpuModel];
    return {
      pythonBin: this.cudaPython,
      cwd: this.cudaDir,
      env: this.gpuOfflineEnv(this.cudaCacheDir),
      model: spec.repoId,
      revision: spec.revision,
    };
  }

  private hasCudaHardware(): boolean {
    const hw = this.hardwareInfo();
    return ttsCudaPlatformSupported(this.host.platform, this.host.arch) && hw.gpu === 'cuda';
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
    const cpuEngine = this.localEngine();
    const hasModel = this.hasModel(this.settings.tts.localModel);
    const hasGpuPython = Boolean(this.resolveUvBin() || this.resolvePythonBin());
    const cudaInstalled = this.hasAnyCudaModel();
    return ttsSelectLocalBackend({
      pref: this.settings.tts.localBackend,
      isAppleSilicon: this.host.platform === 'darwin' && this.host.arch === 'arm64',
      hasLinuxCuda: this.hasCudaHardware() && (cudaInstalled || hasGpuPython),
      mlxInstalled: this.hasAnyMlxModel(),
      cudaInstalled,
      cpuInstalled: cpuEngine.installed && hasModel,
      hasMlxPython: hasGpuPython,
    });
  }

  private isBackendReady(
    backend: TtsLocalBackendId,
    modelId: TtsLocalModelId,
    gpuModelId: TtsGpuModelId = this.settings.tts.localGpuModel,
  ): boolean {
    if (backend === 'mlx-metal') return this.hasMlxModel(gpuModelId);
    if (backend === 'qwen-cuda') return this.hasCudaModel(gpuModelId);
    return this.localEngine().installed && this.hasModel(modelId);
  }

  private localGpuModelsStatus(backend: TtsLocalBackendId, hw: TtsHardwareInfo): TtsGpuModelInfo[] {
    const isCuda = backend === 'qwen-cuda';
    const isMlx = backend === 'mlx-metal';
    const avail = hw.gpuMemoryAvailableBytes;
    return TTS_GPU_MODELS.map((id) => {
      const spec = TTS_GPU_MODEL_SPECS[id];
      const requiredMemoryBytes = isCuda ? spec.cudaRequiredMemoryBytes : spec.mlxRequiredMemoryBytes;
      const fit: TtsMemoryFit = avail !== undefined ? evaluateMemoryFit(requiredMemoryBytes, avail) : 'unknown';
      const downloaded = isMlx ? this.hasMlxModel(id) : isCuda ? this.hasCudaModel(id) : false;
      return {
        id,
        size: spec.size,
        downloaded,
        recommended: id === 'qwen3-base-0.6b',
        url: spec.repoUrl,
        requiredMemoryBytes,
        fit,
        ...(spec.voiceClone ? { voiceClone: true as const } : {}),
      };
    });
  }

  private localBackendsStatus(): TtsLocalBackendInfo[] {
    const hw = this.hardwareInfo();
    const cpuEngine = this.localEngine();
    const hasGpuPython = Boolean(this.resolveUvBin() || this.resolvePythonBin());
    const out: TtsLocalBackendInfo[] = [];
    if (this.host.platform === 'darwin' && this.host.arch === 'arm64') {
      const mlxInstalled = this.hasAnyMlxModel();
      const avail = hw.gpuMemoryAvailableBytes;
      const fit: TtsMemoryFit = avail !== undefined ? evaluateMemoryFit(TTS_MLX_REQUIRED_MEMORY_BYTES, avail) : 'unknown';
      out.push({
        id: 'mlx-metal',
        installed: mlxInstalled,
        supported: mlxInstalled || hasGpuPython,
        recommended: hw.recommendedBackend === 'mlx-metal' && fit !== 'insufficient',
        downloadSize: TTS_MLX_ESTIMATED_BYTES,
        requiredMemoryBytes: TTS_MLX_REQUIRED_MEMORY_BYTES,
        ...(avail !== undefined ? { availableMemoryBytes: avail } : {}),
        fit,
        ...(!hasGpuPython && !mlxInstalled ? { problem: t().ttsMlxPythonRequired } : {}),
      });
    }
    if (this.hasCudaHardware()) {
      const cudaInstalled = this.hasAnyCudaModel();
      const avail = hw.gpuMemoryAvailableBytes;
      const fit: TtsMemoryFit = avail !== undefined ? evaluateMemoryFit(TTS_CUDA_REQUIRED_MEMORY_BYTES, avail) : 'unknown';
      out.push({
        id: 'qwen-cuda',
        installed: cudaInstalled,
        supported: cudaInstalled || hasGpuPython,
        recommended: hw.recommendedBackend === 'qwen-cuda' && (cudaInstalled || hasGpuPython) && fit !== 'insufficient',
        downloadSize: TTS_CUDA_ESTIMATED_BYTES,
        requiredMemoryBytes: TTS_CUDA_REQUIRED_MEMORY_BYTES,
        ...(avail !== undefined ? { availableMemoryBytes: avail } : {}),
        fit,
        ...(!hasGpuPython && !cudaInstalled ? { problem: t().ttsCudaPythonRequired } : {}),
      });
    }
    const cpuReq = TTS_LOCAL_MODEL_SPECS[this.settings.tts.localModel].requiredMemoryBytes;
    const cpuAvail = hw.ramAvailableBytes;
    const cpuFit: TtsMemoryFit = cpuAvail !== undefined ? evaluateMemoryFit(cpuReq, cpuAvail) : 'unknown';
    out.push({
      id: 'sherpa-cpu',
      installed: cpuEngine.installed,
      supported: cpuEngine.installed || cpuEngine.supported,
      recommended: hw.recommendedBackend === 'sherpa-cpu',
      ...(cpuEngine.downloadSize ? { downloadSize: cpuEngine.downloadSize } : {}),
      requiredMemoryBytes: cpuReq,
      ...(cpuAvail !== undefined ? { availableMemoryBytes: cpuAvail } : {}),
      fit: cpuFit,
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
    const gpuModel = this.settings.tts.localGpuModel;
    const backend = this.activeBackend();
    const isGpu = backend === 'mlx-metal' || backend === 'qwen-cuda';
    const targetMatch = (m?: TtsLocalModelId, g?: TtsGpuModelId, b?: TtsLocalBackendId) =>
      b === backend && (isGpu ? g === gpuModel : m === model);
    if (this.warmupState === 'warming' && targetMatch(this.warmModel, this.warmGpuModel, this.warmBackend)) {
      return { state: 'warming', model, ...(isGpu ? { gpuModel } : {}), backend };
    }
    if (
      this.warmupState === 'ready' &&
      targetMatch(this.warmedModel, this.warmedGpuModel, this.warmedBackend) &&
      this.isBackendReady(backend, model, gpuModel)
    ) {
      return {
        state: 'ready',
        model,
        ...(isGpu ? { gpuModel } : {}),
        backend,
        ...(this.warmupMs !== undefined ? { ms: this.warmupMs } : {}),
      };
    }
    if (this.warmupState === 'failed' && targetMatch(this.warmModel, this.warmGpuModel, this.warmBackend)) {
      return {
        state: 'failed',
        model,
        ...(isGpu ? { gpuModel } : {}),
        backend,
        ...(this.warmupError ? { error: this.warmupError } : {}),
      };
    }
    return { state: 'idle' };
  }

  private resetWarmup(): void {
    this.warmAbort?.abort();
    this.warmAbort = undefined;
    this.warming = undefined;
    this.warmModel = undefined;
    this.warmGpuModel = undefined;
    this.warmBackend = undefined;
    this.warmedAt = 0;
    this.warmedModel = undefined;
    this.warmedGpuModel = undefined;
    this.warmedBackend = undefined;
    this.warmupMs = undefined;
    this.warmupState = 'idle';
    this.warmupError = undefined;
    this.worker.stop();
    this.mlxWorker.stop();
    this.cudaWorker.stop();
  }

  /**
   * Warms up the active local backend in the background (resident MLX/CUDA Qwen3-TTS 0.6B GPU worker,
   * or CPU sherpa-onnx C API worker / CLI page-cache warmup).
   */
  prepare(opts: { force?: boolean } = {}): TtsStatus {
    const s = this.settings.tts;
    const modelId = s.localModel;
    const gpuModelId = s.localGpuModel;
    const backend = this.activeBackend();
    const isGpu = backend === 'mlx-metal' || backend === 'qwen-cuda';
    const localReady = this.isBackendReady(backend, modelId, gpuModelId);
    const sameWarmTarget = this.warmBackend === backend && (isGpu ? this.warmGpuModel === gpuModelId : this.warmModel === modelId);
    const sameWarmedTarget = this.warmedBackend === backend && (isGpu ? this.warmedGpuModel === gpuModelId : this.warmedModel === modelId);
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

    const engine = this.localEngine();
    if (!isGpu && !engine.path) return this.status();

    this.warmAbort?.abort();
    const abort = new AbortController();
    this.warmAbort = abort;
    this.warmModel = modelId;
    this.warmGpuModel = isGpu ? gpuModelId : undefined;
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
        const ref = isGpu && gpuModelId === 'qwen3-base-0.6b' ? this.activeRefVoice() : undefined;
        const warmSpeak = {
          text: '好',
          voice: 'Vivian',
          language: 'Chinese' as const,
          outFile,
          ...(ref ? { refAudio: ref.audioPath, refText: ref.text } : {}),
        };
        if (backend === 'mlx-metal') {
          await this.mlxWorker.speak(this.mlxWorkerInit(gpuModelId), warmSpeak, {
            timeoutMs: WARMUP_TIMEOUT_MS,
            signal: abort.signal,
          });
          ok = fileExists(outFile) ? { ok: true } : { ok: false, detail: 'mlx warmup produced no audio' };
        } else if (backend === 'qwen-cuda') {
          await this.cudaWorker.speak(this.cudaWorkerInit(gpuModelId), warmSpeak, {
            timeoutMs: WARMUP_TIMEOUT_MS,
            signal: abort.signal,
          });
          ok = fileExists(outFile) ? { ok: true } : { ok: false, detail: 'cuda warmup produced no audio' };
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
            'cpu',
          );
        }
        if (abort.signal.aborted || this.warmAbort !== abort) return;
        if (ok.ok) {
          this.warmedAt = Date.now();
          this.warmedModel = modelId;
          this.warmedGpuModel = isGpu ? gpuModelId : undefined;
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
    const engine = this.localEngine();
    const localReady = this.isBackendReady(activeBackend, s.localModel, s.localGpuModel);
    const ready = s.mode === 'browser' ? true : s.mode === 'cloud' ? cloud.ready : localReady;
    return {
      ready,
      mode: s.mode,
      speechDepth: s.speechDepth,
      autoRead: s.autoRead,
      streamRead: s.streamRead,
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
        models: TTS_LOCAL_MODELS.map((id) => {
          const spec = TTS_LOCAL_MODEL_SPECS[id];
          const fit: TtsMemoryFit =
            hardware.ramAvailableBytes !== undefined ? evaluateMemoryFit(spec.requiredMemoryBytes, hardware.ramAvailableBytes) : 'unknown';
          return {
            id,
            size: spec.size,
            downloaded: this.hasModel(id),
            recommended: id === 'kokoro-v1.1',
            url: spec.repoUrl,
            requiredMemoryBytes: spec.requiredMemoryBytes,
            fit,
          };
        }),
        model: s.localModel,
        gpuModels: this.localGpuModelsStatus(activeBackend, hardware),
        gpuModel: s.localGpuModel,
        refVoice: this.refVoiceStatus(),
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
    if (before.localRefVoiceText !== after.localRefVoiceText) {
      this.audioCache.clear();
      this.cacheBytes = 0;
    }
    if (after.mode !== 'local') {
      if (this.warming) {
        this.warmAbort?.abort();
        this.warmAbort = undefined;
        this.warming = undefined;
        if (this.warmupState === 'warming') this.warmupState = 'idle';
      }
      this.worker.stop();
      this.mlxWorker.stop();
      this.cudaWorker.stop();
    } else {
      const switchedToLocal = before.mode !== 'local';
      const changedLocalTarget =
        before.localModel !== after.localModel ||
        before.localGpuModel !== after.localGpuModel ||
        before.localBin !== after.localBin ||
        before.localBackend !== after.localBackend;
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
    const spokenText = detectTextLang(cleanText, lang) === 'zh-TW' ? normalizeZhTwTermsForSpeech(cleanText) : cleanText;
    if (spokenText.length > TTS_MAX_CHARS) throw new HttpError(400, t().ttsTextTooLong(TTS_MAX_CHARS));
    const rate = clampRate(input.rate ?? s.rate);
    const speakerKey = input.speakerKey?.trim() || '__default__';
    const roster = input.roster ?? [];

    if (s.mode === 'browser') {
      throw new HttpError(400, t().ttsNotReady);
    }
    if (s.mode === 'cloud') {
      return this.speakCloud(spokenText, speakerKey, roster, rate, Boolean(input.fromSecretCard), signal);
    }
    return this.speakLocal(spokenText, speakerKey, roster, rate, lang, signal);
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
    const entry: CacheEntry = { audio: body, contentType, synthesizedRate: rate };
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
    const gpuModelId = this.settings.tts.localGpuModel;
    const backend = this.activeBackend();
    if (!this.isBackendReady(backend, modelId, gpuModelId)) {
      throw new HttpError(503, t().ttsNotReady);
    }
    const effectiveLang = detectTextLang(text, lang);
    const isGpu = backend === 'mlx-metal' || backend === 'qwen-cuda';
    const isBaseClone = isGpu && gpuModelId === 'qwen3-base-0.6b';
    const ref = isBaseClone ? this.activeRefVoice() : undefined;
    const normalized = isGpu ? text : normalizeForKokoro(text, effectiveLang) || text;
    const sid = assignKokoroSpeakerId(speakerKey, roster, effectiveLang, this.settings.tts.distinctVoices);
    const qwenVoice = assignQwenTtsVoice(speakerKey, roster, effectiveLang, this.settings.tts.distinctVoices);
    const qwenLang: 'Chinese' | 'English' = effectiveLang === 'zh-TW' ? 'Chinese' : 'English';
    const keyHash = this.cacheKey([
      'local',
      backend,
      isGpu ? TTS_GPU_MODEL_SPECS[gpuModelId].repoId : modelId,
      isGpu ? (ref ? ref.cacheTag : qwenVoice) : String(sid),
      isGpu ? '1.00' : rate.toFixed(2),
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
        let synthesizedRate = isGpu ? 1 : rate;
        if (backend === 'mlx-metal' || backend === 'qwen-cuda') {
          try {
            const speakReq = {
              text: normalized,
              voice: qwenVoice,
              language: qwenLang,
              outFile,
              ...(ref ? { refAudio: ref.audioPath, refText: ref.text } : {}),
            };
            if (backend === 'mlx-metal') {
              await this.mlxWorker.speak(this.mlxWorkerInit(gpuModelId), speakReq, { timeoutMs, signal });
            } else {
              await this.cudaWorker.speak(this.cudaWorkerInit(gpuModelId), speakReq, { timeoutMs, signal });
            }
            res = fileExists(outFile) ? { ok: true } : { ok: false, kind: 'failed', detail: `${backend} worker produced no wav output` };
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
                synthesizedRate = rate;
                const cpuText = normalizeForKokoro(text, effectiveLang) || text;
                res = await this.synthesizeLocalToFile(
                  cpuEngine,
                  cpuEngine.path,
                  modelId,
                  this.modelDir(modelId),
                  sid,
                  rate,
                  outFile,
                  cpuText,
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
          const engine = this.localEngine();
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
            'cpu',
          );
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
        this.warmedGpuModel = usedBackend === 'mlx-metal' || usedBackend === 'qwen-cuda' ? gpuModelId : undefined;
        this.warmedBackend = usedBackend;
        if (this.warmupState !== 'warming') {
          this.warmupState = 'ready';
          this.warmupError = undefined;
        }
        const entry: CacheEntry = { audio, contentType: 'audio/wav', synthesizedRate };
        // Never store CPU fallback audio under a GPU cache key (which omits `rate` and would mask GPU recovery).
        if (usedBackend === backend) this.putCached(keyHash, entry);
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
          ? '你是 Harness Relay 的口語簡報助理。請根據以下團隊最新一輪的討論紀錄，用自然、流暢的台灣繁體中文口語與慣用語（例如「檔案、專案、程式碼、記憶體、設定、伺服器、資料、支援、預設、使用者」，避免中國大陸用語），寫一段約 120 到 260 字的口頭重點回報，讓使用者閉著眼睛用聽的就能理解：1) 哪些成員做了什麼、最終結論是什麼；2) 有沒有需要使用者決定的事或風險。不要使用 Markdown 符號、項目符號、程式碼、URL 或括號編號，直接輸出自然口語段落。'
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

  install(model: TtsLocalModelId, requestedBackend?: TtsLocalBackendId, requestedGpuModel?: TtsGpuModelId): TtsStatus {
    const backend = requestedBackend ?? this.activeBackend();
    const isMlx = backend === 'mlx-metal';
    const isCuda = backend === 'qwen-cuda';
    const isGpu = isMlx || isCuda;
    const gpuModel = requestedGpuModel ?? this.settings.tts.localGpuModel;
    const gpuSpec = TTS_GPU_MODEL_SPECS[gpuModel];
    const hasGpuPython = Boolean(this.resolveUvBin() || this.resolvePythonBin());
    const engine = this.localEngine();
    const supported = isMlx
      ? this.host.platform === 'darwin' && this.host.arch === 'arm64' && (this.hasAnyMlxModel() || hasGpuPython)
      : isCuda
        ? this.hasCudaHardware() && (this.hasAnyCudaModel() || hasGpuPython)
        : engine.installed || engine.supported;
    const gate = ttsInstallGate({
      provided: this.host.provided,
      busy: this.job?.state === 'running',
      supported,
    });
    if (gate === 'refuse-provided') throw new HttpError(409, t().ttsProvided);
    if (gate === 'refuse-busy') throw new HttpError(409, t().ttsBusy);
    if (isMlx && !supported && this.host.platform === 'darwin' && this.host.arch === 'arm64') {
      throw new HttpError(400, t().ttsMlxPythonRequired);
    }
    if (isCuda && !supported && this.hasCudaHardware()) {
      throw new HttpError(400, t().ttsCudaPythonRequired);
    }
    if (!isGpu && !engine.installed && engine.problem) throw new HttpError(400, engine.problem);
    if (gate === 'refuse-unsupported') {
      throw new HttpError(400, t().ttsUnsupportedPlatform(`${this.host.platform}-${this.host.arch}`));
    }
    // Preflight GPU memory check (matching Ollama): refuse installing GPU Qwen3-TTS when available VRAM/unified memory is insufficient.
    if (isGpu) {
      const hw = this.hardwareInfo();
      const reqMem = isMlx ? gpuSpec.mlxRequiredMemoryBytes : gpuSpec.cudaRequiredMemoryBytes;
      const availMem = hw.gpuMemoryAvailableBytes;
      if (availMem !== undefined && evaluateMemoryFit(reqMem, availMem) === 'insufficient') {
        throw new HttpError(400, t().ttsInsufficientMemory(formatSize(reqMem), formatSize(availMem)));
      }
    }

    const build = isGpu ? undefined : TTS_SHERPA_BUILDS[`${this.host.platform}-${this.host.arch}`];
    const spec = TTS_LOCAL_MODEL_SPECS[model];
    const steps: TtsJobStep[] = [];
    let need = 0;
    if (isMlx) {
      if (!fileExists(this.mlxPython) || !fileExists(this.mlxVenvReadyFile)) {
        steps.push('engine');
        need += TTS_MLX_VENV_BYTES;
      }
      steps.push('model', 'check');
      need += gpuSpec.size;
    } else if (isCuda) {
      if (!fileExists(this.cudaPython) || !fileExists(this.cudaVenvReadyFile)) {
        steps.push('engine');
        need += TTS_CUDA_VENV_BYTES;
      }
      steps.push('model', 'check');
      need += gpuSpec.size;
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
    const job = new TtsInstallJob(model, backend, steps, isGpu ? gpuModel : undefined);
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
    if (this.job?.state === 'running' && this.job.backend === 'sherpa-cpu' && this.job.model === id)
      throw new HttpError(409, t().ttsModelBusy);
    if ((this.warmModel === id && this.warmBackend === 'sherpa-cpu') || (this.warmedModel === id && this.warmedBackend === 'sherpa-cpu')) {
      this.resetWarmup();
    }
    if (this.settings.tts.localModel === id) this.worker.stop();
    this.brokenWorkers.clear();
    this.audioCache.clear();
    this.cacheBytes = 0;
    rmSync(this.modelDir(id), { recursive: true, force: true });
    rmSync(`${this.modelDir(id)}.tmp`, { recursive: true, force: true });
    return this.status();
  }

  deleteGpuModel(id: TtsGpuModelId): TtsStatus {
    if (this.host.provided) throw new HttpError(409, t().ttsProvided);
    if (this.job?.state === 'running' && this.job.gpuModel === id) throw new HttpError(409, t().ttsModelBusy);
    if (this.warmGpuModel === id || this.warmedGpuModel === id) {
      this.resetWarmup();
    }
    if (this.settings.tts.localGpuModel === id) {
      this.mlxWorker.stop();
      this.cudaWorker.stop();
    }
    this.audioCache.clear();
    this.cacheBytes = 0;
    const cacheDirName = hfHubCacheDirName(TTS_GPU_MODEL_SPECS[id].repoId);
    rmSync(this.mlxReadyFile(id), { force: true });
    rmSync(this.cudaReadyFile(id), { force: true });
    rmSync(join(this.mlxCacheDir, 'hub', cacheDirName), { recursive: true, force: true });
    rmSync(join(this.cudaCacheDir, 'hub', cacheDirName), { recursive: true, force: true });
    if (this.settings.tts.localGpuModel === id) {
      const fallback = TTS_GPU_MODELS.find((other) => other !== id && (this.hasMlxModel(other) || this.hasCudaModel(other)));
      if (fallback) this.settings.setTts({ localGpuModel: fallback });
    }
    return this.status();
  }

  uninstall(): TtsStatus {
    if (this.host.provided) throw new HttpError(409, t().ttsProvided);
    if (this.job?.state === 'running') throw new HttpError(409, t().ttsBusy);
    this.brokenWorkers.clear();
    this.resetWarmup();
    this.audioCache.clear();
    this.cacheBytes = 0;
    this.settings.setTts({ localRefVoiceText: '' });
    rmSync(this.host.dir, { recursive: true, force: true });
    this.job = undefined;
    return this.status();
  }

  shutdown(): void {
    if (this.job?.state === 'running') this.job.abort.abort();
    this.warmAbort?.abort();
    this.worker.stop();
    this.mlxWorker.stop();
    this.cudaWorker.stop();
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
        } else if (job.backend === 'qwen-cuda') {
          if (step === 'engine') await this.installCudaEngine(job);
          else if (step === 'model') await this.installCudaModel(job);
          else await this.checkCudaInstalled(job);
        } else {
          if (step === 'engine') await this.installEngine(job, build!, this.engineDir);
          else if (step === 'model') await this.installModel(job);
          else await this.checkInstalled(job);
        }
      }
      this.brokenWorkers.clear();
      const patch: Partial<TtsSettingsUpdate> = {};
      if (job.backend === 'sherpa-cpu' && this.settings.tts.localModel !== job.model) patch.localModel = job.model;
      if (job.gpuModel && this.settings.tts.localGpuModel !== job.gpuModel) patch.localGpuModel = job.gpuModel;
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

  private async createPythonVenv(
    job: TtsInstallJob,
    venvDir: string,
    uvBin: string | undefined,
    pythonBin: string | undefined,
  ): Promise<void> {
    const env = this.gpuInstallEnv();
    if (uvBin) {
      job.append(`$ uv venv ${venvDir}\n`);
      const v = await this.host.run({
        bin: uvBin,
        args: ['venv', '--python', '3.12', venvDir],
        env,
        signal: job.abort.signal,
        timeoutMs: 2 * 60 * 1000,
      });
      if (v.aborted) throw new Error('aborted');
      if (v.code !== 0) {
        // Retry with default Python if 3.12 isn't available locally.
        const v2 = await this.host.run({
          bin: uvBin,
          args: ['venv', venvDir],
          env,
          signal: job.abort.signal,
          timeoutMs: 2 * 60 * 1000,
        });
        if (v2.aborted) throw new Error('aborted');
        if (v2.code !== 0) throw new TtsError(() => t().ttsEngineBroken(tail(v2.stderr || v2.stdout, 400) || `uv venv exit ${v2.code}`));
      }
    } else {
      job.append(`$ ${pythonBin} -m venv ${venvDir}\n`);
      const v = await this.host.run({
        bin: pythonBin!,
        args: ['-m', 'venv', venvDir],
        env,
        signal: job.abort.signal,
        timeoutMs: 2 * 60 * 1000,
      });
      if (v.aborted) throw new Error('aborted');
      if (v.code !== 0) throw new TtsError(() => t().ttsEngineBroken(tail(v.stderr || v.stdout, 400) || `venv exit ${v.code}`));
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
    for (const id of TTS_GPU_MODELS) rmSync(this.mlxReadyFile(id), { force: true });
    const env = this.gpuInstallEnv();
    try {
      await this.createPythonVenv(job, venvDir, uvBin, pythonBin);
      if (uvBin) {
        job.append(`$ uv pip install ${MLX_AUDIO_PACKAGES.join(' ')}\n`);
        const ins = await this.host.run({
          bin: uvBin,
          args: ['pip', 'install', '--python', this.mlxPython, ...MLX_AUDIO_PACKAGES],
          env,
          signal: job.abort.signal,
          timeoutMs: 10 * 60 * 1000,
        });
        if (ins.aborted) throw new Error('aborted');
        if (ins.code !== 0) throw new TtsError(() => t().ttsEngineBroken(tail(ins.stderr || ins.stdout, 400) || `uv pip exit ${ins.code}`));
      } else {
        job.append(`$ pip install ${MLX_AUDIO_PACKAGES.join(' ')}\n`);
        const ins = await this.host.run({
          bin: this.mlxPython,
          args: ['-m', 'pip', 'install', '--upgrade', ...MLX_AUDIO_PACKAGES],
          env,
          signal: job.abort.signal,
          timeoutMs: 10 * 60 * 1000,
        });
        if (ins.aborted) throw new Error('aborted');
        if (ins.code !== 0) throw new TtsError(() => t().ttsEngineBroken(tail(ins.stderr || ins.stdout, 400) || `pip exit ${ins.code}`));
      }
      writeFileSync(this.mlxVenvReadyFile, `${MLX_AUDIO_PACKAGES.join('\n')}\n`);
    } catch (err) {
      // Remove any half-built venv so retries re-run the engine step cleanly and no orphan remains.
      rmSync(venvDir, { recursive: true, force: true });
      rmSync(this.mlxVenvReadyFile, { force: true });
      throw err;
    }
  }

  private async installMlxModel(job: TtsInstallJob): Promise<void> {
    const gpuModel = job.gpuModel ?? this.settings.tts.localGpuModel;
    const spec = TTS_GPU_MODEL_SPECS[gpuModel];
    mkdirSync(this.mlxCacheDir, { recursive: true });
    job.append(`$ prefetch ${spec.repoId}@${spec.revision}\n`);
    const r = await this.host.run({
      bin: this.mlxPython,
      args: ['-u', '-X', 'utf8', '-c', HF_PREFETCH_SCRIPT, spec.repoId, spec.revision],
      env: this.gpuInstallEnv(this.mlxCacheDir),
      cwd: this.mlxDir,
      signal: job.abort.signal,
      timeoutMs: 20 * 60 * 1000,
    });
    if (r.aborted) throw new Error('aborted');
    if (r.code !== 0) {
      throw new TtsError(() => t().ttsDownloadFailed(spec.repoId, tail(r.stderr || r.stdout, 400) || `exit ${r.code}`));
    }
  }

  private async checkMlxInstalled(job: TtsInstallJob): Promise<void> {
    const gpuModel = job.gpuModel ?? this.settings.tts.localGpuModel;
    const spec = TTS_GPU_MODEL_SPECS[gpuModel];
    const extractOk = fileExists(this.mlxPython) && fileExists(this.mlxVenvReadyFile);
    const probe = await this.host.run({
      bin: this.mlxPython,
      args: ['-u', '-X', 'utf8', '-c', MLX_OFFLINE_PROBE_SCRIPT, spec.repoId, spec.revision],
      env: this.gpuOfflineEnv(this.mlxCacheDir),
      cwd: this.mlxDir,
      signal: job.abort.signal,
      timeoutMs: 90_000,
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
      rmSync(this.mlxReadyFile(gpuModel), { force: true });
      throw new TtsError(() => t().ttsEngineBroken(tail(probe.stderr || probe.stdout, 400) || `exit ${probe.code}`));
    }
    writeFileSync(this.mlxReadyFile(gpuModel), `${this.gpuReadyMarker(gpuModel)}\n`);
  }

  private async installCudaEngine(job: TtsInstallJob): Promise<void> {
    mkdirSync(this.cudaDir, { recursive: true });
    const venvDir = join(this.cudaDir, 'venv');
    const uvBin = this.resolveUvBin();
    const pythonBin = this.resolvePythonBin();
    if (!uvBin && !pythonBin) {
      throw new TtsError(() => t().ttsEngineBroken(t().ttsCudaPythonRequired));
    }
    const hw = this.hardwareInfo();
    const wheelTag = hw.cudaWheelTag ?? (hw.cudaMajor === 13 ? 'cu130' : 'cu126');
    const torchIndex = `https://download.pytorch.org/whl/${wheelTag}`;
    rmSync(venvDir, { recursive: true, force: true });
    rmSync(this.cudaVenvReadyFile, { force: true });
    for (const id of TTS_GPU_MODELS) rmSync(this.cudaReadyFile(id), { force: true });
    const env = this.gpuInstallEnv();
    try {
      await this.createPythonVenv(job, venvDir, uvBin, pythonBin);
      if (uvBin) {
        job.append(`$ uv pip install --index-url ${torchIndex} ${CUDA_TORCH_PACKAGES.join(' ')}\n`);
        const tIns = await this.host.run({
          bin: uvBin,
          args: ['pip', 'install', '--python', this.cudaPython, '--index-url', torchIndex, ...CUDA_TORCH_PACKAGES],
          env,
          signal: job.abort.signal,
          timeoutMs: 20 * 60 * 1000,
        });
        if (tIns.aborted) throw new Error('aborted');
        if (tIns.code !== 0) {
          throw new TtsError(() => t().ttsEngineBroken(tail(tIns.stderr || tIns.stdout, 400) || `uv pip torch exit ${tIns.code}`));
        }
        job.append(`$ uv pip install ${CUDA_QWEN_PACKAGES.join(' ')}\n`);
        const qIns = await this.host.run({
          bin: uvBin,
          args: ['pip', 'install', '--python', this.cudaPython, ...CUDA_QWEN_PACKAGES],
          env,
          signal: job.abort.signal,
          timeoutMs: 10 * 60 * 1000,
        });
        if (qIns.aborted) throw new Error('aborted');
        if (qIns.code !== 0) {
          throw new TtsError(() => t().ttsEngineBroken(tail(qIns.stderr || qIns.stdout, 400) || `uv pip qwen-tts exit ${qIns.code}`));
        }
      } else {
        job.append(`$ pip install --index-url ${torchIndex} ${CUDA_TORCH_PACKAGES.join(' ')}\n`);
        const tIns = await this.host.run({
          bin: this.cudaPython,
          args: ['-m', 'pip', 'install', '--index-url', torchIndex, ...CUDA_TORCH_PACKAGES],
          env,
          signal: job.abort.signal,
          timeoutMs: 20 * 60 * 1000,
        });
        if (tIns.aborted) throw new Error('aborted');
        if (tIns.code !== 0) {
          throw new TtsError(() => t().ttsEngineBroken(tail(tIns.stderr || tIns.stdout, 400) || `pip torch exit ${tIns.code}`));
        }
        job.append(`$ pip install ${CUDA_QWEN_PACKAGES.join(' ')}\n`);
        const qIns = await this.host.run({
          bin: this.cudaPython,
          args: ['-m', 'pip', 'install', ...CUDA_QWEN_PACKAGES],
          env,
          signal: job.abort.signal,
          timeoutMs: 10 * 60 * 1000,
        });
        if (qIns.aborted) throw new Error('aborted');
        if (qIns.code !== 0) {
          throw new TtsError(() => t().ttsEngineBroken(tail(qIns.stderr || qIns.stdout, 400) || `pip qwen-tts exit ${qIns.code}`));
        }
      }
      writeFileSync(this.cudaVenvReadyFile, `${wheelTag}\n${CUDA_QWEN_PACKAGES.join('\n')}\n`);
    } catch (err) {
      rmSync(venvDir, { recursive: true, force: true });
      rmSync(this.cudaVenvReadyFile, { force: true });
      throw err;
    }
  }

  private async installCudaModel(job: TtsInstallJob): Promise<void> {
    const gpuModel = job.gpuModel ?? this.settings.tts.localGpuModel;
    const spec = TTS_GPU_MODEL_SPECS[gpuModel];
    mkdirSync(this.cudaCacheDir, { recursive: true });
    job.append(`$ prefetch ${spec.repoId}@${spec.revision}\n`);
    const r = await this.host.run({
      bin: this.cudaPython,
      args: ['-u', '-X', 'utf8', '-c', HF_PREFETCH_SCRIPT, spec.repoId, spec.revision],
      env: this.gpuInstallEnv(this.cudaCacheDir),
      cwd: this.cudaDir,
      signal: job.abort.signal,
      timeoutMs: 25 * 60 * 1000,
    });
    if (r.aborted) throw new Error('aborted');
    if (r.code !== 0) {
      throw new TtsError(() => t().ttsDownloadFailed(spec.repoId, tail(r.stderr || r.stdout, 400) || `exit ${r.code}`));
    }
  }

  private async checkCudaInstalled(job: TtsInstallJob): Promise<void> {
    const gpuModel = job.gpuModel ?? this.settings.tts.localGpuModel;
    const spec = TTS_GPU_MODEL_SPECS[gpuModel];
    const extractOk = fileExists(this.cudaPython) && fileExists(this.cudaVenvReadyFile);
    const probe = await this.host.run({
      bin: this.cudaPython,
      args: ['-u', '-X', 'utf8', '-c', CUDA_OFFLINE_PROBE_SCRIPT, spec.repoId, spec.revision],
      env: this.gpuOfflineEnv(this.cudaCacheDir),
      cwd: this.cudaDir,
      signal: job.abort.signal,
      timeoutMs: 120_000,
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
      rmSync(this.cudaReadyFile(gpuModel), { force: true });
      throw new TtsError(() => t().ttsEngineBroken(tail(probe.stderr || probe.stdout, 400) || `exit ${probe.code}`));
    }
    writeFileSync(this.cudaReadyFile(gpuModel), `${this.gpuReadyMarker(gpuModel)}\n`);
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
    const engine = this.localEngine();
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
