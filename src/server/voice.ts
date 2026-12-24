import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, createWriteStream, mkdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, statfsSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { availableParallelism } from 'node:os';
import { join, win32 } from 'node:path';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import {
  LEGACY_VOICE_MODELS,
  VOICE_MAX_SECONDS,
  VOICE_MODELS,
  VOICE_OPENAI_MODELS,
  isLegacyVoiceModel,
  type ActiveVoiceModelId,
  type Lang,
  type LoginState,
  type VoiceCloudApi,
  type VoiceCloudBackend,
  type VoiceCloudStatus,
  type VoiceControlStatus,
  type VoiceEngineInfo,
  type VoiceJobStep,
  type VoiceJobView,
  type VoiceLanguage,
  type VoiceModelId,
  type VoiceSettingsUpdate,
  type VoiceStatus,
} from '../shared/types';
import { WHISPER_ENGINE_TAG } from '../shared/toolVersions';
import { API_BACKEND_HOST } from './backends';
import { DiarizationService } from './diarization';
import { BREW_DIRS, fileExists, findOnPath } from './executable';
import { CONFIG } from './config';
import { HttpError } from './errors';
import { voiceFolder } from './protect';
import { currentLang, t } from './i18n';
import { runProcess, tail, type SpawnOptions, type SpawnResult } from './process';
import { DATA_DIR, type SettingsStore } from './settings';
import { applyToolTelemetryEnv, HOMEBREW_TELEMETRY_ENV } from './telemetry';
import { expandPath } from './validate';

/*
 * Voice input: speech is turned into text on this computer by whisper.cpp (`whisper-server`).
 *
 * Nothing is installed until the user asks for it. An install is a background job: the engine
 * (a pinned prebuilt archive on Apple Silicon macOS, Linux and Windows, with Homebrew fallback
 * on Intel macOS), then the model, then a check that the engine starts with it. Every download is
 * pinned and checked by SHA-256.
 *
 * The engine runs as a child process started on first use and stopped after a while without use.
 * It listens on 127.0.0.1 on a random port under a random path prefix, so other pages in the
 * browser cannot reach it (whisper-server itself allows any origin).
 */

/** Multilingual whisper.cpp models on Hugging Face, pinned to one commit of each repository. */
const MODEL_COMMIT = '5359861c739e955e79d9a303bcbc70fb988958b1';
const DISTIL_V35_COMMIT = '960ecb5c2ecfba3ebb9ebe485c1032ec266cf436';
const WHISPER_HF_BLOB = 'https://huggingface.co/ggerganov/whisper.cpp/blob/main';

export interface VoiceModelFile {
  file: string;
  size: number;
  sha256: string;
  /** Hugging Face model / file page shown as a reference link in Settings. */
  repoUrl: string;
  /** Explicit pinned resolve URL when hosted outside `ggerganov/whisper.cpp` (overridden by `RELAY_VOICE_MODEL_BASE_URL`). */
  downloadUrl?: string;
  /** Only transcribes English (language is forced to `en` without Chinese prompts). */
  englishOnly?: boolean;
}

export const MODEL_FILES: Record<VoiceModelId, VoiceModelFile> = {
  // Active models
  small: {
    file: 'ggml-small.bin',
    size: 487_601_967,
    sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b',
    repoUrl: `${WHISPER_HF_BLOB}/ggml-small.bin`,
  },
  'large-v3-turbo-q5_0': {
    file: 'ggml-large-v3-turbo-q5_0.bin',
    size: 574_041_195,
    sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
    repoUrl: `${WHISPER_HF_BLOB}/ggml-large-v3-turbo-q5_0.bin`,
  },
  'distil-large-v3.5': {
    file: 'ggml-distil-large-v3.5.bin',
    size: 1_519_521_155,
    sha256: 'ec2498919b498c5f6b00041adb45650124b3cd9f26f545fffa8f5d11c28dcf26',
    repoUrl: 'https://huggingface.co/distil-whisper/distil-large-v3.5-ggml',
    downloadUrl: `https://huggingface.co/distil-whisper/distil-large-v3.5-ggml/resolve/${DISTIL_V35_COMMIT}/ggml-model.bin`,
    englishOnly: true,
  },
  // Legacy models (kept so existing downloads continue working and can be deleted cleanly)
  base: {
    file: 'ggml-base.bin',
    size: 147_951_465,
    sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
    repoUrl: `${WHISPER_HF_BLOB}/ggml-base.bin`,
  },
  'large-v3-turbo': {
    file: 'ggml-large-v3-turbo.bin',
    size: 1_624_555_275,
    sha256: '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69',
    repoUrl: `${WHISPER_HF_BLOB}/ggml-large-v3-turbo.bin`,
  },
  'large-v3-q5_0': {
    file: 'ggml-large-v3-q5_0.bin',
    size: 1_081_140_203,
    sha256: 'd75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1',
    repoUrl: `${WHISPER_HF_BLOB}/ggml-large-v3-q5_0.bin`,
  },
};

