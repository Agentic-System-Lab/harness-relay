/*
 * The lead member's own agent config (`LeadAgentSettings.native`, Settings → Members → Lead member → Agent
 * config): what its CLI loads by itself (skills, MCP servers and their tools, built-in tools, hooks,
 * instruction and memory files, plugins, subagents, workflows) for the lead member's runs alone. Team
 * members on the same CLI and account keep the account's own choices; the lead runs that read untrusted data
 * (suggestions to explore, a project folder's files) leave everything out whatever it says; and Settings'
 * Ask for it (`scope: 'lead'`) never changes the answer the team's runs and the `/` menu are read from.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DOCTOR_SKILL, LEAD_SKILL_AGENT_ID, NATIVE_OFF_SUPPORT, PROVIDERS, type MemoryNote, type SettingsView } from '../src/shared/types';
import {
  AgentRunError,
  Hub,
  Orchestrator,
  agents,
  calls,
  conversation,
  fake,
  finish,
  orchestrator,
  project,
  root,
  setOrchestrator,
  settings,
  store,
  withLang,
} from './orchestrator-harness';

const { createApp } = await import('../src/server/app');
const { ProviderService } = await import('../src/server/providers');
const { NativeSetupService } = await import('../src/server/native');
const { projectRoot } = await import('../src/server/projectFolders');

/** What the account leaves out of every run of Claude Code as it (its member card's choices). */
const ACCOUNT = { nativeOff: ['hooks'], nativeItems: { skills: ['acct-only-off'] }, nativeOn: ['workflows'] } as const;
/** The lead member's own: more left out, and no workflows. */
const LEAD = { nativeOff: ['skills', 'mcp', 'instructions', 'memory'], nativeItems: { tools: ['WebSearch'] }, nativeOn: [] } as const;

const native = (
  c: { nativeOff?: readonly string[]; nativeItems?: Record<string, string[]>; nativeOn?: readonly string[] } | undefined,
) => ({
  nativeOff: c?.nativeOff,
  nativeItems: c?.nativeItems,
  nativeOn: c?.nativeOn,
});

function withAccountAndLead(lead: boolean): void {
  settings.updateAccount('claude', '', {
    nativeOff: [...ACCOUNT.nativeOff],
    nativeItems: { skills: [...ACCOUNT.nativeItems.skills] },
    nativeOn: [...ACCOUNT.nativeOn],
  });
  settings.setLead({
    provider: 'claude',
    ...(lead ? { native: { nativeOff: [...LEAD.nativeOff], nativeItems: { tools: [...LEAD.nativeItems.tools] }, nativeOn: [] } } : {}),
  });
}

const note = (id: string, text: string): MemoryNote => ({
  id,
  text,
  basis: 'user',
  state: 'active',
  author: { kind: 'agent', name: 'Alice', provider: 'claude' },
  createdAt: 1,
  updatedAt: 1,
});

