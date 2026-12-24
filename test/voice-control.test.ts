import { describe, expect, it, vi } from 'vitest';
import type { Conversation, ConversationSummary, SettingsView, VoiceShortcut } from '../src/shared/types';
import {
  extractLatestReplyForSpeech,
  extractPendingApprovals,
  extractPendingItems,
  isVoiceContextStale,
  matchesVoiceShortcut,
  parseVoiceCommand,
  stripMarkdownForSpeech,
  validateVoiceToolCall,
  voiceApprovalGuard,
  type VoiceContextSnapshot,
} from '../src/shared/voiceControl';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { VoiceService } from '../src/server/voice';
import { buildRealtimeMultipart } from '../src/server/voiceControl';
import { executeVoiceCommand, type VoiceExecutorHost } from '../src/web/voiceExecutor';
import { electronVoiceAccelerator } from '../desktop/src/lifecycle';
import { parsePrefs, withVoiceShortcut } from '../desktop/src/prefs';

function makeSummary(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id: overrides.id ?? 'c1',
    title: overrides.title ?? 'Skydive 研究',
    agents: [],
    running: false,
    waiting: false,
    confirmTeam: false,
    asking: false,
    updatedAt: 100,
    createdAt: 100,
    ...overrides,
  };
}

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: overrides.id ?? 'c1',
    title: overrides.title ?? 'Skydive 研究',
    agents: [],
    settings: { cwd: '/tmp/work', permission: 'read-only', mode: 'relay', rounds: 1, maxHops: 4 },
    messages: [],
    agentState: {},
    worktrees: {},
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}

function makeHost(overrides: Partial<VoiceExecutorHost> = {}): {
  host: VoiceExecutorHost;
  navigated: unknown[];
  focused: string[];
  calls: Record<string, unknown[][]>;
  context: VoiceContextSnapshot;
} {
  const navigated: unknown[] = [];
  const focused: string[] = [];
  const calls: Record<string, unknown[][]> = {
    createConversation: [],
    send: [],
    stop: [],
    answerApproval: [],
    confirmPlan: [],
    declinePlan: [],
  };
  const context: VoiceContextSnapshot = { conversationId: 'c1', routeVersion: 1, stopCount: 0 };
  const host: VoiceExecutorHost = {
    lang: 'zh-TW',
    getConversations: () => [makeSummary({ id: 'c1', title: 'Skydive 研究' }), makeSummary({ id: 'c2', title: '週報整理' })],
    getContext: () => ({ ...context }),
    navigate: (r) => navigated.push(r),
    focusAnchor: (a) => focused.push(a),
    refreshConversations: () => {},
    api: {
      getSettings: async () => ({ defaultCwd: '/tmp/work', defaultExtraCwds: [], checksDefault: false }) as unknown as SettingsView,
      createConversation: async (b) => {
        calls.createConversation!.push([b]);
        return makeConversation({ id: 'c-new', title: b.firstMessage ?? '新對話' });
      },
      getConversation: async (id) => makeConversation({ id, title: id === 'c1' ? 'Skydive 研究' : '週報整理' }),
      search: async () => [],
      send: async (...args) => {
        calls.send!.push(args);
        return { ok: true, queued: false };
      },
      stop: async (...args) => {
        calls.stop!.push(args);
        return { ok: true };
      },
      answerApproval: async (...args) => {
        calls.answerApproval!.push(args);
        return { ok: true };
      },
      confirmPlan: async (...args) => {
        calls.confirmPlan!.push(args);
        return { ok: true };
      },
      declinePlan: async (...args) => {
        calls.declinePlan!.push(args);
        return { ok: true };
      },
    },
    ...overrides,
  };
  return { host, navigated, focused, calls, context };
}

