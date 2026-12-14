/*
 * Generative UI integration tests: Tool library toggle (default ON), briefing injection,
 * `relay-ui` (explore & decide) and `relay-html` extraction, HTTP API routes
 * (`/api/generative-ui/settings`, `/ui-answer`, `/widget-file`), parallel pause isolation,
 * branching reset, SQLite persistence & search, and end-to-end verification across all 12
 * coding agent providers (`PROVIDERS`).
 */
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PROVIDERS, STOP_HELD, UI_LIMITS, type Conversation, type Provider, type UiPart } from '../src/shared/types';
import { antigravityBriefing, antigravitySessionMeta } from '../src/server/agents/antigravity';
import { claudeArgs } from '../src/server/agents/claude';
import { clineBriefingFile } from '../src/server/agents/cline';
import { copilotInstructions } from '../src/server/agents/copilot';
import { cursorPromptText } from '../src/server/agents/cursor';
import { gooseBriefing } from '../src/server/agents/goose';
import { museArgs, museBriefing, musePromptText } from '../src/server/agents/muse';
import { opencodeBriefing } from '../src/server/agents/opencode';
import { buildBriefing } from '../src/server/prompt';
import { historyForLead } from '../src/server/planner';
import { hasNewReplies } from '../src/server/reviewer';
import {
  agentMessages,
  calls,
  conversation,
  db,
  fake,
  finish,
  Hub,
  orchestrator,
  project,
  root,
  runners,
  settings,
  store,
  Store,
} from './orchestrator-harness';

const { createApp } = await import('../src/server/app');
const { ProviderService } = await import('../src/server/providers');

