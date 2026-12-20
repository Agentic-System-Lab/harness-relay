/*
 * A project's task review (`TaskReview`): with `manual`, a task done for now is handed back to the user for their
 * review (`task-review`), its messages to the other tasks held and the tasks that depend on it waiting, until the user
 * approves it; with `auto` (and in a project made before the choice), the tasks that depend on one start once it is
 * done. Lead-planned chats wait for the tasks they depend on in both (`task_openings`).
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
// The harness first: it sets the data folder (where team worktrees go) before any server module reads it.
import { agentMessages, calls, conversation, fake, finish, orchestrator, project, settings, store, textOf } from './orchestrator-harness';
import { describe, expect, it, vi } from 'vitest';
import { handBackOf, handBackReason, handedBack } from '../src/shared/handBack';
import { AlertTracker, alertDetail } from '../src/shared/notify';
import { alertPayload } from '../src/server/alerts';
import { t, withLang } from '../src/server/i18n';
import { STOP_HELD, TASK_LIMITS, type ChatMessage, type Conversation, type TaskReview } from '../src/shared/types';
import { slow } from './timeouts';

const json = (v: unknown) => '```json\n' + JSON.stringify(v) + '\n```';
const PLAN = {
  direction: 'Rules first, then the page.',
  threads: [
    { title: 'Write the rules', purpose: 'Writes the rules down', message: 'Write down the rules' },
    { title: 'Build the page', purpose: 'Builds the game page', message: 'Build the page from the rules', dependsOn: ['Write the rules'] },
  ],
};

function project_(review?: TaskReview): string {
  store.createGroup({ id: 'g', name: 'Launch' });
  store.setTaskGroup('g', true, 'Ship v2', undefined, review ? { review } : {});
  return 'g';
}

/** Two chats of the project, Schema and API, each with Alice and Bob (relay mode, read-only). */
function twoTasks(g: string): [Conversation, Conversation] {
  const schema = conversation({ mode: 'relay', permission: 'read-only' });
  const api = conversation({ mode: 'relay', permission: 'read-only' });
  for (const [conv, title] of [
    [schema, 'Schema'],
    [api, 'API'],
  ] as const) {
    conv.title = title;
    store.saveMeta(conv);
    store.moveToGroup(conv.id, g);
  }
  return [schema, api];
}

/** Alice in Schema sends API one message by name, once. */
function schemaMessagesApi(): void {
  let replied = false;
  fake.reply = (name, prompt) => {
    if (name !== 'Alice' || replied || !prompt.includes('design the schema')) return undefined;
    replied = true;
    return 'Schema done.\n\n<task-message to="API">The users table has an email column.</task-message>';
  };
}

const from = (conv: Conversation) => ({ threadId: conv.id, title: conv.title, name: 'Alice' });
const to = (conv: Conversation) => ({ threadId: conv.id, title: conv.title });
const userMessages = (id: string) => store.get(id)!.messages.filter((m) => m.author.kind === 'user');