describe('parseVoiceCommand (bilingual deterministic parser)', () => {
  it('parses zh-TW control commands accurately', () => {
    expect(parseVoiceCommand('停止這個對話的任務。')).toEqual({ type: 'stop_conversation' });
    expect(parseVoiceCommand('停止 週報整理 對話')).toEqual({ type: 'stop_conversation', query: '週報整理' });
    expect(parseVoiceCommand('開新對話')).toEqual({ type: 'new_chat' });
    expect(parseVoiceCommand('開新對話問：幫我整理會議記錄')).toEqual({ type: 'new_chat', prompt: '幫我整理會議記錄' });
    expect(parseVoiceCommand('打開 Skydive 那個對話')).toEqual({ type: 'switch_conversation', query: 'Skydive' });
    expect(parseVoiceCommand('現在有哪些事在等我？')).toEqual({ type: 'list_waiting' });
    expect(parseVoiceCommand('打開待核准的項目')).toEqual({ type: 'open_decision' });
    expect(parseVoiceCommand('讀一下最新回覆')).toEqual({ type: 'read_latest_reply' });
    expect(parseVoiceCommand('允許這次')).toEqual({ type: 'approve_once', allow: true });
    expect(parseVoiceCommand('拒絕這個請求')).toEqual({ type: 'approve_once', allow: false });
    expect(parseVoiceCommand('接受團隊設計')).toEqual({ type: 'confirm_team', accept: true });
    expect(parseVoiceCommand('跟團隊說，先整理三個方案')).toEqual({
      type: 'send_message',
      text: '先整理三個方案',
      interrupt: false,
    });
    expect(parseVoiceCommand('打斷並說，先改查文件')).toEqual({
      type: 'send_message',
      text: '先改查文件',
      interrupt: true,
    });
  });

  it('parses English control commands accurately', () => {
    expect(parseVoiceCommand('Stop this chat')).toEqual({ type: 'stop_conversation' });
    expect(parseVoiceCommand('New chat and ask summarize the diff')).toEqual({
      type: 'new_chat',
      prompt: 'summarize the diff',
    });
    expect(parseVoiceCommand('Switch to Skydive chat')).toEqual({ type: 'switch_conversation', query: 'Skydive' });
    expect(parseVoiceCommand("What's waiting for me?")).toEqual({ type: 'list_waiting' });
    expect(parseVoiceCommand('Read the latest reply')).toEqual({ type: 'read_latest_reply' });
    expect(parseVoiceCommand('Allow once')).toEqual({ type: 'approve_once', allow: true });
    expect(parseVoiceCommand('Deny request')).toEqual({ type: 'approve_once', allow: false });
    expect(parseVoiceCommand('Accept team design')).toEqual({ type: 'confirm_team', accept: true });
    expect(parseVoiceCommand('Interrupt and say switch to plan B')).toEqual({
      type: 'send_message',
      text: 'switch to plan B',
      interrupt: true,
    });
  });

  it('flags forbidden destructive, outbox-send, and permanent-allow voice commands', () => {
    expect(parseVoiceCommand('刪除這個對話')).toEqual({ type: 'forbidden', action: 'delete_conversation' });
    expect(parseVoiceCommand('Delete this conversation')).toEqual({ type: 'forbidden', action: 'delete_conversation' });
    expect(parseVoiceCommand('確認寄出')).toEqual({ type: 'forbidden', action: 'send_outbox' });
    expect(parseVoiceCommand('Send the email')).toEqual({ type: 'forbidden', action: 'send_outbox' });
    expect(parseVoiceCommand('一律允許')).toEqual({ type: 'forbidden', action: 'approve_always' });
    expect(parseVoiceCommand('Always allow')).toEqual({ type: 'forbidden', action: 'approve_always' });
  });
});