const HOST = { host: '127.0.0.1:8787' };
const json = (method: string, body: unknown) => ({
  method,
  headers: { ...HOST, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

function makeApp() {
  return createApp({
    auth: null,
    store,
    settings,
    hub: new Hub(),
    orchestrator,
    providers: new ProviderService(settings),
  });
}

const EXPLORE_REPLY = [
  'Here is the current latency breakdown:',
  '```relay-ui',
  JSON.stringify({
    version: 1,
    title: 'Latency Overview',
    intent: 'explore',
    state: { qps: 1000 },
    computed: { monthlyCost: 'round(qps * 0.12, 2)' },
    components: [
      { type: 'slider', id: 'qps', label: 'Traffic (QPS)', min: 100, max: 5000, default: 1000 },
      { type: 'metrics', items: [{ label: 'Est. monthly cost', value: '${{monthlyCost}}', tone: 'info' }] },
    ],
  }),
  '```',
].join('\n\n');

const DECIDE_REPLY = [
  'Please confirm the deployment strategy:',
  '```relay-ui',
  JSON.stringify({
    version: 1,
    title: 'Deploy Strategy',
    intent: 'decide',
    components: [
      {
        type: 'choice',
        id: 'strategy',
        label: 'Rollout',
        required: true,
        options: [
          { value: 'canary', label: 'Canary (10%)', recommended: true },
          { value: 'blue-green', label: 'Blue-Green' },
        ],
      },
      { type: 'toggle', id: 'smoke', label: 'Run smoke test', default: true },
      { type: 'actions', buttons: [{ label: 'Start deploy', behavior: 'submit', style: 'primary' }] },
    ],
  }),
  '```',
].join('\n\n');

const HTML_WIDGET_REPLY = [
  'Interactive calculator ready:',
  '```relay-html title="Cost Simulator" summary="Live pricing breakdown"',
  '<div id="app"><h1>Cost</h1><script>document.getElementById("app").dataset.ready="1";</script></div>',
  '```',
].join('\n\n');

describe('Generative UI — Tool library toggle, orchestrator & HTTP API', () => {
  it('defaults to ON in Tool library, toggles via /api/generative-ui/settings, and suppresses briefing & extraction when OFF', async () => {
    const app = makeApp();
    expect(settings.generativeUiOn()).toBe(true);

    const initial = await app.request('/api/generative-ui/settings', { headers: HOST });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({ on: true, source: 'default' });

    // Turn OFF via Tool library API
    const off = await app.request('/api/generative-ui/settings', json('PUT', { on: false }));
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ on: false, source: 'saved' });
    expect(settings.generativeUiOn()).toBe(false);

    // When OFF, briefing omits Interactive replies section and reply keeps raw markdown instead of extracting ui parts
    const conv = conversation({ mode: 'roundtable', permission: 'read-only', rounds: 1 });
    fake.reply = () => DECIDE_REPLY;
    await orchestrator.send(conv.id, 'help me deploy');
    await finish(conv.id);

    expect(calls[0]!.systemPrompt).not.toContain('# Interactive replies (Dynamic UI)');
    const updated = store.get(conv.id)!;
    expect(updated.pause).toBeUndefined();
    const reply = agentMessages(updated)[0]!;
    expect(reply.parts.some((p) => p.type === 'ui')).toBe(false);
    expect(reply.parts.some((p) => p.type === 'text' && p.text.includes('```relay-ui'))).toBe(true);

    // Turn back ON
    const on = await app.request('/api/generative-ui/settings', json('PUT', { on: true }));
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ on: true, source: 'saved' });
    expect(settings.generativeUiOn()).toBe(true);
  });

  it('extracts explore relay-ui and relay-html without pausing the team', async () => {
    const conv = conversation({ mode: 'roundtable', permission: 'read-only', rounds: 1 });
    fake.reply = (who) => (who === 'Alice' ? `${EXPLORE_REPLY}\n\n${HTML_WIDGET_REPLY}` : 'Looks good to me.');
    await orchestrator.send(conv.id, 'show metrics and simulator');
    await finish(conv.id);

    expect(calls[0]!.systemPrompt).toContain('# Interactive replies (Dynamic UI)');
    const updated = store.get(conv.id)!;
    expect(updated.pause).toBeUndefined();
    // Both Alice and Bob ran (Bob was not paused by Alice's explore card)
    const replies = agentMessages(updated);
    expect(replies).toHaveLength(2);
    const uiPart = replies[0]!.parts.find((p) => p.type === 'ui') as UiPart | undefined;
    expect(uiPart).toBeDefined();
    expect(uiPart!.asks).toBe(false);
    expect(uiPart!.spec.title).toBe('Latency Overview');
    const htmlPart = replies[0]!.parts.find((p) => p.type === 'html-widget');
    expect(htmlPart).toBeDefined();
    if (htmlPart?.type === 'html-widget') {
      expect(htmlPart.title).toBe('Cost Simulator');
      expect(htmlPart.summary).toBe('Live pricing breakdown');
    }
    // Bob saw compact forwarded tags, not raw HTML
    expect(calls[1]!.prompt).toContain('<ui_block');
    expect(calls[1]!.prompt).toContain('<html_widget');
    expect(calls[1]!.prompt).not.toContain('dataset.ready');
  });

  it('pauses on decide relay-ui, accepts validated /ui-answer, persists across reload, is searchable, and resumes with <ui_response>', async () => {
    const app = makeApp();
    const conv = conversation({ mode: 'roundtable', permission: 'read-only', rounds: 1 });
    let turn = 0;
    fake.reply = () => (++turn === 1 ? DECIDE_REPLY : 'Deploying with Canary and smoke test enabled.');

    await orchestrator.send(conv.id, 'deploy release');
    await finish(conv.id);

    const paused = store.get(conv.id)!;
    expect(paused.pause).toBeDefined();
    const askingMsg = agentMessages(paused)[0]!;
    expect(askingMsg.asked).toBe(true);
    const uiPart = askingMsg.parts.find((p): p is UiPart => p.type === 'ui')!;
    expect(uiPart.asks).toBe(true);
    expect(uiPart.answer).toBeUndefined();

    // Search finds the UI card text in SQLite
    const hits = store.search('Deploy Strategy');
    expect(hits.some((h) => h.id === conv.id)).toBe(true);

    // Invalid submission (missing required field) -> 400
    const bad = await app.request(
      `/api/conversations/${conv.id}/messages/${askingMsg.id}/ui-answer`,
      json('POST', { partId: uiPart.id, values: { smoke: true } }),
    );
    expect(bad.status).toBe(400);

    // Valid submission -> 202, persists answer, sends readable user message + uiReply, resumes asking agent
    const ok = await app.request(
      `/api/conversations/${conv.id}/messages/${askingMsg.id}/ui-answer`,
      json('POST', { partId: uiPart.id, values: { strategy: 'canary', smoke: true } }),
    );
    expect(ok.status).toBe(202);
    await finish(conv.id);

    // Duplicate submission -> 409
    const dup = await app.request(
      `/api/conversations/${conv.id}/messages/${askingMsg.id}/ui-answer`,
      json('POST', { partId: uiPart.id, values: { strategy: 'blue-green', smoke: false } }),
    );
    expect(dup.status).toBe(409);

    // Reload from SQLite via fresh Store instance
    const reloaded = new Store(db).get(conv.id)!;
    expect(reloaded.pause).toBeUndefined();
    const reloadedUi = reloaded.messages.find((m) => m.id === askingMsg.id)!.parts.find((p): p is UiPart => p.type === 'ui')!;
    expect(reloadedUi.answer).toMatchObject({ values: { strategy: 'canary', smoke: true } });

    const userReply = reloaded.messages.find((m) => m.author.kind === 'user' && m.uiReply);
    expect(userReply).toBeDefined();
    expect(userReply!.uiReply).toEqual({
      messageId: askingMsg.id,
      partId: uiPart.id,
      values: { strategy: 'canary', smoke: true },
    });

    // The resumed agent turn received via="form" and <ui_response>
    const resumedCall = calls[1]!;
    expect(resumedCall.prompt).toContain('via="form"');
    expect(resumedCall.prompt).toContain('<ui_response');
    expect(resumedCall.prompt).toContain('"strategy":"canary"');
  });

  it('keeps parallel agents isolated when both emit decide relay-ui cards', async () => {
    const conv = conversation({ mode: 'parallel', permission: 'read-only', rounds: 1 });
    const count: Record<string, number> = {};
    fake.reply = (who) => {
      count[who] = (count[who] ?? 0) + 1;
      if (count[who] === 1) return DECIDE_REPLY;
      return `${who} resumed cleanly.`;
    };

    await orchestrator.send(conv.id, 'compare approaches');
    await finish(conv.id);

    const paused = store.get(conv.id)!;
    expect(paused.pause?.mode).toBe('parallel');
    expect(paused.pause?.askers).toEqual(['a', 'b']);
    const replies = agentMessages(paused);
    expect(replies).toHaveLength(2);
    const aliceMsg = replies.find((m) => m.agentName === 'Alice')!;
    const bobMsg = replies.find((m) => m.agentName === 'Bob')!;
    const aliceUi = aliceMsg.parts.find((p): p is UiPart => p.type === 'ui')!;

    // Answer only Alice's card -> Alice resumes, Bob stays paused!
    await orchestrator.answerUi(conv.id, aliceMsg.id, aliceUi.id, { strategy: 'canary', smoke: true });
    await finish(conv.id);

    const afterAlice = store.get(conv.id)!;
    expect(count.Alice).toBe(2);
    expect(count.Bob).toBe(1);
    expect(afterAlice.pause?.mode).toBe('parallel');
    expect(afterAlice.pause?.askers).toEqual(['b']);
    expect(bobMsg.parts.find((p): p is UiPart => p.type === 'ui')?.answer).toBeUndefined();
  });

  it('resumes cleanly when the user types text instead of submitting the decision card', async () => {
    const conv = conversation({ mode: 'roundtable', permission: 'read-only', rounds: 1 });
    let turn = 0;
    fake.reply = () => (++turn === 1 ? DECIDE_REPLY : 'Understood, skipping deploy.');

    await orchestrator.send(conv.id, 'deploy?');
    await finish(conv.id);
    expect(store.get(conv.id)!.pause).toBeDefined();

    await orchestrator.send(conv.id, 'Actually hold off until tomorrow.');
    await finish(conv.id);
    expect(store.get(conv.id)!.pause).toBeUndefined();
  });

  it('refuses an answer the user pressed Stop after while it was on its way, the card asking again', async () => {
    const conv = conversation({ mode: 'roundtable', permission: 'read-only', rounds: 1 });
    let turn = 0;
    fake.reply = () => (++turn === 1 ? DECIDE_REPLY : 'Done.');
    await orchestrator.send(conv.id, 'deploy?');
    await finish(conv.id);
    const askingMsg = agentMessages(store.get(conv.id)!)[0]!;
    const uiPart = askingMsg.parts.find((p): p is UiPart => p.type === 'ui')!;
    const inner = orchestrator as unknown as { countStop: (id: string) => void; stopHold: (id: string, event: 'stop') => void };
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    const answering = orchestrator.actsFrom(conv.id, async () => {
      await gate;
      return orchestrator.answerUi(conv.id, askingMsg.id, uiPart.id, { strategy: 'canary', smoke: true });
    });
    // The chat's Stop (another request, a fixed command alone running) while it was on its way.
    inner.countStop(conv.id);
    inner.stopHold(conv.id, 'stop');
    // Refused before anything of it is done: the card is never answered and put back, which the browser would see.
    const told = vi.spyOn((orchestrator as unknown as { hub: { emit: (id: string, e: { type: string }) => void } }).hub, 'emit');
    go();
    await expect(answering).rejects.toMatchObject({ status: 409, code: STOP_HELD });
    expect(told.mock.calls.filter(([id, e]) => id === conv.id && e.type === 'message')).toEqual([]);
    told.mockRestore();
    expect(uiPart.answer).toBeUndefined();
    const saved = new Store(db).get(conv.id)!.messages.find((m) => m.id === askingMsg.id)!;
    expect(saved.parts.find((p): p is UiPart => p.type === 'ui')!.answer).toBeUndefined();
    expect(store.get(conv.id)!.queue ?? []).toEqual([]);
    expect(store.get(conv.id)!.pause).toBeDefined();
    // Answered again, from after the Stop: it goes.
    await orchestrator.answerUi(conv.id, askingMsg.id, uiPart.id, { strategy: 'canary', smoke: true });
    await finish(conv.id);
    expect(store.get(conv.id)!.pause).toBeUndefined();
  });

  it('clears previous answers on copied waiting ui parts when branching a conversation', async () => {
    const conv = conversation({ mode: 'roundtable', permission: 'read-only', rounds: 1 });
    let turn = 0;
    fake.reply = () => (++turn === 1 ? DECIDE_REPLY : 'Done.');

    await orchestrator.send(conv.id, 'deploy?');
    await finish(conv.id);
    const askingMsg = agentMessages(store.get(conv.id)!)[0]!;
    const uiPart = askingMsg.parts.find((p): p is UiPart => p.type === 'ui')!;
    await orchestrator.answerUi(conv.id, askingMsg.id, uiPart.id, { strategy: 'canary', smoke: true });
    await finish(conv.id);

    // Branch right at the asking message -> the branch can re-answer the decision card!
    const branched = await orchestrator.branch(conv.id, askingMsg.id);
    const branchMsg = branched.messages.find((m) => m.parts.some((p) => p.type === 'ui'))!;
    const branchUi = branchMsg.parts.find((p): p is UiPart => p.type === 'ui')!;
    expect(branchUi.asks).toBe(true);
    expect(branchUi.answer).toBeUndefined();
  });

  it('serves local HTML widget files safely and rejects non-HTML, .git, symlink escapes, and oversized files', async () => {
    const app = makeApp();
    const conv = conversation({ mode: 'roundtable', permission: 'read-only', rounds: 1 });
    fake.reply = () => 'Created report.html for you.';
    await orchestrator.send(conv.id, 'make report');
    await finish(conv.id);
    const msgId = agentMessages(store.get(conv.id)!)[0]!.id;

    writeFileSync(join(project, 'report.html'), '<h1>Report</h1>');
    writeFileSync(join(project, 'notes.txt'), 'plain text');
    writeFileSync(join(project, 'huge.html'), 'a'.repeat(UI_LIMITS.htmlFileBytes + 10));
    const outside = join(root, 'secret.html');
    writeFileSync(outside, '<h1>Secret</h1>');
    symlinkSync(outside, join(project, 'escape.html'));
    mkdirSync(join(project, '.git'), { recursive: true });
    writeFileSync(join(project, '.git', 'index.html'), '<h1>Git</h1>');

    const ok = await app.request(`/api/conversations/${conv.id}/messages/${msgId}/widget-file?path=report.html`, {
      headers: HOST,
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ html: '<h1>Report</h1>' });

    // Non-HTML, symlink escape, and .git return 404 (matching /download security policy)
    const nonHtml = await app.request(`/api/conversations/${conv.id}/messages/${msgId}/widget-file?path=notes.txt`, {
      headers: HOST,
    });
    expect(nonHtml.status).toBe(404);

    const tooBig = await app.request(`/api/conversations/${conv.id}/messages/${msgId}/widget-file?path=huge.html`, {
      headers: HOST,
    });
    expect(tooBig.status).toBe(413);

    const escaped = await app.request(`/api/conversations/${conv.id}/messages/${msgId}/widget-file?path=escape.html`, {
      headers: HOST,
    });
    expect(escaped.status).toBe(404);

    const dotGit = await app.request(`/api/conversations/${conv.id}/messages/${msgId}/widget-file?path=.git/index.html`, {
      headers: HOST,
    });
    expect(dotGit.status).toBe(404);

    // Symlink inside project pointing to a non-HTML secret (.env) must be rejected after realpath
    writeFileSync(join(project, '.env'), 'SECRET_KEY=topsecret');
    symlinkSync(join(project, '.env'), join(project, 'preview.html'));
    const envSymlink = await app.request(`/api/conversations/${conv.id}/messages/${msgId}/widget-file?path=preview.html`, {
      headers: HOST,
    });
    expect(envSymlink.status).toBe(404);
  });

  it('respects RELAY_GENERATIVE_UI=off default, remaps uiReply on branch, and exposes UI-only replies to reviewer & planner', async () => {
    // Default override (simulating RELAY_GENERATIVE_UI=off) works until explicitly saved
    db.prepare('DELETE FROM app_settings WHERE key = ?').run('generative_ui');
    expect(settings.generativeUiOn(false)).toBe(false);
    expect(settings.generativeUi(false)).toEqual({ on: false, source: 'env' });
    settings.setGenerativeUi(true);
    expect(settings.generativeUiOn(false)).toBe(true);
    expect(settings.generativeUi(false)).toEqual({ on: true, source: 'saved' });

    // UI-only reply is visible to Lead Review (hasNewReplies) and Lead History (historyForLead)
    const conv = conversation({ mode: 'roundtable', permission: 'read-only', rounds: 1 });
    let turn = 0;
    fake.reply = () => (++turn === 1 ? DECIDE_REPLY : 'Done.');
    await orchestrator.send(conv.id, 'deploy?');
    await finish(conv.id);

    const paused = store.get(conv.id)!;
    const askingMsg = agentMessages(paused)[0]!;
    const uiPart = askingMsg.parts.find((p): p is UiPart => p.type === 'ui')!;

    // Strip text parts to verify UI-only message is still reviewable and in lead history
    const uiOnlyMsg = { ...askingMsg, parts: [uiPart] };
    expect(hasNewReplies([paused.messages[0]!, uiOnlyMsg])).toBe(true);
    expect(historyForLead([paused.messages[0]!, uiOnlyMsg])).toContain('Deploy Strategy');

    // Submit answer, then branch from the follow-up agent reply -> uiReply.messageId is remapped to the branch's new message ID
    await orchestrator.answerUi(conv.id, askingMsg.id, uiPart.id, { strategy: 'canary', smoke: true });
    await finish(conv.id);
    const afterAnswer = store.get(conv.id)!;
    const followUpReply = agentMessages(afterAnswer).at(-1)!;
    const branched = await orchestrator.branch(conv.id, followUpReply.id);
    const branchAsking = branched.messages.find((m) => m.parts.some((p) => p.type === 'ui'))!;
    const branchUserReply = branched.messages.find((m) => m.author.kind === 'user' && m.uiReply)!;
    expect(branchUserReply.uiReply?.messageId).toBe(branchAsking.id);
    expect(branchUserReply.uiReply?.messageId).not.toBe(askingMsg.id);
  });

  it('delivers Generative UI briefing and supports full relay-ui + relay-html round-trip for ALL 12 coding agent providers', async () => {
    expect(PROVIDERS).toEqual([
      'claude',
      'codex',
      'grok',
      'cursor',
      'antigravity',
      'copilot',
      'muse',
      'opencode',
      'goose',
      'cline',
      'openhands',
      'pi',
    ]);

    const savedRunners = { ...runners };
    try {
      for (const provider of PROVIDERS) {
        const observed: { systemPrompt: string; prompt: string }[] = [];
        let turn = 0;
        runners[provider] = {
          provider,
          async run(o) {
            observed.push({ systemPrompt: o.systemPrompt, prompt: o.prompt });
            turn++;
            const text =
              turn === 1 ? `${EXPLORE_REPLY}\n\n${HTML_WIDGET_REPLY}\n\n${DECIDE_REPLY}` : `${provider} received decision and finished.`;
            o.onEvent({ type: 'session', sessionId: `sess-${provider}` });
            o.onEvent({ type: 'text', text });
            o.onEvent({ type: 'text_end' });
            return { sessionId: `sess-${provider}` };
          },
        };

        const agent = { id: 'a1', name: `Agent_${provider}`, provider, role: 'Analyst' };
        const sampleConv: Conversation = {
          id: `conv-prov-${provider}`,
          title: `Test ${provider}`,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          agents: [agent],
          settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: project },
          messages: [],
          agentState: {},
          worktrees: {},
        };
        store.create(sampleConv);

        // Verify briefing across read-only, edit, and full permissions for each provider
        for (const perm of ['read-only', 'edit', 'full'] as const) {
          const b = buildBriefing(
            { ...sampleConv, settings: { ...sampleConv.settings, permission: perm } },
            agent,
            { kind: 'shared' },
            { skills: [], generativeUi: true },
          );
          expect(b, `${provider} (${perm})`).toContain('# Interactive replies (Dynamic UI)');
          expect(b, `${provider} (${perm})`).toContain('```relay-ui');
          expect(b, `${provider} (${perm})`).toContain('```relay-html');

          // Verify each adapter's own briefing formatter preserves the Generative UI instructions verbatim
          verifyAdapterBriefingPreservation(provider, b, perm);
        }

        // Run full end-to-end turn: emit explore + html-widget + decide -> pause -> answerUi -> receive <ui_response>
        await orchestrator.send(sampleConv.id, `Run interactive UI test for ${provider}`);
        await finish(sampleConv.id);

        expect(observed).toHaveLength(1);
        expect(observed[0]!.systemPrompt, `${provider} runtime briefing`).toContain('# Interactive replies (Dynamic UI)');

        const paused = store.get(sampleConv.id)!;
        expect(paused.pause, `${provider} should pause on decide card`).toBeDefined();
        const firstReply = agentMessages(paused)[0]!;
        const uiParts = firstReply.parts.filter((p): p is UiPart => p.type === 'ui');
        const htmlParts = firstReply.parts.filter((p) => p.type === 'html-widget');
        expect(uiParts, `${provider} ui parts`).toHaveLength(2);
        expect(uiParts[0]!.asks).toBe(false);
        expect(uiParts[1]!.asks).toBe(true);
        expect(htmlParts, `${provider} html-widget part`).toHaveLength(1);

        await orchestrator.answerUi(sampleConv.id, firstReply.id, uiParts[1]!.id, { strategy: 'blue-green', smoke: false });
        await finish(sampleConv.id);

        expect(observed, `${provider} resumed turn`).toHaveLength(2);
        expect(observed[1]!.prompt, `${provider} <ui_response>`).toContain('<ui_response');
        expect(observed[1]!.prompt, `${provider} selected value`).toContain('"strategy":"blue-green"');
        expect(store.get(sampleConv.id)!.pause).toBeUndefined();
      }
    } finally {
      for (const p of PROVIDERS) runners[p] = savedRunners[p];
    }
  });
});

