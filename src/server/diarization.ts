import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { SHERPA_RELEASE_TAG } from '../shared/toolVersions';
import type { DiarizationJobStep, DiarizationJobView, DiarizationStatus, LoginState } from '../shared/types';
import { CONFIG } from './config';
import { fileExists } from './executable';
import { HttpError } from './errors';
import { t } from './i18n';
import { runProcess, tail, type SpawnOptions, type SpawnResult } from './process';
import { relayTmpDir, RUN_TMP_PREFIXES, voiceFolder } from './protect';
import type { SettingsStore } from './settings';

/*
 * Local multi-speaker diarization for meeting notes (`them` audio stream), powered by a standalone
 * prebuilt `sherpa-onnx-offline-speaker-diarization` binary + Pyannote segmentation + 3D-Speaker
 * CAM++ (zh+en) embedding model.
 *
 * Everything is optional and downloaded on demand with pinned sizes and SHA-256 checksums.
 * Per-meeting speaker consistency across chunked audio is maintained in memory using short
 * per-speaker anchor clips (never persisted to disk); ephemeral temp WAV files used to invoke the
 * CLI are always removed in `finally`.
 */

export const SHERPA_TAG = SHERPA_RELEASE_TAG;
export const SHERPA_RELEASE_BASE = `https://github.com/k2-fsa/sherpa-onnx/releases/download/${SHERPA_TAG}`;

export interface SherpaBuild {
  asset: string;
  size: number;
  sha256: string;
  /** Path to `sherpa-onnx-offline-speaker-diarization(.exe)` inside the archive. */
  bin: string;
  /** Shared-library directory inside the archive (`../lib` relative to `bin`). */
  libDir: string;
}

export const SHERPA_BUILDS: Record<string, SherpaBuild> = {
  'darwin-arm64': {
    asset: `sherpa-onnx-${SHERPA_TAG}-osx-arm64-shared-no-tts.tar.bz2`,
    size: 20_241_643,
    sha256: '611aee84500fbc8a1295c05c15afeefa74380602ddc1a212e8a703cfe76981fd',
    bin: `sherpa-onnx-${SHERPA_TAG}-osx-arm64-shared-no-tts/bin/sherpa-onnx-offline-speaker-diarization`,
    libDir: `sherpa-onnx-${SHERPA_TAG}-osx-arm64-shared-no-tts/lib`,
  },
  'darwin-x64': {
    asset: `sherpa-onnx-${SHERPA_TAG}-osx-x64-shared-no-tts.tar.bz2`,
    size: 22_792_603,
    sha256: 'd44a9a15dfd318e4db403676056fd89a4984b363dd466a74f130928eb62a325d',
    bin: `sherpa-onnx-${SHERPA_TAG}-osx-x64-shared-no-tts/bin/sherpa-onnx-offline-speaker-diarization`,
    libDir: `sherpa-onnx-${SHERPA_TAG}-osx-x64-shared-no-tts/lib`,
  },
  'linux-x64': {
    asset: `sherpa-onnx-${SHERPA_TAG}-linux-x64-shared-no-tts.tar.bz2`,
    size: 27_264_882,
    sha256: 'c16987540bc90cd10bab271023b2dcfb0864892b5af74cb1c9a9c7f1c4efe3af',
    bin: `sherpa-onnx-${SHERPA_TAG}-linux-x64-shared-no-tts/bin/sherpa-onnx-offline-speaker-diarization`,
    libDir: `sherpa-onnx-${SHERPA_TAG}-linux-x64-shared-no-tts/lib`,
  },
  'linux-arm64': {
    asset: `sherpa-onnx-${SHERPA_TAG}-linux-aarch64-shared-cpu.tar.bz2`,
    size: 29_516_176,
    sha256: 'c42748225180235bdd4ba10f8c4575b54beb8d5b26a5303bb3051026a0fe4e53',
    bin: `sherpa-onnx-${SHERPA_TAG}-linux-aarch64-shared-cpu/bin/sherpa-onnx-offline-speaker-diarization`,
    libDir: `sherpa-onnx-${SHERPA_TAG}-linux-aarch64-shared-cpu/lib`,
  },
  'win32-x64': {
    asset: `sherpa-onnx-${SHERPA_TAG}-win-x64-shared-MD-Release-no-tts.tar.bz2`,
    size: 26_028_350,
    sha256: '88adaac47d3b3fe5b341634fd17f8287340d1b99e23ba1b5a57ffc0a2a38d0bc',
    bin: `sherpa-onnx-${SHERPA_TAG}-win-x64-shared-MD-Release-no-tts/bin/sherpa-onnx-offline-speaker-diarization.exe`,
    libDir: `sherpa-onnx-${SHERPA_TAG}-win-x64-shared-MD-Release-no-tts/lib`,
  },
  'win32-arm64': {
    asset: `sherpa-onnx-${SHERPA_TAG}-win-arm64-shared-MD-Release-no-tts.tar.bz2`,
    size: 24_109_795,
    sha256: '8060e1cb8bfc27ec9b30152837208c400b763761c83ce183c0a372f34917a106',
    bin: `sherpa-onnx-${SHERPA_TAG}-win-arm64-shared-MD-Release-no-tts/bin/sherpa-onnx-offline-speaker-diarization.exe`,
    libDir: `sherpa-onnx-${SHERPA_TAG}-win-arm64-shared-MD-Release-no-tts/lib`,
  },
};

export const SEGMENTATION_MODEL = {
  asset: 'sherpa-onnx-pyannote-segmentation-3-0.tar.bz2',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2',
  size: 6_958_444,
  sha256: '24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488',
  modelInside: 'sherpa-onnx-pyannote-segmentation-3-0/model.int8.onnx',
  file: 'pyannote-segmentation-3-0.int8.onnx',
} as const;

export const EMBEDDING_MODEL = {
  asset: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
  size: 28_281_165,
  sha256: '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b',
  file: '3dspeaker_campplus_zh_en.onnx',
} as const;