describe('validateVoiceToolCall & safety boundaries', () => {
  it('blocks forbidden tool names and strips/blocks always=true on approve_once', () => {
    expect(validateVoiceToolCall('delete_conversation', { conversationId: 'c1' })).toEqual({
      type: 'forbidden',
      action: 'delete_conversation',
      target: 'c1',
    });
    expect(validateVoiceToolCall('answer_outbox', { itemId: 'o1' })).toEqual({
      type: 'forbidden',
      action: 'send_outbox',
      target: 'o1',
    });
    expect(validateVoiceToolCall('approve_once', { allow: true, always: true })).toEqual({
      type: 'forbidden',
      action: 'approve_always',
    });
    expect(validateVoiceToolCall('approve_once', { allow: true, approvalId: 'a1' })).toEqual({
      type: 'approve_once',
      allow: true,
      approvalId: 'a1',
    });
  });

  it('rejects stale voice contexts after chat switch or Stop', async () => {
    const { host, calls, context } = makeHost();
    const captured: VoiceContextSnapshot = { conversationId: 'c1', routeVersion: 1, stopCount: 0 };

    // Simulate user switching conversation while transcription was in flight.
    context.conversationId = 'c2';
    context.routeVersion = 2;
    expect(isVoiceContextStale(captured, context)).toBe(true);

    const stopRes = await executeVoiceCommand({ type: 'stop_conversation' }, captured, host);
    expect(stopRes.ok).toBe(false);
    expect(calls.stop).toHaveLength(0);

    const sendRes = await executeVoiceCommand({ type: 'send_message', text: 'hello' }, captured, host);
    expect(sendRes.ok).toBe(false);
    expect(calls.send).toHaveLength(0);

    // Simulate staying on c1, but user pressed Stop while transcription was in flight.
    context.conversationId = 'c1';
    context.routeVersion = 1;
    context.stopCount = 1;
    const sendAfterStop = await executeVoiceCommand({ type: 'send_message', text: 'late msg' }, captured, host);
    expect(sendAfterStop.ok).toBe(false);
    expect(calls.send).toHaveLength(0);
  });

  it('allows single unambiguous approval strictly with always=false, and disambiguates multiple approvals', async () => {
    const oneApprovalConv = makeConversation({
      id: 'c1',
      title: 'Skydive 研究',
      messages: [
        {
          id: 'm1',
          author: { kind: 'agent', agentId: 'a1' },
          agentName: 'Claude',
          status: 'streaming',
          createdAt: 100,
          parts: [
            {
              type: 'approval',
              id: 'ap-1',
              kind: 'command',
              tool: 'Bash',
              detail: 'npm test',
              status: 'pending',
            },
          ],
        },
      ],
    });
    const { host, calls } = makeHost();
    host.api.getConversation = async () => oneApprovalConv;
    const captured: VoiceContextSnapshot = { conversationId: 'c1', routeVersion: 1, stopCount: 0 };
    const res = await executeVoiceCommand({ type: 'approve_once', allow: true }, captured, host);
    expect(res.ok).toBe(true);
    expect(calls.answerApproval).toEqual([['c1', 'ap-1', { allow: true, always: false }]]);

    // Multiple pending approvals -> refuses to guess and returns choices with zero API calls.
    const twoApprovalsConv = makeConversation({
      id: 'c1',
      title: 'Skydive 研究',
      messages: [
        {
          id: 'm1',
          author: { kind: 'agent', agentId: 'a1' },
          agentName: 'Claude',
          status: 'streaming',
          createdAt: 100,
          parts: [
            {
              type: 'approval',
              id: 'ap-1',
              kind: 'command',
              tool: 'Bash',
              detail: 'npm test',
              status: 'pending',
            },
            {
              type: 'approval',
              id: 'ap-2',
              kind: 'command',
              tool: 'Bash',
              detail: 'git status',
              status: 'pending',
            },
          ],
        },
      ],
    });
    const host2 = makeHost();
    host2.host.api.getConversation = async () => twoApprovalsConv;
    const ambig = await executeVoiceCommand({ type: 'approve_once', allow: true }, captured, host2.host);
    expect(ambig.ok).toBe(false);
    expect(ambig.choices?.length).toBe(2);
    expect(host2.calls.answerApproval).toHaveLength(0);

    // Guard unit check for always_forbidden
    expect(
      voiceApprovalGuard({
        captured,
        current: captured,
        candidates: extractPendingApprovals(oneApprovalConv),
        requestedAlways: true,
      }),
    ).toEqual({ ok: false, reason: 'always_forbidden' });
  });

  it('never executes outbox sends by voice and jumps to the outbox card instead', async () => {
    const outboxConv = makeConversation({
      id: 'c2',
      title: '週報整理',
      messages: [
        {
          id: 'm2',
          author: { kind: 'agent', agentId: 'a1' },
          agentName: 'Claude',
          status: 'done',
          createdAt: 200,
          parts: [
            {
              type: 'outbox',
              id: 'ob-1',
              tool: 'mail_send',
              title: '寄給團隊週報',
              preview: { fields: [] },
              status: 'pending',
            },
          ],
        },
      ],
    });
    const { host, navigated, focused } = makeHost({
      getConversations: () => [makeSummary({ id: 'c2', title: '週報整理', waiting: true })],
    });
    host.api.getConversation = async () => outboxConv;
    const res = await executeVoiceCommand(
      { type: 'forbidden', action: 'send_outbox' },
      { conversationId: 'c1', routeVersion: 1, stopCount: 0 },
      host,
    );
    expect(res.ok).toBe(false);
    expect(navigated).toEqual([{ page: 'chat', id: 'c2' }]);
    expect(focused).toEqual(['outbox-ob-1']);
    expect(extractPendingItems(outboxConv)).toHaveLength(1);
  });
});

