/*
 * Task groups in team runs: a reply's task blocks taken out and done, the card they leave, the task told
 * to the members of the other thread with the message waiting for them, blocks left alone outside a task
 * group, and a chat that left its task told so once.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
// The harness first: it sets the data folder (where team worktrees go) before any server module reads it.
import { agentMessages, calls, conversation, fake, finish, orchestrator, project, settings, store, textOf } from './orchestrator-harness';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { handBackOf, handedBack } from '../src/shared/handBack';
import { ALERT_SNIPPET_MAX, snippet } from '../src/shared/notify';
import { t } from '../src/server/i18n';
import { AgentRunError, runners } from '../src/server/agents';
import { withLang } from '../src/server/i18n';
import { decodeAttachments } from '../src/server/attachments';
import { projectRoot } from '../src/server/projectFolders';
import { coveredBy, setTreeScanLimits } from '../src/server/treeScan';
import { createWorktree, repoStore, snapshot } from '../src/server/workspace';
import { TASK_LIMITS, TEAM_WORKTREE, type MessagePart } from '../src/shared/types';

const json = (v: unknown) => '```json\n' + JSON.stringify(v) + '\n```';
const PLAN = {
  direction: 'Rules first, then the page.',
  threads: [
    { title: 'Write the rules', purpose: 'Writes the rules down', message: 'Write down the rules' },
    { title: 'Build the page', purpose: 'Builds the game page', message: 'Build the page from the rules', dependsOn: ['Write the rules'] },
  ],
};

function taskGroup(): string {
  store.createGroup({ id: 'g', name: 'Launch' });
  store.setTaskGroup('g', true, 'Ship v2');
  return 'g';
}

describe('task groups in team runs', () => {
  it('does what a reply’s task blocks say; the thread it messaged by name starts a turn for it by itself, its members given the task and the message', async () => {
    const g = taskGroup();
    const schema = conversation({ mode: 'relay', permission: 'read-only' });
    const api = conversation({ mode: 'relay', permission: 'read-only' });
    for (const [conv, title] of [
      [schema, 'Schema'],
      [api, 'API'],
    ] as const) {
      conv.title = title;
      store.saveMeta(conv);
    }
    store.moveToGroup(schema.id, g);
    store.moveToGroup(api.id, g);

    let replied = false;
    fake.reply = (name) => {
      if (name !== 'Alice' || replied) return undefined;
      replied = true;
      return 'Schema done.\n\n<task-message to="API">The users table has an email column.</task-message>\n<task-card status="done">Design the schema</task-card>\n<task-purpose>Designs the database</task-purpose>';
    };
    await orchestrator.send(schema.id, '@Alice design the schema');
    await finish(schema.id);

    const [reply] = agentMessages(store.get(schema.id)!);
    expect(textOf(reply!)).toBe('Schema done.');
    const part = reply!.parts.find((p) => p.type === 'task');
    expect(part).toMatchObject({
      type: 'task',
      groupId: g,
      name: 'Launch',
      actions: [
        { kind: 'message', to: 'API', status: 'sent' },
        { kind: 'card', title: 'Design the schema', op: 'created', status: 'done', thread: 'Schema' },
        { kind: 'purpose', text: 'Designs the database' },
      ],
    });
    // Its first turn in the task told it the task.
    const first = calls.find((c) => c.name === 'Alice')!;
    expect(first.prompt).toContain('This chat is one thread of the user\'s task group "Launch"');
    // Told that a message by name starts the other thread's turn.
    expect(first.prompt).toContain("Sent to a thread by name, it starts that thread's turn once your reply is done");

    // Sent to API by name while its team was not at work: API starts a turn for it by itself, as Relay.
    await finish(api.id);
    const wake = store.get(api.id)!.messages.find((m) => m.author.kind === 'user')!;
    expect(wake.taskWake).toEqual({ attempt: 1, of: TASK_LIMITS.wakes });
    expect(textOf(wake)).toContain('Launch');
    const turn = calls.find((c) => c.name === 'Alice' && c.prompt.includes('The users table has an email column.'))!;
    expect(turn.prompt).toContain('- "Schema" (id ' + schema.id + '): Designs the database (said by its agents)');
    expect(turn.prompt).toContain('done: Design the schema (on "Schema")');
    expect(turn.prompt).toContain('<task_messages>');
    expect(turn.prompt).toContain('The users table has an email column.');
    // Taken: no longer waiting, and not given again to the same session.
    expect(store.taskWaiting(g)).toEqual({});
    calls.length = 0;
    await orchestrator.send(api.id, '@Alice and now?');
    await finish(api.id);
    const again = calls.find((c) => c.name === 'Alice')!;
    expect(again.prompt).not.toContain('<task_messages>');
    expect(again.prompt).not.toContain('<task_group');
  });

  it('delivers a request to the user once and keeps it out of other project chats', async () => {
    const g = taskGroup();
    const a = conversation({ mode: 'relay', permission: 'read-only' });
    const b = conversation({ mode: 'relay', permission: 'read-only' });
    b.title = 'User';
    store.saveMeta(b);
    store.moveToGroup(a.id, g);
    store.moveToGroup(b.id, g);
    fake.reply = () => 'Waiting.\n\n<task-message to="user">Choose a release day.</task-message>';
    await orchestrator.send(a.id, '@Alice ask for the date');
    await finish(a.id);
    expect(calls[0]!.prompt).toContain('<task-message to="user">');
    expect(agentMessages(store.get(a.id)!)[0]!.parts).toContainEqual(
      expect.objectContaining({
        type: 'task',
        actions: [{ kind: 'message', toUser: true, text: 'Choose a release day.', status: 'sent' }],
      }),
    );
    expect(store.taskBoard(g)?.pendingForUser).toEqual([
      expect.objectContaining({ toUser: true, text: 'Choose a release day.', from: expect.objectContaining({ threadId: a.id }) }),
    ]);
    expect(store.pendingTaskWake(b.id)).toBeUndefined();
    expect(store.get(b.id)!.messages).toEqual([]);
    fake.reply = () => 'Working.';
    calls.length = 0;
    await orchestrator.send(b.id, '@Alice continue');
    await finish(b.id);
    expect(calls[0]!.prompt).not.toContain('Choose a release day.');
    expect(store.taskCursor(b.id).read).toBe(0);
    calls.length = 0;
    await orchestrator.send(a.id, '@Bob what did Alice do?');
    await finish(a.id);
    expect(calls[0]!.prompt).toContain('- sent to the user: Choose a release day.');
  });

  it('blanks a value of the chat’s .env file in what its agent writes for the other threads, and its card says so', async () => {
    const g = taskGroup();
    const schema = conversation({ mode: 'relay', permission: 'read-only' });
    const api = conversation({ mode: 'relay', permission: 'read-only' });
    api.title = 'API';
    store.saveMeta(api);
    store.moveToGroup(schema.id, g);
    store.moveToGroup(api.id, g);
    writeFileSync(join(project, '.env'), 'DB_PASSWORD=Xy9-real-db-pass\n');

    fake.reply = (name) =>
      name === 'Alice'
        ? 'Done.\n\n<task-message to="API">Connect with Xy9-real-db-pass; tests use password: test123.</task-message>'
        : undefined;
    await orchestrator.send(schema.id, '@Alice set up the database');
    await finish(schema.id);

    expect(store.taskMessages(g).map((m) => m.text)).toEqual(['Connect with [redacted]; tests use password: test123.']);
    const part = agentMessages(store.get(schema.id)!)[0]!.parts.find((p) => p.type === 'task');
    expect(part).toMatchObject({ actions: [{ kind: 'message', to: 'API', status: 'sent', hidden: 1 }] });
    // Told before it writes.
    expect(calls.find((c) => c.name === 'Alice')!.prompt).toContain('Never put a secret');
  });

  it('counts a reply that only wrote to the task as one that said something, and tells teammates what a [PASS] did', async () => {
    const g = taskGroup();
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    store.moveToGroup(conv.id, g);
    fake.reply = (name) =>
      name === 'Alice'
        ? '<task-card status="todo">Check the totals</task-card>'
        : '[PASS]\n\n<task-message>Bob looked: nothing to add.</task-message>';
    await orchestrator.send(conv.id, 'Check the totals');
    await finish(conv.id);
    const [alice, bob] = agentMessages(store.get(conv.id)!);
    expect(alice!.passed).toBe(false);
    expect(alice!.parts.map((p) => p.type)).toEqual(['task']);
    // A [PASS] stays one, with its card kept and what it did said to the teammates.
    expect(bob!.passed).toBe(true);
    expect(bob!.parts.some((p) => p.type === 'task')).toBe(true);
    expect(store.taskMessages(g).map((m) => m.text)).toEqual(['Bob looked: nothing to add.']);
    calls.length = 0;
    fake.reply = undefined;
    await orchestrator.send(conv.id, 'And now?');
    await finish(conv.id);
    const turn = calls.find((c) => c.name === 'Alice')!;
    expect(turn.prompt).toContain('[PASS]\n\n<task_done>\n- sent to every thread: Bob looked: nothing to add.\n</task_done>');
  });

  it('sends nothing from a reply that failed, takes its blocks out of its text, says so on its card and to its writer once, and leaves the messages it was given waiting', async () => {
    const g = taskGroup();
    const conv = conversation({ mode: 'relay', permission: 'read-only' });
    store.moveToGroup(conv.id, g);
    store.addTaskMessage(g, { text: 'From the user' });
    fake.inTurn = async (name, o) => {
      if (name !== 'Alice') return;
      o.onEvent({ type: 'text', text: 'Half done.\n\n<task-message to="all">Not finished</task-message>' });
      throw new AgentRunError('the CLI crashed');
    };
    await orchestrator.send(conv.id, '@Alice go');
    await finish(conv.id);
    const [reply] = agentMessages(store.get(conv.id)!);
    expect(reply!.status).toBe('error');
    expect(textOf(reply!)).toBe('Half done.');
    // Each block said not applied, the reply not finished; its writer, whose session holds the reply, told at its next turn.
    const part = reply!.parts.find((p) => p.type === 'task');
    expect(part?.type === 'task' && part.actions).toEqual([
      { kind: 'unapplied', block: 'message', reason: 'unfinished', text: 'Not finished' },
    ]);
    const note = reply!.parts.find((p) => p.type === 'notice' && p.forAgent);
    expect(note?.type === 'notice' && note.forAgent).toMatch(
      /^Harness Relay did not send or apply a project block of your last reply\. Your <task-message> block to every task was not sent: the reply did not finish\./,
    );
    expect(store.taskMessages(g).map((m) => m.text)).toEqual(['From the user']);
    expect(store.taskWaiting(g)).toEqual({ [conv.id]: 1 });
    fake.inTurn = undefined;
    await orchestrator.send(conv.id, '@Alice again');
    await finish(conv.id);
    expect(calls.at(-1)!.prompt).toContain('Note from Harness Relay: Harness Relay did not send or apply a project block');
  });

  it('never puts the chat a schedule opens, nor a new topic, in a task group; a branch below a thread joins it', async () => {
    const g = taskGroup();
    const conv = conversation({ mode: 'relay', permission: 'read-only' });
    store.moveToGroup(conv.id, g);
    fake.reply = () => 'Done.';
    await orchestrator.send(conv.id, '@Alice start');
    await finish(conv.id);
    const reply = agentMessages(store.get(conv.id)!)[0]!;
    const below = await orchestrator.branch(conv.id, reply.id, 'child');
    expect(store.groupOf(below.id)).toBe(g);
    const topic = await orchestrator.branch(conv.id, reply.id, 'topic');
    expect(store.groupOf(topic.id)).toBeNull();

    conv.schedule = {
      text: 'scheduled check',
      repeat: { kind: 'interval', hours: 1 },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: true,
      updatedAt: 1,
      nextRunAt: 2,
    };
    store.saveSchedule(conv);
    const sent = await orchestrator.sendScheduled(conv.id);
    if (sent.result !== 'sent' || !sent.chatId) throw new Error('Expected the automation to open a new chat');
    await finish(sent.chatId);
    expect(store.groupOf(sent.chatId)).toBeNull();
    expect(store.taskThreads(g).map((t) => t.id)).not.toContain(sent.chatId);
  });

  it('never has the lead agent sort a new chat into a task group', async () => {
    taskGroup();
    const conv = conversation({ mode: 'relay', permission: 'read-only' });
    fake.sorterReply = '{"group": 1}';
    calls.length = 0;
    orchestrator.sortIntoGroup(conv, 'Ship v2', false);
    await finish(conv.id);
    // The only group is a task group: there is nothing to sort into, so the lead agent is not asked.
    expect(calls.some((c) => c.name === 'sorter')).toBe(false);
    expect(store.groupOf(conv.id)).toBeNull();
  });

  it('leaves task blocks as text outside a task group', async () => {
    const conv = conversation({ mode: 'relay', permission: 'read-only' });
    fake.reply = () => 'Here is the syntax:\n\n<task-message to="all">hi</task-message>';
    await orchestrator.send(conv.id, '@Alice go');
    await finish(conv.id);
    const [reply] = agentMessages(store.get(conv.id)!);
    expect(textOf(reply!)).toContain('<task-message to="all">hi</task-message>');
    expect(reply!.parts.some((p) => p.type === 'task')).toBe(false);
  });

  it('tells a chat that left its task once', async () => {
    const g = taskGroup();
    const conv = conversation({ mode: 'relay', permission: 'read-only' });
    store.moveToGroup(conv.id, g);
    await orchestrator.send(conv.id, '@Alice hi');
    await finish(conv.id);
    store.moveToGroup(conv.id, null);
    calls.length = 0;
    await orchestrator.send(conv.id, '@Alice still there?');
    await finish(conv.id);
    expect(calls.find((c) => c.name === 'Alice')!.prompt).toContain('This chat is no longer a thread of a task group');
    calls.length = 0;
    await orchestrator.send(conv.id, '@Alice and now?');
    await finish(conv.id);
    expect(calls.find((c) => c.name === 'Alice')!.prompt).not.toContain('task group');
  });
});

describe('a project message sent to a chat by name', () => {
  /** Two chats of a project, A and B, each with Alice alone. */
  function twoThreads() {
    const g = taskGroup();
    const [a, b] = [conversation({ mode: 'relay', permission: 'read-only' }), conversation({ mode: 'relay', permission: 'read-only' })];
    for (const [conv, title] of [
      [a, 'A'],
      [b, 'B'],
    ] as const) {
      conv.title = title;
      conv.agents = [{ id: 'a', name: 'Alice', provider: 'claude', role: 'You are Alice.' }];
      store.saveMeta(conv);
      store.moveToGroup(conv.id, g);
    }
    return { g, a, b };
  }
  const wakes = (convId: string) => store.get(convId)!.messages.flatMap((m) => (m.taskWake ? [m.taskWake] : []));

  it('starts no turn for a message to every chat; one the user sends a chat from the board always starts it', async () => {
    const { g, a, b } = twoThreads();
    store.addTaskMessage(g, { text: 'For everyone' });
    expect(orchestrator.wakeThread(a.id)).toBe(false);
    store.addTaskMessage(g, { text: 'For A', to: { threadId: a.id, title: 'A' } });
    expect(orchestrator.wakeThread(a.id)).toBe(true);
    // Not twice: it is at work now.
    expect(orchestrator.wakeThread(a.id)).toBe(false);
    await finish(a.id);
    expect(wakes(a.id)).toEqual([{ byUser: true }]);
    const turn = calls.find((c) => c.prompt.includes('For A'))!;
    expect(turn.prompt).toContain('For everyone');
    expect(turn.prompt).toContain('For A');
    // Taken by A; the message to every chat still waits for B.
    expect(store.taskWaiting(g)).toEqual({ [b.id]: 1 });
  });

  it('goes on by itself at most TASK_LIMITS.wakes turns in a row, then waits for the user, whose message starts the count again', async () => {
    const { g, a, b } = twoThreads();
    // Each of its turns, B sends it another message by name: unread when the turn ends, so it goes on.
    fake.during = () =>
      void store.addTaskMessage(g, {
        from: { threadId: b.id, title: 'B', name: 'Alice' },
        to: { threadId: a.id, title: 'A' },
        text: 'More',
      });
    store.addTaskMessage(g, { from: { threadId: b.id, title: 'B', name: 'Alice' }, to: { threadId: a.id, title: 'A' }, text: 'Start' });
    expect(orchestrator.wakeThread(a.id)).toBe(true);
    await finish(a.id);
    expect(wakes(a.id)).toEqual([1, 2, 3].map((attempt) => ({ attempt, of: TASK_LIMITS.wakes })));
    expect(store.taskWaiting(g)).toEqual({ [a.id]: 1 });
    // The wakes ran out: Relay handed the chat back to the user, once, its message waiting for them.
    const note = a.messages.at(-1)!;
    expect(handBackOf(note)).toBe('task-wakes');
    expect(store.list(() => false).find((c) => c.id === a.id)).toMatchObject({ handedBack: true, handBackReason: 'task-wakes' });
    for (const lang of ['zh-TW', 'en'] as const) {
      const text = withLang(lang, () => t().taskWakeLimit(TASK_LIMITS.wakes));
      expect(text.length).toBeLessThanOrEqual(ALERT_SNIPPET_MAX);
      expect(snippet(text)).toBe(text);
    }
    expect(orchestrator.wakeThread(a.id)).toBe(false);
    expect(a.messages.filter((m) => handBackOf(m))).toEqual([note]);
    // The user writes: the message is read, and a message by name starts it again from the first.
    fake.during = undefined;
    await orchestrator.send(a.id, 'Go on');
    await finish(a.id);
    expect(handedBack(a.messages)).toBe(false);
    expect(store.taskWaiting(g)).toEqual({});
    store.addTaskMessage(g, { from: { threadId: b.id, title: 'B', name: 'Alice' }, to: { threadId: a.id, title: 'A' }, text: 'Again' });
    expect(orchestrator.wakeThread(a.id)).toBe(true);
    await finish(a.id);
    expect(wakes(a.id).at(-1)).toEqual({ attempt: 1, of: TASK_LIMITS.wakes });
  });

  it('delivers a user message arriving during the last automatic wake', async () => {
    const { g, a, b } = twoThreads();
    const to = { threadId: a.id, title: 'A' };
    const from = { threadId: b.id, title: 'B', name: 'Alice' };
    let turns = 0;
    fake.during = () => {
      if (++turns > TASK_LIMITS.wakes) return;
      store.addTaskMessage(g, { to, ...(turns < TASK_LIMITS.wakes ? { from } : {}), text: 'Follow up' });
      expect(orchestrator.wakeThread(a.id)).toBe(false);
    };
    store.addTaskMessage(g, { from, to, text: 'Start' });
    expect(orchestrator.wakeThread(a.id)).toBe(true);
    await finish(a.id);
    expect(wakes(a.id)).toEqual([
      ...Array.from({ length: TASK_LIMITS.wakes }, (_, i) => ({ attempt: i + 1, of: TASK_LIMITS.wakes })),
      { byUser: true },
    ]);
    expect(store.taskWaiting(g)).toEqual({});
  });

  it('uses each named user message for one uncapped wake even if the CLI keeps failing', async () => {
    const { g, a } = twoThreads();
    const to = { threadId: a.id, title: a.title };
    const first = store.addTaskMessage(g, { to, text: 'Please review' });
    // A regressed implementation will hit the ceiling of this fake instead of leaving a test process running.
    let calls = 0;
    fake.fail = () => (++calls < 12 ? new Error('Provider unavailable') : undefined);
    expect(orchestrator.wakeThread(a.id)).toBe(true);
    await finish(a.id);
    expect(wakes(a.id)).toEqual([
      { byUser: true },
      ...Array.from({ length: TASK_LIMITS.wakes }, (_, i) => ({ attempt: i + 1, of: TASK_LIMITS.wakes })),
    ]);
    expect(store.taskWaiting(g)[a.id]).toBe(1);
    expect(store.taskReceipt({ scope: 'project-wake', id: first.id, digest: first.id })?.conversationId).toBe(a.id);
    expect(orchestrator.wakeThread(a.id)).toBe(false);

    fake.fail = undefined;
    store.addTaskMessage(g, { to, text: 'Try again now' });
    expect(orchestrator.wakeThread(a.id)).toBe(true);
    await finish(a.id);
    expect(wakes(a.id).at(-1)).toEqual({ byUser: true });
    expect(store.taskWaiting(g)).toEqual({});
  });

  it('waits for the user when they stopped the chat’s latest reply', async () => {
    const { g, a } = twoThreads();
    fake.gate = new Promise(() => {});
    await orchestrator.send(a.id, 'Start');
    await vi.waitFor(() => expect(calls.length).toBe(1));
    orchestrator.stop(a.id);
    await finish(a.id);
    expect(agentMessages(store.get(a.id)!).at(-1)!.status).toBe('aborted');
    store.addTaskMessage(g, { text: 'For A', to: { threadId: a.id, title: 'A' } });
    expect(orchestrator.wakeThread(a.id)).toBe(false);
  });

  it('waits for the user after a Stop that left no stopped reply (a run stopped as it was set up), until they go on', async () => {
    const { g, a } = twoThreads();
    const real = orchestrator.prepareWorkspace.bind(orchestrator);
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    vi.spyOn(orchestrator, 'prepareWorkspace').mockImplementationOnce(async (c) => {
      await gate;
      return real(c);
    });
    const sending = orchestrator.send(a.id, 'Start');
    await vi.waitFor(() => expect(orchestrator.isRunning(a.id)).toBe(true));
    orchestrator.stop(a.id);
    open();
    await sending.catch(() => undefined);
    await finish(a.id);
    expect(agentMessages(store.get(a.id)!)).toEqual([]);
    expect(store.get(a.id)!.heldByStop).toBe(true);
    store.addTaskMessage(g, { text: 'For A', to: { threadId: a.id, title: 'A' } });
    expect(orchestrator.wakeThread(a.id)).toBe(false);
    expect(calls).toEqual([]);
    // The user goes on: the project's message goes with their run.
    await orchestrator.send(a.id, 'Go on');
    await finish(a.id);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.prompt).toContain('For A');
  });
});

