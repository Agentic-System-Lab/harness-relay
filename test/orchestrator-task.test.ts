/*
 * Task groups in team runs: a reply's task blocks taken out and done, the card they leave, the task told
 * to the members of the other thread with the message waiting for them, blocks left alone outside a task
 * group, and a chat that left its task told so once.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AgentRunError } from '../src/server/agents';
import { projectRoot } from '../src/server/projectFolders';
import { agentMessages, calls, conversation, fake, finish, orchestrator, project, settings, store, textOf } from './orchestrator-harness';

const json = (v: unknown) => '```json\n' + JSON.stringify(v) + '\n```';
const PLAN = {
  direction: 'Rules first, then the page.',
  threads: [
    { title: 'Write the rules', purpose: 'Writes the rules down', message: 'Write down the rules' },
    { title: 'Build the page', purpose: 'Builds the game page', message: 'Build the page from the rules' },
  ],
};

function taskGroup(): string {
  store.createGroup({ id: 'g', name: 'Launch' });
  store.setTaskGroup('g', true, 'Ship v2');
  return 'g';
}

describe('task groups in team runs', () => {
  it('does what a reply’s task blocks say, and the other thread’s members get the task and the message at their next turn', async () => {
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

    fake.reply = (name) =>
      name === 'Alice'
        ? 'Schema done.\n\n<task-message to="API">The users table has an email column.</task-message>\n<task-card status="done">Design the schema</task-card>\n<task-purpose>Designs the database</task-purpose>'
        : undefined;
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
    expect(store.taskWaiting(g)).toEqual({ [api.id]: 1 });

    calls.length = 0;
    fake.reply = undefined;
    await orchestrator.send(api.id, '@Alice what changed?');
    await finish(api.id);
    const turn = calls.find((c) => c.name === 'Alice')!;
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

  it('sends nothing from a reply that failed, takes its blocks out of its text, and leaves the messages it was given waiting', async () => {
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
    expect(reply!.parts.some((p) => p.type === 'task')).toBe(false);
    expect(store.taskMessages(g).map((m) => m.text)).toEqual(['From the user']);
    expect(store.taskWaiting(g)).toEqual({ [conv.id]: 1 });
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
    const chat = store.get(id!)!;
    expect(chat.settings).toMatchObject({ autoTeam: true, autoConfirm: true, cwd: project });
    const first = chat.messages.find((m) => m.author.kind === 'user')!;
    expect(textOf(first)).toBe('Build the page from the rules');
    expect(first.suggested).toBeUndefined();
  });

  it('starts them at once with auto, as the lead agent’s words, then forgets the plan', async () => {
    settings.setDefaultCwd(project);
    const g = taskGroup();
    fake.draftReply = json(PLAN);
    orchestrator.planProject(g, 'auto');
    await vi.waitFor(() => expect(store.taskThreads(g)).toHaveLength(2));
    await vi.waitFor(() => expect(store.taskPlan(g)).toBeUndefined());
    for (const th of store.taskThreads(g)) await finish(th.id);
    expect(
      store
        .taskThreads(g)
        .map((th) => th.title)
        .sort(),
    ).toEqual(['Build the page', 'Write the rules']);
    for (const th of store.taskThreads(g)) {
      expect(store.get(th.id)!.messages.find((m) => m.author.kind === 'user')).toMatchObject({ suggested: true });
    }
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

describe('a project’s folder in team runs', () => {
  it('runs each chat in its own folder, told of the project’s, and keeps the other chats’ folders and the project’s secret files from it', async () => {
    const g = taskGroup();
    const root = join(project, 'game');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'README.md'), 'game\n');
    writeFileSync(join(root, '.env'), 'API_TOKEN=x\n');
    store.setTaskRoot(g, await projectRoot(root));
    const rules = conversation({ mode: 'relay', permission: 'edit' });
    const page = conversation({ mode: 'relay', permission: 'edit' });
    for (const c of [rules, page]) {
      store.moveToGroup(c.id, g);
      expect(await orchestrator.giveProjectFolder(c.id, root)).toBe(true);
    }
    // Asked again, nothing changes: it works in a folder of the project already.
    expect(await orchestrator.giveProjectFolder(rules.id, root)).toBe(false);
    const own = store.get(rules.id)!.settings.cwd;
    const theirs = store.get(page.id)!.settings.cwd;
    expect(readFileSync(join(own, 'README.md'), 'utf8')).toBe('game\n');

    await orchestrator.send(rules.id, '@Alice write the rules');
    await finish(rules.id);
    const turn = calls.find((c) => c.name === 'Alice')!;
    expect(turn.cwd).toBe(own);
    expect(turn.protectedPaths).toEqual(expect.arrayContaining([theirs, join(root, '.env')]));
    expect(turn.protectedPaths).not.toContain(own);
    expect(turn.prompt).toContain(`Files: the project's folder is "${root}"`);
    expect(turn.prompt).toContain(`This chat works in a folder of its own, "${own}"`);
    // Moved out of the project, the other chat keeps its folder there: still kept from this one's runs.
    store.moveToGroup(page.id, null);
    calls.length = 0;
    await orchestrator.send(rules.id, '@Alice and the page?');
    await finish(rules.id);
    expect(calls.find((c) => c.name === 'Alice')!.protectedPaths).toContain(theirs);
  });
});

describe('sharing a chat’s folder with its project', () => {
  /** A project with a folder and two chats working in folders of their own there, Alice in the first, Bob in the second. */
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
    return { g, root, rules, page, folder: (id: string) => store.get(id)!.settings.cwd };
  }

  it('applies what a reply shares to the project’s folder, tells the other chats, and brings it into theirs at their next turn', async () => {
    const { g, root, rules, page, folder } = await twoChats();
    fake.during = (name, cwd) => {
      if (name === 'Alice') writeFileSync(join(cwd, 'rules.md'), 'Click a square.\n');
    };
    fake.reply = (name) => (name === 'Alice' ? 'Rules written.\n\n<task-share>Wrote the rules</task-share>' : undefined);
    await orchestrator.send(rules.id, '@Alice write the rules');
    await finish(rules.id);
    expect(readFileSync(join(root, 'rules.md'), 'utf8')).toBe('Click a square.\n');
    const card = agentMessages(store.get(rules.id)!)[0]!.parts.find((p) => p.type === 'task');
    expect(card).toMatchObject({ actions: [{ kind: 'share', status: 'shared', text: 'Wrote the rules' }] });
    expect((card as { actions: { files?: string[] }[] }).actions[0]!.files).toContain('rules.md');
    // The other chats hear of it as a project message.
    expect(store.taskMessages(g).at(-1)!.text).toContain('Wrote the rules');
    // Bob's next turn: the change came into his folder first, and his turn is told so.
    fake.during = undefined;
    fake.reply = undefined;
    calls.length = 0;
    await orchestrator.send(page.id, '@Bob build the page');
    await finish(page.id);
    expect(readFileSync(join(folder(page.id), 'rules.md'), 'utf8')).toBe('Click a square.\n');
    expect(calls.find((c) => c.name === 'Bob')!.prompt).toContain('its changes were brought into your folder: ');
  });

  it('refuses a share holding what looks like a secret, applying nothing, and the user may share it anyway', async () => {
    const { root, rules } = await twoChats();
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
  });

  it('refuses a share that conflicts with what the project changed in the same place, changing nothing; the next turn is told', async () => {
    const { root, page, folder } = await twoChats();
    // The project's README changed (another chat's share, or the user), and Bob's the same line.
    writeFileSync(join(root, 'README.md'), 'minesweeper\n');
    writeFileSync(join(folder(page.id), 'README.md'), 'snake\n');
    expect(await orchestrator.shareWork(page.id, 'Renamed it')).toMatchObject({ status: 'refused', reason: 'conflict' });
    expect(readFileSync(join(root, 'README.md'), 'utf8')).toBe('minesweeper\n');
    calls.length = 0;
    await orchestrator.send(page.id, '@Bob go on');
    await finish(page.id);
    expect(readFileSync(join(folder(page.id), 'README.md'), 'utf8')).toBe('snake\n');
    expect(calls.find((c) => c.name === 'Bob')!.prompt).toContain('could not be brought into your folder');
  });
});
