import {
  assignSpeakerVoice,
  detectTextLang,
  extractMessageSpeech,
  formatSpeakerIntro,
  markdownToSpoken,
  splitIntoSpeechChunks,
  ttsChunkLimits,
  ttsMayAutoPlay,
  ttsMayStreamPlay,
  ttsPlaybackOnCapture,
  type SpeakableMessage,
} from '../shared/speechScript';
import { TTS_RATES, type Lang, type TtsEngineMode, type TtsSpeechDepth, type TtsStatus } from '../shared/types';
import { api } from './api';

/*
 * Global voice-output (TTS) playback manager.
 *
 * Drives all three phases through one queue & snapshot (`useSyncExternalStore`):
 *   - `browser`: Web Speech API (`window.speechSynthesis`) with deterministic per-member voice/pitch assignment
 *   - `cloud` / `local`: `POST /api/tts/speak` chunk-by-chunk with next-chunk prefetching and `HTMLAudioElement` playback
 *   - Optional subtle Web Audio speaker-transition cue when switching members
 *   - Media Session API controls (headphones / OS lock screen)
 *   - Automatic pause when voice input or meeting recording starts (`ttsPlaybackOnCapture`)
 */

export interface TtsQueueItem {
  id: string;
  /** Target ID for UI highlighting & toggle matching (e.g. chat message id, `lead-ask:<id>`, `digest:<convId>`). */
  sourceId: string;
  conversationId?: string;
  conversationTitle?: string;
  messageId?: string;
  speakerKey: string;
  speakerName: string;
  provider?: string;
  kind: 'answer' | 'action' | 'digest' | 'briefing';
  text: string;
  chunks: string[];
  lang: Lang;
  roster: readonly string[];
  /** Optional replay metadata so toggling Focus/Full depth can rebuild chunks cleanly. */
  sourceMessage?: SpeakableMessage;
  /** True when the utterance already begins with `formatSpeakerIntro()`. */
  hasSpeakerIntro?: boolean;
  /** True while the underlying agent reply is still streaming more sentences into `chunks`. */
  streaming?: boolean;
}

export type TtsPlaybackState = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export interface TtsPlayerSnapshot {
  state: TtsPlaybackState;
  mode: TtsEngineMode;
  depth: TtsSpeechDepth;
  rate: number;
  autoRead: boolean;
  streamRead: boolean;
  distinctVoices: boolean;
  speakerCue: boolean;
  current?: {
    id: string;
    sourceId: string;
    conversationId?: string;
    conversationTitle?: string;
    messageId?: string;
    speakerKey: string;
    speakerName: string;
    provider?: string;
    kind: TtsQueueItem['kind'];
    chunkIndex: number;
    chunkCount: number;
    previewText: string;
    hasSourceMessage: boolean;
    streaming?: boolean;
  };
  queueLength: number;
  historyLength: number;
  error?: string;
}

const PREFS_KEY = 'relay:tts-prefs';

interface StoredTtsPrefs {
  mode: TtsEngineMode;
  depth: TtsSpeechDepth;
  rate: number;
  autoRead: boolean;
  streamRead: boolean;
  distinctVoices: boolean;
  speakerCue: boolean;
}

const DEFAULT_PREFS: StoredTtsPrefs = {
  mode: 'browser',
  depth: 'focus',
  rate: 1,
  autoRead: false,
  streamRead: false,
  distinctVoices: true,
  speakerCue: true,
};

function readStoredPrefs(): StoredTtsPrefs {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return { ...DEFAULT_PREFS };
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const p = JSON.parse(raw) as Partial<StoredTtsPrefs>;
    return {
      mode: p.mode === 'browser' || p.mode === 'cloud' || p.mode === 'local' ? p.mode : DEFAULT_PREFS.mode,
      depth: p.depth === 'focus' || p.depth === 'full' ? p.depth : DEFAULT_PREFS.depth,
      rate: typeof p.rate === 'number' && Number.isFinite(p.rate) && p.rate >= 0.5 && p.rate <= 2 ? p.rate : DEFAULT_PREFS.rate,
      autoRead: Boolean(p.autoRead),
      streamRead: Boolean(p.streamRead),
      distinctVoices: p.distinctVoices === undefined ? true : Boolean(p.distinctVoices),
      speakerCue: p.speakerCue === undefined ? true : Boolean(p.speakerCue),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function writeStoredPrefs(prefs: StoredTtsPrefs): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    }
  } catch {
    /* private window */
  }
}

/** Plays a soft two-tone Web Audio chime when switching speakers in a multi-member queue. */
function playSpeakerTransitionChime(): void {
  try {
    if (typeof window === 'undefined') return;
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    const now = ctx.currentTime;
    const tones = [
      { freq: 523.25, at: 0, dur: 0.07 },
      { freq: 659.25, at: 0.06, dur: 0.09 },
    ];
    for (const tone of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(tone.freq, now + tone.at);
      gain.gain.setValueAtTime(0.0001, now + tone.at);
      gain.gain.exponentialRampToValueAtTime(0.045, now + tone.at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.at + tone.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + tone.at);
      osc.stop(now + tone.at + tone.dur + 0.02);
    }
    setTimeout(() => void ctx.close().catch(() => undefined), 350);
  } catch {
    /* audio context blocked or unavailable */
  }
}

/**
 * Valid 16-sample silent 8-bit mono 8 kHz PCM WAV (2 ms of digital silence).
 * Playing this synchronously inside a user tap blesses an `HTMLAudioElement` on iOS Safari / WebKit
 * so subsequent async `POST /api/tts/speak` responses and multi-chunk transitions do not throw `NotAllowedError`.
 */
const SILENT_WAV_DATA_URI = 'data:audio/wav;base64,UklGRjQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YRAAAACAgICAgICAgICAgICAgICA';

