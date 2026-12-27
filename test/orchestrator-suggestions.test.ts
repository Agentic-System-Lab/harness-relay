/*
 * Suggestions to explore through the orchestrator (src/server/suggestions.ts, `Orchestrator.startExploration`):
 * a pass of the lead agent over the chats, Explore and its chat, exploring without asking, what later passes
 * are told of the user's answers, when a pass runs by itself, and the HTTP API (`/api/suggestions…`, the inbox's
 * summary).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Suggestion, SuggestionsView } from '../src/shared/types';
import { NATIVE_OFF_SUPPORT, PROVIDERS, SUGGESTION_LIMITS, TEAM_WORKTREE } from '../src/shared/types';
import {
  calls,
  conversation,
  fake,
  finish,
  firstUserMessage,
  Hub,
  orchestrator,
  project,
  root,
  settings,
  store,
  SUGGEST_BRIEFING,
  textOf,
  withLang,
} from './orchestrator-harness';

const { createApp } = await import('../src/server/app');
const { ProviderService } = await import('../src/server/providers');
const { Suggestions, LOOK_MIN_GAP_MS } = await import('../src/server/suggestions');
const { CONFIG } = await import('../src/server/config');
type SuggestionHooks = import('../src/server/suggestions').SuggestionHooks;

// Never this computer's own sessions outside Harness Relay (`outside` is on by default): each CLI's place, none
// there, as on a new computer. A test that reads some gives its own.
const NO_OUTSIDE = { outsideFolders: () => PROVIDERS.map((cli) => ({ cli, path: join(project, 'no-sessions', cli), found: false })) };
beforeEach(() => {
  Object.assign((orchestrator.suggestions as unknown as { hooks: SuggestionHooks }).hooks, NO_OUTSIDE);
});

const PLAN = '```json\n{"choice": "template", "templateId": "builtin-general", "reason": "It fits."}\n```';

const reply = (...suggestions: unknown[]) => JSON.stringify({ suggestions });
const idea = (over: Record<string, unknown> = {}) => ({
  topic: 'CI caching strategies',
  why: 'You asked twice how to make the build faster in "Build speed".',
  prompt: 'Compare the caching options for our CI and say which fits a monorepo.',
  sources: ['c1'],
  ...over,
});

/** A chat titled `title` in the project in which the user said `said`, answered. */
async function chat(title: string, ...said: string[]) {
  const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
  conv.title = title;
  store.saveMeta(conv);
  for (const text of said) {
    await orchestrator.send(conv.id, text);
    await finish(conv.id);
  }
  return conv;
}

/** Look now, in English (the pass's language is the request's). */
const lookNow = () => withLang('en', () => orchestrator.suggestions.lookNow());

async function look(): Promise<SuggestionsView> {
  lookNow();
  await orchestrator.suggestions.settled();
  return orchestrator.suggestions.view();
}

