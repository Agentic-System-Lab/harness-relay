/*
 * Briefing compression (`schedule` & `generative-ui` on-demand `relay_guide`), structured
 * `adjustmentPrompt()`, `presets.ts` / `planner.ts` alignment, and lightweight on-demand
 * clarification (lead team-design `choice: "clarify"`, mid-conversation `[ASK_USER]`, and active
 * project task clarification + notifications + Needs attention).
 */
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASK_TOKEN } from '../src/shared/ask';
import { ATTENTION_KINDS } from '../src/shared/attention';
import {
  MAX_DESIGN_CLARIFY_ROUNDS,
  countTrailingDesignClarifies,
  designClarifyAllowed,
  resumesWithAutoTeam,
  skipDesignClarifyAllowed,
  taskUserMessageNotifies,
} from '../src/shared/designClarify';
import { NEEDS_KINDS, needsOf, quietHoursDefers } from '../src/shared/notify';
import { LEAD_SKILL_AGENT_ID, type Conversation, type Provider } from '../src/shared/types';
import { AlertWatcher } from '../src/server/alerts';
import { guideTool } from '../src/server/gateway';
import { Inbox } from '../src/server/inbox';
import { buildPlannerPrompt, decidePlanOrClarify, PLAN_CLARIFY_SCHEMA, PLAN_SCHEMA, planSchema } from '../src/server/planner';
import { builtinPresets } from '../src/server/presets';
import { adjustmentContext, adjustmentPrompt } from '../src/server/projectAdjustments';
import {
  RELAY_GUIDE_TOPICS,
  buildBriefing,
  generativeUiGuide,
  generativeUiSection,
  proposalRules,
  relayGuide,
  scheduleGuide,
  taskContext,
} from '../src/server/prompt';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-design-clarify-')));
process.env.RELAY_DATA_DIR = join(root, 'data');

const { createApp } = await import('../src/server/app');
const { openDatabase } = await import('../src/server/db');
const { Hub } = await import('../src/server/hub');
const { Orchestrator, branchPause } = await import('../src/server/orchestrator');
const { ProviderService } = await import('../src/server/providers');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');
const { removeTree } = await import('../src/server/fsRemove');
const { runners } = await import('../src/server/agents');

afterAll(() => removeTree(root, { restore: true }));

describe('Item 1: on-demand relay_guide covers schedule and generative-ui with compact briefing indexes', () => {
  it('compresses schedule proposals and generative UI into compact self-sufficient indexes and serves full guides via relay_guide', async () => {
    expect(RELAY_GUIDE_TOPICS).toEqual(['handoffs', 'preview', 'schedule', 'generative-ui', 'whiteboard']);

    const compactSchedule = proposalRules(false);
    const fullSchedule = scheduleGuide();
    expect(proposalRules(true)).toBe('');
    expect(compactSchedule).toContain('you can propose a schedule for this chat');
    expect(compactSchedule).toContain('relay_guide');
    expect(compactSchedule).toContain('topic="schedule"');
    expect(compactSchedule).toContain('"time": "HH:MM"');
    expect(compactSchedule).toContain('"source": "mail"|"calendar"|"github"|"file"');
    expect(compactSchedule).toContain('never combine `command` with `event`');
    expect(compactSchedule.length).toBeLessThan(fullSchedule.length * 0.45);
    expect(fullSchedule).toContain('"kind": "event"');
    expect(fullSchedule).toContain('"commandOnly": true');
    expect(relayGuide('schedule')).toBe(fullSchedule);

    const compactGenUi = generativeUiSection(true);
    const fullGenUi = generativeUiGuide();
    expect(generativeUiSection(false)).toBe('');
    expect(compactGenUi).toContain('```relay-ui');
    expect(compactGenUi).toContain('```relay-html');
    expect(compactGenUi).toContain('`metrics`');
    expect(compactGenUi).toContain('`comparison`');
    expect(compactGenUi).toContain('`choice`');
    expect(compactGenUi).toContain('`actions`');
    expect(compactGenUi).toContain('window.relay.prefill(text)');
    expect(compactGenUi).toContain('window.relay.proposeAnswer(summary)');
    expect(compactGenUi).toContain('--surface');
    expect(compactGenUi).toContain('relay_guide');
    expect(compactGenUi).toContain('topic="generative-ui"');
    expect(compactGenUi.length).toBeLessThan(fullGenUi.length * 0.4);
    expect(fullGenUi).toContain('formatPercent');
    expect(fullGenUi).toContain('window.relay.prefill');
    expect(relayGuide('generative-ui')).toBe(fullGenUi);

    const tool = guideTool('darwin');
    const ctx = {} as Parameters<NonNullable<typeof tool.run>>[1];
    for (const topic of RELAY_GUIDE_TOPICS) {
      const res = await tool.run!({ topic }, ctx);
      expect(res.isError).toBeFalsy();
      expect(res.text).toBe(relayGuide(topic, 'darwin'));
    }
    const bad = await tool.run!({ topic: 'nope' }, ctx);
    expect(bad.isError).toBe(true);
  });
});