/**
 * Blesses an `HTMLAudioElement` synchronously inside a user tap/click gesture using a silent WAV data URI.
 * Callers may pass `stillPriming` to prevent the async unlock completion from pausing real audio that already took over.
 */
export function primeAudioElement(audio: HTMLAudioElement, stillPriming: () => boolean = () => audio.src === SILENT_WAV_DATA_URI): void {
  audio.onended = null;
  audio.onerror = null;
  audio.muted = true;
  audio.src = SILENT_WAV_DATA_URI;
  try {
    const p = audio.play();
    if (p && typeof p.then === 'function') {
      void p
        .then(() => {
          if (stillPriming()) {
            audio.pause();
            audio.muted = false;
          }
        })
        .catch(() => {
          if (stillPriming()) {
            audio.muted = false;
          }
        });
    }
  } catch {
    if (stillPriming()) {
      audio.muted = false;
    }
  }
}

/** Detects browser autoplay-restriction rejections (`NotAllowedError`) from `HTMLAudioElement.play()`. */
export function isAutoplayBlockedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name ?? '') : '';
  if (name === 'NotAllowedError') return true;
  const msg = 'message' in err ? String((err as { message?: unknown }).message ?? '') : '';
  return /not allowed by the user agent|didn't interact with the document|play\(\) failed because/i.test(msg);
}

/** Deterministic pitch nudge when browser speechSynthesis has only one voice for a language. */
const BROWSER_PITCH_POOL = [1.0, 0.92, 1.08, 0.86, 1.14, 0.96] as const;

export function pickBrowserVoice(
  voices: readonly SpeechSynthesisVoice[],
  lang: Lang,
  speakerKey: string,
  roster: readonly string[],
  distinct: boolean,
): { voice?: SpeechSynthesisVoice; pitch: number } {
  if (voices.length === 0) {
    return { pitch: assignSpeakerVoice(speakerKey, roster, BROWSER_PITCH_POOL, distinct, 1.0) };
  }
  const wantZh = lang === 'zh-TW';
  const primary = voices.filter((v) => (wantZh ? /^zh[-_](tw|hant|hk)/i.test(v.lang) : /^en[-_](us|gb|au|ca)/i.test(v.lang)));
  const secondary = primary.length > 0 ? primary : voices.filter((v) => (wantZh ? /^zh/i.test(v.lang) : /^en/i.test(v.lang)));
  const pool = secondary.length > 0 ? secondary : voices;
  const voice = assignSpeakerVoice(speakerKey, roster, pool, distinct, pool[0]);
  // If only one matching voice exists, add a subtle pitch difference so members still sound distinct.
  const pitch = pool.length <= 1 ? assignSpeakerVoice(speakerKey, roster, BROWSER_PITCH_POOL, distinct, 1.0) : 1.0;
  return { voice, pitch };
}

export class TtsPlayer {
  private prefs: StoredTtsPrefs = readStoredPrefs();
  private state: TtsPlaybackState = 'idle';
  private currentItem?: TtsQueueItem;
  private chunkIndex = 0;
  private queue: TtsQueueItem[] = [];
  private history: TtsQueueItem[] = [];
  private error?: string;
  private lastSpeakerKey?: string;
  private captureSources = new Set<string>();

  private runToken = 0;
  private abort?: AbortController;
  private prefetchAbort?: AbortController;
  private audioEl?: HTMLAudioElement;
  private audioSynthesizedRate = 1;
  private activeObjectUrl?: string;
  private prefetch = new Map<string, Promise<{ blob: Blob; synthesizedRate?: number }>>();
  private serverVoiceKey = '';
  private listeners = new Set<() => void>();
  private snapshot: TtsPlayerSnapshot;
  private keepAliveTimer?: ReturnType<typeof setInterval>;
  private waitingForStream = false;
  private streamWaitTimer?: ReturnType<typeof setTimeout>;
  private dismissedStreamIds = new Set<string>();

  constructor() {
    this.snapshot = this.buildSnapshot();
  }