describe('a pass over the chats', () => {
  it('asks the lead agent, read-only and in an empty folder, and keeps what it suggests with where it came from', async () => {
    const conv = await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true });
    fake.suggestReply = reply(
      idea(),
      // An unknown source, none at all, and no prompt: left out.
      idea({ topic: 'Made up', sources: ['c9'] }),
      idea({ topic: 'No source', sources: [] }),
      idea({ topic: 'No prompt', prompt: ' ' }),
    );
    calls.length = 0;
    const view = await look();

    const call = calls.find((c) => c.name === 'suggester')!;
    // Claude Code runs it with no tool at all (nor its own MCP servers, skills…), and keeps no session.
    expect(call).toMatchObject({ permission: 'read-only', freshState: true, stateKey: 'suggestions', toolless: true });
    expect(call.nativeOff).toEqual([...NATIVE_OFF_SUPPORT.claude]);
    expect(call.cwd).not.toBe(project);
    expect(fake.schemas.suggester).toBeUndefined();
    expect(call.prompt).toContain('<chat id="c1" title="Build speed"');
    expect(call.prompt).toContain('<message from="user">How do I make our CI build faster?</message>');
    // The start of the team's reply to it.
    expect(call.prompt).toMatch(/<message from="team">\w+ done<\/message>/);
    expect(call.prompt).not.toContain('<outside>');

    expect(view.suggestions).toHaveLength(1);
    expect(view.suggestions[0]).toMatchObject({
      topic: 'CI caching strategies',
      state: 'waiting',
      read: false,
      cwd: project,
      sources: [{ kind: 'chat', conversationId: conv.id, title: 'Build speed' }],
    });
    expect(view.lastPass).toMatchObject({ chats: 1, outside: 0, made: 1 });
    expect(orchestrator.suggestions.inboxSummary()).toEqual({ unread: 1, newest: view.suggestions[0]!.id, topic: 'CI caching strategies' });
    // Seen in the inbox: the bell no longer counts it.
    orchestrator.suggestions.markRead([view.suggestions[0]!.id]);
    expect(orchestrator.suggestions.inboxSummary()).toBeUndefined();
  });

  it('reads nothing while it is off, and says when nothing is new', async () => {
    expect(lookNow).toThrow(/off/);
    orchestrator.suggestions.updateSettings({ enabled: true });
    const view = await look();
    expect(calls.some((c) => c.name === 'suggester')).toBe(false);
    expect(view.lastPass).toMatchObject({ quiet: true, made: 0 });
  });

  it('tells later passes what the user explored and declined, and why, and keeps none like them', async () => {
    await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true });
    fake.suggestReply = reply(idea());
    const first = (await look()).suggestions[0]!;
    orchestrator.suggestions.decline(first.id, '  I know this one already  ');
    expect(store.suggestion(first.id)).toMatchObject({ state: 'declined', reason: 'I know this one already', read: true });

    // The same topic again, written otherwise: not kept twice.
    fake.suggestReply = reply(idea({ topic: '  ci   CACHING strategies ' }), idea({ topic: 'Remote build execution' }));
    calls.length = 0;
    const view = await look();
    const prompt = calls.find((c) => c.name === 'suggester')!.prompt;
    expect(prompt).toContain('<answer topic="CI caching strategies" choice="not interested" reason="I know this one already"/>');
    expect(view.suggestions.map((s) => s.topic)).toEqual(['Remote build execution', 'CI caching strategies']);
  });

  it('stops a pass when it is switched off', async () => {
    await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true });
    let open!: () => void;
    fake.suggestGate = new Promise((r) => (open = r));
    fake.suggestReply = reply(idea());
    lookNow();
    expect(orchestrator.suggestions.looking).toBe(true);
    expect(lookNow).toThrow(/looking/);
    // Switched off while the lead agent is asked.
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'suggester')).toBe(true));
    expect(orchestrator.busy()).toBe(1);
    orchestrator.suggestions.updateSettings({ enabled: false });
    open();
    await orchestrator.suggestions.settled();
    expect(orchestrator.suggestions.looking).toBe(false);
    expect(store.suggestions()).toEqual([]);
    expect(orchestrator.suggestions.view().lastPass).toBeUndefined();
  });

  it('keeps the desktop app from updating only while the lead agent is asked, not while a pass reads', async () => {
    await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true, outside: true });
    let open!: () => void;
    fake.suggestGate = new Promise((r) => (open = r));
    fake.suggestReply = reply(idea());
    lookNow();
    // Reading the chats and outside sessions first (a run's end starts such a pass by itself): no agent at work.
    expect(orchestrator.suggestions.looking).toBe(true);
    expect(orchestrator.busy()).toBe(0);
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'suggester')).toBe(true));
    expect(orchestrator.busy()).toBe(1);
    open();
    await orchestrator.suggestions.settled();
    expect(orchestrator.busy()).toBe(0);
  });

  it('stops a pass when outside sessions are no longer allowed', async () => {
    await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true, outside: true });
    let open!: () => void;
    fake.suggestGate = new Promise((r) => (open = r));
    fake.suggestReply = reply(idea());
    lookNow();
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'suggester')).toBe(true));
    orchestrator.suggestions.updateSettings({ outside: false });
    open();
    await orchestrator.suggestions.settled();
    expect(store.suggestions()).toEqual([]);
    expect(orchestrator.suggestions.view().settings).toMatchObject({ enabled: true, outside: false });
  });

  it('records a failure', async () => {
    await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true });
    fake.suggestReply = 'no JSON here';
    const view = await look();
    expect(view.lastPass?.error).toMatch(/JSON/);
    expect(view.suggestions).toEqual([]);
  });

  it('looks no more while as many suggestions as it keeps wait', async () => {
    await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true });
    fake.suggestReply = reply(...Array.from({ length: 5 }, (_, i) => idea({ topic: `Topic ${i}` })));
    // At most `perPass` from one pass.
    expect((await look()).suggestions).toHaveLength(SUGGESTION_LIMITS.perPass);
    await look();
    expect(store.suggestions().filter((s) => s.state === 'waiting')).toHaveLength(SUGGESTION_LIMITS.maxWaiting);
    expect(lookNow).toThrow(/waiting/);
  });
});

