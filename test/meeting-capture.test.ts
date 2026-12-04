// MeetingCaptureSession (src/web/meetingCapture.ts) against fake browser media APIs: which sources it asks
// for and in what order, when missing system audio is fatal or only a warning, which display tracks it keeps
// (disabled) or stops, what happens when the shared audio ends, and what stop() releases. Tests run without
// a DOM: the browser globals are stubbed for each test and restored after it, and the API module is mocked.
import type { Mock } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => ({
  meetingAudio: vi.fn(async (_convId: string, _body: unknown) => ({})),
  meetingGap: vi.fn(async (_convId: string, _body: unknown) => ({})),
  renewMeetingLease: vi.fn(async (_convId: string, _body: unknown) => ({ meeting: { status: 'recording' } })),
}));

vi.mock('../src/web/api', () => ({ api: apiMock }));

import { MEETING_LIMITS } from '../src/shared/types';
import { type CaptureOptions, type CaptureWarning, MeetingCaptureError, MeetingCaptureSession } from '../src/web/meetingCapture';

const ELECTRON_MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HarnessRelay/2026.12.5 Chrome/138.0.7204.97 Electron/37.2.0 Safari/537.36';
const CHROME_MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';

type Listener = () => void;

class FakeTrack {
  readyState: 'live' | 'ended';
  enabled = true;
  stopped = false;
  private readonly listeners: Record<string, Listener[]> = {};

  constructor(
    readonly kind: 'audio' | 'video',
    readyState: 'live' | 'ended' = 'live',
  ) {
    this.readyState = readyState;
  }

  /** As MediaStreamTrack.stop(): the track ends without firing `ended`. */
  stop(): void {
    this.stopped = true;
    this.readyState = 'ended';
  }

  addEventListener(type: string, fn: Listener): void {
    (this.listeners[type] ??= []).push(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
  }

  /** What the browser does when the source goes away (the user stops sharing): the track ends, then `ended` fires. */
  end(): void {
    this.readyState = 'ended';
    for (const fn of this.listeners.ended ?? []) fn();
  }
}

class FakeMediaStream {
  private readonly tracks: FakeTrack[];

  constructor(tracks: FakeTrack[] = []) {
    this.tracks = [...tracks];
  }

  getTracks(): FakeTrack[] {
    return [...this.tracks];
  }

  getAudioTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }

  getVideoTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }
}

class FakeNode {
  readonly connections: unknown[] = [];
  disconnected = false;