  /** Lazily creates and reuses one persistent `HTMLAudioElement` so iOS Safari gesture blessing survives across chunks. */
  private ensureAudioElement(): HTMLAudioElement | undefined {
    if (this.audioEl) return this.audioEl;
    if (typeof Audio === 'undefined') return undefined;
    const audio = new Audio();
    audio.preload = 'auto';
    (audio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
    audio.setAttribute?.('playsinline', '');
    this.audioEl = audio;
    return audio;
  }

  /**
   * Primes the shared `HTMLAudioElement` synchronously inside a user gesture (click/tap) so later async
   * server TTS responses (and Spoken briefing generation) are permitted to play on iOS Safari / WebKit.
   */
  unlockAudio(): void {
    if (this.prefs.mode === 'browser') return;
    if (this.state === 'playing' || this.state === 'paused') return;
    if (this.state === 'loading' && this.activeObjectUrl) return;
    // Clear any preserved blob URL from a prior NotAllowedError so a new user action (e.g. Spoken briefing)
    // can prime the shared audio element synchronously inside the tap gesture.
    if (this.state === 'error' && this.activeObjectUrl) {
      this.revokeObjectUrl();
    }
    const audio = this.ensureAudioElement();
    if (!audio) return;
    primeAudioElement(audio, () => !this.activeObjectUrl && audio.src === SILENT_WAV_DATA_URI);
  }

  private get captureActive(): boolean {
    return this.captureSources.size > 0;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): TtsPlayerSnapshot => this.snapshot;

  /** Syncs settings loaded from GET /api/tts or PUT /api/tts/settings. */
  syncStatus(status: TtsStatus): void {
    const refSig = `${status.local.refVoice.source}:${status.local.refVoice.customBytes ?? 0}:${status.local.refVoice.text}`;
    const cloudSig = `${status.cloud.backend}:${status.cloud.model}:${status.cloud.voice}`;
    const nextVoiceKey = `${status.mode}:${status.local.activeBackend}:${status.local.model}:${status.local.gpuModel}:${refSig}:${cloudSig}:${status.distinctVoices ? 1 : 0}`;
    if (this.serverVoiceKey && this.serverVoiceKey !== nextVoiceKey) {
      this.prefetchAbort?.abort();
      this.prefetchAbort = undefined;
      this.prefetch.clear();
    }
    this.serverVoiceKey = nextVoiceKey;
    this.prefs = {
      mode: status.mode,
      depth: status.speechDepth,
      rate: status.rate,
      autoRead: status.autoRead,
      streamRead: status.streamRead,
      distinctVoices: status.distinctVoices,
      speakerCue: status.speakerCue,
    };
    writeStoredPrefs(this.prefs);
    if (this.audioEl) this.audioEl.playbackRate = Math.max(0.5, Math.min(2, this.prefs.rate / this.audioSynthesizedRate));
    this.emit();
  }

  /** Updates capture state for a named source ('mic' | 'meeting') and pauses active playback per `ttsPlaybackOnCapture`. */
  setCaptureActive(active: boolean, source = 'mic'): void {
    if (active) this.captureSources.add(source);
    else this.captureSources.delete(source);
    const isActive = this.state === 'playing' || this.state === 'loading';
    if (ttsPlaybackOnCapture(isActive, active) === 'pause') {
      this.pause();
    }
  }

  isCaptureActive(): boolean {
    return this.captureActive;
  }

  isSpeakingSource(sourceId: string): boolean {
    return this.currentItem?.sourceId === sourceId && (this.state === 'playing' || this.state === 'loading' || this.state === 'paused');
  }

  private chunkForCurrentMode(text: string, lang: Lang): string[] {
    const { maxChars, firstMaxChars, ramp } = ttsChunkLimits(this.prefs.mode, text, lang);
    return splitIntoSpeechChunks(text, maxChars, firstMaxChars, ramp);
  }

  /** Plays a single chat message (clicking again while active stops it unless `forceRestart` is set). */
  playMessage(
    msg: SpeakableMessage,
    opts: {
      conversationId?: string;
      conversationTitle?: string;
      lang: Lang;
      roster?: readonly string[];
      speakerName?: string;
      leadLabel?: string;
      depth?: TtsSpeechDepth;
      forceRestart?: boolean;
    },
  ): void {
    if (!opts.forceRestart && this.isSpeakingSource(msg.id)) {
      this.stop();
      return;
    }
    const depth = opts.depth ?? this.prefs.depth;
    const utterances = extractMessageSpeech(msg, {
      lang: opts.lang,
      depth,
      speakerName: opts.speakerName,
      leadLabel: opts.leadLabel,
    });
    if (utterances.length === 0) return;
    const roster = opts.roster ?? [];
    const hasIntro = msg.author.kind === 'agent' || Boolean(msg.review);
    const items: TtsQueueItem[] = utterances
      .map((u, idx) => {
        const chunks = this.chunkForCurrentMode(u.text, opts.lang);
        return {
          id: `${u.id}:${Date.now()}`,
          sourceId: msg.id,
          conversationId: opts.conversationId,
          conversationTitle: opts.conversationTitle,
          messageId: msg.id,
          speakerKey: u.speakerKey,
          speakerName: u.speakerName,
          provider: u.provider,
          kind: u.kind,
          text: u.text,
          chunks,
          lang: opts.lang,
          roster,
          sourceMessage: msg,
          hasSpeakerIntro: idx === 0 && hasIntro,
        };
      })
      .filter((i) => i.chunks.length > 0);
    if (items.length === 0) return;
    this.startQueue(items, true);
  }

  /** Plays arbitrary text (Lead Ask answer, Project Ask answer, Side follow-up, Focus Digest, Oral Briefing, or Settings test). */
  playText(opts: {
    sourceId: string;
    text: string;
    speakerKey: string;
    speakerName: string;
    provider?: string;
    lang: Lang;
    kind?: TtsQueueItem['kind'];
    conversationId?: string;
    conversationTitle?: string;
    messageId?: string;
    roster?: readonly string[];
    alreadySpokenProse?: boolean;
    announceSpeaker?: boolean;
  }): void {
    if (this.isSpeakingSource(opts.sourceId)) {
      this.stop();
      return;
    }
    const baseSpoken = opts.alreadySpokenProse ? opts.text.trim() : markdownToSpoken(opts.text, opts.lang);
    if (!baseSpoken) return;
    const kind = opts.kind ?? 'answer';
    const shouldAnnounce = opts.announceSpeaker ?? (!opts.alreadySpokenProse && kind === 'answer');
    const intro = shouldAnnounce ? formatSpeakerIntro({ speakerName: opts.speakerName, provider: opts.provider, lang: opts.lang }) : '';
    const spoken = intro ? `${intro}\n${baseSpoken}` : baseSpoken;
    const chunks = this.chunkForCurrentMode(spoken, opts.lang);
    if (chunks.length === 0) return;
    const item: TtsQueueItem = {
      id: `${opts.sourceId}:${Date.now()}`,
      sourceId: opts.sourceId,
      conversationId: opts.conversationId,
      conversationTitle: opts.conversationTitle,
      messageId: opts.messageId,
      speakerKey: opts.speakerKey,
      speakerName: opts.speakerName,
      provider: opts.provider,
      kind,
      text: spoken,
      chunks,
      lang: opts.lang,
      roster: opts.roster ?? [opts.speakerKey],
      hasSpeakerIntro: Boolean(intro),
    };
    this.startQueue([item], true);
  }

  /** Enqueues a finished agent message when hands-free auto-read is active (`ttsMayAutoPlay`). */
  enqueueAutoRead(
    msg: SpeakableMessage,
    opts: {
      conversationId?: string;
      conversationTitle?: string;
      lang: Lang;
      roster?: readonly string[];
      speakerName?: string;
      leadLabel?: string;
    },
  ): boolean {
    const utterances = extractMessageSpeech(msg, {
      lang: opts.lang,
      depth: this.prefs.depth,
      speakerName: opts.speakerName,
      leadLabel: opts.leadLabel,
    });
    const allowed = ttsMayAutoPlay({
      autoRead: this.prefs.autoRead,
      fromAgent: msg.author.kind === 'agent',
      finished: msg.status === 'done' || msg.status === 'error',
      notPassOnly: utterances.length > 0,
      hasText: utterances.some((u) => u.text.trim().length > 0),
      captureActive: this.captureActive,
    });
    if (!allowed) return false;
    const hasIntro = msg.author.kind === 'agent' || Boolean(msg.review);
    const items: TtsQueueItem[] = utterances
      .map((u, idx) => ({
        id: `${u.id}:${Date.now()}`,
        sourceId: msg.id,
        conversationId: opts.conversationId,
        conversationTitle: opts.conversationTitle,
        messageId: msg.id,
        speakerKey: u.speakerKey,
        speakerName: u.speakerName,
        provider: u.provider,
        kind: u.kind,
        text: u.text,
        chunks: this.chunkForCurrentMode(u.text, opts.lang),
        lang: opts.lang,
        roster: opts.roster ?? [],
        sourceMessage: msg,
        hasSpeakerIntro: idx === 0 && hasIntro,
      }))
      .filter((i) => i.chunks.length > 0);
    if (items.length === 0) return false;
    if (this.state === 'idle' || this.state === 'error') {
      this.startQueue(items);
    } else {
      this.queue.push(...items);
      this.emit();
    }
    return true;
  }

  /** Auto-reads a finished Lead Ask answer when hands-free auto-read is active. */
  enqueueAutoReadText(opts: {
    sourceId: string;
    text: string;
    speakerKey: string;
    speakerName: string;
    provider?: string;
    lang: Lang;
  }): boolean {
    const baseSpoken = markdownToSpoken(opts.text, opts.lang);
    const allowed = ttsMayAutoPlay({
      autoRead: this.prefs.autoRead,
      fromAgent: true,
      finished: true,
      notPassOnly: baseSpoken.length > 0,
      hasText: baseSpoken.length > 0,
      captureActive: this.captureActive,
    });
    if (!allowed) return false;
    const intro = formatSpeakerIntro({ speakerName: opts.speakerName, provider: opts.provider, lang: opts.lang });
    const spoken = intro ? `${intro}\n${baseSpoken}` : baseSpoken;
    const chunks = this.chunkForCurrentMode(spoken, opts.lang);
    if (chunks.length === 0) return false;
    const item: TtsQueueItem = {
      id: `${opts.sourceId}:${Date.now()}`,
      sourceId: opts.sourceId,
      speakerKey: opts.speakerKey,
      speakerName: opts.speakerName,
      provider: opts.provider,
      kind: 'answer',
      text: spoken,
      chunks,
      lang: opts.lang,
      roster: [opts.speakerKey],
      hasSpeakerIntro: Boolean(intro),
    };
    if (this.state === 'idle' || this.state === 'error') this.startQueue([item]);
    else {
      this.queue.push(item);
      this.emit();
    }
    return true;
  }

  /**
   * Streams newly completed spoken sentence(s) for an in-flight agent reply directly into playback
   * without waiting for the full response to finish. Respects `streamRead`, capture exclusion,
   * user dismissal (`stop`/`next`), FIFO multi-member queuing, and eager next-chunk prefetching.
   */
  streamPush(opts: {
    sourceId: string;
    conversationId?: string;
    conversationTitle?: string;
    messageId?: string;
    speakerKey: string;
    speakerName: string;
    provider?: string;
    lang: Lang;
    roster?: readonly string[];
    segments: readonly string[];
    done?: boolean;
    sourceMessage?: SpeakableMessage;
  }): boolean {
    if (this.dismissedStreamIds.has(opts.sourceId)) return false;
    const existing =
      this.currentItem?.sourceId === opts.sourceId && this.currentItem.streaming
        ? this.currentItem
        : this.queue.find((q) => q.sourceId === opts.sourceId && q.streaming);

    const newChunks: string[] = [];
    for (const seg of opts.segments) {
      const clean = seg.trim();
      if (!clean) continue;
      const { maxChars } = ttsChunkLimits(this.prefs.mode, clean, opts.lang);
      newChunks.push(...splitIntoSpeechChunks(clean, maxChars));
    }

    if (existing) {
      if (!this.prefs.streamRead) {
        if (opts.done) {
          existing.streaming = false;
          if (existing === this.currentItem && this.waitingForStream) {
            this.clearStreamWait();
            if (this.state === 'loading' && !this.captureActive) this.advanceAfterItem();
          }
        }
        return false;
      }
      if (newChunks.length > 0) {
        existing.chunks.push(...newChunks);
        existing.text = existing.text ? `${existing.text}\n${newChunks.join('\n')}` : newChunks.join('\n');
      }
      if (opts.sourceMessage) existing.sourceMessage = opts.sourceMessage;
      if (opts.done) existing.streaming = false;

      if (existing === this.currentItem) {
        if (this.waitingForStream && this.state === 'loading' && !this.captureActive) {
          if (existing.chunks[this.chunkIndex]) {
            this.clearStreamWait();
            this.playCurrentChunk();
          } else if (!existing.streaming) {
            this.clearStreamWait();
            this.advanceAfterItem();
          }
          return true;
        }
        if (this.state === 'playing' && this.prefs.mode !== 'browser' && newChunks.length > 0) {
          this.prefetchTarget(existing, this.chunkIndex + 1);
        }
      }
      this.emit();
      return true;
    }

    const allowed = ttsMayStreamPlay({
      streamRead: this.prefs.streamRead,
      fromAgent: true,
      hasText: newChunks.length > 0,
      captureActive: this.captureActive,
    });
    if (!allowed) return false;

    const intro = formatSpeakerIntro({ speakerName: opts.speakerName, provider: opts.provider, lang: opts.lang });
    const chunks = intro ? [intro, ...newChunks] : newChunks;
    const item: TtsQueueItem = {
      id: `${opts.sourceId}:stream:${Date.now()}`,
      sourceId: opts.sourceId,
      conversationId: opts.conversationId,
      conversationTitle: opts.conversationTitle,
      messageId: opts.messageId,
      speakerKey: opts.speakerKey,
      speakerName: opts.speakerName,
      provider: opts.provider,
      kind: 'answer',
      text: chunks.join('\n'),
      chunks,
      lang: opts.lang,
      roster: opts.roster ?? [opts.speakerKey],
      sourceMessage: opts.sourceMessage,
      hasSpeakerIntro: Boolean(intro),
      streaming: !opts.done,
    };

    if (this.state === 'idle' || this.state === 'error') {
      this.startQueue([item]);
    } else {
      this.queue.push(item);
      if (
        this.state === 'playing' &&
        this.prefs.mode !== 'browser' &&
        this.currentItem &&
        !this.currentItem.streaming &&
        !this.currentItem.chunks[this.chunkIndex + 1] &&
        this.queue.length === 1 &&
        item.hasSpeakerIntro
      ) {
        this.prefetchTarget(item, 0);
      }
      this.emit();
    }
    return true;
  }

  private dismissStream(sourceId: string): void {
    this.dismissedStreamIds.add(sourceId);
    if (this.dismissedStreamIds.size > 64) {
      const oldest = this.dismissedStreamIds.values().next().value;
      if (oldest !== undefined) this.dismissedStreamIds.delete(oldest);
    }
  }

  private clearStreamWait(): void {
    this.waitingForStream = false;
    if (this.streamWaitTimer) {
      clearTimeout(this.streamWaitTimer);
      this.streamWaitTimer = undefined;
    }
  }

  private startQueue(items: TtsQueueItem[], userGesture = false): void {
    this.teardownActive(true);
    if (userGesture) this.unlockAudio();
    this.history = [];
    this.queue = items.slice(1);
    this.currentItem = items[0];
    this.chunkIndex = 0;
    this.error = undefined;
    this.lastSpeakerKey = undefined;
    this.playCurrentChunk();
  }

  togglePause(): void {
    if (this.state === 'playing' || this.state === 'loading') this.pause();
    else if (this.state === 'paused') this.resume();
    else if (this.state === 'error' && this.currentItem) {
      if (this.prefs.mode !== 'browser' && this.audioEl && this.activeObjectUrl && this.audioEl.src === this.activeObjectUrl) {
        this.resumeLoadedAudio();
      } else {
        this.unlockAudio();
        this.playCurrentChunk();
      }
    }
  }

  pause(): void {
    if (this.state !== 'playing' && this.state !== 'loading') return;
    this.clearStreamWait();
    if (this.prefs.mode === 'browser' && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.pause();
    }
    if (this.audioEl) {
      this.audioEl.pause();
    }
    if (this.state === 'loading') {
      this.runToken++;
      this.abort?.abort();
      this.prefetchAbort?.abort();
      this.prefetchAbort = undefined;
      this.prefetch.clear();
    } else if (this.prefs.mode !== 'browser') {
      // Invalidate any pending HTMLAudioElement.play() promise from resumeLoadedAudio() so its AbortError cannot unpause.
      this.runToken++;
    }
    this.state = 'paused';
    this.updateMediaSession('paused');
    this.emit();
  }

  resume(): void {
    if (this.state !== 'paused' || !this.currentItem) return;
    if (this.prefs.mode === 'browser' && typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
      this.state = 'playing';
      this.updateMediaSession('playing');
      this.emit();
      return;
    }
    if (this.prefs.mode !== 'browser' && this.audioEl && this.activeObjectUrl && this.audioEl.src === this.activeObjectUrl) {
      this.resumeLoadedAudio();
      return;
    }
    this.unlockAudio();
    this.playCurrentChunk();
  }

  private resumeLoadedAudio(): void {
    const audio = this.audioEl;
    const item = this.currentItem;
    if (!audio || !item || !this.activeObjectUrl || audio.src !== this.activeObjectUrl) {
      this.unlockAudio();
      this.playCurrentChunk();
      return;
    }
    const token = ++this.runToken;
    audio.muted = false;
    this.bindAudioHandlers(audio, item, token);
    this.error = undefined;
    this.state = 'playing';
    this.updateMediaSession('playing');
    this.emit();
    void audio.play().catch(() => {
      if (this.runToken !== token || this.state !== 'playing') return;
      this.playCurrentChunk();
    });
  }

  next(): void {
    if (!this.currentItem) return;
    if (this.currentItem.streaming) {
      this.dismissStream(this.currentItem.sourceId);
      this.currentItem.streaming = false;
    }
    if (this.queue.length === 0) {
      this.stop();
      return;
    }
    this.teardownActive(true);
    this.unlockAudio();
    this.history.push(this.currentItem);
    this.currentItem = this.queue.shift();
    this.chunkIndex = 0;
    this.error = undefined;
    this.playCurrentChunk();
  }

  prev(): void {
    if (!this.currentItem) return;
    if (this.chunkIndex > 0) {
      this.teardownActive(true);
      this.unlockAudio();
      this.chunkIndex = 0;
      this.error = undefined;
      this.playCurrentChunk();
      return;
    }
    const previous = this.history.pop();
    if (!previous) return;
    this.teardownActive(true);
    this.unlockAudio();
    this.queue.unshift(this.currentItem);
    this.currentItem = previous;
    this.chunkIndex = 0;
    this.error = undefined;
    this.playCurrentChunk();
  }

  stop(): void {
    if (this.currentItem?.streaming) this.dismissStream(this.currentItem.sourceId);
    for (const q of this.queue) {
      if (q.streaming) this.dismissStream(q.sourceId);
    }
    this.teardownActive(true);
    this.currentItem = undefined;
    this.queue = [];
    this.history = [];
    this.chunkIndex = 0;
    this.error = undefined;
    this.lastSpeakerKey = undefined;
    this.state = 'idle';
    this.updateMediaSession('none');
    this.emit();
  }

  cycleRate(): number {
    const idx = TTS_RATES.findIndex((r) => Math.abs(r - this.prefs.rate) < 0.05);
    const next = TTS_RATES[(idx + 1) % TTS_RATES.length]!;
    this.setRate(next);
    return next;
  }

  setRate(rate: number): void {
    const clamped = Math.max(0.5, Math.min(2, Math.round(rate * 100) / 100));
    this.prefs = { ...this.prefs, rate: clamped };
    writeStoredPrefs(this.prefs);
    if (this.audioEl) {
      this.audioEl.playbackRate = Math.max(0.5, Math.min(2, clamped / this.audioSynthesizedRate));
    }
    this.emit();
    void api.updateTts({ rate: clamped }).catch(() => undefined);
  }

  toggleDepth(): TtsSpeechDepth {
    const next: TtsSpeechDepth = this.prefs.depth === 'focus' ? 'full' : 'focus';
    this.prefs = { ...this.prefs, depth: next };
    writeStoredPrefs(this.prefs);
    void api.updateTts({ speechDepth: next }).catch(() => undefined);
    // If currently reading a finished message, rebuild its spoken script at the new depth immediately.
    const item = this.currentItem;
    if (item?.sourceMessage && !item.streaming) {
      this.playMessage(item.sourceMessage, {
        conversationId: item.conversationId,
        conversationTitle: item.conversationTitle,
        lang: item.lang,
        roster: item.roster,
        speakerName: item.speakerName,
        depth: next,
        forceRestart: true,
      });
      return next;
    }
    this.emit();
    return next;
  }

  setAutoRead(autoRead: boolean): void {
    this.prefs = { ...this.prefs, autoRead };
    writeStoredPrefs(this.prefs);
    if (autoRead) this.unlockAudio();
    this.emit();
    void api.updateTts({ autoRead }).catch(() => undefined);
  }

  setStreamRead(streamRead: boolean): void {
    this.prefs = { ...this.prefs, streamRead };
    writeStoredPrefs(this.prefs);
    if (streamRead) this.unlockAudio();
    if (!streamRead) {
      if (this.currentItem?.streaming) {
        this.dismissStream(this.currentItem.sourceId);
        this.currentItem.streaming = false;
      }
      for (const q of this.queue) {
        if (q.streaming) {
          this.dismissStream(q.sourceId);
          q.streaming = false;
        }
      }
      if (this.waitingForStream && this.currentItem) {
        this.clearStreamWait();
        if (this.state === 'loading' && !this.captureActive) {
          this.advanceAfterItem();
        } else {
          this.emit();
        }
        void api.updateTts({ streamRead }).catch(() => undefined);
        return;
      }
    }
    this.emit();
    void api.updateTts({ streamRead }).catch(() => undefined);
  }

  /** Clears active playback if its conversation was deleted. */
  onConversationDeleted(convId: string): void {
    if (this.currentItem?.conversationId === convId) {
      this.stop();
    } else if (this.queue.some((q) => q.conversationId === convId)) {
      this.queue = this.queue.filter((q) => q.conversationId !== convId);
      this.emit();
    }
  }

  private playCurrentChunk(): void {
    const item = this.currentItem;
    if (!item) {
      this.stop();
      return;
    }
    const chunk = item.chunks[this.chunkIndex];
    if (!chunk) {
      if (item.streaming) {
        this.waitingForStream = true;
        this.state = 'loading';
        this.error = undefined;
        if (this.streamWaitTimer) clearTimeout(this.streamWaitTimer);
        this.streamWaitTimer = setTimeout(() => {
          if (this.currentItem === item && this.waitingForStream) {
            item.streaming = false;
            this.clearStreamWait();
            this.advanceAfterItem();
          }
        }, 45_000);
        this.emit();
        return;
      }
      this.advanceAfterItem();
      return;
    }

    const token = ++this.runToken;
    const speakerChanged = Boolean(this.lastSpeakerKey && this.lastSpeakerKey !== item.speakerKey);
    const shouldPrefixSpeaker =
      this.chunkIndex === 0 &&
      !item.hasSpeakerIntro &&
      item.kind !== 'digest' &&
      item.kind !== 'briefing' &&
      (speakerChanged || this.queue.length > 0 || this.history.length > 0);
    if (this.chunkIndex === 0 && speakerChanged && this.prefs.speakerCue) {
      playSpeakerTransitionChime();
    }
    this.lastSpeakerKey = item.speakerKey;

    const spokenChunk = shouldPrefixSpeaker
      ? item.lang === 'zh-TW'
        ? `${item.speakerName} 說：${chunk}`
        : `${item.speakerName} says: ${chunk}`
      : chunk;

    this.updateMediaSession('playing');

    if (this.prefs.mode === 'browser') {
      this.playBrowserChunk(item, spokenChunk, token);
    } else {
      void this.playServerChunk(item, spokenChunk, token);
    }
  }

  private playBrowserChunk(item: TtsQueueItem, text: string, token: number): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      this.state = 'error';
      this.error = item.lang === 'zh-TW' ? '這個瀏覽器不支援系統語音朗讀。' : 'This browser does not support built-in speech synthesis.';
      this.emit();
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    const lang = detectTextLang(text, item.lang);
    utter.lang = lang === 'zh-TW' ? 'zh-TW' : 'en-US';
    utter.rate = this.prefs.rate;
    const voices = window.speechSynthesis.getVoices();
    const picked = pickBrowserVoice(voices, lang, item.speakerKey, item.roster, this.prefs.distinctVoices);
    if (picked.voice) utter.voice = picked.voice;
    utter.pitch = picked.pitch;

    utter.onstart = () => {
      if (this.runToken !== token) return;
      this.state = 'playing';
      this.error = undefined;
      this.emit();
    };
    utter.onend = () => {
      if (this.runToken !== token) return;
      this.clearKeepAlive();
      this.chunkIndex++;
      this.playCurrentChunk();
    };
    utter.onerror = (ev) => {
      if (this.runToken !== token) return;
      this.clearKeepAlive();
      if (ev.error === 'canceled' || ev.error === 'interrupted') return;
      this.state = 'error';
      this.error = ev.error || 'speech synthesis error';
      this.emit();
    };

    this.state = 'playing';
    this.error = undefined;
    this.emit();
    window.speechSynthesis.speak(utter);
    // Chrome occasionally pauses speechSynthesis after ~15s on long utterances; gently nudge resume.
    this.clearKeepAlive();
    this.keepAliveTimer = setInterval(() => {
      if (this.state === 'playing' && window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
        window.speechSynthesis.pause();
        window.speechSynthesis.resume();
      }
    }, 12_000);
  }