describe('exploring a suggestion', () => {
  async function waiting(): Promise<Suggestion> {
    await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true });
    fake.suggestReply = reply(idea());
    return (await look()).suggestions[0]!;
  }

  it('starts a chat of its own: named after it, read-only, auto team, in the folder it came from', async () => {
    const s = await waiting();
    fake.leadReply = PLAN;
    const { conversationId, suggestion } = await orchestrator.suggestions.explore(s.id);
    await finish(conversationId);
    const explored = store.get(conversationId)!;
    expect(explored.title).toBe('CI caching strategies');
    expect(explored.settings).toMatchObject({ permission: 'read-only', autoTeam: true, autoConfirm: true, cwd: project });
    expect(explored.settings.approvals).toBeUndefined();
    const note = explored.messages.find((m) => m.author.kind === 'system')!;
    expect(textOf(note)).toContain('You asked twice how to make the build faster');
    expect(textOf(firstUserMessage(explored))).toBe('Compare the caching options for our CI and say which fits a monorepo.');
    expect(explored.messages.some((m) => m.plan)).toBe(true);
    expect(suggestion).toMatchObject({ state: 'explored', conversationId, read: true });
    expect(suggestion.auto).toBeUndefined();
    // Explore again: the same chat.
    expect((await orchestrator.suggestions.explore(s.id)).conversationId).toBe(conversationId);
    // A pass reads what the user asks in it next, but not the suggestion's own prompt.
    calls.length = 0;
    await look();
    const prompt = calls.find((c) => c.name === 'suggester')?.prompt ?? '';
    expect(prompt).not.toContain('Compare the caching options');
    expect(prompt).toContain('choice="explored"');
  });

  it('starts one chat when Explore comes twice at once, and a new one once its chat was deleted', async () => {
    const s = await waiting();
    fake.leadReply = PLAN;
    let open!: () => void;
    fake.leadGate = new Promise((r) => (open = r));
    const first = orchestrator.suggestions.explore(s.id);
    await expect(withLang('en', () => orchestrator.suggestions.explore(s.id))).rejects.toThrow(/opening/);
    open();
    const { conversationId } = await first;
    await finish(conversationId);
    await orchestrator.deleteConversation(conversationId);
    expect(orchestrator.suggestions.view().chats[conversationId]).toBeUndefined();
    fake.leadGate = undefined;
    const again = await orchestrator.suggestions.explore(s.id);
    await finish(again.conversationId);
    expect(again.conversationId).not.toBe(conversationId);
    expect(store.suggestion(s.id)).toMatchObject({ state: 'explored', conversationId: again.conversationId });
  });

  it('keeps the chat of one forgotten while it started, and saves nothing', async () => {
    const s = await waiting();
    fake.leadReply = PLAN;
    let open!: () => void;
    fake.leadGate = new Promise((r) => (open = r));
    const exploring = orchestrator.suggestions.explore(s.id);
    // Its chat exists once the lead agent designs its team: forget it then.
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'lead')).toBe(true));
    orchestrator.suggestions.forget(s.id);
    open();
    const { conversationId } = await exploring;
    await finish(conversationId);
    expect(store.get(conversationId)).toBeDefined();
    expect(store.suggestion(s.id)).toBeUndefined();
  });

  it('works in the default folders when the one it came from is gone', async () => {
    const s = await waiting();
    store.saveSuggestion({ ...s, cwd: `${project}-gone` });
    settings.setDefaultCwd(project);
    fake.leadReply = PLAN;
    const { conversationId } = await orchestrator.suggestions.explore(s.id);
    await finish(conversationId);
    expect(store.get(conversationId)!.settings.cwd).toBe(project);
  });

  it('explores each new one at once when told to, in an isolated worktree without Approve for me, and announces them', async () => {
    await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true, autoExplore: true });
    const announced: Suggestion[] = [];
    orchestrator.onSuggestions = (made) => announced.push(...made);
    fake.suggestReply = reply(idea());
    fake.leadReply = PLAN;
    const view = await look();
    const s = view.suggestions[0]!;
    expect(s).toMatchObject({ state: 'explored', auto: true, read: false });
    await finish(s.conversationId!);
    const explored = store.get(s.conversationId!)!;
    expect(explored.settings).toMatchObject({ permission: 'edit', approvals: 'deny', autoTeam: true, cwd: project });
    // Its first message is the lead agent's, never taken for the user's words.
    expect(firstUserMessage(explored)).toMatchObject({ suggested: true, openingSource: 'exploration' });
    // Its team worked in a worktree of its own: the folder is as it was, until the user applies the changes.
    expect(explored.agents.length).toBeGreaterThan(0);
    for (const a of explored.agents) expect(existsSync(join(project, `${a.name}.txt`))).toBe(false);
    expect(explored.worktrees[TEAM_WORKTREE]?.length).toBe(1);
    expect(
      explored.messages
        .filter((m) => m.author.kind === 'system')
        .map(textOf)
        .join('\n'),
    ).toContain('Unattended runs never use Approve for me or always-allow rules');
    expect(announced.map((a) => a.state)).toEqual(['explored']);
    // The inbox shows it, and the user may still say it is not for them.
    expect(orchestrator.suggestions.inbox().map((x) => x.id)).toEqual([s.id]);
    orchestrator.suggestions.decline(s.id);
    expect(store.suggestion(s.id)).toMatchObject({ state: 'declined', conversationId: s.conversationId });
    expect(store.suggestion(s.id)!.reason).toBeUndefined();
  });
});

