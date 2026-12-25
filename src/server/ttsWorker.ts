import { dirname, join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { fileExists, findOnPath } from './executable';
import { tail, type SpawnOptions, type SpawnResult } from './process';

/** Idle duration before the resident local TTS worker exits to release model RAM (mirrors `voice.ts`). */
export const WORKER_IDLE_MS = 10 * 60 * 1000;

/** Startup budget for loading local neural TTS weights into memory. */
export const WORKER_INIT_TIMEOUT_MS = 90_000;

/**
 * Fixed, static Python 3 stdio JSON-lines worker wrapping `sherpa-onnx` v2.0.3's `libsherpa-onnx-c-api`.
 *
 * Lifecycle & safety guarantees:
 *   - Never interpolates user/config values into source code: all configuration arrives as JSON on stdin.
 *   - Never binds a TCP port or leaves PID files: communicates strictly over inherited stdin/stdout pipes.
 *   - Redirects OS fd 1 -> fd 2 after duplicating fd 1 for the JSON protocol so native C logs never corrupt frames.
 *   - Exits immediately on stdin EOF (including if Harness Relay crashes or is killed with SIGKILL), leaving zero orphans.
 */
export const TTS_WORKER_SCRIPT = [
  'import ctypes, json, os, sys',
  'proto_fd = os.dup(1)',
  'os.dup2(2, 1)',
  'proto = os.fdopen(proto_fd, "w", buffering=1, encoding="utf-8")',
  'def send(obj):',
  '    proto.write(json.dumps(obj, ensure_ascii=False) + "\\n")',
  '    proto.flush()',
  'c_char_p = ctypes.c_char_p',
  'c_float = ctypes.c_float',
  'c_int32 = ctypes.c_int32',
  'c_void_p = ctypes.c_void_p',
  'class VitsConfig(ctypes.Structure):',
  '    _fields_ = [("model", c_char_p), ("lexicon", c_char_p), ("tokens", c_char_p), ("data_dir", c_char_p), ("noise_scale", c_float), ("noise_scale_w", c_float), ("length_scale", c_float), ("dict_dir", c_char_p)]',
  'class MatchaConfig(ctypes.Structure):',
  '    _fields_ = [("acoustic_model", c_char_p), ("vocoder", c_char_p), ("lexicon", c_char_p), ("tokens", c_char_p), ("data_dir", c_char_p), ("noise_scale", c_float), ("length_scale", c_float), ("dict_dir", c_char_p)]',
  'class KokoroConfig(ctypes.Structure):',
  '    _fields_ = [("model", c_char_p), ("voices", c_char_p), ("tokens", c_char_p), ("data_dir", c_char_p), ("length_scale", c_float), ("dict_dir", c_char_p), ("lexicon", c_char_p), ("lang", c_char_p)]',
  'class KittenConfig(ctypes.Structure):',
  '    _fields_ = [("model", c_char_p), ("voices", c_char_p), ("tokens", c_char_p), ("data_dir", c_char_p), ("length_scale", c_float), ("lexicon", c_char_p)]',
  'class ZipvoiceConfig(ctypes.Structure):',
  '    _fields_ = [("tokens", c_char_p), ("encoder", c_char_p), ("decoder", c_char_p), ("vocoder", c_char_p), ("data_dir", c_char_p), ("lexicon", c_char_p), ("feat_scale", c_float), ("t_shift", c_float), ("target_rms", c_float), ("guidance_scale", c_float)]',
  'class PocketConfig(ctypes.Structure):',
  '    _fields_ = [("lm_flow", c_char_p), ("lm_main", c_char_p), ("encoder", c_char_p), ("decoder", c_char_p), ("text_conditioner", c_char_p), ("vocab_json", c_char_p), ("token_scores_json", c_char_p), ("voice_embedding_cache_capacity", c_int32)]',
  'class SupertonicConfig(ctypes.Structure):',
  '    _fields_ = [("duration_predictor", c_char_p), ("text_encoder", c_char_p), ("vector_estimator", c_char_p), ("vocoder", c_char_p), ("tts_json", c_char_p), ("unicode_indexer", c_char_p), ("voice_style", c_char_p)]',
  'class ModelConfig(ctypes.Structure):',
  '    _fields_ = [("vits", VitsConfig), ("num_threads", c_int32), ("debug", c_int32), ("provider", c_char_p), ("matcha", MatchaConfig), ("kokoro", KokoroConfig), ("kitten", KittenConfig), ("zipvoice", ZipvoiceConfig), ("pocket", PocketConfig), ("supertonic", SupertonicConfig)]',
  'class TtsConfig(ctypes.Structure):',
  '    _fields_ = [("model", ModelConfig), ("rule_fsts", c_char_p), ("max_num_sentences", c_int32), ("rule_fars", c_char_p), ("silence_scale", c_float)]',
  'class GenConfig(ctypes.Structure):',
  '    _fields_ = [("silence_scale", c_float), ("speed", c_float), ("sid", c_int32), ("reference_audio", ctypes.POINTER(c_float)), ("reference_audio_len", c_int32), ("reference_sample_rate", c_int32), ("reference_text", c_char_p), ("num_steps", c_int32), ("extra", c_char_p), ("phoneme_codepoints", ctypes.POINTER(c_int32)), ("phoneme_codepoints_lens", ctypes.POINTER(c_int32)), ("phoneme_codepoints_num_sentences", c_int32), ("tokens", ctypes.POINTER(c_char_p)), ("tokens_lens", ctypes.POINTER(c_int32)), ("tokens_num_sentences", c_int32)]',
  'class GeneratedAudio(ctypes.Structure):',
  '    _fields_ = [("samples", ctypes.POINTER(c_float)), ("n", c_int32), ("sample_rate", c_int32)]',
  'lib = None',
  'tts = None',
  'dll_handles = []',
  'def enc(v):',
  '    return v.encode("utf-8") if v else None',
  'try:',
  '    for raw in sys.stdin.buffer:',
  '        line = raw.decode("utf-8").strip()',
  '        if not line:',
  '            continue',
  '        req = json.loads(line)',
  '        op = req.get("op")',
  '        if op == "quit":',
  '            break',
  '        if op == "init":',
  '            if tts is not None and lib is not None:',
  '                lib.SherpaOnnxDestroyOfflineTts(tts)',
  '                tts = None',
  '            lib_path = req["lib"]',
  '            if os.name == "nt" and hasattr(os, "add_dll_directory"):',
  '                for d in dict.fromkeys(p for p in (os.path.dirname(lib_path), req.get("libDir"), req.get("binDir")) if p):',
  '                    if os.path.isdir(d):',
  '                        dll_handles.append(os.add_dll_directory(d))',
  '            lib = ctypes.CDLL(lib_path)',
  '            lib.SherpaOnnxCreateOfflineTts.argtypes = [ctypes.POINTER(TtsConfig)]',
  '            lib.SherpaOnnxCreateOfflineTts.restype = c_void_p',
  '            lib.SherpaOnnxDestroyOfflineTts.argtypes = [c_void_p]',
  '            lib.SherpaOnnxDestroyOfflineTts.restype = None',
  '            lib.SherpaOnnxOfflineTtsSampleRate.argtypes = [c_void_p]',
  '            lib.SherpaOnnxOfflineTtsSampleRate.restype = c_int32',
  '            lib.SherpaOnnxOfflineTtsNumSpeakers.argtypes = [c_void_p]',
  '            lib.SherpaOnnxOfflineTtsNumSpeakers.restype = c_int32',
  '            lib.SherpaOnnxOfflineTtsGenerateWithConfig.argtypes = [c_void_p, c_char_p, ctypes.POINTER(GenConfig), c_void_p, c_void_p]',
  '            lib.SherpaOnnxOfflineTtsGenerateWithConfig.restype = ctypes.POINTER(GeneratedAudio)',
  '            lib.SherpaOnnxDestroyOfflineTtsGeneratedAudio.argtypes = [ctypes.POINTER(GeneratedAudio)]',
  '            lib.SherpaOnnxDestroyOfflineTtsGeneratedAudio.restype = None',
  '            lib.SherpaOnnxWriteWave.argtypes = [ctypes.POINTER(c_float), c_int32, c_int32, c_char_p]',
  '            lib.SherpaOnnxWriteWave.restype = c_int32',
  '            cfg = TtsConfig()',
  '            cfg.model.num_threads = int(req.get("threads", 4))',
  '            cfg.model.debug = 0',
  '            want_provider = str(req.get("provider") or "cpu")',
  '            cfg.model.provider = want_provider.encode("utf-8")',
  '            cfg.model.kokoro.model = enc(req["model"])',
  '            cfg.model.kokoro.voices = enc(req["voices"])',
  '            cfg.model.kokoro.tokens = enc(req["tokens"])',
  '            cfg.model.kokoro.length_scale = 1.0',
  '            cfg.model.kokoro.lexicon = enc(req.get("lexicon"))',
  '            cfg.rule_fsts = enc(req.get("ruleFsts"))',
  '            cfg.max_num_sentences = 1',
  '            cfg.silence_scale = 0.2',
  '            tts = lib.SherpaOnnxCreateOfflineTts(ctypes.byref(cfg))',
  '            active_provider = want_provider',
  '            if not tts and want_provider != "cpu":',
  '                cfg.model.provider = b"cpu"',
  '                tts = lib.SherpaOnnxCreateOfflineTts(ctypes.byref(cfg))',
  '                active_provider = "cpu"',
  '            if not tts:',
  '                send({"ok": False, "error": "SherpaOnnxCreateOfflineTts returned null"})',
  '                break',
  '            send({"ok": True, "ready": True, "provider": active_provider, "sampleRate": int(lib.SherpaOnnxOfflineTtsSampleRate(tts)), "numSpeakers": int(lib.SherpaOnnxOfflineTtsNumSpeakers(tts))})',
  '        elif op == "speak":',
  '            rid = req.get("id")',
  '            if not tts or not lib:',
  '                send({"ok": False, "id": rid, "error": "worker not initialized"})',
  '                continue',
  '            text_val = req.get("text") or ""',
  '            if not text_val:',
  '                send({"ok": False, "id": rid, "error": "empty text"})',
  '                continue',
  '            g = GenConfig()',
  '            g.silence_scale = 0.2',
  '            g.speed = float(req.get("speed", 1.0))',
  '            g.sid = int(req.get("sid", 0))',
  '            audio = lib.SherpaOnnxOfflineTtsGenerateWithConfig(tts, enc(text_val), ctypes.byref(g), None, None)',
  '            if not audio:',
  '                send({"ok": False, "id": rid, "error": "generation returned null"})',
  '                continue',
  '            try:',
  '                n = int(audio.contents.n)',
  '                sr = int(audio.contents.sample_rate)',
  '                if n <= 0:',
  '                    send({"ok": False, "id": rid, "error": "empty generated audio"})',
  '                    continue',
  '                wrote = int(lib.SherpaOnnxWriteWave(audio.contents.samples, n, sr, enc(req["out"])))',
  '                if wrote != 1:',
  '                    send({"ok": False, "id": rid, "error": "SherpaOnnxWriteWave failed"})',
  '                    continue',
  '                send({"ok": True, "id": rid, "samples": n, "sampleRate": sr})',
  '            finally:',
  '                lib.SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio)',
  '        else:',
  '            send({"ok": False, "error": f"unknown op: {op}"})',
  'except Exception as exc:',
  '    try:',
  '        send({"ok": False, "error": str(exc)})',
  '    except Exception:',
  '        pass',
  'finally:',
  '    if tts is not None and lib is not None:',
  '        try:',
  '            lib.SherpaOnnxDestroyOfflineTts(tts)',
  '        except Exception:',
  '            pass',
].join('\n');

export type LocalWorkerErrorCode = 'init-failed' | 'timeout' | 'aborted' | 'failed' | 'crashed';

export class LocalWorkerError extends Error {
  constructor(
    readonly code: LocalWorkerErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface LocalTtsWorkerInit {
  pythonBin: string;
  libPath: string;
  libDir: string;
  binDir: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  model: string;
  voices: string;
  tokens: string;
  lexicon: string;
  ruleFsts: string;
  threads: number;
  provider?: 'cpu' | 'cuda';
}

export interface LocalTtsWorkerSpeak {
  text: string;
  sid: number;
  speed: number;
  outFile: string;
}

/** Resolves the pinned sherpa-onnx C API shared library adjacent to `binPath`. */
export function sherpaCApiLibPath(binPath: string, platform: NodeJS.Platform): string | undefined {
  const libName =
    platform === 'darwin' ? 'libsherpa-onnx-c-api.dylib' : platform === 'win32' ? 'sherpa-onnx-c-api.dll' : 'libsherpa-onnx-c-api.so';
  const binDir = dirname(binPath);
  for (const candidate of [join(binDir, '..', 'lib', libName), join(binDir, libName)]) {
    if (fileExists(candidate)) return candidate;
  }
  return undefined;
}

/** Finds a Python 3 interpreter on PATH without invoking a shell (skipping Windows Store alias stubs). */
export function findPythonForTtsWorker(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  const isWinStoreStub = (p: string | undefined): boolean =>
    Boolean(p && platform === 'win32' && /[/\\]microsoft[/\\]windowsapps[/\\]/i.test(p));
  const p3 = findOnPath('python3', env, platform);
  if (p3 && !isWinStoreStub(p3)) return p3;
  if (platform === 'win32') {
    const py = findOnPath('python', env, platform);
    if (py && !isWinStoreStub(py)) return py;
  }
  return undefined;
}

interface PendingWaiter {
  expectedId?: number;
  resolve: (msg: Record<string, unknown>) => void;
  reject: (err: LocalWorkerError) => void;
}

interface ActiveWorker {
  key: string;
  abort: AbortController;
  child?: ChildProcess;
  ready: boolean;
  closed: boolean;
  stderrTail: string;
  pending?: PendingWaiter;
  idleTimer?: ReturnType<typeof setTimeout>;
}

/**
 * Manages a single resident stdio JSON-lines `sherpa-onnx` C API worker process.
 *
 * All child spawning goes strictly through the injected `run` (`src/server/process.ts`), so
 * Harness Relay's shutdown (`tts.shutdown()` + `killAll()`) always terminates the process group,
 * and unexpected parent death triggers immediate stdin EOF exit inside the worker.
 */
export class LocalTtsWorker {
  private active?: ActiveWorker;
  private reqSeq = 0;

  constructor(
    private readonly run: (opts: SpawnOptions) => Promise<SpawnResult>,
    private readonly idleMs = WORKER_IDLE_MS,
  ) {}

  private workerKey(init: LocalTtsWorkerInit): string {
    return [
      init.pythonBin,
      init.libPath,
      init.model,
      init.voices,
      init.tokens,
      init.lexicon,
      init.ruleFsts,
      String(init.threads),
      init.provider ?? 'cpu',
    ].join('\0');
  }

  private bumpIdle(w: ActiveWorker): void {
    if (w.idleTimer) clearTimeout(w.idleTimer);
    if (w.closed) return;
    w.idleTimer = setTimeout(() => {
      if (this.active === w && !w.pending) this.stop();
    }, this.idleMs);
    w.idleTimer.unref();
  }

  isActive(): boolean {
    return Boolean(this.active && !this.active.closed && this.active.ready);
  }

  isRunningFor(init: LocalTtsWorkerInit): boolean {
    return Boolean(this.active && !this.active.closed && this.active.ready && this.active.key === this.workerKey(init));
  }

  async ensureReady(init: LocalTtsWorkerInit, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<void> {
    if (opts.signal?.aborted) throw new LocalWorkerError('aborted', 'aborted');
    const key = this.workerKey(init);
    if (this.active && !this.active.closed && this.active.ready && this.active.key === key) {
      this.bumpIdle(this.active);
      return;
    }
    this.stop();

    const abort = new AbortController();
    const w: ActiveWorker = { key, abort, ready: false, closed: false, stderrTail: '' };
    this.active = w;

    let spawnResolve!: () => void;
    let spawnReject!: (err: LocalWorkerError) => void;
    const spawned = new Promise<void>((res, rej) => {
      spawnResolve = res;
      spawnReject = rej;
    });

    const runPromise = this.run({
      bin: init.pythonBin,
      args: ['-u', '-X', 'utf8', '-c', TTS_WORKER_SCRIPT],
      cwd: init.cwd,
      env: init.env,
      keepStdinOpen: true,
      signal: abort.signal,
      maxCapture: 1024,
      maxStderrCapture: 16 * 1024,
      onSpawn: (child) => {
        w.child = child;
        spawnResolve();
      },
      onLine: (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          return;
        }
        const waiter = w.pending;
        if (!waiter) return;
        if (waiter.expectedId !== undefined && msg.id !== waiter.expectedId && msg.ok !== false) return;
        w.pending = undefined;
        waiter.resolve(msg);
      },
      onStderrLine: (line) => {
        w.stderrTail = `${w.stderrTail}${line}\n`.slice(-2000);
      },
    });

    runPromise
      .then((res) => {
        w.closed = true;
        if (w.idleTimer) clearTimeout(w.idleTimer);
        if (this.active === w) this.active = undefined;
        const detail = tail(res.stderr || w.stderrTail, 300) || `exit ${res.code ?? res.signal ?? 'unknown'}`;
        if (!w.child) spawnReject(new LocalWorkerError('init-failed', detail));
        if (w.pending) {
          const p = w.pending;
          w.pending = undefined;
          p.reject(new LocalWorkerError(w.ready ? 'crashed' : 'init-failed', detail));
        }
      })
      .catch((err: unknown) => {
        w.closed = true;
        if (w.idleTimer) clearTimeout(w.idleTimer);
        if (this.active === w) this.active = undefined;
        const msg = err instanceof Error ? err.message : String(err);
        if (!w.child) spawnReject(new LocalWorkerError('init-failed', msg));
        if (w.pending) {
          const p = w.pending;
          w.pending = undefined;
          p.reject(new LocalWorkerError(w.ready ? 'crashed' : 'init-failed', msg));
        }
      });

    await spawned;
    try {
      const res = await this.roundTrip(
        w,
        {
          op: 'init',
          lib: init.libPath,
          libDir: init.libDir,
          binDir: init.binDir,
          model: init.model,
          voices: init.voices,
          tokens: init.tokens,
          lexicon: init.lexicon,
          ruleFsts: init.ruleFsts,
          threads: init.threads,
          provider: init.provider ?? 'cpu',
        },
        undefined,
        opts.timeoutMs ?? WORKER_INIT_TIMEOUT_MS,
        opts.signal,
        'init-failed',
      );
      if (res.ok !== true) {
        const err = typeof res.error === 'string' ? res.error : 'worker init failed';
        throw new LocalWorkerError('init-failed', err);
      }
      w.ready = true;
      this.bumpIdle(w);
    } catch (err) {
      if (this.active === w) this.stop();
      if (err instanceof LocalWorkerError) {
        // An init timeout indicates a hung/broken runtime environment — classify as `init-failed` so caller falls back to CLI.
        if (err.code === 'timeout') throw new LocalWorkerError('init-failed', err.message);
        throw err;
      }
      throw new LocalWorkerError('init-failed', (err as Error).message);
    }
  }

  async speak(init: LocalTtsWorkerInit, req: LocalTtsWorkerSpeak, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<void> {
    const started = Date.now();
    await this.ensureReady(init, { timeoutMs: Math.min(opts.timeoutMs, WORKER_INIT_TIMEOUT_MS), signal: opts.signal });
    const remainingMs = opts.timeoutMs - (Date.now() - started);
    if (remainingMs <= 0) {
      throw new LocalWorkerError('timeout', `timed out after ${opts.timeoutMs}ms`);
    }
    const w = this.active;
    if (!w || w.closed || !w.ready) {
      throw new LocalWorkerError('crashed', 'local TTS worker not running');
    }
    const id = ++this.reqSeq;
    const res = await this.roundTrip(
      w,
      {
        op: 'speak',
        id,
        text: req.text,
        sid: req.sid,
        speed: req.speed,
        out: req.outFile,
      },
      id,
      remainingMs,
      opts.signal,
      'failed',
    );
    if (res.ok !== true) {
      const detail = typeof res.error === 'string' ? res.error : 'local TTS generation failed';
      throw new LocalWorkerError('failed', detail);
    }
    this.bumpIdle(w);
  }

  private roundTrip(
    w: ActiveWorker,
    payload: Record<string, unknown>,
    expectedId: number | undefined,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    failCode: LocalWorkerErrorCode,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) return Promise.reject(new LocalWorkerError('aborted', 'aborted'));
    if (w.closed || !w.child?.stdin?.writable) {
      return Promise.reject(new LocalWorkerError(failCode, 'worker stdin is not writable'));
    }
    if (w.idleTimer) clearTimeout(w.idleTimer);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        fn();
      };
      const onAbort = () => {
        finish(() => {
          if (w.pending === waiter) w.pending = undefined;
          // Stop the worker immediately so an interrupted C synthesis call never blocks the next request.
          if (this.active === w) this.stop();
          reject(new LocalWorkerError('aborted', 'aborted'));
        });
      };
      const timer = setTimeout(() => {
        finish(() => {
          if (w.pending === waiter) w.pending = undefined;
          if (this.active === w) this.stop();
          reject(new LocalWorkerError('timeout', `timed out after ${timeoutMs}ms`));
        });
      }, timeoutMs);
      timer.unref();
      signal?.addEventListener('abort', onAbort, { once: true });

      const waiter: PendingWaiter = {
        expectedId,
        resolve: (msg) => finish(() => resolve(msg)),
        reject: (err) => finish(() => reject(err)),
      };
      w.pending = waiter;
      try {
        w.child!.stdin!.write(`${JSON.stringify(payload)}\n`);
      } catch (err) {
        finish(() => {
          if (w.pending === waiter) w.pending = undefined;
          if (this.active === w) this.stop();
          reject(new LocalWorkerError(failCode, err instanceof Error ? err.message : String(err)));
        });
      }
    });
  }

  /** Cleanly terminates the resident worker and cancels any in-flight call. */
  stop(): void {
    const w = this.active;
    if (!w) return;
    this.active = undefined;
    w.closed = true;
    w.ready = false;
    if (w.idleTimer) clearTimeout(w.idleTimer);
    if (w.pending) {
      const p = w.pending;
      w.pending = undefined;
      p.reject(new LocalWorkerError('aborted', 'worker stopped'));
    }
    try {
      if (w.child?.stdin?.writable) {
        w.child.stdin.write('{"op":"quit"}\n');
        w.child.stdin.end();
      }
    } catch {
      /* already closed */
    }
    w.abort.abort();
  }
}

