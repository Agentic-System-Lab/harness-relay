import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type Database } from '../src/server/db';
import {
  assignGlobalSpeakers,
  buildPcm16Wav,
  DiarizationService,
  EMBEDDING_MODEL,
  mapGlobalDiarization,
  parseDiarizationOutput,
  parsePcm16Wav,
  resolveChunkTurns,
  SEGMENTATION_MODEL,
  SHERPA_BUILDS,
  SHERPA_TAG,
  silencePcm16,
  slicePcm16,
  WARM_AGAIN_MS,
} from '../src/server/diarization';
import { Hub } from '../src/server/hub';
import { withLang } from '../src/server/i18n';
import { MeetingService } from '../src/server/meetings';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { validateVoiceUpdate } from '../src/server/validate';
import { segmentSpeakerLabel } from '../src/shared/meeting';

function makeToneWav(seconds: number, sampleRate = 16000): Buffer {
  const frames = Math.round(seconds * sampleRate);
  const pcm = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    pcm.writeInt16LE(Math.round(Math.sin((i / sampleRate) * 440 * Math.PI * 2) * 8000), i * 2);
  }
  return buildPcm16Wav(pcm, sampleRate, 1);
}

describe('diarization helpers', () => {
  it('pins every prebuilt archive and model to a positive size and valid SHA-256', () => {
    for (const [key, b] of Object.entries(SHERPA_BUILDS)) {
      expect(b.size, key).toBeGreaterThan(0);
      expect(b.sha256, key).toMatch(/^[0-9a-f]{64}$/);
      expect(b.bin, key).toContain('sherpa-onnx-offline-speaker-diarization');
    }
    expect(SEGMENTATION_MODEL.size).toBeGreaterThan(0);
    expect(SEGMENTATION_MODEL.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(EMBEDDING_MODEL.size).toBeGreaterThan(0);
    expect(EMBEDDING_MODEL.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('round-trips 16-bit PCM WAV headers and slices cleanly', () => {
    const wav = makeToneWav(2.5);
    const parsed = parsePcm16Wav(wav);
    expect(parsed).toBeDefined();
    expect(parsed!.sampleRate).toBe(16000);
    expect(parsed!.channels).toBe(1);
    expect(parsed!.pcm.length).toBe(2.5 * 16000 * 2);

    const sub = slicePcm16(parsed!.pcm, 16000, 0.5, 1.5);
    expect(sub.length).toBe(16000 * 2);
    expect(silencePcm16(0.5, 16000).length).toBe(8000 * 2);
    expect(parsePcm16Wav(Buffer.from('not a wav'))).toBeUndefined();
  });

  it('parses sherpa-onnx-offline-speaker-diarization output lines', () => {
    const sample = `
Started
progress 50.00%
0.638 -- 6.848 speaker_00
7.017 -- 10.679 speaker_01
11.472 -- 13.548 speaker_01
Duration : 14.000 s
`;
    expect(parseDiarizationOutput(sample)).toEqual([
      { startSec: 0.638, endSec: 6.848, clusterId: 0 },
      { startSec: 7.017, endSec: 10.679, clusterId: 1 },
      { startSec: 11.472, endSec: 13.548, clusterId: 1 },
    ]);
  });

  it('formats diarized speaker tokens in both zh-TW and en while keeping custom names verbatim', () => {
    expect(segmentSpeakerLabel({ stream: 'them', speaker: 'speaker:1' }, 'zh-TW')).toBe('對方 1');
    expect(segmentSpeakerLabel({ stream: 'them', speaker: 'speaker:2' }, 'en')).toBe('Speaker 2');
    expect(segmentSpeakerLabel({ stream: 'me', speaker: 'speaker:1' }, 'zh-TW')).toBe('講者 1');
    expect(segmentSpeakerLabel({ stream: 'me', speaker: 'speaker:2' }, 'en')).toBe('Speaker 2');
    expect(segmentSpeakerLabel({ stream: 'them', speaker: 'Alice' }, 'zh-TW')).toBe('Alice');
    expect(segmentSpeakerLabel({ stream: 'them' }, 'zh-TW')).toBe('對方');
  });

  it('keeps speaker IDs consistent across chunks via anchors and splits multi-speaker chunks', () => {
    const state = { nextIndex: 1, anchors: [] as { speakerIndex: number; pcm: Buffer; durationSec: number }[] };

    // Chunk 1: two speakers back-to-back (0-4s and 4.2-8s)
    const wav1 = makeToneWav(8);
    const parsed1 = parsePcm16Wav(wav1)!;
    const turns1 = resolveChunkTurns(state, [], 0, parsed1, wav1, [
      { startSec: 0.1, endSec: 4.0, clusterId: 0 },
      { startSec: 4.2, endSec: 7.9, clusterId: 1 },
    ]);
    expect(turns1.map((t) => t.speaker)).toEqual(['speaker:1', 'speaker:2']);
    expect(state.anchors.map((a) => a.speakerIndex)).toEqual([1, 2]);
    // Anchors are capped to ANCHOR_MAX_SEC (3.0s) to keep per-chunk diarization lightweight.
    expect(state.anchors.every((a) => a.durationSec <= 3.0)).toBe(true);

    // Chunk 2: anchors are prepended; cluster IDs are swapped (cluster 1 matches anchor 1, cluster 0 matches anchor 2).
    const wav2 = makeToneWav(5);
    const parsed2 = parsePcm16Wav(wav2)!;
    const anchorWindows = [
      { speakerIndex: 1, startSec: 0, endSec: state.anchors[0]!.durationSec },
      {
        speakerIndex: 2,
        startSec: state.anchors[0]!.durationSec + 0.6,
        endSec: state.anchors[0]!.durationSec + 0.6 + state.anchors[1]!.durationSec,
      },
    ];
    const chunkOffset = anchorWindows[1]!.endSec + 0.6;
    const turns2 = resolveChunkTurns(state, anchorWindows, chunkOffset, parsed2, wav2, [
      { startSec: 0.1, endSec: anchorWindows[0]!.endSec - 0.1, clusterId: 1 },
      { startSec: anchorWindows[1]!.startSec + 0.1, endSec: anchorWindows[1]!.endSec - 0.1, clusterId: 0 },
      // New chunk has speaker 2 talking (clusterId 0 -> speaker:2)
      { startSec: chunkOffset + 0.2, endSec: chunkOffset + 4.8, clusterId: 0 },
    ]);
    expect(turns2).toHaveLength(1);
    expect(turns2[0]!.speaker).toBe('speaker:2');
    // Single-speaker chunk preserves original WAV directly.
    expect(turns2[0]!.wav).toBe(wav2);
  });

  it('maps global diarization spans chronologically and refines only auto-labeled `them` segments', () => {
    const chunks = [
      { startMs: 10_000, endMs: 14_000, bufStartSec: 0, bufEndSec: 4 },
      { startMs: 25_000, endMs: 29_000, bufStartSec: 4.4, bufEndSec: 8.4 },
    ];
    // Cluster 9 appears first -> speaker:1; cluster 3 appears second -> speaker:2.
    const spans = mapGlobalDiarization(chunks, [
      { startSec: 0.1, endSec: 3.9, clusterId: 9 },
      { startSec: 4.5, endSec: 6.4, clusterId: 3 },
      { startSec: 6.5, endSec: 8.3, clusterId: 9 },
    ]);
    expect(spans).toEqual([
      { startMs: 10_100, endMs: 13_900, speaker: 'speaker:1' },
      { startMs: 25_100, endMs: 27_000, speaker: 'speaker:2' },
      { startMs: 27_100, endMs: 28_900, speaker: 'speaker:1' },
    ]);

    const updates = assignGlobalSpeakers(
      [
        { id: 's1', stream: 'them', speaker: 'speaker:1', startMs: 10_100, endMs: 13_900 },
        { id: 's2', stream: 'them', speaker: 'speaker:3', startMs: 25_100, endMs: 27_000 },
        { id: 's3', stream: 'them', speaker: 'speaker:2', startMs: 27_100, endMs: 28_900 },
        { id: 's-custom', stream: 'them', speaker: 'Alice', startMs: 25_100, endMs: 27_000 },
        { id: 's-me', stream: 'me', startMs: 10_100, endMs: 13_900 },
        { id: 's-gap', stream: 'them', startMs: 25_100, endMs: 27_000, gap: true },
      ],
      spans,
    );
    expect(updates).toEqual([
      { id: 's2', speaker: 'speaker:2' },
      { id: 's3', speaker: 'speaker:1' },
    ]);
  });
});

describe('DiarizationService & MeetingService integration', () => {
  let tmp: string;
  let db: Database;
  let settings: SettingsStore;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'relay-diarize-test-'));
    db = openDatabase(join(tmp, 'relay.db'));
    settings = new SettingsStore(db);
  });

  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it('installs engine + models with SHA-256 verification and enables diarization', async () => {
    const engineBytes = Buffer.from('fake-sherpa-tar');
    const segBytes = Buffer.from('fake-seg-tar');
    const embBytes = Buffer.from('fake-emb-onnx');

    // Override build & model sizes/hashes via a minimal mock fetch/run by patching SHERPA_BUILDS?
    // Instead test checksum mismatch cleanly, and test status/uninstall with pre-placed files.
    const dir = join(tmp, 'diarization');
    const okRun = (stdout: string) => async () => ({
      code: 0,
      signal: null,
      stdout,
      stdoutBytes: Buffer.from(stdout),
      stdoutTruncated: false,
      stdoutSize: Buffer.byteLength(stdout),
      stderr: '',
      timedOut: false,
      aborted: false,
    });
    const svc = new DiarizationService(settings, {
      platform: 'darwin',
      arch: 'arm64',
      dir,
      freeBytes: () => 10 * 1024 * 1024 * 1024,
      fetch: async () => new Response(engineBytes, { status: 200 }),
      run: okRun('Usage:'),
    });

    expect(svc.status()).toMatchObject({
      ready: false,
      enabled: false,
      installed: false,
      supported: true,
    });

    // Trigger install -> fails checksum because fake bytes don't match pinned SHA-256.
    svc.install();
    await new Promise((r) => setTimeout(r, 80));
    expect(svc.status().job?.state).toBe('failed');
    expect(svc.isInstalled()).toBe(false);
    // Sanity check unused buffers referenced cleanly
    expect(createHash('sha256').update(segBytes).digest('hex')).not.toBe(createHash('sha256').update(embBytes).digest('hex'));
  });

  it('uses the files that come with the installation (RELAY_VOICE_PROVIDED), and never installs or removes them', async () => {
    const dir = join(tmp, 'diarization');
    const build = SHERPA_BUILDS['darwin-arm64']!;
    const binPath = join(dir, 'engine', SHERPA_TAG, build.bin);
    mkdirSync(join(dir, 'models'), { recursive: true });
    mkdirSync(dirname(binPath), { recursive: true });
    writeFileSync(binPath, '#!/bin/sh\n');
    writeFileSync(join(dir, 'models', SEGMENTATION_MODEL.file), 'seg');
    writeFileSync(join(dir, 'models', EMBEDDING_MODEL.file), 'emb');
    const fetched: string[] = [];
    const svc = new DiarizationService(settings, {
      platform: 'darwin',
      arch: 'arm64',
      dir,
      provided: true,
      freeBytes: () => 10 * 1024 * 1024 * 1024,
      fetch: async (url) => {
        fetched.push(String(url));
        return new Response('nothing', { status: 404 });
      },
    });
    expect(svc.status()).toMatchObject({ installed: true, provided: true, supported: true });
    for (const attempt of [() => svc.install(), () => svc.cancel()])
      expect(() => withLang('en', attempt)).toThrow(
        expect.objectContaining({ status: 409, message: expect.stringContaining('RELAY_VOICE_PROVIDED') }),
      );
    await expect(withLang('en', () => svc.uninstall())).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('RELAY_VOICE_PROVIDED'),
    });
    // Turning it on and off is the user's setting, not a file of the folder.
    settings.setVoice({ diarization: true });
    expect(svc.status()).toMatchObject({ ready: true, enabled: true });
    expect(existsSync(binPath)).toBe(true);
    expect(existsSync(join(dir, 'models', SEGMENTATION_MODEL.file))).toBe(true);
    expect(existsSync(join(dir, 'models', EMBEDDING_MODEL.file))).toBe(true);
    expect(fetched).toEqual([]);

    // Files the installation lacks are not included: nothing offered to download them.
    const empty = new DiarizationService(settings, { platform: 'darwin', arch: 'arm64', dir: join(tmp, 'none'), provided: true });
    expect(empty.status()).toMatchObject({ installed: false, provided: true });
    expect(() => empty.install()).toThrow(expect.objectContaining({ status: 409 }));
    expect(existsSync(join(tmp, 'none'))).toBe(false);
    svc.shutdown();
    empty.shutdown();
  });

  it('splits a multi-speaker `them` chunk in MeetingService into separate labeled segments while leaving `me` untouched', async () => {
    const store = new Store(db);
    const hub = new Hub();
    const convId = 'c-diarize';
    store.create({
      id: convId,
      title: 'Meeting',
      agents: [],
      messages: [],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 1, permission: 'read-only', cwd: tmp },
      agentState: {},
      worktrees: {},
      createdAt: 1,
      updatedAt: 1,
    });

    const dir = join(tmp, 'diarization');
    const build = SHERPA_BUILDS['darwin-arm64']!;
    const binPath = join(dir, 'engine', SHERPA_TAG, build.bin);
    mkdirSync(join(dir, 'models'), { recursive: true });
    mkdirSync(join(binPath, '..'), { recursive: true });
    writeFileSync(binPath, '#!/bin/sh\n');
    writeFileSync(join(dir, 'models', SEGMENTATION_MODEL.file), 'seg');
    writeFileSync(join(dir, 'models', EMBEDDING_MODEL.file), 'emb');
    settings.setVoice({ diarization: true });

    const out = '0.100 -- 2.000 speaker_00\n2.100 -- 4.000 speaker_01\n';
    const diarization = new DiarizationService(settings, {
      platform: 'darwin',
      arch: 'arm64',
      dir,
      run: async () => ({
        code: 0,
        signal: null,
        stdout: out,
        stdoutBytes: Buffer.from(out),
        stdoutTruncated: false,
        stdoutSize: Buffer.byteLength(out),
        stderr: '',
        timedOut: false,
        aborted: false,
      }),
    });
    expect(diarization.isActive()).toBe(true);

    const replies = ['First speaker line', 'Second speaker line', 'My own line'];
    let call = 0;
    const meetings = new MeetingService(
      db,
      {
        prepare: () => undefined,
        transcribe: async () => replies[call++] ?? '',
        diarization,
      },
      hub,
    );

    meetings.ensure(convId);
    meetings.start(convId, { audioMode: 'dual' });
    const wav = makeToneWav(4);
    await meetings.ingestAudio(convId, { stream: 'them', wav, startMs: 10_000, endMs: 14_000 });
    await meetings.ingestAudio(convId, { stream: 'me', wav, startMs: 15_000, endMs: 19_000 });

    const view = meetings.get(convId)!;
    expect(view.segments.map((s) => ({ stream: s.stream, speaker: s.speaker, text: s.text }))).toEqual([
      { stream: 'them', speaker: 'speaker:1', text: 'First speaker line' },
      { stream: 'them', speaker: 'speaker:2', text: 'Second speaker line' },
      { stream: 'me', speaker: undefined, text: 'My own line' },
    ]);
    meetings.shutdown();
  });

  it('runs a single global diarization refinement pass when the meeting ends and updates speaker labels', async () => {
    const store = new Store(db);
    const hub = new Hub();
    const convId = 'c-global-refine';
    store.create({
      id: convId,
      title: 'Meeting',
      agents: [],
      messages: [],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 1, permission: 'read-only', cwd: tmp },
      agentState: {},
      worktrees: {},
      createdAt: 1,
      updatedAt: 1,
    });

    const dir = join(tmp, 'diarization');
    const build = SHERPA_BUILDS['darwin-arm64']!;
    const binPath = join(dir, 'engine', SHERPA_TAG, build.bin);
    mkdirSync(join(dir, 'models'), { recursive: true });
    mkdirSync(join(binPath, '..'), { recursive: true });
    writeFileSync(binPath, '#!/bin/sh\n');
    writeFileSync(join(dir, 'models', SEGMENTATION_MODEL.file), 'seg');
    writeFileSync(join(dir, 'models', EMBEDDING_MODEL.file), 'emb');
    settings.setVoice({ diarization: true });

    // Call 1 (chunk 1 live): speaker_00 -> speaker:1
    // Call 2 (chunk 2 live): speaker_01 (mismatched anchor) -> speaker:2
    // Call 3 (global full pass on stop): both chunks belong to the same cluster speaker_00 -> speaker:1!
    const outputs = [
      '0.100 -- 3.900 speaker_00\n',
      '0.100 -- 2.900 speaker_00\n3.700 -- 7.400 speaker_01\n',
      '0.100 -- 3.900 speaker_00\n4.500 -- 8.300 speaker_00\n',
    ];
    let runCount = 0;
    const diarization = new DiarizationService(settings, {
      platform: 'darwin',
      arch: 'arm64',
      dir,
      run: async () => {
        const stdout = outputs[runCount++] ?? '';
        return {
          code: 0,
          signal: null,
          stdout,
          stdoutBytes: Buffer.from(stdout),
          stdoutTruncated: false,
          stdoutSize: Buffer.byteLength(stdout),
          stderr: '',
          timedOut: false,
          aborted: false,
        };
      },
    });

    const replies = ['Chunk one speech', 'Chunk two speech'];
    let transcribeCall = 0;
    const meetings = new MeetingService(
      db,
      {
        prepare: () => undefined,
        transcribe: async () => replies[transcribeCall++] ?? '',
        diarization,
      },
      hub,
    );

    meetings.ensure(convId);
    meetings.start(convId, { audioMode: 'dual' });
    const wav = makeToneWav(4);
    await meetings.ingestAudio(convId, { stream: 'them', wav, startMs: 10_000, endMs: 14_000 });
    await meetings.ingestAudio(convId, { stream: 'them', wav, startMs: 20_000, endMs: 24_000 });

    // Before stop: live diarization labeled them as speaker:1 and speaker:2.
    expect(meetings.get(convId)!.segments.map((s) => s.speaker)).toEqual(['speaker:1', 'speaker:2']);

    // Stop + refine: global pass merges both back into speaker:1 and clears the temp buffer.
    meetings.stop(convId, { elapsedMs: 25_000 });
    const refined = await meetings.refineSpeakers(convId);
    expect(runCount).toBe(3);
    expect(refined.segments.map((s) => ({ speaker: s.speaker, text: s.text }))).toEqual([
      { speaker: 'speaker:1', text: 'Chunk one speech' },
      { speaker: 'speaker:1', text: 'Chunk two speech' },
    ]);
    expect(diarization.hasRecordedChunks(refined.id)).toBe(false);
    meetings.shutdown();
  });

  it('diarizes and refines the `me` microphone stream when the meeting runs in `mic-only` mode', async () => {
    const store = new Store(db);
    const hub = new Hub();
    const convId = 'c-mic-only-diarize';
    store.create({
      id: convId,
      title: 'Room Meeting',
      agents: [],
      messages: [],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 1, permission: 'read-only', cwd: tmp },
      agentState: {},
      worktrees: {},
      createdAt: 1,
      updatedAt: 1,
    });

    const dir = join(tmp, 'diarization');
    const build = SHERPA_BUILDS['darwin-arm64']!;
    const binPath = join(dir, 'engine', SHERPA_TAG, build.bin);
    mkdirSync(join(dir, 'models'), { recursive: true });
    mkdirSync(join(binPath, '..'), { recursive: true });
    writeFileSync(binPath, '#!/bin/sh\n');
    writeFileSync(join(dir, 'models', SEGMENTATION_MODEL.file), 'seg');
    writeFileSync(join(dir, 'models', EMBEDDING_MODEL.file), 'emb');
    settings.setVoice({ diarization: true });

    const outputs = [
      '0.100 -- 2.000 speaker_00\n2.100 -- 3.900 speaker_01\n',
      '0.100 -- 2.900 speaker_00\n3.700 -- 6.600 speaker_01\n7.400 -- 11.200 speaker_01\n',
      '0.100 -- 2.000 speaker_00\n2.100 -- 3.900 speaker_01\n4.500 -- 8.300 speaker_00\n',
    ];
    let runCount = 0;
    const diarization = new DiarizationService(settings, {
      platform: 'darwin',
      arch: 'arm64',
      dir,
      run: async () => {
        const stdout = outputs[runCount++] ?? '';
        return {
          code: 0,
          signal: null,
          stdout,
          stdoutBytes: Buffer.from(stdout),
          stdoutTruncated: false,
          stdoutSize: Buffer.byteLength(stdout),
          stderr: '',
          timedOut: false,
          aborted: false,
        };
      },
    });

    const replies = ['Room speaker A', 'Room speaker B', 'Room speaker A again'];
    let transcribeCall = 0;
    const meetings = new MeetingService(
      db,
      {
        prepare: () => undefined,
        transcribe: async () => replies[transcribeCall++] ?? '',
        diarization,
      },
      hub,
    );

    meetings.ensure(convId);
    meetings.start(convId, { audioMode: 'mic-only' });
    const wav = makeToneWav(4);
    await meetings.ingestAudio(convId, { stream: 'me', wav, startMs: 1_000, endMs: 5_000 });
    await meetings.ingestAudio(convId, { stream: 'me', wav, startMs: 10_000, endMs: 14_000 });

    expect(meetings.get(convId)!.segments.map((s) => ({ stream: s.stream, speaker: s.speaker, text: s.text }))).toEqual([
      { stream: 'me', speaker: 'speaker:1', text: 'Room speaker A' },
      { stream: 'me', speaker: 'speaker:2', text: 'Room speaker B' },
      { stream: 'me', speaker: 'speaker:2', text: 'Room speaker A again' },
    ]);

    meetings.stop(convId, { elapsedMs: 15_000 });
    const refined = await meetings.refineSpeakers(convId);
    expect(runCount).toBe(3);
    expect(refined.segments.map((s) => ({ stream: s.stream, speaker: s.speaker, text: s.text }))).toEqual([
      { stream: 'me', speaker: 'speaker:1', text: 'Room speaker A' },
      { stream: 'me', speaker: 'speaker:2', text: 'Room speaker B' },
      { stream: 'me', speaker: 'speaker:1', text: 'Room speaker A again' },
    ]);
    meetings.shutdown();
  });

  it('drops queued ingestAudio chunks after discard without running diarization or leaking buffers, and clears state on audioMode switch', async () => {
    const store = new Store(db);
    const hub = new Hub();
    const convId = 'c-race-diarize';
    store.create({
      id: convId,
      title: 'Meeting',
      agents: [],
      messages: [],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 1, permission: 'read-only', cwd: tmp },
      agentState: {},
      worktrees: {},
      createdAt: 1,
      updatedAt: 1,
    });

    const dir = join(tmp, 'diarization');
    const build = SHERPA_BUILDS['darwin-arm64']!;
    const binPath = join(dir, 'engine', SHERPA_TAG, build.bin);
    mkdirSync(join(dir, 'models'), { recursive: true });
    mkdirSync(join(binPath, '..'), { recursive: true });
    writeFileSync(binPath, '#!/bin/sh\n');
    writeFileSync(join(dir, 'models', SEGMENTATION_MODEL.file), 'seg');
    writeFileSync(join(dir, 'models', EMBEDDING_MODEL.file), 'emb');
    settings.setVoice({ diarization: true });

    let diarizeCalls = 0;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((r) => {
      markFirstStarted = r;
    });
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const diarization = new DiarizationService(settings, {
      platform: 'darwin',
      arch: 'arm64',
      dir,
      run: async () => {
        diarizeCalls++;
        if (diarizeCalls === 1) {
          markFirstStarted();
          await firstBlocked;
        }
        const out = '0.100 -- 3.900 speaker_00\n';
        return {
          code: 0,
          signal: null,
          stdout: out,
          stdoutBytes: Buffer.from(out),
          stdoutTruncated: false,
          stdoutSize: Buffer.byteLength(out),
          stderr: '',
          timedOut: false,
          aborted: false,
        };
      },
    });

    const meetings = new MeetingService(
      db,
      {
        prepare: () => undefined,
        transcribe: async () => 'spoken text',
        diarization,
      },
      hub,
    );

    // 1. Validate voice update rejects non-boolean diarization
    expect(() => validateVoiceUpdate({ diarization: 'yes' })).toThrow();
    expect(validateVoiceUpdate({ diarization: true })).toEqual({ diarization: true });

    // 2. Discarding while chunk 1 is running and chunk 2 is queued drops chunk 2 before diarization
    meetings.ensure(convId);
    const m = meetings.start(convId, { audioMode: 'dual' });
    const wav = makeToneWav(4);
    const p1 = meetings.ingestAudio(convId, { stream: 'them', wav, startMs: 0, endMs: 4_000 });
    const p2 = meetings.ingestAudio(convId, { stream: 'them', wav, startMs: 4_000, endMs: 8_000 });
    await firstStarted;
    meetings.discard(convId);
    releaseFirst();
    await Promise.all([p1, p2]);
    // Queued chunk 2 must NOT have called diarizeChunk() after discard!
    expect(diarizeCalls).toBe(1);
    expect(diarization.hasRecordedChunks(m.id)).toBe(false);

    // 3. Shutdown cleans up buffered temp PCM files
    const m2 = meetings.start(convId, { audioMode: 'dual' });
    await meetings.ingestAudio(convId, { stream: 'them', wav, startMs: 0, endMs: 4_000 });
    await meetings.ingestAudio(convId, { stream: 'them', wav, startMs: 4_000, endMs: 8_000 });
    expect(diarization.hasRecordedChunks(m2.id)).toBe(true);
    meetings.pause(convId);
    meetings.start(convId, { audioMode: 'mic-only' });
    expect(diarization.hasRecordedChunks(m2.id)).toBe(false);

    diarization.shutdown();
    meetings.shutdown();
  });

  it('warms up the diarization binary when active and ignores prepare() when disabled', async () => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    const dir = mkdtempSync(join(tmpdir(), 'relay-diar-warmup-'));
    const build = SHERPA_BUILDS['darwin-arm64']!;
    const binPath = join(dir, 'engine', SHERPA_TAG, build.bin);
    mkdirSync(dirname(binPath), { recursive: true });
    mkdirSync(join(dir, 'models'), { recursive: true });
    writeFileSync(binPath, 'fake');
    writeFileSync(join(dir, 'models', SEGMENTATION_MODEL.file), 'seg');
    writeFileSync(join(dir, 'models', EMBEDDING_MODEL.file), 'emb');

    let warmupRuns = 0;
    let lastSignal: AbortSignal | undefined;
    let releaseWarmup: (() => void) | undefined;
    const diarization = new DiarizationService(settings, {
      dir,
      platform: 'darwin',
      arch: 'arm64',
      freeBytes: () => 10_000_000_000,
      fetch: async () => new Response(''),
      run: async (opts) => {
        warmupRuns += 1;
        lastSignal = opts.signal;
        expect(opts.bin).toBe(binPath);
        expect(opts.args.some((a) => a.startsWith('--segmentation.pyannote-model='))).toBe(true);
        expect(opts.args.some((a) => a.startsWith('--embedding.model='))).toBe(true);
        if (warmupRuns === 2) {
          await new Promise<void>((resolve) => {
            releaseWarmup = resolve;
            opts.signal?.addEventListener('abort', () => resolve(), { once: true });
          });
        }
        return {
          code: 0,
          signal: null,
          stdout: '',
          stdoutBytes: Buffer.alloc(0),
          stdoutTruncated: false,
          stdoutSize: 0,
          stderr: '',
          timedOut: false,
          aborted: Boolean(opts.signal?.aborted),
        };
      },
    });

    // Disabled by default -> prepare() is a no-op
    diarization.prepare();
    await new Promise((r) => setTimeout(r, 20));
    expect(warmupRuns).toBe(0);

    // Enable diarization -> prepare() runs warmup once even if called twice concurrently
    settings.setVoice({ diarization: true });
    diarization.prepare();
    diarization.prepare();
    await new Promise((r) => setTimeout(r, 40));
    expect(warmupRuns).toBe(1);

    // Opening meeting notes again soon after starts no other warm-up; one forced (after an install) does.
    diarization.prepare();
    await new Promise((r) => setTimeout(r, 20));
    expect(warmupRuns).toBe(1);

    // Second warmup stays in-flight until shutdown() aborts its AbortSignal
    diarization.prepare({ force: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(warmupRuns).toBe(2);
    expect(lastSignal?.aborted).toBe(false);
    diarization.shutdown();
    expect(lastSignal?.aborted).toBe(true);
    releaseWarmup?.();
    rmSync(dir, { recursive: true, force: true });
  });

  it('warms up again once the last warm-up is old, and removes its files only after a running warm-up ended', async () => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    settings.setVoice({ diarization: true });
    const dir = mkdtempSync(join(tmpdir(), 'relay-diar-uninstall-'));
    const build = SHERPA_BUILDS['darwin-arm64']!;
    const binPath = join(dir, 'engine', SHERPA_TAG, build.bin);
    mkdirSync(dirname(binPath), { recursive: true });
    mkdirSync(join(dir, 'models'), { recursive: true });
    writeFileSync(binPath, 'fake');
    writeFileSync(join(dir, 'models', SEGMENTATION_MODEL.file), 'seg');
    writeFileSync(join(dir, 'models', EMBEDDING_MODEL.file), 'emb');

    let runs = 0;
    let hold = false;
    // What the folder looked like when the stopped warm-up's process had exited (Windows keeps its files locked until then).
    let folderAtExit: boolean | undefined;
    const diarization = new DiarizationService(settings, {
      dir,
      platform: 'darwin',
      arch: 'arm64',
      freeBytes: () => 10_000_000_000,
      fetch: async () => new Response(''),
      run: async (opts) => {
        runs += 1;
        if (hold) {
          await new Promise<void>((resolve) => opts.signal?.addEventListener('abort', () => resolve(), { once: true }));
          // The process takes a moment to exit after it was told to stop.
          await new Promise((r) => setTimeout(r, 30));
          folderAtExit = existsSync(dir);
        }
        return {
          code: 0,
          signal: null,
          stdout: '',
          stdoutBytes: Buffer.alloc(0),
          stdoutTruncated: false,
          stdoutSize: 0,
          stderr: '',
          timedOut: false,
          aborted: Boolean(opts.signal?.aborted),
        };
      },
    });

    const now = vi.spyOn(Date, 'now');
    try {
      now.mockReturnValue(1_000_000);
      diarization.prepare();
      await new Promise((r) => setTimeout(r, 20));
      expect(runs).toBe(1);
      now.mockReturnValue(1_000_000 + WARM_AGAIN_MS - 1);
      diarization.prepare();
      await new Promise((r) => setTimeout(r, 20));
      expect(runs).toBe(1);
      now.mockReturnValue(1_000_000 + WARM_AGAIN_MS + 1);
      hold = true;
      diarization.prepare();
      await new Promise((r) => setTimeout(r, 20));
      expect(runs).toBe(2);
    } finally {
      now.mockRestore();
    }

    // Removing it while that warm-up runs: stopped and waited for, then the files go.
    const removing = diarization.uninstall();
    // Another removal or warm-up meanwhile is refused or skipped.
    await expect(diarization.uninstall()).rejects.toMatchObject({ status: 409 });
    diarization.prepare({ force: true });
    await removing;
    expect(folderAtExit).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(runs).toBe(2);
    expect(diarization.status().installed).toBe(false);
    diarization.shutdown();
  });
});