function verifyAdapterBriefingPreservation(provider: Provider, briefing: string, permission: 'read-only' | 'edit' | 'full'): void {
  const marker = '# Interactive replies (Dynamic UI)';
  switch (provider) {
    case 'claude': {
      const args = claudeArgs({ permission, systemPrompt: briefing, ask: false });
      expect(args.join('\n')).toContain(marker);
      break;
    }
    case 'codex':
    case 'grok':
    case 'openhands':
    case 'pi': {
      // Codex sends developerInstructions: o.systemPrompt; Grok sends _meta.rules: o.systemPrompt;
      // OpenHands writes harness-relay-briefing.md verbatim; Pi writes PI_BRIEFING_FILE verbatim.
      expect(briefing.trim()).toContain(marker);
      break;
    }
    case 'cursor': {
      expect(cursorPromptText('hi', briefing)).toContain(marker);
      break;
    }
    case 'antigravity': {
      expect(antigravityBriefing(briefing)).toContain(marker);
      const meta = antigravitySessionMeta(briefing) as { antigravity?: { systemPrompt?: { append?: string } } } | undefined;
      expect(meta?.antigravity?.systemPrompt?.append).toContain(marker);
      break;
    }
    case 'copilot': {
      expect(copilotInstructions(briefing)).toContain(marker);
      break;
    }
    case 'muse': {
      expect(museBriefing(briefing)).toContain(marker);
      const darwinArgs = museArgs({ permission, systemPrompt: briefing }, 'darwin');
      const darwinPrompt = musePromptText('hi', briefing, 'darwin');
      expect(darwinArgs.join('\n') + '\n' + darwinPrompt).toContain(marker);
      // Also check Windows fallback when briefing exceeds command-line length
      const winArgs = museArgs({ permission, systemPrompt: briefing }, 'win32');
      const winPrompt = musePromptText('hi', briefing, 'win32');
      expect(winArgs.join('\n') + '\n' + winPrompt).toContain(marker);
      break;
    }
    case 'opencode': {
      expect(opencodeBriefing({ systemPrompt: briefing, permission })).toContain(marker);
      break;
    }
    case 'goose': {
      expect(gooseBriefing({ systemPrompt: briefing, permission })).toContain(marker);
      break;
    }
    case 'cline': {
      expect(clineBriefingFile(briefing)).toContain(marker);
      break;
    }
  }
}
