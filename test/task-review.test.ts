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
import type { Conversation, TaskReview } from '../src/shared/types';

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
      await new Promise((r) => setTimeout(r, 50));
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
      expect(store.taskOpenings(g)).toEqual([{ convId: page.id, message: 'Build the page from the rules', suggested: true }]);

      orchestrator.approveTask(rules.id);
      await vi.waitFor(() => expect(userMessages(page.id)).toHaveLength(1));
      expect(userMessages(page.id)[0]).toMatchObject({ suggested: true, parts: [{ type: 'text', text: 'Build the page from the rules' }] });
      expect(store.taskOpenings(g)).toEqual([]);
      expect(byTitle().get('Build the page')!.held).toBeUndefined();
      await finish(page.id);
    });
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

  it('forgets the waiting first messages when the project becomes a plain group', () => {
    const g = project_('manual');
    const [a] = twoTasks(g);
    store.holdTaskOpening(g, a.id, 'Start', true);
    store.setTaskGroup(g, false);
    expect(store.taskOpenings(g)).toEqual([]);
  });
});
