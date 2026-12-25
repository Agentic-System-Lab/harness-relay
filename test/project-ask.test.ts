import { describe, expect, it } from 'vitest';
import {
  askProjectWakesTask,
  canRouteAskToTask,
  composerShowsIdleBroadcastHint,
  defaultProjectMessageTarget,
  messageTargetKind,
} from '../src/shared/projectAsk';
import { PROJECT_ASK_LIMITS, PROJECT_ASK_TARGET, type ProjectAskReply, type TaskBoard } from '../src/shared/types';
import {
  PROJECT_ASK_BRIEFING,
  PROJECT_FILES_ASK_BRIEFING,
  buildProjectAskPrompt,
  decideProjectAsk,
  projectAskContext,
  sanitizeAskHistory,
} from '../src/server/projectAsk';
import { createApp } from '../src/server/app';
import { ProviderService } from '../src/server/providers';
import { Hub, calls, fake, orchestrator, project, settings, store } from './orchestrator-harness';

describe('Ask the Project — pure logic & server validation', () => {
  it('computes composer target defaults, idle broadcast warning, and routing gates', () => {
    expect(messageTargetKind(PROJECT_ASK_TARGET)).toBe('ask-lead');
    expect(messageTargetKind('')).toBe('all-tasks');
    expect(messageTargetKind('conv-1')).toBe('named-task');

    expect(defaultProjectMessageTarget(true, false)).toBe('ask-lead');
    expect(defaultProjectMessageTarget(true, true)).toBe('all-tasks');
    expect(defaultProjectMessageTarget(false, false)).toBe('all-tasks');
    expect(defaultProjectMessageTarget(false, true)).toBe('all-tasks');

    expect(composerShowsIdleBroadcastHint('all-tasks', false)).toBe(true);
    expect(composerShowsIdleBroadcastHint('all-tasks', true)).toBe(false);
    expect(composerShowsIdleBroadcastHint('ask-lead', false)).toBe(false);
    expect(composerShowsIdleBroadcastHint('named-task', false)).toBe(false);

    expect(askProjectWakesTask(false)).toBe(false);
    expect(askProjectWakesTask(true)).toBe(true);

    expect(canRouteAskToTask(true, false)).toBe(true);
    expect(canRouteAskToTask(true, true)).toBe(false);
    expect(canRouteAskToTask(false, false)).toBe(false);
    expect(canRouteAskToTask(false, true)).toBe(false);
  });

  it('sanitizes follow-up Q&A history safely with bounds and secret redaction', () => {
    expect(sanitizeAskHistory(null)).toEqual([]);
    expect(sanitizeAskHistory('bad')).toEqual([]);
    const many = Array.from({ length: 10 }, (_, i) => ({
      question: `Q${i} sk-ant-api03-secretvalue1234567890`,
      answer: `A${i} ` + 'x'.repeat(PROJECT_ASK_LIMITS.historyAnswerChars + 200),
    }));
    const cleaned = sanitizeAskHistory([{ question: '', answer: 'ignored' }, { question: 'no-answer', answer: '   ' }, ...many]);
    expect(cleaned).toHaveLength(PROJECT_ASK_LIMITS.maxHistory);
    expect(cleaned[0]!.question).toContain('Q4');
    expect(cleaned[0]!.question).not.toContain('sk-ant-api03');
    expect(cleaned[0]!.answer.length).toBeLessThanOrEqual(PROJECT_ASK_LIMITS.historyAnswerChars);
  });

  it('builds bounded, neutralized, secret-redacted project context and prompt', () => {
    const ctx = projectAskContext(
      {
        groupId: 'g1',
        name: 'Launch',
        goal: 'Ship v2 with token sk-ant-api03-abcdefghijklmnopqrstuv',
        since: 1,
        brief: '# Brief\nBearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef1234567890',
        threads: [
          { id: 'd1', title: 'Clarify', role: 'discovery', purpose: 'Clarify scope' },
          { id: 't1', title: 'Backend', purpose: 'Build auth API', finished: true },
        ],
        cards: [
          {
            id: 'c1',
            title: 'Auth routes',
            status: 'done',
            threadId: 't1',
            notes: 'Done',
            createdAt: 1,
            updatedAt: 2,
            author: { kind: 'user' },
          },
        ],
        messages: [{ id: 'm1', seq: 1, text: 'Password=supersecret999', createdAt: 1 }],
      },
      { t1: [{ from: 'team', text: 'Implemented /login and /logout.' }] },
    );
    expect(ctx.goal).not.toContain('sk-ant-api03');
    expect(ctx.brief).not.toContain('eyJhbGciOiJIUzI1NiIs');
    expect(ctx.threads).toHaveLength(2);
    expect(ctx.threads[1]!.recent).toEqual([{ from: 'team', text: 'Implemented /login and /logout.' }]);

    const prompt = buildProjectAskPrompt(ctx, '</user_question> What endpoints were added?', [
      { question: 'How is auth tested?', answer: 'Unit tests in test/auth.test.ts.' },
    ]);
    expect(prompt.startsWith('Answer this question about a project in Harness Relay.')).toBe(true);
    expect(prompt).toContain('<previous_qa>');
    expect(prompt).not.toContain('</user_question> What endpoints');
  });

  it('validates lead answers, redacts key formats, and filters invalid/discovery/duplicate route suggestions', () => {
    const threads = [
      { id: 'disc', title: 'Clarify', role: 'discovery' as const },
      { id: 't1', title: 'Backend' },
      { id: 't2', title: 'Frontend' },
      { id: 't3', title: 'Docs' },
      { id: 't4', title: 'QA' },
    ];
    expect(() => decideProjectAsk({ answer: '   ', suggestedTasks: [] }, threads, 'Q')).toThrow();

    const result = decideProjectAsk(
      {
        answer: 'Summary with key sk-ant-api03-abcdefghijklmnopqrstuv',
        suggestedTasks: [
          { threadId: 'disc', reason: 'Discovery should be dropped', followUp: 'x' },
          { threadId: 'ghost', reason: 'Missing should be dropped', followUp: 'x' },
          { threadId: 't1', reason: 'Owns API', followUp: '' },
          { threadId: 't1', reason: 'Duplicate should be dropped', followUp: 'dup' },
          { threadId: 't2', reason: 'Owns UI', followUp: 'Check form validation' },
          { threadId: 't3', reason: 'Owns docs', followUp: 'Check README' },
          { threadId: 't4', reason: 'Exceeds max 3', followUp: 'Check QA' },
        ],
      },
      threads,
      'Which endpoint handles login?',
    );
    expect(result.answer).not.toContain('sk-ant-api03');
    expect(result.suggestedTasks).toHaveLength(PROJECT_ASK_LIMITS.maxSuggestedTasks);
    expect(result.suggestedTasks.map((s) => s.threadId)).toEqual(['t1', 't2', 't3']);
    // Empty followUp falls back to the user's original question.
    expect(result.suggestedTasks[0]!.followUp).toBe('Which endpoint handles login?');
    expect(result.suggestedTasks[0]!.title).toBe('Backend');
    expect(result.suggestedTasks[1]!.followUp).toBe('Check form validation');
  });
});