describe('a project message Harness Relay did not send', () => {
  const REPAIR = 'Harness Relay checked your reply';
  // The summary a project's task once sent its downstream task: 8,892 characters, which never arrived.
  const SUMMARY = '摘要'.repeat(4446);
  /**
   * A project (whose tasks the user reviews, unless `review` is false): "Hooks" sums up, "Compare" waits for its summary;
   * Alice alone in each.
   */
  function reviewed(o: { review?: boolean; permission?: 'read-only' | 'edit' } = {}) {
    store.createGroup({ id: 'g', name: 'Context' });
    store.setTaskGroup('g', true, 'Improve the context workspace', undefined, o.review === false ? undefined : { review: 'manual' });
    const [hooks, compare] = [
      conversation({ mode: 'relay', permission: o.permission ?? 'read-only' }),
      conversation({ mode: 'relay', permission: 'read-only' }),
    ];
    for (const [conv, title] of [
      [hooks, 'Hooks'],
      [compare, 'Compare'],
    ] as const) {
      conv.title = title;
      conv.agents = [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }];
      store.saveMeta(conv);
      store.moveToGroup(conv.id, 'g');
    }
    return { hooks, compare };
  }
  /** Alice's first reply in Hooks sends the summary whole (or writes `reply`); asked again, she answers `again`. */
  function summarizes(
    again: string | undefined,
    reply = `Summary ready.\n\n<task-message to="Compare">${SUMMARY}</task-message>\n<task-card status="done">Hooks summary</task-card>`,
  ) {
    let first = true;
    fake.reply = (name, prompt) => {
      if (prompt.startsWith(REPAIR)) return again;
      if (!first) return undefined;
      first = false;
      return reply;
    };
  }
  const ASKED =
    "Something this reply wrote for the project was not sent or applied (this reply's project card says why), so Harness Relay asked @Alice to write it again.";
  const TOLD =
    "Something @Alice's reply wrote for the project was not sent or applied (this reply's project card says why). @Alice is told at its next turn; to have it written again now, say so here.";
  const alice = () => calls.filter((c) => c.name === 'Alice');
  /**
   * Alice writes download.py, which reads its secrets as a fixed command's script does, with no command proposed: a card
   * left out. Read as on a Mac on every system (Windows has no fixed commands, so none is looked for there).
   */
  const writesScript = () => {
    orchestrator.fixedCommandDeps = { ...orchestrator.fixedCommandDeps, platform: 'darwin' };
    fake.during = (name, cwd) => {
      if (name === 'Alice') writeFileSync(join(cwd, 'download.py'), 'import os\nopen(os.environ["RELAY_SECRETS_FILE"])\n');
    };
  };
  const notices = (m: { parts: MessagePart[] }) =>
    m.parts.filter((p): p is Extract<MessagePart, { type: 'notice' }> => p.type === 'notice');
  const taskPart = (m: { parts: MessagePart[] }) => m.parts.find((p): p is Extract<MessagePart, { type: 'task' }> => p.type === 'task')!;

  it('asks its writer again in the same reply; what it sends then goes out once the user approves the task, and the task waiting for it reads it', async () => {
    const { hooks, compare } = reviewed();
    summarizes('<task-message to="Compare">In short: the hooks run before each turn and keep their context.</task-message>');
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks, then tell Compare'));
    await finish(hooks.id);

    // The same session, asked with the repair prompt alone.
    expect(alice()).toHaveLength(2);
    const [asked, again] = alice();
    expect(again!.sessionId).toBe('session-Alice');
    expect(again!.prompt.startsWith(REPAIR)).toBe(true);
    expect(again!.prompt).toContain(
      `- Your message to "Compare" was 8892 characters, more than the ${TASK_LIMITS.messageChars} a project message holds; Harness Relay sends none cut.`,
    );
    expect(again!.prompt).not.toContain(SUMMARY);
    // Told the limit before it wrote.
    expect(asked!.prompt).toContain(
      `A message (and a <task-share>'s summary, which goes as one) holds at most ${TASK_LIMITS.messageChars} characters`,
    );

    const [reply] = agentMessages(store.get(hooks.id)!);
    expect(agentMessages(store.get(hooks.id)!)).toHaveLength(1);
    expect(textOf(reply!)).toBe('Summary ready.');
    expect(taskPart(reply!).actions).toEqual([
      { kind: 'message', to: 'Compare', text: SUMMARY, status: 'skipped', reason: 'too-long', chars: 8892 },
      expect.objectContaining({ kind: 'card', title: 'Hooks summary', status: 'done' }),
      {
        kind: 'message',
        to: 'Compare',
        text: 'In short: the hooks run before each turn and keep their context.',
        status: 'sent',
        held: true,
      },
    ]);
    expect(notices(reply!).map((n) => [n.text, n.forAgent])).toEqual([[ASKED, undefined]]);
    // Held for the user's review: nothing cut went out, the message sent again waits.
    expect(store.taskMessages('g', 'all').map((m) => [m.text, m.held])).toEqual([
      ['In short: the hooks run before each turn and keep their context.', true],
    ]);
    expect(store.heldTaskMessages('g', hooks.id)).toBe(1);
    await vi.waitFor(() => expect(handedBack(store.get(hooks.id)!.messages)).toBe(true));

    // Approved: it goes out, and Compare's turn reads it.
    calls.length = 0;
    orchestrator.approveTask(hooks.id);
    await vi.waitFor(() => expect(alice()).toHaveLength(1));
    await finish(compare.id);
    expect(alice()[0]!.prompt).toContain('In short: the hooks run before each turn and keep their context.');
    expect(store.taskMessages('g', 'all').map((m) => [m.to?.title, m.text, m.held])).toEqual([
      ['Compare', 'In short: the hooks run before each turn and keep their context.', undefined],
    ]);
  });

  it('says so, to the user and once to its writer at its next turn, when what it sends again is refused too', async () => {
    const { hooks } = reviewed();
    summarizes(`<task-message to="Compare">${SUMMARY}!</task-message>`);
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks, then tell Compare'));
    await finish(hooks.id);
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(
      taskPart(reply)
        .actions.filter((a) => a.kind === 'message')
        .map((a) => a.kind === 'message' && [a.status, a.chars]),
    ).toEqual([
      ['skipped', 8892],
      ['skipped', 8893],
    ]);
    const told = notices(reply);
    expect(told.map((n) => n.text)).toEqual([ASKED, TOLD]);
    // About the one it wrote when asked again: the first was named to it then.
    expect(told[1]!.forAgent).toMatch(
      /^Harness Relay did not send or apply a project block of your last reply\. Your message to "Compare" was 8893 characters/,
    );
    expect(store.heldTaskMessages('g', hooks.id)).toBe(0);
    // Waiting for the user's review, which says so before they approve: approving goes on without it.
    const review = () => textOf(store.get(hooks.id)!.messages.findLast((m) => m.author.kind === 'system')!);
    // As the board and For me to handle show it beside Approve.
    const listed = () => store.list(() => false).find((c) => c.id === hooks.id)!.reviewUndone;
    await vi.waitFor(() => expect(handedBack(store.get(hooks.id)!.messages)).toBe(true));
    expect(review()).toBe(
      'This task is done and waits for your review. Something it wrote for the project was not sent or applied (its reply\'s project card says why): approving goes on without it. If the result looks right, press "Approve and continue", and the project goes on. To have it written again or change something, say so here.',
    );
    expect(listed()).toBe(1);

    // Told once, at its next turn.
    await withLang('en', () => orchestrator.send(hooks.id, 'and?'));
    await finish(hooks.id);
    // That turn's review: its reply did not write it again, so approving still goes on without it.
    await vi.waitFor(() => expect(handedBack(store.get(hooks.id)!.messages)).toBe(true));
    expect(review()).toContain('Something it wrote for the project was not sent or applied');
    expect(listed()).toBe(1);
    // Approved: what came before was reviewed.
    await withLang('en', () => orchestrator.approveTask(hooks.id));
    expect(listed()).toBeUndefined();
    await orchestrator.send(hooks.id, 'and then?');
    await finish(hooks.id);
    await vi.waitFor(() => expect(handedBack(store.get(hooks.id)!.messages)).toBe(true));
    expect(review()).not.toContain('not sent or applied');
    expect(listed()).toBeUndefined();
    const turns = alice().filter((c) => !c.prompt.startsWith(REPAIR));
    expect(turns.map((c) => c.prompt.includes('Note from Harness Relay: Harness Relay did not send or apply a project block'))).toEqual([
      false,
      true,
      false,
    ]);
  });

  it('tells its writer at its next turn when it could not be asked again: the run asking it failed', async () => {
    const { hooks } = reviewed();
    summarizes('<task-message to="Compare">Short.</task-message>');
    fake.inTurn = async (_name, o) => {
      if (!o.prompt.startsWith(REPAIR)) return;
      // It writes its message again, then its CLI fails before the run ends.
      o.onEvent({ type: 'text', text: '<task-message to="Compare">Short.</task-message>' });
      throw new Error('CLI crashed');
    };
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks, then tell Compare'));
    await finish(hooks.id);
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(reply.status).toBe('done');
    expect(taskPart(reply).actions.filter((a) => a.kind === 'message')).toHaveLength(1);
    // Told both: the one it was asked for, and what the run that asked wrote before it failed.
    const told = notices(reply);
    expect(told.map((n) => n.text)).toEqual([
      ASKED,
      "2 things @Alice's reply wrote for the project were not sent or applied (this reply's project card says why). @Alice is told at its next turn; to have them written again now, say so here.",
    ]);
    expect(told[1]!.forAgent).toMatch(
      /^Harness Relay did not send or apply 2 project blocks of your last reply\. Your message to "Compare" was 8892 characters.* Your <task-message> block to "Compare" was not sent: the reply did not finish\./,
    );
    expect(store.heldTaskMessages('g', hooks.id)).toBe(0);
    // What that run wrote before it failed is said not applied on the card too, never sent.
    expect(taskPart(reply).actions.at(-1)).toEqual({
      kind: 'unapplied',
      block: 'message',
      reason: 'unfinished',
      to: 'Compare',
      text: 'Short.',
    });
  });

  it('leaves it unsent, and says no more, when its writer answers that it is not needed after all', async () => {
    const { hooks } = reviewed();
    summarizes('[PASS]');
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks, then tell Compare'));
    await finish(hooks.id);
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(textOf(reply)).toBe('Summary ready.');
    expect(reply.passed).toBe(false);
    // Asked, and it answered: the card says it was not sent, and nothing more is told.
    expect(notices(reply).map((n) => n.forAgent)).toEqual([undefined]);
    expect(store.heldTaskMessages('g', hooks.id)).toBe(0);
  });

  it('asks again for a message written as a block but not taken as one (here, in a list), which stays in the text', async () => {
    const { hooks } = reviewed();
    summarizes(
      '<task-message to="Compare">In short: the hooks run before each turn.</task-message>',
      'Summary ready.\n\n- <task-message to="Compare">In short: the hooks run before each turn.</task-message>',
    );
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    const [, again] = alice();
    expect(again!.prompt).toContain('- Your <task-message> block to "Compare" was not taken as a block: a block is on lines of its own');
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(textOf(reply)).toContain('- <task-message to="Compare">');
    expect(taskPart(reply).actions).toEqual([
      { kind: 'unapplied', block: 'message', reason: 'malformed', to: 'Compare', text: '' },
      { kind: 'message', to: 'Compare', text: 'In short: the hooks run before each turn.', status: 'sent', held: true },
    ]);
    expect(notices(reply).map((n) => n.text)).toEqual([ASKED]);
    // Asked once: the stray left in the text is not found again by the run that asks.
    expect(alice()).toHaveLength(2);
  });

  it('takes the lines of tags only mentioned off the card when its writer answers that they were no blocks', async () => {
    const { hooks } = reviewed();
    summarizes('[PASS]', 'Summary ready. I could send a `x` <task-message to="Compare"> later.');
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    expect(alice()).toHaveLength(2);
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    // Its text as it wrote it; no card, no note, and nothing for the review to say.
    expect(textOf(reply)).toContain('<task-message to="Compare"> later.');
    expect(reply.parts.some((p) => p.type === 'task')).toBe(false);
    expect(notices(reply)).toEqual([]);
    await vi.waitFor(() => expect(handedBack(store.get(hooks.id)!.messages)).toBe(true));
    expect(store.list(() => false).find((c) => c.id === hooks.id)!.reviewUndone).toBeUndefined();
    // Not told at its next turn either.
    await orchestrator.send(hooks.id, 'and?');
    await finish(hooks.id);
    expect(alice().at(-1)!.prompt).not.toContain('Note from Harness Relay');
  });

  it('keeps what else it did not write again when it answers so: only the mentions go', async () => {
    const { hooks } = reviewed();
    summarizes(
      '[PASS]',
      `Summary ready. Later I may write <task-message to="Build"> too.\n\n<task-message to="Compare">${SUMMARY}</task-message>`,
    );
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(taskPart(reply).actions.map((a) => [a.kind, a.kind === 'message' ? a.reason : a.kind === 'unapplied' && a.reason])).toEqual([
      ['message', 'too-long'],
    ]);
    expect(taskPart(reply).againFrom).toBe(1);
    expect(notices(reply).map((n) => n.text)).toEqual([ASKED]);
    await vi.waitFor(() => expect(handedBack(store.get(hooks.id)!.messages)).toBe(true));
    expect(store.list(() => false).find((c) => c.id === hooks.id)!.reviewUndone).toBe(1);
  });

  it('asks again for one to the user too long, and for one past the blocks a reply may hold', async () => {
    const { hooks } = reviewed();
    // With the message to the user, the reply's blocks up to its limit; the message to Compare past it.
    const purposes = Array.from({ length: TASK_LIMITS.blocksPerReply - 1 }, (_, i) => `<task-purpose>Part ${i}</task-purpose>`).join('\n');
    summarizes(
      '<task-message to="user">Please confirm the hooks may run before each turn.</task-message>\n<task-message to="Compare">Ready.</task-message>',
      `Done.\n\n<task-message to="user">${SUMMARY}</task-message>\n${purposes}\n<task-message to="Compare">Ready.</task-message>`,
    );
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    const [, again] = alice();
    expect(again!.prompt).toContain('- Your message to the user was 8892 characters');
    expect(again!.prompt).toContain(
      `- Your <task-message> block to "Compare" came after the ${TASK_LIMITS.blocksPerReply} project blocks one answer may hold`,
    );
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(taskPart(reply).actions.filter((a) => a.kind !== 'purpose')).toEqual([
      { kind: 'message', toUser: true, text: SUMMARY, status: 'skipped', reason: 'too-long', chars: 8892 },
      { kind: 'unapplied', block: 'message', reason: 'too-many', to: 'Compare', text: 'Ready.' },
      { kind: 'message', toUser: true, text: 'Please confirm the hooks may run before each turn.', status: 'sent' },
      { kind: 'message', to: 'Compare', text: 'Ready.', status: 'sent', held: true },
    ]);
    // To the user: never held, waiting on the board.
    expect(store.taskBoard('g')!.pendingForUser.map((m) => m.text)).toEqual(['Please confirm the hooks may run before each turn.']);
    expect(notices(reply).map((n) => n.text)).toEqual([
      "2 things this reply wrote for the project were not sent or applied (this reply's project card says why), so Harness Relay asked @Alice to write them again.",
    ]);
  });

  it('wakes the chat its messages name once, after the run that asks, with what it wrote then too', async () => {
    const { hooks, compare } = reviewed({ review: false });
    summarizes(
      '<task-message to="Compare">Part B: the hooks run before each turn.</task-message>',
      `Done.\n\n<task-message to="Compare">Part A.</task-message>\n<task-message to="Compare">${SUMMARY}</task-message>`,
    );
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    await vi.waitFor(() => expect(alice()).toHaveLength(3));
    await finish(compare.id);
    // Hooks, the run that asks, then Compare once, with both messages.
    expect(alice()).toHaveLength(3);
    const woken = alice()[2]!;
    expect(woken.prompt.startsWith(REPAIR)).toBe(false);
    expect(woken.prompt).toContain('Part A.');
    expect(woken.prompt).toContain('Part B: the hooks run before each turn.');
  });

  it('settles a turn that fails after its blocks were applied as its end would: the chat its messages name woken, what was not done told, each block once', async () => {
    const { hooks, compare } = reviewed({ review: false });
    summarizes(
      undefined,
      `Done.\n\n- <task-message to="Compare">In a list.</task-message>\n\n<task-message to="Compare">Part A.</task-message>\n<task-message to="Compare">${SUMMARY}</task-message>`,
    );
    // Harness Relay itself fails once the reply's blocks were taken, before it is asked again.
    vi.spyOn(orchestrator as unknown as { takeHandoffs: () => boolean }, 'takeHandoffs').mockImplementationOnce(() => {
      throw new Error('boom');
    });
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    await vi.waitFor(() => expect(alice()).toHaveLength(2));
    await finish(compare.id);
    // Not asked again; Compare woken with what was sent.
    expect(alice()[1]!.prompt.startsWith(REPAIR)).toBe(false);
    expect(alice()[1]!.prompt).toContain('Part A.');
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(reply.status).toBe('error');
    // Each block has its one line: the stray found once, though it stays in the text.
    expect(taskPart(reply).actions.map((a) => [a.kind, a.kind === 'unapplied' ? a.reason : 'status' in a ? a.status : undefined])).toEqual([
      ['unapplied', 'malformed'],
      ['message', 'sent'],
      ['message', 'skipped'],
    ]);
    expect(textOf(reply)).toContain('- <task-message to="Compare">In a list.</task-message>');
    const told = notices(reply);
    expect(told.map((n) => n.text)).toEqual([
      "2 things @Alice's reply wrote for the project were not sent or applied (this reply's project card says why). @Alice is told at its next turn; to have them written again now, say so here.",
    ]);
    expect(told[0]!.forAgent).toContain('Harness Relay did not send or apply 2 project blocks of your last reply.');
  });

  it('asks again when a share reaches no project folder: told not to point the other tasks to its files, which wait for what it sends instead', async () => {
    const { hooks, compare } = reviewed({ review: false });
    summarizes(
      '<task-message to="Compare">The summary, in short: hooks run before each turn.</task-message>',
      'Done.\n\n<task-message to="Compare">The summary is in summary.md.</task-message>\n<task-share>Wrote summary.md.</task-share>',
    );
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    await vi.waitFor(() => expect(alice()).toHaveLength(3));
    await finish(compare.id);
    const [, again, woken] = alice();
    expect(again!.prompt).toContain(
      "- Your <task-share> block shared nothing: this chat does not work in the project's folder (or the project has none). The other tasks cannot see the files it held",
    );
    // No folder to share with: a longer result goes in several messages, never a file.
    expect(again!.prompt).toContain('send a longer result in several messages');
    expect(again!.prompt).not.toContain('in a file shared with the project');
    // Compare, woken once after that run, has both.
    expect(woken!.prompt).toContain('The summary is in summary.md.');
    expect(woken!.prompt).toContain('The summary, in short: hooks run before each turn.');
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(taskPart(reply).actions.map((a) => a.kind)).toEqual(['message', 'share', 'message']);
    expect(notices(reply).map((n) => n.text)).toEqual([ASKED]);
  });

  it('tells its writer of a block the run asking for cards alone wrote before it failed', async () => {
    const { hooks } = reviewed({ review: false, permission: 'edit' });
    writesScript();
    summarizes(undefined, 'Wrote download.py.');
    fake.inTurn = async (_name, o) => {
      if (!o.prompt.startsWith(REPAIR)) return;
      o.onEvent({ type: 'text', text: '<task-message to="Compare">Use download.py.</task-message>' });
      throw new Error('CLI crashed');
    };
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    expect(alice()[1]!.prompt).toContain('reads $RELAY_SECRETS_FILE, but no fixed command runs it');
    expect(alice()[1]!.prompt).not.toContain('project blocks of yours');
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(taskPart(reply).actions).toEqual([
      { kind: 'unapplied', block: 'message', reason: 'unfinished', to: 'Compare', text: 'Use download.py.' },
    ]);
    const told = notices(reply).find((n) => n.forAgent?.startsWith('Harness Relay did not send or apply'));
    expect(told?.text).toBe(TOLD);
    expect(told?.forAgent).toContain('Your <task-message> block to "Compare" was not sent: the reply did not finish.');
  });

  it('owes nothing more once its turn settled the blocks: a failure after that takes no block twice', async () => {
    const { hooks, compare } = reviewed({ review: false });
    summarizes(
      '<task-message to="Compare">Part B.</task-message>',
      'Done.\n\n- <task-message to="Compare">In a list.</task-message>\n\n<task-message to="Compare">Part A.</task-message>',
    );
    // Harness Relay itself fails after the chats were woken and the rest was said.
    vi.spyOn(orchestrator as unknown as { fillGaps: () => boolean }, 'fillGaps').mockImplementationOnce(() => {
      throw new Error('boom');
    });
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    await vi.waitFor(() => expect(alice()).toHaveLength(3));
    await finish(compare.id);
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(reply.status).toBe('error');
    expect(taskPart(reply).actions.map((a) => [a.kind, a.kind === 'unapplied' ? a.reason : 'status' in a ? a.status : undefined])).toEqual([
      ['unapplied', 'malformed'],
      ['message', 'sent'],
      ['message', 'sent'],
    ]);
    expect(notices(reply).map((n) => n.text)).toEqual([ASKED]);
    // Compare woken once, with both.
    expect(alice()[2]!.prompt).toContain('Part A.');
    expect(alice()[2]!.prompt).toContain('Part B.');
  });

  it('keeps a reply’s blocks in its text until they are applied: one that fails on the way is said not applied and told', async () => {
    const { hooks, compare } = reviewed({ review: false });
    summarizes(undefined, 'Done.\n\n<task-message to="Compare">Ready.</task-message>');
    // Reading the chat's secrets fails as its blocks are taken.
    vi.spyOn(orchestrator as unknown as { threadSecrets: () => Promise<string[]> }, 'threadSecrets').mockRejectedValueOnce(
      new Error('boom'),
    );
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(reply.status).toBe('error');
    expect(textOf(reply)).toBe('Done.');
    expect(taskPart(reply).actions).toEqual([{ kind: 'unapplied', block: 'message', reason: 'unfinished', to: 'Compare', text: 'Ready.' }]);
    expect(notices(reply).map((n) => n.text)).toEqual([TOLD]);
    expect(store.taskMessages('g', 'all')).toEqual([]);
    await finish(compare.id);
    expect(alice()).toHaveLength(1);
  });

  it('tells what was not done when waking the chats fails as the turn ends, and wakes none twice', async () => {
    const { hooks } = reviewed({ review: false });
    summarizes(`<task-message to="Compare">${SUMMARY}!</task-message>`);
    const wakes = vi.spyOn(orchestrator as unknown as { wakeRecipients: () => void }, 'wakeRecipients').mockImplementationOnce(() => {
      throw new Error('boom');
    });
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks, then tell Compare'));
    await finish(hooks.id);
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(reply.status).toBe('error');
    expect(wakes).toHaveBeenCalledTimes(1);
    expect(notices(reply).map((n) => n.text)).toEqual([ASKED, TOLD]);
  });

  it('wakes at startup a chat a project message by name waits for, which Harness Relay stopping kept from waking', async () => {
    const { hooks, compare } = reviewed({ review: false });
    summarizes(undefined, 'Done.\n\n<task-message to="Compare">Ready: summary.</task-message>');
    // Harness Relay stops before the chat is woken.
    const wake = vi.spyOn(orchestrator, 'wakeThread').mockReturnValue(false);
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    wake.mockRestore();
    expect(alice()).toHaveLength(1);
    // At startup, in no request's language: in the language of the reply that sent it.
    await orchestrator.resumeInterrupted();
    await vi.waitFor(() => expect(alice()).toHaveLength(2));
    await finish(compare.id);
    expect(alice()[1]!.prompt).toContain('Ready: summary.');
    expect(textOf(store.get(compare.id)!.messages.find((m) => m.taskWake)!)).toBe(
      'The project "Context" has new messages for this chat: read them first, then carry on.',
    );
    // Taken: a second start wakes nothing.
    await orchestrator.resumeInterrupted();
    await finish(compare.id);
    expect(alice()).toHaveLength(2);
  });

  it("asks again in an automation's run too, nobody watching it", async () => {
    const { hooks } = reviewed({ review: false });
    hooks.schedule = {
      text: 'Sum up the hooks.',
      repeat: { kind: 'interval', hours: 1 },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 0,
    };
    store.saveSchedule(hooks);
    summarizes('<task-message to="Compare">In short: the hooks run before each turn.</task-message>');
    expect((await withLang('en', () => orchestrator.sendScheduled(hooks.id))).result).toBe('sent');
    await finish(hooks.id);
    // Its run, then the one that asks, in the same session.
    expect(alice()[1]!.prompt.startsWith(REPAIR)).toBe(true);
    expect(alice()[1]!.sessionId).toBe('session-Alice');
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(taskPart(reply).actions.at(-1)).toEqual({
      kind: 'message',
      to: 'Compare',
      text: 'In short: the hooks run before each turn.',
      status: 'sent',
    });
  });

  it("blocks the command cards an automation's run writes when asked again, as those of its reply", async () => {
    const { hooks } = reviewed({ review: false });
    // Read as on a Mac on every system (native Windows blocks them for its own reason).
    orchestrator.fixedCommandDeps = { ...orchestrator.fixedCommandDeps, platform: 'darwin' };
    orchestrator.interactiveDeps = { ...orchestrator.interactiveDeps, platform: 'darwin' };
    hooks.schedule = {
      text: 'Sum up the hooks.',
      repeat: { kind: 'interval', hours: 1 },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 0,
    };
    store.saveSchedule(hooks);
    summarizes(
      [
        '<task-message to="Compare">In short: the hooks run before each turn.</task-message>',
        '<command name="post">python3 post.py</command>',
        '<interactive>gcloud auth login --no-launch-browser</interactive>',
      ].join('\n\n'),
    );
    expect((await withLang('en', () => orchestrator.sendScheduled(hooks.id))).result).toBe('sent');
    await finish(hooks.id);
    expect(alice()[1]!.prompt.startsWith(REPAIR)).toBe(true);
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    const cards = reply.parts.filter((p) => p.type === 'command' || p.type === 'interactive');
    expect(cards.map((p) => [p.type, 'blocked' in p ? p.blocked : undefined])).toEqual([
      ['command', 'automation'],
      ['interactive', 'automation'],
    ]);
  });

  it('tells its writer at its next turn, unasked, when its CLI kept no session to ask in', async () => {
    const { hooks } = reviewed();
    summarizes('never asked');
    const run = runners.claude.run;
    runners.claude.run = async (o) => ({ ...(await run(o)), sessionId: undefined });
    try {
      await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
      await finish(hooks.id);
    } finally {
      runners.claude.run = run;
    }
    expect(alice()).toHaveLength(1);
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(notices(reply).map((n) => n.text)).toEqual([TOLD]);
    expect(notices(reply)[0]!.forAgent).toMatch(/Your message to "Compare" was 8892 characters/);
  });

  it('asks for the cards a reply left out and its blocks not sent in one run, whose pass token beside a block answers the cards alone', async () => {
    const { hooks } = reviewed({ review: false, permission: 'edit' });
    // A script that reads its secrets as a fixed command's does, with no command proposed: a card left out.
    writesScript();
    summarizes(
      '<task-message to="Compare">In short: the hooks run before each turn.</task-message>\n[PASS]',
      `Wrote download.py.\n\n<task-message to="Compare">${SUMMARY}</task-message>`,
    );
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    const [, again] = alice();
    expect(again!.prompt).toContain('reads $RELAY_SECRETS_FILE, but no fixed command runs it');
    expect(again!.prompt).toContain('It did not send or apply these project blocks of yours either.');
    expect(again!.prompt).toContain('- Your message to "Compare" was 8892 characters');
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    expect(taskPart(reply).actions.at(-1)).toEqual({
      kind: 'message',
      to: 'Compare',
      text: 'In short: the hooks run before each turn.',
      status: 'sent',
    });
    // Its pass token answered the cards: no note of a script without its command, nor of a block still not sent.
    expect(notices(reply).map((n) => n.text)).toEqual([
      'This reply left out a card it needs, so Harness Relay asked @Alice for it.',
      ASKED,
    ]);
    expect(textOf(reply)).toBe('Wrote download.py.');
  });

  it('keeps the note that it asked for the cards when the run that asks passed but wrote a project block, on the reply’s card from before', async () => {
    const { hooks } = reviewed({ review: false, permission: 'edit' });
    writesScript();
    summarizes(
      '<task-message to="Compare">FYI: download.py is not a fixed command.</task-message>\n[PASS]',
      'Wrote download.py.\n\n<task-card status="todo">Fetch the data</task-card>',
    );
    await withLang('en', () => orchestrator.send(hooks.id, 'Sum up the hooks'));
    await finish(hooks.id);
    const reply = agentMessages(store.get(hooks.id)!).at(-1)!;
    // One card for the reply, its line from that run added to it.
    expect(reply.parts.filter((p) => p.type === 'task')).toHaveLength(1);
    expect(taskPart(reply).actions.map((a) => a.kind)).toEqual(['card', 'message']);
    expect(notices(reply).map((n) => n.text)).toEqual(['This reply left out a card it needs, so Harness Relay asked @Alice for it.']);
  });
});

