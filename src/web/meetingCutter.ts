// Pure pause-based audio chunking state machine for live meeting transcription (no DOM required).

import { MEETING_LIMITS } from '../shared/types';
import { WHISPER_RATE } from './voice';

export interface CutterConfig {
  /** Sample rate of pushed PCM frames (default 16 kHz). */
  sampleRate?: number;
  /** RMS threshold above which a frame counts as speech. */
  speechThreshold?: number;
  /** Trailing silence duration before cutting a spoken piece (ms). */
  silenceCutMs?: number;
  /** Minimum spoken duration worth cutting at a pause (ms). */
  minSpeechMs?: number;
  /** Hard maximum piece length (ms); defaults to `MEETING_LIMITS.chunkSeconds * 1000`. */
  maxChunkMs?: number;
}

export interface CutPiece {
  samples: Float32Array;
  startMs: number;
  endMs: number;
}

/** Root-mean-square amplitude of a float PCM block in [0, 1]. */
export function frameRms(frame: Float32Array): number {
  if (!frame.length) return 0;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) {
    const s = frame[i]!;
    sum += s * s;
  }
  return Math.sqrt(sum / frame.length);
}

/**
 * Buffers mono PCM frames and cuts pieces at natural pauses (or at `maxChunkMs`), keeping quiet
 * stretches from wasting transcription time while preserving accurate meeting timestamps.
 */
export class PauseCutter {
  private readonly sampleRate: number;
  private readonly speechThreshold: number;
  private readonly silenceCutMs: number;
  private readonly minSpeechMs: number;
  private readonly maxChunkMs: number;

  private chunks: Float32Array[] = [];
  private sampleCount = 0;
  private pieceStartMs = 0;
  private hasSpeech = false;
  private silentTailMs = 0;

  constructor(config: CutterConfig = {}) {
    this.sampleRate = config.sampleRate ?? WHISPER_RATE;
    this.speechThreshold = config.speechThreshold ?? 0.012;
    this.silenceCutMs = config.silenceCutMs ?? 900;
    this.minSpeechMs = config.minSpeechMs ?? 1200;
    this.maxChunkMs = config.maxChunkMs ?? MEETING_LIMITS.chunkSeconds * 1000;
  }

  /**
   * Feeds a PCM block captured at meeting offset `atMs` (start of `frame`) and returns a ready
   * piece when a pause or max length is reached, along with the frame's RMS level.
   */
  push(frame: Float32Array, atMs: number): { rms: number; speaking: boolean; piece?: CutPiece } {
    const rms = frameRms(frame);
    const speaking = rms >= this.speechThreshold;
    const frameMs = (frame.length / this.sampleRate) * 1000;

    if (!this.hasSpeech) {
      if (!speaking) {
        return { rms, speaking: false };
      }
      this.hasSpeech = true;
      this.pieceStartMs = atMs;
      this.silentTailMs = 0;
    }

    // Copy frame so callers can reuse audio worklet / script processor buffers safely.
    this.chunks.push(new Float32Array(frame));
    this.sampleCount += frame.length;

    if (speaking) {
      this.silentTailMs = 0;
    } else {
      this.silentTailMs += frameMs;
    }

    const pieceDurationMs = (this.sampleCount / this.sampleRate) * 1000;
    const hitMax = pieceDurationMs >= this.maxChunkMs;
    const hitPause = this.silentTailMs >= this.silenceCutMs && pieceDurationMs >= this.minSpeechMs;

    if (hitMax || hitPause) {
      return { rms, speaking, piece: this.drain(atMs + frameMs) };
    }
    return { rms, speaking };
  }

  /** Flushes any buffered speech when the user pauses or stops the meeting. */
  flush(endMs: number): CutPiece | undefined {
    if (!this.hasSpeech || this.sampleCount === 0) {
      this.reset();
      return undefined;
    }
    const pieceDurationMs = (this.sampleCount / this.sampleRate) * 1000;
    if (pieceDurationMs < 350) {
      this.reset();
      return undefined;
    }
    return this.drain(endMs);
  }

  reset(): void {
    this.chunks = [];
    this.sampleCount = 0;
    this.hasSpeech = false;
    this.silentTailMs = 0;
  }

  private drain(endMs: number): CutPiece {
    const merged = new Float32Array(this.sampleCount);
    let offset = 0;
    for (const c of this.chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    const startMs = Math.max(0, Math.round(this.pieceStartMs));
    const clampedEnd = Math.max(startMs, Math.round(endMs));
    this.reset();
    return { samples: merged, startMs, endMs: clampedEnd };
  }
}

/** Resamples mono float PCM from `fromRate` to `toRate` (box-filter when downsampling, linear interpolation when upsampling). */
export function downsampleMono(input: Float32Array, fromRate: number, toRate = WHISPER_RATE): Float32Array {
  if (fromRate === toRate || !input.length) return input;
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  if (fromRate < toRate) {
    // Upsample (e.g. 8 kHz Bluetooth HFP/SCO -> 16 kHz) via linear interpolation to avoid zero-filled gaps.
    const last = input.length - 1;
    for (let i = 0; i < outLength; i++) {
      const src = i * ratio;
      const idx = Math.min(last, Math.floor(src));
      const next = Math.min(last, idx + 1);
      const frac = src - idx;
      out[i] = input[idx]! * (1 - frac) + input[next]! * frac;
    }
    return out;
  }
  let pos = 0;
  for (let i = 0; i < outLength; i++) {
    const nextPos = Math.min(input.length, Math.round((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = pos; j < nextPos; j++) {
      sum += input[j]!;
      count++;
    }
    out[i] = count ? sum / count : input[Math.min(input.length - 1, pos)]!;
    pos = nextPos;
  }
  return out;
}