/** Default clustering distance threshold (smaller -> more speakers, larger -> fewer). */
const DEFAULT_CLUSTER_THRESHOLD = 0.65;
/** Maximum number of distinct speaker anchor clips kept in memory per active meeting. */
const MAX_ANCHORS = 6;
/** Target duration of each speaker anchor clip in seconds. */
const ANCHOR_MAX_SEC = 3.0;
const ANCHOR_MIN_SEC = 1.2;
/** Silence gap inserted between anchor clips and the target chunk in seconds. */
const ANCHOR_GAP_SEC = 0.6;
/** Silence gap inserted between concatenated chunks for the end-of-meeting global pass. */
const FULL_PASS_GAP_SEC = 0.4;
/** Maximum accumulated `them` audio kept in the temporary full-pass buffer (seconds). */
const MAX_FULL_PASS_SEC = 2 * 3600;
/** Merge adjacent turns of the same speaker when separated by less than this many seconds. */
const SAME_SPEAKER_MERGE_GAP_SEC = 1.0;
/** Padding added around sliced sub-turn WAVs so Whisper does not clip word boundaries. */
const TURN_PAD_SEC = 0.15;

// --- PCM-16 WAV helpers ----------------------------------------------------------

export interface Pcm16Wav {
  sampleRate: number;
  channels: number;
  pcm: Buffer;
}

/** Parses a 16-bit PCM WAV buffer into its header fields and raw PCM bytes, or undefined if unsupported. */
export function parsePcm16Wav(wav: Buffer): Pcm16Wav | undefined {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    return undefined;
  }
  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let pcm: Buffer | undefined;

  while (offset + 8 <= wav.length) {
    const id = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    const bodyEnd = Math.min(wav.length, bodyStart + size);
    if (id === 'fmt ' && bodyEnd - bodyStart >= 16) {
      audioFormat = wav.readUInt16LE(bodyStart);
      channels = wav.readUInt16LE(bodyStart + 2);
      sampleRate = wav.readUInt32LE(bodyStart + 4);
      bitsPerSample = wav.readUInt16LE(bodyStart + 14);
    } else if (id === 'data') {
      pcm = wav.subarray(bodyStart, bodyEnd);
      break;
    }
    offset = bodyStart + size + (size % 2);
  }

  if (audioFormat !== 1 || bitsPerSample !== 16 || !sampleRate || !channels || !pcm) return undefined;
  return { sampleRate, channels, pcm };
}

/** Builds a standard 44-byte 16-bit PCM WAV header for `pcmByteLength` bytes of raw PCM data. */
export function buildPcm16WavHeader(pcmByteLength: number, sampleRate: number, channels = 1): Buffer {
  const header = Buffer.alloc(44);
  const blockAlign = channels * 2;
  const byteRate = sampleRate * blockAlign;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcmByteLength, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcmByteLength, 40);
  return header;
}

/** Builds a standard 44-byte header 16-bit PCM WAV buffer. */
export function buildPcm16Wav(pcm: Buffer, sampleRate: number, channels = 1): Buffer {
  return Buffer.concat([buildPcm16WavHeader(pcm.length, sampleRate, channels), pcm]);
}

/** Slices a 16-bit PCM buffer between `[startSec, endSec]` aligned to whole frames. */
export function slicePcm16(pcm: Buffer, sampleRate: number, startSec: number, endSec: number, channels = 1): Buffer {
  const frameBytes = channels * 2;
  const totalFrames = Math.floor(pcm.length / frameBytes);
  const s = Math.max(0, Math.min(totalFrames, Math.floor(startSec * sampleRate)));
  const e = Math.max(s, Math.min(totalFrames, Math.ceil(endSec * sampleRate)));
  return pcm.subarray(s * frameBytes, e * frameBytes);
}

/** Allocates `seconds` of 16-bit PCM silence. */
export function silencePcm16(seconds: number, sampleRate: number, channels = 1): Buffer {
  const frames = Math.max(0, Math.round(seconds * sampleRate));
  return Buffer.alloc(frames * channels * 2);
}

// --- Diarization output parsing & anchor alignment -------------------------------

export interface RawDiarizationSegment {
  startSec: number;
  endSec: number;
  clusterId: number;
}

export interface DiarizedTurn {
  /** Stable per-meeting speaker token, e.g. `speaker:1`, `speaker:2`. */
  speaker: string;
  /** Offset within the input chunk (seconds). */
  startSec: number;
  /** End offset within the input chunk (seconds). */
  endSec: number;
  /** WAV slice for this speaker turn (or the original WAV if the chunk had one speaker). */
  wav: Buffer;
}

const LINE_RE = /^\s*(\d+(?:\.\d+)?)\s+--\s+(\d+(?:\.\d+)?)\s+speaker_(\d+)\s*$/;

/** Parses `sherpa-onnx-offline-speaker-diarization` stdout lines (`0.638 -- 6.848 speaker_00`). */
export function parseDiarizationOutput(output: string): RawDiarizationSegment[] {
  const out: RawDiarizationSegment[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = LINE_RE.exec(line);
    if (!m) continue;
    const startSec = Number(m[1]);
    const endSec = Number(m[2]);
    const clusterId = Number(m[3]);
    if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec && Number.isInteger(clusterId)) {
      out.push({ startSec, endSec, clusterId });
    }
  }
  return out.sort((a, b) => a.startSec - b.startSec);
}

interface SpeakerAnchor {
  speakerIndex: number;
  pcm: Buffer;
  durationSec: number;
}

export interface RecordedChunkSpan {
  /** Start/end offset in the meeting timeline (ms). */
  startMs: number;
  endMs: number;
  /** Start/end offset inside the concatenated temp PCM buffer (seconds). */
  bufStartSec: number;
  bufEndSec: number;
}

