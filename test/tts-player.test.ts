import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../src/shared/types';
import { isAutoplayBlockedError, pickBrowserVoice, TtsPlayer } from '../src/web/ttsPlayer';

class FakeUtterance {
  text: string;
  lang = '';
  rate = 1;
  pitch = 1;
  voice: SpeechSynthesisVoice | null = null;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

describe('TtsPlayer & pickBrowserVoice', () => {
  const spoken: FakeUtterance[] = [];
  let paused = false;

  beforeEach(() => {
    spoken.length = 0;
    paused = false;
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => null,
        setItem: () => undefined,
      },
      speechSynthesis: {
        get paused() {
          return paused;
        },
        speaking: true,
        getVoices: () => [
          { name: 'Meijia', lang: 'zh-TW' } as SpeechSynthesisVoice,
          { name: 'Samantha', lang: 'en-US' } as SpeechSynthesisVoice,
          { name: 'Daniel', lang: 'en-GB' } as SpeechSynthesisVoice,
        ],
        speak: (u: FakeUtterance) => {
          spoken.push(u);
          u.onstart?.();
        },
        cancel: () => {
          paused = false;
        },
        pause: () => {
          paused = true;
        },
        resume: () => {
          paused = false;
        },
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('picks distinct browser voices and uses pitch fallback when only one voice exists', () => {
    const oneVoice = [{ name: 'Meijia', lang: 'zh-TW' } as SpeechSynthesisVoice];
    const p1 = pickBrowserVoice(oneVoice, 'zh-TW', 'a1', ['a1', 'a2'], true);
    const p2 = pickBrowserVoice(oneVoice, 'zh-TW', 'a2', ['a1', 'a2'], true);
    expect(p1.voice?.name).toBe('Meijia');
    expect(p1.pitch).not.toBe(p2.pitch);

    const twoVoices = [
      { name: 'Samantha', lang: 'en-US' } as SpeechSynthesisVoice,
      { name: 'Daniel', lang: 'en-GB' } as SpeechSynthesisVoice,
    ];
    const e1 = pickBrowserVoice(twoVoices, 'en', 'a1', ['a1', 'a2'], true);
    const e2 = pickBrowserVoice(twoVoices, 'en', 'a2', ['a1', 'a2'], true);
    expect(e1.voice?.name).toBe('Samantha');
    expect(e2.voice?.name).toBe('Daniel');
    expect(e1.pitch).toBe(1.0);
  });

  it('plays messages, toggles stop, pauses on audio capture, and respects auto-read gate', () => {
    const player = new TtsPlayer();
    const msg: ChatMessage = {
      id: 'm1',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Claude',
      provider: 'claude',
      createdAt: 1,
      status: 'done',
      parts: [{ type: 'text', text: 'Build succeeded without errors.' }],
    };

    player.playMessage(msg, { conversationId: 'c1', lang: 'en', roster: ['a1'], speakerName: 'Claude' });
    expect(player.getSnapshot().state).toBe('playing');
    expect(player.getSnapshot().current?.speakerName).toBe('Claude');
    expect(spoken).toHaveLength(1);

    // Starting microphone / meeting capture MUST pause active playback.
    player.setCaptureActive(true);
    expect(player.getSnapshot().state).toBe('paused');

    // Auto-read must NOT fire while capture is active.
    player.setAutoRead(true);
    const enqueuedDuringCapture = player.enqueueAutoRead({ ...msg, id: 'm2' }, { conversationId: 'c1', lang: 'en' });
    expect(enqueuedDuringCapture).toBe(false);

    // Once capture ends, auto-read enqueues finished agent replies.
    player.setCaptureActive(false);
    player.stop();
    const enqueuedAfter = player.enqueueAutoRead({ ...msg, id: 'm3' }, { conversationId: 'c1', lang: 'en' });
    expect(enqueuedAfter).toBe(true);
    expect(player.getSnapshot().state).toBe('playing');

    // Clicking playMessage again on the active source toggles stop.
    player.playMessage({ ...msg, id: 'm3' }, { conversationId: 'c1', lang: 'en' });
    expect(player.getSnapshot().state).toBe('idle');
  });

  it('supports Lead Ask text playback, rate cycling, and conversation deletion cleanup', () => {
    const player = new TtsPlayer();
    player.playText({
      sourceId: 'lead-ask:e1',
      text: 'You have 2 active projects.',
      speakerKey: '__lead__',
      speakerName: 'Lead member',
      lang: 'en',
      conversationId: 'c9',
    });
    expect(player.getSnapshot().state).toBe('playing');
    expect(player.getSnapshot().current?.sourceId).toBe('lead-ask:e1');

    const nextRate = player.cycleRate();
    expect(nextRate).toBe(1.25);
    expect(player.getSnapshot().rate).toBe(1.25);

    player.onConversationDeleted('c9');
    expect(player.getSnapshot().state).toBe('idle');
  });

  it('restarts playback at the new depth when toggleDepth() is called while speaking', () => {
    const player = new TtsPlayer();
    const msg: ChatMessage = {
      id: 'm-depth',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Claude',
      provider: 'claude',
      createdAt: 1,
      status: 'done',
      parts: [{ type: 'text', text: 'First summary sentence. Second detail sentence with extra context.' }],
    };

    player.playMessage(msg, { conversationId: 'c1', lang: 'en', roster: ['a1'], speakerName: 'Claude' });
    expect(player.getSnapshot().state).toBe('playing');
    expect(player.getSnapshot().depth).toBe('focus');

    const next = player.toggleDepth();
    expect(next).toBe('full');
    expect(player.getSnapshot().state).toBe('playing');
    expect(player.getSnapshot().depth).toBe('full');
    expect(player.getSnapshot().current?.sourceId).toBe('m-depth');
  });

  it('announces provider and role name before reply content on playMessage and playText', () => {
    const player = new TtsPlayer();
    const msg: ChatMessage = {
      id: 'm-role',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: '諧音冷梗手',
      provider: 'claude',
      createdAt: 1,
      status: 'done',
      parts: [{ type: 'text', text: '今天剛好是聖誕節，我先寫兩則笑話。' }],
    };
    player.playMessage(msg, { conversationId: 'c1', lang: 'zh-TW', roster: ['a1'] });
    expect(spoken).toHaveLength(1);
    expect(spoken[0]!.text).toContain('這是由 Anthropic Claude Code 扮演的角色，諧音冷梗手。');
    expect(spoken[0]!.text).toContain('今天剛好是聖誕節');

    player.playText({
      sourceId: 'lead-ask:e2',
      text: '目前沒有待處理項目。',
      speakerKey: '__lead__',
      speakerName: '首席成員',
      provider: 'claude',
      lang: 'zh-TW',
    });
    expect(spoken[1]!.text).toContain('這是由 Anthropic Claude Code 扮演的角色，首席成員。');
    expect(spoken[1]!.text).toContain('目前沒有待處理項目。');
  });

  it('tracks multi-source audio capture mutex independently for mic and meeting', () => {
    const player = new TtsPlayer();
    player.setAutoRead(true);
    const msg: ChatMessage = {
      id: 'm-cap',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Claude',
      provider: 'claude',
      createdAt: 1,
      status: 'done',
      parts: [{ type: 'text', text: 'Done.' }],
    };

    player.setCaptureActive(true, 'mic');
    player.setCaptureActive(true, 'meeting');
    // Releasing mic alone must NOT unblock auto-read while meeting is still capturing.
    player.setCaptureActive(false, 'mic');
    expect(player.enqueueAutoRead(msg, { conversationId: 'c1', lang: 'en' })).toBe(false);

    // Releasing meeting clears the last capture source and allows auto-read again.
    player.setCaptureActive(false, 'meeting');
    expect(player.enqueueAutoRead(msg, { conversationId: 'c1', lang: 'en' })).toBe(true);
  });

  it('handles server-backed multi-chunk prefetch survival, fallback, playbackRate without double-speed, and object URL revocation', async () => {
    const audios: FakeAudio[] = [];
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let urlSeq = 0;

    class FakeAudio {
      src: string;
      playbackRate = 1;
      paused = false;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(src: string) {
        this.src = src;
        audios.push(this);
      }
      play = vi.fn(async () => {
        this.paused = false;
      });
      pause = vi.fn(() => {
        this.paused = true;
      });
    }

    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => {
        const u = `blob:tts-${++urlSeq}`;
        createdUrls.push(u);
        return u;
      }),
      revokeObjectURL: vi.fn((u: string) => {
        revokedUrls.push(u);
      }),
    });

    const speakCalls: { text: string; rate?: number; roster?: string[]; aborted: boolean }[] = [];
    let failSecondPrefetchOnce = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (String(input).includes('/api/tts/speak')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { text: string; rate?: number; roster?: string[] };
          const rec = { text: body.text, rate: body.rate, roster: body.roster, aborted: false };
          speakCalls.push(rec);
          init?.signal?.addEventListener('abort', () => {
            rec.aborted = true;
          });
          if (speakCalls.length === 2 && failSecondPrefetchOnce) {
            failSecondPrefetchOnce = false;
            return new Response(JSON.stringify({ error: 'transient prefetch hiccup' }), { status: 503 });
          }
          return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const player = new TtsPlayer();
    player.syncStatus({
      ready: true,
      mode: 'cloud',
      speechDepth: 'focus',
      autoRead: false,
      streamRead: false,
      rate: 1.5,
      distinctVoices: true,
      speakerCue: false,
      cloud: { ready: true, backend: 'openai', model: 'tts-1', voice: 'alloy', backends: [] },
      local: {
        ready: false,
        backend: 'auto',
        activeBackend: 'sherpa-cpu',
        hardware: { platform: 'linux-x64', gpu: 'none', gpuLabel: 'CPU', recommendedBackend: 'sherpa-cpu' },
        backends: [{ id: 'sherpa-cpu', installed: false, supported: true, recommended: true }],
        engine: { installed: false, supported: true },
        models: [],
        model: 'kokoro-int8-v1.1',
        gpuModels: [],
        gpuModel: 'qwen3-base-0.6b',
        refVoice: { source: 'builtin-tw', text: '', hasCustomAudio: false },
        bin: '',
        dir: '',
        warmup: { state: 'idle' },
      },
      briefing: { model: '', available: [], ready: false },
      platform: 'linux-x64',
    });

    const bigRoster = Array.from({ length: 40 }, (_, i) => `agent-${i}`);
    const longText = `${'Sentence one is long enough to force splitting into multiple chunks cleanly. '.repeat(2)}Sentence two continues right after.`;
    player.playText({
      sourceId: 'cloud-multi',
      text: longText,
      speakerKey: 'agent-0',
      speakerName: 'Claude',
      provider: 'claude',
      lang: 'en',
      roster: bigRoster,
    });

    await vi.waitFor(() => expect(player.getSnapshot().state).toBe('playing'));
    expect(audios.length).toBe(1);
    expect(audios[0]!.src).toBe(createdUrls[0]);
    // Server synthesized at 1.5x -> HTMLAudioElement playbackRate MUST stay 1 (no rate² = 2.25x bug).
    expect(audios[0]!.playbackRate).toBe(1);
    // Roster passed to /api/tts/speak must be capped to 32 entries.
    expect(speakCalls[0]!.roster?.length).toBe(32);
    // Live speed change from 1.5x -> 1.75x adjusts playbackRate proportionally (1.75 / 1.5).
    player.setRate(1.75);
    expect(audios[0]!.playbackRate).toBeCloseTo(1.75 / 1.5, 2);

    // Wait for chunk 2 prefetch attempt (which fails once), then finish chunk 1.
    await vi.waitFor(() => expect(speakCalls.length).toBe(2));
    audios[0]!.onended?.();

    // Chunk 2 must reuse the same blessed audio element, transparently fall back to a fresh /api/tts/speak request, and revoke chunk 1's URL.
    await vi.waitFor(() => expect(audios[0]!.src).toBe(createdUrls[1]));
    expect(audios.length).toBe(1);
    expect(speakCalls.length).toBeGreaterThanOrEqual(3);
    expect(speakCalls[2]!.text).toBe(speakCalls[1]!.text);
    expect(revokedUrls).toContain(createdUrls[0]);
    await vi.waitFor(() => expect(player.getSnapshot().state).toBe('playing'));

    player.stop();
    expect(revokedUrls).toContain(createdUrls[1]);
    expect(player.getSnapshot().state).toBe('idle');
  });

  it('uses ultra-short first chunking, prevents cold-start FIFO inversion, eagerly prefetches subsequent chunks, and aborts prefetches on skip/error/pause', async () => {
    const speakEvents: Array<{ text: string; aborted: boolean }> = [];
    const audios: Array<{ onended: (() => void) | null; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> }> = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((r) => {
      releaseSecond = r;
    });
    vi.stubGlobal(
      'Audio',
      class {
        src: string;
        playbackRate = 1;
        onended: (() => void) | null = null;
        onerror: (() => void) | null = null;
        play = vi.fn(async () => undefined);
        pause = vi.fn();
        constructor(src: string) {
          this.src = src;
          audios.push(this);
        }
      },
    );
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:local-zh'),
      revokeObjectURL: vi.fn(),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (String(input).includes('/api/tts/speak')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { text: string };
          const ev = { text: body.text, aborted: false };
          speakEvents.push(ev);
          init?.signal?.addEventListener('abort', () => {
            ev.aborted = true;
          });
          if (speakEvents.length === 1) await firstGate;
          if (speakEvents.length === 2) await secondGate;
          return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'audio/wav' } });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const player = new TtsPlayer();
    player.syncStatus({
      ready: true,
      mode: 'local',
      speechDepth: 'focus',
      autoRead: true,
      streamRead: false,
      rate: 1,
      distinctVoices: true,
      speakerCue: false,
      cloud: { ready: false, backend: 'openai', model: 'tts-1', voice: 'alloy', backends: [] },
      local: {
        ready: true,
        backend: 'auto',
        activeBackend: 'sherpa-cpu',
        hardware: { platform: 'darwin-arm64', gpu: 'metal', gpuLabel: 'Apple Silicon (Metal / MLX)', recommendedBackend: 'mlx-metal' },
        backends: [
          { id: 'mlx-metal', installed: false, supported: true, recommended: true },
          { id: 'sherpa-cpu', installed: true, supported: true, recommended: false },
        ],
        engine: { installed: true, supported: true },
        models: [],
        model: 'kokoro-v1.1',
        gpuModels: [],
        gpuModel: 'qwen3-base-0.6b',
        refVoice: { source: 'builtin-tw', text: '', hasCustomAudio: false },
        bin: '',
        dir: '',
        warmup: { state: 'ready', ms: 1200 },
      },
      briefing: { model: '', available: [], ready: false },
      platform: 'darwin-arm64',
    });

    // Long enough to produce 3 CJK chunks (<=36, <=120, remainder).
    const zhText =
      '這是第一句重點摘要。' +
      '這是第二句非常詳細的系統架構與效能測試說明，完整補充了蘋果晶片上量化模型與完整精度模型在推理延遲上的關鍵差異，以及為什麼改用完整精度與常駐工作程序能大幅縮短首次發聲的等待時間並且讓後續段落無縫銜接播放，讓團隊討論結果聽起來更加自然流暢。' +
      '這是第三句接著解釋常駐工作行程的閒置自動回收與重啟安全機制，確保服務關閉或重新啟動時不會留下任何殘留行程，並且會在不同硬體平台上自動選配最適合的推論引擎。';
    player.playText({
      sourceId: 'local-zh',
      text: zhText,
      speakerKey: 'a1',
      speakerName: '講解員',
      lang: 'zh-TW',
      alreadySpokenProse: true,
    });

    // Cold chunk 0 fires alone first so chunk 1 can never overtake chunk 0 in the server's FIFO queue.
    await vi.waitFor(() => expect(speakEvents.length).toBe(1));
    expect(speakEvents[0]!.text.length).toBeLessThanOrEqual(36);

    // Once chunk 0 resolves, chunk 1 prefetches immediately while chunk 0 plays.
    releaseFirst();
    await vi.waitFor(() => expect(player.getSnapshot().state).toBe('playing'));
    await vi.waitFor(() => expect(speakEvents.length).toBe(2));
    expect(speakEvents[1]!.text.length).toBeLessThanOrEqual(120);

    // When chunk 0 finishes playing while chunk 1 is still in-flight (warm prefetch), chunk 2 fires
    // eagerly BEFORE chunk 1 resolves (zero inter-chunk HTTP idle gap).
    audios[0]!.onended?.();
    await vi.waitFor(() => expect(speakEvents.length).toBe(3));
    expect(speakEvents[2]!.text.length).toBeGreaterThan(0);

    // Pausing during loading aborts the in-flight chunk 2 prefetch.
    player.pause();
    expect(speakEvents[2]!.aborted).toBe(true);
    releaseSecond();
    player.stop();
  });