describe('Item 2: adjustmentPrompt uses structured sections and bullets instead of a prose wall', () => {
  it('renders General rules and Allowed adjustment kinds bullets for both ongoing and initial reviews', () => {
    const baseBoard = {
      groupId: 'g1',
      name: 'Alpha',
      goal: 'Ship v2',
      since: 1,
      threads: [{ id: 't1', title: 'Backend', purpose: 'Build API' }],
      cards: [{ id: 'c1', title: 'Auth', status: 'done' as const, author: { kind: 'user' as const }, createdAt: 1, updatedAt: 10 }],
      messages: [],
    };
    const ctx = adjustmentContext(baseBoard);
    for (const initial of [false, true]) {
      const prompt = adjustmentPrompt(ctx, 'Check progress', initial);
      expect(prompt).toContain('### General rules\n- ');
      expect(prompt).toContain('### Allowed adjustment kinds\n- "add":');
      expect(prompt).toContain('\n- "purpose":');
      expect(prompt).toContain('\n- "reopen":');
      expect(prompt).toContain('\n- "message":');
      expect(prompt).toContain('\n- "goal":');
      expect(prompt).toContain('\n- "brief":');
      expect(prompt).toContain('handedBack');
      expect(prompt).toContain('hasUnreadAgentWake');
      expect(prompt).toContain('discovery');
      expect(prompt).toContain('held');
    }
    const truncatedCtx = {
      ...ctx,
      brief: '# Spec',
      briefTruncated: true as const,
      linkedProjects: [{ id: 'g2', name: 'Beta', relation: 'peer' as const, direction: 'peer' as const, goal: 'Mobile app' }],
    };
    const fullPrompt = adjustmentPrompt(truncatedCtx, 'Sync with Beta', false);
    expect(fullPrompt).toContain('"briefTruncated": true');
    expect(fullPrompt).toContain('read the full attached project-brief.md');
    expect(fullPrompt).toContain('"relay":');
    expect(fullPrompt).toContain('"linkedProjects"');
  });
});