export interface GlobalSpeakerSpan {
  startMs: number;
  endMs: number;
  /** Canonical speaker token (`speaker:1`, `speaker:2`, ...), numbered by first appearance. */
  speaker: string;
}

interface MeetingSpeakerState {
  nextIndex: number;
  anchors: SpeakerAnchor[];
  pcmPath?: string;
  sampleRate?: number;
  channels?: number;
  totalBufSec: number;
  chunks: RecordedChunkSpan[];
}

const AUTO_SPEAKER_RE = /^speaker:\d+$/;

/**
 * Maps offline full-meeting diarization output (in concatenated buffer seconds) back onto meeting
 * timeline spans (`[startMs, endMs]`), assigning `speaker:1`, `speaker:2`, ... by chronological
 * order of first appearance.
 */
export function mapGlobalDiarization(chunks: RecordedChunkSpan[], rawSegments: RawDiarizationSegment[]): GlobalSpeakerSpan[] {
  if (!chunks.length || !rawSegments.length) return [];
  const rawSpans: { startMs: number; endMs: number; clusterId: number }[] = [];
  for (const seg of rawSegments) {
    for (const chunk of chunks) {
      const ovStart = Math.max(seg.startSec, chunk.bufStartSec);
      const ovEnd = Math.min(seg.endSec, chunk.bufEndSec);
      if (ovEnd - ovStart < 0.15) continue;
      const chunkBufDur = chunk.bufEndSec - chunk.bufStartSec;
      const chunkMsDur = chunk.endMs - chunk.startMs;
      if (chunkBufDur <= 0 || chunkMsDur <= 0) continue;
      const startMs = chunk.startMs + Math.round(((ovStart - chunk.bufStartSec) / chunkBufDur) * chunkMsDur);
      const endMs = chunk.startMs + Math.round(((ovEnd - chunk.bufStartSec) / chunkBufDur) * chunkMsDur);
      if (endMs > startMs) rawSpans.push({ startMs, endMs, clusterId: seg.clusterId });
    }
  }
  rawSpans.sort((a, b) => a.startMs - b.startMs);
  const clusterToSpeaker = new Map<number, string>();
  let nextIdx = 1;
  return rawSpans.map((span) => {
    let speaker = clusterToSpeaker.get(span.clusterId);
    if (!speaker) {
      speaker = `speaker:${nextIdx++}`;
      clusterToSpeaker.set(span.clusterId, speaker);
    }
    return { startMs: span.startMs, endMs: span.endMs, speaker };
  });
}

/**
 * Matches existing transcript segments on `stream` against global diarization spans by maximum
 * overlap and returns only the segments whose auto-assigned speaker label changed. Manually named
 * speakers (not matching `speaker:<n>`) are left untouched.
 */
export function assignGlobalSpeakers(
  segments: { id: string; stream: string; speaker?: string; startMs: number; endMs: number; gap?: boolean }[],
  globalSpans: GlobalSpeakerSpan[],
  stream: 'me' | 'them' = 'them',
): { id: string; speaker: string }[] {
  if (!segments.length || !globalSpans.length) return [];
  const updates: { id: string; speaker: string }[] = [];
  for (const seg of segments) {
    if (seg.stream !== stream || seg.gap) continue;
    if (seg.speaker && !AUTO_SPEAKER_RE.test(seg.speaker)) continue;
    const bySpeaker = new Map<string, number>();
    for (const span of globalSpans) {
      const ov = overlap(seg.startMs, seg.endMs, span.startMs, span.endMs);
      if (ov > 0) bySpeaker.set(span.speaker, (bySpeaker.get(span.speaker) ?? 0) + ov);
    }
    let bestSpeaker: string | undefined;
    let bestDur = 0;
    for (const [speaker, dur] of bySpeaker) {
      if (dur > bestDur) {
        bestDur = dur;
        bestSpeaker = speaker;
      }
    }
    if (bestSpeaker && bestSpeaker !== seg.speaker) {
      updates.push({ id: seg.id, speaker: bestSpeaker });
    }
  }
  return updates;
}