/** Where the models come from unless `RELAY_VOICE_MODEL_BASE_URL` names another folder holding them. */
export const MODEL_BASE_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/${MODEL_COMMIT}`;

/** A model's address: in `base` (custom mirror) when given, else its pinned Hugging Face resolve URL. */
export function modelUrl(id: VoiceModelId, base?: string): string {
  const m = MODEL_FILES[id];
  if (base !== undefined && base !== MODEL_BASE_URL) return `${base}/${m.file}`;
  return m.downloadUrl ?? `${base ?? MODEL_BASE_URL}/${m.file}`;
}

/** The prebuilt engines of one whisper.cpp release (prebuilt build b5907 for v1.9.6), per `<platform>-<arch>`. */
export const ENGINE_TAG = WHISPER_ENGINE_TAG;
/** Where macOS prebuilt engines built by `.github/workflows/whisper-macos.yml` are hosted unless `RELAY_VOICE_ENGINE_BASE_URL` overrides it. */
export const MACOS_ENGINE_BASE_URL = `https://github.com/Agentic-System-Lab/harness-relay/releases/download/whisper-${ENGINE_TAG}`;
export interface EngineBuild {
  asset: string;
  size: number;
  sha256: string;
  /** `whisper-server` inside the archive. */
  server: string;
  /** Explicit pinned download URL when hosted outside `ggml-org/whisper.cpp` (overridden by `RELAY_VOICE_ENGINE_BASE_URL`). */
  downloadUrl?: string;
  /** Accelerator used by this prebuilt engine (defaults to `'cpu'`). */
  accel?: 'metal' | 'cpu';
}
export const ENGINE_BUILDS: Record<string, EngineBuild> = {
  'darwin-arm64': {
    asset: 'whisper-bin-macos-arm64.tar.gz',
    size: 2_126_444,
    sha256: '49d3ad48008a6852fbd2e9e63169eeb13965491f612cc545d4348cc76b38d4ce',
    server: 'whisper-bin-macos-arm64/whisper-server',
    downloadUrl: `${MACOS_ENGINE_BASE_URL}/whisper-bin-macos-arm64.tar.gz`,
    accel: 'metal',
  },
  'linux-x64': {
    asset: 'whisper-bin-ubuntu-x64.tar.gz',
    size: 10_413_708,
    sha256: 'a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd',
    server: 'whisper-bin-ubuntu-x64/whisper-server',
  },
  'linux-arm64': {
    asset: 'whisper-bin-ubuntu-arm64.tar.gz',
    size: 4_623_550,
    sha256: 'da2e86ac058e1db0281167355428665b82c0d92e4506d186a3894bec55ceefef',
    server: 'whisper-bin-ubuntu-arm64/whisper-server',
  },
  'win32-x64': {
    asset: 'whisper-bin-x64.zip',
    size: 9_168_428,
    sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b',
    server: 'Release/whisper-server.exe',
  },
  'win32-arm64': {
    asset: 'whisper-bin-win-cpu-arm64.zip',
    size: 4_379_517,
    sha256: '4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd',
    server: 'Release/whisper-server.exe',
  },
};

/** Where the engines come from unless `RELAY_VOICE_ENGINE_BASE_URL` names another folder holding them. */
export const ENGINE_BASE_URL = `https://github.com/ggml-org/whisper.cpp/releases/download/${ENGINE_TAG}`;

/** An engine's address: in `base` (custom mirror) when given, else its pinned download URL (or `ENGINE_BASE_URL`). */
export function engineUrl(b: EngineBuild, base?: string): string {
  const normalized = base?.replace(/\/+$/, '');
  if (normalized !== undefined && normalized !== ENGINE_BASE_URL) return `${normalized}/${b.asset}`;
  return b.downloadUrl ?? `${normalized ?? ENGINE_BASE_URL}/${b.asset}`;
}

/**
 * Decides how Harness Relay installs whisper.cpp on a platform/arch.
 * Prebuilt archives always take precedence (zero-prerequisite on Apple Silicon macOS, Linux and
 * Windows); macOS architectures without a prebuilt archive (Intel Macs) fall back to Homebrew.
 */
export function selectEngineInstaller(platform: string, hasPrebuilt: boolean, hasHomebrew: boolean): VoiceEngineInfo['installer'] {
  if (hasPrebuilt) return 'download';
  if (platform === 'darwin' && hasHomebrew) return 'homebrew';
  return 'none';
}

/** Where the engine Harness Relay downloads ends up (`dir` is the voice data folder). */
export function relayEnginePath(dir: string, platform: string, arch: string): string | undefined {
  const build = ENGINE_BUILDS[`${platform}-${arch}`];
  return build && join(dir, 'engine', ENGINE_TAG, build.server);
}

/** The engine stops after this long without use, which frees the memory the model takes. */
const IDLE_MS = 10 * 60 * 1000;
/** Loading a large model the first time (and compiling Metal shaders) can take a while. */
const START_TIMEOUT_MS = 3 * 60 * 1000;
const TRANSCRIBE_TIMEOUT_MS = 3 * 60 * 1000;
/** Room kept free on the disk besides the download itself. */
const SPARE_BYTES = 200 * 1024 * 1024;

/** Steers Whisper to write Chinese in Traditional characters. It is decoder context, so it stays in Chinese. */
const ZH_HANT_PROMPT = '以下是繁體中文的句子。';

/** The model suggested for a computer: Apple silicon runs the large model on its GPU; elsewhere it runs on the CPU. */
export function recommendedModel(platform: string, arch: string): ActiveVoiceModelId {
  return platform === 'darwin' && arch === 'arm64' ? 'large-v3-turbo-q5_0' : 'small';
}

/** What to ask whisper.cpp for: the spoken language, and a prompt that picks the script. */
export function whisperLanguage(setting: VoiceLanguage, ui: Lang, model?: VoiceModelId): { language: string; prompt?: string } {
  if (model && MODEL_FILES[model].englishOnly) return { language: 'en' };
  if (setting === 'en' || (setting === 'follow' && ui === 'en')) return { language: 'en' };
  if (setting === 'auto') return { language: 'auto' };
  return { language: 'zh', prompt: ZH_HANT_PROMPT };
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。！？、；：「」『』（）]/u;

/**
 * `text` with each marker such as `[BLANK_AUDIO]` as a space: what `/\[[^\]]*\]/g` gives, in linear time. No `[`
 * after the last `]` starts one, and that expression read each of those to the end, so it reads only up to there.
 */
function withoutMarkers(text: string): string {
  const last = text.lastIndexOf(']');
  return text.slice(0, last + 1).replace(/\[[^\]]*\]/g, ' ') + text.slice(last + 1);
}

const NOISE = /音樂|音乐|掌聲|掌声|music|applause|silence/iu;

/**
 * `text` with each note of a noise in parentheses, `(音樂)`, `(applause)`, as a space: what
 * `/[(（][^)）]*(音樂|…|silence)[^)）]*[)）]/giu` gives, in linear time. A note runs to the first `)` after its `(`,
 * read once: a `(` inside a note that names no noise starts a note that names none either.
 */
function withoutNoiseNotes(text: string): string {
  let out = '';
  let copied = 0;
  for (let open = 0; open < text.length; open++) {
    if (text[open] !== '(' && text[open] !== '（') continue;
    let close = open + 1;
    while (close < text.length && text[close] !== ')' && text[close] !== '）') close++;
    if (close === text.length) break;
    if (NOISE.test(text.slice(open + 1, close))) {
      out += `${text.slice(copied, open)} `;
      copied = close + 1;
    }
    open = close;
  }
  return out + text.slice(copied);
}

