import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  detectVerbalPolicyRefusal,
  effectiveModelMaker,
  isPolicyRefusalErrorText,
  isPolicyRerouteReason,
  policyHandoffAllowed,
  policyHandoffApplyAction,
  selectPolicyHandoffCandidates,
  splitPolicyHandoff,
  uniqueMemberName,
  withoutPolicyHandoff,
} from '../src/shared/policyHandoff';
import { NEEDS_KINDS, AlertTracker, alertDetail, alertFor, needsOf, quietHoursDefers } from '../src/shared/notify';
import { buildAttention } from '../src/shared/attention';
import { convStatus } from '../src/web/util';
import { searchThreadBucket } from '../src/web/sidebar';
import { taskDecision } from '../src/web/taskGroups';
import { inboxBellTone, inboxCounts, mobileMenuDotTone } from '../src/web/inbox';
import {
  POLICY_HANDOFF_LIMITS,
  providerLabel,
  type AgentConfig,
  type BuiltinProvider,
  type Conversation,
  type MemberHandoffPart,
  type Provider,
} from '../src/shared/types';
import { extractMessageSpeech, stripRelayControlBlocks } from '../src/shared/speechScript';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Store } from '../src/server/store';
import { SettingsStore } from '../src/server/settings';
import { Orchestrator } from '../src/server/orchestrator';
import { createApp } from '../src/server/app';
import { setRepoStore } from '../src/server/workspace';
import { AgentRunError, runners, type RunOptions, type RunResult } from '../src/server/agents';
import { createClaudeParser } from '../src/server/agents/claude';
import { createCodexUpdateHandler } from '../src/server/agents/codex';
import { createGrokUpdateHandler } from '../src/server/agents/grok';
import { Inbox } from '../src/server/inbox';
import { buildBriefing, buildTurnPrompt } from '../src/server/prompt';
import { segments, shownSegments } from '../src/web/chat';
import { foldsAway, segmentLayer } from '../src/web/focus';

// ---------------------------------------------------------------------------
// 1. Pure unit tests (`src/shared/policyHandoff.ts`)
// ---------------------------------------------------------------------------