describe('exploring without asking where edit mode is refused', () => {
  it('runs read-only, refusing whatever would need the user, and says so', async () => {
    await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true, autoExplore: true });
    fake.suggestReply = reply(idea());
    fake.leadReply = PLAN;
    const s = (await look()).suggestions[0]!;
    await finish(s.conversationId!);
    // Came from a chat in a folder that holds Harness Relay's own data, where no member may change files (the
    // test's own, not this checkout: the fake team writes in its folder).
    const folder = root;
    const refused = { ...store.suggestion(s.id)!, id: 's_refused', state: 'waiting' as const, cwd: folder };
    delete refused.conversationId;
    store.saveSuggestion(refused);
    const id = await withLang('en', () => orchestrator.startExploration(refused, true));
    await finish(id);
    const chat2 = store.get(id)!;
    expect(chat2.settings).toMatchObject({ permission: 'read-only', approvals: 'deny', cwd: folder });
    expect(
      chat2.messages
        .filter((m) => m.author.kind === 'system')
        .map(textOf)
        .join('\n'),
    ).toContain('It has no folder of its own where it may change files, so it runs read-only');
  });
});

describe('exploring without asking with no folder of its own', () => {
  it('runs read-only, refusing whatever would need the user, in the default folders', async () => {
    await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true });
    fake.suggestReply = reply(idea());
    const s = (await look()).suggestions[0]!;
    // Suggested from a session outside Harness Relay: it names no folder of the user's chats.
    const { cwd: _cwd, ...rest } = s;
    const outside: Suggestion = { ...rest, id: 's_outside', sources: [{ kind: 'outside', cli: 'claude', project: '/work/site', at: 0 }] };
    store.saveSuggestion(outside);
    settings.setDefaultCwd(project);
    fake.leadReply = PLAN;
    const id = await withLang('en', () => orchestrator.startExploration(outside, true));
    await finish(id);
    const explored = store.get(id)!;
    expect(explored.settings).toMatchObject({ permission: 'read-only', approvals: 'deny', cwd: project });
    expect(
      explored.messages
        .filter((m) => m.author.kind === 'system')
        .map(textOf)
        .join('\n'),
    ).toContain('It has no folder of its own where it may change files');
  });
});

