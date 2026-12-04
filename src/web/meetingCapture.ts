// Live browser / Electron audio + optional screen-frame capture for local meeting notes.

import { MEETING_LIMITS, type MeetingAudioMode, type MeetingStream } from '../shared/types';
import { api } from './api';
import { downsampleMono, PauseCutter, type CutPiece } from './meetingCutter';
import { isAppWindow } from './update';
import { encodeWav, toBase64, WHISPER_RATE } from './voice';

export interface CaptureOptions {
  convId: string;
  /** Initial elapsed offset when resuming a paused meeting. */
  initialElapsedMs: number;
  /** Capture the user's microphone (`me` stream). Can be turned off when watching a video/YouTube. */
  mic: boolean;
  /** Capture meeting/tab/system audio (`them` stream). */
  systemAudio: boolean;
  /** Keep the shared screen/tab video track to snap visual frames (e.g. slides or YouTube) into chat. */
  captureScreen: boolean;
  onLevels: (levels: { me: number; them: number }) => void;
  onWarning: (warning: CaptureWarning | null) => void;
  onError: (message: string) => void;
  onVideoEnded?: () => void;
  onEndedBySystem: () => void;
}

/** `system-audio-ended`: the user stopped sharing mid-meeting; the microphone records on alone. */
export type CaptureWarning = 'system-audio-denied' | 'system-audio-ended' | 'them-silent' | 'queue-dropped';

export type CaptureErrorCode = 'no-source' | 'no-audio-context' | 'no-audio-track' | 'system-audio-denied';

/** Typed error thrown by `MeetingCaptureSession` so the UI renders a localized message. */
export class MeetingCaptureError extends Error {
  constructor(
    readonly code: CaptureErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MeetingCaptureError';
  }
}

export interface DetectedCaptureEnvironment {
  mode: MeetingAudioMode;
  canCaptureSystemAudio: boolean;
  canCaptureScreen: boolean;
  isDesktopApp: boolean;
  isBrowserTabShare: boolean;
}

/** Detects whether this environment supports desktop loopback, browser tab share, or mic-only. */
export function detectCaptureEnvironment(): DetectedCaptureEnvironment {
  if (typeof navigator === 'undefined') {
    return { mode: 'mic-only', canCaptureSystemAudio: false, canCaptureScreen: false, isDesktopApp: false, isBrowserTabShare: false };
  }
  const desktop = isAppWindow(navigator.userAgent);
  const hasDisplayMedia = typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  const ua = navigator.userAgent;
  const isChromium = /Chrome|Chromium|Edg\//.test(ua) && !/OPR\//.test(ua);
  const isMobile = /iPhone|iPad|iPod|Android/i.test(ua);
  if (desktop && hasDisplayMedia && !/Linux/i.test(ua)) {
    return { mode: 'dual', canCaptureSystemAudio: true, canCaptureScreen: true, isDesktopApp: true, isBrowserTabShare: false };
  }
  if (!desktop && !isMobile && isChromium && hasDisplayMedia) {
    return { mode: 'tab', canCaptureSystemAudio: true, canCaptureScreen: true, isDesktopApp: false, isBrowserTabShare: true };
  }
  return {
    mode: 'mic-only',
    canCaptureSystemAudio: false,
    canCaptureScreen: desktop && hasDisplayMedia,
    isDesktopApp: desktop,
    isBrowserTabShare: false,
  };
}

/**
 * What to tell the user when no system audio arrived: in the desktop app on macOS, the System Audio
 * Recording permission Core Audio taps need (an audio track that ended at once is how macOS refuses it);
 * in the desktop app elsewhere (Windows), nothing to allow; in a browser, also the picker's Share audio box.
 */
export function systemAudioDeniedHint(userAgent: string): 'mac-app' | 'app' | 'browser' {
  if (!isAppWindow(userAgent)) return 'browser';
  return /Macintosh|Mac OS X/.test(userAgent) ? 'mac-app' : 'app';
}

/**
 * What a failed start means for the user (`getDisplayMedia`'s and `getUserMedia`'s errors are Chromium's
 * own English): `cancelled` when they closed the picker (a browser's picker, or the desktop app's, which
 * answers with no source: Chromium's "Invalid capture constraints"), nothing to report; `picker-timeout`
 * when macOS's own picker was not answered in time (Chromium gives a capture 10 s to start, the picker's
 * wait included); `system-denied` when the system refused the screen (macOS's Screen & System Audio
 * Recording); one of the session's own codes; else `unknown`, told with the error's own message.
 */