function overlap(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

/**
 * Maps diarization segments from a combined `[anchors..., chunk]` WAV back onto consistent
 * per-meeting speaker labels (`speaker:1`, `speaker:2`, ...), updates `state.anchors` with any
 * newly discovered speakers, and slices `chunkPcm` into speaker turns.
 */
export function resolveChunkTurns(
  state: Pick<MeetingSpeakerState, 'nextIndex' | 'anchors'>,
  anchorWindows: { speakerIndex: number; startSec: number; endSec: number }[],
  chunkOffsetSec: number,
  parsed: Pcm16Wav,
  originalWav: Buffer,
  rawSegments: RawDiarizationSegment[],
): DiarizedTurn[] {
  const chunkDurSec = parsed.pcm.length / (parsed.sampleRate * parsed.channels * 2);
  if (!rawSegments.length || chunkDurSec <= 0) return [];

  // 1. Map clusterId -> existing speakerIndex by maximum overlap with each anchor window.
  const clusterToSpeaker = new Map<number, number>();
  const usedSpeakers = new Set<number>();
  const scored: { anchorSpeaker: number; clusterId: number; dur: number }[] = [];
  for (const win of anchorWindows) {
    const byCluster = new Map<number, number>();
    for (const seg of rawSegments) {
      const ov = overlap(win.startSec, win.endSec, seg.startSec, seg.endSec);
      if (ov > 0) byCluster.set(seg.clusterId, (byCluster.get(seg.clusterId) ?? 0) + ov);
    }
    for (const [clusterId, dur] of byCluster) {
      scored.push({ anchorSpeaker: win.speakerIndex, clusterId, dur });
    }
  }
  // Greedy highest-overlap assignment so each anchor claims its strongest cluster first.
  scored.sort((a, b) => b.dur - a.dur);
  for (const { anchorSpeaker, clusterId, dur } of scored) {
    if (dur < 0.3) continue;
    if (clusterToSpeaker.has(clusterId) || usedSpeakers.has(anchorSpeaker)) continue;
    clusterToSpeaker.set(clusterId, anchorSpeaker);
    usedSpeakers.add(anchorSpeaker);
  }

  // 2. Extract segments belonging to the new chunk window `[chunkOffsetSec, chunkOffsetSec + chunkDurSec]`.
  const chunkEndSec = chunkOffsetSec + chunkDurSec;
  const chunkSegs: { speakerIndex: number; startSec: number; endSec: number }[] = [];
  const bestSliceForNewSpeaker = new Map<number, { startSec: number; endSec: number; dur: number }>();

  for (const seg of rawSegments) {
    const s = Math.max(chunkOffsetSec, seg.startSec);
    const e = Math.min(chunkEndSec, seg.endSec);
    if (e - s < 0.25) continue;
    const relStart = s - chunkOffsetSec;
    const relEnd = e - chunkOffsetSec;

    let spk = clusterToSpeaker.get(seg.clusterId);
    if (spk === undefined) {
      spk = state.nextIndex++;
      clusterToSpeaker.set(seg.clusterId, spk);
    }
    chunkSegs.push({ speakerIndex: spk, startSec: relStart, endSec: relEnd });

    // Track the cleanest slice for any speaker that does not yet have an anchor.
    const hasAnchor = state.anchors.some((a) => a.speakerIndex === spk);
    if (!hasAnchor) {
      const dur = relEnd - relStart;
      const prev = bestSliceForNewSpeaker.get(spk);
      if (!prev || dur > prev.dur) {
        bestSliceForNewSpeaker.set(spk, { startSec: relStart, endSec: relEnd, dur });
      }
    }
  }

  if (!chunkSegs.length) return [];

  // 3. Record anchor clips for newly discovered speakers (bounded by MAX_ANCHORS).
  for (const [speakerIndex, slice] of bestSliceForNewSpeaker) {
    if (state.anchors.length >= MAX_ANCHORS) break;
    if (slice.dur < ANCHOR_MIN_SEC) continue;
    const clippedEnd = Math.min(slice.endSec, slice.startSec + ANCHOR_MAX_SEC);
    const anchorPcm = Buffer.from(slicePcm16(parsed.pcm, parsed.sampleRate, slice.startSec, clippedEnd, parsed.channels));
    if (anchorPcm.length > 0) {
      state.anchors.push({ speakerIndex, pcm: anchorPcm, durationSec: clippedEnd - slice.startSec });
    }
  }

  // 4. Merge consecutive turns of the same speaker separated by a small gap.
  const merged: { speakerIndex: number; startSec: number; endSec: number }[] = [];
  for (const seg of chunkSegs) {
    const last = merged.at(-1);
    if (last && last.speakerIndex === seg.speakerIndex && seg.startSec - last.endSec <= SAME_SPEAKER_MERGE_GAP_SEC) {
      last.endSec = Math.max(last.endSec, seg.endSec);
    } else {
      merged.push({ ...seg });
    }
  }

  // 5. If only one speaker spoke in the whole chunk, keep the original WAV untouched for best Whisper quality.
  if (merged.length === 1) {
    return [
      {
        speaker: `speaker:${merged[0]!.speakerIndex}`,
        startSec: 0,
        endSec: chunkDurSec,
        wav: originalWav,
      },
    ];
  }

  // Multiple speaker turns inside one chunk: slice WAV per turn with small padding.
  return merged.map((turn) => {
    const padStart = Math.max(0, turn.startSec - TURN_PAD_SEC);
    const padEnd = Math.min(chunkDurSec, turn.endSec + TURN_PAD_SEC);
    const subPcm = slicePcm16(parsed.pcm, parsed.sampleRate, padStart, padEnd, parsed.channels);
    return {
      speaker: `speaker:${turn.speakerIndex}`,
      startSec: turn.startSec,
      endSec: turn.endSec,
      wav: buildPcm16Wav(subPcm, parsed.sampleRate, parsed.channels),
    };
  });
}

// --- Service & Installer ---------------------------------------------------------

export interface DiarizationHost {
  platform: string;
  arch: string;
  env: NodeJS.ProcessEnv;
  /** Root folder where `diarization/` lives (under the voice directory). */
  dir: string;
  /**
   * Its files come with this installation (`RELAY_VOICE_PROVIDED`, as voice input's do): used as they are,
   * never installed or removed here.
   */
  provided: boolean;
  engineBaseUrl: string;
  segmentationUrl: string;
  embeddingUrl: string;
  fetch: typeof fetch;
  run: (o: SpawnOptions) => Promise<SpawnResult>;
  freeBytes: (dir: string) => number;
}

function freeBytes(dir: string): number {
  try {
    const s = statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return Infinity;
  }
}

class DiarizationError extends Error {
  constructor(readonly render: () => string) {
    super(render());
  }
}

class DiarizationInstallJob {
  readonly id = randomUUID();
  readonly startedAt = Date.now();
  readonly abort = new AbortController();
  state: LoginState = 'running';
  step: DiarizationJobStep;
  received?: number;
  total?: number;
  bytesPerSecond?: number;
  finishedAt?: number;
  private log = '';
  private error?: () => string;
  private mark = { at: 0, bytes: 0 };

  constructor(readonly steps: DiarizationJobStep[]) {
    this.step = steps[0] ?? 'check';
  }

  begin(step: DiarizationJobStep): void {
    this.step = step;
    this.received = undefined;
    this.total = undefined;
    this.bytesPerSecond = undefined;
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
    const dt = now - this.mark.at;
    if (dt >= 500) {
      this.bytesPerSecond = Math.round(((received - this.mark.bytes) * 1000) / dt);
      this.mark = { at: now, bytes: received };
    }
  }

  append(text: string): void {
    this.log += text;
    if (this.log.length > 8000) this.log = this.log.slice(-8000);
  }

  finish(state: Exclude<LoginState, 'running'>, error?: () => string): void {
    this.state = state;
    this.finishedAt = Date.now();
    this.error = error;
  }

  view(): DiarizationJobView {
    return {
      id: this.id,
      state: this.state,
      steps: this.steps,
      step: this.step,
      ...(this.received !== undefined && { received: this.received }),
      ...(this.total !== undefined && { total: this.total }),
      ...(this.bytesPerSecond !== undefined && { bytesPerSecond: this.bytesPerSecond }),
      startedAt: this.startedAt,
      ...(this.finishedAt !== undefined && { finishedAt: this.finishedAt }),
      log: this.log,
      ...(this.error && { error: this.error() }),
    };
  }
}

function formatSize(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(n / 1e6))} MB`;
}

/** How long a finished warm-up counts: the engine and models stay in the system's file cache meanwhile. */
export const WARM_AGAIN_MS = 10 * 60_000;

export class DiarizationService {
  private readonly host: DiarizationHost;
  private job?: DiarizationInstallJob;
  private warming?: Promise<void>;
  private warmAbort?: AbortController;
  /** When the last warm-up finished: opening meeting notes again soon after does not start another. */
  private warmedAt = 0;
  private removing = false;
  private meetings = new Map<string, MeetingSpeakerState>();

  constructor(
    private readonly settings: SettingsStore,
    host: Partial<DiarizationHost> = {},
  ) {
    const dir = host.dir ?? join(voiceFolder(), 'diarization');
    this.host = {
      platform: host.platform ?? process.platform,
      arch: host.arch ?? process.arch,
      env: host.env ?? process.env,
      dir,
      provided: host.provided ?? CONFIG.voiceProvided,
      engineBaseUrl: host.engineBaseUrl ?? SHERPA_RELEASE_BASE,
      segmentationUrl: host.segmentationUrl ?? SEGMENTATION_MODEL.url,
      embeddingUrl: host.embeddingUrl ?? EMBEDDING_MODEL.url,
      fetch: host.fetch ?? fetch,
      run: host.run ?? runProcess,
      freeBytes: host.freeBytes ?? freeBytes,
    };
  }

  private build(): SherpaBuild | undefined {
    return SHERPA_BUILDS[`${this.host.platform}-${this.host.arch}`];
  }

  private engineDir(): string {
    return join(this.host.dir, 'engine', SHERPA_TAG);
  }

  private binPath(): string | undefined {
    const b = this.build();
    return b ? join(this.engineDir(), b.bin) : undefined;
  }

  private libDirPath(): string | undefined {
    const b = this.build();
    return b ? join(this.engineDir(), b.libDir) : undefined;
  }

  private modelsDir(): string {
    return join(this.host.dir, 'models');
  }

  private segmentationPath(): string {
    return join(this.modelsDir(), SEGMENTATION_MODEL.file);
  }

  private embeddingPath(): string {
    return join(this.modelsDir(), EMBEDDING_MODEL.file);
  }

  private hasEngine(): boolean {
    const p = this.binPath();
    return Boolean(p && fileExists(p));
  }

  private hasSegmentation(): boolean {
    return fileExists(this.segmentationPath());
  }

  private hasEmbedding(): boolean {
    return fileExists(this.embeddingPath());
  }

  isInstalled(): boolean {
    return this.hasEngine() && this.hasSegmentation() && this.hasEmbedding();
  }

  /** Whether diarization is installed AND enabled in Voice settings. */
  isActive(): boolean {
    return this.settings.voice.diarization && this.isInstalled();
  }

  status(): DiarizationStatus {
    const b = this.build();
    const installed = this.isInstalled();
    const enabled = this.settings.voice.diarization;
    let downloadSize: number | undefined;
    if (b && !installed) {
      downloadSize =
        (this.hasEngine() ? 0 : b.size) +
        (this.hasSegmentation() ? 0 : SEGMENTATION_MODEL.size) +
        (this.hasEmbedding() ? 0 : EMBEDDING_MODEL.size);
    }
    return {
      ready: installed && enabled,
      enabled,
      installed,
      supported: Boolean(b),
      ...(downloadSize !== undefined && { downloadSize }),
      dir: this.host.dir,
      ...(this.job && { job: this.job.view() }),
      ...(this.host.provided ? { provided: true as const } : {}),
    };
  }

  /** Files that come with this installation are never installed, downloaded or removed here. */
  private refuseProvided(): void {
    if (this.host.provided) throw new HttpError(409, t().voiceProvided);
  }

  install(): DiarizationStatus {
    this.refuseProvided();
    if (this.job?.state === 'running') return this.status();
    const b = this.build();
    if (!b) throw new HttpError(400, t().voiceNoBuild(`${this.host.platform}-${this.host.arch}`));

    const steps: DiarizationJobStep[] = [];
    let needed = 0;
    if (!this.hasEngine()) {
      steps.push('engine');
      needed += b.size * 3;
    }
    if (!this.hasSegmentation()) {
      steps.push('segmentation');
      needed += SEGMENTATION_MODEL.size * 2;
    }
    if (!this.hasEmbedding()) {
      steps.push('embedding');
      needed += EMBEDDING_MODEL.size * 1.2;
    }
    steps.push('check');

    if (needed > 0) {
      mkdirSync(this.host.dir, { recursive: true });
      const free = this.host.freeBytes(this.host.dir);
      if (free < needed) throw new HttpError(400, t().voiceNoSpace(formatSize(needed), formatSize(free)));
    }

    const job = new DiarizationInstallJob(steps);
    this.job = job;
    void this.runJob(job, b);
    return this.status();
  }

  cancel(): DiarizationStatus {
    this.refuseProvided();
    if (!this.job || this.job.state !== 'running') throw new HttpError(409, t().voiceNoJob);
    this.job.abort.abort();
    return this.status();
  }

  /**
   * Deletes the engine and models. A warm-up still running is stopped first, and waited for: on Windows
   * a running sherpa-onnx.exe keeps its files locked, so removing them at once would fail.
   */
  async uninstall(): Promise<DiarizationStatus> {
    this.refuseProvided();
    if (this.job?.state === 'running' || this.removing) throw new HttpError(409, t().voiceBusy);
    this.removing = true;
    try {
      this.warmAbort?.abort();
      await this.warming;
      this.clearAllMeetings();
      rmSync(this.host.dir, { recursive: true, force: true });
    } finally {
      this.removing = false;
    }
    this.warmedAt = 0;
    this.job = undefined;
    if (this.settings.voice.diarization) this.settings.setVoice({ diarization: false });
    return this.status();
  }

  /**
   * Warms up the local sherpa-onnx diarization binary and ONNX models in the background by running
   * a short silent WAV through the CLI (loads shared libraries and model files into OS cache).
   */
  prepare(opts: { force?: boolean } = {}): void {
    if (!this.isActive() || this.warming || this.removing) return;
    if (!opts.force && this.warmedAt && Date.now() - this.warmedAt < WARM_AGAIN_MS) return;
    const bin = this.binPath();
    if (!bin || !fileExists(bin)) return;
    const abort = new AbortController();
    this.warmAbort = abort;
    this.warming = (async () => {
      const tmpRoot = relayTmpDir();
      mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
      const tmpWav = join(tmpRoot, `${RUN_TMP_PREFIXES.diarize}warmup-${randomUUID()}.wav`);
      try {
        const silent = buildPcm16Wav(silencePcm16(0.25, 16_000, 1), 16_000, 1);
        writeFileSync(tmpWav, silent, { flag: 'wx', mode: 0o600 });
        const threads = String(Math.max(1, Math.min(4, availableParallelism())));
        await this.host.run({
          bin,
          args: [
            '--print-args=false',
            `--clustering.cluster-threshold=${DEFAULT_CLUSTER_THRESHOLD}`,
            `--segmentation.num-threads=${threads}`,
            `--embedding.num-threads=${threads}`,
            `--segmentation.pyannote-model=${this.segmentationPath()}`,
            `--embedding.model=${this.embeddingPath()}`,
            tmpWav,
          ],
          env: this.execEnv(),
          signal: abort.signal,
          timeoutMs: 30_000,
        });
        if (!abort.signal.aborted) this.warmedAt = Date.now();
      } catch {
        /* warmup is best-effort */
      } finally {
        rmSync(tmpWav, { force: true });
        if (this.warmAbort === abort) this.warmAbort = undefined;
        this.warming = undefined;
      }
    })();
  }

  /** Cancels any active install/warmup and removes ephemeral per-meeting audio buffers on server shutdown. */
  shutdown(): void {
    if (this.job?.state === 'running') this.job.abort.abort();
    this.warmAbort?.abort();
    this.clearAllMeetings();
  }

  /** Releases in-memory speaker anchors and any temporary full-pass buffer for a meeting. */
  clearMeeting(meetingId: string): void {
    const state = this.meetings.get(meetingId);
    if (state?.pcmPath) rmSync(state.pcmPath, { force: true });
    this.meetings.delete(meetingId);
  }

  private clearAllMeetings(): void {
    for (const state of this.meetings.values()) {
      if (state.pcmPath) rmSync(state.pcmPath, { force: true });
    }
    this.meetings.clear();
  }

  /** Whether `meetingId` has at least two buffered `them` chunks worth running a global refinement pass on. */
  hasRecordedChunks(meetingId: string): boolean {
    const state = this.meetings.get(meetingId);
    return Boolean(this.isActive() && state && state.chunks.length >= 2 && state.pcmPath && fileExists(state.pcmPath));
  }

  private recordChunkForFullPass(state: MeetingSpeakerState, parsed: Pcm16Wav, startMs: number, endMs: number): void {
    if (endMs <= startMs) return;
    const durSec = parsed.pcm.length / (parsed.sampleRate * parsed.channels * 2);
    if (durSec <= 0 || state.totalBufSec + durSec > MAX_FULL_PASS_SEC) return;
    if (state.sampleRate !== undefined && (state.sampleRate !== parsed.sampleRate || state.channels !== parsed.channels)) {
      return;
    }
    try {
      if (!state.pcmPath) {
        const tmpRoot = relayTmpDir();
        mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
        state.pcmPath = join(tmpRoot, `${RUN_TMP_PREFIXES.diarize}full-${randomUUID()}.pcm`);
        state.sampleRate = parsed.sampleRate;
        state.channels = parsed.channels;
      }
      if (state.chunks.length > 0) {
        appendFileSync(state.pcmPath, silencePcm16(FULL_PASS_GAP_SEC, parsed.sampleRate, parsed.channels), { mode: 0o600 });
        state.totalBufSec += FULL_PASS_GAP_SEC;
      }
      const bufStartSec = state.totalBufSec;
      appendFileSync(state.pcmPath, parsed.pcm, { mode: 0o600 });
      const bufEndSec = bufStartSec + durSec;
      state.totalBufSec = bufEndSec;
      state.chunks.push({ startMs, endMs, bufStartSec, bufEndSec });
    } catch {
      // Non-fatal: live per-chunk diarization still proceeds even if the temp disk buffer fails.
    }
  }

  /**
   * Diarizes a `them` WAV chunk for `meetingId`, returning one or more speaker-labeled WAV turns
   * with consistent `speaker:1`, `speaker:2`, ... IDs across the whole meeting.
   * When `span` is provided, also appends the raw PCM to a temporary per-meeting buffer so
   * `diarizeFull()` can run a single offline global pass when the meeting ends.
   * Returns `[]` if diarization is inactive, audio is invalid, or the engine produces no segments.
   */
  async diarizeChunk(meetingId: string, wav: Buffer, span?: { startMs: number; endMs: number }): Promise<DiarizedTurn[]> {
    if (!this.isActive()) return [];
    const parsed = parsePcm16Wav(wav);
    if (!parsed) return [];
    const bin = this.binPath();
    if (!bin || !fileExists(bin)) return [];

    let state = this.meetings.get(meetingId);
    if (!state) {
      state = { nextIndex: 1, anchors: [], totalBufSec: 0, chunks: [] };
      this.meetings.set(meetingId, state);
    }
    if (span) {
      this.recordChunkForFullPass(state, parsed, span.startMs, span.endMs);
    }

    // Build combined `[anchor_1][gap][anchor_2][gap]...[chunk]` PCM buffer.
    const gapBuf = silencePcm16(ANCHOR_GAP_SEC, parsed.sampleRate, parsed.channels);
    const parts: Buffer[] = [];
    const anchorWindows: { speakerIndex: number; startSec: number; endSec: number }[] = [];
    let cursorSec = 0;
    for (const anchor of state.anchors) {
      parts.push(anchor.pcm, gapBuf);
      anchorWindows.push({ speakerIndex: anchor.speakerIndex, startSec: cursorSec, endSec: cursorSec + anchor.durationSec });
      cursorSec += anchor.durationSec + ANCHOR_GAP_SEC;
    }
    const chunkOffsetSec = cursorSec;
    parts.push(parsed.pcm);
    const combinedWav = buildPcm16Wav(Buffer.concat(parts), parsed.sampleRate, parsed.channels);

    const tmpRoot = relayTmpDir();
    mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
    const tmpFile = join(tmpRoot, `${RUN_TMP_PREFIXES.diarize}${randomUUID()}.wav`);
    writeFileSync(tmpFile, combinedWav, { flag: 'wx', mode: 0o600 });
    try {
      const threads = String(Math.max(1, Math.min(4, availableParallelism())));
      const env = this.execEnv();
      const r = await this.host.run({
        bin,
        args: [
          '--print-args=false',
          `--clustering.cluster-threshold=${DEFAULT_CLUSTER_THRESHOLD}`,
          `--segmentation.num-threads=${threads}`,
          `--embedding.num-threads=${threads}`,
          `--segmentation.pyannote-model=${this.segmentationPath()}`,
          `--embedding.model=${this.embeddingPath()}`,
          tmpFile,
        ],
        env,
        timeoutMs: 60_000,
      });
      if (r.code !== 0) return [];
      const raw = parseDiarizationOutput(`${r.stdout}\n${r.stderr}`);
      return resolveChunkTurns(state, anchorWindows, chunkOffsetSec, parsed, wav, raw);
    } finally {
      rmSync(tmpFile, { force: true });
    }
  }

  /**
   * Runs one offline global diarization pass over all accumulated `them` audio for `meetingId`,
   * then releases the meeting's anchors and deletes its temporary PCM buffer.
   * Returns `[]` if fewer than 2 chunks were recorded, diarization is inactive, or the CLI fails.
   */
  async diarizeFull(meetingId: string): Promise<GlobalSpeakerSpan[]> {
    const state = this.meetings.get(meetingId);
    this.meetings.delete(meetingId);
    if (!state) return [];
    const pcmPath = state.pcmPath;
    try {
      if (!this.isActive() || state.chunks.length < 2 || !pcmPath || !state.sampleRate || !state.channels || !fileExists(pcmPath)) {
        return [];
      }
      const bin = this.binPath();
      if (!bin || !fileExists(bin)) return [];
      const pcmSize = statSync(pcmPath).size;
      if (!pcmSize) return [];
      const tmpRoot = relayTmpDir();
      mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
      const tmpWav = join(tmpRoot, `${RUN_TMP_PREFIXES.diarize}full-${randomUUID()}.wav`);
      // Stream the 44-byte WAV header + raw PCM file to disk instead of loading + duplicating hundreds of MB in RAM.
      const header = buildPcm16WavHeader(pcmSize, state.sampleRate, state.channels);
      const out = createWriteStream(tmpWav, { flags: 'wx', mode: 0o600 });
      try {
        await pipeline(
          (async function* () {
            yield header;
            for await (const chunk of createReadStream(pcmPath)) yield chunk;
          })(),
          out,
        );
      } catch (err) {
        rmSync(tmpWav, { force: true });
        throw err;
      }
      try {
        const threads = String(Math.max(1, Math.min(4, availableParallelism())));
        const env = this.execEnv();
        const timeoutMs = Math.min(10 * 60_000, Math.max(120_000, Math.round(state.totalBufSec * 1000)));
        const r = await this.host.run({
          bin,
          args: [
            '--print-args=false',
            `--clustering.cluster-threshold=${DEFAULT_CLUSTER_THRESHOLD}`,
            `--segmentation.num-threads=${threads}`,
            `--embedding.num-threads=${threads}`,
            `--segmentation.pyannote-model=${this.segmentationPath()}`,
            `--embedding.model=${this.embeddingPath()}`,
            tmpWav,
          ],
          env,
          timeoutMs,
        });
        if (r.code !== 0) return [];
        const raw = parseDiarizationOutput(`${r.stdout}\n${r.stderr}`);
        return mapGlobalDiarization(state.chunks, raw);
      } finally {
        rmSync(tmpWav, { force: true });
      }
    } finally {
      if (pcmPath) rmSync(pcmPath, { force: true });
    }
  }

  private execEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...this.host.env };
    const libDir = this.libDirPath();
    if (!libDir) return env;
    if (this.host.platform === 'linux') {
      env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${libDir}:${env.LD_LIBRARY_PATH}` : libDir;
    } else if (this.host.platform === 'darwin') {
      env.DYLD_LIBRARY_PATH = env.DYLD_LIBRARY_PATH ? `${libDir}:${env.DYLD_LIBRARY_PATH}` : libDir;
    } else if (this.host.platform === 'win32') {
      const binDir = dirname(this.binPath()!);
      env.PATH = env.PATH ? `${binDir};${libDir};${env.PATH}` : `${binDir};${libDir}`;
    }
    return env;
  }

  private async runJob(job: DiarizationInstallJob, build: SherpaBuild): Promise<void> {
    try {
      for (const step of job.steps) {
        if (job.abort.signal.aborted) throw new Error('aborted');
        job.begin(step);
        if (step === 'engine') await this.installEngine(job, build);
        else if (step === 'segmentation') await this.installSegmentation(job);
        else if (step === 'embedding') await this.installEmbedding(job);
        else await this.check(job);
      }
      if (!this.settings.voice.diarization) this.settings.setVoice({ diarization: true });
      job.finish('success');
      this.prepare({ force: true });
    } catch (err) {
      if (job.abort.signal.aborted) job.finish('cancelled', () => t().voiceCancelled);
      else job.finish('failed', err instanceof DiarizationError ? err.render : () => (err as Error).message);
    }
  }

  private async installEngine(job: DiarizationInstallJob, build: SherpaBuild): Promise<void> {
    const dir = join(this.host.dir, 'engine');
    mkdirSync(dir, { recursive: true });
    const archive = join(dir, build.asset);
    const url = `${this.host.engineBaseUrl.replace(/\/+$/, '')}/${build.asset}`;
    job.append(`${url}\n`);
    await this.download(job, url, archive, build.size, build.sha256, build.asset);

    const unpacked = join(dir, `${SHERPA_TAG}.tmp`);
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
    if (r.code !== 0 || !fileExists(join(unpacked, build.bin))) {
      rmSync(unpacked, { recursive: true, force: true });
      const detail = tail(r.stderr || r.stdout, 400) || `${build.bin} missing`;
      throw new DiarizationError(() => t().voiceExtractFailed(detail));
    }
    const target = this.engineDir();
    rmSync(target, { recursive: true, force: true });
    renameSync(unpacked, target);
    if (this.host.platform !== 'win32') chmodSync(join(target, build.bin), 0o755);
  }

  private async installSegmentation(job: DiarizationInstallJob): Promise<void> {
    const dir = this.modelsDir();
    mkdirSync(dir, { recursive: true });
    const archive = join(dir, SEGMENTATION_MODEL.asset);
    job.append(`${this.host.segmentationUrl}\n`);
    await this.download(
      job,
      this.host.segmentationUrl,
      archive,
      SEGMENTATION_MODEL.size,
      SEGMENTATION_MODEL.sha256,
      SEGMENTATION_MODEL.asset,
    );

    const unpacked = join(dir, 'pyannote.tmp');
    rmSync(unpacked, { recursive: true, force: true });
    mkdirSync(unpacked, { recursive: true });
    job.append(`$ tar -xf ${SEGMENTATION_MODEL.asset}\n`);
    const r = await this.host.run({
      bin: 'tar',
      args: ['-xf', archive, '-C', unpacked],
      env: this.host.env,
      signal: job.abort.signal,
      timeoutMs: 5 * 60 * 1000,
    });
    rmSync(archive, { force: true });
    const extracted = join(unpacked, SEGMENTATION_MODEL.modelInside);
    if (r.aborted) {
      rmSync(unpacked, { recursive: true, force: true });
      throw new Error('aborted');
    }
    if (r.code !== 0 || !fileExists(extracted)) {
      rmSync(unpacked, { recursive: true, force: true });
      const detail = tail(r.stderr || r.stdout, 400) || `${SEGMENTATION_MODEL.modelInside} missing`;
      throw new DiarizationError(() => t().voiceExtractFailed(detail));
    }
    renameSync(extracted, this.segmentationPath());
    rmSync(unpacked, { recursive: true, force: true });
  }

  private async installEmbedding(job: DiarizationInstallJob): Promise<void> {
    mkdirSync(this.modelsDir(), { recursive: true });
    job.append(`${this.host.embeddingUrl}\n`);
    await this.download(
      job,
      this.host.embeddingUrl,
      this.embeddingPath(),
      EMBEDDING_MODEL.size,
      EMBEDDING_MODEL.sha256,
      EMBEDDING_MODEL.asset,
    );
  }

  private async check(job: DiarizationInstallJob): Promise<void> {
    const bin = this.binPath();
    if (!bin || !fileExists(bin) || !this.hasSegmentation() || !this.hasEmbedding()) {
      throw new DiarizationError(() => t().voiceNotReady);
    }
    job.append(`$ ${bin} --help\n`);
    const r = await this.host.run({
      bin,
      args: ['--help'],
      env: this.execEnv(),
      signal: job.abort.signal,
      timeoutMs: 30_000,
    });
    if (r.aborted) throw new Error('aborted');
    const out = `${r.stdout}${r.stderr}`;
    if (r.code !== 0 && !/usage/i.test(out)) {
      const detail = tail(out, 400) || `exit ${r.code}`;
      throw new DiarizationError(() => t().voiceEngineBroken(detail));
    }
  }

  private async download(
    job: DiarizationInstallJob,
    url: string,
    dest: string,
    bytes: number,
    sha256: string,
    name: string,
  ): Promise<void> {
    const signal = job.abort.signal;
    const part = `${dest}.part`;
    job.startDownload(bytes);
    let res: Response;
    try {
      res = await this.host.fetch(url, { signal });
    } catch (err) {
      if (signal.aborted) throw err;
      const detail = (err as Error).message;
      throw new DiarizationError(() => t().voiceDownloadFailed(name, detail));
    }
    if (!res.ok || !res.body) throw new DiarizationError(() => t().voiceDownloadFailed(name, `HTTP ${res.status}`));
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
      throw new DiarizationError(() => t().voiceDownloadFailed(name, detail));
    }
    if (received !== bytes || hash.digest('hex') !== sha256) {
      rmSync(part, { force: true });
      throw new DiarizationError(() => t().voiceChecksumMismatch(name));
    }
    renameSync(part, dest);
  }
}