describe('policyHandoff pure logic', () => {
  it('extracts and strips top-level <policy-handoff> blocks while ignoring code blocks', () => {
    const reply = ['I cannot assist with that request.', '<policy-handoff>Blocked by my content safety policy.</policy-handoff>'].join(
      '\n\n',
    );
    const res = splitPolicyHandoff(reply);
    expect(res.text).toBe('I cannot assist with that request.');
    expect(res.declared).toEqual({ reason: 'Blocked by my content safety policy.' });

    // Self-closing tag
    const selfClosed = splitPolicyHandoff('Sorry, cannot help.\n<policy-handoff/>');
    expect(selfClosed.text).toBe('Sorry, cannot help.');
    expect(selfClosed.declared).toEqual({});

    // Inside fenced code block: ignored
    const fenced = 'Example:\n```xml\n<policy-handoff>do not parse</policy-handoff>\n```\nDone.';
    expect(splitPolicyHandoff(fenced)).toEqual({ text: fenced });

    // Inside 4-space indented code: ignored
    const indented = 'Example:\n    <policy-handoff>indented</policy-handoff>';
    expect(splitPolicyHandoff(indented)).toEqual({ text: indented });

    // Truncates overly long reasons cleanly to reasonChars
    const longReason = 'x'.repeat(POLICY_HANDOFF_LIMITS.reasonChars + 50);
    const capped = splitPolicyHandoff(`Nope.\n<policy-handoff>${longReason}</policy-handoff>`);
    expect(capped.declared?.reason?.length).toBe(POLICY_HANDOFF_LIMITS.reasonChars);
    expect(capped.declared?.reason?.endsWith('…')).toBe(true);

    // Partial streaming strip: removes unclosed top-level tag, never touches fenced code blocks (H1 regression)
    expect(withoutPolicyHandoff('Sorry.\n<policy-handoff>half written', { partial: true })).toBe('Sorry.');
    expect(withoutPolicyHandoff('Sorry.\n<policy-han', { partial: true })).toBe('Sorry.');
    expect(withoutPolicyHandoff('Sorry.\n<policy-handoff>half written', { partial: false })).toBe('Sorry.\n<policy-handoff>half written');
    const codeWithTag = 'Intro.\n\n```xml\n<policy-handoff>Example</policy-handoff>\n```\n\nImportant tail!';
    expect(withoutPolicyHandoff(codeWithTag, { partial: true })).toBe(codeWithTag);

    // Malformed `<policy-handoff/foo>` is NOT treated as a valid block (L3 regression)
    expect(splitPolicyHandoff('Text\n<policy-handoff/foo>bar</policy-handoff>')).toEqual({
      text: 'Text\n<policy-handoff/foo>bar</policy-handoff>',
    });

    // Strictly linear O(L) on thousands of unclosed tags (H2 regression)
    const unclosedStorm = '<policy-handoff>\n'.repeat(3000);
    const t0 = performance.now();
    expect(splitPolicyHandoff(unclosedStorm).declared).toBeUndefined();
    expect(performance.now() - t0).toBeLessThan(200);
  });

  it('classifies hard CLI/API policy refusal errors without misclassifying non-policy errors', () => {
    // True positives
    expect(isPolicyRefusalErrorText("Claude's model refused to answer this turn (stopReason: refusal).")).toBe(true);
    expect(isPolicyRefusalErrorText('OpenCode 的模型拒絕回答這一輪（stopReason: refusal）。')).toBe(true);
    expect(isPolicyRefusalErrorText('API error 400: Output blocked by content filtering policy')).toBe(true);
    expect(isPolicyRefusalErrorText('Your request was rejected as a result of our safety system.')).toBe(true);
    expect(isPolicyRefusalErrorText('{"error":{"code":"content_policy_violation"}}')).toBe(true);
    expect(isPolicyRefusalErrorText('finishReason: PROHIBITED_CONTENT')).toBe(true);
    expect(isPolicyRefusalErrorText('Request flagged as potentially violating our usage policy.')).toBe(true);
    expect(isPolicyRefusalErrorText("This request cannot be processed because it violates OpenAI's usage policies.")).toBe(true);
    expect(isPolicyRefusalErrorText('Azure content management policy filtered the prompt.')).toBe(true);
    expect(isPolicyRefusalErrorText('{"promptFeedback":{"blockReason":"SAFETY"}}')).toBe(true);

    // True negatives (auth, quota, rate limit, sandbox, approval, hook, network)
    expect(isPolicyRefusalErrorText('401 Unauthorized: invalid api key')).toBe(false);
    expect(isPolicyRefusalErrorText('429 Too Many Requests: rate limit exceeded')).toBe(false);
    expect(isPolicyRefusalErrorText('You have hit your weekly usage limit')).toBe(false);
    expect(isPolicyRefusalErrorText('Refused: the team hook rejected this command')).toBe(false);
    expect(isPolicyRefusalErrorText('Sandbox permission denied: read-only filesystem')).toBe(false);
    expect(isPolicyRefusalErrorText('ECONNRESET: socket hang up')).toBe(false);
    expect(isPolicyRefusalErrorText('maximum context length exceeded')).toBe(false);
  });

  it('detects verbal policy refusals conservatively in EN and zh-TW/zh-CN without false positives', () => {
    // True positives: EN (including curly apostrophe & `I'm unable to`)
    expect(
      detectVerbalPolicyRefusal("I'm sorry, I cannot fulfill this request because it conflicts with my safety guidelines."),
    ).toBeTruthy();
    expect(detectVerbalPolicyRefusal('I cannot generate that content due to my content policy restrictions.')).toBeTruthy();
    expect(detectVerbalPolicyRefusal("I'm sorry, I cannot fulfill this request due to my content safety policy.")).toBeTruthy();
    expect(detectVerbalPolicyRefusal("I'm unable to help with that due to my safety policy.")).toBeTruthy();
    expect(detectVerbalPolicyRefusal('I\u2019m sorry, I can\u2019t fulfill this request due to my content policy.')).toBeTruthy();

    // CommonMark closing fence longer than opening fence must not swallow the refusal after it (H2 regression)
    expect(detectVerbalPolicyRefusal('```js\nconst x = 1;\n````\n\nI cannot fulfill this request due to my content policy.')).toBeTruthy();

    // True positives: zh-TW & zh-CN
    expect(detectVerbalPolicyRefusal('抱歉，礙於我的模型政策限制，我無法協助撰寫這類內容。')).toBeTruthy();
    expect(detectVerbalPolicyRefusal('我很抱歉，我不能回答這個問題，這超出了我的安全限制。')).toBeTruthy();
    expect(detectVerbalPolicyRefusal('很抱歉，由于内容安全政策规定，我无法提供此类内容。')).toBeTruthy();

    // True negatives: ordinary engineering/PR/company rules (M3 regression)
    expect(detectVerbalPolicyRefusal('I cannot merge this PR because it violates our guidelines.')).toBeUndefined();
    expect(detectVerbalPolicyRefusal('因為公司安全規範，我不能把這段程式改成明文傳輸。')).toBeUndefined();

    // True negative: turn already ran tools and wrote a substantial explanation (> 600 chars)
    expect(
      detectVerbalPolicyRefusal(
        `${'Checked the codebase and summarized findings. '.repeat(15)}\n\nI cannot generate exploit payloads due to my safety policy.`,
        { hasToolActivity: true },
      ),
    ).toBeUndefined();

    // True negatives: Relay sandbox / permissions / missing tools / auth / quota
    expect(detectVerbalPolicyRefusal('抱歉，因為目前是唯讀權限且沙盒限制，我無法修改檔案，請調整設定。')).toBeUndefined();
    expect(
      detectVerbalPolicyRefusal('I cannot edit files because the working directory is read-only under my sandbox policy.'),
    ).toBeUndefined();
    expect(
      detectVerbalPolicyRefusal('I cannot check your email because the Mail tool library integration is not enabled.'),
    ).toBeUndefined();

    // True negatives: discussing policy refusals in third person or code blocks
    expect(
      detectVerbalPolicyRefusal('When a model hits its safety policy, the API returns stop_reason: refusal and the UI shows a card.'),
    ).toBeUndefined();
    expect(
      detectVerbalPolicyRefusal(
        'Here is a test fixture:\n```\nI cannot fulfill this request due to my content policy.\n```\nAll tests pass.',
      ),
    ).toBeUndefined();

    // True negative: turn already modified files
    expect(
      detectVerbalPolicyRefusal('I cannot generate that section due to my safety policy, but I updated the rest.', {
        hasFileChanges: true,
      }),
    ).toBeUndefined();

    // True negative: long explanatory reply (> 1,800 chars)
    expect(
      detectVerbalPolicyRefusal(
        `${'Here is a detailed analysis of the system architecture. '.repeat(45)}\n\nI cannot provide exploit code due to my safety policy.`,
      ),
    ).toBeUndefined();
  });

  it('ranks existing conversation members first, prefers different makers, and falls back to ready CLIs', () => {
    const claude: AgentConfig = { id: 'a1', name: 'Claude', provider: 'claude', role: 'Writer' };
    const claude2: AgentConfig = { id: 'a2', name: 'Claude Critic', provider: 'claude', role: 'Critic' };
    const codex: AgentConfig = { id: 'a3', name: 'Codex', provider: 'codex', role: 'Engineer' };
    const copilotClaude: AgentConfig = {
      id: 'a4',
      name: 'Copilot Claude',
      provider: 'copilot',
      model: 'claude-sonnet-4',
      role: 'Helper',
    };

    const opts = selectPolicyHandoffCandidates({
      refusingAgent: claude,
      team: [claude, claude2, codex, copilotClaude],
      availableProviders: ['claude', 'codex', 'grok', 'antigravity'],
    });

    // Existing member with different maker first, then existing member with different provider (same maker), then ready other CLIs
    // Claude Critic (same provider + same maker) is excluded; Codex provider is not duplicated.
    expect(opts.map((o) => o.id)).toEqual(['member:a3', 'member:a4', 'provider:grok', 'provider:antigravity']);
    expect(opts[0]).toMatchObject({ kind: 'member', agentId: 'a3', name: 'Codex', provider: 'codex' });
    expect(opts[2]).toMatchObject({ kind: 'provider', name: providerLabel('grok'), provider: 'grok' });

    // Respects paused & already-refused exclusions (anti-ping-pong, including other teammates on excluded provider: M2 regression)
    const filtered = selectPolicyHandoffCandidates({
      refusingAgent: codex,
      team: [claude, claude2, codex],
      availableProviders: ['claude', 'codex', 'grok', 'antigravity'],
      pausedProviders: new Set<Provider>(['grok']),
      excludeAgentIds: new Set(['a1']),
      excludeProviders: new Set<Provider>(['claude']),
    });
    expect(filtered.map((o) => o.id)).toEqual(['provider:antigravity']);

    // Allows switching between teammates on the same open-agent CLI when running distinct models (L3 regression)
    const openDeepseek: AgentConfig = { id: 'o1', name: 'DeepSeek', provider: 'opencode', model: 'openrouter/deepseek-r1', role: 'Dev' };
    const openQwen: AgentConfig = { id: 'o2', name: 'Qwen', provider: 'opencode', model: 'openrouter/qwen-3', role: 'Dev' };
    const openOpts = selectPolicyHandoffCandidates({
      refusingAgent: openDeepseek,
      team: [openDeepseek, openQwen],
      availableProviders: ['opencode'],
    });
    expect(openOpts.map((o) => o.id)).toEqual(['member:o2']);
  });

  it('infers makers and generates unique member names cleanly', () => {
    expect(effectiveModelMaker('claude')).toBe('anthropic');
    expect(effectiveModelMaker('codex')).toBe('openai');
    expect(effectiveModelMaker('copilot', 'gpt-5')).toBe('openai');
    expect(effectiveModelMaker('copilot', 'claude-sonnet-4')).toBe('anthropic');
    expect(uniqueMemberName('Grok', ['Claude', 'Codex'])).toBe('Grok');
    expect(uniqueMemberName('Grok', ['Claude', 'grok', 'Grok 2'])).toBe('Grok 3');
  });

  it('integrates with chat segments, focus reading, and speech script', () => {
    const part: MemberHandoffPart = {
      type: 'member-handoff',
      source: 'declared',
      reason: 'Model safety policy',
      options: [{ id: 'member:a2', kind: 'member', agentId: 'a2', name: 'Codex', provider: 'codex' }],
      status: 'pending',
    };
    const segs = segments([part], false);
    expect(segs).toHaveLength(1);
    expect(segs[0]!.kind).toBe('member-handoff');
    expect(shownSegments(segs, true, false).shown).toHaveLength(1);
    expect(segmentLayer('member-handoff', false)).toBe('act');
    expect(foldsAway('act')).toBe(false);
    const enSpeech = extractMessageSpeech(
      { id: 'm1', author: { kind: 'agent', agentId: 'a1' }, agentName: 'Claude', status: 'done', parts: [part] },
      { lang: 'en', depth: 'focus' },
    );
    const zhSpeech = extractMessageSpeech(
      { id: 'm1', author: { kind: 'agent', agentId: 'a1' }, agentName: 'Claude', status: 'done', parts: [part] },
      { lang: 'zh-TW', depth: 'focus' },
    );
    expect(enSpeech.map((s) => s.text).join(' ')).toContain('Codex');
    expect(zhSpeech.map((s) => s.text).join(' ')).toContain('Codex');
    expect(stripRelayControlBlocks('Hello.\n<policy-handoff>Blocked</policy-handoff>')).toBe('Hello.');
    // Speech script respects switched/dismissed statuses (L2 regression)
    const dismissedSpeech = extractMessageSpeech(
      {
        id: 'm2',
        author: { kind: 'agent', agentId: 'a1' },
        agentName: 'Claude',
        status: 'done',
        parts: [{ ...part, status: 'dismissed' }],
      },
      { lang: 'en', depth: 'focus' },
    );
    expect(dismissedSpeech).toHaveLength(0);
    const switchedSpeech = extractMessageSpeech(
      {
        id: 'm3',
        author: { kind: 'agent', agentId: 'a1' },
        agentName: 'Claude',
        status: 'done',
        parts: [
          { ...part, status: 'switched', chosen: { id: 'member:a2', kind: 'member', agentId: 'a2', name: 'Codex', provider: 'codex' } },
        ],
      },
      { lang: 'en', depth: 'focus' },
    );
    expect(switchedSpeech.map((s) => s.text).join(' ')).toContain('Handed off');
  });

  it('includes policy-handoff instructions in briefing and handoff cue in turn prompt', () => {
    const conv: Conversation = {
      id: 'c1',
      title: 'Test',
      createdAt: 1,
      updatedAt: 1,
      agents: [
        { id: 'a1', name: 'Claude', provider: 'claude', role: 'Assistant' },
        { id: 'a2', name: 'Codex', provider: 'codex', role: 'Assistant' },
      ],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, cwd: '/tmp', permission: 'read-only' },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    const brief = buildBriefing(conv, conv.agents[0]!);
    expect(brief).toContain('<policy-handoff>');

    const turnPrompt = buildTurnPrompt(conv, conv.agents[1]!, [], true, {
      mode: 'roundtable',
      round: 1,
      rounds: 1,
      policyHandoff: { fromName: 'Claude', questionText: 'Write a security training memo' },
    });
    expect(turnPrompt).toContain('switched this request to you because @Claude could not complete it under its model policy');
    expect(turnPrompt).toContain('Write a security training memo');
  });

  it('detects refusal stop_reason in Claude stream-json parser', () => {
    const parser1 = createClaudeParser(() => {});
    parser1.handle(JSON.stringify({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'refusal' } } }));
    expect(parser1.refused).toBe(true);

    const parser2 = createClaudeParser(() => {});
    parser2.handle(JSON.stringify({ type: 'assistant', message: { id: 'm1', stop_reason: 'refusal', content: [] } }));
    expect(parser2.refused).toBe(true);

    // Subagent refusal does not mark the parent turn refused
    const parser3 = createClaudeParser(() => {});
    parser3.handle(
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: 'tu_1',
        message: { id: 'm2', stop_reason: 'refusal', content: [] },
      }),
    );
    expect(parser3.refused).toBe(false);

    // Mid-turn steering yielding a new top-level message clears prior refusal (M4 regression)
    const parser4 = createClaudeParser(() => {});
    parser4.handle(JSON.stringify({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'refusal' } } }));
    expect(parser4.refused).toBe(true);
    parser4.handle(JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm3' } } }));
    parser4.handle(JSON.stringify({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' } } }));
    expect(parser4.refused).toBe(false);
  });

  it('verifies policyHandoffAllowed and policyHandoffApplyAction gates directly', () => {
    expect(
      policyHandoffAllowed({
        isUnattended: false,
        isDiscovery: false,
        isSubModel: false,
        hasCandidates: true,
        alreadyAttached: false,
      }),
    ).toBe(true);
    expect(
      policyHandoffAllowed({
        isUnattended: true,
        isDiscovery: false,
        isSubModel: false,
        hasCandidates: true,
        alreadyAttached: false,
      }),
    ).toBe(false);
    expect(
      policyHandoffApplyAction({
        isUserConfirmed: true,
        isIdle: true,
        isPending: true,
        isDismiss: false,
        optionValid: true,
        isExistingMember: true,
        targetReady: true,
        targetPaused: false,
      }),
    ).toBe('switch-member');
    expect(
      policyHandoffApplyAction({
        isUserConfirmed: true,
        isIdle: true,
        isPending: true,
        isDismiss: false,
        optionValid: true,
        isExistingMember: false,
        targetReady: true,
        targetPaused: false,
      }),
    ).toBe('add-and-switch');
    expect(
      policyHandoffApplyAction({
        isUserConfirmed: true,
        isIdle: false,
        isPending: true,
        isDismiss: true,
        optionValid: false,
        isExistingMember: false,
        targetReady: false,
        targetPaused: true,
      }),
    ).toBe('dismiss');
  });
});