describe("the lead member's own agent config", () => {
  it("reaches every one of the lead member's runs, while team members on the same CLI and account keep the account's", async () => {
    withAccountAndLead(true);
    const asLead = { nativeOff: [...LEAD.nativeOff], nativeItems: { tools: ['WebSearch'] }, nativeOn: [] };
    const asAccount = { nativeOff: ['hooks'], nativeItems: { skills: ['acct-only-off'] }, nativeOn: ['workflows'] };

    // Designing the team (auto team).
    const auto = conversation({ mode: 'roundtable', permission: 'read-only', autoTeam: true, rounds: 1 });
    fake.leadReply = '```json\n{"choice": "template", "templateId": "builtin-general", "reason": "It fits."}\n```';
    await orchestrator.send(auto.id, 'What should we write?');
    await finish(auto.id);
    expect(native(calls.find((c) => c.name === 'lead'))).toEqual(asLead);

    // Lead review after the team's turn; Alice and Bob are Claude Code members of the same account.
    calls.length = 0;
    const reviewed = conversation({ mode: 'roundtable', permission: 'read-only', leadReview: true, rounds: 1 });
    await orchestrator.send(reviewed.id, 'hello team');
    await finish(reviewed.id);
    expect(native(calls.find((c) => c.name === 'reviewer'))).toEqual(asLead);
    for (const name of ['Alice', 'Bob']) expect(native(calls.find((c) => c.name === name))).toEqual(asAccount);
    // The plan's and the review's record of the lead member name its CLI, never its config, which can be long.
    const recorded = [...store.get(auto.id)!.messages, ...store.get(reviewed.id)!.messages].flatMap((m) => [m.plan?.lead, m.review?.lead]);
    expect(recorded.filter(Boolean)).toHaveLength(2);
    for (const lead of recorded.filter(Boolean)) expect(lead).toEqual({ provider: 'claude' });
    // While it reviews, and once it failed, too.
    let open!: () => void;
    fake.reviewGate = new Promise((r) => (open = r));
    fake.reviewFail = 'The review crashed';
    const failing = conversation({ mode: 'roundtable', permission: 'read-only', leadReview: true, rounds: 1 });
    await orchestrator.send(failing.id, 'hello again');
    const reviewOf = () => store.get(failing.id)!.messages.find((m) => m.review)?.review;
    await vi.waitFor(() => expect(reviewOf()?.status).toBe('reviewing'));
    expect(reviewOf()!.lead).toEqual({ provider: 'claude' });
    open();
    await finish(failing.id);
    await vi.waitFor(() => expect(reviewOf()?.status).toBe('failed'));
    expect(reviewOf()!.lead).toEqual({ provider: 'claude' });
    fake.reviewGate = undefined;
    fake.reviewFail = undefined;

    // Changing the team from its drawer.
    calls.length = 0;
    fake.reviseReply = JSON.stringify({ mode: 'roundtable', rounds: 1, maxHops: 5, agents: [], reason: 'Kept.' });
    await orchestrator
      .reviseTeam(reviewed.id, { request: 'one more', agents, settings: { mode: 'roundtable', rounds: 1, maxHops: 5 } })
      .catch(() => undefined);
    expect(native(calls.find((c) => c.name === 'reviser'))).toEqual(asLead);

    // Naming a new chat.
    calls.length = 0;
    settings.setChatTitles(true);
    fake.sorterReply = '{"title": "Morning build"}';
    const named = conversation({ mode: 'parallel' });
    named.title = withLang('en', () => 'New chat');
    store.saveMeta(named);
    await orchestrator.send(named.id, 'check the build every morning');
    await finish(named.id);
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'sorter')).toBe(true));
    expect(native(calls.find((c) => c.name === 'sorter'))).toEqual(asLead);

    // Tidying long-term memory.
    calls.length = 0;
    orchestrator.memory.updateSettings({ enabled: true });
    store.saveMemoryNote(note('m_1', 'one'));
    orchestrator.memory.tidyNow();
    await vi.waitFor(() => expect(orchestrator.memory.tidying).toBe(false));
    expect(native(calls.find((c) => c.name === 'tidier'))).toEqual(asLead);

    // Drafting a template (no untrusted data in it).
    calls.length = 0;
    fake.draftReply = JSON.stringify({
      name: 'T',
      description: '',
      mode: 'roundtable',
      rounds: 1,
      maxHops: 8,
      agents: [],
      reason: 'Done.',
    });
    await orchestrator.drafts
      .template({
        request: 'a reviewer team',
        name: '',
        description: '',
        agents: [],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 8 },
      })
      .catch(() => undefined);
    expect(native(calls.find((c) => c.name === 'drafter'))).toEqual(asLead);
  });

  it('reaches "Approve for me" and the built-in doctor, at the chat\'s permission, and never the member who asked', async () => {
    withAccountAndLead(true);
    const conv = conversation({ mode: 'roundtable', permission: 'edit', approvals: 'auto' });
    conv.agents = [agents[0]!];
    store.saveMeta(conv);
    await orchestrator.send(conv.id, 'please install');
    await finish(conv.id);
    expect(native(calls.find((c) => c.name === 'approver'))).toEqual({
      nativeOff: [...LEAD.nativeOff],
      nativeItems: { tools: ['WebSearch'] },
      nativeOn: [],
    });
    expect(native(calls.find((c) => c.name === 'Alice'))).toEqual({
      nativeOff: ['hooks'],
      nativeItems: { skills: ['acct-only-off'] },
      nativeOn: ['workflows'],
    });

    calls.length = 0;
    const doctor = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    await orchestrator.send(doctor.id, `/${DOCTOR_SKILL}`, undefined, false, undefined, {
      skill: { name: DOCTOR_SKILL, source: 'builtin', agentId: LEAD_SKILL_AGENT_ID },
    });
    await finish(doctor.id);
    expect(calls.map((c) => c.name)).toEqual(['首席成員']);
    expect(native(calls[0])).toEqual({ nativeOff: [...LEAD.nativeOff], nativeItems: { tools: ['WebSearch'] }, nativeOn: [] });
  });

  it("follows the doctor's turn to the account a failed model moved it to, and tells the doctor of its own config", async () => {
    const work = settings.addAccount('claude', 'Work');
    settings.updateAccount('claude', work, { nativeOff: ['plugins'], nativeItems: {}, nativeOn: [] });
    settings.setLimits({ turnRetries: 2, modelSwitches: 2 });
    // An orchestrator of its own each time, which knows both accounts and has passed none over yet (what one passed
    // over is kept in the database for every orchestrator after it, so the last one's is let go).
    const doctorTurn = async () => {
      for (const key of store.durable.cooldownKeys()) store.durable.cancelTimer(`cooldown:${key}`);
      const moving = new Orchestrator(store, new Hub(), settings, {
        context: async () => ({ available: ['claude'], catalog: [], presets: store.listPresets() }),
        models: async () => ({ provider: 'claude', models: [{ id: 'sonnet' }], efforts: [], defaultModel: 'sonnet', source: 'builtin' }),
        accounts: async () => ['', work],
      });
      moving.retryWaitMs = () => 0;
      setOrchestrator(moving);
      calls.length = 0;
      let first = true;
      fake.fail = () => (first ? ((first = false), new AgentRunError("You've hit your limit · resets 3pm")) : undefined);
      const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
      await moving.send(conv.id, `/${DOCTOR_SKILL}`, undefined, false, undefined, {
        skill: { name: DOCTOR_SKILL, source: 'builtin', agentId: LEAD_SKILL_AGENT_ID },
      });
      await finish(conv.id);
      fake.fail = undefined;
      return calls.filter((c) => c.name === '首席成員');
    };

    // With none of its own: each attempt takes the choices of the account it runs as, the one it moved to included.
    withAccountAndLead(false);
    let tries = await doctorTurn();
    expect(tries).toHaveLength(2);
    expect(tries[1]!.home).not.toBe(tries[0]!.home);
    expect(native(tries[0])).toEqual({ nativeOff: ['hooks'], nativeItems: { skills: ['acct-only-off'] }, nativeOn: ['workflows'] });
    expect(native(tries[1])).toEqual({ nativeOff: ['plugins'], nativeItems: {}, nativeOn: [] });
    expect(tries[0]!.prompt).not.toContain('agent config of its own');

    // Its own config goes with it to the other account, and the doctor's report says it is the one the lead's runs use.
    withAccountAndLead(true);
    tries = await doctorTurn();
    expect(tries).toHaveLength(2);
    for (const t of tries)
      expect(native(t)).toEqual({ nativeOff: [...LEAD.nativeOff], nativeItems: { tools: ['WebSearch'] }, nativeOn: [] });
    expect(tries[0]!.prompt).toContain(
      "The lead member has an agent config of its own (Settings → Members → [Lead member](#/settings/lead) → Agent config), which its runs use instead of the account's, this one included: left out as a whole: skills, mcp, instructions, memory; left out one by one: tools (1).",
    );

    // Set to another CLI meanwhile, the lead's config is that CLI's: a Claude Code turn takes its account's.
    settings.setLead({ provider: 'codex', native: { nativeOff: ['mcp'], nativeItems: {}, nativeOn: [] } });
    expect(settings.leadSkillNative('claude', work, 'read-only')).toEqual({ nativeOff: ['plugins'], nativeItems: {}, nativeOn: [] });
    expect(settings.leadSkillNative('codex', undefined, 'read-only').nativeOff).toEqual(['mcp', 'subagents']);
  });

  it("inherits the account's choices while it has none of its own", async () => {
    withAccountAndLead(false);
    const conv = conversation({ mode: 'roundtable', permission: 'read-only', leadReview: true, rounds: 1 });
    await orchestrator.send(conv.id, 'hello team');
    await finish(conv.id);
    const asAccount = { nativeOff: ['hooks'], nativeItems: { skills: ['acct-only-off'] }, nativeOn: ['workflows'] };
    // Leaving out what the account does; a background run turns nothing on, which only the doctor's turn in a chat may.
    expect(native(calls.find((c) => c.name === 'reviewer'))).toEqual({ ...asAccount, nativeOn: [] });
    expect(native(calls.find((c) => c.name === 'Alice'))).toEqual(asAccount);

    // Tidying long-term memory too.
    calls.length = 0;
    orchestrator.memory.updateSettings({ enabled: true });
    store.saveMemoryNote(note('m_1', 'one'));
    orchestrator.memory.tidyNow();
    await vi.waitFor(() => expect(orchestrator.memory.tidying).toBe(false));
    expect(native(calls.find((c) => c.name === 'tidier'))).toEqual({ ...asAccount, nativeOn: [] });
  });

  it('never loosens the runs that read untrusted data: suggestions and a project folder’s files leave everything out', async () => {
    settings.setLead({ provider: 'claude', native: { nativeOff: [], nativeItems: {}, nativeOn: ['workflows'] } });

    // Suggestions to explore.
    Object.assign((orchestrator.suggestions as unknown as { hooks: Record<string, unknown> }).hooks, {
      outsideFolders: () => PROVIDERS.map((cli) => ({ cli, path: join(project, 'no-sessions', cli), found: false })),
    });
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    await orchestrator.send(conv.id, 'How do I make our CI build faster?');
    await finish(conv.id);
    orchestrator.suggestions.updateSettings({ enabled: true });
    calls.length = 0;
    withLang('en', () => orchestrator.suggestions.lookNow());
    await orchestrator.suggestions.settled();
    expect(native(calls.find((c) => c.name === 'suggester'))).toEqual({
      nativeOff: [...NATIVE_OFF_SUPPORT.claude],
      nativeItems: {},
      nativeOn: [],
    });

    // Proposing changes to a project's board (no folder): what the chats said is data.
    calls.length = 0;
    fake.draftReply = JSON.stringify({ adjustments: [], reason: 'Nothing to change.' });
    await orchestrator.drafts
      .adjustments(
        { groupId: 'no-folder', name: 'Board', goal: 'Ship it', since: 0, cards: [], threads: [], messages: [] } as unknown as Parameters<
          typeof orchestrator.drafts.adjustments
        >[0],
        'anything to change?',
        new AbortController().signal,
      )
      .catch(() => undefined);
    expect(native(calls.find((c) => c.name === 'drafter'))).toEqual({
      nativeOff: [...NATIVE_OFF_SUPPORT.claude],
      nativeItems: {},
      nativeOn: [],
    });

    // Planning a project that has a folder: the folder's files are data.
    settings.setDefaultCwd(project);
    store.createGroup({ id: 'plan-root', name: 'Existing repo' });
    const rootDir = join(project, 'existing-repo-root');
    mkdirSync(rootDir, { recursive: true });
    writeFileSync(join(rootDir, 'package.json'), '{"name":"demo"}\n');
    store.setTaskGroup('plan-root', true, 'Add tests', Date.now(), { root: await projectRoot(rootDir) });
    fake.draftReply = JSON.stringify({
      direction: 'Tests first.',
      threads: [{ title: 'Tests', purpose: 'Add tests', message: 'Add tests' }],
    });
    calls.length = 0;
    orchestrator.planProject('plan-root', 'review');
    await vi.waitFor(() => expect(store.taskPlan('plan-root')?.state).toBe('proposed'));
    expect(native(calls.findLast((c) => c.name === 'drafter'))).toEqual({
      nativeOff: [...NATIVE_OFF_SUPPORT.claude],
      nativeItems: {},
      nativeOn: [],
    });
  });

  it('keeps the subagents and workflows that are full access only off below it, even when the lead member turns them on', async () => {
    settings.setLead({ provider: 'grok', native: { nativeOff: [], nativeItems: {}, nativeOn: ['workflows'] } });
    for (const permission of ['read-only', 'edit'] as const) {
      expect(settings.leadRunNative(settings.lead, 'review', permission)).toEqual({
        nativeOff: ['subagents'],
        nativeItems: {},
        nativeOn: [],
      });
    }
    expect(settings.leadRunNative(settings.lead, 'doctor', 'full')).toEqual({ nativeOff: [], nativeItems: {}, nativeOn: ['workflows'] });
    // Background lead runs are read-only by default.
    expect(settings.leadRunNative(settings.lead, 'design')).toEqual({ nativeOff: ['subagents'], nativeItems: {}, nativeOn: [] });
  });
});