describe('Item 3: builtinPresets align with buildBriefing non-repetition rules and planner mentions model-guide adaptation', () => {
  it('keeps builtin-general synthesizer aligned with lead-with-result and non-repetition', () => {
    for (const lang of ['zh-TW', 'en'] as const) {
      const general = builtinPresets(lang).find((p) => p.id === 'builtin-general')!;
      const synth = general.agents.find((a) => a.id === 'synthesizer')!;
      expect(synth).toBeTruthy();
      expect(synth.role).toMatch(/\[PASS\]/);

      const abr = builtinPresets(lang).find((p) => p.id === 'builtin-architect-builder-reviewer')!;
      const arch = abr.agents.find((a) => a.id === 'architect')!;
      expect(arch).toBeTruthy();
      expect(arch.role).toMatch(/不重述隊友細節|without repeating/i);
    }
  });

  it('tells the lead agent when to adapt a template for model prompting guides without leaking the word guide when none apply', () => {
    const baseSettings = { mode: 'roundtable' as const, rounds: 1, maxHops: 4, permission: 'edit' as const, cwd: '/tmp' };
    const withGuides = buildPlannerPrompt('Build a dashboard', baseSettings, {
      available: ['claude', 'codex'],
      catalog: [
        { provider: 'claude', source: 'builtin', models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet' }], efforts: [] },
        { provider: 'codex', source: 'builtin', models: [{ id: 'gpt-5.4', label: 'GPT-5.4' }], efforts: [] },
      ],
      presets: builtinPresets('en'),
    });
    expect(withGuides).toContain('tailored to the assigned model');

    const withoutGuides = buildPlannerPrompt('Build a dashboard', baseSettings, {
      available: ['goose'],
      catalog: [{ provider: 'goose', source: 'builtin', models: [{ id: 'custom-local-model', label: 'Local' }], efforts: [] }],
      presets: builtinPresets('en'),
    });
    expect(withoutGuides.toLowerCase()).not.toContain('guide');
  });
});

describe('Item 4: Lightweight on-demand clarification during team design, mid-conversation, and active project tasks', () => {
  it('validates pure designClarify invariants, planner clarify choice/schema, and briefing guidance', () => {
    expect(designClarifyAllowed({ isSchedule: false, unattended: false, noClarify: false, priorClarifyCount: 0 })).toBe(true);
    expect(designClarifyAllowed({ isSchedule: false, unattended: false, noClarify: false, priorClarifyCount: 1 })).toBe(true);
    expect(
      designClarifyAllowed({ isSchedule: false, unattended: false, noClarify: false, priorClarifyCount: MAX_DESIGN_CLARIFY_ROUNDS }),
    ).toBe(false);
    expect(designClarifyAllowed({ isSchedule: true, unattended: false, noClarify: false, priorClarifyCount: 0 })).toBe(false);
    expect(designClarifyAllowed({ isSchedule: false, unattended: true, noClarify: false, priorClarifyCount: 0 })).toBe(false);
    expect(designClarifyAllowed({ isSchedule: false, unattended: false, noClarify: true, priorClarifyCount: 0 })).toBe(false);

    expect(resumesWithAutoTeam({ clarifyDesign: true })).toBe(true);
    expect(resumesWithAutoTeam({})).toBe(false);
    expect(resumesWithAutoTeam(undefined)).toBe(false);
    expect(skipDesignClarifyAllowed({ hasClarifyPause: true, busy: false })).toBe(true);
    expect(skipDesignClarifyAllowed({ hasClarifyPause: true, busy: true })).toBe(false);
    expect(skipDesignClarifyAllowed({ hasClarifyPause: false, busy: false })).toBe(false);

    // Schema gates `"clarify"` strictly behind `allowClarify: true`.
    expect((PLAN_SCHEMA.properties as Record<string, { enum?: string[] }>).choice.enum).toEqual(['keep', 'template', 'adapted', 'custom']);
    expect((PLAN_CLARIFY_SCHEMA.properties as Record<string, { enum?: string[] }>).choice.enum).toContain('clarify');
    expect(planSchema(undefined, true)).toBe(PLAN_CLARIFY_SCHEMA);
    expect(planSchema(undefined, false)).toBe(PLAN_SCHEMA);

    const plannerCtx = {
      available: ['claude'] as Provider[],
      catalog: [{ provider: 'claude' as const, source: 'builtin' as const, models: [], efforts: [] }],
      presets: builtinPresets('en'),
    };
    const lead = { provider: 'claude' as const };
    const clarifyRes = decidePlanOrClarify(
      { choice: 'clarify', questions: '1. Target audience?\n2. Web or CLI?', reason: 'Need scope first.' },
      plannerCtx,
      lead,
      undefined,
      'edit',
      true,
    );
    expect(clarifyRes.source).toBe('clarify');
    expect(() =>
      decidePlanOrClarify(
        { choice: 'clarify', questions: '1. Target?', reason: 'Need scope.' },
        plannerCtx,
        lead,
        undefined,
        'edit',
        false,
      ),
    ).toThrow();
    expect(() =>
      decidePlanOrClarify({ choice: 'clarify', questions: '   ', reason: 'Empty' }, plannerCtx, lead, undefined, 'edit', true),
    ).toThrow();

    // Prompt guidance covers mid-conversation and active project task clarification.
    const briefing = buildBriefing(
      {
        id: 'c1',
        title: 'Chat',
        createdAt: 1,
        updatedAt: 1,
        agents: [{ id: 'a1', name: 'Builder', provider: 'claude', role: 'Build' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: '/tmp' },
        messages: [],
        agentState: {},
        worktrees: {},
      },
      { id: 'a1', name: 'Builder', provider: 'claude', role: 'Build' },
      { kind: 'shared' },
      { skills: [], generativeUi: true },
    );
    expect(briefing).toContain('mid-conversation');
    expect(briefing).toContain(ASK_TOKEN);
    expect(briefing).toContain('Needs attention');

    const projPrompt = taskContext({
      name: 'Alpha',
      goal: 'Ship v2',
      self: { id: 't1', title: 'API' },
      threads: [{ id: 't1', title: 'API' }],
      cards: [],
    });
    expect(projPrompt).toContain('Clarifying requirements mid-task');
    expect(projPrompt).toContain(ASK_TOKEN);
    expect(projPrompt).toContain('notifies the user');

    // `answer` is urgent in notifications & attention, never deferred by quiet hours.
    expect(NEEDS_KINDS).toContain('answer');
    expect(ATTENTION_KINDS).toContain('answer');
    expect(ATTENTION_KINDS).toContain('to-user');
    expect(needsOf({ asking: true, running: false })).toBe('answer');
    expect(quietHoursDefers('answer', { enabled: true, startHour: 0, endHour: 23 }, Date.now())).toBe(false);
  });

  describe('end-to-end Orchestrator + Store + Inbox + Attention + HTTP API flows', () => {
    const HOST = { Host: '127.0.0.1:8787' };
    const noPicker = { available: () => false, pick: async () => [] as string[] };
    const originalClaude = runners.claude;
    let observedRuns: { prompt: string; systemPrompt?: string; permission: string }[] = [];
    let claudeBehavior: 'clarify-then-team' | 'always-clarify' | 'member-ask' | 'project-task-ask' = 'clarify-then-team';
    let designCallCount = 0;

    const setup = () => {
      observedRuns = [];
      designCallCount = 0;
      const dir = join(root, `run-${Math.random().toString(36).slice(2)}`);
      mkdirSync(dir, { recursive: true });
      const dbFile = join(dir, 'relay.db');
      const db = openDatabase(dbFile);
      const store = new Store(db);
      const settings = new SettingsStore(db);
      settings.setLead({ provider: 'claude' });
      const hub = new Hub();
      const providers = new ProviderService(settings);
      runners.claude = {
        ...originalClaude,
        run: async (opts) => {
          observedRuns.push({ prompt: opts.prompt, systemPrompt: opts.systemPrompt, permission: opts.permission });
          let text = 'All done with the task.';
          const isDesign = opts.prompt.includes('"choice": "custom"');
          if (isDesign) {
            designCallCount++;
            const canClarify = opts.prompt.includes('"choice": "clarify"');
            if (
              (claudeBehavior === 'clarify-then-team' && designCallCount === 1 && canClarify) ||
              (claudeBehavior === 'always-clarify' && canClarify)
            ) {
              text = JSON.stringify({
                choice: 'clarify',
                reason: 'Clarifying scope first helps pick the right team.',
                questions: '1. Who are the users?\n2. Web or CLI?',
              });
            } else {
              text = JSON.stringify({
                choice: 'custom',
                name: 'Build team',
                description: 'Builds the requested feature',
                mode: 'roundtable',
                rounds: 1,
                maxHops: 4,
                agents: [{ name: 'Builder', provider: 'claude', role: 'Implement the requested feature.' }],
                reason: 'Team matched to clarified requirements.',
              });
            }
          } else if (claudeBehavior === 'member-ask') {
            claudeBehavior = 'clarify-then-team';
            text = `Before changing the schema, which database engine should we target?\n${ASK_TOKEN}`;
          } else if (claudeBehavior === 'project-task-ask') {
            claudeBehavior = 'clarify-then-team';
            text = `<task-message to="user">Please confirm whether legacy CSV exports must stay supported.</task-message>\n\nAlso which auth provider should we use?\n${ASK_TOKEN}`;
          }
          opts.onEvent({ type: 'text', text });
          return { sessionId: `sess-${observedRuns.length}`, costUsd: 0.01 };
        },
      };
      const orchestrator = new Orchestrator(store, hub, settings, {
        context: async () => ({
          available: ['claude'],
          accounts: { claude: [''] },
          catalog: [{ provider: 'claude', source: 'builtin', models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet' }], efforts: [] }],
          presets: builtinPresets('en'),
        }),
      });
      const inbox = new Inbox({
        list: () =>
          store.list(
            (id) => orchestrator.isRunning(id),
            (id) => orchestrator.isWaiting(id),
            (id) => orchestrator.isSorting(id),
          ),
        get: (id) => store.get(id),
        store,
      });
      inbox.check(); // baseline
      const taskUserAlerts: { convId: string; agent: string; text: string }[] = [];
      orchestrator.onTaskUserMessage = (ev) => {
        taskUserAlerts.push({ convId: ev.convId, agent: ev.agent, text: ev.text });
        inbox.recordTaskUserMessage(ev);
      };
      const app = createApp({
        auth: null,
        store,
        settings,
        hub,
        orchestrator,
        providers,
        folderPicker: noPicker,
      });
      const req = (path: string, method = 'GET', body?: unknown) =>
        app.request(path, {
          method,
          headers: { ...HOST, 'Content-Type': 'application/json', 'X-Relay-Lang': 'en' },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
      const close = async () => {
        await vi.waitFor(() => expect(orchestrator.busy()).toBe(0));
        orchestrator.stopAll();
        await vi.waitFor(() => expect(orchestrator.busy()).toBe(0));
        await new Promise((r) => setTimeout(r, 20));
        db.close();
      };
      return { db, dir, store, settings, orchestrator, inbox, taskUserAlerts, req, close };
    };

    beforeEach(() => {
      runners.claude = originalClaude;
      claudeBehavior = 'clarify-then-team';
    });

    afterAll(() => {
      runners.claude = originalClaude;
    });

    it('lets lead ask clarifying questions during Auto Team design, notifies + lists in Needs attention, and resumes into Auto Team on reply', async () => {
      const { dir, store, orchestrator, inbox, req, close } = setup();

      const createRes = await req('/api/conversations', 'POST', {
        firstMessage: 'Build an internal tool',
        agents: [],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir, autoTeam: true, autoConfirm: true },
      });
      expect(createRes.status).toBe(200);
      const conv = (await createRes.json()) as Conversation;

      await vi.waitFor(() => {
        const live = store.get(conv.id)!;
        expect(live.pause?.clarifyDesign).toBe(true);
        expect(orchestrator.isRunning(conv.id)).toBe(false);
      });

      const paused = store.get(conv.id)!;
      // No orphan planning card; lead member posted asking reply with asked=true.
      expect(paused.messages.some((m) => m.plan?.status === 'planning')).toBe(false);
      const leadMsg = paused.messages.find((m) => m.author.kind === 'agent' && m.author.agentId === LEAD_SKILL_AGENT_ID)!;
      expect(leadMsg.asked).toBe(true);
      expect(leadMsg.parts[0]).toEqual(expect.objectContaining({ type: 'text', text: expect.stringContaining('Who are the users?') }));
      expect(countTrailingDesignClarifies(paused.messages, LEAD_SKILL_AGENT_ID)).toBe(1);

      // Inbox records an unread 'answer' notification AND Attention digest lists it in Needs attention!
      inbox.touch();
      const recorded = inbox.check();
      expect(recorded.some((n) => n.conversationId === conv.id && n.kind === 'answer')).toBe(true);
      const attention = orchestrator.attentionDigest({ kind: 'all' });
      expect(attention.items.some((i) => i.kind === 'answer' && i.ref.conversationId === conv.id)).toBe(true);

      // User replies -> clears clarifyDesign pause, re-runs Auto Team with answer in context, assembles & runs Builder!
      const replyRes = await req(`/api/conversations/${conv.id}/messages`, 'POST', {
        text: 'Internal ops team, Web app.',
      });
      expect(replyRes.status).toBe(202);
      await vi.waitFor(() => {
        const live = store.get(conv.id)!;
        expect(live.pause).toBeUndefined();
        expect(live.agents.some((a) => a.name === 'Builder')).toBe(true);
        expect(live.messages.some((m) => m.author.kind === 'agent' && m.agentName === 'Builder' && m.status === 'done')).toBe(true);
      });
      expect(orchestrator.attentionDigest({ kind: 'all' }).items.some((i) => i.ref.conversationId === conv.id)).toBe(false);

      await close();
    });

    it('supports Skip & design team (POST /clarify/skip) and enforces MAX_DESIGN_CLARIFY_ROUNDS cap', async () => {
      const { dir, store, orchestrator, req, close } = setup();
      claudeBehavior = 'always-clarify';

      // 1) Skip & design team immediately forces `noClarify: true` and recovers original question.
      const createRes = await req('/api/conversations', 'POST', {
        firstMessage: 'Build a CLI deploy helper',
        agents: [],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir, autoTeam: true, autoConfirm: true },
      });
      const conv = (await createRes.json()) as Conversation;
      await vi.waitFor(() => {
        expect(store.get(conv.id)!.pause?.clarifyDesign).toBe(true);
        expect(orchestrator.isRunning(conv.id)).toBe(false);
      });

      const skipRes = await req(`/api/conversations/${conv.id}/clarify/skip`, 'POST', {});
      expect(skipRes.status).toBe(202);
      await vi.waitFor(() => {
        const live = store.get(conv.id)!;
        expect(live.pause).toBeUndefined();
        expect(live.agents.some((a) => a.name === 'Builder')).toBe(true);
        expect(live.messages.some((m) => m.author.kind === 'agent' && m.agentName === 'Builder' && m.status === 'done')).toBe(true);
      });
      // Second skip on non-clarify chat returns 400.
      const skipAgain = await req(`/api/conversations/${conv.id}/clarify/skip`, 'POST', {});
      expect(skipAgain.status).toBe(400);

      // 2) Cap test: even when lead always tries to clarify, round 3 disallows `"choice": "clarify"` and designs the team.
      const createRes2 = await req('/api/conversations', 'POST', {
        firstMessage: 'Vague request',
        agents: [],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir, autoTeam: true, autoConfirm: true },
      });
      const conv2 = (await createRes2.json()) as Conversation;
      await vi.waitFor(() => {
        expect(store.get(conv2.id)!.pause?.clarifyDesign).toBe(true);
        expect(orchestrator.isRunning(conv2.id)).toBe(false);
      });
      await req(`/api/conversations/${conv2.id}/messages`, 'POST', { text: 'Answer 1' });
      await vi.waitFor(() => {
        expect(countTrailingDesignClarifies(store.get(conv2.id)!.messages, LEAD_SKILL_AGENT_ID)).toBe(MAX_DESIGN_CLARIFY_ROUNDS);
        expect(orchestrator.isRunning(conv2.id)).toBe(false);
      });
      await req(`/api/conversations/${conv2.id}/messages`, 'POST', { text: 'Answer 2' });
      await vi.waitFor(() => {
        const live = store.get(conv2.id)!;
        expect(live.pause).toBeUndefined();
        expect(live.agents.some((a) => a.name === 'Builder')).toBe(true);
      });

      await close();
    });

    it('notifies and lists in Needs attention / For me to handle when a member clarifies mid-chat or during an active project task', async () => {
      const { dir, store, orchestrator, inbox, taskUserAlerts, req, close } = setup();

      // A) Mid-conversation member `[ASK_USER]`: notifies + appears in Needs attention.
      claudeBehavior = 'member-ask';
      const chatRes = await req('/api/conversations', 'POST', {
        firstMessage: 'Migrate our database schema',
        agents: [{ id: 'a1', name: 'Engineer', provider: 'claude', role: 'Backend engineer' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir, autoTeam: false },
      });
      const chat = (await chatRes.json()) as Conversation;
      await vi.waitFor(() => {
        expect(store.get(chat.id)!.pause).toBeTruthy();
        expect(orchestrator.isRunning(chat.id)).toBe(false);
      });
      inbox.touch();
      expect(inbox.check().some((n) => n.conversationId === chat.id && n.kind === 'answer')).toBe(true);
      expect(orchestrator.attentionDigest({ kind: 'all' }).items.some((i) => i.kind === 'answer' && i.ref.conversationId === chat.id)).toBe(
        true,
      );

      // B) Active Project Task emitting BOTH `<task-message to="user">` AND `[ASK_USER]`:
      // fires Inbox + Push callback (`onTaskUserMessage`) AND appears in BOTH Needs attention AND Project Board For me to handle!
      const grpRes = await req('/api/groups', 'POST', { name: 'Alpha Project' });
      const grp = (await grpRes.json()) as { id: string };
      await req(`/api/groups/${grp.id}/task`, 'PUT', { task: true, goal: 'Ship Alpha v2' });

      claudeBehavior = 'project-task-ask';
      const taskRes = await req('/api/conversations', 'POST', {
        firstMessage: 'Build export & auth module',
        groupId: grp.id,
        agents: [{ id: 'p1', name: 'TaskEng', provider: 'claude', role: 'Implement module' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir, autoTeam: false },
      });
      const taskConv = (await taskRes.json()) as Conversation;
      await vi.waitFor(() => {
        expect(store.get(taskConv.id)!.pause).toBeTruthy();
        expect(orchestrator.isRunning(taskConv.id)).toBe(false);
      });

      // `<task-message to="user">` fired `onTaskUserMessage` AND recorded Inbox notification.
      expect(taskUserAlerts.some((a) => a.convId === taskConv.id && a.text.includes('legacy CSV exports'))).toBe(true);
      inbox.touch();
      inbox.check();
      const notifs = store.notifications();
      expect(notifs.some((n) => n.conversationId === taskConv.id && n.kind === 'answer')).toBe(true);

      // Global & project Attention digest list BOTH `answer` (`[ASK_USER]`) and `to-user` (`<task-message to="user">`).
      const projAttention = orchestrator.attentionDigest({ kind: 'project', groupId: grp.id });
      expect(projAttention.items.some((i) => i.kind === 'answer' && i.ref.conversationId === taskConv.id)).toBe(true);
      expect(projAttention.items.some((i) => i.kind === 'to-user' && i.detail?.includes('legacy CSV exports'))).toBe(true);

      // Project board For me to handle (`pendingForUser`) includes the `<task-message to="user">`.
      const board = store.taskBoard(grp.id)!;
      expect(board.pendingForUser?.some((m) => m.text.includes('legacy CSV exports'))).toBe(true);

      await close();
    });

    it('handles Round-2 Skip Q0 recovery, branchPause(), and designClarify persistence across DB reload', async () => {
      const { db, dir, store, orchestrator, req, close } = setup();

      // 1) countTrailingDesignClarifies ignores unrelated lead-skill replies without `designClarify: true`.
      expect(
        countTrailingDesignClarifies(
          [
            { author: { kind: 'agent', agentId: LEAD_SKILL_AGENT_ID }, asked: true },
            { author: { kind: 'agent', agentId: LEAD_SKILL_AGENT_ID }, asked: true, designClarify: true },
          ],
          LEAD_SKILL_AGENT_ID,
        ),
      ).toBe(1);
      expect(taskUserMessageNotifies(true, true)).toBe(true);
      expect(taskUserMessageNotifies(true, false)).toBe(false);
      expect(taskUserMessageNotifies(false, true)).toBe(false);

      // 2) branchPause() distinguishes `designClarify` vs direct lead skill vs multi-skill lead reply.
      const baseConv = (messages: Conversation['messages']): Conversation => ({
        id: 'c-branch',
        title: 'Branch test',
        createdAt: 1,
        updatedAt: 1,
        agents: [{ id: 'a1', name: 'Builder', provider: 'claude', role: 'Build' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir, autoTeam: true },
        messages,
        agentState: {},
        worktrees: {},
      });
      const clarifyConv = baseConv([
        { id: 'u1', author: { kind: 'user' }, createdAt: 1, parts: [{ type: 'text', text: 'Build app' }], status: 'done' },
        {
          id: 'l1',
          author: { kind: 'agent', agentId: LEAD_SKILL_AGENT_ID },
          createdAt: 2,
          parts: [{ type: 'text', text: '1. Scope?' }],
          status: 'done',
          asked: true,
          designClarify: true,
          usageQuestionId: 'u1',
        },
      ]);
      expect(branchPause(clarifyConv, 1)?.clarifyDesign).toBe(true);

      const multiSkillConv = baseConv([
        {
          id: 'u1',
          author: { kind: 'user' },
          createdAt: 1,
          parts: [
            {
              type: 'text',
              text: 'Audit and fix',
              skills: [
                { name: 'harness-relay-doctor', source: 'builtin', provider: 'claude', agentId: LEAD_SKILL_AGENT_ID },
                { name: 'lint', source: 'cli', provider: 'claude', agentId: 'a1' },
              ],
            },
          ],
          status: 'done',
        },
        {
          id: 'l1',
          author: { kind: 'agent', agentId: LEAD_SKILL_AGENT_ID },
          createdAt: 2,
          parts: [{ type: 'text', text: 'Which env?' }],
          status: 'done',
          asked: true,
          usageQuestionId: 'u1',
        },
      ]);
      const multiPause = branchPause(multiSkillConv, 1);
      expect(multiPause?.clarifyDesign).toBeUndefined();
      expect(multiPause?.participants).toContain(LEAD_SKILL_AGENT_ID);
      expect(multiPause?.participants).toContain('a1');

      // 3) Round-2 clarification + Skip recovers BOTH Q0 and Answer 1, AND `designClarify` survives DB reload.
      claudeBehavior = 'always-clarify';
      const createRes = await req('/api/conversations', 'POST', {
        firstMessage: 'ORIGINAL_Q0_BUILD_BILLING_PIPELINE',
        agents: [],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir, autoTeam: true, autoConfirm: true },
      });
      const conv = (await createRes.json()) as Conversation;
      await vi.waitFor(() => {
        expect(store.get(conv.id)!.pause?.clarifyDesign).toBe(true);
        expect(orchestrator.isRunning(conv.id)).toBe(false);
      });
      // Re-open Store view from SQLite to confirm `designClarify: true` persisted in `messages.asked = 2`.
      const reloaded = new Store(db).get(conv.id)!;
      const persistedLead = reloaded.messages.find((m) => m.author.kind === 'agent' && m.author.agentId === LEAD_SKILL_AGENT_ID)!;
      expect(persistedLead.asked).toBe(true);
      expect(persistedLead.designClarify).toBe(true);

      await req(`/api/conversations/${conv.id}/messages`, 'POST', { text: 'ANSWER_1_STRIPE_WEBHOOKS' });
      await vi.waitFor(() => {
        expect(countTrailingDesignClarifies(store.get(conv.id)!.messages, LEAD_SKILL_AGENT_ID)).toBe(2);
        expect(orchestrator.isRunning(conv.id)).toBe(false);
      });
      const runsBeforeSkip = observedRuns.length;
      const skipRes = await req(`/api/conversations/${conv.id}/clarify/skip`, 'POST', {});
      expect(skipRes.status).toBe(202);
      await vi.waitFor(() => {
        const live = store.get(conv.id)!;
        expect(live.pause).toBeUndefined();
        expect(live.agents.some((a) => a.name === 'Builder')).toBe(true);
      });
      const skipDesignPrompt = observedRuns[runsBeforeSkip]!.prompt;
      expect(skipDesignPrompt).toContain('ORIGINAL_Q0_BUILD_BILLING_PIPELINE');
      expect(skipDesignPrompt).toContain('ANSWER_1_STRIPE_WEBHOOKS');

      await close();
    }, 15_000);

    it('supports manual-team multi-skill clarify, decisionModel() bypass on clarifyDesign, and foreground-held AlertWatcher flush', async () => {
      const { dir, store, settings, orchestrator, req, close } = setup();

      // 4) Manual-team (`autoTeam: false`) conversation paused on `clarifyDesign` (e.g. from `skillsDesign`)
      // still re-enters team design on Skip & Reply.
      claudeBehavior = 'clarify-then-team';
      const manualRes = await req('/api/conversations', 'POST', {
        title: 'Manual multi-skill',
        agents: [{ id: 'm1', name: 'Existing', provider: 'claude', role: 'Helper' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir, autoTeam: false },
      });
      const manualConv = (await manualRes.json()) as Conversation;
      const liveManual = store.get(manualConv.id)!;
      liveManual.messages.push(
        { id: 'mu1', author: { kind: 'user' }, createdAt: Date.now(), parts: [{ type: 'text', text: 'Run two skills' }], status: 'done' },
        {
          id: 'ml1',
          author: { kind: 'agent', agentId: LEAD_SKILL_AGENT_ID },
          createdAt: Date.now() + 1,
          parts: [{ type: 'text', text: 'Which target?' }],
          status: 'done',
          asked: true,
          designClarify: true,
        },
      );
      liveManual.pause = {
        mode: 'roundtable',
        askers: [LEAD_SKILL_AGENT_ID],
        rest: [],
        participants: [],
        round: 1,
        rounds: 1,
        clarifyDesign: true,
      };
      store.saveMeta(liveManual);
      const runsBeforeManualReply = observedRuns.length;
      const manualReply = await req(`/api/conversations/${manualConv.id}/messages`, 'POST', { text: 'Production target' });
      expect(manualReply.status).toBe(202);
      await vi.waitFor(() => {
        expect(observedRuns.length).toBeGreaterThan(runsBeforeManualReply);
        expect(observedRuns[runsBeforeManualReply]!.prompt).toContain('"choice": "custom"');
        const live = store.get(manualConv.id)!;
        expect(live.messages.some((m) => m.plan?.status === 'ready') || live.pause?.clarifyDesign === true).toBe(true);
        expect(orchestrator.isRunning(manualConv.id)).toBe(false);
      });

      // 5) AlertWatcher.announceTaskUserMessage() flushes foreground-held push when browser leaves foreground
      // even for a non-blocking `<task-message to="user">` (where `needsOf(conv)` is undefined).
      const sentPushes: { title: string; body: string }[] = [];
      let nowMs = 1_000_000;
      const watcher = new AlertWatcher({
        list: () => [{ id: 't-nonblock', title: 'Task A', running: false, asking: false } as never],
        get: () => undefined,
        push: {
          hasSubscriptions: () => true,
          subscriptions: () => [
            {
              endpoint: 'https://push.example/1',
              sessionId: 'sess-tab',
              lang: 'en',
              prefs: { done: true, needs: true, error: true, sound: true },
            } as never,
          ],
          push: async (_sub: unknown, payload: { title: string; body: string }) => {
            sentPushes.push(payload);
            return true;
          },
        } as never,
        now: () => nowMs,
      });
      watcher.seen('sess-tab', 'tab-1', true);
      await watcher.announceTaskUserMessage({
        groupId: 'g1',
        groupName: 'Alpha',
        convId: 't-nonblock',
        convTitle: 'Task A',
        agent: 'TaskEng',
        text: 'Please confirm API key scope.',
      });
      expect(sentPushes).toHaveLength(0); // held while tab is in front
      nowMs += 1000;
      watcher.seen('sess-tab', 'tab-1', false); // tab leaves foreground before polling
      await watcher.check();
      expect(sentPushes).toHaveLength(1);
      expect(sentPushes[0]!.body).toContain('Please confirm API key scope.');

      // 6) With `settings.decisionModel()` configured, replying to a `clarifyDesign` pause (both teamless
      // and existing-team chats) bypasses `decideFirstQuestionSolo` / `decideKeepTeam` and runs Auto Team design.
      let decisionHits = 0;
      const origFetch = globalThis.fetch;
      const decisionSpy = vi.spyOn(settings, 'decisionModel').mockReturnValue({
        backend: 'systemone',
        url: 'http://127.0.0.1:1',
        minConfidence: 0.5,
      });
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        if (String(input).includes('/v1/systemone')) {
          decisionHits++;
          return new Response(
            JSON.stringify({
              answers: {
                route: { value: 'lead_alone', confidence: 0.99, abstain: false },
                keep: { value: 'keep', confidence: 0.99, abstain: false },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return origFetch(input, init);
      });
      try {
        claudeBehavior = 'clarify-then-team';
        for (const withExistingAgent of [false, true]) {
          const cRes = await req('/api/conversations', 'POST', {
            title: withExistingAgent ? 'DecModel existing' : 'DecModel empty',
            agents: withExistingAgent ? [{ id: 'old1', name: 'OldAgent', provider: 'claude', role: 'Old' }] : [],
            settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir, autoTeam: true, autoConfirm: true },
          });
          const decConv = (await cRes.json()) as Conversation;
          const liveDec = store.get(decConv.id)!;
          liveDec.messages.push(
            {
              id: `du-${withExistingAgent}`,
              author: { kind: 'user' },
              createdAt: Date.now(),
              parts: [{ type: 'text', text: 'Build app' }],
              status: 'done',
            },
            {
              id: `dl-${withExistingAgent}`,
              author: { kind: 'agent', agentId: LEAD_SKILL_AGENT_ID },
              createdAt: Date.now() + 1,
              parts: [{ type: 'text', text: '1. Web or CLI?' }],
              status: 'done',
              asked: true,
              designClarify: true,
            },
          );
          liveDec.pause = {
            mode: 'roundtable',
            askers: [LEAD_SKILL_AGENT_ID],
            rest: [],
            participants: [],
            round: 1,
            rounds: 1,
            clarifyDesign: true,
          };
          store.saveMeta(liveDec);
          const before = observedRuns.length;
          const decReply = await req(`/api/conversations/${decConv.id}/messages`, 'POST', { text: 'Web app.' });
          expect(decReply.status).toBe(202);
          await vi.waitFor(() => {
            expect(observedRuns.length).toBeGreaterThan(before);
            expect(observedRuns[before]!.prompt).toContain('"choice": "custom"');
            const live = store.get(decConv.id)!;
            expect(live.messages.some((m) => m.agentName === 'Builder' && m.status === 'done')).toBe(true);
            expect(orchestrator.isRunning(decConv.id)).toBe(false);
          });
        }
        expect(decisionHits).toBe(0);
      } finally {
        decisionSpy.mockRestore();
        fetchSpy.mockRestore();
      }

      await close();
    }, 15_000);
  });
});