/** Pinned official Qwen3-TTS 0.6B CustomVoice model (pure `.safetensors`, zh+en multi-speaker; shared by MLX & CUDA). */
export const QWEN_TTS_MODEL_ID = 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice';
/** Pinned immutable Hugging Face commit SHA for `Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice` (offline reproducibility). */
export const QWEN_TTS_MODEL_REVISION = '85e237c12c027371202489a0ec509ded67b5e4b5';

/** Pinned official Qwen3-TTS 0.6B Base model for 3–10s zero-shot voice cloning (pure `.safetensors`; shared by MLX & CUDA). */
export const QWEN_TTS_BASE_MODEL_ID = 'Qwen/Qwen3-TTS-12Hz-0.6B-Base';
/** Pinned immutable Hugging Face commit SHA for `Qwen/Qwen3-TTS-12Hz-0.6B-Base` (offline reproducibility). */
export const QWEN_TTS_BASE_MODEL_REVISION = '5d83992436eae1d760afd27aff78a71d676296fc';

export const MLX_QWEN_MODEL_ID = QWEN_TTS_MODEL_ID;
export const MLX_QWEN_MODEL_REVISION = QWEN_TTS_MODEL_REVISION;
export const CUDA_QWEN_MODEL_ID = QWEN_TTS_MODEL_ID;
export const CUDA_QWEN_MODEL_REVISION = QWEN_TTS_MODEL_REVISION;

