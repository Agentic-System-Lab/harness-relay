/*
 * Task groups in team runs: a reply's task blocks taken out and done, the card they leave, the task told
 * to the members of the other thread with the message waiting for them, blocks left alone outside a task
 * group, and a chat that left its task told so once.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { describe, expect, it } from 'vitest';
import { AgentRunError } from '../src/server/agents';
import { agentMessages, calls, conversation, fake, finish, orchestrator, store, textOf } from './orchestrator-harness';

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