export function captureFailure(err: unknown): CaptureErrorCode | 'cancelled' | 'picker-timeout' | 'system-denied' | 'unknown' {
  if (err instanceof MeetingCaptureError) return err.code;
  const name = (err as { name?: unknown } | null)?.name;
  const message = String((err as { message?: unknown } | null)?.message ?? '');
  if (name === 'AbortError') return /timeout starting video source/i.test(message) ? 'picker-timeout' : 'cancelled';
  if (name === 'NotAllowedError') return /by system/i.test(message) ? 'system-denied' : 'cancelled';
  return 'unknown';
}

const PCM_WORKLET_NAME = 'relay-meeting-pcm';
const PCM_WORKLET_SOURCE = `
class RelayMeetingPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(4096);
    this.offset = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) return true;
    let src = 0;
    while (src < channel.length) {
      const space = this.buf.length - this.offset;
      const take = Math.min(space, channel.length - src);
      this.buf.set(channel.subarray(src, src + take), this.offset);
      this.offset += take;
      src += take;
      if (this.offset === this.buf.length) {
        const out = this.buf;
        this.port.postMessage(out, [out.buffer]);
        this.buf = new Float32Array(4096);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('${PCM_WORKLET_NAME}', RelayMeetingPcmProcessor);
`;

interface StreamPipeline {
  stream: MeetingStream;
  media: MediaStream;
  cutter: PauseCutter;
  node: AudioWorkletNode | ScriptProcessorNode;
  mute: GainNode;
  source: MediaStreamAudioSourceNode;
  queue: CutPiece[];
  sending: boolean;
}

/**
 * Captures up to two audio streams (`me` microphone and `them` meeting/tab/YouTube audio) plus an
 * optional live video track for on-demand frame snapshots. Cuts speech at pauses, encodes 16 kHz
 * mono WAV pieces, sends them in order to `/api/conversations/:id/meeting/audio`, and renews the
 * server lease periodically.
 */
export class MeetingCaptureSession {
  private ctx?: AudioContext;
  private workletLoaded = false;
  private pipelines: StreamPipeline[] = [];
  private displayStream?: MediaStream;
  private previewVideo?: HTMLVideoElement;
  private leaseTimer?: number;
  private levelTimer?: number;
  private wakeLock?: WakeLockSentinel;
  private onVisibility?: () => void;
  private startedAt = 0;
  private baseElapsedMs = 0;
  private stopped = false;
  private levels = { me: 0, them: 0 };
  private meSpokeAt = 0;
  private themHeardEver = false;
  private speechSinceLease = false;
  private silentWarned = false;

  constructor(private readonly opts: CaptureOptions) {
    this.baseElapsedMs = opts.initialElapsedMs;
  }

  get hasVideoFrame(): boolean {
    return Boolean(this.previewVideo && this.previewVideo.readyState >= 2 && this.previewVideo.videoWidth > 0);
  }

  elapsedMs(): number {
    if (!this.startedAt) return this.baseElapsedMs;
    return this.baseElapsedMs + (Date.now() - this.startedAt);
  }

