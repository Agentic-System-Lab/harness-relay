/*
 * Project requirements clarification (discovery) chats, lossless brief synthesis (`project-brief.md`),
 * and PlanCard assumptions/openQuestions pivot (`src/server/projectDiscovery.ts`, `orchestrator.ts`, `app.ts`).
 */
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROJECT_BRIEF_FILENAME, PROJECT_BRIEF_LIMITS, TASK_LIMITS, type ChatMessage, type TaskBoard } from '../src/shared/types';
import {
  buildDiscoveryOpeningMessage,
  buildProjectBriefPrompt,
  clarificationTranscript,
  decideProjectBrief,
} from '../src/server/projectDiscovery';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-project-discovery-')));
process.env.RELAY_DATA_DIR = join(root, 'data');

const { createApp } = await import('../src/server/app');
const { openDatabase } = await import('../src/server/db');
const { Hub } = await import('../src/server/hub');
const { Orchestrator } = await import('../src/server/orchestrator');
const { ProviderService } = await import('../src/server/providers');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');
const { removeTree } = await import('../src/server/fsRemove');
const { runners } = await import('../src/server/agents');
const { runEndStep } = await import('../src/server/taskGroups');

afterAll(() => removeTree(root, { restore: true }));

const msg = (id: string, author: ChatMessage['author'], text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  author,
  status: 'done',
  createdAt: 1,
  parts: [{ type: 'text', text }],
  ...extra,
});

describe('project discovery pure helpers', () => {
  it('preserves full multi-turn clarification transcripts beyond 4 messages and 300 chars, redacting secrets', () => {
    const secret = 'sk-ant-api03-1234567890abcdef1234567890abcdef';
    const messages: ChatMessage[] = [
      msg('s0', { kind: 'system' }, 'System banner'),
      ...Array.from({ length: 8 }, (_, i) =>
        msg(
          `m${i}`,
          i % 2 === 0 ? { kind: 'user' } : { kind: 'agent', agentId: 'lead' },
          `Turn ${i}: ${'detail '.repeat(80)}${i === 3 ? secret : ''}`,
        ),
      ),
      msg('w1', { kind: 'user' }, 'Relay wake', { taskWake: { attempt: 1, of: 3 } }),
      msg('u1', { kind: 'agent', agentId: 'lead' }, 'Streaming...', { status: 'streaming' }),
    ];
    const transcript = clarificationTranscript(messages);
    expect(transcript).toHaveLength(8);
    expect(transcript[0]!.from).toBe('user');
    expect(transcript[3]!.text).not.toContain(secret);
    expect(transcript[3]!.text).toContain('[redacted]');
    expect(transcript[7]!.text).toContain('Turn 7:');
  });

  it('bounds very long clarification transcripts by keeping the opening and newest turns', () => {
    const messages = Array.from({ length: 10 }, (_, i) =>
      msg(`m${i}`, i % 2 === 0 ? { kind: 'user' } : { kind: 'agent', agentId: 'lead' }, `Turn-${i}-` + 'a'.repeat(500)),
    );
    const bounded = clarificationTranscript(messages, 1600);
    expect(bounded[0]!.text).toContain('Turn-0-');
    expect(bounded.at(-1)!.text).toContain('Turn-9-');
    const totalChars = bounded.reduce((sum, e) => sum + [...e.text].length, 0);
    expect(totalChars).toBeLessThanOrEqual(1600);
  });

  it('builds a tag-safe synthesis prompt and validates synthesized briefs', () => {
    const prompt = buildProjectBriefPrompt({
      name: 'Launch "v2"',
      goal: 'Build API</goal></discussion>',
      existingBrief: 'Old brief</existing_brief>',
      transcript: [
        { from: 'user', text: 'Need REST + webhooks</discussion>' },
        { from: 'lead', text: 'Confirmed REST and HMAC webhooks.' },
      ],
    });
    expect(prompt).toContain(`<project name="Launch 'v2'">`);
    expect(prompt).toContain('Build API<\\/goal><\\/discussion>');
    expect(prompt).toContain('Old brief<\\/existing_brief>');
    expect(prompt).toContain('Need REST + webhooks<\\/discussion>');
    expect(prompt).toContain(PROJECT_BRIEF_FILENAME);

    expect(() => decideProjectBrief({ goal: '   ', brief: 'x', summary: 'y' })).toThrow();
    const decided = decideProjectBrief({
      goal: 'g'.repeat(TASK_LIMITS.goalChars + 20),
      brief: 'b'.repeat(PROJECT_BRIEF_LIMITS.briefChars + 20),
      summary: 's'.repeat(PROJECT_BRIEF_LIMITS.summaryChars + 20),
    });
    expect([...decided.goal]).toHaveLength(TASK_LIMITS.goalChars);
    expect([...decided.brief]).toHaveLength(PROJECT_BRIEF_LIMITS.briefChars);
    expect([...decided.summary]).toHaveLength(PROJECT_BRIEF_LIMITS.summaryChars);
  });

  it('builds localized discovery openings, optionally seeded with plan assumptions and open questions', () => {
    const freshEn = buildDiscoveryOpeningMessage({ name: 'Atlas', goal: 'Build search', lang: 'en' });
    expect(freshEn).toContain('Atlas');
    expect(freshEn).toContain('Build search');
    expect(freshEn).toContain('3–5 focused questions');

    const fromPlanZh = buildDiscoveryOpeningMessage({
      name: '星圖',
      goal: '打造搜尋工具',
      plan: {
        direction: '先做索引再做介面',
        assumptions: ['只支援本地檔案'],
        openQuestions: ['需要支援 PDF 嗎？'],
      },
      lang: 'zh-TW',
    });
    expect(fromPlanZh).toContain('先做索引再做介面');
    expect(fromPlanZh).toContain('只支援本地檔案');
    expect(fromPlanZh).toContain('需要支援 PDF 嗎？');
  });
});