describe('the lead agent plans a new project’s chats', () => {
  it('proposes them for the user’s review, kept with the project, and starts the ones the user keeps', async () => {
    settings.setDefaultCwd(project);
    const g = taskGroup();
    fake.draftReply = json(PLAN);
    orchestrator.planProject(g, 'review');
    expect(store.taskPlan(g)).toMatchObject({ state: 'planning', mode: 'review' });
    await vi.waitFor(() => expect(store.taskPlan(g)?.state).toBe('proposed'));
    expect(store.taskPlan(g)).toMatchObject({ mode: 'review', direction: PLAN.direction, threads: PLAN.threads });
    expect(store.taskBoard(g)?.plan?.state).toBe('proposed');
    const drafter = calls.find((c) => c.name === 'drafter')!;
    expect(drafter).toMatchObject({ permission: 'read-only', freshState: true });
    expect(drafter.prompt).toContain('<project name="Launch">');
    expect(drafter.prompt).toContain('Ship v2');

    // The user keeps the second chat: in the project, with what it handles, its first message theirs.
    const [id] = await orchestrator.startPlannedThreads(g, [PLAN.threads[1]!], false);
    await finish(id!);
    expect(store.taskThreads(g).map((th) => [th.title, th.purpose])).toEqual([['Build the page', 'Builds the game page']]);
    // The chat it depended on was left out: it depends on nothing.
    expect(store.taskThreads(g)[0]!.dependsOn).toBeUndefined();
    const chat = store.get(id!)!;
    expect(chat.settings).toMatchObject({ autoTeam: true, autoConfirm: true, cwd: project });
    const first = chat.messages.find((m) => m.author.kind === 'user')!;
    expect(textOf(first)).toBe('Build the page from the rules');
    expect(first.suggested).toBeUndefined();
  });

  it('gives the lead, a replan and a manually started chat their own temporary copy of the goal files', async () => {
    const g = taskGroup();
    const bytes = Buffer.from('original brief');
    const attachments = decodeAttachments([{ name: 'sources', files: [{ path: 'nested/brief.txt', data: bytes.toString('base64') }] }]);
    store.setTaskGroup(g, true, undefined, Date.now(), { attachments });
    const sourcePath = (prompt: string) => {
      const entry = prompt.split('\n').find((line) => line.startsWith('{"name":"sources"'));
      expect(entry).toBeDefined();
      return (JSON.parse(entry!) as { path: string }).path;
    };
    fake.draftReply = json(PLAN);
    for (const request of ['', 'Please revise the plan']) {
      calls.length = 0;
      let release!: () => void;
      fake.draftGate = new Promise((resolve) => (release = resolve));
      orchestrator.planProject(g, 'review', request);
      try {
        await vi.waitFor(() => expect(calls.some((c) => c.name === 'drafter')).toBe(true));
        const lead = calls.find((c) => c.name === 'drafter')!;
        const path = sourcePath(lead.prompt);
        expect(lead.permission).toBe('read-only');
        expect(readFileSync(join(path, 'nested/brief.txt'))).toEqual(bytes);
        expect(path.startsWith(lead.cwd!)).toBe(true);
      } finally {
        release();
      }
      await vi.waitFor(() => expect(store.taskPlan(g)?.state).toBe('proposed'));
      expect(existsSync(sourcePath(calls.find((c) => c.name === 'drafter')!.prompt))).toBe(false);
    }

    const chat = conversation({ mode: 'relay', permission: 'edit' });
    store.moveToGroup(chat.id, g);
    const opened: string[] = [];
    const denied: Record<string, string[][]> = {};
    fake.inTurn = async (name, options) => {
      const path = sourcePath(options.prompt);
      opened.push(path);
      (denied[name] ??= []).push([...(options.protectedPaths ?? [])]);
      expect(readFileSync(join(path, 'nested/brief.txt'))).toEqual(bytes);
      expect(options.readDirs?.some((d) => path.startsWith(d))).toBe(true);
      expect(options.addDirs?.some((d) => path.startsWith(d))).toBeFalsy();
      // Even a full-access CLI altering its private copy cannot change another run's inputs.
      writeFileSync(join(path, 'nested/brief.txt'), 'changed');
    };
    for (const message of ['@Alice inspect the brief', '@Alice check the brief again']) {
      await orchestrator.send(chat.id, message);
      await finish(chat.id);
      expect(agentMessages(store.get(chat.id)!).at(-1)?.status).toBe('done');
      expect(existsSync(opened.at(-1)!)).toBe(false);
    }
    expect(new Set(opened).size).toBe(2);
    // A member's runs keep one slot of copies while the server runs: what they are denied stays the same from turn to
    // turn, so a CLI that keeps the sandbox its session was made with (Grok, Muse Code) resumes it.
    expect(denied.Alice).toHaveLength(2);
    expect(denied.Alice![1]).toEqual(denied.Alice![0]);
    const aliceSlot = resolve(opened[0]!, '../../..');
    expect(resolve(opened[1]!, '../../..')).toBe(aliceSlot);
    // Another member's runs have their own: never Alice's copies.
    await orchestrator.send(chat.id, '@Bob read the brief too');
    await finish(chat.id);
    expect(denied.Bob).toHaveLength(1);
    const bobSlot = resolve(opened.at(-1)!, '../../..');
    expect(bobSlot).not.toBe(aliceSlot);
    // Each kept from the other's, where a sandbox takes read rules (`agentProtectedReads()` gives none on Windows).
    if (process.platform !== 'win32') {
      expect(denied.Alice![0]!.length).toBeGreaterThan(0);
      expect(coveredBy(denied.Alice![0]!, aliceSlot)).toBe(false);
      expect(denied.Bob![0]).not.toEqual(denied.Alice![0]);
      expect(coveredBy(denied.Bob![0]!, aliceSlot)).toBe(true);
      expect(coveredBy(denied.Alice![0]!, bobSlot)).toBe(true);
    }
    store.moveToGroup(chat.id, null);
    fake.inTurn = undefined;
    calls.length = 0;
    await orchestrator.send(chat.id, '@Alice continue');
    await finish(chat.id);
    expect(calls.find((c) => c.name === 'Alice')!.prompt).not.toContain('{"name":"sources"');
  });

  it('starts them at once with auto, as the lead agent’s words, then forgets the plan', async () => {
    settings.setDefaultCwd(project);
    const g = taskGroup();
    fake.draftReply = json(PLAN);
    orchestrator.planProject(g, 'auto');
    await vi.waitFor(() => expect(store.taskThreads(g)).toHaveLength(2));
    await vi.waitFor(() => expect(store.taskPlan(g)).toBeUndefined());
    for (const th of store.taskThreads(g)) await finish(th.id);
    // In the plan's order, though made at once.
    expect(store.taskThreads(g).map((th) => th.title)).toEqual(['Write the rules', 'Build the page']);
    for (const th of store.taskThreads(g)) {
      expect(store.get(th.id)!.messages.find((m) => m.author.kind === 'user')).toMatchObject({ suggested: true });
    }
    // What the plan said each chat depends on, on the board from the start.
    const byTitle = new Map(store.taskThreads(g).map((th) => [th.title, th]));
    expect(byTitle.get('Build the page')!.dependsOn).toEqual([byTitle.get('Write the rules')!.id]);
    expect(byTitle.get('Write the rules')!.dependsOn).toBeUndefined();
    // Every chat is in the project before the first one starts: each one's team is designed knowing the other.
    const designs = calls.filter((c) => c.name === 'lead');
    expect(designs).toHaveLength(2);
    for (const [self, other] of [
      ['Write the rules', 'Build the page'],
      ['Build the page', 'Write the rules'],
    ]) {
      const design = designs.find((c) => c.prompt.includes(`<this_chat>\n- "${self}"`))!;
      expect(design.prompt).toContain(`<other_chats>\n- "${other}"`);
    }
  });

  it('retries an interrupted batch with the same chats and only the missing opening, including after a lost success response', async () => {
    settings.setDefaultCwd(project);
    const g = taskGroup();
    store.setTaskPlan(g, { state: 'proposed', mode: 'auto', version: 'v1', threads: PLAN.threads, at: 1 });
    const send = orchestrator.send.bind(orchestrator);
    const lost = vi.spyOn(orchestrator, 'send').mockImplementationOnce(async (...args) => {
      await send(...args);
      throw new Error('interrupted after recording the first message');
    });
    await expect(orchestrator.startPlannedThreads(g, PLAN.threads, true, 'v1')).rejects.toThrow('interrupted');
    const saved = store.storedTaskPlan(g)!;
    const ids = saved.launch!.ids;
    expect(store.taskPlan(g)).toMatchObject({ state: 'proposed', retryStart: true, version: 'v1' });
    expect(store.taskThreads(g)).toHaveLength(2);
    await finish(ids[0]!);
    // A process that stopped outright leaves the same durable batch, still marked as starting.
    store.setTaskPlan(g, { ...saved, state: 'starting' });
    store.recoverTaskPlans();
    expect(store.taskPlan(g)).toMatchObject({ state: 'proposed', retryStart: true });
    await expect(orchestrator.startPlannedThreads(g, [PLAN.threads[0]!], false, 'v1')).rejects.toMatchObject({ status: 409 });
    await expect(orchestrator.startPlannedThreads(g, PLAN.threads, false, 'v1')).resolves.toEqual(ids);
    await finish(ids[1]!);
    await expect(orchestrator.startPlannedThreads(g, PLAN.threads, false, 'v1')).resolves.toEqual(ids);
    expect(lost).toHaveBeenCalledTimes(2);
    expect(store.taskBoard(g)?.plan).toBeUndefined();
    for (const [i, id] of ids.entries()) {
      const openers = store.get(id)!.messages.filter((m) => m.author.kind === 'user');
      expect(openers).toHaveLength(1);
      expect(openers[0]).toMatchObject({ suggested: true, parts: [{ type: 'text', text: PLAN.threads[i]!.message }] });
    }
    lost.mockRestore();
  });

  it('starts them in the project’s folder on Approve for me, whatever the default folder allows, each team in its own worktree', async () => {
    // The default folder holds Harness Relay's data, where edit mode is refused: the project's folder is not.
    settings.setDefaultCwd(process.env.RELAY_DATA_DIR!);
    const g = taskGroup();
    const root = join(project, 'planned-game');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'README.md'), 'game\n');
    store.setTaskRoot(g, await projectRoot(root));
    // Independent threads so both start immediately in parallel worktrees (a dependent thread pauses at the share gate
    // while upstream holds unshared worktree changes).
    fake.draftReply = json({ ...PLAN, threads: PLAN.threads.map(({ dependsOn: _, ...th }) => th) });
    orchestrator.planProject(g, 'auto');
    await vi.waitFor(() => expect(store.taskThreads(g)).toHaveLength(2));
    await vi.waitFor(() => expect(store.taskPlan(g)).toBeUndefined());
    for (const th of store.taskThreads(g)) await finish(th.id);
    for (const th of store.taskThreads(g)) {
      expect(th.folder).toBe(true);
      const chat = store.get(th.id)!;
      expect(chat.settings).toMatchObject({ cwd: root, permission: 'edit', approvals: 'auto' });
      expect(chat.worktrees[TEAM_WORKTREE]?.[0]?.root).toBe(root);
    }
    expect(existsSync(join(root, 'Alice.txt'))).toBe(false);
  });

  it('keeps why it could not plan, and a plan set aside stops the lead agent and is forgotten', async () => {
    const g = taskGroup();
    fake.draftFail = 'the model is busy';
    orchestrator.planProject(g, 'review');
    await vi.waitFor(() => expect(store.taskPlan(g)?.state).toBe('failed'));
    expect(store.taskPlan(g)?.error).toContain('the model is busy');

    fake.draftFail = undefined;
    fake.draftGate = new Promise(() => undefined);
    orchestrator.planProject(g, 'review');
    await vi.waitFor(() => expect(calls.filter((c) => c.name === 'drafter')).toHaveLength(2));
    orchestrator.dropProjectPlan(g);
    expect(store.taskPlan(g)).toBeUndefined();
    await vi.waitFor(() => expect(calls.findLast((c) => c.name === 'drafter')?.aborted).toBe(true));
    // Made a plain group again, a plan kept with it goes too.
    store.setTaskPlan(g, { state: 'proposed', mode: 'review', threads: PLAN.threads, at: 1 });
    store.setTaskGroup(g, false);
    expect(store.taskPlan(g)).toBeUndefined();
  });
});