describe('speech summary extraction', () => {
  it('prefers completed lead review summary and strips markdown', () => {
    const conv = makeConversation({
      messages: [
        { id: 'u1', author: { kind: 'user' }, status: 'done', createdAt: 1, parts: [{ type: 'text', text: '幫我分析' }] },
        {
          id: 'a1',
          author: { kind: 'agent', agentId: 'c1' },
          agentName: 'Claude',
          status: 'done',
          createdAt: 2,
          parts: [{ type: 'text', text: '## 詳細內容\n```ts\nconst x = 1;\n```\n這是 **完整** 回覆。' }],
        },
        {
          id: 'r1',
          author: { kind: 'system' },
          agentName: 'Lead',
          status: 'done',
          createdAt: 3,
          parts: [],
          review: {
            status: 'ready',
            lead: { provider: 'claude' },
            summary: '**結論**：已完成分析，建議採用 [方案 A](https://example.com)。',
          },
        },
      ],
    });
    const summary = extractLatestReplyForSpeech(conv);
    expect(summary?.isReview).toBe(true);
    expect(summary?.text).toBe('結論：已完成分析，建議採用 方案 A。');
    expect(stripMarkdownForSpeech('```js\nfoo()\n```\n**Hello** [world](https://x.test)')).toBe('Hello world');
  });
});

describe('shortcuts & desktop preferences', () => {
  it('matches browser shortcuts and ignores IME composition', () => {
    expect(matchesVoiceShortcut({ code: 'Space', altKey: true }, 'Alt+Space')).toBe(true);
    expect(matchesVoiceShortcut({ code: 'Space', altKey: true, isComposing: true }, 'Alt+Space')).toBe(false);
    expect(matchesVoiceShortcut({ code: 'Space', ctrlKey: true }, 'Control+Space')).toBe(true);
    expect(matchesVoiceShortcut({ code: 'Space', ctrlKey: true, shiftKey: true }, 'Control+Shift+Space')).toBe(true);
    expect(matchesVoiceShortcut({ code: 'Space', altKey: true }, 'off')).toBe(false);
  });

  it('maps Electron accelerators and validates DesktopPrefs.voiceShortcut', () => {
    expect(electronVoiceAccelerator(undefined)).toBe('Alt+Space');
    expect(electronVoiceAccelerator('Control+Shift+Space')).toBe('Control+Shift+Space');
    expect(electronVoiceAccelerator('off')).toBeNull();
    const parsed = parsePrefs(JSON.stringify({ voiceShortcut: 'Control+Space' }));
    expect(parsed.voiceShortcut).toBe('Control+Space');
    expect(withVoiceShortcut(parsed, 'Alt+Space')?.voiceShortcut).toBe('Alt+Space');
    expect(withVoiceShortcut(parsed, 'Control+Space')).toBeUndefined();
    expect(withVoiceShortcut(parsed, 'invalid')).toBeUndefined();
  });
});