  connect(to: unknown): unknown {
    this.connections.push(to);
    return to;
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeGain extends FakeNode {
  readonly gain = { value: 1 };
}

class FakeSource extends FakeNode {
  constructor(readonly media: FakeMediaStream) {
    super();
  }
}

class FakeScriptProcessor extends FakeNode {
  onaudioprocess: ((ev: unknown) => void) | null = null;
}

class FakeWorkletNode extends FakeNode {
  readonly port: { onmessage: ((ev: { data: unknown }) => void) | null } = { onmessage: null };

  constructor(
    readonly context: FakeAudioContext,
    readonly processorName: string,
    readonly options: unknown,
  ) {
    super();
    env.worklets.push(this);
  }
}

class FakeAudioContext {
  state: 'suspended' | 'running' | 'closed' = 'suspended';
  readonly sampleRate = 48_000;
  readonly destination = new FakeNode();
  onstatechange: (() => void) | null = null;
  readonly sources: FakeSource[] = [];
  readonly gains: FakeGain[] = [];
  readonly processors: FakeScriptProcessor[] = [];
  readonly audioWorklet = {
    addModule: vi.fn(async (_url: string) => {
      if (env.workletFails) throw new Error('AudioWorklet module blocked');
    }),
  };
  readonly resume = vi.fn(async () => {
    env.calls.push('resume');
    if (this.state !== 'closed') this.state = 'running';
  });
  readonly close = vi.fn(async () => {
    this.state = 'closed';
  });

  constructor() {
    env.calls.push('new AudioContext');
    env.contexts.push(this);
  }

  createGain(): FakeGain {
    const gain = new FakeGain();
    this.gains.push(gain);
    return gain;
  }

  createMediaStreamSource(media: FakeMediaStream): FakeSource {
    const source = new FakeSource(media);
    this.sources.push(source);
    return source;
  }

  createScriptProcessor(): FakeScriptProcessor {
    const processor = new FakeScriptProcessor();
    this.processors.push(processor);
    return processor;
  }
}

class FakeVideo {
  muted = false;
  playsInline = false;
  srcObject: FakeMediaStream | null = null;
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  readonly play = vi.fn(async () => undefined);
}

class FakeWakeLock {
  readonly release = vi.fn(async () => undefined);
  addEventListener(): void {}
}

type MediaAnswer = FakeMediaStream | Error;

interface Env {
  /** The order the session created the audio context and asked for media. */
  calls: string[];
  contexts: FakeAudioContext[];
  worklets: FakeWorkletNode[];
  videos: FakeVideo[];
  wakeLocks: FakeWakeLock[];
  visibilityListeners: Set<Listener>;
  workletFails: boolean;
  getDisplayMedia: Mock<(opts: unknown) => Promise<FakeMediaStream>>;
  getUserMedia: Mock<(opts: unknown) => Promise<FakeMediaStream>>;
}

let env: Env;

interface BrowserSetup {
  /** What getDisplayMedia answers: a stream, or an error to reject with (the user cancelled the picker). */
  display?: MediaAnswer;
  /** What getUserMedia answers: a stream, or an error to reject with (the microphone refused). */
  mic?: MediaAnswer;
  userAgent?: string;
  /** False: a browser with neither AudioContext nor webkitAudioContext. */
  audioContext?: boolean;
  /** The PCM worklet's module fails to load (the ScriptProcessor fallback). */
  workletFails?: boolean;
}

function answer(value: MediaAnswer | undefined, what: string): FakeMediaStream {
  if (value instanceof Error) throw value;
  if (!value) throw new Error(`The test did not expect ${what}`);
  return value;
}

/** Stubs the browser globals the session uses; `afterEach` restores them. */
function installBrowser(setup: BrowserSetup = {}): Env {
  const calls: string[] = [];
  const visibilityListeners = new Set<Listener>();
  const videos: FakeVideo[] = [];
  const wakeLocks: FakeWakeLock[] = [];
  env = {
    calls,
    contexts: [],
    worklets: [],
    videos,
    wakeLocks,
    visibilityListeners,
    workletFails: setup.workletFails ?? false,
    getDisplayMedia: vi.fn(async (_opts: unknown) => {
      calls.push('getDisplayMedia');
      return answer(setup.display, 'getDisplayMedia');
    }),
    getUserMedia: vi.fn(async (_opts: unknown) => {
      calls.push('getUserMedia');
      return answer(setup.mic, 'getUserMedia');
    }),
  };
  vi.stubGlobal('window', {
    AudioContext: setup.audioContext === false ? undefined : FakeAudioContext,
    // Looked up when called, so that a test's fake timers drive the session's intervals too.
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  });
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    createElement: (tag: string) => {
      if (tag !== 'video') throw new Error(`The test did not expect <${tag}>`);
      const video = new FakeVideo();
      videos.push(video);
      return video;
    },
    addEventListener: (type: string, fn: Listener) => {
      if (type === 'visibilitychange') visibilityListeners.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      if (type === 'visibilitychange') visibilityListeners.delete(fn);
    },
  });
  vi.stubGlobal('navigator', {
    userAgent: setup.userAgent ?? ELECTRON_MAC_UA,
    mediaDevices: { getDisplayMedia: env.getDisplayMedia, getUserMedia: env.getUserMedia },
    wakeLock: {
      request: async () => {
        const lock = new FakeWakeLock();
        wakeLocks.push(lock);
        return lock;
      },
    },
  });
  vi.stubGlobal('MediaStream', FakeMediaStream);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  return env;
}