  it('aborts stale prefetches on next()/prev() skip and on chunk synthesis error', async () => {
    const aborts: boolean[] = [];
    let reqCount = 0;
    let failThird = false;
    vi.stubGlobal(
      'Audio',
      class {
        playbackRate = 1;
        onended: (() => void) | null = null;
        onerror: (() => void) | null = null;
        play = vi.fn(async () => undefined);
        pause = vi.fn();
      },
    );
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:skip'), revokeObjectURL: vi.fn() });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (!String(input).includes('/api/tts/speak')) return new Response('{}', { status: 200 });
        const idx = reqCount++;
        aborts[idx] = false;
        init?.signal?.addEventListener('abort', () => {
          aborts[idx] = true;
        });
        if (idx === 1) {
          // Hang prefetch of item 1 chunk 1 until aborted by next()
          await new Promise<void>((_, rej) => {
            init?.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true });
          });
        }
        if (idx === 2 && failThird) {
          return new Response(JSON.stringify({ error: 'synthesis error' }), { status: 503 });
        }
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'audio/wav' } });
      }),
    );

    const player = new TtsPlayer();
    player.syncStatus({
      ready: true,
      mode: 'local',
      speechDepth: 'focus',
      autoRead: true,
      streamRead: false,
      rate: 1,
      distinctVoices: true,
      speakerCue: false,
      cloud: { ready: false, backend: 'openai', model: 'tts-1', voice: 'alloy', backends: [] },
      local: {
        ready: true,
        backend: 'auto',
        activeBackend: 'sherpa-cpu',
        hardware: { platform: 'linux-x64', gpu: 'none', gpuLabel: 'CPU', recommendedBackend: 'sherpa-cpu' },
        backends: [{ id: 'sherpa-cpu', installed: true, supported: true, recommended: true }],
        engine: { installed: true, supported: true },
        models: [],
        model: 'kokoro-v1.1',
        gpuModels: [],
        gpuModel: 'qwen3-base-0.6b',
        refVoice: { source: 'builtin-tw', text: '', hasCustomAudio: false },
        bin: '',
        dir: '',
        warmup: { state: 'ready', ms: 500 },
      },
      briefing: { model: '', available: [], ready: false },
      platform: 'linux-x64',
    });

    const msg = (id: string, text: string): ChatMessage => ({
      id,
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Claude',
      createdAt: 1,
      status: 'done',
      parts: [{ type: 'text', text }],
    });
    const longEn =
      'First sentence is short enough for chunk zero. Second sentence continues with enough text so that chunk one is scheduled for prefetch immediately after chunk zero finishes.';
    player.playMessage(msg('m1', longEn), { conversationId: 'c1', lang: 'en', depth: 'full' });
    player.enqueueAutoRead(msg('m2', 'Second item short.'), { conversationId: 'c1', lang: 'en' });

    await vi.waitFor(() => expect(reqCount).toBe(2));
    // Skipping to item 2 must abort item 1's hanging chunk-1 prefetch so it doesn't stall item 2.
    failThird = true;
    player.next();
    expect(aborts[1]).toBe(true);
    await vi.waitFor(() => expect(player.getSnapshot().state).toBe('error'));
    player.stop();
  });

  it('streams live sentences incrementally via streamPush, waits for arriving chunks, and honors stop dismissal', async () => {
    const fetchCalls: string[] = [];
    const playedBlobSrcs: string[] = [];
    const audioInstances: FakeAudio[] = [];
    let streamUrlSeq = 0;
    class FakeAudio {
      src = '';
      muted = false;
      playbackRate = 1;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(src = '') {
        this.src = src;
        audioInstances.push(this);
      }
      pause = vi.fn();
      play = vi.fn(async () => {
        if (this.src.startsWith('blob:')) playedBlobSrcs.push(this.src);
      });
    }
    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn((b: Blob) => `blob:stream:${b.size}:${++streamUrlSeq}`),
      revokeObjectURL: vi.fn(),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
        fetchCalls.push(body.text ?? '');
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'content-type': 'audio/wav', 'x-tts-synthesized-rate': '1' },
        });
      }),
    );

    const player = new TtsPlayer();
    player.syncStatus({
      ready: true,
      mode: 'local',
      speechDepth: 'focus',
      autoRead: false,
      streamRead: true,
      rate: 1,
      distinctVoices: true,
      speakerCue: false,
      cloud: { ready: false, backend: 'openai', model: 'tts-1', voice: 'alloy', backends: [] },
      local: {
        ready: true,
        backend: 'auto',
        activeBackend: 'mlx-metal',
        hardware: { platform: 'darwin-arm64', gpu: 'metal', gpuLabel: 'Apple Silicon (Metal / MLX)', recommendedBackend: 'mlx-metal' },
        backends: [{ id: 'mlx-metal', installed: true, supported: true, recommended: true }],
        engine: { installed: false, supported: true },
        models: [],
        model: 'kokoro-v1.1',
        gpuModels: [],
        gpuModel: 'qwen3-base-0.6b',
        refVoice: { source: 'builtin-tw', text: '', hasCustomAudio: false },
        bin: '',
        dir: '',
        warmup: { state: 'ready', ms: 500 },
      },
      briefing: { model: '', available: [], ready: false },
      platform: 'darwin-arm64',
    });

    // Sentence 1 arrives while message is still streaming -> starts intro (chunk 0) + prefetches sentence 1 (chunk 1).
    const started = player.streamPush({
      sourceId: 'stream-m1',
      speakerKey: 'a1',
      speakerName: '建築師',
      provider: 'claude',
      lang: 'zh-TW',
      segments: ['第一步已經完成。'],
      done: false,
    });
    expect(started).toBe(true);
    await vi.waitFor(() => expect(fetchCalls.length).toBe(2));
    expect(fetchCalls[0]).toContain('建築師');
    expect(fetchCalls[1]).toBe('第一步已經完成。');
    expect(player.getSnapshot().current?.streaming).toBe(true);

    // Finish playing intro (chunk 0) and sentence 1 (chunk 1) before sentence 2 arrives -> waits cleanly in loading state.
    await vi.waitFor(() => expect(playedBlobSrcs.length).toBe(1));
    audioInstances[0]!.onended?.();
    await vi.waitFor(() => expect(playedBlobSrcs.length).toBe(2));
    audioInstances[0]!.onended?.();
    expect(player.getSnapshot().state).toBe('loading');
    expect(player.getSnapshot().current?.sourceId).toBe('stream-m1');

    // Sentence 2 arrives + stream finishes -> immediately plays sentence 2 on the same audio element and returns to idle.
    player.streamPush({
      sourceId: 'stream-m1',
      speakerKey: 'a1',
      speakerName: '建築師',
      provider: 'claude',
      lang: 'zh-TW',
      segments: ['全部測試已經通過。'],
      done: true,
    });
    await vi.waitFor(() => expect(playedBlobSrcs.length).toBe(3));
    expect(audioInstances.length).toBe(1);
    expect(fetchCalls[2]).toBe('全部測試已經通過。');
    audioInstances[0]!.onended?.();
    expect(player.getSnapshot().state).toBe('idle');

    // Stopping a streaming reply dismisses its sourceId so subsequent deltas do not revive playback.
    player.streamPush({
      sourceId: 'stream-m2',
      speakerKey: 'a1',
      speakerName: '建築師',
      provider: 'claude',
      lang: 'zh-TW',
      segments: ['這是一段會被手動停止的串流回覆。'],
      done: false,
    });
    await vi.waitFor(() => expect(player.getSnapshot().current?.sourceId).toBe('stream-m2'));
    player.stop();
    expect(
      player.streamPush({
        sourceId: 'stream-m2',
        speakerKey: 'a1',
        speakerName: '建築師',
        provider: 'claude',
        lang: 'zh-TW',
        segments: ['後續文字不應再自動啟動。'],
        done: true,
      }),
    ).toBe(false);
    expect(player.getSnapshot().state).toBe('idle');

    // Pausing or starting audio capture while waitingForStream MUST NOT be resumed by incoming streamPush deltas.
    player.streamPush({
      sourceId: 'stream-m3',
      speakerKey: 'a1',
      speakerName: '建築師',
      provider: 'claude',
      lang: 'zh-TW',
      segments: ['正在等待下一句話。'],
      done: false,
    });
    const beforePausePlays = playedBlobSrcs.length;
    await vi.waitFor(() => expect(playedBlobSrcs.length).toBe(beforePausePlays + 1));
    audioInstances[0]!.onended?.();
    await vi.waitFor(() => expect(playedBlobSrcs.length).toBe(beforePausePlays + 2));
    audioInstances[0]!.onended?.();
    expect(player.getSnapshot().state).toBe('loading');
    player.setCaptureActive(true, 'mic');
    expect(player.getSnapshot().state).toBe('paused');
    const playsWhilePaused = playedBlobSrcs.length;
    player.streamPush({
      sourceId: 'stream-m3',
      speakerKey: 'a1',
      speakerName: '建築師',
      provider: 'claude',
      lang: 'zh-TW',
      segments: ['這句話在錄音期間不應自動恢復播放。'],
      done: true,
    });
    expect(player.getSnapshot().state).toBe('paused');
    expect(playedBlobSrcs.length).toBe(playsWhilePaused);
    player.setCaptureActive(false, 'mic');
    player.stop();

    // Toggling streamRead OFF mid-stream prevents further sentences from appending into playback.
    player.streamPush({
      sourceId: 'stream-m4',
      speakerKey: 'a1',
      speakerName: '建築師',
      provider: 'claude',
      lang: 'zh-TW',
      segments: ['第一句開始播放。'],
      done: false,
    });
    await vi.waitFor(() => expect(player.getSnapshot().current?.sourceId).toBe('stream-m4'));
    player.setStreamRead(false);
    expect(
      player.streamPush({
        sourceId: 'stream-m4',
        speakerKey: 'a1',
        speakerName: '建築師',
        provider: 'claude',
        lang: 'zh-TW',
        segments: ['關閉後不應再追加這一句。'],
        done: true,
      }),
    ).toBe(false);
    player.stop();
  });

  it('primes a single persistent HTMLAudioElement synchronously on user gestures and recovers cleanly from NotAllowedError without re-fetching', async () => {
    expect(
      isAutoplayBlockedError(
        new DOMException(
          'The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.',
          'NotAllowedError',
        ),
      ),
    ).toBe(true);
    expect(isAutoplayBlockedError(new Error("play() failed because the user didn't interact with the document first."))).toBe(true);
    expect(isAutoplayBlockedError(new Error('network error'))).toBe(false);

    const playLog: Array<{ src: string; muted: boolean }> = [];
    let blockNextBlobPlay = true;
    const audios: FakeAudio[] = [];
    const revoked: string[] = [];
    let urlSeq = 0;

    class FakeAudio {
      src = '';
      muted = false;
      preload = '';
      playsInline = false;
      playbackRate = 1;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        audios.push(this);
      }
      setAttribute = vi.fn();
      pause = vi.fn();
      play = vi.fn(async () => {
        playLog.push({ src: this.src, muted: this.muted });
        if (this.src.startsWith('blob:') && blockNextBlobPlay) {
          blockNextBlobPlay = false;
          throw new DOMException(
            'The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.',
            'NotAllowedError',
          );
        }
      });
    }

    let speakCount = 0;
    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:ios-recovery:${++urlSeq}`),
      revokeObjectURL: vi.fn((u: string) => {
        revoked.push(u);
      }),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (String(input).includes('/api/tts/speak')) {
          speakCount++;
          return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'audio/wav' } });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const player = new TtsPlayer();
    player.syncStatus({
      ready: true,
      mode: 'local',
      speechDepth: 'focus',
      autoRead: false,
      streamRead: false,
      rate: 1.25,
      distinctVoices: true,
      speakerCue: false,
      cloud: { ready: false, backend: 'openai', model: 'tts-1', voice: 'alloy', backends: [] },
      local: {
        ready: true,
        backend: 'auto',
        activeBackend: 'mlx-metal',
        hardware: { platform: 'darwin-arm64', gpu: 'metal', gpuLabel: 'Apple Silicon (Metal / MLX)', recommendedBackend: 'mlx-metal' },
        backends: [{ id: 'mlx-metal', installed: true, supported: true, recommended: true }],
        engine: { installed: false, supported: true },
        models: [],
        model: 'kokoro-v1.1',
        gpuModels: [],
        gpuModel: 'qwen3-base-0.6b',
        refVoice: { source: 'builtin-tw', text: '', hasCustomAudio: false },
        bin: '',
        dir: '',
        warmup: { state: 'ready', ms: 500 },
      },
      briefing: { model: '', available: [], ready: false },
      platform: 'darwin-arm64',
    });

    // User taps Listen: synchronous silent-WAV primer runs immediately inside the tap before fetch resolves.
    player.playText({
      sourceId: 'digest:c1',
      text: '本輪重點已完成整理。',
      speakerKey: '__digest__',
      speakerName: '本輪重點',
      lang: 'zh-TW',
      kind: 'digest',
      alreadySpokenProse: true,
    });
    expect(audios.length).toBe(1);
    expect(audios[0]!.playsInline).toBe(true);
    expect(playLog[0]!.src.startsWith('data:audio/wav;base64,')).toBe(true);
    expect(playLog[0]!.muted).toBe(true);

    // If the browser still rejects with NotAllowedError, the error is localized and the fetched blob URL stays loaded.
    await vi.waitFor(() => expect(player.getSnapshot().state).toBe('error'));
    expect(player.getSnapshot().error).toBe('瀏覽器阻擋了自動播放，請點一下播放繼續。');
    expect(speakCount).toBe(1);
    expect(revoked).toEqual([]);
    expect(audios[0]!.src).toBe('blob:ios-recovery:1');

    // Tapping Play resumes the already-fetched audio directly without issuing a duplicate /api/tts/speak call.
    player.togglePause();
    expect(player.getSnapshot().state).toBe('playing');
    expect(player.getSnapshot().error).toBeUndefined();
    expect(speakCount).toBe(1);
    expect(audios.length).toBe(1);
    expect(playLog.at(-1)).toEqual({ src: 'blob:ios-recovery:1', muted: false });

    // Completing playback cleans up the blob URL and keeps the blessed element reusable.
    audios[0]!.onended?.();
    expect(revoked).toContain('blob:ios-recovery:1');
    expect(player.getSnapshot().state).toBe('idle');

    // Explicit unlockAudio() before an async briefing request primes the same persistent element.
    player.unlockAudio();
    expect(audios.length).toBe(1);
    expect(playLog.at(-1)!.src.startsWith('data:audio/wav;base64,')).toBe(true);

    // Even when a prior NotAllowedError left state === 'error' with activeObjectUrl preserved,
    // calling unlockAudio() for a new action (e.g. Spoken briefing) revokes the old URL and primes cleanly.
    blockNextBlobPlay = true;
    player.playText({
      sourceId: 'digest:c2',
      text: '第二次測試。',
      speakerKey: '__digest__',
      speakerName: '本輪重點',
      lang: 'zh-TW',
      kind: 'digest',
      alreadySpokenProse: true,
    });
    await vi.waitFor(() => expect(player.getSnapshot().state).toBe('error'));
    const failedUrl = audios[0]!.src;
    expect(failedUrl).toBe('blob:ios-recovery:2');
    player.unlockAudio();
    expect(revoked).toContain(failedUrl);
    expect(audios[0]!.src.startsWith('data:audio/wav;base64,')).toBe(true);
    player.stop();
  });

  it('re-binds audio handlers after pausing during loading/playing and ignores AbortError when paused mid-resume', async () => {
    let urlSeq = 0;
    let speakCalls = 0;
    let rejectPendingPlay: ((err: Error) => void) | undefined;
    let deferBlobPlay = true;
    let audio!: {
      src: string;
      muted: boolean;
      preload: string;
      playsInline: boolean;
      playbackRate: number;
      onended: (() => void) | null;
      onerror: (() => void) | null;
      setAttribute: ReturnType<typeof vi.fn>;
      pause: ReturnType<typeof vi.fn>;
      play: ReturnType<typeof vi.fn>;
    };

    class FakeAudio {
      src = '';
      muted = false;
      preload = '';
      playsInline = false;
      playbackRate = 1;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        audio = this;
      }
      setAttribute = vi.fn();
      pause = vi.fn();
      play = vi.fn(async () => {
        if (this.src.startsWith('blob:') && deferBlobPlay) {
          deferBlobPlay = false;
          await new Promise<void>((_, rej) => {
            rejectPendingPlay = rej;
          });
        }
      });
    }

    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:pause-race:${++urlSeq}`),
      revokeObjectURL: vi.fn(),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (String(input).includes('/api/tts/speak')) {
          speakCalls++;
          return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'audio/wav' } });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const player = new TtsPlayer();
    player.syncStatus({
      ready: true,
      mode: 'local',
      speechDepth: 'focus',
      autoRead: false,
      streamRead: false,
      rate: 1,
      distinctVoices: true,
      speakerCue: false,
      cloud: { ready: false, backend: 'openai', model: 'tts-1', voice: 'alloy', backends: [] },
      local: {
        ready: true,
        backend: 'auto',
        activeBackend: 'sherpa-cpu',
        hardware: { platform: 'linux-x64', gpu: 'none', gpuLabel: 'CPU', recommendedBackend: 'sherpa-cpu' },
        backends: [{ id: 'sherpa-cpu', installed: true, supported: true, recommended: true }],
        engine: { installed: true, supported: true },
        models: [],
        model: 'kokoro-v1.1',
        gpuModels: [],
        gpuModel: 'qwen3-base-0.6b',
        refVoice: { source: 'builtin-tw', text: '', hasCustomAudio: false },
        bin: '',
        dir: '',
        warmup: { state: 'ready', ms: 500 },
      },
      briefing: { model: '', available: [], ready: false },
      platform: 'linux-x64',
    });

    // 1. Pause while playServerChunk() is awaiting audio.play() (state === 'loading'), then resume().
    player.playText({
      sourceId: 'pause-race',
      text: '簡短測試句子。',
      speakerKey: 'a1',
      speakerName: 'Claude',
      lang: 'zh-TW',
      alreadySpokenProse: true,
    });
    await vi.waitFor(() => expect(rejectPendingPlay).toBeDefined());
    expect(player.getSnapshot().state).toBe('loading');
    player.pause();
    expect(player.getSnapshot().state).toBe('paused');
    rejectPendingPlay!(new DOMException('Interrupted by pause', 'AbortError'));
    rejectPendingPlay = undefined;

    // Resuming plays the loaded blob and re-binds onended to the new runToken.
    player.resume();
    expect(player.getSnapshot().state).toBe('playing');

    // 2. Pause while resumeLoadedAudio()'s audio.play() is pending -> AbortError must NOT unpause or re-fetch.
    deferBlobPlay = true;
    player.pause();
    player.resume();
    await vi.waitFor(() => expect(rejectPendingPlay).toBeDefined());
    const speaksBeforePause = speakCalls;
    player.pause();
    expect(player.getSnapshot().state).toBe('paused');
    rejectPendingPlay!(new DOMException('Interrupted by pause', 'AbortError'));
    await Promise.resolve();
    await Promise.resolve();
    expect(player.getSnapshot().state).toBe('paused');
    expect(speakCalls).toBe(speaksBeforePause);

    // 3. Final resume plays and onended cleanly advances to idle (never stuck in 'playing').
    player.resume();
    expect(player.getSnapshot().state).toBe('playing');
    audio.onended?.();
    expect(player.getSnapshot().state).toBe('idle');
  });
});