/** The team's worktree of the project's folder a chat works in (docs/architecture.md, "Project folders"). */
const teamWorktree = (convId: string, root: string) => store.get(convId)!.worktrees[TEAM_WORKTREE]?.find((w) => w.root === root);

describe('a project’s folder in team runs', () => {
  it('runs each chat’s team in its own worktree of the project’s folder, told of the project’s, and keeps the other chats’ worktrees and the project’s secret files from it', async () => {
    const g = taskGroup();
    const root = join(project, 'game');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'README.md'), 'game\n');
    writeFileSync(join(root, '.env'), 'API_TOKEN=x\n');
    store.setTaskRoot(g, await projectRoot(root));
    const rules = conversation({ mode: 'relay', permission: 'edit', extraCwds: [join(project, 'elsewhere')] });
    const page = conversation({ mode: 'relay', permission: 'edit' });
    page.agents = [{ id: 'b', name: 'Bob', provider: 'claude', role: 'You are Bob.' }];
    store.saveMeta(page);
    for (const c of [rules, page]) {
      store.moveToGroup(c.id, g);
      expect(await orchestrator.giveProjectFolder(c.id, root)).toBe(true);
      // The project's folder alone, and no worktree made yet: nothing of its own to bring.
      expect(store.get(c.id)!.settings).toMatchObject({ cwd: root });
      expect(store.get(c.id)!.settings.extraCwds).toBeUndefined();
      expect(teamWorktree(c.id, root)).toBeUndefined();
    }
    // Asked again, nothing changes: it works in the project's folder already.
    expect(await orchestrator.giveProjectFolder(rules.id, root)).toBe(false);

    await orchestrator.send(page.id, '@Bob build the page');
    await finish(page.id);
    await orchestrator.send(rules.id, '@Alice write the rules');
    await finish(rules.id);
    const turn = calls.find((c) => c.name === 'Alice')!;
    const own = teamWorktree(rules.id, root)!;
    expect(turn.cwd).toBe(own.path);
    expect(existsSync(join(own.path, '.env'))).toBe(false);
    expect(existsSync(join(own.path, '.git', 'objects', 'info', 'alternates'))).toBe(false);
    expect(readFileSync(join(own.path, 'README.md'), 'utf8')).toBe('game\n');
    // What its members wrote is in its worktree, not the project's folder, until it is shared.
    expect(existsSync(join(own.path, 'Alice.txt'))).toBe(true);
    expect(existsSync(join(root, 'Alice.txt'))).toBe(false);
    const theirs = join(process.env.RELAY_DATA_DIR!, 'worktrees', page.id);
    const kept = store.getGroup(g)!.task!.root!;
    if (process.platform === 'win32') {
      // None on Windows, as the runs' other protected paths: no sandbox there reads them. Nor is the project's
      // folder read without asking there, where nothing would keep its secret files from Claude Code's Read tool.
      expect(turn.protectedPaths).toBeUndefined();
      expect(turn.readDirs ?? []).not.toContain(kept);
    } else {
      expect(turn.protectedPaths).toEqual(expect.arrayContaining([theirs, join(root, '.env'), join(root, '.git'), repoStore(root)]));
      expect(turn.protectedPaths!.some((p) => own.path.startsWith(p))).toBe(false);
      // The project's folder is read without asking, its secret files and git folder still kept from the run.
      expect(turn.readDirs).toContain(kept);
    }
    expect(turn.prompt).toContain(`Files: the project's folder is "${root}"; you may read it, but never write in it.`);
    expect(turn.prompt).toContain("It is this chat's working directory, but your team works in its own git worktree of it");
    expect(turn.prompt).toContain('so read what the project holds there, in your worktree, rather than in the project');
    expect(turn.systemPrompt).toContain("This chat is one of a project's chats, which never write in the project's folder");
    // Its working directory stays the project's folder: nor changed, nor joined by another.
    await expect(withLang('en', () => orchestrator.applyAgentWork(rules.id, TEAM_WORKTREE))).rejects.toMatchObject({ status: 409 });
  });

  it('tells a read-only chat in the project’s folder that it reads there, with no worktree of its own to read', async () => {
    const g = taskGroup();
    const root = join(project, 'read-game');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'README.md'), 'game\n');
    store.setTaskRoot(g, await projectRoot(root));
    const conv = conversation({ mode: 'relay', permission: 'read-only' });
    store.moveToGroup(conv.id, g);
    expect(await orchestrator.giveProjectFolder(conv.id, root)).toBe(true);
    await orchestrator.send(conv.id, '@Alice read the rules');
    await finish(conv.id);
    const turn = calls.find((c) => c.cwd === root && c.name === 'Alice')!;
    // It reads the project's folder itself: no team worktree is made for a team that only reads.
    expect(turn.cwd).toBe(root);
    expect(teamWorktree(conv.id, root)).toBeUndefined();
    expect(turn.prompt).toContain(`Files: the project's folder is "${root}"; you may read it, but never write in it.`);
    expect(turn.prompt).toContain("It is this chat's working directory, which this chat's team may only read");
    expect(turn.prompt).not.toContain('in your worktree');
  });

  it.skipIf(process.platform === 'win32')(
    'keeps every secret file of the project from a run, at any depth, and what it could not look through whole, saying so',
    async () => {
      const g = taskGroup();
      const root = join(project, 'deep-game');
      const deep = join(root, 'services', 'api', 'config', 'prod', 'eu');
      mkdirSync(deep, { recursive: true });
      mkdirSync(join(root, 'app', '[id]'), { recursive: true });
      writeFileSync(join(root, 'README.md'), 'game\n');
      // An ordinary folder, which the team's worktree has too (the secret files' folders it has not).
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'src', 'game.ts'), 'export {};\n');
      writeFileSync(join(deep, '.env'), 'API_TOKEN=deep\n');
      writeFileSync(join(root, 'app', '[id]', 'api-key.ts'), 'export {};\n');
      store.setTaskRoot(g, await projectRoot(root));
      // A team check too: its protected paths found by a walk of the team's worktree, cut short with the other.
      const chat = conversation({ mode: 'relay', permission: 'edit', checks: { protectedPaths: ['*.pem'] } });
      store.moveToGroup(chat.id, g);
      await orchestrator.giveProjectFolder(chat.id, root);
      const noticesOf = () =>
        agentMessages(store.get(chat.id)!)
          .flatMap((m) => m.parts)
          .flatMap((p) => (p.type === 'notice' ? [p.text] : []));

      await withLang('en', () => orchestrator.send(chat.id, '@Alice write the rules'));
      await finish(chat.id);
      const first = calls.filter((c) => c.name === 'Alice').at(-1)!;
      // Six folders down, and one a rule would read as a pattern through its nearest folder that is not, which the
      // user is told is kept whole, and why.
      expect(first.protectedPaths).toEqual(expect.arrayContaining([join(deep, '.env'), join(root, 'app')]));
      expect(first.protectedPaths!.some((p) => p.includes('['))).toBe(false);
      expect(noticesOf()).toEqual([
        expect.stringMatching(
          /^This turn cannot read 1 folder of the project at all \(app\): some hold secret files a sandbox cannot be told/,
        ),
      ]);

      // A walk cut short: what it did not read is kept from the run whole, the deep secret with it, and the user is told.
      setTreeScanLimits({ entries: 2 });
      try {
        await withLang('en', () => orchestrator.send(chat.id, '@Alice go on'));
        await finish(chat.id);
      } finally {
        setTreeScanLimits();
      }
      const second = calls.filter((c) => c.name === 'Alice').at(-1)!;
      expect(coveredBy(second.protectedPaths!, join(deep, '.env'))).toBe(true);
      expect(coveredBy(second.protectedPaths!, join(root, 'app', '[id]', 'api-key.ts'))).toBe(true);
      // The folders named as the user knows them, from the project's folder, and why.
      const told = noticesOf().slice(1).join('\n');
      expect(told).toMatch(
        /This turn cannot read \d+ folders? of the project at all \((app|services|src)[^)]*\): looking through them for secret files took too long/,
      );
      expect(told).toMatch(
        /This turn cannot write in \d+ folders? \(src\): looking through them for the team checks' protected paths took too long/,
      );
      expect(told).not.toContain(root);
      const afterCut = noticesOf().length;
      expect(afterCut).toBe(3);

      // Told once while it stays so: the same again says nothing new.
      setTreeScanLimits({ entries: 2 });
      try {
        await withLang('en', () => orchestrator.send(chat.id, '@Alice and again'));
        await finish(chat.id);
      } finally {
        setTreeScanLimits();
      }
      expect(noticesOf()).toHaveLength(afterCut);
      // Walked whole again: only the folder kept whole for its pattern, told again as it changed; the guard's went.
      await withLang('en', () => orchestrator.send(chat.id, '@Alice finish'));
      await finish(chat.id);
      expect(noticesOf().slice(afterCut)).toEqual([expect.stringMatching(/^This turn cannot read 1 folder of the project at all \(app\)/)]);
      // The reply that told it is retried, and so gone: the new reply tells it again, as it still holds.
      await withLang('en', () => orchestrator.retry(chat.id, agentMessages(store.get(chat.id)!).at(-1)!.id));
      await finish(chat.id);
      expect(noticesOf().slice(afterCut)).toEqual([expect.stringMatching(/^This turn cannot read 1 folder of the project at all \(app\)/)]);
      expect(
        agentMessages(store.get(chat.id)!)
          .at(-1)!
          .parts.some((p) => p.type === 'notice'),
      ).toBe(true);
    },
  );

  // (No project denials on native Windows, where no sandbox reads them.)
  it.skipIf(process.platform === 'win32')(
    'counts the other chats’ folders and the project’s git folders against what a run is told of its secret files',
    async () => {
      const g = taskGroup();
      const root = join(project, 'budget-game');
      for (const [dir, file] of [
        ['a', '.env'],
        ['a', '.env.local'],
        ['b', '.env'],
        ['b', '.env.local'],
      ]) {
        mkdirSync(join(root, dir), { recursive: true });
        writeFileSync(join(root, dir, file), 'T=1\n');
      }
      store.setTaskRoot(g, await projectRoot(root));
      const sibling = conversation({ mode: 'relay', permission: 'edit' });
      store.moveToGroup(sibling.id, g);
      const chat = conversation({ mode: 'relay', permission: 'edit' });
      store.moveToGroup(chat.id, g);
      await orchestrator.giveProjectFolder(chat.id, root);
      // Three paths: the git folders (two at least) and the sibling's folder leave one, the project's folder whole.
      setTreeScanLimits({ paths: { secrets: 3 } });
      try {
        await withLang('en', () => orchestrator.send(chat.id, '@Alice look'));
        await finish(chat.id);
      } finally {
        setTreeScanLimits();
      }
      const run = calls.filter((c) => c.name === 'Alice').at(-1)!;
      expect(run.protectedPaths).toContain(root);
      // Kept whole, it is never also given to read: a deny rule and an allow rule for the same folder.
      expect(run.readDirs ?? []).not.toContain(store.getGroup(g)!.task!.root!);
      expect(run.protectedPaths).not.toContain(join(root, 'a'));
      expect(
        agentMessages(store.get(chat.id)!)
          .flatMap((m) => m.parts)
          .some((p) => p.type === 'notice' && /^This turn cannot read 1 folder of the project at all \(budget-game\)/.test(p.text)),
      ).toBe(true);
    },
  );

  // (Claude Code takes no guard names on native Windows: there neither member is told.)
  it.skipIf(process.platform === 'win32')(
    'tells the guard’s folders kept whole only to a member whose CLI takes its names, and leaves it told for the others',
    async () => {
      const saved = runners.antigravity;
      runners.antigravity = { ...runners.claude, provider: 'antigravity' };
      setTreeScanLimits({ entries: 2 });
      try {
        const cwd = join(project, 'guarded');
        for (const sub of ['src', 'lib', 'docs']) mkdirSync(join(cwd, sub, 'inner'), { recursive: true });
        const chat = conversation({ mode: 'relay', permission: 'edit', cwd, checks: { protectedPaths: ['*.pem'] } });
        chat.agents = [
          { id: 'a', name: 'Alice', provider: 'claude', role: '' },
          { id: 'b', name: 'Bob', provider: 'antigravity', role: '' },
        ];
        store.saveMeta(chat);
        const noticesOf = (name: string) =>
          agentMessages(store.get(chat.id)!)
            .filter((m) => m.agentName === name)
            .flatMap((m) => m.parts)
            .flatMap((p) => (p.type === 'notice' && p.text.startsWith('This turn cannot write') ? [p.text] : []));
        // Antigravity keeps to the guard's patterns its own way: the folders the walk did not read are nothing to it.
        await withLang('en', () => orchestrator.send(chat.id, '@Bob look'));
        await finish(chat.id);
        expect(noticesOf('Bob')).toEqual([]);
        // Claude Code takes its names, these folders among them: told.
        await withLang('en', () => orchestrator.send(chat.id, '@Alice look'));
        await finish(chat.id);
        expect(noticesOf('Alice')).toHaveLength(1);
        // Bob's turn again leaves what Alice was told as it was: she is not told it again.
        await withLang('en', () => orchestrator.send(chat.id, '@Bob again'));
        await finish(chat.id);
        await withLang('en', () => orchestrator.send(chat.id, '@Alice again'));
        await finish(chat.id);
        expect(noticesOf('Alice')).toHaveLength(1);
        expect(noticesOf('Bob')).toEqual([]);
      } finally {
        setTreeScanLimits();
        runners.antigravity = saved;
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'keeps a secret file under a folder named like a pattern from an open agent by itself, and that folder whole from the others',
    async () => {
      const saved = runners.opencode;
      runners.opencode = { ...runners.claude, provider: 'opencode' };
      try {
        const g = taskGroup();
        const root = join(project, 'route-game');
        const route = join(root, 'app', '[id]');
        mkdirSync(route, { recursive: true });
        writeFileSync(join(route, 'api-key.ts'), 'export {};\n');
        writeFileSync(join(route, 'page.tsx'), 'export {};\n');
        writeFileSync(join(root, 'README.md'), 'game\n');
        store.setTaskRoot(g, await projectRoot(root));
        const chat = conversation({ mode: 'relay', permission: 'edit' });
        chat.agents = [
          { id: 'a', name: 'Alice', provider: 'claude', role: '' },
          { id: 'o', name: 'Olive', provider: 'opencode', role: '', model: 'e2e/model' },
        ];
        store.saveMeta(chat);
        store.moveToGroup(chat.id, g);
        await orchestrator.giveProjectFolder(chat.id, root);
        const noticesOf = (name: string) =>
          agentMessages(store.get(chat.id)!)
            .filter((m) => m.agentName === name)
            .flatMap((m) => m.parts)
            .flatMap((p) => (p.type === 'notice' && p.text.startsWith('This turn cannot read') ? [p.text] : []));
        const last = (name: string) => calls.filter((c) => c.name === name).at(-1)!;
        // Harness Relay's own sandbox takes every path as a name: the secret file itself, its neighbour readable.
        await withLang('en', () => orchestrator.send(chat.id, '@Olive look'));
        await finish(chat.id);
        expect(last('Olive').protectedPaths).toContain(join(route, 'api-key.ts'));
        expect(coveredBy(last('Olive').protectedPaths!, join(route, 'page.tsx'))).toBe(false);
        expect(noticesOf('Olive')).toEqual([]);
        // Claude Code's rules would read `[id]` as a pattern: the folder above it whole, and told.
        await withLang('en', () => orchestrator.send(chat.id, '@Alice look'));
        await finish(chat.id);
        expect(last('Alice').protectedPaths).toContain(join(root, 'app'));
        expect(last('Alice').protectedPaths!.some((p) => p.includes('['))).toBe(false);
        expect(noticesOf('Alice')).toEqual([expect.stringMatching(/^This turn cannot read 1 folder of the project at all \(app\)/)]);
        // Told apart: neither member's turn makes the other's notice news again.
        for (const name of ['Olive', 'Alice']) {
          await withLang('en', () => orchestrator.send(chat.id, `@${name} again`));
          await finish(chat.id);
        }
        expect(noticesOf('Alice')).toHaveLength(1);
        expect(noticesOf('Olive')).toEqual([]);

        // The same folders kept whole for both kinds, for the same reason (a walk cut short, no `[id]` folder):
        // told once to the team, whichever member's turn comes first.
        rmSync(join(root, 'app'), { recursive: true });
        for (const sub of ['src', 'lib', 'docs']) mkdirSync(join(root, sub, 'inner'), { recursive: true });
        setTreeScanLimits({ entries: 2 });
        try {
          for (const name of ['Alice', 'Olive', 'Alice', 'Olive']) {
            await withLang('en', () => orchestrator.send(chat.id, `@${name} on`));
            await finish(chat.id);
          }
        } finally {
          setTreeScanLimits();
        }
        const cut = [...noticesOf('Alice'), ...noticesOf('Olive')].filter((t) => /took too long/.test(t));
        expect(cut).toHaveLength(1);
      } finally {
        runners.opencode = saved;
      }
    },
  );

  it('brings a chat’s old folder into its team’s worktree when it moves in, leaving the old folder and the project’s as they were', async () => {
    const g = taskGroup();
    const root = join(project, 'moving-game');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'README.md'), 'game\n');
    store.setTaskRoot(g, await projectRoot(root));
    const old = join(project, 'old-notes');
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, 'notes.md'), 'ideas\n');
    const chat = conversation({ mode: 'relay', permission: 'edit', cwd: old });
    store.moveToGroup(chat.id, g);
    expect(await orchestrator.giveProjectFolder(chat.id, root, old)).toBe(true);
    const wt = teamWorktree(chat.id, root)!;
    expect(readFileSync(join(wt.path, 'notes.md'), 'utf8')).toBe('ideas\n');
    expect(readFileSync(join(wt.path, 'README.md'), 'utf8')).toBe('game\n');
    expect(existsSync(join(root, 'notes.md'))).toBe(false);
    expect(existsSync(join(old, 'notes.md'))).toBe(true);
    // Shared by the user: it reaches the project's folder.
    expect(await orchestrator.shareWork(chat.id, '')).toMatchObject({ status: 'shared', files: ['notes.md'] });
    expect(readFileSync(join(root, 'notes.md'), 'utf8')).toBe('ideas\n');
    // Shared again, nothing is new.
    expect(await orchestrator.shareWork(chat.id, '')).toMatchObject({ status: 'skipped', reason: 'nothing' });
  });
});