describe('a pass by itself', () => {
  it('runs only when on, once enough is new, and at most once in a day', async () => {
    let now = Date.now();
    const made: Suggestion[][] = [];
    const own = new Suggestions(store, settings, {
      ...NO_OUTSIDE,
      explore: async () => 'x',
      announce: (m) => made.push(m),
      now: () => now,
    });
    own.maybeLook();
    await own.settled();
    expect(calls.some((c) => c.name === 'suggester')).toBe(false);

    const conv = await chat('Build speed', 'How do I make our CI build faster?');
    own.updateSettings({ enabled: true });
    calls.length = 0;
    own.maybeLook();
    await own.settled();
    // One message is not enough yet: nothing asked, nothing recorded.
    expect(calls.some((c) => c.name === 'suggester')).toBe(false);
    expect(own.view().lastPass).toBeUndefined();

    for (const text of ['And with Docker layers?', 'What about remote caching?']) {
      await orchestrator.send(conv.id, text);
      await finish(conv.id);
    }
    // Checked again only after a while.
    own.maybeLook();
    await own.settled();
    expect(calls.some((c) => c.name === 'suggester')).toBe(false);
    now += LOOK_MIN_GAP_MS;
    fake.suggestReply = reply(idea());
    own.maybeLook();
    await own.settled();
    expect(calls.filter((c) => c.name === 'suggester')).toHaveLength(1);
    expect(made).toHaveLength(1);

    // Not again on the same day.
    now += LOOK_MIN_GAP_MS;
    own.maybeLook();
    await own.settled();
    expect(calls.filter((c) => c.name === 'suggester')).toHaveLength(1);
    now += SUGGESTION_LIMITS.everyHours * 3_600_000;
    own.maybeLook();
    await own.settled();
    // A day later, it reads only what is new since: nothing, so the lead agent is not asked, and nothing is
    // recorded (a quiet look would hold the next one off for another day): the next check after the user's
    // messages looks.
    const last = own.view().lastPass;
    expect(calls.filter((c) => c.name === 'suggester')).toHaveLength(1);
    expect(own.view().lastPass).toEqual(last);
    expect(last!.quiet).toBeUndefined();
    own.stopAll();
  });

  it('runs in a new install with nothing turned on (off in the tests), asking before exploring and allowed to read outside sessions', async () => {
    const was = CONFIG.suggestions;
    CONFIG.suggestions = true;
    const explored: string[] = [];
    const own = new Suggestions(store, settings, {
      ...NO_OUTSIDE,
      explore: async (s) => {
        explored.push(s.id);
        return 'x';
      },
    });
    try {
      // Off in the tests (`RELAY_SUGGESTIONS=off`, test/setup.ts) for the orchestrator's own, so that the chats below
      // start no pass of their own; this one is on as a new install's is, with outside sessions on by default (`outside: true`).
      expect(own.config).toEqual({ enabled: true, autoExplore: false, outside: true });
      // A chat from before it came on by itself (the server's start): never read by a pass by itself.
      await chat('Old plans', 'What did we decide about the database last month?', 'And the backups?', 'And the region?');
      own.start();
      await new Promise((r) => setTimeout(r, 5));
      await chat('Build speed', 'How do I make our CI build faster?', 'And with Docker layers?', 'What about remote caching?');
      fake.suggestReply = reply(idea());
      calls.length = 0;
      // The timer, before any page or run said which language the user reads: it waits.
      own.maybeLook();
      await own.settled();
      expect(calls.filter((c) => c.name === 'suggester')).toHaveLength(0);
      // The page opens (its inbox's summary, in English): the next check writes in English.
      withLang('en', () => own.inboxSummary());
      own.maybeLook();
      await own.settled();
      const asked = calls.filter((c) => c.name === 'suggester');
      expect(asked).toHaveLength(1);
      expect(asked[0]!.prompt).toContain('English');
      expect(asked[0]!.prompt).toContain('How do I make our CI build faster?');
      expect(asked[0]!.prompt).not.toContain('What did we decide about the database');
      expect(own.view()).toMatchObject({ lastPass: { chats: 1, outside: 0, made: 1 }, suggestions: [{ state: 'waiting' }] });
      expect(own.inbox()).toHaveLength(1);
      expect(explored).toEqual([]);
      // The pass kept how it went, never the switches: RELAY_SUGGESTIONS=off after a restart turns it off.
      expect(JSON.parse(store.suggestionsMeta()!).settings).toEqual({});
      CONFIG.suggestions = false;
      expect(own.config.enabled).toBe(false);
      CONFIG.suggestions = true;
      // Turned off by the user: off from then on, whatever the default; the inbox shows none.
      own.updateSettings({ enabled: false });
      expect(JSON.parse(store.suggestionsMeta()!).settings).toEqual({ enabled: false });
      const again = new Suggestions(store, settings, {
        ...NO_OUTSIDE,
        explore: async () => 'x',
      });
      expect(again.config.enabled).toBe(false);
      expect(again.inbox()).toEqual([]);
    } finally {
      CONFIG.suggestions = was;
      own.stopAll();
    }
  });
});

