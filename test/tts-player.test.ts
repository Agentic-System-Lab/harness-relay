import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../src/shared/types';
import { pickBrowserVoice, TtsPlayer } from '../src/web/ttsPlayer';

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
    expect(spoken[0]!.text).toContain('這是由 Claude Code 扮演的角色，諧音冷梗手。');
    expect(spoken[0]!.text).toContain('今天剛好是聖誕節');

    player.playText({
      sourceId: 'lead-ask:e2',
      text: '目前沒有待處理項目。',
      speakerKey: '__lead__',
      speakerName: '首席成員',
      provider: 'claude',
      lang: 'zh-TW',
    });
    expect(spoken[1]!.text).toContain('這是由 Claude Code 扮演的角色，首席成員。');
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
      rate: 1.5,
      distinctVoices: true,
      speakerCue: false,
      cloud: { ready: true, backend: 'openai', model: 'tts-1', voice: 'alloy', backends: [] },
      local: {
        ready: false,
        engine: { installed: false, supported: true },
        models: [],
        model: 'kokoro-int8-v1.1',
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

    await vi.waitFor(() => expect(audios.length).toBe(1));
    expect(player.getSnapshot().state).toBe('playing');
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

    // Chunk 2 must transparently fall back to a fresh /api/tts/speak request and revoke chunk 1's URL.
    await vi.waitFor(() => expect(audios.length).toBe(2));
    expect(speakCalls.length).toBe(3);
    expect(revokedUrls).toContain(createdUrls[0]);
    expect(player.getSnapshot().state).toBe('playing');

    player.stop();
    expect(revokedUrls).toContain(createdUrls[1]);
    expect(player.getSnapshot().state).toBe('idle');
  });

  it('uses progressive short-first chunking in local mode for Traditional Chinese prose', async () => {
    const speakTexts: string[] = [];
    vi.stubGlobal(
      'Audio',
      class {
        src: string;
        playbackRate = 1;
        onended: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(src: string) {
          this.src = src;
        }
        play = vi.fn(async () => undefined);
        pause = vi.fn();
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
          speakTexts.push(body.text);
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
      rate: 1,
      distinctVoices: true,
      speakerCue: false,
      cloud: { ready: false, backend: 'openai', model: 'tts-1', voice: 'alloy', backends: [] },
      local: {
        ready: true,
        engine: { installed: true, supported: true },
        models: [],
        model: 'kokoro-v1.1',
        bin: '',
        dir: '',
        warmup: { state: 'ready', ms: 1200 },
      },
      briefing: { model: '', available: [], ready: false },
      platform: 'darwin-arm64',
    });

    const zhText =
      '這是第一句重點摘要。這是第二句詳細說明，補充系統效能測試結果與量化模型在蘋果晶片上的延遲差異。這是第三句接著解釋常駐工作行程與重啟安全機制，確保服務不會留下殘留行程。';
    player.playText({
      sourceId: 'local-zh',
      text: zhText,
      speakerKey: 'a1',
      speakerName: '講解員',
      lang: 'zh-TW',
      alreadySpokenProse: true,
    });

    await vi.waitFor(() => expect(speakTexts.length).toBeGreaterThanOrEqual(2));
    expect(speakTexts[0]!.length).toBeLessThanOrEqual(65);
    expect(speakTexts[1]!.length).toBeLessThanOrEqual(120);
    player.stop();
  });
});