/**
 * Fixed, static Python 3 stdio JSON-lines worker wrapping Apple Silicon Metal GPU `mlx-audio` Qwen3-TTS 0.6B.
 * Uses zero-port stdio JSON-lines, stdin-EOF teardown, fd 1 -> fd 2 redirection, offline Hugging Face env,
 * and stdlib `wave` output (zero `trust_remote_code`, zero `espeak-ng`).
 */
export const MLX_TTS_WORKER_SCRIPT = [
  'import json, os, signal, sys, wave',
  'os.environ.setdefault("HF_HUB_OFFLINE", "1")',
  'os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")',
  'os.environ.setdefault("DO_NOT_TRACK", "1")',
  'proto_fd = os.dup(1)',
  'os.dup2(2, 1)',
  'proto = os.fdopen(proto_fd, "w", buffering=1, encoding="utf-8")',
  'def send(obj):',
  '    proto.write(json.dumps(obj, ensure_ascii=False) + "\\n")',
  '    proto.flush()',
  'model = None',
  'default_sr = 24000',
  'cached_ref = (None, None)',
  'try:',
  '    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))',
  '    import numpy as np',
  '    from mlx_audio.tts.utils import load_model',
  '    from mlx_audio.utils import load_audio',
  '    for raw in sys.stdin.buffer:',
  '        line = raw.decode("utf-8").strip()',
  '        if not line:',
  '            continue',
  '        req = json.loads(line)',
  '        op = req.get("op")',
  '        if op == "quit":',
  '            break',
  '        if op == "init":',
  '            model_id = req.get("model") or "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice"',
  '            rev = req.get("revision") or None',
  '            model = load_model(model_id, revision=rev) if rev else load_model(model_id)',
  '            default_sr = int(getattr(model, "sample_rate", 24000))',
  '            cached_ref = (None, None)',
  '            send({"ok": True, "ready": True, "sampleRate": default_sr})',
  '        elif op == "speak":',
  '            rid = req.get("id")',
  '            if model is None:',
  '                send({"ok": False, "id": rid, "error": "mlx worker not initialized"})',
  '                continue',
  '            text_val = req.get("text") or ""',
  '            if not text_val:',
  '                send({"ok": False, "id": rid, "error": "empty text"})',
  '                continue',
  '            try:',
  '                voice = req.get("voice") or "Vivian"',
  '                language = req.get("language") or "Chinese"',
  '                ref_path = req.get("refAudio") or None',
  '                ref_text = req.get("refText") or ""',
  '                out_path = req["out"]',
  '                chunks = []',
  '                sr = default_sr',
  '                if ref_path:',
  '                    ref_key = (ref_path, os.path.getmtime(ref_path) if os.path.exists(ref_path) else 0)',
  '                    if cached_ref[0] != ref_key:',
  '                        cached_ref = (ref_key, load_audio(ref_path, sample_rate=default_sr))',
  '                    gen = model.generate(text=text_val, ref_audio=cached_ref[1], ref_text=ref_text, lang_code=language)',
  '                else:',
  '                    gen = model.generate_custom_voice(text=text_val, speaker=voice, language=language)',
  '                for res in gen:',
  '                    arr = np.asarray(res.audio, dtype=np.float32).reshape(-1)',
  '                    if arr.size > 0:',
  '                        chunks.append(arr)',
  '                    sr = int(getattr(res, "sample_rate", sr))',
  '                if not chunks:',
  '                    send({"ok": False, "id": rid, "error": "empty generated audio"})',
  '                    continue',
  '                pcm = np.concatenate(chunks)',
  '                pcm16 = (np.clip(pcm, -1.0, 1.0) * 32767.0).astype("<i2")',
  '                with wave.open(out_path, "wb") as wf:',
  '                    wf.setnchannels(1)',
  '                    wf.setsampwidth(2)',
  '                    wf.setframerate(sr)',
  '                    wf.writeframes(pcm16.tobytes())',
  '                send({"ok": True, "id": rid, "samples": int(pcm16.size), "sampleRate": sr})',
  '            except Exception as exc:',
  '                send({"ok": False, "id": rid, "error": str(exc)})',
  '        else:',
  '            send({"ok": False, "error": f"unknown op: {op}"})',
  'except Exception as exc:',
  '    try:',
  '        send({"ok": False, "error": str(exc)})',
  '    except Exception:',
  '        pass',
].join('\n');