describe('the HTTP API', () => {
  const app = () => createApp({ auth: null, store, settings, hub: new Hub(), orchestrator, providers: new ProviderService(settings) });
  const req = (a: ReturnType<typeof app>, path: string, method = 'GET', body?: unknown) =>
    a.request(path, {
      method,
      headers: { host: '127.0.0.1:8787', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  it('switches it on, looks, shows the inbox its suggestions, and takes the answers', async () => {
    const a = app();
    await chat('Build speed', 'How do I make our CI build faster?');
    // Off here as RELAY_SUGGESTIONS=off says (test/setup.ts); on by default elsewhere.
    expect(((await (await req(a, '/api/suggestions')).json()) as SuggestionsView).settings).toEqual({
      enabled: false,
      autoExplore: false,
      outside: true,
    });
    expect((await req(a, '/api/suggestions/look', 'POST')).status).toBe(409);
    expect((await req(a, '/api/suggestions/settings', 'PUT', { enabled: 'yes' })).status).toBe(400);
    const on = (await (await req(a, '/api/suggestions/settings', 'PUT', { enabled: true })).json()) as SuggestionsView;
    expect(on.settings.enabled).toBe(true);
    // A place for each CLI Harness Relay runs.
    expect(new Set(on.outsideFolders.map((f) => f.cli))).toEqual(new Set(PROVIDERS));

    fake.suggestReply = reply(idea());
    expect((await req(a, '/api/suggestions/look', 'POST')).status).toBe(200);
    await orchestrator.suggestions.settled();
    const summary = (await (await req(a, '/api/notifications/summary')).json()) as { unread: number; suggestions?: { unread: number } };
    expect(summary.suggestions?.unread).toBe(1);
    const inbox = (await (await req(a, '/api/suggestions/inbox')).json()) as SuggestionsView;
    expect(inbox.suggestions).toHaveLength(1);
    const id = inbox.suggestions[0]!.id;

    // Marking all notifications read stays scoped to Notifications and does NOT mark suggestions seen.
    expect((await req(a, '/api/notifications/read', 'POST', { all: true })).status).toBe(200);
    expect(
      (await (await req(a, '/api/notifications/summary')).json()) as { suggestions?: { unread: number }; suggestionsCount?: number },
    ).toMatchObject({ suggestions: { unread: 1 }, suggestionsCount: 1 });
    expect((await req(a, '/api/suggestions/read', 'POST', { ids: 'x' })).status).toBe(400);
    expect((await req(a, '/api/suggestions/read', 'POST', { ids: [id] })).status).toBe(200);
    const afterSeen = (await (await req(a, '/api/notifications/summary')).json()) as {
      suggestions?: unknown;
      suggestionsCount?: number;
    };
    expect(afterSeen.suggestions).toBeUndefined();
    expect(afterSeen.suggestionsCount).toBe(1);

    expect((await req(a, `/api/suggestions/${id}/decline`, 'POST', { reason: 'x'.repeat(SUGGESTION_LIMITS.reasonChars + 1) })).status).toBe(
      400,
    );
    const declined = (await (await req(a, `/api/suggestions/${id}/decline`, 'POST', { reason: 'Not now' })).json()) as SuggestionsView;
    expect(declined.suggestions[0]).toMatchObject({ state: 'declined', reason: 'Not now' });
    expect(((await (await req(a, '/api/suggestions/inbox')).json()) as SuggestionsView).suggestions).toEqual([]);

    expect((await req(a, `/api/suggestions/${id}`, 'DELETE')).status).toBe(200);
    expect((await req(a, `/api/suggestions/${id}`, 'DELETE')).status).toBe(404);
    expect((await req(a, `/api/suggestions/${id}/explore`, 'POST')).status).toBe(404);
  });

  it('explores and answers with the new chat', async () => {
    const a = app();
    await chat('Build speed', 'How do I make our CI build faster?');
    orchestrator.suggestions.updateSettings({ enabled: true });
    fake.suggestReply = reply(idea());
    const s = (await look()).suggestions[0]!;
    fake.leadReply = PLAN;
    const res = await req(a, `/api/suggestions/${s.id}/explore`, 'POST');
    expect(res.status).toBe(200);
    const { conversationId, view } = (await res.json()) as { conversationId: string; view: SuggestionsView };
    await finish(conversationId);
    expect(view.chats[conversationId]).toBe('CI caching strategies');
    expect(view.suggestions[0]).toMatchObject({ state: 'explored', conversationId });
  });
});

it('the briefing tells the lead agent to use no tools', () => {
  expect(SUGGEST_BRIEFING).toMatch(/do not use tools/);
});