describe('a project whose tasks the user reviews', () => {
  it('hands a finished task back for review, holding its messages, and sends them on (starting their task) once approved', async () => {
    await withLang('en', async () => {
      const g = project_('manual');
      expect(store.getGroup(g)!.task).toMatchObject({ review: 'manual' });
      const [schema, api] = twoTasks(g);
      schemaMessagesApi();
      const alerts = new AlertTracker();
      alerts.next(store.list((id) => orchestrator.isRunning(id)));
      await orchestrator.send(schema.id, '@Alice design the schema');
      await finish(schema.id);

      // Its members were told their messages wait for the user's review.
      expect(calls.find((c) => c.name === 'Alice')!.prompt).toContain("Review: the user reviews each thread's work");
      // The message is kept, held: API neither reads it nor is woken by it.
      const [reply] = agentMessages(store.get(schema.id)!);
      expect(reply!.parts.find((p) => p.type === 'task')).toMatchObject({
        actions: [{ kind: 'message', to: 'API', status: 'sent', held: true }],
      });
      expect(store.taskWaiting(g)).toEqual({});
      expect(store.pendingTaskWake(api.id)).toBeUndefined();
      expect(store.taskMessagesFor(g, api.id, 0, 10).messages).toEqual([]);
      expect(store.taskBoard(g)!.messages).toMatchObject([{ to: { threadId: api.id }, held: true }]);
      expect(store.heldTaskMessages(g, schema.id)).toBe(1);
      await new Promise((r) => setTimeout(r, slow(50)));
      expect(userMessages(api.id)).toEqual([]);

      // Handed back for review: Relay's note, the alert saying so.
      const conv = store.get(schema.id)!;
      expect(handBackReason(conv.messages)).toBe('task-review');
      const note = conv.messages.at(-1)!;
      expect(textOf(note)).toBe(t().taskReview.note(1, 0));
      expect(alertDetail(conv, 'handback')).toMatchObject({ handBack: 'task-review' });
      const listed = store.list((id) => orchestrator.isRunning(id)).find((c) => c.id === schema.id)!;
      expect(listed).toMatchObject({ handedBack: true, handBackReason: 'task-review' });
      const told = alerts.next(store.list((id) => orchestrator.isRunning(id)));
      expect(told.map((a) => [a.conv.id, a.kind])).toEqual([[schema.id, 'handback']]);
      const push = alertPayload(conv, 'handback', conv, { lang: 'en', prefs: { sound: false } as never });
      expect(push.body.startsWith(`A task is done and waits for your review\nThis task is done and waits for your review.`)).toBe(true);
      expect(t().taskReview.note(1, 0)).toContain('only then its message to the other tasks goes out.');
      expect(t().taskReview.note(2, 1)).toContain(
        'only then its 2 messages to the other tasks go out and the task that depends on it starts.',
      );
      expect(alertPayload(conv, 'handback', conv, { lang: 'zh-TW', prefs: { sound: false } as never }).body).toContain(
        '任務完成了，等你審核',
      );

      // Approved: the note says so and waits no more, the message goes out and starts API's turn.
      orchestrator.approveTask(schema.id);
      const approved = store.get(schema.id)!;
      expect(handedBack(approved.messages)).toBe(false);
      expect(textOf(approved.messages.at(-1)!)).toBe(t().taskReview.approved);
      expect(handBackOf(approved.messages.at(-1)!)).toBeUndefined();
      expect(store.heldTaskMessages(g, schema.id)).toBe(0);
      // Its reply's project card no longer says the message waits.
      const [sent] = agentMessages(store.get(schema.id)!);
      const card = sent!.parts.find((p) => p.type === 'task');
      expect(card?.type === 'task' && card.actions[0]).toMatchObject({ kind: 'message', to: 'API', status: 'sent' });
      expect(card?.type === 'task' && card.actions[0]).not.toHaveProperty('held');
      await vi.waitFor(() => expect(userMessages(api.id)).toHaveLength(1));
      await finish(api.id);
      const turn = calls.find((c) => c.name === 'Alice' && c.prompt.includes('The users table has an email column.'))!;
      expect(turn.prompt).toContain('<task_messages>');
      // API's own turn, done, waits for the user's review in its turn.
      await vi.waitFor(() => expect(handBackReason(store.get(api.id)!.messages)).toBe('task-review'));
      // Nothing to review twice.
      expect(() => orchestrator.approveTask(schema.id)).toThrow(expect.objectContaining({ status: 409 }));
    });
  });

  it('asks for no review of a turn that failed, and keeps its messages held until a turn ends well and is approved', async () => {
    const g = project_('manual');
    const [schema] = twoTasks(g);
    fake.fail = (name) => (name === 'Alice' ? new Error('rate limited') : undefined);
    await orchestrator.send(schema.id, '@Alice design the schema');
    await finish(schema.id);
    expect(handedBack(store.get(schema.id)!.messages)).toBe(false);
    expect(() => orchestrator.approveTask(schema.id)).toThrow(expect.objectContaining({ status: 409 }));
  });

  it('starts a planned task once the task it depends on is approved, and the user may start it sooner', async () => {
    await withLang('en', async () => {
      settings.setDefaultCwd(project);
      const g = project_('manual');
      fake.draftReply = json(PLAN);
      orchestrator.planProject(g, 'auto');
      await vi.waitFor(() => expect(store.taskThreads(g)).toHaveLength(2));
      await vi.waitFor(() => expect(store.taskPlan(g)).toBeUndefined());
      const byTitle = () => new Map(store.taskThreads(g).map((th) => [th.title, th]));
      const rules = byTitle().get('Write the rules')!;
      const page = byTitle().get('Build the page')!;
      await finish(rules.id);

      // The page waits for the rules, approved: its first message kept, said on the board.
      await vi.waitFor(() => expect(handBackReason(store.get(rules.id)!.messages)).toBe('task-review'));
      expect(textOf(store.get(rules.id)!.messages.at(-1)!)).toBe(t().taskReview.note(0, 1));
      expect(byTitle().get('Build the page')!.held).toBe(true);
      expect(userMessages(page.id)).toEqual([]);
      expect(store.taskOpenings(g)).toEqual([{ convId: page.id, message: 'Build the page from the rules', suggested: true, lang: 'en' }]);

      orchestrator.approveTask(rules.id);
      await vi.waitFor(() => expect(userMessages(page.id)).toHaveLength(1));
      expect(userMessages(page.id)[0]).toMatchObject({ suggested: true, parts: [{ type: 'text', text: 'Build the page from the rules' }] });
      expect(store.taskOpenings(g)).toEqual([]);
      expect(byTitle().get('Build the page')!.held).toBeUndefined();
      await finish(page.id);
    });
  });

  it('refuses a Start now the user pressed Stop after while it was on its way, the task still waiting to start', async () => {
    settings.setDefaultCwd(project);
    const g = project_('manual');
    fake.draftReply = json(PLAN);
    fake.gate = new Promise(() => undefined); // The rules never finish.
    orchestrator.planProject(g, 'auto');
    await vi.waitFor(() => expect(store.taskOpenings(g)).toHaveLength(1));
    const convId = store.taskOpenings(g)[0]!.convId;
    // Their click reaches the server, then the chat's Stop there (nothing going: counted, no hold).
    const before = orchestrator.userAct(convId);
    orchestrator.stop(convId);
    await expect(orchestrator.openTaskNow(convId, before)).rejects.toMatchObject({ status: 409, code: STOP_HELD });
    expect(userMessages(convId)).toEqual([]);
    expect(store.taskOpenings(g).map((o) => o.convId)).toEqual([convId]);
    // Done again, from after the Stop: it starts.
    await orchestrator.openTaskNow(convId);
    expect(userMessages(convId)).toHaveLength(1);
    for (const th of store.taskThreads(g)) await orchestrator.stop(th.id);
  });

  it('lets the user start a waiting task now, once', async () => {
    settings.setDefaultCwd(project);
    const g = project_('manual');
    fake.draftReply = json(PLAN);
    fake.gate = new Promise(() => undefined); // The rules never finish.
    orchestrator.planProject(g, 'auto');
    await vi.waitFor(() => expect(store.taskOpenings(g)).toHaveLength(1));
    const convId = store.taskOpenings(g)[0]!.convId;
    await orchestrator.openTaskNow(convId);
    expect(userMessages(convId)).toHaveLength(1);
    await expect(orchestrator.openTaskNow(convId)).rejects.toMatchObject({ status: 409 });
    for (const th of store.taskThreads(g)) await orchestrator.stop(th.id);
  });

  it('sends everything held on, and stops asking, once the project goes on by itself', async () => {
    await withLang('en', async () => {
      const g = project_('manual');
      const [schema, api] = twoTasks(g);
      schemaMessagesApi();
      await orchestrator.send(schema.id, '@Alice design the schema');
      await finish(schema.id);
      expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-review');

      store.setTaskGroup(g, true, undefined, undefined, { review: 'auto' });
      expect(store.getGroup(g)!.task!.review).toBeUndefined();
      orchestrator.taskReviewChanged(g);
      expect(handedBack(store.get(schema.id)!.messages)).toBe(false);
      expect(textOf(store.get(schema.id)!.messages.at(-1)!)).toBe(t().taskReview.approved);
      await vi.waitFor(() => expect(userMessages(api.id)).toHaveLength(1));
      await finish(api.id);
      // Not asked again: the project goes on by itself.
      expect(handedBack(store.get(api.id)!.messages)).toBe(false);
    });
  });

  it('wakes each task once approved, for what another task sent it while it waited for review', async () => {
    const g = project_('manual');
    const [schema, api] = twoTasks(g);
    const sent = new Set<string>();
    fake.reply = (name, prompt) => {
      if (name !== 'Alice') return undefined;
      if (prompt.includes('design the schema') && !sent.has('schema')) {
        sent.add('schema');
        return 'Schema done.\n\n<task-message to="API">The users table has an email column.</task-message>';
      }
      if (prompt.includes('build the endpoints') && !sent.has('api')) {
        sent.add('api');
        return 'Endpoints done.\n\n<task-message to="Schema">Add an index on email.</task-message>';
      }
      return undefined;
    };
    await orchestrator.send(schema.id, '@Alice design the schema');
    await finish(schema.id);
    await orchestrator.send(api.id, '@Alice build the endpoints');
    await finish(api.id);
    expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-review');
    expect(handBackReason(store.get(api.id)!.messages)).toBe('task-review');

    // Schema approved: its message goes out, but API waits for its own review, so it is not woken yet.
    orchestrator.approveTask(schema.id);
    await new Promise((r) => setTimeout(r, slow(50)));
    expect(userMessages(api.id)).toHaveLength(1);
    // API approved: its message wakes Schema, and API itself takes up Schema's message now.
    orchestrator.approveTask(api.id);
    await vi.waitFor(() => expect(userMessages(schema.id)).toHaveLength(2));
    await vi.waitFor(() => expect(userMessages(api.id)).toHaveLength(2));
    await finish(schema.id);
    await finish(api.id);
    expect(calls.some((c) => c.name === 'Alice' && c.prompt.includes('The users table has an email column.'))).toBe(true);
    expect(calls.some((c) => c.name === 'Alice' && c.prompt.includes('Add an index on email.'))).toBe(true);
  });

  it('starts the tasks waiting for an approved task even when it is woken at once for a message sent it meanwhile', async () => {
    const g = project_('manual');
    const [schema, api] = twoTasks(g);
    const docs = conversation({ mode: 'relay', permission: 'read-only' });
    docs.title = 'Docs';
    store.saveMeta(docs);
    store.moveToGroup(docs.id, g);
    let sent = false;
    fake.reply = (name, prompt) => {
      if (name !== 'Alice' || sent || !prompt.includes('write the docs')) return undefined;
      sent = true;
      return 'Docs done.\n\n<task-message to="Schema">Document the email column.</task-message>';
    };
    store.setTaskDepends(api.id, g, [schema.id]);
    store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
    await orchestrator.send(schema.id, '@Alice design the schema');
    await finish(schema.id);
    await orchestrator.send(docs.id, '@Alice write the docs');
    await finish(docs.id);
    orchestrator.approveTask(docs.id);
    expect(userMessages(schema.id)).toHaveLength(1);
    // Schema approved: API starts with its first message, and Schema takes up Docs' message too.
    orchestrator.approveTask(schema.id);
    await vi.waitFor(() => expect(userMessages(api.id).map((m) => textOf(m))).toEqual(['Build the endpoints']));
    await vi.waitFor(() => expect(userMessages(schema.id)).toHaveLength(2));
    await finish(api.id);
    await finish(schema.id);
  });

  it('asks at startup for the review of a task whose run ended as Harness Relay stopped, before its waiting tasks start', async () => {
    await withLang('en', async () => {
      const g = project_('manual');
      const [schema, api] = twoTasks(g);
      const at = Date.now();
      const reply: ChatMessage = {
        id: 'r1',
        author: { kind: 'agent', agentId: 'a' },
        agentName: 'Alice',
        createdAt: at + 1,
        status: 'done',
        parts: [{ type: 'text', text: 'Schema done.' }],
      };
      schema.messages.push(reply);
      store.saveMessage(schema.id, reply, true);
      // The run's record, as a server that stopped left it (as the next start reads it): Alice had answered.
      store.durable.createRun({
        conversationId: schema.id,
        origin: 'user',
        checkpoint: {
          resume: { mode: 'relay', active: ['a'], rest: [], participants: ['a', 'b'], round: 1, rounds: 1, lang: 'en', at },
          lang: 'en',
        },
      });
      store.setTaskDepends(api.id, g, [schema.id]);
      store.holdTaskOpening(g, api.id, 'Build the endpoints', false, 'en');
      await orchestrator.resumeInterrupted();
      expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-review');
      await new Promise((r) => setTimeout(r, slow(50)));
      expect(userMessages(api.id)).toEqual([]);
      orchestrator.approveTask(schema.id);
      await vi.waitFor(() => expect(userMessages(api.id)).toHaveLength(1));
      await finish(api.id);
    });
  });

  it("asks at startup for the review of a task whose run's end was to start a fix that starts nothing now, as a run's end does", async () => {
    await withLang('en', async () => {
      const g = project_('manual');
      const [schema, api] = twoTasks(g);
      const reply: ChatMessage = {
        id: 'r1',
        author: { kind: 'agent', agentId: 'a' },
        agentName: 'Alice',
        createdAt: Date.now() + 1,
        status: 'done',
        parts: [{ type: 'text', text: 'Schema done.' }],
      };
      schema.messages.push(reply);
      store.saveMessage(schema.id, reply, true);
      // Its turns over, its end about to start a fix of the team checks whose result is gone since.
      store.durable.createRun({
        conversationId: schema.id,
        origin: 'user',
        checkpoint: { autoFixNext: { messageId: 'gone', agentId: 'a', attempt: 1 }, lang: 'en' },
      });
      store.setTaskDepends(api.id, g, [schema.id]);
      store.holdTaskOpening(g, api.id, 'Build the endpoints', false, 'en');
      await orchestrator.resumeInterrupted();
      expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-review');
      expect(userMessages(api.id)).toEqual([]);
    });
  });

  it('asks for the review of a task whose run ends while Harness Relay stops, starting nothing then', async () => {
    const g = project_('manual');
    const [schema, api] = twoTasks(g);
    store.setTaskDepends(api.id, g, [schema.id]);
    store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
    let done!: () => void;
    fake.gates.Alice = new Promise((resolve) => (done = resolve));
    await orchestrator.send(schema.id, '@Alice design the schema');
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'Alice')).toBe(true));
    // As `stopAll()` sets it; checked first, so a renamed field fails here instead of testing nothing.
    expect(orchestrator).toHaveProperty('closing', false);
    const stopping = orchestrator as unknown as { closing: boolean };
    stopping.closing = true;
    try {
      done();
      await finish(schema.id);
      expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-review');
      expect(userMessages(api.id)).toEqual([]);
    } finally {
      stopping.closing = false;
      fake.gates = {};
    }
  });

  it('hands back a task Relay stopped at its restart limit, its waiting tasks waiting for the user to carry it on', async () => {
    await withLang('en', async () => {
      const g = project_('auto');
      const [schema, api] = twoTasks(g);
      const at = Date.now();
      const reply: ChatMessage = {
        id: 'r1',
        author: { kind: 'agent', agentId: 'a' },
        agentName: 'Alice',
        createdAt: at + 1,
        status: 'done',
        parts: [{ type: 'text', text: 'Schema half done.' }],
      };
      schema.messages.push(reply);
      store.saveMessage(schema.id, reply, true);
      // Bob was cut off, and Relay has carried this run on as often as it may.
      store.durable.createRun({
        conversationId: schema.id,
        origin: 'user',
        resumes: 99,
        checkpoint: {
          resume: { mode: 'relay', active: ['b'], rest: [], participants: ['a', 'b'], round: 1, rounds: 1, lang: 'en', at },
          lang: 'en',
        },
      });
      store.setTaskDepends(api.id, g, [schema.id]);
      store.holdTaskOpening(g, api.id, 'Build the endpoints', false, 'en');
      await orchestrator.resumeInterrupted();
      expect(handBackReason(store.get(schema.id)!.messages)).toBe('relay');
      await new Promise((r) => setTimeout(r, slow(50)));
      expect(userMessages(api.id)).toEqual([]);
      expect(store.taskOpenings(g).map((o) => o.convId)).toEqual([api.id]);
    });
  });

  it('counts in its review note only the waiting tasks the user has not started by writing in them', async () => {
    await withLang('en', async () => {
      const g = project_('manual');
      const [schema, api] = twoTasks(g);
      store.setTaskDepends(api.id, g, [schema.id]);
      store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
      const own: ChatMessage = {
        id: 'own',
        author: { kind: 'user' },
        parts: [{ type: 'text', text: 'My own start' }],
        createdAt: Date.now(),
        status: 'done',
      };
      api.messages.push(own);
      store.saveMessage(api.id, own, true);
      await orchestrator.send(schema.id, '@Alice design the schema');
      await finish(schema.id);
      const note = store.get(schema.id)!.messages.at(-1)!;
      expect(textOf(note)).toBe(t().taskReview.note(0, 0));
    });
  });

  it('asks for the review of a task whose team checks the user skipped, once its hand-back for them settles', async () => {
    await withLang('en', async () => {
      const g = project_('manual');
      const [schema] = twoTasks(g);
      await orchestrator.send(schema.id, '@Alice design the schema');
      await finish(schema.id);
      orchestrator.approveTask(schema.id);
      // The team checks failed after it, their auto-fixes ran out: handed back for them, not for review.
      const conv = store.get(schema.id)!;
      const card = orchestrator.systemNote(conv, 'Checks');
      card.checks = { status: 'failed', when: 'recheck', outcomes: [{ rule: 'command', status: 'failed' }], checkedAt: Date.now() };
      store.saveMessage(conv.id, card, true);
      orchestrator.systemNote(conv, 'The auto-fixes ran out.', [], 'checks');
      expect(handBackReason(store.get(schema.id)!.messages)).toBe('checks');
      // Skipped: nothing runs after it, so the task is handed back for its review, never finished without it.
      orchestrator.skipChecks(schema.id, card.id);
      expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-review');
    });
  });

  it('leaves no review waiting in a chat that leaves the project', async () => {
    const g = project_('manual');
    const [schema] = twoTasks(g);
    await orchestrator.send(schema.id, '@Alice design the schema');
    await finish(schema.id);
    expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-review');
    store.moveToGroup(schema.id, null);
    orchestrator.leftProject(g, [schema.id]);
    expect(handedBack(store.get(schema.id)!.messages)).toBe(false);
  });

  it('says the task is busy, not that nothing waits, when its approval comes while it runs', async () => {
    await withLang('en', async () => {
      const g = project_('manual');
      const [schema] = twoTasks(g);
      fake.gate = new Promise(() => undefined);
      await orchestrator.send(schema.id, '@Alice design the schema');
      await vi.waitFor(() => expect(orchestrator.isRunning(schema.id)).toBe(true));
      expect(() => orchestrator.approveTask(schema.id)).toThrow(expect.objectContaining({ status: 409, message: t().busy }));
      await orchestrator.stop(schema.id);
    });
  });
});