/**
 * Fixed, static Python 3 stdio JSON-lines worker wrapping NVIDIA CUDA PyTorch `qwen-tts` Qwen3-TTS 0.6B.
 * Runs strictly offline (`local_files_only=True`, `HF_HUB_OFFLINE=1`, telemetry disabled) with zero `trust_remote_code`.
 */
export const CUDA_TTS_WORKER_SCRIPT = [
  'import json, os, signal, sys, wave',
  'os.environ.setdefault("HF_HUB_OFFLINE", "1")',
  'os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")',
  'os.environ.setdefault("GRADIO_ANALYTICS_ENABLED", "False")',
  'os.environ.setdefault("DO_NOT_TRACK", "1")',
  'proto_fd = os.dup(1)',
  'os.dup2(2, 1)',
  'proto = os.fdopen(proto_fd, "w", buffering=1, encoding="utf-8")',
  'def send(obj):',
  '    proto.write(json.dumps(obj, ensure_ascii=False) + "\\n")',
  '    proto.flush()',
  'model = None',
  'cached_prompt = (None, None)',
  'try:',
  '    if hasattr(signal, "SIGTERM"):',
  '        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))',
  '    import numpy as np',
  '    import torch',
  '    from qwen_tts import Qwen3TTSModel',
  '    for raw in sys.stdin.buffer:',
  '        line = raw.decode("utf-8").strip()',
  '        if not line:',
  '            continue',
  '        req = json.loads(line)',
  '        op = req.get("op")',
  '        if op == "quit":',
  '            break',
  '        if op == "init":',
  '            if not torch.cuda.is_available():',
  '                send({"ok": False, "error": "CUDA GPU is not available in PyTorch"})',
  '                break',
  '            model_id = req.get("model") or "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice"',
  '            rev = req.get("revision") or None',
  '            dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16',
  '            kwargs = {"device_map": "cuda:0", "dtype": dtype, "attn_implementation": "sdpa", "local_files_only": True}',
  '            if rev:',
  '                kwargs["revision"] = rev',
  '            model = Qwen3TTSModel.from_pretrained(model_id, **kwargs)',
  '            cached_prompt = (None, None)',
  '            send({"ok": True, "ready": True, "device": "cuda:0"})',
  '        elif op == "speak":',
  '            rid = req.get("id")',
  '            if model is None:',
  '                send({"ok": False, "id": rid, "error": "cuda worker not initialized"})',
  '                continue',
  '            text_val = req.get("text") or ""',
  '            if not text_val:',
  '                send({"ok": False, "id": rid, "error": "empty text"})',
  '                continue',
  '            try:',
  '                voice = req.get("voice") or "Vivian"',
  '                language = req.get("language") or "Chinese"',
  '                ref_path = req.get("refAudio") or None',
  '                ref_text = req.get("refText") or ""',
  '                out_path = req["out"]',
  '                with torch.inference_mode():',
  '                    if ref_path:',
  '                        prompt_key = (ref_path, os.path.getmtime(ref_path) if os.path.exists(ref_path) else 0, ref_text)',
  '                        if cached_prompt[0] != prompt_key:',
  '                            cached_prompt = (prompt_key, model.create_voice_clone_prompt(ref_audio=ref_path, ref_text=ref_text, x_vector_only_mode=False))',
  '                        wavs, sr = model.generate_voice_clone(text=text_val, language=language, voice_clone_prompt=cached_prompt[1])',
  '                    else:',
  '                        wavs, sr = model.generate_custom_voice(text=text_val, language=language, speaker=voice)',
  '                if not wavs or len(wavs) == 0:',
  '                    send({"ok": False, "id": rid, "error": "empty generated audio"})',
  '                    continue',
  '                pcm = np.asarray(wavs[0], dtype=np.float32).reshape(-1)',
  '                if pcm.size == 0:',
  '                    send({"ok": False, "id": rid, "error": "empty generated audio"})',
  '                    continue',
  '                pcm16 = (np.clip(pcm, -1.0, 1.0) * 32767.0).astype("<i2")',
  '                with wave.open(out_path, "wb") as wf:',
  '                    wf.setnchannels(1)',
  '                    wf.setsampwidth(2)',
  '                    wf.setframerate(int(sr))',
  '                    wf.writeframes(pcm16.tobytes())',
  '                send({"ok": True, "id": rid, "samples": int(pcm16.size), "sampleRate": int(sr)})',
  '            except Exception as exc:',
  '                send({"ok": False, "id": rid, "error": str(exc)})',
  '        else:',
  '            send({"ok": False, "error": f"unknown op: {op}"})',
  'except Exception as exc:',
  '    try:',
  '        send({"ok": False, "error": str(exc)})',
  '    except Exception:',
  '        pass',
].join('\n');