describe("Settings' Ask for the lead member's own config", () => {
  it("asks the CLI with the lead member's draft in a place of its own, never the answer the team's runs read", async () => {
    // A Claude Code that cannot start: every answer is a failed one, which still says what it was asked with.
    const svc = new NativeSetupService({
      bin: () => join(root, 'no-such-claude'),
      env: () => ({}),
      nativeOff: (p, account) => settings.nativeOff(p, account),
      nativeItems: (p, account) => settings.nativeItems(p, account),
    });
    // Before the lead member's own was asked, a file it opens is checked against the account's answer, asking nothing more.
    const accountFirst = await svc.get('claude', project, true);
    expect(await svc.latest('claude', project, undefined, [], 'lead')).toBe(accountFirst);
    const asLead = await svc.get('claude', project, true, undefined, [], { scope: 'lead', off: ['skills'], items: { mcp: ['github'] } });
    expect(asLead).toMatchObject({ nativeOff: ['skills'], nativeItems: { mcp: ['github'] } });
    // What the `/` menu, the doctor and the lead agent's design read is the account's, asked anew.
    const known = await svc.known('claude', project);
    expect(known).toMatchObject({ nativeOff: [], nativeItems: {} });
    expect(known).not.toBe(asLead);
    // Opening a file the lead's answer listed is checked against the lead's answer, and asks nothing.
    expect(await svc.latest('claude', project, undefined, [], 'lead')).toBe(asLead);
    expect(await svc.latest('claude', project)).toBe(known);
    // Asked again with another draft: asked again, in the same place.
    const again = await svc.get('claude', project, false, undefined, [], { scope: 'lead', off: [], items: {} });
    expect(again).not.toBe(asLead);
    expect(await svc.latest('claude', project, undefined, [], 'lead')).toBe(again);
  });

  it('saves it with the lead member, and asks with the saved config or the draft over HTTP', async () => {
    const asked: { scope: string; off: readonly string[]; items: unknown }[] = [];
    const file = join(project, 'CLAUDE.md');
    writeFileSync(file, '# Lead\n');
    const answer = (off: readonly string[], items: unknown) => ({
      provider: 'claude',
      cwd: project,
      skills: [],
      mcpServers: [],
      memory: [{ path: file, kind: 'instructions' }],
      memoryFromFiles: true,
      nativeOff: off,
      nativeItems: items,
      problems: [],
      checkedAt: 1,
    });
    const nativeSvc = {
      get: async (
        _p: string,
        _cwd: string,
        _refresh: boolean,
        account?: string,
        _dirs?: string[],
        o?: { scope?: string; off?: string[]; items?: unknown },
      ) => {
        const off = o?.off ?? settings.nativeOff('claude', account);
        const items = o?.items ?? settings.nativeItems('claude', account);
        asked.push({ scope: o?.scope ?? 'account', off, items });
        return answer(off, items);
      },
      latest: async (_p: string, _cwd: string, _account?: string, _dirs?: string[], scope?: string) =>
        scope === 'lead' ? answer([], {}) : { ...answer([], {}), memory: [] },
    } as unknown as InstanceType<typeof NativeSetupService>;
    settings.setDefaultCwd(project);
    const app = createApp({
      auth: null,
      store,
      settings,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(settings),
      native: nativeSvc,
    });
    const headers = { host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787', 'content-type': 'application/json', 'x-relay-lang': 'en' };
    const post = (path: string, body: unknown) => app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });

    const put = await app.request('/api/settings', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        lead: {
          provider: 'claude',
          // `plugins` is a part Claude Code can leave out; an unknown kind is refused (below).
          native: { nativeOff: ['mcp', 'hooks'], nativeItems: { skills: ['demo'] }, nativeOn: ['ultracode'] },
        },
      }),
    });
    expect(put.status).toBe(200);
    // Ultracode needs workflows: dropped.
    expect(((await put.json()) as SettingsView).lead.native).toEqual({
      nativeOff: ['mcp', 'hooks'],
      nativeItems: { skills: ['demo'] },
      nativeOn: [],
    });
    expect(settings.lead.native).toEqual({ nativeOff: ['mcp', 'hooks'], nativeItems: { skills: ['demo'] }, nativeOn: [] });
    // The account is untouched.
    expect(settings.nativeOff('claude')).toEqual([]);

    // Ask for the account, then for the lead member: the saved config, then a draft.
    await post('/api/providers/claude/native', { refresh: true });
    await post('/api/providers/claude/native', { refresh: true, scope: 'lead' });
    await post('/api/providers/claude/native', { refresh: true, scope: 'lead', nativeOff: ['skills'], nativeItems: {} });
    expect(asked).toEqual([
      { scope: 'account', off: [], items: {} },
      { scope: 'lead', off: ['mcp', 'hooks'], items: { skills: ['demo'] } },
      { scope: 'lead', off: ['skills'], items: {} },
    ]);
    // Not something else.
    expect((await post('/api/providers/claude/native', { scope: 'team' })).status).toBe(400);
    expect((await post('/api/providers/claude/native', { scope: 'lead', nativeOff: ['nope'] })).status).toBe(400);
    expect((await post('/api/providers/claude/native', { scope: 'lead', nativeItems: { nope: ['x'] } })).status).toBe(400);

    // A file the lead member's answer listed opens from its card; the account's answer did not list it.
    expect((await post('/api/providers/claude/native/file', { path: file, scope: 'lead' })).status).toBe(200);
    expect((await post('/api/providers/claude/native/file', { path: file })).status).toBe(404);
    expect((await post('/api/providers/claude/native/file', { path: file, scope: 'team' })).status).toBe(400);

    // Asked for the lead member on another CLI than the saved lead's: that CLI's account's, never Claude Code's config.
    settings.updateAccount('codex', '', { nativeOff: ['mcp'] });
    await post('/api/providers/codex/native', { refresh: true, scope: 'lead' });
    expect(asked.at(-1)).toEqual({ scope: 'lead', off: ['mcp'], items: {} });

    const saveLead = async (lead: unknown) =>
      ((await (await app.request('/api/settings', { method: 'PUT', headers, body: JSON.stringify({ lead }) })).json()) as SettingsView)
        .lead;
    const saved = { nativeOff: ['mcp', 'hooks'], nativeItems: { skills: ['demo'] }, nativeOn: [] };
    // Saved without its config, by a client that does not know of it: the saved one stays.
    expect(await saveLead({ provider: 'claude', model: 'opus' })).toMatchObject({ model: 'opus', native: saved });
    expect(settings.lead.native).toEqual(saved);
    // Cleared with `null`: back to the account's.
    expect((await saveLead({ provider: 'claude', native: null })).native).toBeUndefined();
    expect(settings.lead.native).toBeUndefined();
    // A config is one CLI's: the lead moved to another without one has none.
    await saveLead({ provider: 'claude', native: saved });
    expect((await saveLead({ provider: 'codex' })).native).toBeUndefined();
  });
});