  private prefetchTarget(targetItem: TtsQueueItem, idx: number): void {
    const chunkText = targetItem.chunks[idx];
    if (!chunkText) return;
    const requestedRate = this.prefs.rate;
    const voiceSig = this.serverVoiceKey || `${this.prefs.mode}:${this.prefs.distinctVoices ? 1 : 0}`;
    const key = `${targetItem.id}:${idx}:${voiceSig}:${requestedRate}`;
    if (this.prefetch.has(key)) return;
    if (!this.prefetchAbort || this.prefetchAbort.signal.aborted) {
      this.prefetchAbort = new AbortController();
    }
    const nextPromise = api
      .speakTts(
        {
          text: chunkText,
          speakerKey: targetItem.speakerKey,
          roster: targetItem.roster.slice(0, 32),
          rate: requestedRate,
          lang: detectTextLang(chunkText, targetItem.lang),
        },
        this.prefetchAbort.signal,
      )
      .catch((err) => {
        this.prefetch.delete(key);
        throw err;
      });
    nextPromise.catch(() => undefined);
    this.prefetch.set(key, nextPromise);
  }

  private async playServerChunk(item: TtsQueueItem, text: string, token: number): Promise<void> {
    this.state = 'loading';
    this.error = undefined;
    this.emit();
    this.abort?.abort();
    const controller = new AbortController();
    this.abort = controller;

    const lang = detectTextLang(text, item.lang);
    const requestedRate = this.prefs.rate;
    const roster = item.roster.slice(0, 32);
    const voiceSig = this.serverVoiceKey || `${this.prefs.mode}:${this.prefs.distinctVoices ? 1 : 0}`;
    const fetchKey = `${item.id}:${this.chunkIndex}:${voiceSig}:${requestedRate}`;
    const existing = this.prefetch.get(fetchKey);
    this.prefetch.delete(fetchKey);

    const scheduleNextPrefetch = () => {
      if (this.runToken !== token || controller.signal.aborted) return;
      if (item.chunks[this.chunkIndex + 1]) {
        this.prefetchTarget(item, this.chunkIndex + 1);
      } else if (!item.streaming && this.queue[0] && this.queue[0].hasSpeakerIntro) {
        this.prefetchTarget(this.queue[0], 0);
      }
    };

    const curPromise = existing
      ? existing.catch(() => {
          if (this.runToken !== token || controller.signal.aborted) {
            return Promise.reject(new DOMException('Aborted', 'AbortError'));
          }
          return api.speakTts(
            {
              text,
              speakerKey: item.speakerKey,
              roster,
              rate: requestedRate,
              lang,
            },
            controller.signal,
          );
        })
      : api.speakTts(
          {
            text,
            speakerKey: item.speakerKey,
            roster,
            rate: requestedRate,
            lang,
          },
          controller.signal,
        );

    // When `existing` is already in-flight/resolved (chunks >= 1), chunk N is already ahead in the
    // server's FIFO queue, so queue chunk N+1 immediately for zero inter-chunk gap. For a cold
    // chunk 0 (`!existing`), wait for chunk 0 to resolve first so chunk 1 can never overtake chunk 0
    // on two HTTP sockets and delay time-to-first-audio.
    if (existing) scheduleNextPrefetch();

    let fetched: { blob: Blob; synthesizedRate?: number };
    try {
      fetched = await curPromise;
    } catch (err) {
      if (this.runToken !== token || controller.signal.aborted) return;
      this.prefetchAbort?.abort();
      this.prefetchAbort = undefined;
      this.prefetch.clear();
      this.state = 'error';
      this.error = err instanceof Error ? err.message : String(err);
      this.emit();
      return;
    }
    if (this.runToken !== token) return;
    if (!existing) scheduleNextPrefetch();

    this.revokeObjectUrl();
    const url = URL.createObjectURL(fetched.blob);
    this.activeObjectUrl = url;
    const audio = this.ensureAudioElement();
    if (!audio) {
      this.revokeObjectUrl();
      this.state = 'error';
      this.error = item.lang === 'zh-TW' ? '這個瀏覽器不支援音訊播放。' : 'This browser does not support audio playback.';
      this.emit();
      return;
    }
    // Detach prior handlers before swapping `src` so WebKit never fires stale events during source change.
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio.muted = false;
    audio.src = url;
    // Server reports the rate baked into `blob` (1 for Qwen3-TTS GPU, `requestedRate` for Kokoro/cloud).
    const synthRate = fetched.synthesizedRate ?? requestedRate;
    this.audioSynthesizedRate = synthRate;
    audio.playbackRate = Math.max(0.5, Math.min(2, this.prefs.rate / synthRate));

    this.bindAudioHandlers(audio, item, token);

    try {
      await audio.play();
      if (this.runToken !== token) return;
      this.state = 'playing';
      this.error = undefined;
      this.emit();
    } catch (err) {
      if (this.runToken !== token) return;
      if (isAutoplayBlockedError(err)) {
        // Keep `activeObjectUrl` loaded on `audio` so tapping Play/Retry resumes immediately inside
        // the user's tap gesture without re-synthesizing from the server.
        this.state = 'error';
        this.error =
          item.lang === 'zh-TW' ? '瀏覽器阻擋了自動播放，請點一下播放繼續。' : 'Browser blocked autoplay — tap Play to continue.';
        this.emit();
        return;
      }
      audio.onended = null;
      audio.onerror = null;
      this.revokeObjectUrl();
      this.state = 'error';
      this.error = err instanceof Error ? err.message : String(err);
      this.emit();
    }
  }