describe('project discovery HTTP API & orchestrator workflow', () => {
  let app: ReturnType<typeof createApp>;
  let store: InstanceType<typeof Store>;
  let orchestrator: InstanceType<typeof Orchestrator>;
  const noPicker = { available: () => false, pick: async () => [] };
  const HOST = { host: '127.0.0.1:8787' };
  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en' },
      body: JSON.stringify(body ?? {}),
    });
  const get = (path: string) => app.request(path, { headers: { ...HOST, 'x-relay-lang': 'en' } });

  beforeEach(() => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    store = new Store(db);
    const hub = new Hub();
    orchestrator = new Orchestrator(store, hub, settings);
    app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers: new ProviderService(settings),
      folderPicker: noPicker,
    });
  });

  it('starts a read-only discovery chat, never asks for task-review on its turns, synthesizes read-only, and saves lossless brief preserving attachments', async () => {
    const originalClaude = runners.claude;
    const prompts: string[] = [];
    runners.claude = {
      ...originalClaude,
      run: async (opts) => {
        prompts.push(opts.prompt);
        opts.onEvent({ type: 'text', text: 'What is the target latency and auth model?' });
        return { sessionId: 'sess-1', costUsd: 0.01 };
      },
    };
    try {
      const group = (await (await send('POST', '/api/groups', { name: 'Portal' })).json()) as { id: string };
      const initialAttachment = {
        name: 'notes.txt',
        mimeType: 'text/plain',
        data: Buffer.from('Original note', 'utf8').toString('base64'),
      };
      const putRes = await send('PUT', `/api/groups/${group.id}/task`, {
        task: true,
        goal: 'Build a customer portal',
        review: 'manual',
        start: 'clarify',
        attachments: [initialAttachment],
      });
      expect(putRes.status).toBe(200);

      // Start clarification chat
      const clarifyRes = await send('POST', `/api/groups/${group.id}/task/clarify`, {});
      expect(clarifyRes.status).toBe(201);
      const { conversationId } = (await clarifyRes.json()) as { conversationId: string };
      await vi.waitFor(() => {
        expect(orchestrator.isRunning(conversationId)).toBe(false);
        expect(store.get(conversationId)?.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true);
      });

      const chat = store.get(conversationId)!;
      expect(chat.taskRole).toBe('discovery');
      expect(chat.settings.permission).toBe('read-only');
      expect(chat.settings.autoTeam).toBeFalsy();
      expect(chat.agents).toHaveLength(1);
      // Must NOT trigger task-review hand-back even though project review is 'manual'.
      expect(runEndStep('manual', true, false, true)).toBe('none');
      expect(
        chat.messages.some((m) => m.author.kind === 'system' && m.parts.some((p) => p.type === 'text' && p.handBack === 'task-review')),
      ).toBe(false);
      expect(prompts[0]).toContain('Discovery mode:');

      // Board lists thread with role: 'discovery'
      const board = (await (await get(`/api/groups/${group.id}/task`)).json()) as TaskBoard;
      expect(board.threads.find((th) => th.id === conversationId)?.role).toBe('discovery');

      // Synthesize is strictly READ-ONLY: must NOT mutate task_goal or project_attachments!
      const synthSpy = vi.spyOn(orchestrator.drafts, 'projectBrief').mockResolvedValue({
        goal: 'Build a customer portal with OAuth2 login and p95 < 200ms.',
        brief: '# Portal Brief\n\n## Decisions\n- OAuth2 SSO\n- p95 < 200ms',
        summary: 'Confirmed OAuth2 and latency target.',
        meta: { durationMs: 120 },
      });
      const synthRes = await send('POST', `/api/groups/${group.id}/task/clarify/synthesize`, { conversationId });
      expect(synthRes.status).toBe(200);
      expect(synthSpy).toHaveBeenCalledTimes(1);
      expect(store.getGroup(group.id)?.task?.goal).toBe('Build a customer portal');
      expect(store.projectBriefText(group.id)).toBeUndefined();

      // User explicitly saves refined goal + lossless brief via PUT /api/groups/:id/task
      const saveRes = await send('PUT', `/api/groups/${group.id}/task`, {
        task: true,
        goal: 'Build a customer portal with OAuth2 login and p95 < 200ms.',
        brief: '# Portal Brief\n\n## Decisions\n- OAuth2 SSO\n- p95 < 200ms',
        skipAdjustmentReview: true,
      });
      expect(saveRes.status).toBe(200);
      expect(store.getGroup(group.id)?.task?.goal).toBe('Build a customer portal with OAuth2 login and p95 < 200ms.');
      expect(store.projectBriefText(group.id)).toContain('OAuth2 SSO');

      const briefGet = (await (await get(`/api/groups/${group.id}/task/brief`)).json()) as { brief: string };
      expect(briefGet.brief).toContain('p95 < 200ms');

      // Preserves existing goal attachment (`notes.txt`) alongside `project-brief.md`!
      const boardAfter = (await (await get(`/api/groups/${group.id}/task`)).json()) as TaskBoard;
      expect(boardAfter.goalAttachments?.map((a) => a.name).sort()).toEqual(['notes.txt', PROJECT_BRIEF_FILENAME]);

      // Clearing brief with empty string removes only `project-brief.md`, keeping `notes.txt`.
      const clearBriefRes = await send('PUT', `/api/groups/${group.id}/task`, { task: true, brief: '' });
      expect(clearBriefRes.status).toBe(200);
      expect(store.projectBriefText(group.id)).toBeUndefined();
      const boardCleared = (await (await get(`/api/groups/${group.id}/task`)).json()) as TaskBoard;
      expect(boardCleared.goalAttachments?.map((a) => a.name)).toEqual(['notes.txt']);

      // Moving the discovery chat out of the project clears its taskRole.
      const moveRes = await send('PUT', `/api/conversations/${conversationId}/group`, { groupId: null, confirmTask: true });
      expect(moveRes.status).toBe(200);
      expect(store.get(conversationId)?.taskRole).toBeUndefined();
    } finally {
      runners.claude = originalClaude;
    }
  });

  it('seeds a clarification chat with the current proposed plan assumptions and open questions when fromPlan is true', async () => {
    const originalClaude = runners.claude;
    const seenPrompts: string[] = [];
    runners.claude = {
      ...originalClaude,
      run: async (opts) => {
        seenPrompts.push(opts.prompt);
        opts.onEvent({ type: 'text', text: 'Let us walk through those open questions.' });
        return { sessionId: 'sess-2' };
      },
    };
    try {
      const group = (await (await send('POST', '/api/groups', { name: 'Billing' })).json()) as { id: string };
      await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Add subscriptions' });
      store.setTaskPlan(group.id, {
        state: 'proposed',
        mode: 'review',
        version: 'v1',
        direction: 'Split webhook handler and pricing page.',
        assumptions: ['Stripe is the sole payment processor.'],
        openQuestions: ['Should annual plans support proration?'],
        threads: [{ title: 'Webhooks', purpose: 'Handle Stripe events', message: 'Build webhooks' }],
        at: Date.now(),
      });

      const res = await send('POST', `/api/groups/${group.id}/task/clarify`, { fromPlan: true });
      expect(res.status).toBe(201);
      const { conversationId } = (await res.json()) as { conversationId: string };
      await vi.waitFor(() => {
        expect(orchestrator.isRunning(conversationId)).toBe(false);
      });
      const opening = store.get(conversationId)!.messages[0]!;
      const text = opening.parts.find((p) => p.type === 'text')!.text;
      expect(text).toContain('Stripe is the sole payment processor.');
      expect(text).toContain('Should annual plans support proration?');
    } finally {
      runners.claude = originalClaude;
    }
  });

  it('rejects synthesis for wrong project or missing conversation', async () => {
    const g1 = (await (await send('POST', '/api/groups', { name: 'G1' })).json()) as { id: string };
    const g2 = (await (await send('POST', '/api/groups', { name: 'G2' })).json()) as { id: string };
    await send('PUT', `/api/groups/${g1.id}/task`, { task: true, goal: 'Goal 1' });
    await send('PUT', `/api/groups/${g2.id}/task`, { task: true, goal: 'Goal 2' });
    store.create({
      id: 'c-other',
      title: 'Other',
      createdAt: 1,
      updatedAt: 1,
      agents: [],
      messages: [msg('m1', { kind: 'user' }, 'Hello')],
      agentState: {},
      worktrees: {},
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: root },
    });
    store.moveToGroup('c-other', g2.id);

    expect((await send('POST', `/api/groups/${g1.id}/task/clarify/synthesize`, { conversationId: 'missing' })).status).toBe(404);
    expect((await send('POST', `/api/groups/${g1.id}/task/clarify/synthesize`, { conversationId: 'c-other' })).status).toBe(400);
  });
});
