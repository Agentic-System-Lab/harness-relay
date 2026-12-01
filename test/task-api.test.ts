/*
 * Task groups' HTTP API (src/server/app.ts): making a group a task group and back, its board, cards and
 * messages, a thread's purpose, and a move into or out of a task group refused until the user confirmed
 * its warning.
 */
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Conversation, ConversationGroup, TaskBoard, TaskCard, TaskMessage } from '../src/shared/types';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-task-api-')));
process.env.RELAY_DATA_DIR = join(root, 'data');

const { createApp } = await import('../src/server/app');
const { openDatabase } = await import('../src/server/db');
const { Hub } = await import('../src/server/hub');
const { Orchestrator } = await import('../src/server/orchestrator');
const { ProviderService } = await import('../src/server/providers');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');
const { removeTree } = await import('../src/server/fsRemove');

afterAll(() => removeTree(root, { restore: true }));

let app: ReturnType<typeof createApp>;
let store: InstanceType<typeof Store>;
const noPicker = { available: () => false, pick: async () => [] };

beforeEach(() => {
  const db = openDatabase(':memory:');
  const settings = new SettingsStore(db);
  store = new Store(db);
  const hub = new Hub();
  app = createApp({
    auth: null,
    store,
    settings,
    hub,
    orchestrator: new Orchestrator(store, hub, settings),
    providers: new ProviderService(settings),
    folderPicker: noPicker,
  });
});

const HOST = { host: '127.0.0.1:8787' };
const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en' },
    body: JSON.stringify(body ?? {}),
  });
const get = (path: string) => app.request(path, { headers: { ...HOST, 'x-relay-lang': 'en' } });
const json = async <T>(res: Response, status = 200): Promise<T> => {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await res.json()) as T;
};

const conv = (id: string, title = id): Conversation => {
  const c: Conversation = {
    id,
    title,
    createdAt: 1,
    updatedAt: 1,
    agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
    settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: root },
    messages: [],
    agentState: {},
    worktrees: {},
  };
  store.create(c);
  return c;
};

async function taskGroup(name = 'Launch'): Promise<ConversationGroup> {
  const group = await json<ConversationGroup>(await send('POST', '/api/groups', { name }));
  return json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: '  Ship v2  ' }));
}