describe('sharing a chat’s team worktree with its project', () => {
  /** A project with a folder and two chats working in it, Alice in the first, Bob in the second. */
  async function twoChats() {
    const g = taskGroup();
    const root = join(project, 'shared-game');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'README.md'), 'game\n');
    store.setTaskRoot(g, await projectRoot(root));
    const rules = conversation({ mode: 'relay', permission: 'edit' });
    const page = conversation({ mode: 'relay', permission: 'edit' });
    page.agents = [{ id: 'b', name: 'Bob', provider: 'claude', role: 'You are Bob.' }];
    store.saveMeta(page);
    for (const c of [rules, page]) {
      store.moveToGroup(c.id, g);
      await orchestrator.giveProjectFolder(c.id, root);
    }
    return { g, root, rules, page, worktree: (id: string) => teamWorktree(id, root)!.path };
  }

  it('applies what a reply shares to the project’s folder, tells the other chats, and brings it into their worktrees at their next turn', async () => {
    const { g, root, rules, page, worktree } = await twoChats();
    // Bob's team has a worktree of the project already (made as for a chat moving in, from an empty folder:
    // a turn of the fake writes the same shared.txt Alice's does).
    const empty = join(project, 'empty');
    mkdirSync(empty, { recursive: true });
    await orchestrator.giveProjectFolder(page.id, root, empty);
    expect(teamWorktree(page.id, root)).toBeDefined();
    fake.during = (name, cwd) => {
      if (name === 'Alice') writeFileSync(join(cwd, 'rules.md'), 'Click a square.\n');
    };
    fake.reply = (name) => (name === 'Alice' ? 'Rules written.\n\n<task-share>Wrote the rules</task-share>' : undefined);
    // Stop after the patch reaches the project root and before the board receives the share announcement.
    const internal = orchestrator as unknown as { rebaseProjectWorktree: (...args: unknown[]) => Promise<void> };
    const rebase = internal.rebaseProjectWorktree.bind(internal);
    let resumed!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((resolve) => {
      resumed = resolve;
    });
    const patched = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const delayed = vi.spyOn(internal, 'rebaseProjectWorktree').mockImplementation(async (...args) => {
      if (args[3] === 'Brought the project in after sharing') {
        reached();
        await gate;
      }
      await rebase(...args);
    });
    await orchestrator.send(rules.id, '@Alice write the rules');
    try {
      await patched;
      expect(readFileSync(join(root, 'rules.md'), 'utf8')).toBe('Click a square.\n');
      expect(store.taskMessages(g)).toHaveLength(0);
      await expect(orchestrator.moveFamilyToProject(rules.id, null)).rejects.toMatchObject({ status: 409 });
      expect(() => orchestrator.prepareProjectRemoval(g)).toThrow();
      const remove = vi.fn(async () => {});
      await expect(orchestrator.withProjectDeletion(g, remove)).rejects.toMatchObject({ status: 409 });
      expect(remove).not.toHaveBeenCalled();
      expect(store.taskGroupOf(rules.id)?.id).toBe(g);
    } finally {
      resumed();
      delayed.mockRestore();
    }
    await finish(rules.id);
    expect(readFileSync(join(root, 'rules.md'), 'utf8')).toBe('Click a square.\n');
    const card = agentMessages(store.get(rules.id)!)[0]!.parts.find((p) => p.type === 'task');
    expect(card).toMatchObject({ actions: [{ kind: 'share', status: 'shared', text: 'Wrote the rules' }] });
    expect((card as { actions: { files?: string[] }[] }).actions[0]!.files).toContain('rules.md');
    // The other chats hear of it as a project message.
    expect(store.taskMessages(g).at(-1)!.text).toContain('Wrote the rules');
    // Alice's worktree is based on the project as it is now: nothing of hers left to share.
    expect(await orchestrator.shareWork(rules.id, '')).toMatchObject({ status: 'skipped', reason: 'nothing' });
    // Bob's next turn: the change came into his worktree first, his turn is told so, and his reply's changes are his own.
    fake.during = undefined;
    fake.reply = undefined;
    calls.length = 0;
    await orchestrator.send(page.id, '@Bob build the page');
    await finish(page.id);
    expect(readFileSync(join(worktree(page.id), 'rules.md'), 'utf8')).toBe('Click a square.\n');
    expect(calls.find((c) => c.name === 'Bob')!.prompt).toMatch(/its changes were brought into your worktree: [^\n]*rules\.md/);
    const bobs = agentMessages(store.get(page.id)!).at(-1)!;
    expect(bobs.changes?.flatMap((c) => c.files.map((f) => f.path))).not.toContain('rules.md');
  });

  it('preserves edits in a legacy project checkout while bringing in ordinary changes and denying its private files', async () => {
    const { root, rules, worktree } = await twoChats();
    writeFileSync(join(root, 'credentials.json'), 'root fixture');
    const base = (await snapshot(root)).commit;
    const path = join(process.env.RELAY_DATA_DIR!, 'worktrees', rules.id, 'legacy');
    const branch = 'relay/legacy';
    const wt = { root, path, branch, base, needsReset: false };
    await createWorktree(root, path, branch, base);
    rules.worktrees[TEAM_WORKTREE] = [wt];
    store.saveWorktree(rules.id, TEAM_WORKTREE, wt);
    writeFileSync(join(path, 'local.txt'), 'keep local edit');
    writeFileSync(join(path, 'credentials.json'), 'keep local fixture');
    writeFileSync(join(root, 'credentials.json'), 'changed root fixture');
    writeFileSync(join(root, 'updated.md'), 'ordinary update');

    await orchestrator.send(rules.id, '@Alice continue');
    await finish(rules.id);
    expect(worktree(rules.id)).toBe(path);
    expect(readFileSync(join(path, 'local.txt'), 'utf8')).toBe('keep local edit');
    expect(readFileSync(join(path, 'credentials.json'), 'utf8')).toBe('keep local fixture');
    expect(readFileSync(join(path, 'updated.md'), 'utf8')).toBe('ordinary update');
    if (process.platform !== 'win32') {
      expect(calls.find((c) => c.name === 'Alice')!.protectedPaths).toEqual(
        expect.arrayContaining([join(path, 'credentials.json'), join(path, '.git'), join(root, '.git'), repoStore(root)]),
      );
    }
  });

  it('says on the board which chat holds changes it has not shared: none at first, after a turn that wrote and did not share, none once shared', async () => {
    const { g, rules, page } = await twoChats();
    const unshared = (id: string) => store.taskThreads(g).find((th) => th.id === id)!.unshared;
    expect(unshared(rules.id)).toBe(false);
    fake.during = (name, cwd) => {
      if (name === 'Alice') writeFileSync(join(cwd, 'rules.md'), 'Click a square.\n');
      if (name === 'Bob') writeFileSync(join(cwd, 'page.html'), '<p>Mines</p>\n');
    };
    // A reply that wrote and shared: nothing left.
    fake.reply = (name) => (name === 'Alice' ? 'Rules written.\n\n<task-share>Wrote the rules</task-share>' : undefined);
    await orchestrator.send(rules.id, '@Alice write the rules');
    await finish(rules.id);
    expect(unshared(rules.id)).toBe(false);
    // One that wrote and did not: waiting, until it is shared.
    fake.reply = undefined;
    await orchestrator.send(page.id, '@Bob build the page');
    await finish(page.id);
    expect(unshared(page.id)).toBe(true);
    expect(await orchestrator.shareWork(page.id, 'The page')).toMatchObject({ status: 'shared' });
    expect(unshared(page.id)).toBe(false);
    // Out of the project, not known any more.
    store.moveToGroup(page.id, null);
    expect(store.taskUnshared(page.id)).toBeUndefined();
  });

  it('starts the chat a reply messaged by name once its share is applied, the shared files in its worktree', async () => {
    const { root, rules, page } = await twoChats();
    page.title = 'Page';
    store.saveMeta(page);
    let seen = '';
    fake.during = (name, cwd) => {
      if (name === 'Alice') writeFileSync(join(cwd, 'rules.md'), 'Click a square.\n');
      if (name === 'Bob') seen = existsSync(join(cwd, 'rules.md')) ? readFileSync(join(cwd, 'rules.md'), 'utf8') : 'missing';
    };
    fake.reply = (name) =>
      name === 'Alice'
        ? 'Rules written.\n\n<task-message to="Page">The rules are in rules.md: build the page.</task-message>\n<task-share>Wrote the rules</task-share>'
        : undefined;
    await orchestrator.send(rules.id, '@Alice write the rules');
    await finish(rules.id);
    await finish(page.id);
    expect(readFileSync(join(root, 'rules.md'), 'utf8')).toBe('Click a square.\n');
    expect(seen).toBe('Click a square.\n');
    expect(store.get(page.id)!.messages.find((m) => m.author.kind === 'user')!.taskWake).toEqual({ attempt: 1, of: TASK_LIMITS.wakes });
  });

  it('refuses a share whose summary is longer than a project message holds, sharing nothing rather than it cut, and asks for it again', async () => {
    const { g, root, rules } = await twoChats();
    fake.during = (name, cwd) => {
      if (name === 'Alice') writeFileSync(join(cwd, 'rules.md'), 'Click a square.\n');
    };
    const long = 'r'.repeat(TASK_LIMITS.messageChars + 1);
    fake.reply = (name, prompt) =>
      name !== 'Alice'
        ? undefined
        : prompt.startsWith('Harness Relay checked your reply')
          ? '<task-share>Wrote the rules.</task-share>'
          : `Rules written.\n\n<task-share>${long}</task-share>`;
    await withLang('en', () => orchestrator.send(rules.id, '@Alice write the rules'));
    await finish(rules.id);
    const [, asked] = calls.filter((c) => c.name === 'Alice');
    expect(asked!.prompt).toContain(
      `- Your <task-share> block was refused: its summary was ${long.length} characters, more than the ${TASK_LIMITS.messageChars} a project message holds (the other tasks get it as one), so nothing was shared`,
    );
    const card = agentMessages(store.get(rules.id)!)[0]!.parts.find((p) => p.type === 'task');
    const actions = card?.type === 'task' ? card.actions : [];
    expect(actions).toEqual([
      { kind: 'share', text: long, status: 'refused', reason: 'too-long', chars: long.length },
      expect.objectContaining({ kind: 'share', text: 'Wrote the rules.', status: 'shared', files: expect.arrayContaining(['rules.md']) }),
    ]);
    expect(readFileSync(join(root, 'rules.md'), 'utf8')).toBe('Click a square.\n');
    // Its summary whole in the message to the other tasks, the files after it.
    const files = (actions[1] as { files: string[] }).files;
    expect(store.taskMessages(g).map((m) => m.text)).toEqual([
      `Shared with the project: ${files.length} files: Wrote the rules.\n${files.join(', ')}`,
    ]);
  });

  it('names the first files a share changed and how many more in its project message, never cutting its summary', async () => {
    const { g, rules } = await twoChats();
    fake.during = (name, cwd) => {
      if (name !== 'Alice') return;
      for (let i = 0; i < 60; i++) writeFileSync(join(cwd, `f${String(i).padStart(2, '0')}.md`), `${i}\n`);
    };
    fake.reply = undefined;
    await orchestrator.send(rules.id, '@Alice write them');
    await finish(rules.id);
    const summary = 's'.repeat(TASK_LIMITS.messageChars);
    const shared = await withLang('en', () => orchestrator.shareWork(rules.id, summary));
    expect(shared).toMatchObject({ status: 'shared' });
    const files = shared.files!;
    expect(files.length).toBeGreaterThanOrEqual(60);
    expect(store.taskMessages(g).map((m) => m.text)).toEqual([
      `Shared with the project: ${files.length} files: ${summary}\n${files.slice(0, 50).join(', ')}, and ${files.length - 50} more`,
    ]);
  });

  it('refuses a share holding what looks like a secret, applying nothing, and the user may share it anyway', async () => {
    const { root, rules, page, worktree } = await twoChats();
    const key = ['sk', 'proj', 'A1b2C3d4E5f6G7h8I9j0'].join('-');
    fake.during = (name, cwd) => {
      if (name !== 'Alice') return;
      writeFileSync(join(cwd, '.env'), 'X=1\n');
      writeFileSync(join(cwd, 'config.ts'), `export const key = '${key}';\n`);
    };
    fake.reply = (name) => (name === 'Alice' ? 'Done.\n\n<task-share>Config</task-share>' : undefined);
    await orchestrator.send(rules.id, '@Alice configure it');
    await finish(rules.id);
    const card = agentMessages(store.get(rules.id)!)[0]!.parts.find((p) => p.type === 'task') as unknown as {
      actions: Record<string, string>[];
    };
    expect(card.actions[0]).toMatchObject({ kind: 'share', status: 'refused', reason: 'secret' });
    expect(card.actions[0]!.detail).toContain('.env');
    expect(card.actions[0]!.detail).toContain('config.ts');
    expect(existsSync(join(root, 'config.ts'))).toBe(false);
    // The user, having seen it: shared.
    fake.during = undefined;
    expect(await orchestrator.shareWork(rules.id, '', undefined, true)).toMatchObject({ status: 'shared' });
    expect(existsSync(join(root, 'config.ts'))).toBe(true);
    expect(readFileSync(join(root, '.env'), 'utf8')).toBe('X=1\n');
    expect(readFileSync(join(worktree(rules.id), '.env'), 'utf8')).toBe('X=1\n');
    expect(await orchestrator.shareWork(rules.id, '')).toMatchObject({ status: 'skipped', reason: 'nothing' });
    await orchestrator.send(page.id, '@Bob continue');
    await finish(page.id);
    expect(existsSync(join(worktree(page.id), '.env'))).toBe(false);
  });

  it('refuses a share that conflicts with what the project changed in the same place, changing nothing; the next turn is told', async () => {
    const { root, page, worktree } = await twoChats();
    // Bob renames the game in his worktree, and the project's README changes on the same line meanwhile.
    fake.during = (name, cwd) => {
      if (name === 'Bob') writeFileSync(join(cwd, 'README.md'), 'snake\n');
    };
    await orchestrator.send(page.id, '@Bob rename it');
    await finish(page.id);
    fake.during = undefined;
    writeFileSync(join(root, 'README.md'), 'minesweeper\n');
    expect(await orchestrator.shareWork(page.id, 'Renamed it')).toMatchObject({ status: 'refused', reason: 'conflict' });
    expect(readFileSync(join(root, 'README.md'), 'utf8')).toBe('minesweeper\n');
    calls.length = 0;
    await orchestrator.send(page.id, '@Bob go on');
    await finish(page.id);
    expect(readFileSync(join(worktree(page.id), 'README.md'), 'utf8')).toBe('snake\n');
    expect(calls.find((c) => c.name === 'Bob')!.prompt).toContain('could not be brought into your worktree');
  });

  it('refuses a share while another conversation writes in the project’s folder, applying nothing', async () => {
    const { root, rules } = await twoChats();
    await orchestrator.send(rules.id, '@Alice write the rules');
    await finish(rules.id);
    // A chat outside the project, working in its folder itself: it holds the folder while its member works.
    const outside = conversation({ mode: 'relay', permission: 'edit', cwd: root });
    outside.agents = [{ id: 'c', name: 'Carol', provider: 'claude', role: 'You are Carol.' }];
    store.saveMeta(outside);
    let shared: unknown;
    fake.inTurn = async (name) => {
      if (name === 'Carol') shared = await orchestrator.shareWork(rules.id, '');
    };
    await orchestrator.send(outside.id, '@Carol tidy up');
    await finish(outside.id);
    fake.inTurn = undefined;
    expect(shared).toMatchObject({ status: 'refused', reason: 'busy', detail: outside.title });
    expect(existsSync(join(root, 'Alice.txt'))).toBe(false);
    // Once it is done: shared (but for the file both wrote, which the user settles here by removing Carol's).
    rmSync(join(root, 'shared.txt'));
    expect(await orchestrator.shareWork(rules.id, '')).toMatchObject({ status: 'shared' });
    expect(existsSync(join(root, 'Alice.txt'))).toBe(true);
  });

  it('isolates chats of two projects sharing the same folder and brings shared changes across them', async () => {
    store.createGroup({ id: 'g1', name: 'Project A' });
    store.setTaskGroup('g1', true, 'Ship A');
    store.createGroup({ id: 'g2', name: 'Project B' });
    store.setTaskGroup('g2', true, 'Ship B');
    const g1 = 'g1';
    const g2 = 'g2';
    const root = join(project, 'shared-repo');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'README.md'), 'shared\n');
    const resolved = await projectRoot(root);
    store.setTaskRoot(g1, resolved);
    store.setTaskRoot(g2, resolved);

    const chatA = conversation({ mode: 'relay', permission: 'edit' });
    const chatB = conversation({ mode: 'relay', permission: 'edit' });
    chatB.agents = [{ id: 'b', name: 'Bob', provider: 'claude', role: 'You are Bob.' }];
    store.saveMeta(chatB);
    store.moveToGroup(chatA.id, g1);
    store.moveToGroup(chatB.id, g2);
    await orchestrator.giveProjectFolder(chatA.id, resolved);
    await orchestrator.giveProjectFolder(chatB.id, resolved);

    // Chat A runs before Chat B has ever written: Chat B's worktree slot is still reserved in Chat A's protectedPaths.
    await orchestrator.send(chatA.id, '@Alice add file from project A');
    await finish(chatA.id);
    const turnA = calls.find((c) => c.name === 'Alice')!;
    const slotB = join(process.env.RELAY_DATA_DIR!, 'worktrees', chatB.id);
    if (process.platform !== 'win32') {
      expect(turnA.protectedPaths).toContain(slotB);
    }
    expect(existsSync(join(resolved, 'Alice.txt'))).toBe(false);

    // Chat B already has its own worktree with its own file (made without conflicting on the fake's shared.txt)
    // before Chat A shares, so Chat B's next turn exercises bringProjectIn() (applyOnto) on an existing worktree.
    const seedB = join(project, 'seed-b');
    mkdirSync(seedB, { recursive: true });
    writeFileSync(join(seedB, 'bob-only.txt'), 'bob\n');
    await orchestrator.giveProjectFolder(chatB.id, resolved, seedB);
    const wtB = teamWorktree(chatB.id, resolved)!;
    expect(existsSync(join(wtB.path, 'bob-only.txt'))).toBe(true);
    expect(existsSync(join(wtB.path, 'Alice.txt'))).toBe(false);

    // Chat A shares its work to the shared folder; Chat B's next turn brings the shared file into its existing worktree.
    expect(await orchestrator.shareWork(chatA.id, 'Added Alice.txt')).toMatchObject({ status: 'shared' });
    expect(existsSync(join(resolved, 'Alice.txt'))).toBe(true);

    calls.length = 0;
    await orchestrator.send(chatB.id, '@Bob check shared folder');
    await finish(chatB.id);
    expect(existsSync(join(wtB.path, 'Alice.txt'))).toBe(true);
    expect(existsSync(join(wtB.path, 'bob-only.txt'))).toBe(true);
    expect(existsSync(join(wtB.path, 'Bob.txt'))).toBe(true);
    expect(existsSync(join(resolved, 'Bob.txt'))).toBe(false);
    expect(calls.find((c) => c.name === 'Bob')!.prompt).toContain('Alice.txt');
  });

  it('auto-repairs a forgotten reply to expect-reply="yes" in the same turn, and wakes the sender once replied', async () => {
    const g = taskGroup();
    const a = conversation({ mode: 'relay', permission: 'read-only' });
    const b = conversation({ mode: 'relay', permission: 'read-only' });
    a.title = 'Frontend';
    b.title = 'Backend';
    store.saveMeta(a);
    store.saveMeta(b);
    store.moveToGroup(a.id, g);
    store.moveToGroup(b.id, g);

    let bTurns = 0;
    let aWoken = false;
    fake.reply = (_name, prompt) => {
      if (!prompt.includes('<user_words>') && prompt.includes('ask backend')) {
        return 'Asking backend.\n\n<task-message to="Backend" expect-reply="yes">What is the order API path?</task-message>';
      }
      if (prompt.includes('What is the order API path?')) {
        bTurns++;
        // First attempt forgets <task-message to="Frontend">!
        return 'The path is /api/orders (forgot to message Frontend).';
      }
      if (prompt.includes('these threads are waiting for a reply from you')) {
        bTurns++;
        return '<task-message to="Frontend">Use POST /api/orders.</task-message>';
      }
      if (prompt.includes('Use POST /api/orders.')) {
        aWoken = true;
        return 'Got it, wiring POST /api/orders.';
      }
      return 'ok';
    };

    await orchestrator.send(a.id, '@Alice ask backend');
    await finish(a.id);
    await finish(b.id);
    await finish(a.id);

    expect(bTurns).toBe(2);
    expect(aWoken).toBe(true);
    expect(store.openReplyWaitGraph(g).size).toBe(0);
    expect(orchestrator.taskBoard(g)?.threads.find((th) => th.id === b.id)?.stalled).toBeUndefined();
  });

  it('hands back with task-reply-cycle when expect-reply would close a circular wait, and surfaces awaiting-reply stalls when unanswered', async () => {
    const g = taskGroup();
    const a = conversation({ mode: 'relay', permission: 'read-only' });
    const b = conversation({ mode: 'relay', permission: 'read-only' });
    const c = conversation({ mode: 'relay', permission: 'read-only' });
    a.title = 'Alpha';
    b.title = 'Beta';
    c.title = 'Gamma';
    store.saveMeta(a);
    store.saveMeta(b);
    store.saveMeta(c);
    for (const conv of [a, b, c]) store.moveToGroup(conv.id, g);

    // 3-node cycle: Alpha -> Beta -> Gamma -> Alpha (with expect-reply="yes").
    // Beta delegates to Gamma with expect-reply="yes" (not prematurely repaired); Gamma hits replyCycle back to Alpha (also not spuriously repaired).
    let gammaCalls = 0;
    fake.reply = (_name, prompt) => {
      if (!prompt.includes('<user_words>') && prompt.includes('start cycle'))
        return 'Asking Beta.\n\n<task-message to="Beta" expect-reply="yes">Need Beta</task-message>';
      if (prompt.includes('Need Beta')) return 'Asking Gamma.\n\n<task-message to="Gamma" expect-reply="yes">Need Gamma</task-message>';
      if (prompt.includes('Need Gamma')) {
        gammaCalls++;
        return 'Asking Alpha.\n\n<task-message to="Alpha" expect-reply="yes">Need Alpha</task-message>';
      }
      if (prompt.includes('these threads are waiting for a reply from you')) {
        gammaCalls += 100;
        return 'unexpected repair';
      }
      return 'ok';
    };

    await orchestrator.send(a.id, '@Alice start cycle');
    await finish(a.id);
    await finish(b.id);
    await finish(c.id);
    await finish(a.id);

    // Gamma ran exactly once without a spurious repair turn.
    expect(gammaCalls).toBe(1);
    // Alpha was handed back with `task-reply-cycle` instead of auto-waking into an infinite cycle.
    const aMsgs = store.get(a.id)!.messages;
    expect(handedBack(aMsgs)).toBe(true);
    expect(aMsgs.some((m) => handBackOf(m) === 'task-reply-cycle')).toBe(true);
    // Beta and Gamma never replied to Alpha/Beta, so while idle they surface `awaiting-reply` on the board.
    const board = orchestrator.taskBoard(g)!;
    const betaThread = board.threads.find((th) => th.id === b.id)!;
    expect(betaThread.stalled).toBe('awaiting-reply');
    expect(betaThread.replyExpectedBy).toEqual([a.id]);
    expect(betaThread.blockingCount).toBe(1);

    // Explicit user readTaskMessages() on Alpha clears the task-reply-cycle hand-back and processes the waiting message.
    fake.reply = () => 'Breaking the cycle now.';
    await orchestrator.readTaskMessages(g, a.id);
    await finish(a.id);
    expect(handedBack(store.get(a.id)!.messages)).toBe(false);

    // Once the user steps into Alpha directly, Alpha's outgoing expectation resolves and Beta's stall clears.
    fake.reply = () => 'User handled it.';
    await orchestrator.send(a.id, '@Alice I resolved it myself');
    await finish(a.id);
    expect(orchestrator.taskBoard(g)!.threads.find((th) => th.id === b.id)?.stalled).toBeUndefined();
  });

  it('dismisses an open expect-reply expectation when a recipient explicitly replies [PASS] during repair', async () => {
    const g = taskGroup();
    const a = conversation({ mode: 'relay', permission: 'read-only' });
    const b = conversation({ mode: 'relay', permission: 'read-only' });
    a.title = 'Sender';
    b.title = 'Receiver';
    store.saveMeta(a);
    store.saveMeta(b);
    store.moveToGroup(a.id, g);
    store.moveToGroup(b.id, g);

    fake.reply = (_name, prompt) => {
      if (prompt.includes('ping receiver')) return '<task-message to="Receiver" expect-reply="yes">FYI check this</task-message>';
      if (prompt.includes('FYI check this')) return 'Checked locally, nothing to send back.';
      if (prompt.includes('these threads are waiting for a reply from you')) return '[PASS]';
      return 'ok';
    };

    await orchestrator.send(a.id, '@Alice ping receiver');
    await finish(a.id);
    await finish(b.id);

    expect(store.openReplyWaitGraph(g).size).toBe(0);
    expect(orchestrator.taskBoard(g)!.threads.find((th) => th.id === b.id)?.stalled).toBeUndefined();
  });

  it('exempts relay @mention handoffs from premature repair, reminds after delegated sub-replies return, and blocks newer replyCycle piggybacking on user board wakes', async () => {
    const g = taskGroup();
    const a = conversation({ mode: 'relay', permission: 'read-only' });
    const b = conversation({ mode: 'relay', permission: 'read-only' });
    const c = conversation({ mode: 'relay', permission: 'read-only' });
    a.title = 'Client';
    b.title = 'Gateway';
    c.title = 'Auth';
    store.saveMeta(a);
    store.saveMeta(b);
    store.saveMeta(c);
    for (const conv of [a, b, c]) store.moveToGroup(conv.id, g);

    // 1. Relay @mention handoff: Alice mentions @Bob in Gateway without replying to Client -> Alice not repaired, Bob delegates to Auth.
    // 2. Auth replies to Gateway -> Gateway's captain (Alice) forgets to reply back to Client -> repaired on that turn and closes the loop!
    let authCalled = false;
    let repairedBeforeAuth = false;
    let repairedAfterAuth = false;
    let clientGotFinal = false;
    fake.reply = (name, prompt) => {
      if (!prompt.includes('<user_words>') && prompt.includes('ask gateway'))
        return '<task-message to="Gateway" expect-reply="yes">Need token</task-message>';
      if (name === 'Alice' && prompt.includes('Need token')) return '@Bob please check with Auth.';
      if (name === 'Bob' && prompt.includes('please check with Auth')) {
        return '<task-message to="Auth" expect-reply="yes">Issue token</task-message>';
      }
      if (prompt.includes('Issue token')) {
        authCalled = true;
        return '<task-message to="Gateway">Token is tok_123</task-message>';
      }
      if (prompt.includes('Token is tok_123')) {
        return 'Got tok_123 locally (forgot to message Client).';
      }
      if (prompt.includes('these threads are waiting for a reply from you')) {
        if (!authCalled) {
          repairedBeforeAuth = true;
          return '[PASS]';
        }
        repairedAfterAuth = true;
        return '<task-message to="Client">Your token is tok_123</task-message>';
      }
      if (prompt.includes('Your token is tok_123')) {
        clientGotFinal = true;
        return 'Done!';
      }
      return 'ok';
    };

    await orchestrator.send(a.id, '@Alice ask gateway');
    await finish(a.id);
    await finish(b.id);
    await finish(c.id);
    await finish(b.id);
    await finish(a.id);

    expect(repairedBeforeAuth).toBe(false);
    expect(repairedAfterAuth).toBe(true);
    expect(clientGotFinal).toBe(true);
    expect(store.openReplyWaitGraph(g).size).toBe(0);

    // 3. Newer replyCycle agent message after an unreceipted user board message cannot piggyback on byUser.
    store.addTaskMessage(g, { to: { threadId: a.id, title: a.title }, text: 'User board nudge' }, 1000);
    store.addTaskMessage(
      g,
      {
        from: { threadId: b.id, title: b.title, name: 'Bob' },
        to: { threadId: a.id, title: a.title },
        text: 'Circular ask',
        replyCycle: true,
      },
      2000,
    );
    expect(orchestrator.wakeThread(a.id)).toBe(false);
    expect(store.get(a.id)!.messages.some((m) => handBackOf(m) === 'task-reply-cycle')).toBe(true);
  });

  it('runs, shares atomically, syncs via bringProjectIn, branches, and confirms unshared removals across multi-folder projects', async () => {
    const g = taskGroup();
    const primary = join(project, 'mf-web');
    const extra = join(project, 'mf-api');
    mkdirSync(primary, { recursive: true });
    mkdirSync(extra, { recursive: true });
    writeFileSync(join(primary, 'app.ts'), 'export const app = 1;\n');
    writeFileSync(join(extra, 'server.ts'), 'export const port = 3000;\n');
    writeFileSync(join(primary, '.env'), 'WEB_SECRET=superSecretValue123\n');
    writeFileSync(join(extra, '.env'), 'API_SECRET=anotherSecretValue456\n');
    const realPrimary = await projectRoot(primary);
    const realExtra = await projectRoot(extra);
    store.setTaskRoot(g, realPrimary);
    store.setTaskExtraRoots(g, [realExtra]);

    const alice = conversation({ mode: 'relay', permission: 'edit' });
    const bob = conversation({ mode: 'relay', permission: 'edit' });
    bob.agents = [{ id: 'b', name: 'Bob', provider: 'claude', role: 'You are Bob.' }];
    store.saveMeta(bob);
    for (const c of [alice, bob]) {
      store.moveToGroup(c.id, g);
      await orchestrator.giveProjectFolder(c.id, realPrimary, undefined, [realExtra]);
    }

    // Both chats work in primary + extra and get isolated team worktrees for each folder.
    fake.during = (name, cwd, addDirs) => {
      if (name === 'Alice') {
        writeFileSync(join(cwd, 'page.ts'), 'export const page = "home";\n');
        const extraWt = addDirs?.[0];
        if (extraWt) writeFileSync(join(extraWt, 'route.ts'), 'export const route = "/home";\n');
      }
    };
    fake.reply = (name) => (name === 'Alice' ? 'Updated both repos.\n\n<task-share>Added home page and API route</task-share>' : undefined);
    await orchestrator.send(alice.id, '@Alice build home page and API route');
    await finish(alice.id);

    // Prompt named both project folders and denied .env in both folders on POSIX.
    const aliceCall = calls.find((c) => c.name === 'Alice')!;
    expect(aliceCall.prompt).toContain(realPrimary);
    expect(aliceCall.prompt).toContain(realExtra);
    if (process.platform !== 'win32') {
      expect(aliceCall.protectedPaths).toContain(join(realPrimary, '.env'));
      expect(aliceCall.protectedPaths).toContain(join(realExtra, '.env'));
      expect(aliceCall.readDirs).toContain(realPrimary);
      expect(aliceCall.readDirs).toContain(realExtra);
    }

    // Both real folders received Alice's shared files, and the share message listed both labeled paths.
    expect(readFileSync(join(realPrimary, 'page.ts'), 'utf8')).toContain('home');
    expect(readFileSync(join(realExtra, 'route.ts'), 'utf8')).toContain('/home');
    const shareMsg = store.taskMessages(g).at(-1)!;
    expect(shareMsg.text).toContain('mf-web/page.ts');
    expect(shareMsg.text).toContain('mf-api/route.ts');

    // Bob's turn creates his worktrees (seeing both shared files); then Alice shares again and Bob's next turn brings both in.
    fake.during = undefined;
    fake.reply = undefined;
    await orchestrator.send(bob.id, '@Bob inspect');
    await finish(bob.id);
    const bobWebWt = teamWorktree(bob.id, realPrimary)!.path;
    const bobApiWt = teamWorktree(bob.id, realExtra)!.path;
    expect(readFileSync(join(bobWebWt, 'page.ts'), 'utf8')).toContain('home');
    expect(readFileSync(join(bobApiWt, 'route.ts'), 'utf8')).toContain('/home');

    // Second share from Alice across both folders, then Bob's next turn invokes bringProjectIn() on his existing worktrees.
    const aliceWebWt = teamWorktree(alice.id, realPrimary)!.path;
    const aliceApiWt = teamWorktree(alice.id, realExtra)!.path;
    writeFileSync(join(aliceWebWt, 'page.ts'), 'export const page = "v2";\n');
    writeFileSync(join(aliceApiWt, 'route.ts'), 'export const route = "/v2";\n');
    const sharedV2 = await orchestrator.shareWork(alice.id, 'Update both to v2');
    expect(sharedV2).toMatchObject({ status: 'shared' });
    await orchestrator.send(bob.id, '@Bob pull v2');
    await finish(bob.id);
    expect(readFileSync(join(bobWebWt, 'page.ts'), 'utf8')).toContain('v2');
    expect(readFileSync(join(bobApiWt, 'route.ts'), 'utf8')).toContain('/v2');

    // Conflict in extra root refuses atomically without touching primary root.
    writeFileSync(join(bobWebWt, 'solo-primary.ts'), 'export const primaryOnly = 1;\n');
    writeFileSync(join(bobApiWt, 'route.ts'), 'export const route = "/bob-conflict";\n');
    writeFileSync(join(realExtra, 'route.ts'), 'export const route = "/external-change";\n');
    const conflict = await orchestrator.shareWork(bob.id, 'Conflicting extra root share');
    expect(conflict).toMatchObject({ status: 'refused', reason: 'conflict' });
    expect(existsSync(join(realPrimary, 'solo-primary.ts'))).toBe(false);
    expect(readFileSync(join(realExtra, 'route.ts'), 'utf8')).toContain('/external-change');

    // Move an existing plain chat into the multi-folder project: syncs both cwd and extraCwds.
    const outsiderDir = join(project, 'mf-outsider');
    mkdirSync(outsiderDir, { recursive: true });
    writeFileSync(join(outsiderDir, 'notes.txt'), 'outsider notes\n');
    const outsider = conversation({ mode: 'relay', permission: 'edit', cwd: outsiderDir });
    await orchestrator.moveFamilyToProject(outsider.id, g, realPrimary, [realExtra]);
    expect(store.get(outsider.id)?.settings.cwd).toBe(realPrimary);
    expect(store.get(outsider.id)?.settings.extraCwds).toEqual([realExtra]);

    // Give outsider an unshared edit ONLY in realExtra (primary root clean), then verify removing realExtra clears task_unshared.
    const outsiderShareRes = await orchestrator.shareWork(outsider.id, 'Share imported outsider notes');
    expect(outsiderShareRes).toMatchObject({ status: 'shared' });
    fake.during = (_name, _cwd, addDirs) => {
      if (addDirs?.[0]) writeFileSync(join(addDirs[0], 'extra-only-draft.txt'), 'draft\n');
    };
    fake.reply = () => 'Wrote draft in extra folder only.';
    await orchestrator.send(outsider.id, '@Alice draft in extra');
    await finish(outsider.id);
    fake.during = undefined;
    fake.reply = undefined;
    expect(store.taskUnshared(outsider.id)).toBe(true);

    // All-or-nothing atomicity: if extra root holds a secret while primary root is clean, NEITHER folder is modified.
    writeFileSync(join(aliceWebWt, 'clean.ts'), 'export const ok = true;\n');
    writeFileSync(join(aliceApiWt, 'shared-extra.txt'), 'copied-to-branch\n');
    writeFileSync(join(aliceApiWt, 'leaked.pem'), '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n');
    const refused = await orchestrator.shareWork(alice.id, 'Attempt with secret in extra');
    expect(refused).toMatchObject({ status: 'refused', reason: 'secret' });
    expect(existsSync(join(realPrimary, 'clean.ts'))).toBe(false);
    expect(existsSync(join(realExtra, 'leaked.pem'))).toBe(false);

    // Branching Alice copies worktrees (including non-secret files) for ALL project roots.
    const branch = await orchestrator.branch(alice.id, store.get(alice.id)!.messages.at(-1)!.id, 'child');
    expect(branch.settings.cwd).toBe(realPrimary);
    expect(branch.settings.extraCwds).toEqual([realExtra]);
    expect(readFileSync(join(teamWorktree(branch.id, realPrimary)!.path, 'clean.ts'), 'utf8')).toContain('ok = true');
    expect(readFileSync(join(teamWorktree(branch.id, realExtra)!.path, 'shared-extra.txt'), 'utf8')).toContain('copied-to-branch');

    // Removing extra root while chats have unshared changes in mf-api refuses with 409 (project-extra-root-unshared),
    // leaving extraRoots and worktrees intact, and succeeds once confirmed (clearing outsider's task_unshared).
    await expect(orchestrator.updateProjectExtraRoots(g, [], { confirmRemove: false })).rejects.toMatchObject({
      status: 409,
      code: 'project-extra-root-unshared',
    });
    expect(store.getGroup(g)?.task?.extraRoots).toEqual([realExtra]);
    expect(existsSync(aliceApiWt)).toBe(true);

    await orchestrator.updateProjectExtraRoots(g, [], { confirmRemove: true });
    expect(store.getGroup(g)?.task?.extraRoots).toBeUndefined();
    expect(store.get(alice.id)?.settings.extraCwds).toBeUndefined();
    expect(store.get(bob.id)?.settings.extraCwds).toBeUndefined();
    expect(store.get(outsider.id)?.settings.extraCwds).toBeUndefined();
    expect(store.taskUnshared(outsider.id)).toBe(false);
    expect(existsSync(aliceApiWt)).toBe(false);
  });

  it('activates agent <ledger> writes immediately under auto review (masking secrets and injecting into sibling threads), holds them pending under manual review, and promotes pending entries when switching manual -> auto', async () => {
    // 1. Auto task review (default): agent ledger write becomes active immediately, masks secrets, and is injected into sibling turns.
    const gAuto = taskGroup();
    const a1 = conversation({ mode: 'relay', permission: 'read-only' });
    const a2 = conversation({ mode: 'relay', permission: 'read-only' });
    a1.title = 'Writer';
    a2.title = 'Reader';
    store.saveMeta(a1);
    store.saveMeta(a2);
    store.moveToGroup(a1.id, gAuto);
    store.moveToGroup(a2.id, gAuto);

    const leaked = ['sk', 'proj', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'].join('-');
    fake.reply = (_name, prompt) => {
      if (prompt.includes('record constraint')) {
        return `Recorded.\n<ledger category="constraint">Keep local bind only; never ship ${leaked}</ledger>`;
      }
      return 'Read it.';
    };

    await orchestrator.send(a1.id, '@Alice record constraint');
    await finish(a1.id);

    const autoEntries = store.projectLedger(gAuto);
    expect(autoEntries).toHaveLength(1);
    expect(autoEntries[0]?.state).toBe('active');
    expect(autoEntries[0]?.category).toBe('constraint');
    expect(autoEntries[0]?.text).not.toContain(leaked);
    expect(autoEntries[0]?.text).toContain('[redacted]');
    expect(orchestrator.attentionDigest({ kind: 'project', groupId: gAuto }).items.filter((i) => i.kind === 'ledger-review')).toHaveLength(
      0,
    );

    calls.length = 0;
    await orchestrator.send(a2.id, '@Alice check ledger');
    await finish(a2.id);
    expect(calls[0]?.prompt).toContain('<project_ledger>');
    expect(calls[0]?.prompt).toContain('Keep local bind only');
    expect(calls[0]?.prompt).not.toContain(leaked);

    // 2. Manual task review: agent ledger write waits as pending (not injected into sibling turns yet) and surfaces ledger-review;
    //    switching manual -> auto promotes pending entries BEFORE waking/starting sibling turns, while leaving archived entries archived.
    const gManual = 'g_ledger_manual';
    store.createGroup({ id: gManual, name: 'Manual Ledger' });
    store.setTaskGroup(gManual, true, 'Review carefully', 50, { review: 'manual' });
    const m1 = conversation({ mode: 'relay', permission: 'read-only' });
    const m2 = conversation({ mode: 'relay', permission: 'read-only' });
    m1.title = 'Proposer';
    m2.title = 'Follower';
    store.saveMeta(m1);
    store.saveMeta(m2);
    store.moveToGroup(m1.id, gManual);
    store.moveToGroup(m2.id, gManual);

    store.saveProjectLedgerEntry({
      id: 'pl_manual_arch',
      groupId: gManual,
      category: 'correction',
      text: 'Old archived note',
      state: 'archived',
      author: { kind: 'user' },
      createdAt: 10,
      updatedAt: 10,
    });

    fake.reply = (_name, prompt) => {
      if (prompt.includes('propose db')) {
        return 'Done.\n<ledger category="decision">Use SQLite WAL mode</ledger>\n<task-message to="Follower">Ready for Follower</task-message>';
      }
      return 'Follower saw ledger.';
    };

    await orchestrator.send(m1.id, '@Alice propose db');
    await finish(m1.id);

    expect(store.projectLedger(gManual)).toHaveLength(1);
    expect(store.projectLedger(gManual)[0]?.state).toBe('pending');
    expect(
      orchestrator.attentionDigest({ kind: 'project', groupId: gManual }).items.filter((i) => i.kind === 'ledger-review'),
    ).toHaveLength(1);

    // Switch project manual -> auto: pending ledger entry activates BEFORE Follower is woken by the released message!
    calls.length = 0;
    store.setTaskGroup(gManual, true, 'Review carefully', 50, { review: 'auto' });
    orchestrator.taskReviewChanged(gManual);
    await finish(m2.id);

    const allManual = store.projectLedger(gManual, true);
    expect(allManual.find((e) => e.text === 'Use SQLite WAL mode')?.state).toBe('active');
    expect(allManual.find((e) => e.id === 'pl_manual_arch')?.state).toBe('archived');
    expect(
      orchestrator.attentionDigest({ kind: 'project', groupId: gManual }).items.filter((i) => i.kind === 'ledger-review'),
    ).toHaveLength(0);
    // Follower's woken turn received the promoted ledger entry right away!
    expect(calls.some((c) => c.prompt.includes('<project_ledger>') && c.prompt.includes('Use SQLite WAL mode'))).toBe(true);
  });

  it('redacts secrets straddling LEDGER_LIMITS.maxEntryChars without mid-token [redacted] cuts, strips <ledger> on failed or discovery turns without persisting, and ignores archived rows for the project cap', async () => {
    const g = taskGroup();
    // 1. Secret straddling offset 500 is fully redacted BEFORE truncation, and a boundary [redacted] marker is never sliced mid-token.
    const c = conversation({ mode: 'relay', permission: 'read-only' });
    c.title = 'Redaction';
    store.saveMeta(c);
    store.moveToGroup(c.id, g);
    const boundarySecret = ['sk', 'proj', 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6'].join('-');
    // Place the secret starting at offset 490 (with word boundary, straddling 500) so slicing before redaction would leak `sk-proj-Z9`.
    const pad = `${'a'.repeat(489)} `;
    // Also place a secret starting at offset 495 so the 10-char `[redacted]` replacement itself straddles offset 500.
    const padMid = `${'b'.repeat(494)} `;
    fake.reply = () =>
      `Noted.\n<ledger category="constraint">${pad}${boundarySecret} trailing words</ledger>\n<ledger category="constraint">${padMid}${boundarySecret} trailing</ledger>`;
    await orchestrator.send(c.id, '@Alice test boundary secret');
    await finish(c.id);

    const saved = store.projectLedger(g);
    expect(saved).toHaveLength(2);
    for (const item of saved) {
      expect(item.text).not.toContain('sk-proj');
      expect(item.text).not.toContain('Z9y8');
      expect(item.text).not.toMatch(/\[redac(?!ted\])/);
      expect(item.text.length).toBeLessThanOrEqual(500);
    }
    expect(saved.some((e) => e.text.startsWith('aaa') && e.text.endsWith('[redacted]'))).toBe(true);
    expect(saved.some((e) => e.text.startsWith('bbb') && e.text === 'b'.repeat(494))).toBe(true);

    // 2. Discovery chat strips <ledger> tags from its reply without persisting any entry.
    const disc = conversation({ mode: 'relay', permission: 'read-only' });
    disc.title = 'Discovery';
    disc.taskRole = 'discovery';
    store.saveMeta(disc);
    store.moveToGroup(disc.id, g);
    fake.reply = () => 'Clarifying scope.\n<ledger category="decision">Should never persist from discovery</ledger>';
    await orchestrator.send(disc.id, '@Alice clarify');
    await finish(disc.id);

    expect(store.projectLedger(g)).toHaveLength(2);
    const discReply = agentMessages(store.get(disc.id)!).at(-1)!;
    const discText = discReply.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
    expect(discText).toContain('Clarifying scope.');
    expect(discText).not.toContain('<ledger');

    // 3. Failed/aborted turn (`finished = false`) strips <ledger> tags from partial reply without persisting.
    fake.inTurn = async (_name, o) => {
      o.onEvent({ type: 'text', text: 'Partial output.\n<ledger category="correction">Should never persist on error</ledger>' });
    };
    fake.fail = () => new Error('CLI crashed mid-reply');
    await orchestrator.send(c.id, '@Alice fail after ledger');
    await finish(c.id);
    fake.inTurn = undefined;
    fake.fail = undefined;

    expect(store.projectLedger(g)).toHaveLength(2);
    const failedReply = agentMessages(store.get(c.id)!).at(-1)!;
    const failedText = failedReply.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
    expect(failedText).not.toContain('<ledger');

    // 4. Archived entries do not count toward LEDGER_LIMITS.maxEntriesPerProject (200).
    for (let i = 0; i < 205; i++) {
      store.saveProjectLedgerEntry({
        id: `pl_arch_${i}`,
        groupId: g,
        category: 'decision',
        text: `Archived ${i}`,
        state: 'archived',
        author: { kind: 'user' },
        createdAt: 100 + i,
        updatedAt: 100 + i,
      });
    }
    fake.reply = () => 'Still has room.\n<ledger category="open_question">Archived entries do not consume cap</ledger>';
    await orchestrator.send(c.id, '@Alice check cap');
    await finish(c.id);

    expect(store.projectLedger(g).some((e) => e.text === 'Archived entries do not consume cap')).toBe(true);
  });
});