  private bindAudioHandlers(audio: HTMLAudioElement, item: TtsQueueItem, token: number): void {
    audio.onended = () => {
      if (this.runToken !== token) return;
      audio.onended = null;
      audio.onerror = null;
      this.revokeObjectUrl();
      this.chunkIndex++;
      this.playCurrentChunk();
    };
    audio.onerror = () => {
      if (this.runToken !== token) return;
      audio.onended = null;
      audio.onerror = null;
      this.revokeObjectUrl();
      this.state = 'error';
      this.error = item.lang === 'zh-TW' ? '音訊播放失敗。' : 'Audio playback failed.';
      this.emit();
    };
  }

  private advanceAfterItem(): void {
    if (this.currentItem) this.history.push(this.currentItem);
    if (this.queue.length > 0) {
      this.currentItem = this.queue.shift();
      this.chunkIndex = 0;
      this.playCurrentChunk();
    } else {
      this.stop();
    }
  }

  private teardownActive(clearPrefetch: boolean): void {
    this.runToken++;
    this.clearKeepAlive();
    this.clearStreamWait();
    this.abort?.abort();
    this.abort = undefined;
    if (clearPrefetch) {
      this.prefetchAbort?.abort();
      this.prefetchAbort = undefined;
      this.prefetch.clear();
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* ignore */
      }
    }
    if (this.audioEl) {
      // Keep the blessed element alive across stops/chunks so iOS Safari does not revoke autoplay permission.
      this.audioEl.onended = null;
      this.audioEl.onerror = null;
      this.audioEl.pause();
    }
    this.revokeObjectUrl();
  }

  private clearKeepAlive(): void {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = undefined;
    }
  }

  private revokeObjectUrl(): void {
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = undefined;
    }
  }

  private updateMediaSession(playbackState: 'none' | 'paused' | 'playing'): void {
    try {
      if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
      const ms = navigator.mediaSession;
      ms.playbackState = playbackState;
      if (playbackState === 'none' || !this.currentItem) {
        ms.metadata = null;
        return;
      }
      if (typeof MediaMetadata !== 'undefined') {
        ms.metadata = new MediaMetadata({
          title: this.currentItem.speakerName,
          artist: 'Harness Relay',
          album: this.currentItem.conversationTitle || '',
        });
      }
      ms.setActionHandler('play', () => this.resume());
      ms.setActionHandler('pause', () => this.pause());
      ms.setActionHandler('nexttrack', this.queue.length > 0 ? () => this.next() : null);
      ms.setActionHandler('previoustrack', this.history.length > 0 || this.chunkIndex > 0 ? () => this.prev() : null);
      ms.setActionHandler('stop', () => this.stop());
    } catch {
      /* unsupported browser */
    }
  }

  private buildSnapshot(): TtsPlayerSnapshot {
    const item = this.currentItem;
    return {
      state: this.state,
      mode: this.prefs.mode,
      depth: this.prefs.depth,
      rate: this.prefs.rate,
      autoRead: this.prefs.autoRead,
      streamRead: this.prefs.streamRead,
      distinctVoices: this.prefs.distinctVoices,
      speakerCue: this.prefs.speakerCue,
      ...(item
        ? {
            current: {
              id: item.id,
              sourceId: item.sourceId,
              conversationId: item.conversationId,
              conversationTitle: item.conversationTitle,
              messageId: item.messageId,
              speakerKey: item.speakerKey,
              speakerName: item.speakerName,
              provider: item.provider,
              kind: item.kind,
              chunkIndex: Math.min(this.chunkIndex, Math.max(0, item.chunks.length - 1)),
              chunkCount: item.chunks.length,
              previewText: item.chunks[this.chunkIndex] ?? item.chunks[item.chunks.length - 1] ?? '',
              hasSourceMessage: Boolean(item.sourceMessage),
              ...(item.streaming ? { streaming: true } : {}),
            },
          }
        : {}),
      queueLength: this.queue.length,
      historyLength: this.history.length,
      ...(this.error ? { error: this.error } : {}),
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const l of this.listeners) l();
  }
}

export const ttsPlayer = new TtsPlayer();