const shared = (...tracks: FakeTrack[]): FakeMediaStream => new FakeMediaStream(tracks);

const sessions: MeetingCaptureSession[] = [];

function newSession(sources: Pick<CaptureOptions, 'mic' | 'systemAudio' | 'captureScreen'>, initialElapsedMs = 0) {
  const handlers = {
    onLevels: vi.fn<(levels: { me: number; them: number }) => void>(),
    onWarning: vi.fn<(warning: CaptureWarning | null) => void>(),
    onError: vi.fn<(message: string) => void>(),
    onVideoEnded: vi.fn<() => void>(),
    onEndedBySystem: vi.fn<() => void>(),
  };
  const session = new MeetingCaptureSession({ convId: 'c1', initialElapsedMs, ...sources, ...handlers });
  sessions.push(session);
  return { session, ...handlers };
}

/** The error start() rejects with; fails the test when it resolves. */
async function startError(session: MeetingCaptureSession): Promise<unknown> {
  try {
    await session.start();
  } catch (err) {
    return err;
  }
  throw new Error('start() resolved');
}

function captureCode(err: unknown): string {
  expect(err).toBeInstanceOf(MeetingCaptureError);
  return (err as MeetingCaptureError).code;
}

/** Posts `blocks` blocks of steady speech-level audio from the PCM worklet, as its processor does. */
function speak(node: FakeWorkletNode, blocks: number): void {
  for (let i = 0; i < blocks; i++) node.port.onmessage?.({ data: new Float32Array(4096).fill(0.2) });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  for (const session of sessions.splice(0)) await session.stop({ flush: false });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('MeetingCaptureSession.start: what it refuses before asking for media', () => {
  it('refuses with no-source when neither the microphone nor system audio is selected, the screen alone being no source', async () => {
    const e = installBrowser({ display: shared(new FakeTrack('video')), mic: shared(new FakeTrack('audio')) });
    const { session, onWarning } = newSession({ mic: false, systemAudio: false, captureScreen: true });

    expect(captureCode(await startError(session))).toBe('no-source');
    // No audio context, no picker, no microphone prompt.
    expect(e.calls).toEqual([]);
    expect(onWarning).not.toHaveBeenCalled();
  });

  it('refuses with no-audio-context in a browser without AudioContext or webkitAudioContext', async () => {
    const e = installBrowser({ audioContext: false, display: shared(new FakeTrack('audio')), mic: shared(new FakeTrack('audio')) });
    const { session } = newSession({ mic: true, systemAudio: true, captureScreen: false });

    expect(captureCode(await startError(session))).toBe('no-audio-context');
    expect(e.getDisplayMedia).not.toHaveBeenCalled();
    expect(e.getUserMedia).not.toHaveBeenCalled();
  });
});

describe('MeetingCaptureSession.start: system audio missing', () => {
  it('fails with system-audio-denied when only system audio was asked for and the shared stream has no audio track', async () => {
    const video = new FakeTrack('video');
    const e = installBrowser({ display: shared(video) });
    const { session, onWarning } = newSession({ mic: false, systemAudio: true, captureScreen: false });

    expect(captureCode(await startError(session))).toBe('system-audio-denied');
    // Every display track stopped, so that the system's sharing indicator clears.
    expect(video.stopped).toBe(true);
    // Only the fatal error reports it: the warning is only cleared, never set to system-audio-denied.
    expect(onWarning.mock.calls).toEqual([[null]]);
    expect(e.getUserMedia).not.toHaveBeenCalled();
    expect(e.contexts[0]!.close).toHaveBeenCalledTimes(1);
  });

  it('treats an audio track that ended at once (how macOS refuses System Audio Recording) as no system audio', async () => {
    const video = new FakeTrack('video');
    const audio = new FakeTrack('audio', 'ended');
    installBrowser({ display: shared(video, audio) });
    const { session, onWarning } = newSession({ mic: false, systemAudio: true, captureScreen: false });

    expect(captureCode(await startError(session))).toBe('system-audio-denied');
    expect(video.stopped).toBe(true);
    expect(audio.stopped).toBe(true);
    expect(onWarning.mock.calls).toEqual([[null]]);
  });

  it('continues with the microphone alone and warns system-audio-denied when the microphone is on', async () => {
    const video = new FakeTrack('video');
    const mic = new FakeTrack('audio');
    const e = installBrowser({ display: shared(video), mic: shared(mic) });
    const { session, onWarning } = newSession({ mic: true, systemAudio: true, captureScreen: false });

    await expect(session.start()).resolves.toEqual({ audioMode: 'mic-only', hasScreen: false });
    expect(onWarning.mock.calls).toEqual([['system-audio-denied']]);
    expect(e.getUserMedia).toHaveBeenCalledTimes(1);
    // The unused share is stopped (the sharing indicator clears); the microphone keeps going.
    expect(video.stopped).toBe(true);
    expect(mic.stopped).toBe(false);
  });
});

describe('MeetingCaptureSession.start: the shared video track', () => {
  it('keeps the video track, only disabled, while system audio is captured without the screen', async () => {
    const video = new FakeTrack('video');
    const audio = new FakeTrack('audio');
    const e = installBrowser({ display: shared(video, audio) });
    const { session } = newSession({ mic: false, systemAudio: true, captureScreen: false });

    await expect(session.start()).resolves.toEqual({ audioMode: 'system-only', hasScreen: false });
    // Stopping it would end the display capture session and the loopback audio with it.
    expect(video.enabled).toBe(false);
    expect(video.stopped).toBe(false);
    expect(video.readyState).toBe('live');
    expect(audio.stopped).toBe(false);
    expect(e.videos).toHaveLength(0);
  });

  it('keeps the video track enabled and plays it in a muted video element when the screen is captured', async () => {
    const video = new FakeTrack('video');
    const audio = new FakeTrack('audio');
    const e = installBrowser({ display: shared(video, audio) });
    const { session } = newSession({ mic: false, systemAudio: true, captureScreen: true });

    await expect(session.start()).resolves.toEqual({ audioMode: 'system-only', hasScreen: true });
    expect(video.enabled).toBe(true);
    expect(video.stopped).toBe(false);
    expect(e.videos).toHaveLength(1);
    const element = e.videos[0]!;
    expect(element.muted).toBe(true);
    expect(element.srcObject?.getTracks()).toEqual([video]);
    expect(element.play).toHaveBeenCalledTimes(1);
  });
});

describe('MeetingCaptureSession.start: audio mode and the order it asks in', () => {
  it('records dual in the desktop app, asking for the shared screen before the microphone, with system audio included', async () => {
    const e = installBrowser({
      userAgent: ELECTRON_MAC_UA,
      display: shared(new FakeTrack('video'), new FakeTrack('audio')),
      mic: shared(new FakeTrack('audio')),
    });
    const { session, onWarning } = newSession({ mic: true, systemAudio: true, captureScreen: false });

    await expect(session.start()).resolves.toEqual({ audioMode: 'dual', hasScreen: false });
    // The context is unlocked within the gesture, and the picker comes first while the gesture is fresh.
    expect(e.calls).toEqual(['new AudioContext', 'resume', 'getDisplayMedia', 'getUserMedia']);
    expect(e.getDisplayMedia.mock.calls[0]![0]).toMatchObject({
      video: true,
      systemAudio: 'include',
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    expect(onWarning).not.toHaveBeenCalled();
  });

  it('records tab in a Chromium browser', async () => {
    installBrowser({
      userAgent: CHROME_MAC_UA,
      display: shared(new FakeTrack('video'), new FakeTrack('audio')),
      mic: shared(new FakeTrack('audio')),
    });
    const { session } = newSession({ mic: true, systemAudio: true, captureScreen: false });

    await expect(session.start()).resolves.toEqual({ audioMode: 'tab', hasScreen: false });
  });

  it('asks the picker for no audio when only the screen and the microphone are wanted', async () => {
    const e = installBrowser({ display: shared(new FakeTrack('video')), mic: shared(new FakeTrack('audio')) });
    const { session, onWarning } = newSession({ mic: true, systemAudio: false, captureScreen: true });

    await expect(session.start()).resolves.toEqual({ audioMode: 'mic-only', hasScreen: true });
    const opts = e.getDisplayMedia.mock.calls[0]![0];
    expect(opts).toMatchObject({ video: true, audio: false });
    expect(opts).not.toHaveProperty('systemAudio');
    expect(onWarning).not.toHaveBeenCalled();
  });

  it('never opens the picker for the microphone alone', async () => {
    const e = installBrowser({ mic: shared(new FakeTrack('audio')) });
    const { session } = newSession({ mic: true, systemAudio: false, captureScreen: false });

    await expect(session.start()).resolves.toEqual({ audioMode: 'mic-only', hasScreen: false });
    expect(e.getDisplayMedia).not.toHaveBeenCalled();
  });
});

describe('MeetingCaptureSession: the shared audio ending', () => {
  it('stops the session and reports it ended by the system when the microphone is off', async () => {
    const video = new FakeTrack('video');
    const audio = new FakeTrack('audio');
    const e = installBrowser({ display: shared(video, audio) });
    const { session, onEndedBySystem, onWarning, onLevels } = newSession({ mic: false, systemAudio: true, captureScreen: false });
    await session.start();

    audio.end();

    expect(onEndedBySystem).toHaveBeenCalledTimes(1);
    expect(onWarning).not.toHaveBeenCalled();
    expect(video.stopped).toBe(true);
    expect(e.contexts[0]!.close).toHaveBeenCalledTimes(1);
    expect(onLevels).toHaveBeenLastCalledWith({ me: 0, them: 0 });
  });

  it('still sends what was said before the share ended when the microphone is off', async () => {
    const audio = new FakeTrack('audio');
    const e = installBrowser({ display: shared(new FakeTrack('video'), audio) });
    const { session, onEndedBySystem } = newSession({ mic: false, systemAudio: true, captureScreen: false });
    await session.start();

    // About 0.7 s of speech, still in the cutter when the user stops sharing.
    speak(e.worklets[0]!, 8);
    audio.end();
    await vi.waitFor(() => expect(apiMock.meetingAudio).toHaveBeenCalledTimes(1));

    expect(apiMock.meetingAudio).toHaveBeenCalledWith('c1', expect.objectContaining({ stream: 'them' }));
    expect(onEndedBySystem).toHaveBeenCalledTimes(1);
  });

  it('warns that sharing stopped, stops the share and keeps the microphone when the microphone is on', async () => {
    const video = new FakeTrack('video');
    const audio = new FakeTrack('audio');
    const mic = new FakeTrack('audio');
    const e = installBrowser({ display: shared(video, audio), mic: shared(mic) });
    const { session, onEndedBySystem, onWarning } = newSession({ mic: true, systemAudio: true, captureScreen: false });
    await session.start();

    speak(e.worklets[0]!, 2);
    expect((session as unknown as { levels: { them: number } }).levels.them).toBeGreaterThan(0);
    audio.end();

    expect(onWarning.mock.calls).toEqual([['system-audio-ended']]);
    expect(onEndedBySystem).not.toHaveBeenCalled();
    // The meter of the shared audio drops to nothing instead of keeping its last level.
    expect((session as unknown as { levels: { them: number } }).levels.them).toBe(0);
    expect(video.stopped).toBe(true);
    expect(mic.stopped).toBe(false);
    expect(e.contexts[0]!.close).not.toHaveBeenCalled();
  });

  it('keeps the shared screen when the screen is captured and the microphone is on', async () => {
    const video = new FakeTrack('video');
    const audio = new FakeTrack('audio');
    installBrowser({ display: shared(video, audio), mic: shared(new FakeTrack('audio')) });
    const { session, onWarning } = newSession({ mic: true, systemAudio: true, captureScreen: true });
    await session.start();

    audio.end();

    expect(onWarning.mock.calls).toEqual([['system-audio-ended']]);
    expect(video.stopped).toBe(false);
    expect(video.enabled).toBe(true);
  });
});

describe('MeetingCaptureSession.start: media refused', () => {
  it('rejects with the microphone error and stops the shared tracks when the microphone is refused after the share', async () => {
    const video = new FakeTrack('video');
    const audio = new FakeTrack('audio');
    const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    const e = installBrowser({ display: shared(video, audio), mic: denied });
    const { session, onWarning } = newSession({ mic: true, systemAudio: true, captureScreen: false });

    expect(await startError(session)).toBe(denied);
    expect(video.stopped).toBe(true);
    expect(audio.stopped).toBe(true);
    expect(onWarning.mock.calls).toEqual([[null]]);
    expect(e.contexts[0]!.close).toHaveBeenCalledTimes(1);
  });

  it('stops a granted microphone when its audio cannot be connected', async () => {
    const mic = new FakeTrack('audio');
    const e = installBrowser({ mic: shared(mic) });
    const { session } = newSession({ mic: true, systemAudio: false, captureScreen: false });
    const refused = new Error('Connecting AudioNodes from AudioContexts with different sample-rate is not supported');
    const ctx = () => e.contexts[0]!;
    // Firefox refuses a source whose sample rate differs from the context's.
    const start = session.start();
    vi.spyOn(ctx(), 'createMediaStreamSource').mockImplementation(() => {
      throw refused;
    });

    await expect(start).rejects.toBe(refused);
    expect(mic.stopped).toBe(true);
  });

  it('rejects with the picker error and never asks for the microphone when the share is cancelled', async () => {
    const cancelled = Object.assign(new Error('Permission denied by user'), { name: 'NotAllowedError' });
    const e = installBrowser({ display: cancelled, mic: shared(new FakeTrack('audio')) });
    const { session } = newSession({ mic: true, systemAudio: true, captureScreen: false });

    expect(await startError(session)).toBe(cancelled);
    expect(e.getUserMedia).not.toHaveBeenCalled();
    expect(e.contexts[0]!.close).toHaveBeenCalledTimes(1);
  });
});

describe('MeetingCaptureSession: the audio graph', () => {
  it('feeds each stream through the PCM worklet into a muted gain node, never to the speakers', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL');
    const audio = new FakeTrack('audio');
    const mic = new FakeTrack('audio');
    const e = installBrowser({ display: shared(new FakeTrack('video'), audio), mic: shared(mic) });
    const { session } = newSession({ mic: true, systemAudio: true, captureScreen: false });
    await session.start();

    const ctx = e.contexts[0]!;
    // The module is loaded once, from a blob URL that is revoked after.
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(1);
    expect(revokeUrl).toHaveBeenCalledWith(createUrl.mock.results[0]!.value);
    expect(e.worklets.map((w) => w.processorName)).toEqual(['relay-meeting-pcm', 'relay-meeting-pcm']);
    expect(ctx.sources.map((s) => s.media.getTracks())).toEqual([[audio], [mic]]);
    expect(ctx.processors).toHaveLength(0);
    expect(ctx.gains).toHaveLength(2);
    for (const [i, gain] of ctx.gains.entries()) {
      expect(gain.gain.value).toBe(0);
      expect(gain.connections).toEqual([ctx.destination]);
      expect(ctx.sources[i]!.connections).toEqual([e.worklets[i]]);
      expect(e.worklets[i]!.connections).toEqual([gain]);
    }
  });

  it('falls back to a ScriptProcessor when the worklet module cannot load', async () => {
    const e = installBrowser({
      workletFails: true,
      display: shared(new FakeTrack('video'), new FakeTrack('audio')),
      mic: shared(new FakeTrack('audio')),
    });
    const { session } = newSession({ mic: true, systemAudio: true, captureScreen: false });

    await expect(session.start()).resolves.toMatchObject({ audioMode: 'dual' });
    const ctx = e.contexts[0]!;
    expect(e.worklets).toHaveLength(0);
    expect(ctx.processors).toHaveLength(2);
    expect(ctx.processors.every((p) => typeof p.onaudioprocess === 'function')).toBe(true);
  });
});

describe('MeetingCaptureSession.stop', () => {
  it('stop({ flush: false }) stops every track, closes the audio context, releases the wake lock and ends the timers', async () => {
    vi.useFakeTimers();
    const video = new FakeTrack('video');
    const audio = new FakeTrack('audio');
    const mic = new FakeTrack('audio');
    const e = installBrowser({ display: shared(video, audio), mic: shared(mic) });
    const { session, onLevels } = newSession({ mic: true, systemAudio: true, captureScreen: false }, 5_000);
    await session.start();
    const ctx = e.contexts[0]!;

    await vi.advanceTimersByTimeAsync(MEETING_LIMITS.leaseRenewMs);
    expect(apiMock.renewMeetingLease.mock.calls).toEqual([['c1', { elapsedMs: 5_000 + MEETING_LIMITS.leaseRenewMs, speechActive: false }]]);
    expect(e.wakeLocks).toHaveLength(1);
    expect(e.visibilityListeners.size).toBe(1);

    await expect(session.stop({ flush: false })).resolves.toBe(5_000 + MEETING_LIMITS.leaseRenewMs);
    expect([video, audio, mic].map((t) => t.stopped)).toEqual([true, true, true]);
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe('closed');
    expect(ctx.onstatechange).toBeNull();
    expect(e.wakeLocks[0]!.release).toHaveBeenCalledTimes(1);
    expect(e.visibilityListeners.size).toBe(0);
    expect(onLevels).toHaveBeenLastCalledWith({ me: 0, them: 0 });

    // Both intervals cleared (a leaked lease timer would make no call, tickLease returning once stopped),
    // so no lease renewal or level update after it.
    expect(vi.getTimerCount()).toBe(0);
    onLevels.mockClear();
    await vi.advanceTimersByTimeAsync(MEETING_LIMITS.leaseRenewMs * 3);
    expect(apiMock.renewMeetingLease).toHaveBeenCalledTimes(1);
    expect(onLevels).not.toHaveBeenCalled();
  });

  it('stop({ flush: false }) drops the speech the cutter still holds', async () => {
    const e = installBrowser({ display: shared(new FakeTrack('video'), new FakeTrack('audio')) });
    const { session } = newSession({ mic: false, systemAudio: true, captureScreen: false });
    await session.start();

    speak(e.worklets[0]!, 8);
    await session.stop({ flush: false });

    expect(apiMock.meetingAudio).not.toHaveBeenCalled();
  });

  it('stop() sends the speech the cutter still holds before it returns', async () => {
    const e = installBrowser({ display: shared(new FakeTrack('video'), new FakeTrack('audio')) });
    const { session } = newSession({ mic: false, systemAudio: true, captureScreen: false });
    await session.start();

    // About 0.7 s of speech: too short to be cut at a pause, so it waits in the cutter.
    speak(e.worklets[0]!, 8);
    expect(apiMock.meetingAudio).not.toHaveBeenCalled();
    await session.stop();

    expect(apiMock.meetingAudio).toHaveBeenCalledTimes(1);
    expect(apiMock.meetingAudio).toHaveBeenCalledWith('c1', expect.objectContaining({ stream: 'them', audio: expect.any(String) }));
  });
});