export interface QwenTtsWorkerInit {
  pythonBin: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  model: string;
  revision?: string;
}

export interface QwenTtsWorkerSpeak {
  text: string;
  voice: string;
  language: 'Chinese' | 'English';
  outFile: string;
  refAudio?: string;
  refText?: string;
}

export type MlxTtsWorkerInit = QwenTtsWorkerInit;
export type MlxTtsWorkerSpeak = QwenTtsWorkerSpeak;
export type CudaTtsWorkerInit = QwenTtsWorkerInit;
export type CudaTtsWorkerSpeak = QwenTtsWorkerSpeak;

/** Resident stdio JSON-lines worker for GPU Qwen3-TTS 0.6B (`mlx-audio` Metal or `qwen-tts` CUDA). */
class QwenTtsWorkerBase {
  private active?: ActiveWorker;
  private reqSeq = 0;

  constructor(
    private readonly run: (opts: SpawnOptions) => Promise<SpawnResult>,
    private readonly script: string,
    private readonly label: string,
    private readonly idleMs = WORKER_IDLE_MS,
  ) {}

  private workerKey(init: QwenTtsWorkerInit): string {
    return `${init.pythonBin}\0${init.model}\0${init.revision ?? ''}`;
  }

  private bumpIdle(w: ActiveWorker): void {
    if (w.idleTimer) clearTimeout(w.idleTimer);
    if (w.closed) return;
    w.idleTimer = setTimeout(() => {
      if (this.active === w && !w.pending) this.stop();
    }, this.idleMs);
    w.idleTimer.unref();
  }

