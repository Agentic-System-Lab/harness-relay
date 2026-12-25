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
});