describe('server voice control HTTP routes', () => {
  const HOST = { host: '127.0.0.1:8787' };
  const jsonReq = (method: string, body: unknown) => ({
    method,
    headers: { ...HOST, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  function setupApp(opts: { openAiKey?: string; onSend?: (url: URL, req: unknown) => Promise<Response> } = {}) {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    if (opts.openAiKey) {
      settings.backends.setApiKey('openai', opts.openAiKey);
    }
    const store = new Store(db);
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const orchestrator = new Orchestrator(store, hub, settings);
    const voice = new VoiceService(settings);
    const shortcuts: VoiceShortcut[] = [];
    const app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers,
      voice,
      desktopVoiceShortcut: (s) => shortcuts.push(s),
      voiceControlDeps: opts.onSend
        ? {
            send: opts.onSend as never,
            llmDeps: {
              send: opts.onSend as never,
              net: { lookup: async () => ['1.2.3.4'] },
              relayPorts: () => [],
              own: () => [],
            },
          }
        : undefined,
    });
    return { app, settings, shortcuts };
  }

  it('updates voice control settings and syncs desktop shortcut on localhost', async () => {
    const { app, shortcuts } = setupApp();
    const res = await app.request(
      'http://127.0.0.1:8787/api/voice/settings',
      jsonReq('PUT', {
        controlMode: 'realtime',
        tts: false,
        shortcut: 'Control+Shift+Space',
        realtimeModel: 'gpt-realtime-2.1',
        realtimeVoice: 'coral',
        parserModel: 'openai/gpt-5.4-mini',
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { control: Record<string, unknown> };
    expect(body.control).toMatchObject({
      mode: 'realtime',
      tts: false,
      shortcut: 'Control+Shift+Space',
      realtimeModel: 'gpt-realtime-2.1',
      realtimeVoice: 'coral',
      parserModel: 'openai/gpt-5.4-mini',
      realtimeReady: false,
    });
    expect(shortcuts).toEqual(['Control+Shift+Space']);
  });

  it('parses utterances with local rules first and safely validates optional model output', async () => {
    const sendSpy = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ tool: 'approve_once', args: { allow: true, always: true } }) } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    const { app, settings } = setupApp({ openAiKey: 'sk-secret-key', onSend: sendSpy });
    settings.setVoice({ parserModel: 'openai/gpt-5.4-mini' });

    // Local rule hit: zero model calls.
    const ruleRes = await app.request('http://127.0.0.1:8787/api/voice/parse', jsonReq('POST', { text: '現在有哪些事在等我' }));
    expect(ruleRes.status).toBe(200);
    expect(await ruleRes.json()).toEqual({ command: { type: 'list_waiting' }, source: 'rules' });
    expect(sendSpy).not.toHaveBeenCalled();

    // Free-form utterance falls back to model, and server still enforces forbidden always=true guard!
    const modelRes = await app.request('http://127.0.0.1:8787/api/voice/parse', jsonReq('POST', { text: '以後這種都直接過啦' }));
    expect(modelRes.status).toBe(200);
    expect(await modelRes.json()).toEqual({
      command: { type: 'forbidden', action: 'approve_always' },
      source: 'model',
    });
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it('exchanges WebRTC SDP on the server without exposing the OpenAI API key', async () => {
    const seen: { url: string; auth?: string; body?: string }[] = [];
    const { app } = setupApp({
      openAiKey: 'sk-test-never-expose',
      onSend: async (url, req) => {
        const r = req as { headers: Record<string, string>; body?: string };
        seen.push({ url: url.href, auth: r.headers.Authorization, body: r.body });
        return new Response('v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\n', {
          status: 201,
          headers: { 'content-type': 'application/sdp' },
        });
      },
    });

    const badRes = await app.request('http://127.0.0.1:8787/api/voice/realtime/session', jsonReq('POST', { sdp: 'not-an-sdp' }));
    expect(badRes.status).toBe(400);

    const okRes = await app.request(
      'http://127.0.0.1:8787/api/voice/realtime/session',
      jsonReq('POST', { sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\n' }),
    );
    expect(okRes.status).toBe(200);
    const jsonText = await okRes.text();
    expect(jsonText).not.toContain('sk-test-never-expose');
    const json = JSON.parse(jsonText) as { sdp: string; model: string; voice: string };
    expect(json.sdp).toContain('v=0');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('https://api.openai.com/v1/realtime/calls');
    expect(seen[0]!.auth).toBe('Bearer sk-test-never-expose');
    expect(seen[0]!.body).toContain('Content-Type: application/sdp');
    expect(seen[0]!.body).toContain('"type":"realtime"');

    // Multipart helper sanity check
    const mp = buildRealtimeMultipart('v=0', { type: 'realtime' }, 'b1');
    expect(mp.contentType).toBe('multipart/form-data; boundary=b1');
    expect(mp.body).toContain('--b1--');
  });

  it('refuses realtime session when OpenAI API key is not configured', async () => {
    const { app } = setupApp();
    const res = await app.request('http://127.0.0.1:8787/api/voice/realtime/session', jsonReq('POST', { sdp: 'v=0\r\ns=-\r\n' }));
    expect(res.status).toBe(503);
  });
});