  async start(): Promise<{ audioMode: MeetingAudioMode; hasScreen: boolean }> {
    if (!this.opts.mic && !this.opts.systemAudio) {
      throw new MeetingCaptureError('no-source', 'Select at least one audio source (microphone or meeting/tab audio).');
    }
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      throw new MeetingCaptureError('no-audio-context', 'AudioContext is not supported in this browser.');
    }
    this.ctx = new AudioCtx();
    // Unlock the AudioContext synchronously inside the tap/click gesture before any await: on iOS Safari,
    // calling resume() only after getUserMedia() / addModule() leaves the context suspended with silent input.
    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => undefined);
    }
    let gotMic = false;
    let gotThem = false;
    let hasScreen = false;
    let systemAudioDenied = false;
    let micStream: MediaStream | undefined;

    try {
      // Capture meeting / tab / YouTube audio (and optional video frames) first while user gesture is fresh.
      if (this.opts.systemAudio || this.opts.captureScreen) {
        // `systemAudio` / `windowAudio` ask a Chromium browser's own picker to offer the system's audio
        // when a screen or window (not a tab) is shared. The desktop app's handler (desktop/src/main.ts)
        // answers by itself: the system's audio (loopback) with whatever screen or window is picked.
        const displayOpts: DisplayMediaStreamOptions & {
          systemAudio?: 'include' | 'exclude';
          windowAudio?: 'system' | 'window' | 'exclude';
        } = {
          video: true,
          audio: this.opts.systemAudio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false,
          ...(this.opts.systemAudio ? { systemAudio: 'include', windowAudio: 'system' } : {}),
        };
        const display = await navigator.mediaDevices.getDisplayMedia(displayOpts);
        this.displayStream = display;
        const audioTracks = display.getAudioTracks();
        const videoTracks = display.getVideoTracks();

        if (this.opts.captureScreen && videoTracks.length) {
          hasScreen = true;
          const video = document.createElement('video');
          video.muted = true;
          video.playsInline = true;
          video.srcObject = new MediaStream(videoTracks);
          await video.play().catch(() => undefined);
          this.previewVideo = video;
          videoTracks[0]!.addEventListener('ended', () => {
            if (!this.stopped) {
              if (this.previewVideo) {
                this.previewVideo.srcObject = null;
                this.previewVideo = undefined;
              }
              this.opts.onVideoEnded?.();
            }
          });
        } else if (this.opts.systemAudio) {
          // Keep video tracks alive (only disabled) while system audio is active: stopping the video
          // track tears down Chromium/Electron's getDisplayMedia session and kills loopback audio.
          for (const t of videoTracks) t.enabled = false;
        } else {
          for (const t of videoTracks) t.stop();
        }

        if (this.opts.systemAudio) {
          const track = audioTracks[0];
          if (!track || track.readyState === 'ended') {
            // macOS System Audio Recording denied or user unchecked "Share audio" in Chrome picker.
            // Stop hidden video tracks if screen capture was not requested so the OS sharing indicator clears.
            systemAudioDenied = true;
            if (!this.opts.captureScreen) {
              display.getTracks().forEach((t) => t.stop());
              this.displayStream = undefined;
            }
            // Only emit a non-fatal warning when continuing with mic fallback; otherwise the fatal error below reports it once.
            if (this.opts.mic) this.opts.onWarning('system-audio-denied');
          } else {
            gotThem = true;
            await this.ensureWorklet(this.ctx);
            const themStream = new MediaStream([track]);
            this.attachStream('them', themStream);
            track.addEventListener('ended', () => {
              if (this.stopped) return;
              if (!this.opts.mic) {
                // System/tab-only capture has no remaining audio stream once the user stops sharing.
                // What was said up to then still goes (a paused meeting takes the audio in flight).
                void this.stop({ flush: true });
                this.opts.onEndedBySystem();
              } else {
                if (!this.opts.captureScreen && this.displayStream) {
                  this.displayStream.getTracks().forEach((t) => t.stop());
                  this.displayStream = undefined;
                }
                this.levels.them = 0;
                this.opts.onWarning('system-audio-ended');
              }
            });
          }
        } else {
          for (const t of audioTracks) t.stop();
        }
      }

      if (this.opts.mic) {
        micStream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        gotMic = true;
        await this.ensureWorklet(this.ctx);
        this.attachStream('me', micStream);
      }

      // iOS Safari may transition the AudioContext to 'suspended' or 'interrupted' during the mic prompt.
      if (this.ctx.state !== 'running') {
        await this.ctx.resume().catch(() => undefined);
      }
      this.ctx.onstatechange = () => {
        if (!this.stopped && this.ctx && this.ctx.state !== 'running') {
          void this.ctx.resume().catch(() => undefined);
        }
      };
    } catch (err) {
      this.opts.onWarning(null);
      this.cleanup();
      // A microphone granted but not yet in a pipeline (its source could not be made) is stopped too.
      micStream?.getTracks().forEach((t) => t.stop());
      throw err;
    }

    if (!gotMic && !gotThem) {
      this.opts.onWarning(null);
      this.cleanup();
      throw new MeetingCaptureError(
        systemAudioDenied ? 'system-audio-denied' : 'no-audio-track',
        'No audio track could be captured. Check microphone or system audio permissions.',
      );
    }

    this.startedAt = Date.now();
    void this.acquireWakeLock();
    if (typeof document !== 'undefined') {
      this.onVisibility = () => {
        if (this.stopped || document.visibilityState !== 'visible') return;
        if (this.ctx && this.ctx.state !== 'running') void this.ctx.resume().catch(() => undefined);
        void this.acquireWakeLock();
      };
      document.addEventListener('visibilitychange', this.onVisibility);
    }
    this.leaseTimer = window.setInterval(() => void this.tickLease(), MEETING_LIMITS.leaseRenewMs);
    this.levelTimer = window.setInterval(() => {
      this.opts.onLevels({ ...this.levels });
      // Warn once if "me" has spoken for > 60s while "them" never produced sound.
      if (!this.silentWarned && gotMic && gotThem && !this.themHeardEver && this.meSpokeAt > 0 && Date.now() - this.meSpokeAt > 60_000) {
        this.silentWarned = true;
        this.opts.onWarning('them-silent');
      }
    }, 180);

    const env = detectCaptureEnvironment();
    const audioMode: MeetingAudioMode = gotMic && gotThem ? (env.isBrowserTabShare ? 'tab' : 'dual') : gotThem ? 'system-only' : 'mic-only';
    return { audioMode, hasScreen };
  }

  /** Snaps the current shared screen/YouTube/slide frame as a JPEG File for attaching to a chat message. */
  async captureFrameFile(): Promise<File | null> {
    const video = this.previewVideo;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
    const maxW = 1280;
    const scale = Math.min(1, maxW / video.videoWidth);
    const w = Math.max(1, Math.round(video.videoWidth * scale));
    const h = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return null;
    ctx2d.drawImage(video, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob) return null;
    const sec = Math.floor(this.elapsedMs() / 1000);
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    return new File([blob], `screen-${mm}-${ss}.jpg`, { type: 'image/jpeg' });
  }

  /** Stops all media tracks, optionally flushing remaining speech, and returns final elapsed ms. */
  async stop(options: { flush?: boolean } = {}): Promise<number> {
    const flush = options.flush !== false;
    const finalMs = this.elapsedMs();
    this.stopped = true;
    if (flush) {
      for (const p of this.pipelines) {
        const piece = p.cutter.flush(finalMs);
        if (piece) this.enqueuePiece(p, piece);
      }
    } else {
      for (const p of this.pipelines) {
        p.queue.length = 0;
      }
    }
    this.cleanup();
    if (!flush) return finalMs;
    // Wait briefly for in-flight pieces to land before returning.
    await Promise.race([
      Promise.allSettled(
        this.pipelines.map(
          (p) =>
            new Promise<void>((resolve) => {
              const check = () => (!p.sending && !p.queue.length ? resolve() : setTimeout(check, 80));
              check();
            }),
        ),
      ),
      new Promise((r) => setTimeout(r, 4_000)),
    ]);
    return finalMs;
  }

  private async ensureWorklet(ctx: AudioContext): Promise<void> {
    if (this.workletLoaded || !ctx.audioWorklet) return;
    const url = URL.createObjectURL(new Blob([PCM_WORKLET_SOURCE], { type: 'application/javascript' }));
    try {
      await ctx.audioWorklet.addModule(url);
      this.workletLoaded = true;
    } catch {
      // Fall back to ScriptProcessorNode in attachStream() if AudioWorklet cannot load from a blob URL.
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private attachStream(stream: MeetingStream, media: MediaStream): void {
    const ctx = this.ctx!;
    const source = ctx.createMediaStreamSource(media);
    const cutter = new PauseCutter({ sampleRate: WHISPER_RATE });
    // Connect through a zero-gain node so audio is processed without echoing back to speakers.
    const mute = ctx.createGain();
    mute.gain.value = 0;

    const handleChunk = (input: Float32Array, pipeline: StreamPipeline) => {
      if (this.stopped) return;
      const down = downsampleMono(input, ctx.sampleRate, WHISPER_RATE);
      const nowMs = this.elapsedMs();
      const { rms, speaking, piece } = cutter.push(down, nowMs);
      this.levels[stream] = Math.min(1, rms * 8);
      if (speaking) {
        this.speechSinceLease = true;
        if (stream === 'me' && !this.meSpokeAt) this.meSpokeAt = Date.now();
        if (stream === 'them') this.themHeardEver = true;
      }
      if (piece) this.enqueuePiece(pipeline, piece);
    };

    let node: AudioWorkletNode | ScriptProcessorNode;
    if (this.workletLoaded && typeof AudioWorkletNode !== 'undefined') {
      const worklet = new AudioWorkletNode(ctx, PCM_WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
      });
      node = worklet;
      const pipeline: StreamPipeline = { stream, media, cutter, node, mute, source, queue: [], sending: false };
      this.pipelines.push(pipeline);
      worklet.port.onmessage = (ev: MessageEvent<Float32Array>) => {
        if (ev.data instanceof Float32Array) handleChunk(ev.data, pipeline);
      };
    } else {
      // Fallback only when AudioWorklet is unavailable in older environments.
      const legacy = ctx.createScriptProcessor(4096, 1, 1);
      node = legacy;
      const pipeline: StreamPipeline = { stream, media, cutter, node, mute, source, queue: [], sending: false };
      this.pipelines.push(pipeline);
      legacy.onaudioprocess = (ev) => handleChunk(ev.inputBuffer.getChannelData(0), pipeline);
    }

    source.connect(node);
    node.connect(mute);
    mute.connect(ctx.destination);
  }

  private enqueuePiece(p: StreamPipeline, piece: CutPiece): void {
    if (p.queue.length >= MEETING_LIMITS.maxQueue) {
      const dropped = p.queue.shift()!;
      this.opts.onWarning('queue-dropped');
      void api.meetingGap(this.opts.convId, { stream: p.stream, startMs: dropped.startMs, endMs: dropped.endMs }).catch(() => undefined);
    }
    p.queue.push(piece);
    if (!p.sending) void this.drainQueue(p);
  }

  private async drainQueue(p: StreamPipeline): Promise<void> {
    p.sending = true;
    try {
      while (p.queue.length) {
        const next = p.queue.shift()!;
        const wav = toBase64(encodeWav(next.samples));
        try {
          await api.meetingAudio(this.opts.convId, {
            stream: p.stream,
            audio: wav,
            startMs: next.startMs,
            endMs: next.endMs,
          });
        } catch (err) {
          if (!this.stopped) this.opts.onError((err as Error).message);
        }
      }
    } finally {
      p.sending = false;
    }
  }

  private async tickLease(): Promise<void> {
    if (this.stopped) return;
    const speechActive = this.speechSinceLease;
    this.speechSinceLease = false;
    try {
      const { meeting } = await api.renewMeetingLease(this.opts.convId, { elapsedMs: this.elapsedMs(), speechActive });
      if (meeting.status !== 'recording') {
        this.stopped = true;
        this.cleanup();
        this.opts.onEndedBySystem();
      }
    } catch {
      /* transient network error; server lease expiry handles permanent loss */
    }
  }

  private async acquireWakeLock(): Promise<void> {
    if (this.stopped || this.wakeLock) return;
    const wl = typeof navigator !== 'undefined' ? navigator.wakeLock : undefined;
    if (!wl?.request) return;
    try {
      const sentinel = await wl.request('screen');
      if (this.stopped || this.wakeLock) {
        void sentinel.release().catch(() => undefined);
        return;
      }
      this.wakeLock = sentinel;
      sentinel.addEventListener(
        'release',
        () => {
          if (this.wakeLock === sentinel) this.wakeLock = undefined;
        },
        { once: true },
      );
    } catch {
      /* Unsupported, non-HTTPS context, or OS declined the wake lock — non-fatal. */
    }
  }

  private cleanup(): void {
    if (this.onVisibility && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility);
      this.onVisibility = undefined;
    }
    if (this.wakeLock) {
      const wl = this.wakeLock;
      this.wakeLock = undefined;
      void wl.release().catch(() => undefined);
    }
    if (this.leaseTimer !== undefined) {
      clearInterval(this.leaseTimer);
      this.leaseTimer = undefined;
    }
    if (this.levelTimer !== undefined) {
      clearInterval(this.levelTimer);
      this.levelTimer = undefined;
    }
    for (const p of this.pipelines) {
      try {
        if ('port' in p.node) p.node.port.onmessage = null;
        else p.node.onaudioprocess = null;
        p.node.disconnect();
        p.mute.disconnect();
        p.source.disconnect();
      } catch {
        /* ignore */
      }
      p.media.getTracks().forEach((t) => t.stop());
    }
    if (this.displayStream) {
      this.displayStream.getTracks().forEach((t) => t.stop());
      this.displayStream = undefined;
    }
    if (this.previewVideo) {
      this.previewVideo.srcObject = null;
      this.previewVideo = undefined;
    }
    if (this.ctx) {
      this.ctx.onstatechange = null;
      void this.ctx.close().catch(() => undefined);
      this.ctx = undefined;
    }
    this.levels = { me: 0, them: 0 };
    this.opts.onLevels({ me: 0, them: 0 });
  }
}
