/*
 * Task groups in team runs: a reply's task blocks taken out and done, the card they leave, the task told
 * to the members of the other thread with the message waiting for them, blocks left alone outside a task
 * group, and a chat that left its task told so once.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { describe, expect, it } from 'vitest';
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