describe('task groups API', () => {
  it('makes a group a task group, lists it as one, and makes it a plain group again', async () => {
    const group = await taskGroup();
    expect(group.task).toMatchObject({ goal: 'Ship v2' });
    expect(await json<ConversationGroup[]>(await get('/api/groups'))).toEqual([group]);
    const board = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(board).toMatchObject({ groupId: group.id, name: 'Launch', goal: 'Ship v2', cards: [], messages: [], waiting: {} });
    const plain = await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: false }));
    expect(plain.task).toBeUndefined();
    // A plain group again keeps the goal it had, which the dialog offers when it is made one again.
    expect(plain.keptGoal).toBe('Ship v2');
    // A task group needs a goal: none given (an empty field), it stays a plain group.
    const none = await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: '' });
    expect(none.status).toBe(400);
    expect((await json<ConversationGroup[]>(await get('/api/groups'))).find((g) => g.id === group.id)?.task).toBeUndefined();
    expect((await send('PUT', `/api/groups/${group.id}/task`, { task: true })).status).toBe(400);
    const again = await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Ship v2' }));
    expect(again.task?.goal).toBe('Ship v2');
    // On a task group, an empty goal is refused: changed, never cleared; none given keeps it.
    expect((await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: '' })).status).toBe(400);
    expect((await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: true }))).task?.goal).toBe('Ship v2');
    await send('PUT', `/api/groups/${group.id}/task`, { task: false });
    expect((await get(`/api/groups/${group.id}/task`)).status).toBe(409);
    expect((await send('PUT', `/api/groups/${group.id}/task`, { task: 'yes' })).status).toBe(400);
    expect((await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'x'.repeat(5000) })).status).toBe(400);
    expect((await send('PUT', '/api/groups/missing/task', { task: true })).status).toBe(404);
  });

  it('refuses a move into or out of a task group until the warning was confirmed', async () => {
    const group = await taskGroup();
    const plain = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Plain' }));
    conv('c1');
    expect((await send('PUT', '/api/conversations/c1/group', { groupId: plain.id })).status).toBe(200);
    const refused = await send('PUT', '/api/conversations/c1/group', { groupId: group.id });
    expect(refused.status).toBe(409);
    expect(store.groupOf('c1')).toBe(plain.id);
    expect((await send('PUT', '/api/conversations/c1/group', { groupId: group.id, confirmTask: true })).status).toBe(200);
    expect(store.groupOf('c1')).toBe(group.id);
    expect((await send('PUT', '/api/conversations/c1/group', { groupId: null })).status).toBe(409);
    expect((await send('PUT', '/api/conversations/c1/group', { groupId: null, confirmTask: true })).status).toBe(200);
    // The suggestions' reorganize cannot move it in either.
    expect((await send('POST', '/api/groups/reorganize', { move: [{ convId: 'c1', to: group.id }] })).status).toBe(409);
  });

  it('adds, changes and deletes cards, on threads of the task only', async () => {
    const group = await taskGroup();
    conv('c1', 'Schema');
    conv('c2', 'Elsewhere');
    await send('PUT', '/api/conversations/c1/group', { groupId: group.id, confirmTask: true });
    const card = await json<TaskCard>(await send('POST', `/api/groups/${group.id}/task/cards`, { title: ' Write tests ', threadId: 'c1' }));
    expect(card).toMatchObject({ title: 'Write tests', status: 'todo', threadId: 'c1', author: { kind: 'user' } });
    expect((await send('POST', `/api/groups/${group.id}/task/cards`, { title: '' })).status).toBe(400);
    expect((await send('POST', `/api/groups/${group.id}/task/cards`, { title: 'x', status: 'later' })).status).toBe(400);
    expect((await send('POST', `/api/groups/${group.id}/task/cards`, { title: 'x', threadId: 'c2' })).status).toBe(400);
    const moved = await json<TaskCard>(
      await send('PATCH', `/api/groups/${group.id}/task/cards/${card.id}`, { status: 'done', threadId: null, notes: 'Merged' }),
    );
    expect(moved).toMatchObject({ status: 'done', notes: 'Merged' });
    expect(moved.threadId).toBeUndefined();
    expect((await send('PATCH', `/api/groups/${group.id}/task/cards/c_missing`, { status: 'done' })).status).toBe(404);
    expect((await send('DELETE', `/api/groups/${group.id}/task/cards/${card.id}`)).status).toBe(200);
    expect((await send('DELETE', `/api/groups/${group.id}/task/cards/${card.id}`)).status).toBe(404);
  });

  it('sends the threads a message from the user, to one thread or all, and says what waits for each', async () => {
    const group = await taskGroup();
    conv('c1', 'Schema');
    conv('c2', 'API');
    await send('PUT', '/api/conversations/c1/group', { groupId: group.id, confirmTask: true });
    await send('PUT', '/api/conversations/c2/group', { groupId: group.id, confirmTask: true });
    const one = await json<TaskMessage>(await send('POST', `/api/groups/${group.id}/task/messages`, { text: 'Use Postgres', to: 'c2' }));
    expect(one).toMatchObject({ text: 'Use Postgres', to: { threadId: 'c2', title: 'API' } });
    expect(one.from).toBeUndefined();
    await json<TaskMessage>(await send('POST', `/api/groups/${group.id}/task/messages`, { text: 'Status?' }));
    expect((await send('POST', `/api/groups/${group.id}/task/messages`, { text: '  ' })).status).toBe(400);
    expect((await send('POST', `/api/groups/${group.id}/task/messages`, { text: 'x', to: 'c9' })).status).toBe(400);
    const board = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(board.messages.map((m) => m.text)).toEqual(['Use Postgres', 'Status?']);
    expect(board.waiting).toEqual({ c1: 1, c2: 2 });
  });

  it('sets a thread’s purpose, only in a task group', async () => {
    const group = await taskGroup();
    conv('c1');
    expect((await send('PUT', '/api/conversations/c1/task-purpose', { purpose: 'Tests' })).status).toBe(409);
    await send('PUT', '/api/conversations/c1/group', { groupId: group.id, confirmTask: true });
    expect((await send('PUT', '/api/conversations/c1/task-purpose', { purpose: '  Writes   the tests ' })).status).toBe(200);
    expect(store.taskThreads(group.id)[0]).toMatchObject({ purpose: 'Writes the tests', purposeBy: 'user' });
    expect((await send('PUT', '/api/conversations/c1/task-purpose', { purpose: 'x'.repeat(400) })).status).toBe(400);
  });

  it('refuses the board of a plain group', async () => {
    const plain = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Plain' }));
    expect((await send('POST', `/api/groups/${plain.id}/task/cards`, { title: 'x' })).status).toBe(409);
    expect((await send('POST', `/api/groups/${plain.id}/task/messages`, { text: 'x' })).status).toBe(409);
  });
});