  isActive(): boolean {
    return Boolean(this.active && !this.active.closed && this.active.ready);
  }

  async ensureReady(init: QwenTtsWorkerInit, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<void> {
    if (opts.signal?.aborted) throw new LocalWorkerError('aborted', 'aborted');
    const key = this.workerKey(init);
    if (this.active && !this.active.closed && this.active.ready && this.active.key === key) {
      this.bumpIdle(this.active);
      return;
    }
    this.stop();

    const abort = new AbortController();
    const w: ActiveWorker = { key, abort, ready: false, closed: false, stderrTail: '' };
    this.active = w;

    let spawnResolve!: () => void;
    let spawnReject!: (err: LocalWorkerError) => void;
    const spawned = new Promise<void>((res, rej) => {
      spawnResolve = res;
      spawnReject = rej;
    });

    const runPromise = this.run({
      bin: init.pythonBin,
      args: ['-u', '-X', 'utf8', '-c', this.script],
      cwd: init.cwd,
      env: init.env,
      keepStdinOpen: true,
      signal: abort.signal,
      maxCapture: 1024,
      maxStderrCapture: 16 * 1024,
      onSpawn: (child) => {
        w.child = child;
        spawnResolve();
      },
      onLine: (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          return;
        }
        const waiter = w.pending;
        if (!waiter) return;
        if (waiter.expectedId !== undefined && msg.id !== waiter.expectedId && msg.ok !== false) return;
        w.pending = undefined;
        waiter.resolve(msg);
      },
      onStderrLine: (line) => {
        w.stderrTail = `${w.stderrTail}${line}\n`.slice(-2000);
      },
    });

    runPromise
      .then((res) => {
        w.closed = true;
        if (w.idleTimer) clearTimeout(w.idleTimer);
        if (this.active === w) this.active = undefined;
        const detail = tail(res.stderr || w.stderrTail, 300) || `exit ${res.code ?? res.signal ?? 'unknown'}`;
        if (!w.child) spawnReject(new LocalWorkerError('init-failed', detail));
        if (w.pending) {
          const p = w.pending;
          w.pending = undefined;
          p.reject(new LocalWorkerError(w.ready ? 'crashed' : 'init-failed', detail));
        }
      })
      .catch((err: unknown) => {
        w.closed = true;
        if (w.idleTimer) clearTimeout(w.idleTimer);
        if (this.active === w) this.active = undefined;
        const msg = err instanceof Error ? err.message : String(err);
        if (!w.child) spawnReject(new LocalWorkerError('init-failed', msg));
        if (w.pending) {
          const p = w.pending;
          w.pending = undefined;
          p.reject(new LocalWorkerError(w.ready ? 'crashed' : 'init-failed', msg));
        }
      });

    await spawned;
    try {
      const res = await this.roundTrip(
        w,
        { op: 'init', model: init.model, ...(init.revision ? { revision: init.revision } : {}) },
        undefined,
        opts.timeoutMs ?? WORKER_INIT_TIMEOUT_MS,
        opts.signal,
        'init-failed',
      );
      if (res.ok !== true) {
        const err = typeof res.error === 'string' ? res.error : `${this.label} worker init failed`;
        throw new LocalWorkerError('init-failed', err);
      }
      w.ready = true;
      this.bumpIdle(w);
    } catch (err) {
      if (this.active === w) this.stop();
      if (err instanceof LocalWorkerError) {
        if (err.code === 'timeout') throw new LocalWorkerError('init-failed', err.message);
        throw err;
      }
      throw new LocalWorkerError('init-failed', (err as Error).message);
    }
  }

