/*
 * Task groups' HTTP API (src/server/app.ts): making a group a task group and back, its board, cards and
 * messages, a thread's purpose, and a move into or out of a task group refused until the user confirmed
 * its warning.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readZip } from './zipReader';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROJECT_PLAN_LIMITS, TASK_LIMITS } from '../src/shared/types';
import type {
  ChatMessage,
  Conversation,
  ConversationGroup,
  ConversationSummary,
  TaskBoard,
  TaskCard,
  TaskMessage,
} from '../src/shared/types';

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
let orchestrator: InstanceType<typeof Orchestrator>;
const noPicker = { available: () => false, pick: async () => [] };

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

  it('replaces an outdated review immediately when an active project goal changes and coalesces unchanged saves', async () => {
    const draft = vi.spyOn(orchestrator.drafts, 'adjustments').mockImplementation(async (board) => [
      {
        id: 'idea',
        kind: 'add',
        title: 'New task',
        message: board.goal,
        purpose: 'Plan work',
        reason: 'Updated scope',
      },
    ]);
    const group = await taskGroup();
    const path = `/api/groups/${group.id}/task`;
    const edit = (goal: string) => send('PUT', path, { task: true, goal, review: 'manual' });
    const manual = (version: string | null) => send('POST', path + '/adjustments', { version });
    await json(await edit('Review the old export'));
    expect(draft).not.toHaveBeenCalled(); // Project creation and editing before the first task.
    store.moveToGroup(conv('writer').id, group.id);
    await json(await manual(null));
    await orchestrator.adjustments.settled();
    const old = store.taskBoard(group.id)!.adjustmentPlan!;
    await json(await edit(' Review the old export '));
    expect(store.taskBoard(group.id)?.adjustmentPlan).toEqual(old);
    expect(draft).toHaveBeenCalledTimes(1);

    let release!: () => void;
    const wait = new Promise<void>((resolve) => (release = resolve));
    draft.mockImplementationOnce(async (board) => {
      await wait;
      return [
        { id: 'outdated', kind: 'add', title: 'Discarded work', message: board.goal, purpose: 'Previous goal', reason: 'Earlier review' },
      ];
    });
    try {
      await json(await edit('Ship revised export'));
      const pending = store.taskBoard(group.id)!.adjustmentPlan!;
      expect(pending.state).toBe('planning');
      expect(pending.version).not.toBe(old.version);
      await json(await send('POST', path + '/adjustments/apply', { version: old.version, ids: ['idea'] }), 409);
      await json(await manual(old.version), 409);
      await json(await edit('Ship revised export'));
      expect(draft).toHaveBeenCalledTimes(2);
      await json(await edit('Ship final export'));
      expect(draft.mock.calls.at(-1)![0].goal).toBe('Ship final export');
    } finally {
      release();
    }
    await orchestrator.adjustments.settled();
    const fresh = (await json<TaskBoard>(await get(path))).adjustmentPlan!;
    expect(fresh.items).toMatchObject([{ id: 'idea', message: 'Ship final export' }]);
    expect(store.taskThreads(group.id)).toHaveLength(1);
    expect(draft).toHaveBeenCalledTimes(3);
    await json(await send('PUT', path, { task: false }));
    expect(store.goalReviewPending(group.id)).toBe(false);
    expect(draft).toHaveBeenCalledTimes(3);
  });

  it('keeps goal files across retries and goal edits, downloads originals only through their project, and drops them on removal', async () => {
    const group = await taskGroup();
    const other = await taskGroup('Other project');
    const route = `/api/groups/${group.id}/task`;
    const bytes = Buffer.from([0, 127, 255]);
    const attachments = [
      { name: 'brief.bin', data: bytes.toString('base64') },
      {
        name: 'sources',
        files: [
          { path: 'nested/brief.bin', data: bytes.toString('base64') },
          { path: '.git/config', data: '' },
        ],
      },
    ];
    const put = (input: unknown) => send('PUT', route, input);
    await json(await put({ task: true, attachments }));
    const { goalAttachments: originals } = await json<TaskBoard>(await get(route));
    expect(originals).toMatchObject([
      { name: 'brief.bin', size: 3 },
      { name: 'sources', size: 3, files: 1 },
    ]);
    await json(await put({ task: true, attachments }));
    await json(await put({ task: true, goal: 'Use the brief' }));
    expect((await json<TaskBoard>(await get(route))).goalAttachments).toEqual(originals);
    const download = (id: string) => get(route + '/attachments/' + id);
    const file = await download(originals![0]!.id);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toContain('attachment');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
    const folder = await download(originals![1]!.id);
    expect(folder.headers.get('content-type')).toBe('application/zip');
    expect(readZip(Buffer.from(await folder.arrayBuffer()))).toMatchObject([{ name: 'sources/nested/brief.bin', data: bytes }]);
    expect((await get(`/api/groups/${other.id}/task/attachments/${originals![0]!.id}`)).status).toBe(404);
    expect((await download('missing')).status).toBe(404);

    // An invalid upload is refused before creating the root or replacing the previously saved goal and files.
    const missing = join(root, 'invalid-goal-upload');
    await json(
      await put({ task: true, goal: 'Different', root: missing, createRoot: true, attachments: [{ name: 'bad', files: [] }] }),
      400,
    );
    expect(existsSync(missing)).toBe(false);
    expect(await json<TaskBoard>(await get(route))).toMatchObject({ goal: 'Use the brief', goalAttachments: originals });

    await json(await put({ task: false }));
    expect((await download(originals![0]!.id)).status).toBe(409);
    await json(await put({ task: true, goal: 'Restart' }));
    expect((await download(originals![0]!.id)).status).toBe(404);
    await json(await put({ task: true, attachments }));
    await json(await send('DELETE', `/api/groups/${group.id}`));
    expect([...store.storedFileData('project', group.id)]).toEqual([]);
  });

  it('starts a new chat in a project (its board’s New chat): in it before its first turn, with no warning, and placed by the user', async () => {
    const group = await taskGroup();
    const settings = { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: root };
    const agents = [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }];
    const made = await json<Conversation>(
      await send('POST', '/api/conversations', { title: 'Schema', agents, settings, groupId: group.id }),
    );
    expect(store.taskGroupOf(made.id)?.id).toBe(group.id);
    expect(store.taskThreads(group.id).map((th) => th.id)).toEqual([made.id]);
    // The lead agent never sorts it elsewhere: the user placed it.
    expect(store.isSorted(made.id)).toBe(true);
    // A group that is not there: nothing made.
    await json(await send('POST', '/api/conversations', { title: 'Lost', agents, settings, groupId: 'nope' }), 404);
    expect((await json<{ title: string }[]>(await get('/api/conversations'))).map((c) => c.title)).toEqual(['Schema']);
  });

  it('plans a project’s chats only for a project, in a mode it knows, starts only chats with a title and a first message, and sets a plan aside', async () => {
    const plain = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Plain' }));
    await json(await send('POST', `/api/groups/${plain.id}/task/plan`, { mode: 'review' }), 409);
    const group = await taskGroup();
    await json(await send('POST', `/api/groups/${group.id}/task/plan`, { mode: 'later' }), 400);
    await json(await send('POST', `/api/groups/${group.id}/task/plan/start`, { threads: [{ title: 'No message' }] }), 400);
    await json(await send('POST', `/api/groups/${group.id}/task/plan/start`, { threads: 'nope' }), 400);
    // A plan whose chats are starting already is not started twice.
    store.setTaskPlan(group.id, { state: 'starting', mode: 'review', threads: [{ title: 'A', purpose: '', message: 'Do A' }], at: 1 });
    await json(await send('POST', `/api/groups/${group.id}/task/plan/start`, { threads: [{ title: 'A', message: 'Do A' }] }), 409);
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).plan).toMatchObject({ state: 'starting' });
    expect(await json(await send('DELETE', `/api/groups/${group.id}/task/plan`))).toEqual({ ok: true });
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).plan).toBeUndefined();
  });

  it('rejects stale plan starts and serializes matching retries against replans, dismissals, demotion and deletion', async () => {
    const group = await taskGroup();
    const path = `/api/groups/${group.id}`;
    const threads = [{ title: 'Write', purpose: '', message: 'Write the notes' }];
    store.setTaskPlan(group.id, { state: 'proposed', mode: 'review', version: 'current', at: 1, threads });
    const start = (version?: string) => send('POST', `${path}/task/plan/start`, { threads, version });
    await json(await start('old'), 409);
    expect(store.taskThreads(group.id)).toHaveLength(0);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const launch = vi.spyOn(orchestrator, 'send').mockImplementation(async (id, _text, _uploads, _interrupt, request) => {
      await gate;
      store.recordTask(request!, id, false);
      return { queued: false };
    });
    const first = start('current');
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    const again = start('current');
    await json(await send('POST', `${path}/task/plan`, { mode: 'auto' }), 409);
    await json(await send('DELETE', `${path}/task/plan`), 409);
    await json(await send('PUT', `${path}/task`, { task: false }), 409);
    await json(await send('DELETE', path), 409);
    release();
    const result = await json<{ ids: string[] }>(await first);
    expect(await json(await again)).toEqual(result);
    expect(await json(await start())).toEqual(result);
    await json(await send('DELETE', `${path}/task/plan`));
    expect(await json(await start('current'))).toEqual(result);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(store.taskThreads(group.id).map((c) => c.id)).toEqual(result.ids);
    expect(store.taskBoard(group.id)?.plan).toBeUndefined();

    // Legacy clients can still start a different batch directly after the first one finished.
    const direct = await json<{ ids: string[] }>(
      await send('POST', `${path}/task/plan/start`, { threads: [{ title: 'Next', message: 'Continue' }] }),
    );
    expect(direct.ids).toHaveLength(1);
    expect(direct.ids).not.toEqual(result.ids);
    await json(await start('current'), 409);
  });

  it('changes a proposed plan’s chat by hand on the version the page shows, gives it a new one, and starts it as changed', async () => {
    const group = await taskGroup();
    const path = `/api/groups/${group.id}/task/plan`;
    const threads = [
      { title: 'Write', purpose: 'Writes the notes', message: 'Write the notes, then tell Read.' },
      { title: 'Read', purpose: 'Reads what Write wrote', message: 'Wait for Write, then read it.', dependsOn: ['Write'] },
    ];
    store.setTaskPlan(group.id, { state: 'proposed', mode: 'review', version: 'v1', at: 7, direction: 'Write, then read.', threads });
    const put = (index: number | string, body: Record<string, unknown>) => send('PUT', `${path}/threads/${index}`, body);
    const edit = {
      version: 'v1',
      title: 'Draft',
      purpose: 'Drafts the notes',
      message: 'Draft the notes, then tell Read.',
      renameMentions: true,
    };
    // What the route takes.
    for (const bad of [
      { ...edit, version: undefined },
      { ...edit, version: '' },
      { ...edit, title: '  ' },
      { ...edit, message: 5 },
      { ...edit, purpose: 'x'.repeat(TASK_LIMITS.purposeChars + 1) },
      { ...edit, dependsOn: 'Read' },
      { ...edit, dependsOn: [7] },
      { ...edit, renameMentions: 'yes' },
      // Write may not depend on Read, which depends on it; nor on a chat the plan does not have.
      { ...edit, dependsOn: ['Read'] },
      { ...edit, dependsOn: ['Ship'] },
    ]) {
      await json(await put(0, bad), 400);
    }
    for (const index of ['x', '-1', '1.5', '2']) await json(await put(index, edit), 400);
    // Another chat of the plan has that title; the plan the page shows is not the one kept.
    expect((await json<{ error: string }>(await put(0, { ...edit, title: 'read' }), 409)).error).toContain('read');
    await json(await put(0, { ...edit, version: 'old' }), 409);
    // A task the project has already: its start would be refused.
    store.moveToGroup(conv('shipping', 'Ship').id, group.id);
    expect((await json<{ error: string }>(await put(0, { ...edit, title: 'ship' }), 409)).error).toContain('ship');
    expect(store.storedTaskPlan(group.id)).toMatchObject({ version: 'v1', threads });

    const board = await json<TaskBoard>(await put(0, edit));
    expect(board.plan).toMatchObject({ state: 'proposed', mode: 'review', at: 7, direction: 'Write, then read.' });
    expect(board.plan!.threads).toEqual([
      { title: 'Draft', purpose: 'Drafts the notes', message: 'Draft the notes, then tell Read.' },
      { title: 'Read', purpose: 'Reads what Draft wrote', message: 'Wait for Draft, then read it.', dependsOn: ['Draft'] },
    ]);
    const version = board.plan!.version!;
    expect(version).not.toBe('v1');
    // A page that still shows the old plan: neither its start nor its edit lands.
    await json(await send('POST', `${path}/start`, { threads, version: 'v1' }), 409);
    await json(await put(1, { ...edit, title: 'Read', message: 'Read it' }), 409);
    // Without `renameMentions`, only what depends on it follows a new title.
    const renamed = await json<TaskBoard>(await put(0, { ...edit, version, title: 'Notes', renameMentions: false }));
    expect(renamed.plan!.threads![1]).toEqual({ ...board.plan!.threads![1], dependsOn: ['Notes'] });

    // Started as changed: the chats with their new titles, what they handle and depend on.
    vi.spyOn(orchestrator, 'send').mockImplementation(async (id, _text, _uploads, _interrupt, request) => {
      store.recordTask(request!, id, false);
      return { queued: false };
    });
    const now = renamed.plan!;
    const { ids } = await json<{ ids: string[] }>(await send('POST', `${path}/start`, { threads: now.threads, version: now.version }));
    const made = store.taskThreads(group.id).filter((thread) => ids.includes(thread.id));
    expect(made.map((thread) => [thread.title, thread.purpose])).toEqual([
      ['Notes', 'Drafts the notes'],
      ['Read', 'Reads what Draft wrote'],
    ]);
    expect(made[1]!.dependsOn).toEqual([made[0]!.id]);
    // Its chats made: nothing of the plan changes any more.
    await json(await put(0, { ...edit, version: now.version }), 409);
  });

  it('leaves a plan alone by hand while it is made, starting, failed or has chats to retry', async () => {
    const group = await taskGroup();
    const path = `/api/groups/${group.id}/task/plan/threads/0`;
    const threads = [{ title: 'Write', purpose: '', message: 'Write the notes' }];
    const body = { version: 'v1', title: 'Draft', message: 'Draft the notes' };
    await json(await send('PUT', path, body), 409);
    for (const plan of [
      { state: 'planning' as const, mode: 'review' as const, version: 'v1', at: 1 },
      { state: 'starting' as const, mode: 'review' as const, version: 'v1', at: 1, threads },
      { state: 'failed' as const, mode: 'review' as const, version: 'v1', at: 1, error: 'No lead' },
      { state: 'proposed' as const, mode: 'review' as const, version: 'v1', at: 1, threads, launch: { ids: ['made'], suggested: false } },
    ]) {
      store.setTaskPlan(group.id, plan);
      await json(await send('PUT', path, body), 409);
      expect(store.storedTaskPlan(group.id)).toEqual(plan);
    }
    // A plain group has no plan to change.
    const plain = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Plain' }));
    await json(await send('PUT', `/api/groups/${plain.id}/task/plan/threads/0`, body), 409);
  });

  it('counts a planned chat’s words by characters, carries a rename only where it names the chat, and refuses one that would cut', async () => {
    const group = await taskGroup();
    const path = (index: number) => `/api/groups/${group.id}/task/plan/threads/${index}`;
    // A title the lead member wrote with emoji, 80 characters but more UTF-16 units: saved again as it is.
    const emoji = `${'🚀'.repeat(40)}${'a'.repeat(40)}`;
    const threads = [
      { title: 'API', purpose: '', message: 'Build the API.' },
      { title: 'API docs', purpose: 'Documents the API', message: 'Wait for API, then write API docs.' },
      { title: emoji, purpose: '', message: `Wait for API docs and the API, then ship. ${'x'.repeat(PROJECT_PLAN_LIMITS.message - 80)}` },
    ];
    store.setTaskPlan(group.id, { state: 'proposed', mode: 'review', version: 'v1', at: 1, threads });
    const kept = await json<TaskBoard>(await send('PUT', path(2), { version: 'v1', title: emoji, message: 'Ship it.' }));
    expect(kept.plan!.threads![2]).toMatchObject({ title: emoji, message: 'Ship it.' });
    let version = kept.plan!.version!;
    expect(
      (await json<{ error: string }>(await send('PUT', path(2), { version, title: `${emoji}b`, message: 'Ship it.' }), 400)).error,
    ).toContain('80');
    // Renamed with its mentions: never inside "API docs".
    const renamed = await json<TaskBoard>(
      await send('PUT', path(0), { version, title: 'Backend', message: 'Build the API.', renameMentions: true }),
    );
    expect(renamed.plan!.threads![1]).toMatchObject({
      title: 'API docs',
      purpose: 'Documents the Backend',
      message: 'Wait for Backend, then write API docs.',
    });
    version = renamed.plan!.version!;
    // Carried into words near their limit, a longer title is refused, naming the chat, and nothing changes.
    store.setTaskPlan(group.id, {
      ...store.storedTaskPlan(group.id)!,
      threads: [
        renamed.plan!.threads![0]!,
        renamed.plan!.threads![1]!,
        { title: 'Ship', purpose: '', message: `${'x'.repeat(PROJECT_PLAN_LIMITS.message - 20)} Backend END` },
      ],
    });
    const before = store.storedTaskPlan(group.id);
    const refused = await json<{ error: string }>(
      await send('PUT', path(0), { version, title: 'A much longer backend title', message: 'Build the API.', renameMentions: true }),
      400,
    );
    expect(refused.error).toContain('Ship');
    expect(store.storedTaskPlan(group.id)).toEqual(before);
    // Not carried along, the rename is saved.
    await json(
      await send('PUT', path(0), { version, title: 'A much longer backend title', message: 'Build the API.', renameMentions: false }),
    );
  });

  it('makes interrupted planning and pre-receipt starts recoverable on server startup without creating chats', async () => {
    const plain = await taskGroup();
    store.setTaskPlan(plain.id, { state: 'planning', mode: 'review', at: 1 });
    const older = await taskGroup('Old launch');
    store.setTaskPlan(older.id, { state: 'starting', mode: 'auto', at: 2, threads: [{ title: 'Task', purpose: '', message: 'Read it' }] });
    const freshSettings = new SettingsStore(openDatabase(':memory:'));
    freshSettings.setLimits({ restartResumes: 0 });
    await new Orchestrator(store, new Hub(), freshSettings).resumeInterrupted();
    for (const { id } of [plain, older]) {
      expect(store.taskBoard(id)?.plan).toMatchObject({ state: 'failed', error: expect.any(String) });
      expect(store.taskThreads(id)).toEqual([]);
    }
  });

  it('sets a project’s folder once: a repository’s own top folder, made when asked, and shareable across projects', async () => {
    const group = await taskGroup();
    const folder = join(root, 'proj-a');
    // Missing: said so (the dialog asks), then made.
    await json(await send('PUT', `/api/groups/${group.id}/task`, { task: true, root: folder }), 404);
    const made = await json<ConversationGroup>(
      await send('PUT', `/api/groups/${group.id}/task`, { task: true, root: folder, createRoot: true }),
    );
    expect(made.task?.root).toBe(realpathSync(folder));
    expect(existsSync(join(folder, '.git'))).toBe(true);
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).root).toBe(realpathSync(folder));
    // Set once.
    mkdirSync(join(root, 'proj-b'));
    await json(await send('PUT', `/api/groups/${group.id}/task`, { task: true, root: join(root, 'proj-b') }), 409);
    // Not a folder inside another repository, but another project may share the same top folder.
    const other = await taskGroup('Second');
    mkdirSync(join(folder, 'sub'));
    await json(await send('PUT', `/api/groups/${other.id}/task`, { task: true, root: join(folder, 'sub') }), 400);
    const shared = await json<ConversationGroup>(await send('PUT', `/api/groups/${other.id}/task`, { task: true, root: folder }));
    expect(shared.task?.root).toBe(realpathSync(folder));
    // Made a plain group, it keeps its folder and can become a project again even while another project uses it.
    expect((await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: false }))).keptRoot).toBe(
      realpathSync(folder),
    );
    const reopened = await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Reopen' }));
    expect(reopened.task?.root).toBe(realpathSync(folder));

    // Moving a chat between two projects sharing the same folder keeps its cwd and existing worktree intact.
    const real = realpathSync(folder);
    const agents = [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }];
    const settings = { mode: 'relay', rounds: 1, maxHops: 5, permission: 'edit', cwd: real };
    const chatA = await json<Conversation>(
      await send('POST', '/api/conversations', { title: 'Task A', agents, settings, groupId: group.id }),
    );
    const chatB = await json<Conversation>(
      await send('POST', '/api/conversations', { title: 'Task B', agents, settings, groupId: other.id }),
    );
    // Give chatA a team worktree by moving a chat with local files into group first, or simulate via giveProjectFolder.
    const seed = join(root, 'seed-a');
    mkdirSync(seed);
    writeFileSync(join(seed, 'draft.txt'), 'draft\n');
    await orchestrator.giveProjectFolder(chatA.id, real, seed);
    const wtBefore = store.get(chatA.id)!.worktrees['@team']!.find((w) => w.root === real)!;
    await json(await send('PUT', `/api/conversations/${chatA.id}/group`, { groupId: other.id, confirmTask: true }));
    const movedChatA = store.get(chatA.id)!;
    expect(movedChatA.settings.cwd).toBe(real);
    expect(movedChatA.worktrees['@team']!.find((w) => w.root === real)?.path).toBe(wtBefore.path);
    expect(readFileSync(join(wtBefore.path, 'draft.txt'), 'utf8')).toBe('draft\n');

    // Deleting one project (with or without ?chats=delete) leaves the sibling project sharing the folder intact.
    const chatC = await json<Conversation>(
      await send('POST', '/api/conversations', { title: 'Task C', agents, settings, groupId: group.id }),
    );
    await json(await send('DELETE', `/api/groups/${group.id}?chats=delete`));
    expect(store.get(chatC.id)).toBeUndefined();
    expect(store.getGroup(other.id)?.task?.root).toBe(real);
    expect(store.get(chatB.id)?.settings.cwd).toBe(real);
    expect(existsSync(wtBefore.path)).toBe(true);
    expect(existsSync(join(real, '.git'))).toBe(true);
  });

  it('puts a chat started in the project, and one moved in, in the project’s folder, its old files in its team’s worktree; one moved out keeps it', async () => {
    const group = await taskGroup();
    const folder = join(root, 'proj-c');
    mkdirSync(folder);
    writeFileSync(join(folder, 'README.md'), 'game\n');
    await json(await send('PUT', `/api/groups/${group.id}/task`, { task: true, root: folder }));
    const real = realpathSync(folder);
    const agents = [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }];
    // Sent for other folders: started in the project's folder alone, no chats/ folder made in it.
    const settings = { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: root, extraCwds: [folder] };
    const started = await json<Conversation>(
      await send('POST', '/api/conversations', { title: 'Write the rules', agents, settings, groupId: group.id }),
    );
    expect(started.settings.cwd).toBe(real);
    expect(started.settings.extraCwds).toBeUndefined();
    expect(existsSync(join(real, 'chats'))).toBe(false);
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).threads[0]).toMatchObject({ folder: true });

    // Moved in: its old folder's files in its team's own worktree of the project; the old one as it was.
    const old = join(root, 'old-chat');
    mkdirSync(old);
    writeFileSync(join(old, 'notes.md'), 'mine\n');
    const moving = conv('mover', 'Notes');
    moving.settings.cwd = old;
    store.saveMeta(moving);
    await json(await send('PUT', `/api/conversations/mover/group`, { groupId: group.id, confirmTask: true }));
    const moved = store.get('mover')!;
    expect(moved.settings.cwd).toBe(real);
    const wt = moved.worktrees['@team']!.find((w) => w.root === real)!;
    expect(readFileSync(join(wt.path, 'notes.md'), 'utf8')).toBe('mine\n');
    expect(readFileSync(join(wt.path, 'README.md'), 'utf8')).toBe('game\n');
    expect(existsSync(join(real, 'notes.md'))).toBe(false);
    expect(existsSync(join(old, 'notes.md'))).toBe(true);

    // Its working directory is the project's folder alone: never changed to another, nor joined by one.
    await json(await send('PATCH', `/api/conversations/mover`, { settings: { ...moved.settings, cwd: old } }), 409);
    await json(await send('PATCH', `/api/conversations/mover`, { settings: { ...moved.settings, extraCwds: [old] } }), 409);
    // Its team's result is shared, not applied.
    await json(await send('POST', `/api/conversations/mover/agents/@team/apply`, {}), 409);
    // While Git is sharing, the conversation is reserved; a failed attempt releases both locks.
    const share = orchestrator as unknown as { shareInProject: (...args: unknown[]) => Promise<unknown> };
    let fail!: (reason: Error) => void;
    const failing = new Promise<never>((_, reject) => {
      fail = reject;
    });
    const delayed = vi.spyOn(share, 'shareInProject').mockImplementationOnce(() => failing);
    const firstShare = send('POST', '/api/conversations/mover/task-share', {});
    await vi.waitFor(() => expect(delayed).toHaveBeenCalledOnce());
    await json(await send('POST', '/api/conversations/mover/task-share', {}), 409);
    const plain = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Ordinary chats' }));
    const noFolder = await taskGroup('No folder');
    for (const destination of [null, plain.id, noFolder.id]) {
      await json(await send('PUT', '/api/conversations/mover/group', { groupId: destination, confirmTask: true }), 409);
    }
    const path = `/api/groups/${group.id}`;
    await json(await send('PUT', `${path}/task`, { task: false }), 409);
    await json(await send('DELETE', path), 409);
    await json(await send('DELETE', `${path}?chats=delete`), 409);
    expect(store.taskGroupOf(moved.id)?.id).toBe(group.id);
    expect(existsSync(join(real, 'notes.md'))).toBe(false);
    fail(new Error('The project is unavailable'));
    expect((await firstShare).status).toBe(500);
    delayed.mockRestore();
    // The user shares it: its notes reach the project's folder.
    expect(await json(await send('POST', `/api/conversations/mover/task-share`, {}))).toMatchObject({
      status: 'shared',
      files: ['notes.md'],
    });
    expect(readFileSync(join(real, 'notes.md'), 'utf8')).toBe('mine\n');
    // Once group deletion begins, shares cannot start during its asynchronous chat cleanup.
    let finishCleanup!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      finishCleanup = resolve;
    });
    const deleting = orchestrator.withProjectDeletion(group.id, () => cleanup);
    await json(await send('POST', '/api/conversations/mover/task-share', {}), 409);
    finishCleanup();
    await deleting;
    // Moved out: it keeps working in that folder, no longer the project's chat.
    await json(await send('PUT', `/api/conversations/mover/group`, { groupId: null, confirmTask: true }));
    expect(store.get('mover')!.settings.cwd).toBe(real);
    // Not a project's chat: nothing to share.
    await json(await send('POST', `/api/conversations/mover/task-share`, {}), 409);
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

  it('sends the threads a message from the user, to one thread or all, says what waits for each, and starts the thread it names', async () => {
    const group = await taskGroup();
    conv('c1', 'Schema');
    conv('c2', 'API');
    await send('PUT', '/api/conversations/c1/group', { groupId: group.id, confirmTask: true });
    await send('PUT', '/api/conversations/c2/group', { groupId: group.id, confirmTask: true });
    // No run here: whether the route asks the orchestrator to start the thread is what is checked.
    const wake = vi.spyOn(orchestrator, 'wakeThread').mockReturnValue(false);
    const one = await json<TaskMessage>(await send('POST', `/api/groups/${group.id}/task/messages`, { text: 'Use Postgres', to: 'c2' }));
    expect(one).toMatchObject({ text: 'Use Postgres', to: { threadId: 'c2', title: 'API' } });
    expect(one.from).toBeUndefined();
    expect(wake.mock.calls).toEqual([['c2']]);
    expect(store.pendingTaskWake('c2')?.request?.id).toBe(one.id);
    await json<TaskMessage>(await send('POST', `/api/groups/${group.id}/task/messages`, { text: 'Status?' }));
    // A message to every thread starts none.
    expect(wake).toHaveBeenCalledTimes(1);
    expect((await send('POST', `/api/groups/${group.id}/task/messages`, { text: '  ' })).status).toBe(400);
    expect((await send('POST', `/api/groups/${group.id}/task/messages`, { text: 'x', to: 'c9' })).status).toBe(400);
    const board = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(board.messages.map((m) => m.text)).toEqual(['Use Postgres', 'Status?']);
    expect(board.waiting).toEqual({ c1: 1, c2: 2 });
  });

  it('refuses stale manual starts after a move, while work is queued or running, and for decisions pending in the chat', async () => {
    const group = await taskGroup();
    const thread = conv('c1');
    store.moveToGroup(thread.id, group.id);
    store.addTaskMessage(group.id, { to: { threadId: thread.id, title: thread.title }, text: 'Review the release notes' });
    const read = (groupId = group.id) => send('POST', '/api/conversations/c1/task-read', { groupId });
    expect((await read('different-project')).status).toBe(409);
    const user: ChatMessage = { id: 'm1', author: { kind: 'user' }, createdAt: 1, parts: [], status: 'done' };
    thread.queue = [user];
    store.saveQueue(thread);
    expect(store.list(() => false)[0]?.hasQueuedMessages).toBe(true);
    expect((await read()).status).toBe(409);
    thread.queue = undefined;
    store.saveQueue(thread);
    expect(store.list(() => false)[0]?.hasQueuedMessages).toBeUndefined();
    const running = vi.spyOn(orchestrator, 'isRunning').mockReturnValue(true);
    expect((await read()).status).toBe(409);
    running.mockRestore();
    const approval = vi.spyOn(orchestrator, 'isWaiting').mockReturnValue(true);
    expect((await read()).status).toBe(409);
    expect(orchestrator.wakeThread(thread.id)).toBe(false);
    approval.mockRestore();
    thread.messages.push({ ...user, plan: { status: 'ready', lead: { provider: 'claude' }, awaitingConfirmation: true } });
    expect((await read()).status).toBe(409);
    thread.messages.pop();
    thread.messages.push({
      ...user,
      author: { kind: 'agent', agentId: 'a' },
      parts: [{ type: 'progress', status: 'blocked', text: 'Needs a date' }],
    });
    expect((await read()).status).toBe(409);
    expect(orchestrator.wakeThread(thread.id)).toBe(false);
    expect(thread.messages).toHaveLength(1);
    expect(store.taskWaiting(group.id)).toEqual({ c1: 1 });
  });

  it('keeps requests for the user pending across history limits, handles them once and isolates them by project', async () => {
    const group = await taskGroup();
    const other = await taskGroup('Another project');
    const base = `/api/groups/${group.id}/task`;
    const otherBase = `/api/groups/${other.id}/task`;
    conv('c1', 'API');
    await send('PUT', '/api/conversations/c1/group', { groupId: group.id, confirmTask: true });
    const wake = vi.spyOn(orchestrator, 'wakeThread').mockReturnValue(false);
    const pending = store.addTaskMessage(group.id, {
      from: { threadId: 'c1', title: 'API', name: 'Alice' },
      text: 'Pick a date',
      toUser: true,
    });
    expect(pending).toMatchObject({ toUser: true, text: 'Pick a date' });
    expect(pending.to).toBeUndefined();
    expect(wake).not.toHaveBeenCalled();
    expect(store.taskWaiting(group.id)).toEqual({});
    expect(store.taskMessagesFor(group.id, 'c1', 0, 10)).toEqual({ messages: [], total: 0 });
    for (const bad of [{ toUser: true }, { toUser: true, to: 'c1' }, { toUser: 'user' }]) {
      expect((await send('POST', base + '/messages', { text: 'Ambiguous', ...bad })).status).toBe(400);
    }
    for (let i = 0; i <= TASK_LIMITS.messagesKept; i++) store.addTaskMessage(group.id, { text: String(i) });
    const board = await json<TaskBoard>(await get(base));
    expect(board.messages).toHaveLength(TASK_LIMITS.messagesShown);
    expect(board.messages).not.toContainEqual(pending);
    expect(board.pendingForUser).toEqual([pending]);
    expect(store.taskMessages(group.id, 'all')).toHaveLength(TASK_LIMITS.messagesKept + 1);
    expect((await json<TaskMessage[]>(await get(base + '/messages')))[0]).toEqual(pending);
    expect((await json<TaskBoard>(await get(otherBase))).pendingForUser).toEqual([]);
    const path = '/messages/' + pending.id;
    expect((await send('PATCH', otherBase + path, { handled: true })).status).toBe(404);
    expect((await send('PATCH', base + path, { handled: false })).status).toBe(400);
    expect((await send('PATCH', base + '/messages/' + board.messages[0]!.id, { handled: true })).status).toBe(404);
    await json(await send('PATCH', base + path, { handled: true }));
    const handled = (await json<TaskMessage[]>(await get(base + '/messages')))[0]!;
    expect(handled).toMatchObject({ ...pending, handledAt: expect.any(Number) });
    const updatedAt = store.taskBoard(group.id)!.updatedAt;
    await json(await send('PATCH', base + path, { handled: true }));
    expect(store.taskBoard(group.id)).toMatchObject({ pendingForUser: [], updatedAt });
    const history = await json<TaskMessage[]>(await get(base + '/messages'));
    expect(history).toHaveLength(TASK_LIMITS.messagesKept);
    expect(history[0]).toEqual(handled);
    expect(wake).not.toHaveBeenCalled();
  });

  it('returns the retained message history for this project in order, including older messages outside the board preview', async () => {
    const project = await taskGroup();
    const other = await taskGroup('Other project');
    const { messagesKept, messagesShown } = TASK_LIMITS;
    for (let seq = 0; seq <= messagesKept; seq++) store.addTaskMessage(project.id, { text: String(seq) });
    store.addTaskMessage(other.id, { text: 'Another project' });
    const base = `/api/groups/${project.id}/task`;
    const history = await json<TaskMessage[]>(await get(`${base}/messages`));
    expect(history.map((m) => m.text)).toEqual(Array.from({ length: messagesKept }, (_, index) => String(index + 1)));
    expect((await json<TaskBoard>(await get(base))).messages).toEqual(history.slice(-messagesShown));
  });

  it('counts the messages each task sent another by name for the map, over every kept message, only between tasks in the project', async () => {
    const project = await taskGroup();
    const other = await taskGroup('Other project');
    for (const [id, title] of [
      ['m1', 'Research'],
      ['m2', 'Plan'],
      ['m3', 'Build'],
      ['m4', 'Leaving'],
    ] as const) {
      conv(id, title);
      store.moveToGroup(id, project.id);
    }
    const from = (id: string) => ({ threadId: id, title: id, name: 'Ann' });
    const to = (id: string) => ({ threadId: id, title: id });
    // More than the board shows: the counts take them all.
    const { messagesShown } = TASK_LIMITS;
    for (let n = 0; n < messagesShown; n++) store.addTaskMessage(project.id, { from: from('m1'), to: to('m2'), text: 'notes' }, 1_000 + n);
    store.addTaskMessage(project.id, { from: from('m2'), to: to('m3'), text: 'build it' }, 5_000);
    store.addTaskMessage(project.id, { from: from('m3'), to: to('m2'), text: 'done' }, 6_000);
    store.addTaskMessage(project.id, { from: from('m2'), to: to('m3'), text: 'thanks' }, 7_000);
    // Not drawn: to every task, to the user, from the user, to itself, with a task that left, in another project.
    store.addTaskMessage(project.id, { from: from('m1'), text: 'shared' }, 8_000);
    store.addTaskMessage(project.id, { from: from('m1'), toUser: true, text: 'for you' }, 8_000);
    store.addTaskMessage(project.id, { to: to('m1'), text: 'from you' }, 8_000);
    store.addTaskMessage(project.id, { from: from('m1'), to: to('m1'), text: 'self' }, 8_000);
    store.addTaskMessage(project.id, { from: from('m4'), to: to('m1'), text: 'bye' }, 8_000);
    store.addTaskMessage(other.id, { from: from('m1'), to: to('m2'), text: 'elsewhere' }, 8_000);
    store.moveToGroup('m4', null);
    const board = await json<TaskBoard>(await get(`/api/groups/${project.id}/task`));
    expect(board.messages).toHaveLength(messagesShown);
    expect(board.links).toEqual([
      { from: 'm1', to: 'm2', count: messagesShown, first: 1_000, last: 1_000 + messagesShown - 1 },
      { from: 'm2', to: 'm3', count: 2, first: 5_000, last: 7_000 },
      { from: 'm3', to: 'm2', count: 1, first: 6_000, last: 6_000 },
    ]);
    expect((await json<TaskBoard>(await get(`/api/groups/${other.id}/task`))).links).toEqual([]);
  });

  it('deletes a project with its chats only when asked: else they go back to Chats', async () => {
    const kept = await taskGroup('Kept');
    const gone = await taskGroup('Gone');
    conv('c1', 'Schema');
    conv('c2', 'API');
    conv('c3', 'Docs');
    await send('PUT', '/api/conversations/c1/group', { groupId: kept.id, confirmTask: true });
    await send('PUT', '/api/conversations/c2/group', { groupId: gone.id, confirmTask: true });
    await send('PUT', '/api/conversations/c3/group', { groupId: gone.id, confirmTask: true });
    expect((await send('DELETE', `/api/groups/${gone.id}?chats=maybe`)).status).toBe(400);
    await json(await send('DELETE', `/api/groups/${kept.id}`));
    await json(await send('DELETE', `/api/groups/${gone.id}?chats=delete`));
    const left = await json<ConversationSummary[]>(await get('/api/conversations'));
    expect(left.map((c) => [c.id, c.groupId])).toEqual([['c1', undefined]]);
    expect(store.get('c2')).toBeUndefined();
    expect((await json<ConversationGroup[]>(await get('/api/groups'))).map((g) => g.id)).toEqual([]);
  });

  it('starts deleting every chat in a deleted project together instead of one by one', async () => {
    const gone = await taskGroup('Gone');
    conv('c1', 'One');
    conv('c2', 'Two');
    await send('PUT', '/api/conversations/c1/group', { groupId: gone.id, confirmTask: true });
    await send('PUT', '/api/conversations/c2/group', { groupId: gone.id, confirmTask: true });
    const started: string[] = [];
    const release: Array<() => void> = [];
    const orig = orchestrator.deleteConversation.bind(orchestrator);
    orchestrator.deleteConversation = async (id: string) => {
      started.push(id);
      await new Promise<void>((r) => release.push(r));
      await orig(id);
    };
    try {
      const pending = send('DELETE', `/api/groups/${gone.id}?chats=delete`);
      await vi.waitFor(() => expect(started.sort()).toEqual(['c1', 'c2']));
      for (const r of release) r();
      await json(await pending);
    } finally {
      orchestrator.deleteConversation = orig;
    }
    expect(store.get('c1')).toBeUndefined();
    expect(store.get('c2')).toBeUndefined();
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

  it('starts a task depending on tasks of its project, and refuses others, as it refuses dependencies outside a project', async () => {
    const group = await taskGroup();
    const settings = { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: root };
    const agents = [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }];
    const make = (title: string, more: Record<string, unknown>) => send('POST', '/api/conversations', { title, agents, settings, ...more });
    const research = await json<Conversation>(await make('Research', { groupId: group.id }));
    const plan = await json<Conversation>(await make('Plan', { groupId: group.id, dependsOn: [research.id, research.id] }));
    expect(store.taskThreads(group.id).find((th) => th.id === plan.id)?.dependsOn).toEqual([research.id]);
    // The board says it, for the map.
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).threads.map((th) => th.dependsOn)).toEqual([
      undefined,
      [research.id],
    ]);

    const elsewhere = conv('elsewhere');
    const refused = async (more: Record<string, unknown>, says: RegExp) =>
      expect((await json<{ error: string }>(await make('Refused', more), 400)).error).toMatch(says);
    await refused({ groupId: group.id, dependsOn: [elsewhere.id] }, /only on tasks of its own project/);
    await refused({ dependsOn: [research.id] }, /only on tasks of its own project/);
    await refused({ groupId: group.id, dependsOn: 'Research' }, /dependsOn/);
    await refused({ groupId: group.id, dependsOn: [1] }, /dependsOn/);
    // Nothing made by a refused one.
    expect(store.taskThreads(group.id).map((th) => th.title)).toEqual(['Research', 'Plan']);
    expect((await json<{ title: string }[]>(await get('/api/conversations'))).map((c) => c.title)).not.toContain('Refused');
    // None, in a plain group or none: nothing to check.
    await json(await make('Loose', { dependsOn: [] }));
  });

  it('sets what a task depends on, in place of what it did: only in a project, only on its tasks, never in a loop nor past the limit', async () => {
    const group = await taskGroup();
    for (const id of ['c1', 'c2', 'c3']) {
      conv(id);
      await json(await send('PUT', `/api/conversations/${id}/group`, { groupId: group.id, confirmTask: true }));
    }
    const put = (id: string, dependsOn: unknown) => send('PUT', `/api/conversations/${id}/task-depends`, { dependsOn });
    const dependsOn = () => Object.fromEntries(store.taskThreads(group.id).map((th) => [th.id, th.dependsOn ?? []]));
    await json(await put('c3', ['c2', 'c1']));
    await json(await put('c2', ['c1']));
    expect(dependsOn()).toEqual({ c1: [], c2: ['c1'], c3: ['c1', 'c2'] });
    // A loop, directly or through another task, and its own task: refused, nothing changed.
    expect((await json<{ error: string }>(await put('c1', ['c3']), 400)).error).toMatch(/depend on each other/);
    expect((await json<{ error: string }>(await put('c1', ['c2']), 400)).error).toMatch(/depend on each other/);
    await json(await put('c2', ['c2']), 400);
    expect(dependsOn()).toEqual({ c1: [], c2: ['c1'], c3: ['c1', 'c2'] });
    // Its own replaced: c2 no longer depending on c1, c1 may depend on c2.
    await json(await put('c2', []));
    await json(await put('c1', ['c2']));
    expect(dependsOn()).toEqual({ c1: ['c2'], c2: [], c3: ['c1', 'c2'] });

    conv('out');
    expect((await json<{ error: string }>(await put('c1', ['out']), 400)).error).toMatch(/only on tasks of its own project/);
    await json(await put('out', []), 409);
    await json(await put('c1', 'c2'), 400);
    await json(await put('nope', []), 404);
    const many = Array.from({ length: TASK_LIMITS.dependsOn + 1 }, (_, i) => `x${i}`);
    for (const id of many) {
      conv(id);
      await json(await send('PUT', `/api/conversations/${id}/group`, { groupId: group.id, confirmTask: true }));
    }
    expect((await json<{ error: string }>(await put('c1', many), 400)).error).toMatch(new RegExp(`at most ${TASK_LIMITS.dependsOn} tasks`));
    await json(await put('c1', many.slice(1)));
  });

  it('refuses the board of a plain group', async () => {
    const plain = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Plain' }));
    expect((await send('POST', `/api/groups/${plain.id}/task/cards`, { title: 'x' })).status).toBe(409);
    expect((await send('POST', `/api/groups/${plain.id}/task/messages`, { text: 'x' })).status).toBe(409);
    expect((await get(`/api/groups/${plain.id}/task/messages`)).status).toBe(409);
  });

  it('surfaces pending schedule proposals and saved automations on the project board across create and dismiss', async () => {
    const group = await taskGroup('Say good morning every day at 09:00');
    const c1 = conv('c-auto');
    const c2 = conv('c-dismiss');
    await json(await send('PUT', `/api/conversations/${c1.id}/group`, { groupId: group.id, confirmTask: true }));
    await json(await send('PUT', `/api/conversations/${c2.id}/group`, { groupId: group.id, confirmTask: true }));

    // Add a pending schedule proposal to each task.
    const live1 = store.get(c1.id)!;
    live1.messages.push({
      id: 'm-p1',
      author: { kind: 'agent', agentId: live1.agents[0]!.id },
      agentName: live1.agents[0]!.name,
      createdAt: 2000,
      status: 'done',
      parts: [{ type: 'schedule', proposal: { text: 'Say good morning', repeat: { kind: 'daily', time: '09:00' } } }],
    });
    store.saveMessage(c1.id, live1.messages.at(-1)!, true);

    const live2 = store.get(c2.id)!;
    live2.messages.push({
      id: 'm-p2',
      author: { kind: 'agent', agentId: live2.agents[0]!.id },
      agentName: live2.agents[0]!.name,
      createdAt: 2500,
      status: 'done',
      parts: [{ type: 'schedule', proposal: { text: 'Optional evening recap', repeat: { kind: 'daily', time: '21:00' } } }],
    });
    store.saveMessage(c2.id, live2.messages.at(-1)!, true);

    const before = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(before.automations).toEqual([]);
    expect(before.scheduleProposals).toEqual([
      {
        threadId: c1.id,
        threadTitle: c1.title,
        messageId: 'm-p1',
        agentName: live1.agents[0]!.name,
        createdAt: 2000,
        proposal: { text: 'Say good morning', repeat: { kind: 'daily', time: '09:00' } },
      },
      {
        threadId: c2.id,
        threadTitle: c2.title,
        messageId: 'm-p2',
        agentName: live2.agents[0]!.name,
        createdAt: 2500,
        proposal: { text: 'Optional evening recap', repeat: { kind: 'daily', time: '21:00' } },
      },
    ]);

    // Accepting c1's proposal creates the automation and removes it from pending proposals.
    await json(
      await send('POST', `/api/conversations/${c1.id}/messages/m-p1/schedule`, {
        action: 'create',
        timeZone: 'Asia/Taipei',
      }),
    );
    // Dismissing c2's proposal removes it from pending proposals without creating an automation.
    await json(
      await send('POST', `/api/conversations/${c2.id}/messages/m-p2/schedule`, {
        action: 'dismiss',
        timeZone: 'Asia/Taipei',
      }),
    );

    const after = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(after.scheduleProposals).toEqual([]);
    expect(after.automations).toMatchObject([
      {
        threadId: c1.id,
        threadTitle: c1.title,
        text: 'Say good morning',
        repeat: { kind: 'daily', time: '09:00' },
        timeZone: 'Asia/Taipei',
        enabled: true,
      },
    ]);

    // Deleting c1's schedule clears it from the project board's automations.
    await json(await send('DELETE', `/api/conversations/${c1.id}/schedule`));
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).automations).toEqual([]);

    // Saving a schedule via PUT with fromProposal clears the pending proposal and adds the edited automation.
    live2.messages.push({
      id: 'm-p3',
      author: { kind: 'agent', agentId: live2.agents[0]!.id },
      agentName: live2.agents[0]!.name,
      createdAt: 3000,
      status: 'done',
      parts: [{ type: 'schedule', proposal: { text: 'Draft summary', repeat: { kind: 'daily', time: '18:00' } } }],
    });
    store.saveMessage(c2.id, live2.messages.at(-1)!, true);
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).scheduleProposals).toHaveLength(1);
    await json(
      await send('PUT', `/api/conversations/${c2.id}/schedule`, {
        text: 'Edited summary',
        repeat: { kind: 'weekly', days: [5], time: '17:00' },
        timeZone: 'Asia/Taipei',
        enabled: true,
        approvals: 'deny',
        missed: 'skip',
        newChat: false,
        fromProposal: 'm-p3',
      }),
    );
    const edited = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(edited.scheduleProposals).toEqual([]);
    expect(edited.automations).toMatchObject([
      {
        threadId: c2.id,
        text: 'Edited summary',
        repeat: { kind: 'weekly', days: [5], time: '17:00' },
      },
    ]);
  });

  it('validates and persists project default file permission and applies it to planned tasks', async () => {
    const group = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'PermProj' }));
    const projectDir = join(root, 'perm-proj-root');
    // Invalid permission or permission on task: false is refused.
    expect((await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Review', permission: 'invalid' })).status).toBe(400);
    expect((await send('PUT', `/api/groups/${group.id}/task`, { task: false, permission: 'read-only' })).status).toBe(400);

    const saved = await json<ConversationGroup>(
      await send('PUT', `/api/groups/${group.id}/task`, {
        task: true,
        goal: 'Review docs',
        root: projectDir,
        createRoot: true,
        permission: 'edit',
      }),
    );
    expect(saved.task?.permission).toBe('edit');
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).permission).toBe('edit');

    // Goal-only update preserves permission.
    await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Review all docs' }));
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).permission).toBe('edit');

    // Planned tasks started in this project inherit its permission level (`edit` -> permission: 'edit', approvals undefined).
    const started = await json<{ ids: string[] }>(
      await send('POST', `/api/groups/${group.id}/task/plan/start`, {
        threads: [{ title: 'Audit', purpose: 'Check docs', message: 'Check the docs' }],
      }),
    );
    const created = store.get(started.ids[0]!)!;
    expect(created.settings.permission).toBe('edit');
    expect(created.settings.approvals).toBeUndefined();

    // Changing to read-only starts subsequent planned tasks read-only.
    await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: true, permission: 'read-only' }));
    const ro = await json<{ ids: string[] }>(
      await send('POST', `/api/groups/${group.id}/task/plan/start`, {
        threads: [{ title: 'ReadOnlyAudit', purpose: 'Read only', message: 'Inspect only' }],
      }),
    );
    expect(store.get(ro.ids[0]!)!.settings.permission).toBe('read-only');
  });

  it('validates and persists project default leadReview and applies it only to tasks started from then on', async () => {
    const group = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'LeadReviewProj' }));
    const badRoot = join(root, 'lead-review-bad-root');
    // Non-boolean leadReview or leadReview on task: false is refused before creating any folder.
    expect(
      (await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Ship', root: badRoot, createRoot: true, leadReview: 'yes' }))
        .status,
    ).toBe(400);
    expect(existsSync(badRoot)).toBe(false);
    expect((await send('PUT', `/api/groups/${group.id}/task`, { task: false, leadReview: true })).status).toBe(400);

    const projectDir = join(root, 'lead-review-proj-root');
    const saved = await json<ConversationGroup>(
      await send('PUT', `/api/groups/${group.id}/task`, {
        task: true,
        goal: 'Ship with review',
        root: projectDir,
        createRoot: true,
        permission: 'edit',
        leadReview: true,
      }),
    );
    expect(saved.task?.leadReview).toBe(true);
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).leadReview).toBe(true);

    // Goal-only update preserves leadReview.
    await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Ship with thorough review' }));
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).leadReview).toBe(true);

    // Planned tasks started in this project inherit leadReview: true.
    const first = await json<{ ids: string[] }>(
      await send('POST', `/api/groups/${group.id}/task/plan/start`, {
        threads: [{ title: 'ReviewedTask', purpose: 'Work with review', message: 'Do the work' }],
      }),
    );
    expect(store.get(first.ids[0]!)!.settings.leadReview).toBe(true);

    // Turning leadReview off affects only subsequent tasks; already-started tasks keep their own setting.
    const updated = await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: true, leadReview: false }));
    expect(updated.task?.leadReview).toBeUndefined();
    expect((await json<TaskBoard>(await get(`/api/groups/${group.id}/task`))).leadReview).toBeUndefined();
    expect(store.get(first.ids[0]!)!.settings.leadReview).toBe(true);

    const second = await json<{ ids: string[] }>(
      await send('POST', `/api/groups/${group.id}/task/plan/start`, {
        threads: [{ title: 'UnreviewedTask', purpose: 'Work without review', message: 'Do more work' }],
      }),
    );
    expect(store.get(second.ids[0]!)!.settings.leadReview).toBeUndefined();

    // Re-enabling and demoting preserves keptLeadReview.
    await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: true, leadReview: true }));
    const plain = await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: false }));
    expect(plain.keptLeadReview).toBe(true);
  });

  it('keeps a project’s task review and how it started, refused on a plain group or when unknown, and sends what waited on when it stops asking', async () => {
    const group = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Reviewed' }));
    const path = `/api/groups/${group.id}/task`;
    expect((await send('PUT', path, { task: true, goal: 'Ship', review: 'sometimes' })).status).toBe(400);
    expect((await send('PUT', path, { task: true, goal: 'Ship', start: 'later' })).status).toBe(400);
    expect((await send('PUT', path, { task: false, review: 'manual' })).status).toBe(400);
    expect((await send('PUT', path, { task: false, start: 'auto' })).status).toBe(400);
    // Left out: a project goes on by itself, as one made before the choice.
    expect((await json<ConversationGroup>(await send('PUT', path, { task: true, goal: 'Ship' }))).task).not.toHaveProperty('review');
    const saved = await json<ConversationGroup>(await send('PUT', path, { task: true, review: 'manual', start: 'review' }));
    expect(saved.task).toMatchObject({ review: 'manual', start: 'review' });
    expect(await json<TaskBoard>(await get(path))).toMatchObject({ review: 'manual', start: 'review' });
    // A goal saved alone keeps both.
    await json(await send('PUT', path, { task: true, goal: 'Ship it' }));
    expect(store.getGroup(group.id)!.task).toMatchObject({ review: 'manual', start: 'review' });

    // Back to going on by itself: what waited for the user's review goes on.
    const changed = vi.spyOn(orchestrator, 'taskReviewChanged');
    await json(await send('PUT', path, { task: true, review: 'manual' }));
    expect(changed).not.toHaveBeenCalled();
    const auto = await json<ConversationGroup>(await send('PUT', path, { task: true, review: 'auto' }));
    expect(auto.task).not.toHaveProperty('review');
    expect(changed).toHaveBeenCalledExactlyOnceWith(group.id);
    await json(await send('PUT', path, { task: true, review: 'auto' }));
    expect(changed).toHaveBeenCalledTimes(1);
    changed.mockRestore();
  });

  it('approves a task’s finished work only while it waits for the user’s review, and starts a waiting task only once', async () => {
    const group = await taskGroup();
    await json(await send('PUT', `/api/groups/${group.id}/task`, { task: true, review: 'manual' }));
    const a = conv('rev-a', 'A');
    const b = conv('rev-b', 'B');
    for (const c of [a, b]) store.moveToGroup(c.id, group.id);
    // Not waiting for a review: nothing to approve.
    expect((await send('POST', `/api/conversations/${a.id}/task-review`)).status).toBe(409);
    expect((await send('POST', '/api/conversations/missing/task-review')).status).toBe(404);
    // Waiting for one (Relay's note handing it back): approved, the note says so and its held message goes out.
    const note: ChatMessage = {
      id: 'review-note',
      author: { kind: 'system' },
      parts: [{ type: 'text', text: 'Done, waits for your review.', handBack: 'task-review' }],
      createdAt: 2,
      status: 'done',
    };
    const reply: ChatMessage = {
      id: 'reply',
      author: { kind: 'agent', agentId: 'a' },
      parts: [{ type: 'text', text: 'Done.' }],
      createdAt: 1,
      status: 'done',
    };
    for (const m of [reply, note]) {
      a.messages.push(m);
      store.saveMessage(a.id, m, true);
    }
    store.addTaskMessage(group.id, { from: { threadId: a.id, title: 'A', name: 'Alice' }, text: 'For everyone', held: true });
    expect(store.taskWaiting(group.id)).toEqual({});
    await json(await send('POST', `/api/conversations/${a.id}/task-review`));
    // Marked approved: what its replies did not pass on before it was reviewed (`outstandingBlocks()`).
    expect(store.get(a.id)!.messages.at(-1)!.parts).toEqual([
      { type: 'text', text: 'You approved this task’s result, and the project goes on.', approved: true },
    ]);
    expect(store.taskWaiting(group.id)).toEqual({ [b.id]: 1 });
    expect((await send('POST', `/api/conversations/${a.id}/task-review`)).status).toBe(409);

    // A task waiting with its first message: started once, then nothing waits.
    store.holdTaskOpening(group.id, b.id, 'Go', false);
    const opened = vi.spyOn(orchestrator, 'send').mockResolvedValue(undefined as never);
    await json(await send('POST', `/api/conversations/${b.id}/task-opening`));
    expect(opened).toHaveBeenCalledWith(
      b.id,
      'Go',
      undefined,
      false,
      expect.objectContaining({ scope: 'project-plan', id: b.id }),
      expect.anything(),
    );
    expect(store.taskOpenings(group.id)).toEqual([]);
    expect((await send('POST', `/api/conversations/${b.id}/task-opening`)).status).toBe(409);
    opened.mockRestore();
  });

  it('settles the review a chat waited for once it leaves the project: moved out, the project made plain, or deleted', async () => {
    const reviewing = (c: Conversation) => {
      const note: ChatMessage = {
        id: `note-${c.id}`,
        author: { kind: 'system' },
        parts: [{ type: 'text', text: 'Done, waits for your review.', handBack: 'task-review' }],
        createdAt: 2,
        status: 'done',
      };
      c.messages.push(note);
      store.saveMessage(c.id, note, true);
    };
    const waits = (id: string) =>
      store
        .get(id)!
        .messages.at(-1)!
        .parts.some((p) => p.type === 'text' && p.handBack);
    const project = async (name: string) => {
      const group = await taskGroup(name);
      await json(await send('PUT', `/api/groups/${group.id}/task`, { task: true, review: 'manual' }));
      return group;
    };
    const moved = conv('leave-move', 'Moved');
    const plain = conv('leave-plain', 'Plain');
    const gone = conv('leave-gone', 'Gone');
    const [first, second, third] = [await project('First'), await project('Second'), await project('Third')];
    store.moveToGroup(moved.id, first.id);
    store.moveToGroup(plain.id, second.id);
    store.moveToGroup(gone.id, third.id);
    for (const c of [moved, plain, gone]) reviewing(c);
    // Into another project: not that project's review to wait for.
    await json(await send('PUT', `/api/conversations/${moved.id}/group`, { groupId: second.id, confirmTask: true }));
    expect(waits(moved.id)).toBe(false);
    expect(waits(plain.id)).toBe(true);
    await json(await send('PUT', `/api/groups/${second.id}/task`, { task: false }));
    expect(waits(plain.id)).toBe(false);
    await json(await send('DELETE', `/api/groups/${third.id}`));
    expect(waits(gone.id)).toBe(false);
  });

  it('rejects depending on discovery chats, surfaces failed openings and stalled blockers, supports discarding openings, and defers manual tasks when waitForDepends is set', async () => {
    const group = await taskGroup('DepReliability');
    const disc = conv('dep-disc', 'Clarify');
    const up = conv('dep-up', 'Upstream');
    const down = conv('dep-down', 'Downstream');
    store.moveToGroup(disc.id, group.id);
    store.setTaskRole(disc.id, 'discovery');
    store.moveToGroup(up.id, group.id);
    store.moveToGroup(down.id, group.id);

    // P0-3: depending on a discovery chat is refused via both task-depends and POST /api/conversations.
    expect((await send('PUT', `/api/conversations/${down.id}/task-depends`, { dependsOn: [disc.id] })).status).toBe(400);
    expect(
      (
        await send('POST', '/api/conversations', {
          title: 'Bad',
          groupId: group.id,
          dependsOn: [disc.id],
          agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: 'Helper' }],
          settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: root },
        })
      ).status,
    ).toBe(400);

    // P0-4: upstream never started -> surfaced as stalled ('not-started') while downstream waits on it.
    await json(await send('PUT', `/api/conversations/${down.id}/task-depends`, { dependsOn: [up.id] }));
    store.holdTaskOpening(group.id, down.id, 'Build downstream', false);
    const boardNotStarted = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(boardNotStarted.threads.find((th) => th.id === up.id)).toMatchObject({ stalled: 'not-started', blockingCount: 1 });

    // Upstream errored -> surfaced as stalled ('error').
    const errMsg: ChatMessage = {
      id: 'err-1',
      author: { kind: 'agent', agentId: 'a' },
      agentName: 'Alice',
      createdAt: 10,
      status: 'error',
      parts: [{ type: 'text', text: 'boom' }],
    };
    up.messages.push(errMsg);
    store.saveMessage(up.id, errMsg, true);
    const boardErr = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(boardErr.threads.find((th) => th.id === up.id)).toMatchObject({ stalled: 'error', blockingCount: 1 });

    // Upstream stopped by user -> surfaced as stalled ('stopped').
    const abortMsg: ChatMessage = {
      id: 'abort-1',
      author: { kind: 'agent', agentId: 'a' },
      agentName: 'Alice',
      createdAt: 20,
      status: 'aborted',
      interrupted: true,
      parts: [{ type: 'text', text: '' }],
    };
    up.messages.push(abortMsg);
    store.saveMessage(up.id, abortMsg, true);
    const boardStopped = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(boardStopped.threads.find((th) => th.id === up.id)).toMatchObject({ stalled: 'stopped', blockingCount: 1 });

    // Upstream had a prior done reply followed by an unanswered user turn (e.g. failed design) -> surfaced as 'error'.
    const priorDone: ChatMessage = {
      id: 'prior-done',
      author: { kind: 'agent', agentId: 'a' },
      agentName: 'Alice',
      createdAt: 22,
      status: 'done',
      parts: [{ type: 'text', text: 'first pass' }],
    };
    const unansweredUser: ChatMessage = {
      id: 'unanswered-user',
      author: { kind: 'user' },
      createdAt: 24,
      status: 'done',
      parts: [{ type: 'text', text: 'follow up that failed before reply' }],
    };
    up.messages.push(priorDone, unansweredUser);
    store.saveMessage(up.id, priorDone, true);
    store.saveMessage(up.id, unansweredUser, true);
    const boardUnanswered = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(boardUnanswered.threads.find((th) => th.id === up.id)).toMatchObject({ stalled: 'error', blockingCount: 1 });

    // P1-6: GET /api/conversations/:id exposes heldOpening, and DELETE discards it cleanly.
    const downConv = await json<Conversation>(await get(`/api/conversations/${down.id}`));
    expect(downConv.heldOpening).toEqual({ message: 'Build downstream', waitsFor: ['Upstream'] });
    await json(await send('DELETE', `/api/conversations/${down.id}/task-opening`));
    expect(store.taskOpenings(group.id)).toEqual([]);
    const downAfterDiscard = await json<Conversation>(await get(`/api/conversations/${down.id}`));
    expect(downAfterDiscard.heldOpening).toBeUndefined();
    expect((await send('DELETE', `/api/conversations/${down.id}/task-opening`)).status).toBe(409);

    // P1-7: POST /api/conversations with waitForDepends: true holds text-only opening and derives title when omitted.
    const sendSpy = vi.spyOn(orchestrator, 'send').mockResolvedValue(undefined as never);
    const created = await json<Conversation>(
      await send('POST', '/api/conversations', {
        firstMessage: 'Run after upstream finishes',
        groupId: group.id,
        dependsOn: [up.id],
        waitForDepends: true,
        agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: 'Helper' }],
        settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: root },
      }),
    );
    expect(sendSpy).not.toHaveBeenCalled();
    expect(created.title).toBe('Run after upstream finishes');
    expect(created.heldOpening).toEqual({ message: 'Run after upstream finishes', waitsFor: ['Upstream'] });

    // PUT /api/conversations/:id/task-depends emits a conversation SSE event for still-held tasks.
    const emitSpy = vi.spyOn(orchestrator, 'emitConversation');
    await json(await send('PUT', `/api/conversations/${created.id}/task-depends`, { dependsOn: [up.id] }));
    expect(emitSpy).toHaveBeenCalledWith(expect.objectContaining({ id: created.id }));
    emitSpy.mockRestore();

    // P0-1: failed release (even with empty error message) records non-empty openingError, skips silent retry, and succeeds on manual retry.
    const doneMsg: ChatMessage = {
      id: 'done-1',
      author: { kind: 'agent', agentId: 'a' },
      agentName: 'Alice',
      createdAt: 30,
      status: 'done',
      parts: [{ type: 'text', text: 'all done' }],
    };
    up.messages.push(doneMsg);
    store.saveMessage(up.id, doneMsg, true);
    sendSpy.mockRejectedValueOnce(new Error(''));
    orchestrator.releaseOpenings(group.id);
    await vi.waitFor(() => expect(store.taskOpening(created.id)?.lastError).toBe('Unknown error'));
    const boardFailed = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(boardFailed.threads.find((th) => th.id === created.id)).toMatchObject({
      held: true,
      waitsFor: [],
      openingError: 'Unknown error',
    });
    // Subsequent automatic releaseOpenings does not blindly retry the failed opening.
    const callsBefore = sendSpy.mock.calls.length;
    orchestrator.releaseOpenings(group.id);
    await new Promise((r) => setTimeout(r, 30));
    expect(sendSpy.mock.calls.length).toBe(callsBefore);
    // Explicit user retry succeeds and drops the opening.
    sendSpy.mockResolvedValueOnce(undefined as never);
    await json(await send('POST', `/api/conversations/${created.id}/task-opening`));
    expect(store.taskOpening(created.id)).toBeUndefined();
    sendSpy.mockRestore();
  });

  it('validates and forwards initial flag on project adjustment reviews', async () => {
    const draft = vi.spyOn(orchestrator.drafts, 'adjustments').mockResolvedValue([]);
    const group = await taskGroup();
    const path = `/api/groups/${group.id}/task/adjustments`;
    expect((await send('POST', path, { version: null, initial: 'yes' })).status).toBe(400);
    await json(await send('POST', path, { version: null, initial: true }));
    await orchestrator.adjustments.settled();
    expect(draft).toHaveBeenCalledWith(expect.objectContaining({ groupId: group.id }), '', expect.any(AbortSignal), true);
  });

  it('edits proposed project adjustments via PUT /api/groups/:id/task/adjustments/:itemId and enforces validation', async () => {
    const group = await taskGroup();
    const chat = await json<Conversation>(
      await send('POST', '/api/conversations', {
        title: 'Summary',
        groupId: group.id,
        agents: [{ name: 'Alice', provider: 'claude' }],
        settings: { cwd: root },
      }),
    );
    const card = await json<{ id: string }>(
      await send('POST', `/api/groups/${group.id}/task/cards`, { title: 'Collect notes', status: 'done' }),
    );
    const addItem = {
      id: 'adj-add',
      kind: 'add' as const,
      title: 'Draft notes',
      purpose: 'Draft',
      message: 'Draft the release notes.',
      reason: 'Missing task',
    };
    const purposeItem = {
      id: 'adj-purpose',
      kind: 'purpose' as const,
      threadId: chat.id,
      title: chat.title,
      previous: '',
      purpose: 'Summarize everything',
      reason: 'Clarify remit',
    };
    const messageItem = {
      id: 'adj-msg',
      kind: 'message' as const,
      threadId: chat.id,
      title: chat.title,
      message: 'Continue the summary.',
      reason: 'Idle task',
    };
    const reopenItem = {
      id: 'adj-reopen',
      kind: 'reopen' as const,
      cardId: card.id,
      title: 'Collect notes',
      reason: 'Needs rework',
    };
    const items = [addItem, purposeItem, messageItem, reopenItem];
    const board = store.adjustmentBoard(group.id)!;
    const { adjustmentTarget } = await import('../src/server/projectAdjustments');
    const targets = Object.fromEntries(items.map((item) => [item.id, adjustmentTarget(board, item)]));
    store.setAdjustments(group.id, { version: 'v1', state: 'proposed', at: 100, items, targets });

    const put = (itemId: string, body: unknown) =>
      send('PUT', `/api/groups/${group.id}/task/adjustments/${encodeURIComponent(itemId)}`, body);

    // Invalid body shapes / limits.
    await json(await put('adj-add', { version: '', title: 'X', message: 'Y' }), 400);
    await json(await put('adj-add', { version: 'v1', title: 123, message: 'Y' }), 400);
    await json(await put('adj-add', { version: 'v1', title: 'X', purpose: 123, message: 'Y' }), 400);
    await json(await put('adj-add', { version: 'v1', title: 'X', message: 123 }), 400);
    await json(await put('adj-add', { version: 'v1', title: 'a'.repeat(81), message: 'Y' }), 400);
    await json(await put('adj-add', { version: 'v1', title: 'X', message: 'Y', renameMentions: 'yes' }), 400);
    await json(await put('adj-add', { version: 'v1', title: 'X', message: 'Y', dependsOn: 'Summary' }), 400);
    await json(await put('adj-add', { version: 'v1', title: 'X', message: 'Y', dependsOn: Array(11).fill('Summary') }), 400);
    await json(await put('adj-add', { version: 'v1', title: 'X', message: 'Y', dependsOn: ['bad'.repeat(100)] }), 400);
    await json(await put('adj-purpose', { version: 'v1', purpose: '   ' }), 400);
    await json(await put('adj-msg', { version: 'v1', message: '   ' }), 400);
    await json(await put('adj-reopen', { version: 'v1', title: 'X' }), 400);
    await json(await send('PUT', '/api/groups/missing-group/task/adjustments/adj-add', { version: 'v1', title: 'X', message: 'Y' }), 404);

    // Valid emoji title at exact 80 code points is accepted.
    const emojiTitle = `${'🚀'.repeat(40)}${'a'.repeat(40)}`;
    const afterAdd = await json<TaskBoard>(
      await put('adj-add', { version: 'v1', title: emojiTitle, purpose: 'Own notes', message: 'Write them.', dependsOn: ['Summary'] }),
    );
    expect(afterAdd.adjustmentPlan!.version).not.toBe('v1');
    expect(afterAdd.adjustmentPlan!.items![0]).toMatchObject({
      title: emojiTitle,
      purpose: 'Own notes',
      message: 'Write them.',
      dependsOn: ['Summary'],
    });
    const v2 = afterAdd.adjustmentPlan!.version;

    // Stale version rejected with 409.
    await json(await put('adj-purpose', { version: 'v1', purpose: 'Stale' }), 409);

    // Edit purpose and message.
    const afterPurpose = await json<TaskBoard>(await put('adj-purpose', { version: v2, purpose: 'Own final summary' }));
    expect(afterPurpose.adjustmentPlan!.items![1]).toMatchObject({ purpose: 'Own final summary' });
    const v3 = afterPurpose.adjustmentPlan!.version;
    const afterMsg = await json<TaskBoard>(await put('adj-msg', { version: v3, message: 'Please finish the summary.' }));
    expect(afterMsg.adjustmentPlan!.items![2]).toMatchObject({ message: 'Please finish the summary.' });
    const v4 = afterMsg.adjustmentPlan!.version;

    // Mention expansion exceeding limit returns 400.
    const cur = store.storedAdjustments(group.id)!;
    store.setAdjustments(group.id, {
      ...cur,
      items: [{ ...addItem, title: 'API' }, cur.items![1]!, { ...messageItem, message: `${'x'.repeat(3993)} API` }, reopenItem],
      targets: { ...cur.targets!, [addItem.id]: adjustmentTarget(store.adjustmentBoard(group.id)!, { ...addItem, title: 'API' }) },
    });
    await json(
      await put('adj-add', {
        version: v4,
        title: 'Backend platform service',
        purpose: 'Draft',
        message: 'Write them.',
        dependsOn: [],
        renameMentions: true,
      }),
      400,
    );

    // Stale target returns 409 adjustment-target-changed.
    store.setTaskPurpose(chat.id, 'Changed elsewhere', 'user');
    const stale = await json<{ code?: string }>(await put('adj-purpose', { version: v4, purpose: 'Will fail' }), 409);
    expect(stale.code).toBe('adjustment-target-changed');

    // Plain group rejected.
    const plain = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Plain' }));
    await json(await send('PUT', `/api/groups/${plain.id}/task/adjustments/adj-add`, { version: 'v1', title: 'X', message: 'Y' }), 409);
  });

  it('edits and applies goal and brief adjustments through the HTTP API', async () => {
    const group = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Scope sync' }));
    await json(
      await send('PUT', `/api/groups/${group.id}/task`, {
        task: true,
        goal: 'Initial goal',
        brief: '## Scope\n- Initial spec',
        skipAdjustmentReview: true,
      }),
    );
    const goalItem = {
      id: 'adj-goal',
      kind: 'goal' as const,
      title: group.name,
      previous: 'Initial goal',
      goal: 'Revised goal',
      reason: 'Align goal',
    };
    const briefItem = {
      id: 'adj-brief',
      kind: 'brief' as const,
      title: group.name,
      previous: '## Scope\n- Initial spec',
      brief: '## Scope\n- Revised spec',
      reason: 'Align spec',
    };
    const items = [goalItem, briefItem];
    const board = store.adjustmentBoard(group.id)!;
    const { adjustmentTarget } = await import('../src/server/projectAdjustments');
    const targets = Object.fromEntries(items.map((item) => [item.id, adjustmentTarget(board, item)]));
    store.setAdjustments(group.id, { version: 'v1', state: 'proposed', at: 100, items, targets });

    // Validation errors on edit.
    await json(await send('PUT', `/api/groups/${group.id}/task/adjustments/adj-goal`, { version: 'v1', goal: '   ' }), 400);
    await json(await send('PUT', `/api/groups/${group.id}/task/adjustments/adj-goal`, { version: 'v1', goal: 'g'.repeat(2001) }), 400);
    await json(await send('PUT', `/api/groups/${group.id}/task/adjustments/adj-brief`, { version: 'v1', brief: '   ' }), 400);
    await json(await send('PUT', `/api/groups/${group.id}/task/adjustments/adj-brief`, { version: 'v1', brief: 'b'.repeat(24_001) }), 400);

    // Edit both inline.
    const afterGoal = await json<TaskBoard>(
      await send('PUT', `/api/groups/${group.id}/task/adjustments/adj-goal`, { version: 'v1', goal: 'Hand-edited goal' }),
    );
    expect(afterGoal.adjustmentPlan!.items![0]).toMatchObject({ goal: 'Hand-edited goal' });
    const afterBrief = await json<TaskBoard>(
      await send('PUT', `/api/groups/${group.id}/task/adjustments/adj-brief`, {
        version: afterGoal.adjustmentPlan!.version,
        brief: '## Scope\n- Hand-edited spec',
      }),
    );
    expect(afterBrief.adjustmentPlan!.items![1]).toMatchObject({ brief: '## Scope\n- Hand-edited spec' });

    // Apply both.
    const applied = await json<{ ids: string[] }>(
      await send('POST', `/api/groups/${group.id}/task/adjustments/apply`, {
        version: afterBrief.adjustmentPlan!.version,
        ids: ['adj-goal', 'adj-brief'],
      }),
    );
    expect(applied.ids).toEqual([]);
    expect((await json<TaskBoard>(await app.request(`/api/groups/${group.id}/task`, { headers: HOST }))).goal).toBe('Hand-edited goal');
    expect((await json<{ brief: string }>(await app.request(`/api/groups/${group.id}/task/brief`, { headers: HOST }))).brief).toBe(
      '## Scope\n- Hand-edited spec',
    );
    expect(store.goalReviewPending(group.id)).toBe(false);
  });

  it('reports execution-task progress on GET /api/groups and thread.finished on GET /api/groups/:id/task without false 100%', async () => {
    const group = await taskGroup('Release');
    // No execution tasks yet: progress is omitted even if a card is marked done.
    await json(await send('POST', `/api/groups/${group.id}/task/cards`, { title: 'Manual card', status: 'done' }));
    expect((await json<ConversationGroup[]>(await get('/api/groups'))).find((g) => g.id === group.id)?.task?.progress).toBeUndefined();

    const addMsg = (c: Conversation, msg: ChatMessage) => {
      c.messages.push(msg);
      store.saveMessage(c.id, msg, true);
    };

    // Discovery chat alone does not count as an execution task.
    const disc = conv('disc', 'Clarify');
    store.setTaskRole(disc.id, 'discovery');
    store.moveToGroup(disc.id, group.id);
    addMsg(disc, {
      id: 'dm1',
      author: { kind: 'agent', agentId: 'a' },
      parts: [{ type: 'text', text: 'Clarified.' }],
      createdAt: 2,
      status: 'done',
    });
    expect((await json<ConversationGroup[]>(await get('/api/groups'))).find((g) => g.id === group.id)?.task?.progress).toBeUndefined();

    // Add 3 execution tasks: t1 finished with a done card, t2 handed back for review with a done card, t3 held waiting on t2.
    const t1 = conv('t1', 'Backend');
    const t2 = conv('t2', 'Frontend');
    const t3 = conv('t3', 'QA');
    for (const c of [t1, t2, t3]) store.moveToGroup(c.id, group.id);
    addMsg(t1, {
      id: 'm1',
      author: { kind: 'agent', agentId: 'a' },
      parts: [{ type: 'text', text: 'Backend done.' }],
      createdAt: 2,
      status: 'done',
    });
    addMsg(t2, {
      id: 'm2',
      author: { kind: 'agent', agentId: 'a' },
      parts: [{ type: 'text', text: 'Frontend done.' }],
      createdAt: 2,
      status: 'done',
    });
    addMsg(t2, {
      id: 'm2-review',
      author: { kind: 'system' },
      parts: [{ type: 'text', text: 'Waiting for your review.', handBack: 'task-review' }],
      createdAt: 3,
      status: 'done',
    });
    store.setTaskDepends(t3.id, group.id, [t2.id]);
    store.holdTaskOpening(group.id, t3.id, 'Run QA', true);
    await json(await send('POST', `/api/groups/${group.id}/task/cards`, { title: 'API', status: 'done', threadId: t1.id }));
    await json(await send('POST', `/api/groups/${group.id}/task/cards`, { title: 'UI', status: 'done', threadId: t2.id }));

    const listed = (await json<ConversationGroup[]>(await get('/api/groups'))).find((g) => g.id === group.id);
    expect(listed?.task?.progress).toEqual({ done: 1, total: 3 });

    const board = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(board.threads.find((th) => th.id === disc.id)?.finished).toBeUndefined();
    expect(board.threads.find((th) => th.id === t1.id)?.finished).toBe(true);
    expect(board.threads.find((th) => th.id === t2.id)?.finished).toBe(false);
    expect(board.threads.find((th) => th.id === t3.id)?.finished).toBe(false);

    // Adding an unfinished card to t1 drops completed execution tasks to 0/3 even while its turn was settled.
    const todoCard = await json<TaskCard>(
      await send('POST', `/api/groups/${group.id}/task/cards`, { title: 'Migration', status: 'todo', threadId: t1.id }),
    );
    expect((await json<ConversationGroup[]>(await get('/api/groups'))).find((g) => g.id === group.id)?.task?.progress).toEqual({
      done: 0,
      total: 3,
    });

    // Completing that card restores 1/3, and renaming the group keeps progress intact.
    await json(await send('PATCH', `/api/groups/${group.id}/task/cards/${todoCard.id}`, { status: 'done' }));
    const renamed = await json<ConversationGroup>(await send('PATCH', `/api/groups/${group.id}`, { name: 'Release v2' }));
    expect(renamed.task?.progress).toEqual({ done: 1, total: 3 });

    // A Stop-held task (`heldByStop`) whose last agent reply was `done` must never report finished or count in progress.
    t1.heldByStop = true;
    store.saveMeta(t1);
    const boardHeldByStop = await json<TaskBoard>(await get(`/api/groups/${group.id}/task`));
    expect(boardHeldByStop.threads.find((th) => th.id === t1.id)?.finished).toBe(false);
    expect((await json<ConversationGroup[]>(await get('/api/groups'))).find((g) => g.id === group.id)?.task?.progress).toEqual({
      done: 0,
      total: 3,
    });
  });

  it('supports multi-folder projects: create with extraRoots, validate constraints, add/remove afterwards, sync chats, Files and Preview', async () => {
    const primary = join(root, 'mf-frontend');
    const extraA = join(root, 'mf-backend');
    const extraB = join(root, 'mf-shared');
    const nested = join(primary, 'packages');
    mkdirSync(nested, { recursive: true });
    mkdirSync(extraA, { recursive: true });
    mkdirSync(extraB, { recursive: true });
    writeFileSync(join(primary, 'index.html'), '<h1>Frontend</h1>\n');
    writeFileSync(join(extraA, 'index.html'), '<h1>Backend</h1>\n');
    writeFileSync(join(extraB, 'lib.ts'), 'export const v = 1;\n');

    const group = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Multi-repo' }));
    // Refuses extraRoots without primary root, nested folders, duplicates, and over MAX_CWDS.
    await json(await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Ship', extraRoots: [extraA] }), 400);
    await json(await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Ship', root: primary, extraRoots: [nested] }), 400);
    await json(await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Ship', root: primary, extraRoots: [primary] }), 400);
    await json(
      await send('PUT', `/api/groups/${group.id}/task`, {
        task: true,
        goal: 'Ship',
        root: primary,
        extraRoots: Array.from({ length: 8 }, (_, i) => join(root, `mf-too-many-${i}`)),
        createRoot: true,
      }),
      400,
    );

    // Create project with primary + extraA.
    const created = await json<ConversationGroup>(
      await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Ship fullstack', root: primary, extraRoots: [extraA] }),
    );
    const realPrimary = realpathSync(primary);
    const realA = realpathSync(extraA);
    const realB = realpathSync(extraB);
    expect(created.task?.root).toBe(realPrimary);
    expect(created.task?.extraRoots).toEqual([realA]);

    // New chat in the project gets both primary and extraA, whatever folders were sent.
    const agents = [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }];
    const chat = await json<Conversation>(
      await send('POST', '/api/conversations', {
        title: 'API work',
        agents,
        settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: root },
        groupId: group.id,
      }),
    );
    expect(chat.settings.cwd).toBe(realPrimary);
    expect(chat.settings.extraCwds).toEqual([realA]);

    // Saving non-folder settings on a multi-folder project chat succeeds; changing cwd or extraCwds returns 409.
    const patched = await json<Conversation>(
      await send('PATCH', `/api/conversations/${chat.id}`, {
        settings: { ...chat.settings, rounds: 2 },
      }),
    );
    expect(patched.settings.rounds).toBe(2);
    expect(patched.settings.extraCwds).toEqual([realA]);
    await json(
      await send('PATCH', `/api/conversations/${chat.id}`, {
        settings: { ...patched.settings, extraCwds: [realB] },
      }),
      409,
    );

    // Board Files exposes both roots (cwd and cwd:1 with cwd index 1), read-only.
    const filesPrimary = await json<{
      roots: { id: string; path: string; cwd?: number }[];
      entries: { name: string }[];
      writable: boolean;
    }>(await get(`/api/groups/${group.id}/files`));
    expect(filesPrimary.writable).toBe(false);
    expect(filesPrimary.roots.map((r) => ({ id: r.id, cwd: r.cwd }))).toEqual([
      { id: 'cwd', cwd: undefined },
      { id: 'cwd:1', cwd: 1 },
    ]);
    expect(filesPrimary.entries.some((e) => e.name === 'index.html')).toBe(true);
    const filesExtra = await json<{ root: string; entries: { name: string }[] }>(await get(`/api/groups/${group.id}/files?root=cwd:1`));
    expect(filesExtra.root).toBe('cwd:1');
    expect(filesExtra.entries.some((e) => e.name === 'index.html')).toBe(true);

    // Board App Preview accepts cwd and cwd:1, refuses out-of-range cwd:2 and worktrees.
    await json(
      await send('POST', `/api/groups/${group.id}/preview/target`, { root: 'cwd:1', folder: '', entry: 'index.html', mode: 'static' }),
      200,
    );
    await json(
      await send('POST', `/api/groups/${group.id}/preview/target`, { root: 'cwd:2', folder: '', entry: 'index.html', mode: 'static' }),
      400,
    );
    await json(
      await send('POST', `/api/groups/${group.id}/preview/target`, { root: '@team', folder: '', entry: 'index.html', mode: 'static' }),
      400,
    );

    // Add extraB after creation: syncs existing chat's extraCwds immediately.
    const added = await json<ConversationGroup>(
      await send('PUT', `/api/groups/${group.id}/task`, { task: true, extraRoots: [extraA, extraB] }),
    );
    expect(added.task?.extraRoots).toEqual([realA, realB]);
    expect(store.get(chat.id)?.settings.extraCwds).toEqual([realA, realB]);

    // Remove extraA after creation: syncs existing chat's extraCwds immediately.
    const removed = await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: true, extraRoots: [extraB] }));
    expect(removed.task?.extraRoots).toEqual([realB]);
    expect(store.get(chat.id)?.settings.extraCwds).toEqual([realB]);

    // Combined 404 CWD_MISSING reports both missing root and missing extraRoots without touching disk;
    // invalid extraRoots with createRoot: true never creates root on disk.
    const missingGroup = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'MissingBoth' }));
    const missingPrimary = join(root, 'mf-missing-primary');
    const missingExtra = join(root, 'mf-missing-extra');
    const missingRes = await json<{ code?: string; paths?: string[] }>(
      await send('PUT', `/api/groups/${missingGroup.id}/task`, {
        task: true,
        goal: 'Missing folders check',
        root: missingPrimary,
        extraRoots: [missingExtra],
      }),
      404,
    );
    expect(missingRes.code).toBe('cwd-missing');
    expect(missingRes.paths).toEqual([missingPrimary, missingExtra]);
    expect(existsSync(missingPrimary)).toBe(false);
    expect(existsSync(missingExtra)).toBe(false);

    // Invalid nested extraRoots with createRoot: true must fail BEFORE creating missingPrimary on disk.
    await json(
      await send('PUT', `/api/groups/${missingGroup.id}/task`, {
        task: true,
        goal: 'Nested check',
        root: missingPrimary,
        extraRoots: [join(missingPrimary, 'sub')],
        createRoot: true,
      }),
      400,
    );
    expect(existsSync(missingPrimary)).toBe(false);

    // Busy project refuses extraRoots update with 409 BEFORE creating a newly requested missing extra folder on disk.
    const busyExtra = join(root, 'mf-busy-extra');
    const busySpy = vi.spyOn(orchestrator, 'isProjectFoldersBusy').mockReturnValue(true);
    try {
      await json(
        await send('PUT', `/api/groups/${group.id}/task`, {
          task: true,
          extraRoots: [extraB, busyExtra],
          createRoot: true,
        }),
        409,
      );
      expect(existsSync(busyExtra)).toBe(false);
    } finally {
      busySpy.mockRestore();
    }

    // Demoting to plain group preserves keptRoot and keptExtraRoots; extraRoots refused on task: false.
    await json(await send('PUT', `/api/groups/${group.id}/task`, { task: false, extraRoots: [] }), 400);
    const plain = await json<ConversationGroup>(await send('PUT', `/api/groups/${group.id}/task`, { task: false }));
    expect(plain.keptRoot).toBe(realPrimary);
    expect(plain.keptExtraRoots).toEqual([realB]);
  });

  it('promotes pending project working state ledger entries via PUT /api/groups/:id/task when switching manual -> auto and preserves active/archived across switches', async () => {
    const group = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Ledger HTTP Switch' }));
    await json(
      await send('PUT', `/api/groups/${group.id}/task`, {
        task: true,
        goal: 'Ship ledger',
        review: 'manual',
        skipAdjustmentReview: true,
      }),
    );
    store.saveProjectLedgerEntry({
      id: 'pl_http_pend',
      groupId: group.id,
      category: 'decision',
      text: 'Pending decision',
      state: 'pending',
      author: { kind: 'agent', name: 'Claude', provider: 'claude' },
      createdAt: 100,
      updatedAt: 100,
    });
    store.saveProjectLedgerEntry({
      id: 'pl_http_arch',
      groupId: group.id,
      category: 'correction',
      text: 'Archived correction',
      state: 'archived',
      author: { kind: 'user' },
      createdAt: 100,
      updatedAt: 100,
    });

    // Switch manual -> auto: promotes pending to active, leaves archived archived.
    await json(
      await send('PUT', `/api/groups/${group.id}/task`, {
        task: true,
        goal: 'Ship ledger',
        review: 'auto',
        skipAdjustmentReview: true,
      }),
    );
    const afterAuto = await json<{ entries: { id: string; state: string }[] }>(await get(`/api/groups/${group.id}/task/ledger?archived=1`));
    expect(afterAuto.entries.find((e) => e.id === 'pl_http_pend')?.state).toBe('active');
    expect(afterAuto.entries.find((e) => e.id === 'pl_http_arch')?.state).toBe('archived');

    // Switch auto -> manual: preserves already-active entries and archived entries.
    await json(
      await send('PUT', `/api/groups/${group.id}/task`, {
        task: true,
        goal: 'Ship ledger',
        review: 'manual',
        skipAdjustmentReview: true,
      }),
    );
    const afterManual = await json<{ entries: { id: string; state: string }[] }>(
      await get(`/api/groups/${group.id}/task/ledger?archived=1`),
    );
    expect(afterManual.entries.find((e) => e.id === 'pl_http_pend')?.state).toBe('active');
    expect(afterManual.entries.find((e) => e.id === 'pl_http_arch')?.state).toBe('archived');
  });
});