describe('a project that goes on by itself', () => {
  it('sends a task’s messages at once and hands nothing back (as a project made before the choice)', async () => {
    const g = project_();
    expect(store.getGroup(g)!.task!.review).toBeUndefined();
    const [schema, api] = twoTasks(g);
    schemaMessagesApi();
    await orchestrator.send(schema.id, '@Alice design the schema');
    await finish(schema.id);
    expect(handedBack(store.get(schema.id)!.messages)).toBe(false);
    expect(calls.find((c) => c.name === 'Alice')!.prompt).not.toContain('Review: the user reviews');
    await vi.waitFor(() => expect(userMessages(api.id)).toHaveLength(1));
    await finish(api.id);
  });

  it('starts a planned task once the task it depends on is done, not before', async () => {
    settings.setDefaultCwd(project);
    const g = project_('auto');
    fake.draftReply = json(PLAN);
    let open!: () => void;
    fake.gates.Alice = new Promise<void>((r) => (open = r));
    orchestrator.planProject(g, 'auto');
    await vi.waitFor(() => expect(store.taskThreads(g)).toHaveLength(2));
    await vi.waitFor(() => expect(store.taskOpenings(g)).toHaveLength(1));
    const page = store.taskThreads(g).find((th) => th.title === 'Build the page')!;
    const rules = store.taskThreads(g).find((th) => th.title === 'Write the rules')!;
    expect(page.held).toBe(true);
    await vi.waitFor(() => expect(orchestrator.isRunning(rules.id)).toBe(true));
    expect(userMessages(page.id)).toEqual([]);

    // The rules done: the page starts by itself, and nothing waits for the user.
    open();
    await finish(rules.id);
    await vi.waitFor(() => expect(userMessages(page.id)).toHaveLength(1));
    await finish(page.id);
    expect(handedBack(store.get(rules.id)!.messages)).toBe(false);
    expect(store.taskOpenings(g)).toEqual([]);
  });

  it('starts a waiting task once the task it depends on is no longer one it depends on', async () => {
    settings.setDefaultCwd(project);
    const g = project_('auto');
    fake.draftReply = json(PLAN);
    fake.gate = new Promise(() => undefined);
    orchestrator.planProject(g, 'auto');
    await vi.waitFor(() => expect(store.taskOpenings(g)).toHaveLength(1));
    const page = store.taskThreads(g).find((th) => th.title === 'Build the page')!;
    store.setTaskDepends(page.id, g, []);
    orchestrator.releaseOpenings(g);
    await vi.waitFor(() => expect(userMessages(page.id)).toHaveLength(1));
    for (const th of store.taskThreads(g)) await orchestrator.stop(th.id);
  });

  it('starts the tasks that waited for one whose team checks the user skipped', async () => {
    const g = project_('auto');
    const [schema, api] = twoTasks(g);
    await orchestrator.send(schema.id, '@Alice design the schema');
    await finish(schema.id);
    const conv = store.get(schema.id)!;
    const card = orchestrator.systemNote(conv, 'Checks');
    card.checks = { status: 'failed', when: 'recheck', outcomes: [{ rule: 'command', status: 'failed' }], checkedAt: Date.now() };
    store.saveMessage(conv.id, card, true);
    orchestrator.systemNote(conv, 'The auto-fixes ran out.', [], 'checks');
    store.setTaskDepends(api.id, g, [schema.id]);
    store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
    orchestrator.releaseOpenings(g);
    await new Promise((r) => setTimeout(r, slow(50)));
    expect(userMessages(api.id)).toEqual([]);
    // The board says which task it still waits for: Schema, handed back for its checks.
    expect(orchestrator.taskBoard(g)!.threads.find((th) => th.id === api.id)).toMatchObject({ held: true, waitsFor: [schema.id] });
    orchestrator.skipChecks(schema.id, card.id);
    await vi.waitFor(() => expect(userMessages(api.id)).toHaveLength(1));
    await finish(api.id);
    expect(store.taskOpenings(g)).toEqual([]);
  });

  it('never sends the first message a chat waited with once the user started it by writing in it', async () => {
    const g = project_('auto');
    const [schema, api] = twoTasks(g);
    store.setTaskDepends(api.id, g, [schema.id]);
    store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
    await orchestrator.send(api.id, '@Alice start on the endpoints now');
    // It waits for nothing now, on the board; its first message is forgotten once anything releases the openings.
    expect(orchestrator.taskBoard(g)!.threads.find((th) => th.id === api.id)).not.toHaveProperty('held');
    await finish(api.id);
    await orchestrator.send(schema.id, '@Alice design the schema');
    await finish(schema.id);
    await new Promise((r) => setTimeout(r, slow(50)));
    expect(userMessages(api.id).map((m) => textOf(m))).toEqual(['@Alice start on the endpoints now']);
    expect(store.taskOpenings(g)).toEqual([]);
  });

  it('reads the waiting messages of a waiting task the user already started by writing in it, its plan message forgotten', async () => {
    const g = project_('auto');
    const [schema, api] = twoTasks(g);
    store.setTaskDepends(api.id, g, [schema.id]);
    store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
    // The user's own run, stopped: nothing released the openings since.
    fake.gates.Alice = new Promise(() => undefined);
    await orchestrator.send(api.id, '@Alice start on the endpoints now');
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'Alice')).toBe(true));
    await orchestrator.stop(api.id);
    await finish(api.id);
    fake.gates = {};
    // Writing directly into a held task drops its deferred opening immediately (`postUserMessage()`).
    expect(store.taskOpenings(g)).toEqual([]);
    store.addTaskMessage(g, { from: from(schema), to: to(api), text: 'The users table has an email column.' });
    calls.length = 0;
    await orchestrator.readTaskMessages(g, api.id);
    await finish(api.id);
    // A turn that reads them, not the plan's first message (and not nothing at all).
    expect(userMessages(api.id).map((m) => textOf(m))).toEqual(['@Alice start on the endpoints now', t().taskReadMessage]);
    expect(calls.length).toBeGreaterThan(0);
    expect(store.taskOpenings(g)).toEqual([]);
    expect(store.taskWaiting(g)[api.id]).toBeUndefined();
  });

  it('sends a waiting first message in the language it was planned in, whatever releases it', async () => {
    const g = project_('auto');
    const [schema, api] = twoTasks(g);
    store.setTaskDepends(api.id, g, [schema.id]);
    store.holdTaskOpening(g, api.id, 'Build the endpoints', false, 'zh-TW');
    fake.gates.Alice = new Promise(() => undefined);
    await withLang('en', () => orchestrator.openTaskNow(api.id));
    await vi.waitFor(() => expect(store.durable.activeRun(api.id)?.checkpoint).toMatchObject({ lang: 'zh-TW' }));
    await orchestrator.stop(api.id);
    fake.gates = {};
  });

  it('never sends a waiting first message into a chat the user wrote in while its folder was being made', async () => {
    const g = project_('auto');
    const [schema, api] = twoTasks(g);
    store.setTaskRoot(g, project);
    store.setTaskDepends(api.id, g, [schema.id]);
    store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
    let ready!: () => void;
    const folder = vi
      .spyOn(orchestrator as unknown as { giveProjectFolder: () => Promise<void> }, 'giveProjectFolder')
      .mockImplementation(() => new Promise((resolve) => (ready = resolve)));
    try {
      const opening = orchestrator.openTaskNow(api.id);
      await vi.waitFor(() => expect(folder).toHaveBeenCalled());
      const own: ChatMessage = {
        id: 'own',
        author: { kind: 'user' },
        parts: [{ type: 'text', text: 'My own start' }],
        createdAt: Date.now(),
        status: 'done',
      };
      store.get(api.id)!.messages.push(own);
      store.saveMessage(api.id, own, true);
      ready();
      await opening;
    } finally {
      folder.mockRestore();
    }
    expect(userMessages(api.id).map((m) => textOf(m))).toEqual(['My own start']);
    expect(store.taskOpenings(g)).toEqual([]);
  });

  it("keeps a waiting task's first message while the user's Stop holds its chat as its tasks let it go, and sends it on their Start now or Read, which end the hold", async () => {
    const g = project_('auto');
    fake.gate = new Promise(() => undefined);
    const heldByStop = (id: string) => {
      const c = store.get(id)!;
      c.heldByStop = true;
      store.saveHeldByStop(c);
    };
    for (const how of ['start', 'read'] as const) {
      const [schema, api] = twoTasks(g);
      store.setTaskDepends(api.id, g, [schema.id]);
      store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
      // Held by a Stop of the user's in it (a fixed command's card, say).
      heldByStop(api.id);
      // Its tasks let it go: Harness Relay's own start, which the Stop holds back; the message kept.
      store.setTaskDepends(api.id, g, []);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      orchestrator.releaseOpenings(g);
      await vi.waitFor(() => expect(warn).toHaveBeenCalled());
      warn.mockRestore();
      expect(userMessages(api.id), how).toEqual([]);
      expect(
        store.taskOpenings(g).map((o) => o.convId),
        how,
      ).toContain(api.id);
      expect(store.get(api.id)!.heldByStop, how).toBe(true);
      // The user's own act: sent, the hold ended.
      if (how === 'start') await orchestrator.openTaskNow(api.id);
      else {
        store.addTaskMessage(g, { from: from(schema), to: to(api), text: 'The users table has an email column.' });
        await orchestrator.readTaskMessages(g, api.id);
      }
      expect(
        userMessages(api.id).map((m) => textOf(m)),
        how,
      ).toEqual(['Build the endpoints']);
      expect(
        store.taskOpenings(g).map((o) => o.convId),
        how,
      ).not.toContain(api.id);
      expect(store.get(api.id)!.heldByStop, how).toBeUndefined();
      await orchestrator.stop(api.id);
    }
  });

  it('refuses a Read the user pressed Stop after while it was on its way, before the first message of a task they wrote in is dropped', async () => {
    const g = project_('auto');
    const [schema, api] = twoTasks(g);
    store.setTaskDepends(api.id, g, [schema.id]);
    store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
    store.addTaskMessage(g, { from: from(schema), to: to(api), text: 'The users table has an email column.' });
    // The user wrote in it meanwhile: its first message is forgotten as it starts (`readTaskMessages()`).
    const mine: ChatMessage = {
      id: 'mine',
      author: { kind: 'user' },
      createdAt: Date.now(),
      status: 'done',
      parts: [{ type: 'text', text: 'Mine.' }],
    };
    api.messages.push(mine);
    store.saveMessage(api.id, mine, true);
    let go!: () => void;
    const body = new Promise<void>((r) => (go = r));
    const reading = orchestrator.actsFrom(api.id, async () => {
      await body;
      return orchestrator.readTaskMessages(g, api.id);
    });
    // The chat's Stop, another request, with nothing going: counted, the chat not held.
    orchestrator.actsFrom(api.id, () => orchestrator.stop(api.id));
    go();
    await expect(reading).rejects.toMatchObject({ status: 409, code: STOP_HELD });
    expect(store.taskOpenings(g).map((o) => o.convId)).toEqual([api.id]);
    expect(Object.keys(store.taskWaiting(g))).toEqual([api.id]);
    expect(userMessages(api.id).map((m) => textOf(m))).toEqual(['Mine.']);
    // Read again, from after the Stop: its waiting messages are read, its first message forgotten.
    fake.gate = new Promise(() => undefined);
    await orchestrator.readTaskMessages(g, api.id);
    expect(store.taskOpenings(g)).toEqual([]);
    await orchestrator.stop(api.id);
  });

  it('starts a waiting task with its first message when the user reads its waiting messages now', async () => {
    const g = project_('auto');
    const [schema, api] = twoTasks(g);
    fake.gate = new Promise(() => undefined);
    store.setTaskDepends(api.id, g, [schema.id]);
    store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
    store.addTaskMessage(g, { from: from(schema), to: to(api), text: 'The users table has an email column.' });
    await orchestrator.readTaskMessages(g, api.id);
    expect(userMessages(api.id).map((m) => textOf(m))).toEqual(['Build the endpoints']);
    expect(store.taskOpenings(g)).toEqual([]);
    await orchestrator.stop(api.id);
  });

  it('keeps out of a task that leaves for another project the review and the held marks of the one it left', async () => {
    const g = project_('manual');
    const [schema] = twoTasks(g);
    schemaMessagesApi();
    await orchestrator.send(schema.id, '@Alice design the schema');
    await finish(schema.id);
    expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-review');
    store.createGroup({ id: 'g2', name: 'Other' });
    store.setTaskGroup('g2', true, 'Other goal', undefined, {});
    store.moveToGroup(schema.id, 'g2');
    orchestrator.leftProject(g, [schema.id]);
    const conv = store.get(schema.id)!;
    expect(handedBack(conv.messages)).toBe(false);
    const card = agentMessages(conv)[0]!.parts.find((p) => p.type === 'task');
    expect(card?.type === 'task' && card.actions[0]).not.toHaveProperty('held');
  });

  it('names on the board only the tasks a waiting task still waits for, not those finished', async () => {
    const g = project_('auto');
    const [schema, api] = twoTasks(g);
    const docs = conversation({ mode: 'relay', permission: 'read-only' });
    docs.title = 'Docs';
    store.saveMeta(docs);
    store.moveToGroup(docs.id, g);
    await orchestrator.send(schema.id, '@Alice design the schema');
    await finish(schema.id);
    store.setTaskDepends(api.id, g, [schema.id, docs.id]);
    store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
    const thread = orchestrator.taskBoard(g)!.threads.find((th) => th.id === api.id)!;
    expect(thread).toMatchObject({ held: true, waitsFor: [docs.id] });
    expect([...thread.dependsOn!].sort()).toEqual([schema.id, docs.id].sort());
    expect(orchestrator.taskBoard(g)!.threads.find((th) => th.id === schema.id)).not.toHaveProperty('waitsFor');
  });

  it('sends at startup a first message whose tasks finished before Harness Relay stopped', async () => {
    const g = project_('auto');
    const [, api] = twoTasks(g);
    store.holdTaskOpening(g, api.id, 'Build the endpoints', false);
    await orchestrator.resumeInterrupted();
    await vi.waitFor(() => expect(userMessages(api.id)).toHaveLength(1));
    await finish(api.id);
    expect(store.taskOpenings(g)).toEqual([]);
  });
});