  async speak(init: QwenTtsWorkerInit, req: QwenTtsWorkerSpeak, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<void> {
    const started = Date.now();
    await this.ensureReady(init, { timeoutMs: Math.min(opts.timeoutMs, WORKER_INIT_TIMEOUT_MS), signal: opts.signal });
    const remainingMs = opts.timeoutMs - (Date.now() - started);
    if (remainingMs <= 0) {
      throw new LocalWorkerError('timeout', `timed out after ${opts.timeoutMs}ms`);
    }
    const w = this.active;
    if (!w || w.closed || !w.ready) {
      throw new LocalWorkerError('crashed', `${this.label} TTS worker not running`);
    }
    const id = ++this.reqSeq;
    const res = await this.roundTrip(
      w,
      {
        op: 'speak',
        id,
        text: req.text,
        voice: req.voice,
        language: req.language,
        ...(req.refAudio ? { refAudio: req.refAudio, refText: req.refText ?? '' } : {}),
        out: req.outFile,
      },
      id,
      remainingMs,
      opts.signal,
      'failed',
    );
    if (res.ok !== true) {
      const detail = typeof res.error === 'string' ? res.error : `${this.label} TTS generation failed`;
      throw new LocalWorkerError('failed', detail);
    }
    this.bumpIdle(w);
  }

  private roundTrip(
    w: ActiveWorker,
    payload: Record<string, unknown>,
    expectedId: number | undefined,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    failCode: LocalWorkerErrorCode,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) return Promise.reject(new LocalWorkerError('aborted', 'aborted'));
    if (w.closed || !w.child?.stdin?.writable) {
      return Promise.reject(new LocalWorkerError(failCode, 'worker stdin is not writable'));
    }
    if (w.idleTimer) clearTimeout(w.idleTimer);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        fn();
      };
      const onAbort = () => {
        finish(() => {
          if (w.pending === waiter) w.pending = undefined;
          if (this.active === w) this.stop();
          reject(new LocalWorkerError('aborted', 'aborted'));
        });
      };
      const timer = setTimeout(() => {
        finish(() => {
          if (w.pending === waiter) w.pending = undefined;
          if (this.active === w) this.stop();
          reject(new LocalWorkerError('timeout', `timed out after ${timeoutMs}ms`));
        });
      }, timeoutMs);
      timer.unref();
      signal?.addEventListener('abort', onAbort, { once: true });