/** The text Whisper heard, as one line: no markers such as [BLANK_AUDIO], no spaces between CJK segments. */
export function cleanTranscript(text: string): string {
  const lines = withoutNoiseNotes(withoutMarkers(text))
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  let out = '';
  // The last character so far, kept apart: reading it from `out` while it grows copies all of `out` each time.
  let last = '';
  for (const line of lines) {
    if (!out) out = line;
    else out += CJK.test(last) && CJK.test(line[0]!) ? line : ` ${line}`;
    last = line.at(-1)!;
  }
  // Whisper puts spaces between segments; keep them only where a Latin word meets another.
  return out.replace(new RegExp(`(?<=${CJK.source}) +(?=${CJK.source})`, 'gu'), '');
}

/** Bytes as the user reads them (server messages). */
function formatSize(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(n / 1e6))} MB`;
}

/** Duration of a 16-bit PCM WAV file, in seconds; undefined when it is not one. */
export function wavSeconds(wav: Buffer): number | undefined {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return undefined;
  const byteRate = wav.readUInt32LE(28);
  return byteRate ? (wav.length - 44) / byteRate : undefined;
}

/** An error whose message is rendered when it is shown, in the language of whoever looks. */
class VoiceError extends Error {
  constructor(readonly render: () => string) {
    super(render());
  }
}

/** What the service needs from the computer; tests swap in fakes. */
export interface VoiceHost {
  platform: string;
  arch: string;
  env: NodeJS.ProcessEnv;
  /** Models and the downloaded engine live here. */
  dir: string;
  /**
   * The empty folder the engine serves static files from (`--public`), which only Harness Relay writes
   * in: `public` in its own `dir`; beside the data folder's `voice` for a folder `RELAY_VOICE_DIR` names,
   * where a `public` of the user's own may already be (and whisper-server lets any page read it).
   */
  publicDir: string;
  /**
   * Whether `dir` is Harness Relay's own (`voice` in its data folder), which removing voice input
   * deletes whole; a folder `RELAY_VOICE_DIR` names keeps everything Harness Relay did not put there.
   */
  ownDir: boolean;
  /**
   * The engine and models in `dir` come with this installation (`RELAY_VOICE_PROVIDED`: the Docker offline
   * image's, read-only): used as they are, and nothing is downloaded, removed or uninstalled there.
   */
  provided: boolean;
  /** The folder the models are downloaded from (`RELAY_VOICE_MODEL_BASE_URL`, else Hugging Face). */
  modelBaseUrl: string;
  /** The folder the engines are downloaded from (`RELAY_VOICE_ENGINE_BASE_URL`, else GitHub). */
  engineBaseUrl: string;
  fetch: typeof fetch;
  run: (o: SpawnOptions) => Promise<SpawnResult>;
  freePort: () => Promise<number>;
  freeBytes: (dir: string) => number;
  /** Where Homebrew's commands are, besides PATH. */
  brewDirs: string[];
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

function freeBytes(dir: string): number {
  try {
    const s = statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return Infinity;
  }
}

type Installer = { kind: 'homebrew'; brew: string } | { kind: 'download'; build: EngineBuild } | { kind: 'none'; note: () => string };

class InstallJob {
  readonly id = randomUUID();
  readonly startedAt = Date.now();
  readonly abort = new AbortController();
  state: LoginState = 'running';
  step: VoiceJobStep;
  received?: number;
  total?: number;
  bytesPerSecond?: number;
  finishedAt?: number;
  private log = '';
  private error?: () => string;
  private mark = { at: 0, bytes: 0 };

  constructor(
    readonly model: VoiceModelId,
    readonly steps: VoiceJobStep[],
  ) {
    this.step = steps[0]!;
  }

  begin(step: VoiceJobStep): void {
    this.step = step;
    this.received = this.total = this.bytesPerSecond = undefined;
  }

  append(text: string): void {
    this.log += text;
    if (this.log.length > 32_000) this.log = this.log.slice(-32_000);
  }

  startDownload(total: number): void {
    this.received = 0;
    this.total = total;
    this.bytesPerSecond = undefined;
    this.mark = { at: Date.now(), bytes: 0 };
  }

  progress(received: number): void {
    this.received = received;
    const now = Date.now();
    if (now - this.mark.at >= 1000) {
      const speed = ((received - this.mark.bytes) * 1000) / (now - this.mark.at);
      this.bytesPerSecond = this.bytesPerSecond === undefined ? speed : this.bytesPerSecond * 0.6 + speed * 0.4;
      this.mark = { at: now, bytes: received };
    }
  }

  finish(state: Exclude<LoginState, 'running'>, error?: () => string): void {
    this.state = state;
    this.error = error;
    this.finishedAt = Date.now();
  }

  view(): VoiceJobView {
    return {
      id: this.id,
      model: this.model,
      state: this.state,
      steps: this.steps,
      step: this.step,
      received: this.received,
      total: this.total,
      bytesPerSecond: this.bytesPerSecond === undefined ? undefined : Math.round(this.bytesPerSecond),
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      log: this.log,
      error: this.error?.(),
    };
  }
}

interface EngineProcess {
  model: VoiceModelId;
  bin: string;
  /** http://127.0.0.1:<port>/<secret> */
  base: string;
  state: 'starting' | 'running' | 'stopped';
  ready: Promise<void>;
  stop: AbortController;
}

function cloudHostOf(baseUrl?: string): string {
  if (!baseUrl) return '';
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Picks whether cloud speech transcription uses `/audio/transcriptions` (Whisper-style) or
 * `/chat/completions` with `input_audio` (multimodal models such as Gemini or OpenRouter).
 */
export function resolveCloudApi(api: VoiceCloudApi, model: string, baseUrl?: string): Exclude<VoiceCloudApi, 'auto'> {
  if (api !== 'auto') return api;
  const host = cloudHostOf(baseUrl);
  if (
    host === 'generativelanguage.googleapis.com' ||
    host.endsWith('.googleapis.com') ||
    host === 'openrouter.ai' ||
    host.endsWith('.openrouter.ai')
  ) {
    return 'chat-audio';
  }
  if (/gemini|audio-preview|qwen.*(audio|omni)|voxtral/i.test(model) && !/whisper|transcribe/i.test(model)) {
    return 'chat-audio';
  }
  return 'transcriptions';
}

function suggestedEndpointModels(baseUrl: string, savedModels: string[]): string[] {
  const host = cloudHostOf(baseUrl);
  if (host === 'generativelanguage.googleapis.com' || host.endsWith('.googleapis.com')) {
    return Array.from(new Set([...savedModels.filter((m) => /gemini/i.test(m)), 'gemini-2.5-flash', 'gemini-2.5-flash-lite']));
  }
  if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) {
    return Array.from(
      new Set([
        ...savedModels.filter((m) => /gemini|audio|omni|voxtral/i.test(m)),
        'google/gemini-2.5-flash',
        'openai/gpt-4o-audio-preview',
      ]),
    );
  }
  return Array.from(
    new Set([...savedModels.filter((m) => /whisper|transcrib|stt|audio|gemini|voxtral/i.test(m)), 'whisper-large-v3-turbo', 'whisper-1']),
  );
}

function chatAudioInstruction(language: string, uiLang: Lang): string {
  if (language === 'zh') {
    return uiLang === 'zh-TW'
      ? 'Transcribe this audio clip verbatim into Traditional Chinese (繁體中文). Keep any English words or technical terms as spoken. Output ONLY the transcript text with no commentary, timestamps, speaker labels, or markdown. If the clip contains only silence or non-speech noise, output an empty string.'
      : 'Transcribe this audio clip verbatim in Chinese. Keep any English words or technical terms as spoken. Output ONLY the transcript text with no commentary, timestamps, speaker labels, or markdown. If the clip contains only silence or non-speech noise, output an empty string.';
  }
  if (language === 'en') {
    return 'Transcribe this audio clip verbatim in English. Output ONLY the transcript text with no commentary, timestamps, speaker labels, or markdown. If the clip contains only silence or non-speech noise, output an empty string.';
  }
  return 'Transcribe this audio clip verbatim in the spoken language(s), using Traditional Chinese for Chinese speech when appropriate. Output ONLY the transcript text with no commentary, timestamps, speaker labels, or markdown. If the clip contains only silence or non-speech noise, output an empty string.';
}

function cloudErrorDetail(data: { error?: unknown }, body: string, status: number): string {
  if (typeof data.error === 'string') return data.error;
  if (data.error && typeof data.error === 'object' && typeof (data.error as { message?: unknown }).message === 'string') {
    return (data.error as { message: string }).message;
  }
  return body.slice(0, 300) || `HTTP ${status}`;
}

function chatCompletionText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : '',
      )
      .join('');
  }
  return '';
}

export class VoiceService {
  private host: VoiceHost;
  private job?: InstallJob;
  private proc?: EngineProcess;
  private idle?: NodeJS.Timeout;
  readonly diarization: DiarizationService;

  constructor(
    private settings: SettingsStore,
    host: Partial<VoiceHost> = {},
  ) {
    this.host = {
      platform: process.platform,
      arch: process.arch,
      env: process.env,
      dir: voiceFolder(),
      publicDir: CONFIG.voiceDir ? join(DATA_DIR, 'voice-public') : join(DATA_DIR, 'voice', 'public'),
      ownDir: !CONFIG.voiceDir,
      provided: CONFIG.voiceProvided,
      modelBaseUrl: CONFIG.voiceModelBaseUrl ?? MODEL_BASE_URL,
      engineBaseUrl: CONFIG.voiceEngineBaseUrl ?? ENGINE_BASE_URL,
      fetch: (...args) => fetch(...args),
      run: runProcess,
      freePort,
      freeBytes,
      brewDirs: BREW_DIRS,
      ...host,
    };
    this.diarization = new DiarizationService(settings, {
      platform: this.host.platform,
      arch: this.host.arch,
      env: this.host.env,
      dir: join(this.host.dir, 'diarization'),
      provided: this.host.provided,
      fetch: this.host.fetch,
      run: this.host.run,
      freeBytes: this.host.freeBytes,
    });
  }

  private get modelsDir(): string {
    return join(this.host.dir, 'models');
  }

  private modelPath(id: VoiceModelId): string {
    return join(this.modelsDir, MODEL_FILES[id].file);
  }

  private hasModel(id: VoiceModelId): boolean {
    try {
      return statSync(this.modelPath(id)).size === MODEL_FILES[id].size;
    } catch {
      return false;
    }
  }

  /** The fallback active model: the recommended one if downloaded, else any downloaded active model, else recommended. */
  private fallbackModel(): ActiveVoiceModelId {
    const rec = recommendedModel(this.host.platform, this.host.arch);
    if (this.hasModel(rec)) return rec;
    return VOICE_MODELS.find((m) => this.hasModel(m)) ?? rec;
  }

  /** The selected model (keeping a legacy one only while it is still on disk), or the fallback active model. */
  private model(): VoiceModelId {
    const saved = this.settings.voice.model;
    if (saved && (!isLegacyVoiceModel(saved) || this.hasModel(saved))) return saved;
    return this.fallbackModel();
  }

  private installer(): Installer {
    const { platform, arch, env } = this.host;
    const build = ENGINE_BUILDS[`${platform}-${arch}`];
    const brew = !build && platform === 'darwin' ? findOnPath('brew', env, platform, this.host.brewDirs) : undefined;
    const kind = selectEngineInstaller(platform, Boolean(build), Boolean(brew));
    if (kind === 'download') return { kind: 'download', build: build! };
    if (kind === 'homebrew') return { kind: 'homebrew', brew: brew! };
    if (platform === 'darwin') return { kind: 'none', note: () => t().voiceNeedsHomebrew };
    return { kind: 'none', note: () => t().voiceNoBuild(`${platform}-${arch}`) };
  }

  /** The engine this computer would use: the path set in Settings, the one downloaded here, or one on PATH. */
  engine(): VoiceEngineInfo {
    const { platform, arch, env } = this.host;
    const installer = this.installer();
    // Prebuilt engines declare their own accelerator ('metal' on Apple silicon, 'cpu' elsewhere);
    // Homebrew and system builds on Apple silicon use Metal.
    const systemAccel: VoiceEngineInfo['accel'] = platform === 'darwin' && arch === 'arm64' ? 'metal' : 'unknown';
    const defaultAccel: VoiceEngineInfo['accel'] = installer.kind === 'download' ? (installer.build.accel ?? 'cpu') : systemAccel;
    const base: VoiceEngineInfo = {
      installed: false,
      installer: installer.kind,
      installerNote: installer.kind === 'none' ? installer.note() : undefined,
      downloadSize: installer.kind === 'download' ? installer.build.size : undefined,
      accel: defaultAccel,
    };
    const custom = this.settings.voice.bin;
    if (custom) {
      const path = /[\\/]|^~/.test(custom)
        ? fileExists(expandPath(custom))
          ? expandPath(custom)
          : undefined
        : findOnPath(custom, env, platform);
      return path
        ? { ...base, installed: true, path, source: 'custom', accel: systemAccel }
        : { ...base, problem: t().voiceBinNotFound(custom) };
    }
    const relayBuild = ENGINE_BUILDS[`${platform}-${arch}`];
    const relay = relayEnginePath(this.host.dir, platform, arch);
    if (relay && relayBuild && fileExists(relay)) {
      return { ...base, installed: true, path: relay, source: 'relay', version: ENGINE_TAG, accel: relayBuild.accel ?? 'cpu' };
    }
    const found = findOnPath('whisper-server', env, platform, platform === 'win32' ? [] : this.host.brewDirs);
    if (!found) return base;
    let real = found;
    try {
      real = realpathSync(found);
    } catch {
      /* keep the link */
    }
    const cellar = /\/Cellar\/[^/]+\/([^/]+)\//.exec(real);
    return { ...base, installed: true, path: found, source: cellar ? 'homebrew' : 'path', version: cellar?.[1], accel: systemAccel };
  }

  /** Available cloud speech connections (OpenAI + custom OpenAI-compatible endpoints) and readiness. */
  cloudStatus(): VoiceCloudStatus {
    const rb = this.settings.backends.forRun();
    const openAiReady = Boolean(rb.apis.openai);
    const backends: VoiceCloudBackend[] = [
      {
        id: 'openai',
        label: 'OpenAI',
        kind: 'openai',
        configured: openAiReady,
        models: [...VOICE_OPENAI_MODELS],
      },
      ...rb.endpoints.map((e) => ({
        id: e.id,
        label: e.name || e.id,
        kind: 'endpoint' as const,
        configured: true,
        baseUrl: e.baseUrl,
        models: suggestedEndpointModels(e.baseUrl, e.models),
      })),
    ];
    const backend = this.settings.voice.cloudBackend || 'openai';
    const model = this.settings.voice.cloudModel.trim();
    const api = this.settings.voice.cloudApi;
    const chosen = backends.find((b) => b.id === backend);
    const resolvedApi = resolveCloudApi(api, model, chosen?.baseUrl);
    let problem: string | undefined;
    if (!chosen) problem = t().voiceCloudMissingEndpoint(backend);
    else if (chosen.kind === 'openai' && !chosen.configured) problem = t().voiceCloudNeedsOpenAiKey;
    else if (!model) problem = t().voiceCloudNeedsModel;
    return {
      backend,
      model,
      api,
      resolvedApi,
      backends,
      ready: !problem,
      label: chosen?.label,
      problem,
    };
  }

  private controlStatus(): VoiceControlStatus {
    const v = this.settings.voice;
    const rb = this.settings.backends.forRun();
    const realtimeReady = Boolean(rb.apis.openai);
    return {
      mode: v.controlMode,
      tts: v.tts,
      shortcut: v.shortcut,
      realtimeModel: v.realtimeModel,
      realtimeVoice: v.realtimeVoice,
      parserModel: v.parserModel,
      realtimeReady,
      ...(!realtimeReady ? { realtimeProblem: t().voiceRealtimeNeedsOpenAiKey } : {}),
    };
  }

  status(): VoiceStatus {
    const engine = this.engine();
    const model = this.model();
    const recommended = recommendedModel(this.host.platform, this.host.arch);
    const { mode, language, bin } = this.settings.voice;
    const cloud = this.cloudStatus();
    const control = this.controlStatus();
    const localReady = engine.installed && this.hasModel(model);
    const visibleModels: VoiceModelId[] = [...VOICE_MODELS, ...LEGACY_VOICE_MODELS.filter((id) => this.hasModel(id))];
    return {
      ready: mode === 'cloud' ? cloud.ready : localReady,
      mode,
      cloud,
      control,
      engine,
      models: visibleModels.map((id) => ({
        id,
        size: MODEL_FILES[id].size,
        downloaded: this.hasModel(id),
        recommended: id === recommended,
        url: MODEL_FILES[id].repoUrl,
        ...(MODEL_FILES[id].englishOnly ? { englishOnly: true } : {}),
        ...(isLegacyVoiceModel(id) ? { legacy: true } : {}),
      })),
      model,
      language,
      bin,
      dir: this.host.dir,
      ...(this.host.provided ? { provided: true as const } : {}),
      platform: `${this.host.platform}-${this.host.arch}`,
      job: this.job?.view(),
      server: this.proc?.state ?? 'stopped',
      diarization: this.diarization.status(),
    };
  }

  update(u: VoiceSettingsUpdate): VoiceStatus {
    if (u.model && isLegacyVoiceModel(u.model) && !this.hasModel(u.model)) throw new HttpError(400, t().invalidField('model'));
    const before = this.settings.voice;
    const next: VoiceSettingsUpdate = { ...u };
    if (next.cloudBackend !== undefined && next.cloudModel === undefined) {
      const target = next.cloudBackend.trim() || 'openai';
      const curModel = before.cloudModel.trim();
      if (target === 'openai') {
        if (!curModel || !(VOICE_OPENAI_MODELS as readonly string[]).includes(curModel)) next.cloudModel = VOICE_OPENAI_MODELS[0];
      } else {
        const ep = this.settings.backends.forRun().endpoints.find((e) => e.id === target);
        if (ep) {
          const suggestions = suggestedEndpointModels(ep.baseUrl, ep.models);
          if (!curModel || !suggestions.includes(curModel)) next.cloudModel = suggestions[0] ?? 'whisper-large-v3-turbo';
        }
      }
    }
    this.settings.setVoice(next);
    // Stop the local engine when switching to cloud or when the local model/binary changed.
    if (
      next.mode === 'cloud' ||
      (next.model && next.model !== this.proc?.model) ||
      (next.bin !== undefined && next.bin.trim() !== before.bin)
    ) {
      this.stopServer();
    }
    return this.status();
  }

  /** Starts a background install of whatever is missing for `model`, which then becomes the selected model. */
  install(model: VoiceModelId): VoiceStatus {
    this.refuseProvided();
    if (isLegacyVoiceModel(model) && !this.hasModel(model)) throw new HttpError(400, t().invalidField('model'));
    if (this.job?.state === 'running') throw new HttpError(409, t().voiceBusy);
    const engine = this.engine();
    const steps: VoiceJobStep[] = [];
    let installer: Installer | undefined;
    let need = 0;
    if (!engine.installed) {
      if (engine.problem) throw new HttpError(400, engine.problem);
      installer = this.installer();
      if (installer.kind === 'none') throw new HttpError(400, installer.note());
      steps.push('engine');
      if (installer.kind === 'download') need += installer.build.size * 4; // the archive and what it unpacks to
    }
    if (!this.hasModel(model)) {
      steps.push('model');
      need += MODEL_FILES[model].size;
    }
    steps.push('check');
    if (need) {
      mkdirSync(this.host.dir, { recursive: true });
      const free = this.host.freeBytes(this.host.dir);
      if (free < need + SPARE_BYTES) throw new HttpError(400, t().voiceNoSpace(formatSize(need), formatSize(free)));
    }
    const job = new InstallJob(model, steps);
    this.job = job;
    void this.runJob(job, installer);
    return this.status();
  }

  /** Files that come with this installation are never installed, downloaded or removed here. */
  private refuseProvided(): void {
    if (this.host.provided) throw new HttpError(409, t().voiceProvided);
  }

  cancel(): VoiceStatus {
    this.refuseProvided();
    if (this.job?.state !== 'running') throw new HttpError(409, t().voiceNoJob);
    this.job.abort.abort();
    return this.status();
  }

  deleteModel(id: VoiceModelId): VoiceStatus {
    this.refuseProvided();
    if (this.job?.state === 'running' && this.job.model === id) throw new HttpError(409, t().voiceModelBusy);
    if (this.proc?.model === id) this.stopServer();
    rmSync(this.modelPath(id), { force: true });
    rmSync(`${this.modelPath(id)}.part`, { force: true });
    if (isLegacyVoiceModel(id) && this.settings.voice.model === id) this.settings.setVoice({ model: this.fallbackModel() });
    return this.status();
  }

  /** Deletes the models and the engine Harness Relay downloaded (an engine from Homebrew stays). */
  async uninstall(): Promise<VoiceStatus> {
    this.refuseProvided();
    if (this.job?.state === 'running' || this.diarization.status().job?.state === 'running') throw new HttpError(409, t().voiceBusy);
    this.stopServer();
    await this.diarization.uninstall();
    if (this.host.ownDir) rmSync(this.host.dir, { recursive: true, force: true });
    else this.removeOwnFiles();
    this.job = undefined;
    return this.status();
  }

  /**
   * What Harness Relay put in a folder `RELAY_VOICE_DIR` names: the models, this version's engine and
   * what its download left, then the folders it made once they are empty. Anything else stays.
   */
  private removeOwnFiles(): void {
    const engine = join(this.host.dir, 'engine');
    for (const m of Object.values(MODEL_FILES)) {
      for (const f of [m.file, `${m.file}.part`]) rmSync(join(this.modelsDir, f), { force: true });
    }
    for (const d of [ENGINE_TAG, `${ENGINE_TAG}.tmp`]) rmSync(join(engine, d), { recursive: true, force: true });
    for (const b of Object.values(ENGINE_BUILDS)) {
      for (const f of [b.asset, `${b.asset}.part`]) rmSync(join(engine, f), { force: true });
    }
    rmSync(this.host.publicDir, { recursive: true, force: true });
    for (const d of [this.modelsDir, engine, this.host.dir]) {
      try {
        rmdirSync(d);
      } catch {
        /* missing, or holds something else */
      }
    }
  }

  /** Starts the local engine ahead of a transcription (while the user speaks). No-op in cloud mode. */
  prepare(opts?: { diarization?: boolean }): void {
    if (this.settings.voice.mode === 'local' && this.status().ready) void this.ensureServer().catch(() => {});
    if (opts?.diarization) this.diarization.prepare();
  }

  async transcribe(wav: Buffer): Promise<string> {
    const seconds = wavSeconds(wav);
    if (seconds === undefined) throw new HttpError(400, t().voiceBadAudio);
    if (seconds > VOICE_MAX_SECONDS + 5) throw new HttpError(400, t().voiceTooLong(VOICE_MAX_SECONDS));
    if (this.settings.voice.mode === 'cloud') return this.transcribeCloud(wav);
    const model = this.model();
    let base: string;
    try {
      base = await this.ensureServer(model);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, (err as Error).message);
    }
    const { language, prompt } = whisperLanguage(this.settings.voice.language, currentLang(), model);
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'speech.wav');
    form.set('response_format', 'json');
    form.set('temperature', '0');
    form.set('language', language);
    if (prompt) form.set('prompt', prompt);
    let res: Response;
    let body: string;
    try {
      res = await this.host.fetch(`${base}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS) });
      body = await res.text();
    } catch (err) {
      throw new HttpError(503, t().voiceTranscribeFailed((err as Error).message));
    } finally {
      this.touch();
    }
    let data: { text?: unknown; error?: unknown } = {};
    try {
      data = JSON.parse(body) as typeof data;
    } catch {
      /* not JSON */
    }
    if (!res.ok || data.error)
      throw new HttpError(503, t().voiceTranscribeFailed(String(data.error ?? (body.slice(0, 300) || `HTTP ${res.status}`))));
    return cleanTranscript(String(data.text ?? ''));
  }

  /** Sends one WAV clip to OpenAI or a custom OpenAI-compatible endpoint (`/audio/transcriptions` or `/chat/completions`). */
  private async transcribeCloud(wav: Buffer): Promise<string> {
    const cloud = this.cloudStatus();
    if (!cloud.ready) throw new HttpError(503, cloud.problem ?? t().voiceNotReady);
    const rb = this.settings.backends.forRun();
    let baseUrl: string;
    let key: string | undefined;
    if (cloud.backend === 'openai') {
      baseUrl = `https://${API_BACKEND_HOST.openai}/v1`;
      key = rb.apis.openai;
    } else {
      const ep = rb.endpoints.find((e) => e.id === cloud.backend);
      if (!ep) throw new HttpError(503, t().voiceCloudMissingEndpoint(cloud.backend));
      baseUrl = ep.baseUrl;
      key = ep.apiKey || undefined;
    }
    const root = baseUrl.replace(/\/+$/, '');
    if (cloud.resolvedApi === 'chat-audio') return this.transcribeCloudChatAudio(wav, root, key, cloud.model);
    const { language, prompt } = whisperLanguage(this.settings.voice.language, currentLang());
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'speech.wav');
    form.set('model', cloud.model);
    form.set('response_format', 'json');
    form.set('temperature', '0');
    // OpenAI-compatible APIs expect ISO-639-1 (`zh`, `en`) or no language field for auto-detect.
    if (language !== 'auto') form.set('language', language);
    if (prompt) form.set('prompt', prompt);
    let res: Response;
    let body: string;
    try {
      res = await this.host.fetch(`${root}/audio/transcriptions`, {
        method: 'POST',
        headers: key ? { Authorization: `Bearer ${key}` } : undefined,
        body: form,
        signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
      });
      body = await res.text();
    } catch (err) {
      throw new HttpError(503, t().voiceTranscribeFailed((err as Error).message));
    }
    let data: { text?: unknown; error?: unknown } = {};
    let parsed = false;
    try {
      const raw = JSON.parse(body);
      if (raw && typeof raw === 'object') {
        data = raw as typeof data;
        parsed = true;
      }
    } catch {
      /* not JSON */
    }
    if (!res.ok || !parsed || data.error) throw new HttpError(503, t().voiceTranscribeFailed(cloudErrorDetail(data, body, res.status)));
    return cleanTranscript(String(data.text ?? ''));
  }

  /** Standard 2: sends base64 WAV via `/chat/completions` (`input_audio`) for multimodal models (Gemini, OpenRouter, Qwen-Audio…). */
  private async transcribeCloudChatAudio(wav: Buffer, baseUrl: string, key: string | undefined, model: string): Promise<string> {
    const root = baseUrl.replace(/\/+$/, '');
    const uiLang = currentLang();
    const { language } = whisperLanguage(this.settings.voice.language, uiLang);
    const instruction = chatAudioInstruction(language, uiLang);
    let res: Response;
    let body: string;
    try {
      res = await this.host.fetch(`${root}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: instruction },
                { type: 'input_audio', input_audio: { data: wav.toString('base64'), format: 'wav' } },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
      });
      body = await res.text();
    } catch (err) {
      throw new HttpError(503, t().voiceTranscribeFailed((err as Error).message));
    }
    let data: { choices?: { message?: { content?: unknown } }[]; error?: unknown } = {};
    let parsed = false;
    try {
      const raw = JSON.parse(body);
      if (raw && typeof raw === 'object') {
        data = raw as typeof data;
        parsed = true;
      }
    } catch {
      /* not JSON */
    }
    if (!res.ok || !parsed || data.error) throw new HttpError(503, t().voiceTranscribeFailed(cloudErrorDetail(data, body, res.status)));
    return cleanTranscript(chatCompletionText(data.choices?.[0]?.message?.content));
  }

  shutdown(): void {
    if (this.job?.state === 'running') this.job.abort.abort();
    this.diarization.shutdown();
    this.stopServer();
  }

  // --- Install ---------------------------------------------------------------------

  private async runJob(job: InstallJob, installer: Installer | undefined): Promise<void> {
    try {
      for (const step of job.steps) {
        if (job.abort.signal.aborted) throw new Error('aborted');
        job.begin(step);
        if (step === 'engine') await this.installEngine(job, installer!);
        else if (step === 'model') await this.downloadModel(job);
        else await this.check(job);
      }
      if (this.settings.voice.model !== job.model) this.update({ model: job.model });
      job.finish('success');
      if (this.settings.voice.mode === 'local') void this.ensureServer().catch(() => {});
    } catch (err) {
      if (job.abort.signal.aborted) job.finish('cancelled', () => t().voiceCancelled);
      else job.finish('failed', err instanceof VoiceError ? err.render : () => (err as Error).message);
    }
  }

  private async installEngine(job: InstallJob, installer: Installer): Promise<void> {
    const signal = job.abort.signal;
    if (installer.kind === 'homebrew') {
      job.append('$ brew install whisper-cpp\n');
      const r = await this.host.run({
        bin: installer.brew,
        args: ['install', 'whisper-cpp'],
        // No `brew update` first (it can take minutes), no prompts, no hints, no analytics.
        env: applyToolTelemetryEnv(
          { ...this.host.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ENV_HINTS: '1', NONINTERACTIVE: '1' },
          HOMEBREW_TELEMETRY_ENV,
        ),
        signal,
        timeoutMs: 30 * 60 * 1000,
        onLine: (l) => job.append(`${l}\n`),
        onSpawn: (child) => child.stderr?.on('data', (b: Buffer) => job.append(b.toString('utf8'))),
      });
      if (r.aborted) throw new Error('aborted');
      if (r.code !== 0) {
        const detail = tail(r.stderr || r.stdout, 400) || `exit ${r.code}`;
        throw new VoiceError(() => t().voiceBrewFailed(detail));
      }
      if (!this.engine().installed) throw new VoiceError(() => t().voiceEngineBroken('whisper-server not found after brew install'));
      return;
    }
    if (installer.kind !== 'download') throw new VoiceError(installer.note);
    const { build } = installer;
    const dir = join(this.host.dir, 'engine');
    mkdirSync(dir, { recursive: true });
    const archive = join(dir, build.asset);
    const url = engineUrl(build, this.host.engineBaseUrl);
    job.append(`${url}\n`);
    await this.download(job, url, archive, build.size, build.sha256, build.asset);
    const unpacked = join(dir, `${ENGINE_TAG}.tmp`);
    rmSync(unpacked, { recursive: true, force: true });
    mkdirSync(unpacked, { recursive: true });
    // tar reads .tar.gz everywhere, and .zip on Windows 10+ (bsdtar).
    job.append(`$ tar -xf ${build.asset}\n`);
    const r = await this.host.run({
      bin: 'tar',
      args: ['-xf', archive, '-C', unpacked],
      env: this.host.env,
      signal,
      timeoutMs: 5 * 60 * 1000,
    });
    rmSync(archive, { force: true });
    if (r.aborted) throw new Error('aborted');
    if (r.code !== 0 || !fileExists(join(unpacked, build.server))) {
      rmSync(unpacked, { recursive: true, force: true });
      const detail = tail(r.stderr || r.stdout, 400) || `${build.server} missing`;
      throw new VoiceError(() => t().voiceExtractFailed(detail));
    }
    const target = join(dir, ENGINE_TAG);
    rmSync(target, { recursive: true, force: true });
    renameSync(unpacked, target);
    if (this.host.platform !== 'win32') chmodSync(join(target, build.server), 0o755);
  }

  private async downloadModel(job: InstallJob): Promise<void> {
    const m = MODEL_FILES[job.model];
    mkdirSync(this.modelsDir, { recursive: true });
    const url = modelUrl(job.model, this.host.modelBaseUrl);
    job.append(`${url}\n`);
    await this.download(job, url, this.modelPath(job.model), m.size, m.sha256, m.file);
  }

  /** Streams `url` to `dest`, checking its size and SHA-256; nothing is left behind when that fails. */
  private async download(job: InstallJob, url: string, dest: string, bytes: number, sha256: string, name: string): Promise<void> {
    const signal = job.abort.signal;
    const part = `${dest}.part`;
    job.startDownload(bytes);
    let res: Response;
    try {
      res = await this.host.fetch(url, { signal });
    } catch (err) {
      if (signal.aborted) throw err;
      const detail = (err as Error).message;
      throw new VoiceError(() => t().voiceDownloadFailed(name, detail));
    }
    if (!res.ok || !res.body) throw new VoiceError(() => t().voiceDownloadFailed(name, `HTTP ${res.status}`));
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
      const detail = (err as Error).message;
      throw new VoiceError(() => t().voiceDownloadFailed(name, detail));
    }
    if (received !== bytes || hash.digest('hex') !== sha256) {
      rmSync(part, { force: true });
      throw new VoiceError(() => t().voiceChecksumMismatch(name));
    }
    renameSync(part, dest);
  }

  /** The engine runs (its libraries load) and starts with the model, so the first use is quick. */
  private async check(job: InstallJob): Promise<void> {
    const engine = this.engine();
    if (!engine.installed) throw new VoiceError(() => engine.problem ?? t().voiceNotReady);
    job.append(`$ ${engine.path} --help\n`);
    const r = await this.host.run({ bin: engine.path!, args: ['--help'], env: this.host.env, signal: job.abort.signal, timeoutMs: 30_000 });
    if (r.aborted) throw new Error('aborted');
    const out = `${r.stdout}${r.stderr}`;
    if (r.code !== 0 && !/usage/i.test(out)) {
      const detail = tail(out, 400) || `exit ${r.code}`;
      throw new VoiceError(() => t().voiceEngineBroken(detail));
    }
    job.append(`$ whisper-server --model ${MODEL_FILES[job.model].file}\n`);
    await this.ensureServer(job.model, job.abort.signal);
  }

  // --- The engine process ----------------------------------------------------------

  /** The running engine's base URL, starting it (with `model`, by default the selected one) if needed. */
  private async ensureServer(model = this.model(), signal?: AbortSignal): Promise<string> {
    const engine = this.engine();
    if (!engine.installed || !this.hasModel(model)) throw new HttpError(409, t().voiceNotReady);
    let proc = this.proc;
    if (!proc || proc.state === 'stopped' || proc.model !== model || proc.bin !== engine.path) {
      this.stopServer();
      proc = this.startServer(engine.path!, model);
      this.proc = proc;
    }
    const current = proc;
    const onAbort = () => this.proc === current && this.stopServer();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await current.ready;
    } catch (err) {
      if (this.proc === current) this.stopServer();
      throw err;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
    this.touch();
    return current.base;
  }

  private startServer(bin: string, model: VoiceModelId): EngineProcess {
    const stop = new AbortController();
    const secret = randomBytes(16).toString('hex');
    const proc: EngineProcess = { model, bin, base: '', state: 'starting', ready: Promise.resolve(), stop };
    proc.ready = (async () => {
      const port = await this.host.freePort();
      proc.base = `http://127.0.0.1:${port}/${secret}`;
      // whisper-server also serves static files from --public: point it at an empty folder of our own.
      const { publicDir } = this.host;
      mkdirSync(publicDir, { recursive: true });
      const threads = String(Math.max(1, Math.min(8, availableParallelism())));
      const args = [
        '--model',
        this.modelPath(model),
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--request-path',
        `/${secret}`,
        '--public',
        publicDir,
        '--threads',
        threads,
        '--no-timestamps',
        '--suppress-nst',
      ];
      let exited: SpawnResult | Error | undefined;
      const done = this.host
        .run({ bin, args, env: this.host.env, cwd: this.host.dir, signal: stop.signal })
        .then(
          (r) => (exited = r),
          (err: Error) => (exited = err),
        )
        .finally(() => {
          proc.state = 'stopped';
          if (this.proc === proc) this.proc = undefined;
        });
      const deadline = Date.now() + START_TIMEOUT_MS;
      for (;;) {
        if (stop.signal.aborted) throw new Error('aborted');
        if (exited) {
          const e = exited;
          const detail = e instanceof Error ? e.message : tail(e.stderr || e.stdout, 400) || `exit ${e.code}`;
          throw new VoiceError(() => t().voiceServerFailed(detail));
        }
        try {
          const res = await this.host.fetch(`${proc.base}/health`, { signal: AbortSignal.timeout(2000) });
          if (res.ok) break;
        } catch {
          /* not listening yet: the model is still loading */
        }
        if (Date.now() > deadline) {
          stop.abort();
          throw new VoiceError(() => t().voiceServerFailed('timed out'));
        }
        await Promise.race([done, new Promise((r) => setTimeout(r, 250))]);
      }
      proc.state = 'running';
    })();
    proc.ready.catch(() => {}); // awaited by ensureServer; never an unhandled rejection
    return proc;
  }

  private touch(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stopServer(), IDLE_MS);
    this.idle.unref();
  }

  private stopServer(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
    const proc = this.proc;
    this.proc = undefined;
    if (proc) {
      proc.state = 'stopped';
      proc.stop.abort();
    }
  }
}