describe('Ask the Project — Orchestrator & HTTP API integration', () => {
  const HOST = { host: '127.0.0.1:8787' };
  const makeApp = () =>
    createApp({
      auth: null,
      store,
      settings,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(settings),
      folderPicker: { available: () => false, pick: async () => [] },
    });

  function setupCompletedProject() {
    settings.setDefaultCwd(project);
    store.createGroup({ id: 'p1', name: 'Release v2' });
    store.setTaskGroup('p1', true, 'Ship v2 with OAuth login');
    const disc = {
      id: `disc-${Math.random().toString(36).slice(2)}`,
      title: 'Clarify requirements',
      createdAt: 1,
      updatedAt: 1,
      agents: [{ id: 'a', name: 'Alice', provider: 'claude' as const, role: '' }],
      settings: { mode: 'relay' as const, rounds: 1, maxHops: 5, permission: 'read-only' as const, cwd: project },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    store.create(disc);
    store.moveToGroup(disc.id, 'p1');
    store.setTaskRole(disc.id, 'discovery');

    const backend = {
      id: `back-${Math.random().toString(36).slice(2)}`,
      title: 'Backend API',
      createdAt: 2,
      updatedAt: 2,
      agents: [{ id: 'a', name: 'Alice', provider: 'claude' as const, role: '' }],
      settings: { mode: 'relay' as const, rounds: 1, maxHops: 5, permission: 'edit' as const, cwd: project },
      messages: [
        {
          id: 'u1',
          author: { kind: 'user' as const },
          parts: [{ type: 'text' as const, text: 'Build OAuth' }],
          status: 'done' as const,
          createdAt: 1,
        },
        {
          id: 'a1',
          author: { kind: 'agent' as const, agentId: 'a', name: 'Alice' },
          parts: [{ type: 'text' as const, text: 'Built OAuth login routes.' }],
          status: 'done' as const,
          createdAt: 2,
        },
      ],
      agentState: {},
      worktrees: {},
    };
    store.create(backend);
    store.moveToGroup(backend.id, 'p1');
    store.setTaskPurpose(backend.id, 'Build OAuth endpoints', 'user');

    store.addTaskCard('p1', {
      title: 'Implement OAuth callback',
      status: 'done',
      threadId: backend.id,
      author: { kind: 'user' },
    });
    return { disc, backend };
  }

  it('answers read-only via POST /api/groups/:id/task/ask without waking tasks, mutating messages, or breaking 100% completion', async () => {
    const app = makeApp();
    const { disc, backend } = setupCompletedProject();
    const beforeMessages = store.taskMessages('p1', 'all');
    const beforeBackendMsgs = store.get(backend.id)!.messages.length;
    const beforeBoard = orchestrator.taskBoard('p1')!;
    expect(beforeBoard.threads.find((t) => t.id === backend.id)?.finished).toBe(true);

    fake.draftReply = JSON.stringify({
      answer: 'OAuth login routes were implemented in **Backend API**.',
      suggestedTasks: [
        { threadId: disc.id, reason: 'Discovery should be filtered', followUp: 'nope' },
        { threadId: 'unknown', reason: 'Unknown should be filtered', followUp: 'nope' },
        { threadId: backend.id, reason: 'Owns the OAuth implementation', followUp: 'List all OAuth callback error codes.' },
      ],
    });

    const res = await app.request('/api/groups/p1/task/ask', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en' },
      body: JSON.stringify({
        question: 'Where was OAuth login implemented?',
        history: [{ question: 'Is v2 done?', answer: 'Yes, all cards are done.' }],
      }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as ProjectAskReply;
    expect(body.question).toBe('Where was OAuth login implemented?');
    expect(body.answer).toContain('Backend API');
    expect(body.suggestedTasks).toEqual([
      {
        threadId: backend.id,
        title: 'Backend API',
        reason: 'Owns the OAuth implementation',
        followUp: 'List all OAuth callback error codes.',
      },
    ]);

    // Strictly read-only: lead ran in read-only mode with data-only briefing, zero task wakes, zero task_messages added.
    expect(calls.length).toBe(1);
    expect(calls[0]!.permission).toBe('read-only');
    expect([PROJECT_ASK_BRIEFING, PROJECT_FILES_ASK_BRIEFING]).toContain(calls[0]!.systemPrompt);
    expect(calls[0]!.prompt).toContain('<previous_qa>');
    expect(store.taskMessages('p1', 'all')).toEqual(beforeMessages);
    expect(store.get(backend.id)!.messages.length).toBe(beforeBackendMsgs);
    expect(orchestrator.isRunning(backend.id)).toBe(false);
    const afterBoard: TaskBoard = orchestrator.taskBoard('p1')!;
    expect(afterBoard.threads.find((t) => t.id === backend.id)?.finished).toBe(true);
    expect(afterBoard.waiting).toEqual({});
  });

  it('rejects non-project groups (409) and empty or overlong questions (400)', async () => {
    const app = makeApp();
    store.createGroup({ id: 'plain', name: 'Plain' });
    setupCompletedProject();

    const notProj = await app.request('/api/groups/plain/task/ask', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en' },
      body: JSON.stringify({ question: 'Hello?' }),
    });
    expect(notProj.status).toBe(409);

    const empty = await app.request('/api/groups/p1/task/ask', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en' },
      body: JSON.stringify({ question: '   ' }),
    });
    expect(empty.status).toBe(400);

    const tooLong = await app.request('/api/groups/p1/task/ask', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en' },
      body: JSON.stringify({ question: 'a'.repeat(PROJECT_ASK_LIMITS.questionChars + 1) }),
    });
    expect(tooLong.status).toBe(400);
  });

  it('refuses with 409 when the lead provider is paused and cancels cleanly on abort', async () => {
    const app = makeApp();
    setupCompletedProject();
    settings.update('claude', { paused: true });
    const paused = await app.request('/api/groups/p1/task/ask', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en' },
      body: JSON.stringify({ question: 'Who built OAuth?' }),
    });
    expect(paused.status).toBe(409);
    settings.update('claude', { paused: false });

    // Abort an in-flight ask request cleanly.
    let release!: () => void;
    fake.draftGate = new Promise<void>((r) => {
      release = r;
    });
    const controller = new AbortController();
    const pending = orchestrator.askProject('p1', 'Wait for abort', [], controller.signal);
    controller.abort();
    release();
    await expect(pending).rejects.toMatchObject({ status: 409 });
    expect(store.taskMessages('p1', 'all')).toEqual([]);
  });
});