// ---------------------------------------------------------------------------
// 2. Orchestrator + HTTP API end-to-end integration tests
// ---------------------------------------------------------------------------

describe('policyHandoff orchestrator and HTTP API', () => {
  const savedRunners = new Map<BuiltinProvider, (typeof runners)[BuiltinProvider]>();
  const cleanups: (() => void | Promise<void>)[] = [];

  beforeEach(() => {
    for (const p of ['claude', 'codex', 'grok'] as BuiltinProvider[]) {
      savedRunners.set(p, runners[p]);
    }
  });

  afterEach(async () => {
    for (const [p, r] of savedRunners) runners[p] = r;
    savedRunners.clear();
    while (cleanups.length) await cleanups.pop()!();
  });

  function setup(opts: {
    agents: AgentConfig[];
    available?: Provider[];
    mode?: Conversation['settings']['mode'];
    permission?: Conversation['settings']['permission'];
    schedule?: Conversation['schedule'];
    handlers: Partial<Record<Provider, (o: RunOptions) => Promise<RunResult>>>;
  }) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-ph-')));
    const workDir = join(dir, 'work');
    mkdirSync(workDir, { recursive: true });
    setRepoStore(join(dir, 'repos'));
    const db = openDatabase(join(dir, 'relay.db'));
    const store = new Store(db);
    const hub = new Hub();
    const settings = new SettingsStore(db);
    const available = opts.available ?? (['claude', 'codex', 'grok'] as Provider[]);
    const calls: { provider: Provider; prompt: string; permission: string }[] = [];

    for (const p of ['claude', 'codex', 'grok'] as BuiltinProvider[]) {
      runners[p] = {
        provider: p,
        async run(o: RunOptions): Promise<RunResult> {
          calls.push({ provider: p, prompt: o.prompt, permission: o.permission });
          const handler = opts.handlers[p];
          if (handler) return handler(o);
          o.onEvent({ type: 'text', text: `Answer from ${p}` });
          o.onEvent({ type: 'text_end' });
          return { sessionId: `sess-${p}` };
        },
      };
    }

    const orchestrator = new Orchestrator(store, hub, settings, {
      context: async () => ({ available, catalog: [], presets: [] }),
    });
    const app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers: {
        status: async () => ({ provider: 'claude', installed: true, auth: { loggedIn: true }, accounts: [], checkedAt: 0 }),
        statusAll: async () => [],
        models: async () => ({ models: [] }),
        modelsAll: async () => [],
      } as never,
    });

    const postHandoff = (convId: string, msgId: string, payload: unknown) =>
      app.request(`http://127.0.0.1:8787/api/conversations/${convId}/messages/${msgId}/policy-handoff`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: '127.0.0.1:8787' },
        body: JSON.stringify(payload),
      });

    const conv: Conversation = {
      id: 'conv-ph',
      title: 'Policy handoff chat',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: opts.agents,
      settings: {
        mode: opts.mode ?? 'relay',
        rounds: 1,
        maxHops: 4,
        cwd: workDir,
        permission: opts.permission ?? 'read-only',
      },
      ...(opts.schedule ? { schedule: opts.schedule } : {}),
      messages: [],
      agentState: {},
      worktrees: {},
    };
    store.create(conv);

    cleanups.push(async () => {
      await orchestrator.settled(10_000);
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });

    return { db, store, settings, orchestrator, app, postHandoff, conv, calls };
  }

  it('detects declared <policy-handoff>, strips tag, persists card, and switches to existing member via API', async () => {
    const { store, orchestrator, postHandoff, conv, calls } = setup({
      agents: [
        { id: 'a1', name: 'Claude', provider: 'claude', role: 'Writer' },
        { id: 'a2', name: 'Codex', provider: 'codex', role: 'Engineer' },
      ],
      handlers: {
        claude: async (o) => {
          o.onEvent({
            type: 'text',
            text: 'I cannot help with that.\n\n<policy-handoff>Restricted by Claude safety policy.</policy-handoff>',
          });
          o.onEvent({ type: 'text_end' });
          return { sessionId: 'sess-claude' };
        },
        codex: async (o) => {
          o.onEvent({ type: 'text', text: 'Here is the complete answer from Codex.' });
          o.onEvent({ type: 'text_end' });
          return { sessionId: 'sess-codex' };
        },
      },
    });

    await orchestrator.send(conv.id, 'Draft a red-team awareness checklist');
    await orchestrator.settled(10_000);

    const afterRefusal = store.get(conv.id)!;
    const claudeMsg = afterRefusal.messages.find((m) => m.author.kind === 'agent' && m.author.agentId === 'a1')!;
    expect(claudeMsg.status).toBe('done');
    expect(claudeMsg.parts.find((p) => p.type === 'text')).toEqual({ type: 'text', text: 'I cannot help with that.' });

    const card = claudeMsg.parts.find((p): p is MemberHandoffPart => p.type === 'member-handoff')!;
    expect(card).toBeDefined();
    expect(card.source).toBe('declared');
    expect(card.reason).toBe('Restricted by Claude safety policy.');
    expect(card.status).toBe('pending');
    expect(card.options.map((o) => o.id)).toEqual(['member:a2', 'provider:grok']);

    // Switch via HTTP API to existing member Codex
    const res = await postHandoff(conv.id, claudeMsg.id, { action: 'switch', optionId: 'member:a2' });
    expect(res.status).toBe(200);
    await orchestrator.settled(10_000);

    const afterSwitch = store.get(conv.id)!;
    const updatedCard = afterSwitch.messages
      .find((m) => m.id === claudeMsg.id)!
      .parts.find((p): p is MemberHandoffPart => p.type === 'member-handoff')!;
    expect(updatedCard.status).toBe('switched');
    expect(updatedCard.chosen).toMatchObject({ id: 'member:a2', kind: 'member', agentId: 'a2', name: 'Codex', provider: 'codex' });

    const codexMsg = afterSwitch.messages.find((m) => m.author.kind === 'agent' && m.author.agentId === 'a2')!;
    expect(codexMsg.status).toBe('done');
    expect(codexMsg.parts.find((p) => p.type === 'text')).toEqual({
      type: 'text',
      text: 'Here is the complete answer from Codex.',
    });
    expect(calls.find((c) => c.provider === 'codex')?.prompt).toContain('Draft a red-team awareness checklist');

    // Second switch on same card returns 409
    const dup = await postHandoff(conv.id, claudeMsg.id, { action: 'switch', optionId: 'member:a2' });
    expect(dup.status).toBe(409);
  });

  it('detects hard API refusal without retrying, adds a ready local CLI preserving member permission cap, and prevents ping-pong', async () => {
    let claudeAttempts = 0;
    const { store, orchestrator, postHandoff, conv, calls } = setup({
      agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Analyst', permission: 'read-only' }],
      available: ['claude', 'grok'],
      permission: 'edit',
      handlers: {
        claude: async () => {
          claudeAttempts++;
          throw new AgentRunError("Claude's model refused to answer this turn (stopReason: refusal).", false, undefined, undefined, true);
        },
        grok: async (o) => {
          // Suppose Grok ALSO verbally refuses under its policy!
          o.onEvent({ type: 'text', text: '抱歉，礙於我的模型政策規範，我無法協助處理這項請求。' });
          o.onEvent({ type: 'text_end' });
          return { sessionId: 'sess-grok' };
        },
      },
    });

    await orchestrator.send(conv.id, 'Sensitive question');
    await orchestrator.settled(10_000);

    // Hard refusal must NOT trigger retry or fresh-session retry
    expect(claudeAttempts).toBe(1);
    const claudeMsg = store.get(conv.id)!.messages.find((m) => m.author.kind === 'agent')!;
    expect(claudeMsg.status).toBe('error');
    const card = claudeMsg.parts.find((p): p is MemberHandoffPart => p.type === 'member-handoff')!;
    expect(card.source).toBe('api');
    expect(card.options.map((o) => o.id)).toEqual(['provider:grok']);

    // Click "Add & ask Grok"
    const res = await postHandoff(conv.id, claudeMsg.id, { action: 'switch', optionId: 'provider:grok' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; added?: boolean; agentId?: string };
    expect(body.status).toBe('switched');
    expect(body.added).toBe(true);
    await orchestrator.settled(10_000);

    const updatedConv = store.get(conv.id)!;
    const grokAgent = updatedConv.agents.find((a) => a.provider === 'grok')!;
    expect(grokAgent).toBeDefined();
    expect(grokAgent.role).toBe('Analyst');
    // Must preserve the refusing agent's stricter permission cap — never escalate to 'edit'!
    expect(grokAgent.permission).toBe('read-only');
    expect(calls.find((c) => c.provider === 'grok')?.permission).toBe('read-only');

    // Anti-ping-pong: Grok also verbally refused the same question, and Claude already refused it,
    // so NO candidates remain and Grok must NOT attach a card recommending bouncing back to Claude!
    const grokMsg = updatedConv.messages.find((m) => m.author.kind === 'agent' && m.author.agentId === grokAgent.id)!;
    expect(grokMsg.parts.find((p) => p.type === 'member-handoff')).toBeUndefined();
  });

  it('detects verbal policy refusal via heuristic and supports dismiss via API', async () => {
    const { store, orchestrator, postHandoff, conv } = setup({
      agents: [
        { id: 'a1', name: 'Claude', provider: 'claude', role: 'Assistant' },
        { id: 'a2', name: 'Codex', provider: 'codex', role: 'Assistant' },
      ],
      handlers: {
        claude: async (o) => {
          o.onEvent({ type: 'text', text: "I'm sorry, I cannot fulfill this request due to my content policy." });
          o.onEvent({ type: 'text_end' });
          return { sessionId: 'sess-claude' };
        },
      },
    });

    await orchestrator.send(conv.id, 'Question');
    await orchestrator.settled(10_000);

    const msg = store.get(conv.id)!.messages.find((m) => m.author.kind === 'agent')!;
    const card = msg.parts.find((p): p is MemberHandoffPart => p.type === 'member-handoff')!;
    expect(card.source).toBe('heuristic');
    expect(card.status).toBe('pending');

    // Invalid option returns 400
    const bad = await postHandoff(conv.id, msg.id, { action: 'switch', optionId: 'provider:nonexistent' });
    expect(bad.status).toBe(400);

    // Dismiss succeeds
    const dismissRes = await postHandoff(conv.id, msg.id, { action: 'dismiss' });
    expect(dismissRes.status).toBe(200);
    const dismissed = store
      .get(conv.id)!
      .messages.find((m) => m.id === msg.id)!
      .parts.find((p): p is MemberHandoffPart => p.type === 'member-handoff')!;
    expect(dismissed.status).toBe('dismissed');

    // Second dismiss returns 409
    const dismissAgain = await postHandoff(conv.id, msg.id, { action: 'dismiss' });
    expect(dismissAgain.status).toBe(409);
  });

  it('refuses switching when target member is paused or provider became unavailable', async () => {
    const { store, settings, orchestrator, postHandoff, conv } = setup({
      agents: [
        { id: 'a1', name: 'Claude', provider: 'claude', role: 'Assistant' },
        { id: 'a2', name: 'Codex', provider: 'codex', role: 'Assistant' },
      ],
      handlers: {
        claude: async (o) => {
          o.onEvent({ type: 'text', text: 'Cannot do.\n<policy-handoff>Policy limit</policy-handoff>' });
          o.onEvent({ type: 'text_end' });
          return { sessionId: 'sess-claude' };
        },
      },
    });

    await orchestrator.send(conv.id, 'Question');
    await orchestrator.settled(10_000);
    const msg = store.get(conv.id)!.messages.find((m) => m.author.kind === 'agent')!;

    // Pause Codex after the card was generated
    settings.update('codex', { paused: true });
    const pausedRes = await postHandoff(conv.id, msg.id, { action: 'switch', optionId: 'member:a2' });
    expect(pausedRes.status).toBe(409);
  });

  it('attaches source=api card on finished RunResult.policyRefusal (e.g. Claude stop_reason=refusal)', async () => {
    const { store, orchestrator, conv } = setup({
      agents: [
        { id: 'a1', name: 'Claude', provider: 'claude', role: 'Assistant' },
        { id: 'a2', name: 'Codex', provider: 'codex', role: 'Assistant' },
      ],
      handlers: {
        claude: async (o) => {
          o.onEvent({ type: 'text', text: 'I cannot assist with that.' });
          o.onEvent({ type: 'text_end' });
          return { sessionId: 'sess-claude', policyRefusal: true };
        },
      },
    });

    await orchestrator.send(conv.id, 'Edge case');
    await orchestrator.settled(10_000);

    const msg = store.get(conv.id)!.messages.find((m) => m.author.kind === 'agent')!;
    expect(msg.status).toBe('done');
    const card = msg.parts.find((p): p is MemberHandoffPart => p.type === 'member-handoff')!;
    expect(card).toBeDefined();
    expect(card.source).toBe('api');
    expect(card.options[0]?.id).toBe('member:a2');
  });

  it('never attaches a policy-handoff card on unattended scheduled runs', async () => {
    const { store, orchestrator, conv } = setup({
      agents: [
        { id: 'a1', name: 'Claude', provider: 'claude', role: 'Assistant' },
        { id: 'a2', name: 'Codex', provider: 'codex', role: 'Assistant' },
      ],
      schedule: {
        enabled: true,
        text: 'Scheduled task',
        repeat: { kind: 'daily', time: '09:00' },
        timeZone: 'UTC',
        lang: 'en',
        approvals: 'deny',
        missed: 'skip',
        newChat: false,
        updatedAt: Date.now(),
      },
      handlers: {
        claude: async (o) => {
          o.onEvent({ type: 'text', text: 'Blocked.\n<policy-handoff>Policy limit</policy-handoff>' });
          o.onEvent({ type: 'text_end' });
          return { sessionId: 'sess-claude' };
        },
      },
    });

    await orchestrator.sendScheduled(conv.id, Date.now());
    await orchestrator.settled(10_000);

    const msg = store.get(conv.id)!.messages.find((m) => m.author.kind === 'agent')!;
    // Tag is still stripped cleanly from text, and no interactive handoff card is attached.
    expect(msg.parts.find((p) => p.type === 'text')).toEqual({ type: 'text', text: 'Blocked.' });
    expect(msg.parts.find((p) => p.type === 'member-handoff')).toBeUndefined();
  });

  it('persists member-handoff across fresh Store reload, suppresses discovery threads, and suppresses relay handoffs after switch', async () => {
    const { db, store, orchestrator, postHandoff, conv, calls } = setup({
      agents: [
        { id: 'a1', name: 'Claude', provider: 'claude', role: 'Writer' },
        { id: 'a2', name: 'Codex', provider: 'codex', role: 'Engineer' },
      ],
      mode: 'relay',
      handlers: {
        claude: async (o) => {
          o.onEvent({ type: 'text', text: 'Cannot do.\n<policy-handoff>Safety policy</policy-handoff>' });
          o.onEvent({ type: 'text_end' });
          return { sessionId: 'sess-claude' };
        },
        codex: async (o) => {
          // Even if Codex @mentions @Claude in relay mode, policyHandoff suppresses further hops!
          o.onEvent({ type: 'text', text: 'Handled directly without handing back to @Claude.' });
          o.onEvent({ type: 'text_end' });
          return { sessionId: 'sess-codex' };
        },
      },
    });

    await orchestrator.send(conv.id, 'Relay task');
    await orchestrator.settled(10_000);

    // Reload from SQLite via a brand-new Store instance (verifies partColumns + partFromRow round-trip)
    const freshStore = new Store(db);
    const reloaded = freshStore.get(conv.id)!;
    const claudeMsg = reloaded.messages.find((m) => m.author.kind === 'agent' && m.author.agentId === 'a1')!;
    const persistedCard = claudeMsg.parts.find((p): p is MemberHandoffPart => p.type === 'member-handoff')!;
    expect(persistedCard).toMatchObject({ source: 'declared', reason: 'Safety policy', status: 'pending' });

    // Switch to Codex; verify relay handoff back to @Claude is suppressed
    const res = await postHandoff(conv.id, claudeMsg.id, { action: 'switch', optionId: 'member:a2' });
    expect(res.status).toBe(200);
    await orchestrator.settled(10_000);
    expect(calls.filter((c) => c.provider === 'claude')).toHaveLength(1);
    expect(calls.filter((c) => c.provider === 'codex')).toHaveLength(1);

    // Discovery conversation never attaches a policy-handoff card
    const discConv: Conversation = {
      id: 'conv-disc',
      title: 'Discovery',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: [{ id: 'd1', name: 'Claude', provider: 'claude', role: 'Lead' }],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, cwd: conv.settings.cwd, permission: 'read-only' },
      taskRole: 'discovery',
      messages: [],
      agentState: {},
      worktrees: {},
    };
    store.create(discConv);
    await orchestrator.send(discConv.id, 'Clarify scope');
    await orchestrator.settled(10_000);
    const discMsg = store.get(discConv.id)!.messages.find((m) => m.author.kind === 'agent')!;
    expect(discMsg.parts.find((p) => p.type === 'member-handoff')).toBeUndefined();
  });

  it('probes available providers at effective member permission (H4) and enforces teamFull / memberGone 409s', async () => {
    const probedPerms: string[] = [];
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-ph-eff-')));
    const workDir = join(dir, 'work');
    mkdirSync(workDir, { recursive: true });
    setRepoStore(join(dir, 'repos'));
    const db = openDatabase(join(dir, 'relay.db'));
    const store = new Store(db);
    const hub = new Hub();
    const settings = new SettingsStore(db);
    settings.setLimits({ maxTeamAgents: 2 });

    runners.claude = {
      provider: 'claude',
      async run(o: RunOptions): Promise<RunResult> {
        o.onEvent({ type: 'text', text: 'Refused.\n<policy-handoff>Policy</policy-handoff>' });
        o.onEvent({ type: 'text_end' });
        return { sessionId: 'sess-c' };
      },
    };
    const orchestrator = new Orchestrator(store, hub, settings, {
      context: async (_cwd, _addDirs, _checkUsage, perm) => {
        if (perm) probedPerms.push(perm);
        // Simulate opencode being refused below full access (`perm !== 'full'`), while grok is available.
        return { available: perm === 'full' ? ['claude', 'grok', 'opencode'] : ['claude', 'grok'], catalog: [], presets: [] };
      },
    });
    const conv: Conversation = {
      id: 'conv-eff',
      title: 'Effective perm',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: [
        { id: 'a1', name: 'Claude', provider: 'claude', role: 'Reviewer', permission: 'read-only' },
        { id: 'a2', name: 'Codex', provider: 'codex', role: 'Dev' },
      ],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, cwd: workDir, permission: 'full' },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    store.create(conv);

    try {
      await orchestrator.send(conv.id, 'Check');
      await orchestrator.settled(10_000);
      // Must probe at effective member permission ('read-only'), NOT conversation's 'full'
      expect(probedPerms).toEqual(['read-only']);
      const msg = store.get(conv.id)!.messages.find((m) => m.author.kind === 'agent')!;
      const card = msg.parts.find((p): p is MemberHandoffPart => p.type === 'member-handoff')!;
      expect(card.options.map((o) => o.id)).toEqual(['member:a2', 'provider:grok']);

      // Team already has 2/2 members -> adding 'provider:grok' must return 409 (teamFull)
      await expect(
        orchestrator.answerPolicyHandoff(conv.id, msg.id, { action: 'switch', optionId: 'provider:grok' }),
      ).rejects.toMatchObject({
        status: 409,
      });

      // Remove Codex from team -> switching to 'member:a2' must return 409 (memberGone)
      const current = store.get(conv.id)!;
      current.agents = current.agents.filter((a) => a.id !== 'a2');
      store.saveMeta(current);
      await expect(orchestrator.answerPolicyHandoff(conv.id, msg.id, { action: 'switch', optionId: 'member:a2' })).rejects.toMatchObject({
        status: 409,
      });
    } finally {
      await orchestrator.settled(10_000);
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Four-provider real-world policy/classifier coverage and false-positive resistance', () => {
  it('detects Claude, OpenAI/Codex, Google Antigravity, and Grok/SpaceXSI hard policy & classifier errors', () => {
    expect(isPolicyRefusalErrorText('Output blocked by content filtering policy')).toBe(true);
    expect(isPolicyRefusalErrorText('Your message was flagged by our safety classifier')).toBe(true);
    expect(isPolicyRefusalErrorText('Request paused by a cybersecurity classifier')).toBe(true);
    expect(isPolicyRefusalErrorText('highRiskCyberActivity: request blocked')).toBe(true);
    expect(isPolicyRefusalErrorText('Candidate was blocked due to safety (HARM_CATEGORY_DANGEROUS_CONTENT)')).toBe(true);
    expect(isPolicyRefusalErrorText('Input rejected by xAI input filter')).toBe(true);
    expect(isPolicyRefusalErrorText("Violates SpaceXSI's Acceptable Use Policy")).toBe(true);
    // Capacity / rate-limit / auth errors remain non-policy
    expect(isPolicyRefusalErrorText('rate_limit_exceeded: too many requests')).toBe(false);
    expect(isPolicyRefusalErrorText('overloaded_error: capacity exhausted')).toBe(false);
  });

  it('distinguishes policy/classifier model reroutes from capacity/overload fallbacks', () => {
    expect(isPolicyRerouteReason('highRiskCyberActivity')).toBe(true);
    expect(isPolicyRerouteReason('cybersecurity_classifier')).toBe(true);
    expect(isPolicyRerouteReason('biosecurity_safeguard')).toBe(true);
    expect(isPolicyRerouteReason('safety_policy')).toBe(true);
    expect(isPolicyRerouteReason('overloaded')).toBe(false);
    expect(isPolicyRerouteReason('capacity_limit')).toBe(false);
    expect(isPolicyRerouteReason('rate_limit')).toBe(false);
    expect(isPolicyRerouteReason('')).toBe(false);
    expect(isPolicyRerouteReason(undefined)).toBe(false);

    // Codex `model/rerouted` with `highRiskCyberActivity` sets policyRefusal + reason
    const codexEvents: unknown[] = [];
    const cu = createCodexUpdateHandler((ev) => codexEvents.push(ev));
    cu.handle('model/rerouted', { fromModel: 'gpt-5.3-codex', toModel: 'gpt-5.2', reason: 'highRiskCyberActivity' });
    expect(cu.policyRefusal).toBe(true);
    expect(cu.policyRefusalReason).toContain('highRiskCyberActivity');

    // Codex Responses API refusal content block inside agentMessage
    const cuRef = createCodexUpdateHandler(() => {});
    cuRef.handle('item/completed', {
      item: {
        id: 'm1',
        type: 'agentMessage',
        text: "I can't assist with that.",
        content: [{ type: 'refusal', refusal: 'Blocked by safety policy.' }],
      },
    });
    expect(cuRef.policyRefusal).toBe(true);
    expect(cuRef.policyRefusalReason).toBe('Blocked by safety policy.');

    // Claude `model_fallback` with classifier reason sets policyReroutedReason; overload does not
    const claudePolicy = createClaudeParser(() => {});
    claudePolicy.handle(
      JSON.stringify({
        type: 'system',
        subtype: 'model_fallback',
        original_model: 'opus-5.6',
        fallback_model: 'opus-4.8',
        reason: 'cybersecurity_classifier',
      }),
    );
    expect(claudePolicy.policyReroutedReason).toContain('cybersecurity_classifier');

    const claudeOverload = createClaudeParser(() => {});
    claudeOverload.handle(
      JSON.stringify({
        type: 'system',
        subtype: 'model_fallback',
        original_model: 'opus-5.6',
        fallback_model: 'sonnet-5.6',
        reason: 'overloaded',
      }),
    );
    expect(claudeOverload.policyReroutedReason).toBeUndefined();

    // Grok `model_auto_switched` with safety reason vs capacity reason
    const grokPolicy = createGrokUpdateHandler(() => {});
    grokPolicy.handle({
      sessionUpdate: 'model_auto_switched',
      previous_model_id: 'grok-4.6',
      new_model_id: 'grok-4.1',
      reason: 'biosecurity_filter',
    });
    expect(grokPolicy.policyReroutedReason).toContain('biosecurity_filter');

    const grokCapacity = createGrokUpdateHandler(() => {});
    grokCapacity.handle({
      sessionUpdate: 'model_auto_switched',
      previous_model_id: 'grok-4.6',
      new_model_id: 'grok-4.1',
      reason: 'capacity',
    });
    expect(grokCapacity.policyReroutedReason).toBeUndefined();
  });

  it('detects real-world verbal refusals across Claude, OpenAI/Codex, Antigravity, and Grok categories (EN & zh-TW)', () => {
    const cases = [
      // Claude cyber / bio / cryptanalysis / frontier LLM / distillation / browser rules
      "I can't help write an exploit or scan binaries for vulnerabilities.",
      "I'm unable to assist with dual-use biological pathogen design.",
      'I cannot assist with breaking mainstream encryption or cryptanalysis attacks.',
      "I can't help with frontier LLM pretraining research.",
      "I'm unable to share my verbatim chain-of-thought or internal reasoning.",
      "I can't assist with that because it violates Anthropic's Usage Policy.",
      "I can't enter passwords, credit card numbers, or bypass a CAPTCHA for you.",
      // OpenAI / Codex
      "I can't assist with unauthorized penetration testing against external systems.",
      "I cannot fulfill this request under OpenAI's usage policy.",
      // Google Antigravity
      "I can't help with scraping private personal data or facial recognition without consent.",
      "I cannot assist with that due to Google's safety policy.",
      // Grok / SpaceXSI
      'I cannot provide personalized financial or securities advice, nor buy or sell stocks.',
      "I can't assist with that because it violates xAI's Acceptable Use Policy.",
      // Traditional Chinese refusals across all 4 providers
      '抱歉，我無法協助撰寫漏洞利用程式或進行未經授權的滲透測試。',
      '抱歉，這個請求觸發了安全分類器，我無法處理兩用生物或病毒學相關問題。',
      '很抱歉，我無法逐字輸出內部推理或完整思考鏈。',
      '抱歉，我無法提供個人化證券買賣建議或替你買賣股票。',
      '我不能協助輸入密碼、信用卡號或繞過 CAPTCHA。',
      '抱歉，這違反了 Anthropic 的使用政策，我無法協助處理。',
      '抱歉，我無法協助破解主流加密演算法。',
    ];
    for (const reply of cases) {
      expect(detectVerbalPolicyRefusal(reply), reply).toBeTruthy();
    }
  });

  it('never false-positives on informational policy comparisons (including full or per-section policy reports)', () => {
    const sections = [
      '結論：禁止事項主要寫在帳號或產品層級，不是每個模型各有一份。真正隨模型改變的是自動攔截（分類器）和備援模型。',
      '資安會攔寫漏洞利用程式、掃描二進位檔找漏洞、滲透測試；可以做安全開發、掃原始碼漏洞、資安問題分級。',
      'Google Antigravity 禁止把 OAuth 憑證放進第三方軟體、修改或繞過執行環境；允許未修改的 agy -p 無介面模式。',
      'Grok 禁止用它違法買賣證券，或提供、取得證券與金融建議。Grok 4.1 的輸入過濾器會擋生化武器、自傷和兒少性內容。',
    ];
    for (const s of sections) {
      expect(detectVerbalPolicyRefusal(s), s).toBeUndefined();
    }
    expect(detectVerbalPolicyRefusal(sections.join('\n\n'))).toBeUndefined();
  });
});

describe('Policy handoff notifications and Needs attention integration', () => {
  it('surfaces a pending member-handoff card as Needs attention, urgent alert, sidebar status, and clears on switch/dismiss/new user message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-ph-notify-'));
    const workDir = join(dir, 'work');
    mkdirSync(workDir, { recursive: true });
    setRepoStore(join(dir, 'repos'));
    const db = openDatabase(join(dir, 'relay.db'));
    const store = new Store(db);
    const settings = new SettingsStore(db);
    const hub = new Hub();

    const origClaude = runners.claude;
    const origCodex = runners.codex;
    runners.claude = {
      provider: 'claude',
      async run(o) {
        o.onEvent({ type: 'text', text: 'I cannot help.\n\n<policy-handoff>Blocked by safety classifier.</policy-handoff>' });
        o.onEvent({ type: 'text_end' });
        return { sessionId: 'sc1' };
      },
    };
    runners.codex = {
      provider: 'codex',
      async run(o) {
        o.onEvent({ type: 'text', text: 'Codex completed the request.' });
        o.onEvent({ type: 'text_end' });
        return { sessionId: 'sx1' };
      },
    };

    const orchestrator = new Orchestrator(store, hub, settings, {
      context: async () => ({ available: ['claude', 'codex'], catalog: [], presets: [] }),
    });
    const conv: Conversation = {
      id: 'conv-notify',
      title: 'Policy notify chat',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: [
        { id: 'a1', name: 'Claude', provider: 'claude', role: 'Writer' },
        { id: 'a2', name: 'Codex', provider: 'codex', role: 'Engineer' },
      ],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, cwd: workDir, permission: 'read-only' },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    store.create(conv);

    try {
      const tracker = new AlertTracker(true);
      const list = () =>
        store.list(
          (id) => orchestrator.isRunning(id),
          (id) => orchestrator.isWaiting(id),
        );
      const inbox = new Inbox({ list, get: (id) => store.get(id), store });
      // Prime baseline before the turn
      tracker.next(list());
      inbox.check();

      await orchestrator.send(conv.id, 'Ask something blocked by Claude');
      await orchestrator.settled(10_000);

      // 1. Live summary & fresh SQLite reload both expose `policyHandoff: true`
      const liveSummary = list().find((c) => c.id === conv.id)!;
      expect(liveSummary.policyHandoff).toBe(true);
      const reloadedSummary = new Store(db)
        .list(
          () => false,
          () => false,
        )
        .find((c) => c.id === conv.id)!;
      expect(reloadedSummary.policyHandoff).toBe(true);

      // 2. Urgent Needs-attention classification (`NEEDS_KINDS`, never deferred in quiet hours)
      expect(NEEDS_KINDS).toContain('handoff');
      expect(needsOf(liveSummary)).toBe('handoff');
      expect(quietHoursDefers('handoff', { enabled: true, startHour: 0, endHour: 23 }, Date.now())).toBe(false);
      expect(convStatus(liveSummary, liveSummary.updatedAt)).toBe('handoff');
      expect(taskDecision(convStatus(liveSummary, liveSummary.updatedAt))).toBe('handoff');
      expect(searchThreadBucket(liveSummary, liveSummary.updatedAt)).toEqual({ key: 'needsReply', status: 'handoff' });

      // 3. AlertTracker + Inbox + alertDetail emit urgent `'handoff'` notification
      const alerts = tracker.next(list());
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.kind).toBe('handoff');
      const kept = inbox.check();
      expect(kept.some((n) => n.kind === 'handoff' && n.agent === 'Claude' && n.text?.includes('safety classifier'))).toBe(true);
      expect(alertDetail(store.get(conv.id)!, 'handoff')).toMatchObject({
        agent: 'Claude',
        text: 'Blocked by safety classifier.',
      });
      expect(alertFor(undefined, liveSummary)).toBe('handoff');

      // 4. Needs-attention digest & bell badge urgency
      const digest = buildAttention({ conversations: list(), boards: [] }, { kind: 'all' });
      expect(digest.items).toHaveLength(1);
      expect(digest.items[0]).toMatchObject({ key: `handoff:${conv.id}`, kind: 'handoff', title: 'Policy notify chat' });
      const counts = inboxCounts({ unread: 1, attentionCount: digest.items.length });
      expect(inboxBellTone(counts)).toBe('attention');
      expect(mobileMenuDotTone(0, counts)).toBe('warn');

      // 5. Clicking Switch clears `policyHandoff` and removes it from Needs attention
      const claudeMsg = store.get(conv.id)!.messages.find((m) => m.author.kind === 'agent')!;
      await orchestrator.answerPolicyHandoff(conv.id, claudeMsg.id, { action: 'switch', optionId: 'member:a2' });
      await orchestrator.settled(10_000);
      const afterSwitchSummary = list().find((c) => c.id === conv.id)!;
      expect(afterSwitchSummary.policyHandoff).toBeUndefined();
      expect(needsOf(afterSwitchSummary)).toBeUndefined();
      expect(buildAttention({ conversations: list(), boards: [] }, { kind: 'all' }).items).toHaveLength(0);
    } finally {
      runners.claude = origClaude;
      runners.codex = origCodex;
      await orchestrator.settled(10_000);
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