      const waiter: PendingWaiter = {
        expectedId,
        resolve: (msg) => finish(() => resolve(msg)),
        reject: (err) => finish(() => reject(err)),
      };
      w.pending = waiter;
      try {
        w.child!.stdin!.write(`${JSON.stringify(payload)}\n`);
      } catch (err) {
        finish(() => {
          if (w.pending === waiter) w.pending = undefined;
          if (this.active === w) this.stop();
          reject(new LocalWorkerError(failCode, err instanceof Error ? err.message : String(err)));
        });
      }
    });
  }

  stop(): void {
    const w = this.active;
    if (!w) return;
    this.active = undefined;
    w.closed = true;
    w.ready = false;
    if (w.idleTimer) clearTimeout(w.idleTimer);
    if (w.pending) {
      const p = w.pending;
      w.pending = undefined;
      p.reject(new LocalWorkerError('aborted', 'worker stopped'));
    }
    try {
      if (w.child?.stdin?.writable) {
        w.child.stdin.write('{"op":"quit"}\n');
        w.child.stdin.end();
      }
    } catch {
      /* already closed */
    }
    w.abort.abort();
  }
}

/** Resident stdio JSON-lines worker for Apple Silicon Metal GPU (`mlx-audio` Qwen3-TTS 0.6B). */
export class MlxTtsWorker extends QwenTtsWorkerBase {
  constructor(run: (opts: SpawnOptions) => Promise<SpawnResult>, idleMs = WORKER_IDLE_MS) {
    super(run, MLX_TTS_WORKER_SCRIPT, 'mlx', idleMs);
  }
}

/** Resident stdio JSON-lines worker for NVIDIA CUDA GPU (`qwen-tts` PyTorch Qwen3-TTS 0.6B). */
export class CudaTtsWorker extends QwenTtsWorkerBase {
  constructor(run: (opts: SpawnOptions) => Promise<SpawnResult>, idleMs = WORKER_IDLE_MS) {
    super(run, CUDA_TTS_WORKER_SCRIPT, 'cuda', idleMs);
  }
}