describe('the store’s held messages and waiting first messages', () => {
  it('reads a project’s review choice and how it started, and the choice of a project made before them as auto', () => {
    const g = project_();
    expect(store.getGroup(g)!.task).not.toHaveProperty('review');
    expect(store.taskBoard(g)).not.toHaveProperty('review');
    store.setTaskGroup(g, true, undefined, undefined, { review: 'manual', start: 'review' });
    expect(store.getGroup(g)!.task).toMatchObject({ review: 'manual', start: 'review' });
    expect(store.taskBoard(g)).toMatchObject({ review: 'manual', start: 'review' });
  });

  it('gives a held message a new place in the order when it goes out, so a task that read on past it still reads it', () => {
    const g = project_('manual');
    const [a, b] = twoTasks(g);
    const held = store.addTaskMessage(g, { from: from(a), to: to(b), text: 'held', held: true }, 10);
    const later = store.addTaskMessage(g, { from: from(b), to: to(a), text: 'later' }, 20);
    expect(held.held).toBe(true);
    const heldText = () => store.taskMessagesFor(g, b.id, 0, 10).messages.filter((m) => m.text === 'held');
    expect(heldText()).toEqual([]);
    expect(store.taskWaiting(g)).toEqual({ [a.id]: 1 });
    expect(store.heldTaskMessages(g, a.id)).toBe(1);

    expect(store.releaseTaskMessages(g, a.id, 30)).toBe(1);
    expect(store.releaseTaskMessages(g, a.id, 40)).toBe(0);
    const [out] = heldText();
    expect(out).toMatchObject({ text: 'held', createdAt: 30 });
    expect(out!.held).toBeUndefined();
    expect(out!.seq).toBeGreaterThan(later.seq);
    expect(store.taskWaiting(g)).toEqual({ [a.id]: 1, [b.id]: 1 });
  });

  it('forgets a chat’s held messages and its waiting first message when it leaves the project or is deleted', () => {
    const g = project_('manual');
    const [a, b] = twoTasks(g);
    store.addTaskMessage(g, { from: from(a), to: to(b), text: 'held', held: true });
    store.holdTaskOpening(g, a.id, 'Start', true);
    store.holdTaskOpening(g, b.id, 'Start too', false);
    expect(
      store
        .taskThreads(g)
        .filter((th) => th.held)
        .map((th) => th.id)
        .sort(),
    ).toEqual([a.id, b.id].sort());
    store.moveToGroup(a.id, null);
    expect(store.heldTaskMessages(g, a.id)).toBe(0);
    expect(store.taskOpenings(g)).toEqual([{ convId: b.id, message: 'Start too', suggested: false }]);
    store.addTaskMessage(g, { from: from(b), text: 'to all', held: true });
    store.delete(b.id);
    expect(store.heldTaskMessages(g, b.id)).toBe(0);
    expect(store.taskOpenings(g)).toEqual([]);
  });

  it('keeps a held message out of the history’s cap until it goes out', () => {
    const g = project_('manual');
    const [a, b] = twoTasks(g);
    store.addTaskMessage(g, { from: from(a), to: to(b), text: 'held', held: true });
    for (let i = 0; i < TASK_LIMITS.messagesKept + 5; i++) store.addTaskMessage(g, { from: from(b), to: to(a), text: `m${i}` });
    expect(store.heldTaskMessages(g, a.id)).toBe(1);
    expect(store.releaseTaskMessages(g, a.id)).toBe(1);
    expect(store.taskMessagesFor(g, b.id, 0, 10).messages.map((m) => m.text)).toContain('held');
  });

  it('forgets the waiting first messages when the project becomes a plain group', () => {
    const g = project_('manual');
    const [a] = twoTasks(g);
    store.holdTaskOpening(g, a.id, 'Start', true);
    store.setTaskGroup(g, false);
    expect(store.taskOpenings(g)).toEqual([]);
  });

  it('gates auto-mode dependent releases when an upstream task in the project folder has unshared worktree changes, and releases once shared', async () => {
    await withLang('en', async () => {
      const g = project_('auto');
      // Attach project root matching the tasks' cwd so `projectFolderOf()` treats them as in the project folder.
      const [schema, api] = twoTasks(g);
      store.setTaskRoot(g, schema.settings.cwd);
      store.setTaskDepends(api.id, g, [schema.id]);
      store.holdTaskOpening(g, api.id, 'Build API from schema', false);
      // Mark Schema as holding unshared worktree changes before its run settles.
      store.setTaskUnshared(schema.id, true);
      await orchestrator.send(schema.id, '@Alice write schema files');
      await finish(schema.id);
      // Share gate: Schema is handed back (`task-unshared`), and API does NOT launch onto stale files.
      expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-unshared');
      expect(userMessages(api.id)).toHaveLength(0);
      expect(store.taskOpening(api.id)).toBeDefined();

      // Once unshared changes are cleared (e.g. share succeeds with nothing left or files applied), task-unshared settles and API starts.
      const shareSpy = vi
        .spyOn(orchestrator as unknown as { shareInProject: (...args: unknown[]) => Promise<unknown> }, 'shareInProject')
        .mockResolvedValue({
          kind: 'share',
          status: 'shared',
          files: ['schema.sql'],
          summary: 'shared',
        });
      try {
        await orchestrator.shareWork(schema.id, 'shared');
      } finally {
        shareSpy.mockRestore();
      }
      expect(handedBack(store.get(schema.id)!.messages)).toBe(false);
      await vi.waitFor(() => expect(userMessages(api.id).map((m) => textOf(m))).toEqual(['Build API from schema']));
      await finish(api.id);
    });
  });

  it('flags reviewUnshared on a manual task-review hand-back when the task has unshared worktree changes', async () => {
    await withLang('en', async () => {
      const g = project_('manual');
      const [schema] = twoTasks(g);
      store.setTaskRoot(g, schema.settings.cwd);
      store.setTaskUnshared(schema.id, true);
      await orchestrator.send(schema.id, '@Alice write schema files');
      await finish(schema.id);
      expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-review');
      const listed = store.list(
        () => false,
        () => false,
      );
      expect(listed.find((c) => c.id === schema.id)?.reviewUnshared).toBe(true);
      expect(textOf(store.get(schema.id)!.messages.at(-1)!)).toContain('unshared worktree changes');

      // Sharing clears both `reviewUnshared` and the unshared warning prose from the active `task-review` note.
      const shareSpy = vi
        .spyOn(orchestrator as unknown as { shareInProject: (...args: unknown[]) => Promise<unknown> }, 'shareInProject')
        .mockResolvedValue({
          kind: 'share',
          status: 'shared',
          files: ['schema.sql'],
          summary: 'shared',
        });
      try {
        await orchestrator.shareWork(schema.id, 'shared');
      } finally {
        shareSpy.mockRestore();
      }
      const afterShare = store.list(
        () => false,
        () => false,
      );
      expect(afterShare.find((c) => c.id === schema.id)?.reviewUnshared).toBeUndefined();
      expect(textOf(store.get(schema.id)!.messages.at(-1)!)).not.toContain('unshared worktree changes');
    });
  });

  it('settles task-unshared automatically when downstream is started manually, discarded, or overwritten by a user message', async () => {
    await withLang('en', async () => {
      const g = project_('auto');
      const [schema, api] = twoTasks(g);
      store.setTaskRoot(g, schema.settings.cwd);
      store.setTaskDepends(api.id, g, [schema.id]);
      store.holdTaskOpening(g, api.id, 'Build API from schema', false);
      store.setTaskUnshared(schema.id, true);
      await orchestrator.send(schema.id, '@Alice write schema files');
      await finish(schema.id);
      expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-unshared');

      // Discarding the downstream held opening settles the upstream `task-unshared` gate (no dependents remain).
      orchestrator.discardTaskOpening(api.id);
      expect(handedBack(store.get(schema.id)!.messages)).toBe(false);

      // Re-trigger the gate, then overwrite downstream with a custom user message: drops opening, emits SSE, settles gate.
      store.holdTaskOpening(g, api.id, 'Build API v2', false);
      await orchestrator.send(schema.id, '@Alice update schema');
      await finish(schema.id);
      expect(handBackReason(store.get(schema.id)!.messages)).toBe('task-unshared');
      const emitSpy = vi.spyOn(
        (orchestrator as unknown as { hub: { emit: (id: string, ev: { type: string; heldOpening?: unknown }) => void } }).hub,
        'emit',
      );
      try {
        await orchestrator.send(api.id, '@Alice custom user message');
        await finish(api.id);
        expect(emitSpy.mock.calls.some(([id, ev]) => id === api.id && ev.type === 'conversation' && ev.heldOpening === undefined)).toBe(
          true,
        );
      } finally {
        emitSpy.mockRestore();
      }
      expect(store.taskOpening(api.id)).toBeUndefined();
      expect(handedBack(store.get(schema.id)!.messages)).toBe(false);
    });
  });

  it('settles a project task and releases waiting dependents when its last silent background job finishes', async () => {
    await withLang('en', async () => {
      const g = project_('auto');
      const [schema, api] = twoTasks(g);
      store.setTaskDepends(api.id, g, [schema.id]);
      store.holdTaskOpening(g, api.id, 'Build API after job', false);
      // Simulate Schema already finished its reply while a silent background job (`wake: false`) was still running.
      const reply: ChatMessage = {
        id: 'job-r1',
        author: { kind: 'agent', agentId: 'a' },
        agentName: 'Alice',
        createdAt: Date.now(),
        status: 'done',
        parts: [{ type: 'text', text: 'Started silent job.' }],
      };
      schema.messages.push(reply);
      store.saveMessage(schema.id, reply, true);
      // Trigger `jobEnded` directly as JobManager does once the silent job finishes (`running` is already 0).
      (orchestrator as unknown as { jobEnded: (job: unknown) => void }).jobEnded({
        convId: schema.id,
        messageId: reply.id,
        agentId: 'a',
        agentName: 'Alice',
        part: { id: 'j1', name: 'build', command: 'echo ok', status: 'done', wake: false, startedAt: Date.now() },
      });
      await vi.waitFor(() => expect(userMessages(api.id).map((m) => textOf(m))).toEqual(['Build API after job']));
      await finish(api.id);
    });
  });
});
