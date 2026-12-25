/*
 * The Files panel's writes over HTTP (`PUT /api/conversations/:id/files/text`, `POST …/files/upload`,
 * `POST …/files/folder`, `DELETE …/files` in src/server/app.ts): what the listing says about a root, a
 * save and its conflict, a new file, an upload (including subfolders and empty folders) and its
 * replacement, and what they refuse: an agent's worktree, a folder where edit mode is refused, a run
 * writing in the folder (this chat's or another's), too much, a request that is not the UI's.
 */
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FILE_CHANGED,
  FILE_EDIT_LIMITS,
  FILE_EXISTS,
  FILE_LIMITS,
  FOLDER_BUSY,
  type Conversation,
  type FileListing,
  type FilePreview,
} from '../src/shared/types';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-files-edit-api-')));
process.env.RELAY_DATA_DIR = join(root, 'data');

const { createApp } = await import('../src/server/app');
const { openDatabase } = await import('../src/server/db');
const { Hub } = await import('../src/server/hub');
const { Orchestrator } = await import('../src/server/orchestrator');
const { ProviderService } = await import('../src/server/providers');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');
const { AgentRunError, runners } = await import('../src/server/agents');
const { removeTree } = await import('../src/server/fsRemove');

afterAll(() => removeTree(root, { restore: true }));

// A fake CLI that waits until it is stopped, writing nothing.
beforeAll(() => {
  runners.claude = {
    provider: 'claude',
    async run(o) {
      o.onEvent({ type: 'text', text: 'working…' });
      if (!o.signal?.aborted) await new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }));
      throw new AgentRunError('stopped', true);
    },
  };
});

let app: ReturnType<typeof createApp>;
let orchestrator: InstanceType<typeof Orchestrator>;
let store: InstanceType<typeof Store>;
let project: string;
let n = 0;
const noPicker = { available: () => false, pick: async () => [] };

beforeEach(() => {
  const db = openDatabase(':memory:');
  const settings = new SettingsStore(db);
  store = new Store(db);
  const hub = new Hub();
  orchestrator = new Orchestrator(store, hub, settings);
  app = createApp({ auth: null, store, settings, hub, orchestrator, providers: new ProviderService(settings), folderPicker: noPicker });
  project = join(root, `project-${++n}`);
  mkdirSync(join(project, 'notes'), { recursive: true });
  writeFileSync(join(project, 'queue.csv'), 'date,text\n');
});

const HOST = { host: '127.0.0.1:8787' };
const send = (method: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const get = (path: string) => app.request(path, { headers: { ...HOST, 'x-relay-lang': 'en' } });

async function createConversation(settings: Record<string, unknown> = {}, cwd = project): Promise<Conversation> {
  const res = await send('POST', '/api/conversations', {
    agents: [{ name: 'Alice', provider: 'claude', role: '' }],
    settings: { mode: 'roundtable', permission: 'edit', cwd, ...settings },
  });
  expect(res.status).toBe(200);
  return (await res.json()) as Conversation;
}

const base = (conv: Conversation) => `/api/conversations/${conv.id}/files`;
const preview = async (conv: Conversation, path: string) =>
  (await (await get(`${base(conv)}/preview?path=${encodeURIComponent(path)}`)).json()) as FilePreview;
const save = (conv: Conversation, body: Record<string, unknown>) => send('PUT', `${base(conv)}/text`, body);
const upload = (conv: Conversation, body: Record<string, unknown>) => send('POST', `${base(conv)}/upload`, body);
const mkdir = (conv: Conversation, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  send('POST', `${base(conv)}/folder`, body, headers);
const errorOf = async (res: Response) => (await res.json()) as { error: string; code?: string };

describe('editing a file', () => {
  it('says the working directory takes writes, saves over the version loaded, and refuses a stale one', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const listing = (await (await get(`${base(conv)}?path=`)).json()) as FileListing;
    expect(listing).toMatchObject({ writable: true });
    expect(listing.readOnly).toBeUndefined();

    const loaded = await preview(conv, 'queue.csv');
    const res = await save(conv, { path: 'queue.csv', text: 'date,text\n2026-11-23,Hi\n', version: loaded.version });
    expect(res.status).toBe(200);
    const written = await res.json();
    expect(written).toMatchObject({ path: 'queue.csv', size: 24 });
    expect(readFileSync(join(project, 'queue.csv'), 'utf8')).toBe('date,text\n2026-11-23,Hi\n');
    expect((await preview(conv, 'queue.csv')).version).toBe(written.version);

    // Saved again over the first version: the file changed since.
    const stale = await save(conv, { path: 'queue.csv', text: 'mine', version: loaded.version });
    expect(stale.status).toBe(409);
    expect(await errorOf(stale)).toMatchObject({ code: FILE_CHANGED, error: expect.stringContaining('changed since you opened it') });
    expect(readFileSync(join(project, 'queue.csv'), 'utf8')).toBe('date,text\n2026-11-23,Hi\n');
  });

  it('makes a new file, and refuses a name taken or one no system takes', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    expect((await save(conv, { root: 'cwd', path: 'notes/plan.md', text: '', version: null })).status).toBe(200);
    expect(readFileSync(join(project, 'notes', 'plan.md'), 'utf8')).toBe('');
    const taken = await save(conv, { path: 'notes/plan.md', text: '', version: null });
    expect(taken.status).toBe(409);
    expect((await errorOf(taken)).code).toBe(FILE_EXISTS);
    const bad = await save(conv, { path: 'notes/CON', text: '', version: null });
    expect(bad.status).toBe(400);
    expect((await errorOf(bad)).error).toContain('a name Windows keeps for devices');
    for (const body of [
      { path: 'x.txt', text: 1, version: null },
      { path: 'x.txt', text: '' },
      { path: 5, text: '', version: null },
      { root: 3, path: 'x', text: '', version: null },
    ]) {
      expect((await save(conv, body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('refuses .git, links, what the server withholds, and paths outside', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    mkdirSync(join(project, '.git'));
    writeFileSync(join(project, '.git', 'config'), '[core]\n');
    const outside = join(root, `outside-${n}`);
    mkdirSync(outside);
    symlinkSync(outside, join(project, 'out'), 'dir');
    for (const path of ['.git/config', '.GIT/config', '../x.txt', '/etc/passwd', 'missing/x.txt']) {
      expect((await save(conv, { path, text: 'x', version: null })).status, path).toBe(404);
    }
    expect((await save(conv, { path: 'out/x.txt', text: 'x', version: null })).status).toBe(403);
    expect((await upload(conv, { dir: 'out', name: 'x.txt', data: 'eA==' })).status).toBe(403);
    expect(existsSync(join(outside, 'x.txt'))).toBe(false);
    expect(readFileSync(join(project, '.git', 'config'), 'utf8')).toBe('[core]\n');
  });

  it("keeps an agent's worktree and a folder that holds Harness Relay's data read-only", async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const live = store.get(conv.id)!;
    const agentId = live.agents[0]!.id;
    const wt = join(root, `wt-${n}`);
    mkdirSync(wt);
    writeFileSync(join(wt, 'result.txt'), 'theirs\n');
    live.worktrees[agentId] = [{ root: project, path: wt, branch: 'relay/x', base: 'b', needsReset: false }];
    const listing = (await (await get(`${base(conv)}?root=${encodeURIComponent(agentId)}&path=`)).json()) as FileListing;
    expect(listing).toMatchObject({ writable: false, readOnly: expect.stringContaining('worktree') });
    const loaded = (await (await get(`${base(conv)}/preview?root=${encodeURIComponent(agentId)}&path=result.txt`)).json()) as FilePreview;
    const res = await save(conv, { root: agentId, path: 'result.txt', text: 'mine', version: loaded.version });
    expect(res.status).toBe(403);
    expect((await upload(conv, { root: agentId, dir: '', name: 'x.txt', data: 'eA==' })).status).toBe(403);
    expect(readFileSync(join(wt, 'result.txt'), 'utf8')).toBe('theirs\n');
    expect((await save(conv, { root: 'nope', path: 'x', text: '', version: null })).status).toBe(404);

    // A read-only chat may work in a folder that holds the data folder; the Files panel writes nothing there.
    const top = await createConversation({ permission: 'read-only' }, root);
    expect(await (await get(`${base(top)}?path=`)).json()).toMatchObject({
      writable: false,
      readOnly: expect.stringContaining('Harness Relay'),
    });
    expect((await save(top, { path: 'new.txt', text: '', version: null })).status).toBe(403);
    expect(existsSync(join(root, 'new.txt'))).toBe(false);
  });

  it("waits while a run writes in the folder: this chat's, or another chat's", async () => {
    const writer = await createConversation();
    const reader = await createConversation({ permission: 'read-only' });
    const loaded = await preview(reader, 'queue.csv');
    expect((await send('POST', `/api/conversations/${writer.id}/messages`, { text: 'go' })).status).toBe(202);
    await vi.waitFor(() => expect(orchestrator.isRunning(writer.id)).toBe(true));
    await vi.waitFor(() => expect(orchestrator.writingIn(writer.id, realpathSync(project))).toBe(true));
    for (const conv of [writer, reader]) {
      const busy = await save(conv, { path: 'queue.csv', text: 'mine', version: loaded.version });
      expect(busy.status).toBe(409);
      expect(await errorOf(busy)).toMatchObject({ code: FOLDER_BUSY, error: expect.stringContaining('A run is changing files') });
      expect((await upload(conv, { dir: '', name: 'photo.jpg', data: 'eA==' })).status).toBe(409);
    }
    // A folder of its own is not held.
    const elsewhere = join(root, `elsewhere-${n}`);
    mkdirSync(elsewhere);
    const other = await createConversation({ permission: 'read-only' }, elsewhere);
    expect((await save(other, { path: 'free.txt', text: 'x', version: null })).status).toBe(200);

    await send('POST', `/api/conversations/${writer.id}/stop`, {});
    await vi.waitFor(() => expect(orchestrator.isRunning(writer.id)).toBe(false));
    expect((await save(reader, { path: 'queue.csv', text: 'mine', version: loaded.version })).status).toBe(200);
    expect(readFileSync(join(project, 'queue.csv'), 'utf8')).toBe('mine');
  });

  it('refuses a body too large before reading it all, and text over the limit', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const loaded = await preview(conv, 'queue.csv');
    const tooLong = await save(conv, { path: 'queue.csv', text: 'x'.repeat(FILE_EDIT_LIMITS.maxEditBytes + 1), version: loaded.version });
    expect(tooLong.status).toBe(413);
    expect((await errorOf(tooLong)).error).toContain('at most 512 KB');
    const huge = await save(conv, {
      path: 'queue.csv',
      text: 'x'.repeat(FILE_EDIT_LIMITS.maxEditBytes * 6 + 65 * 1024),
      version: loaded.version,
    });
    expect(huge.status).toBe(413);
    expect((await errorOf(huge)).error).toBe('What was sent is too large.');
    expect(readFileSync(join(project, 'queue.csv'), 'utf8')).toBe('date,text\n');
  });

  it('takes writes only as the UI sends them', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const body = { path: 'evil.txt', text: 'x', version: null };
    expect((await send('PUT', `${base(conv)}/text`, body, { host: 'evil.example' })).status).toBe(403);
    expect((await send('PUT', `${base(conv)}/text`, body, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await send('PUT', `${base(conv)}/text`, body, { 'content-type': 'text/plain' })).status).toBe(415);
    expect(
      (await send('POST', `${base(conv)}/upload`, { dir: '', name: 'evil.txt', data: 'eA==' }, { 'content-type': 'multipart/form-data' }))
        .status,
    ).toBe(415);
    expect((await send('PUT', `/api/conversations/nope/files/text`, body)).status).toBe(404);
    expect(existsSync(join(project, 'evil.txt'))).toBe(false);
  });
});

describe('deleting files and folders', () => {
  const remove = (conv: Conversation, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    send('DELETE', base(conv), body, headers);

  it('deletes a file and a folder in the working directory, never the root', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    writeFileSync(join(project, 'notes', 'a.md'), '# A\n');
    // The folder it is in is held while it is removed, and let go after.
    const hold = vi.spyOn(orchestrator, 'holdForFiles');
    const file = await remove(conv, { path: 'queue.csv' });
    expect(hold).toHaveBeenCalledWith(conv.id, realpathSync(project));
    expect(orchestrator.writingIn(conv.id, realpathSync(project))).toBe(false);
    hold.mockRestore();
    expect(file.status).toBe(200);
    expect(await file.json()).toEqual({ path: 'queue.csv', kind: 'file' });
    expect(await (await remove(conv, { root: 'cwd', path: 'notes' })).json()).toEqual({ path: 'notes', kind: 'dir' });
    expect(existsSync(join(project, 'notes'))).toBe(false);
    expect((await remove(conv, { path: '' })).status).toBe(404);
    expect((await remove(conv, {})).status).toBe(400);
    expect((await remove(conv, { path: 'missing.txt' })).status).toBe(404);
    expect(existsSync(project)).toBe(true);
  });

  it("refuses an agent's worktree, a folder that holds Harness Relay's data, and a folder a run writes in", async () => {
    const conv = await createConversation();
    const live = store.get(conv.id)!;
    const agentId = live.agents[0]!.id;
    const wt = join(root, `wt-del-${n}`);
    mkdirSync(wt);
    writeFileSync(join(wt, 'result.txt'), 'theirs\n');
    live.worktrees[agentId] = [{ root: project, path: wt, branch: 'relay/x', base: 'b', needsReset: false }];
    expect((await remove(conv, { root: agentId, path: 'result.txt' })).status).toBe(403);
    expect(existsSync(join(wt, 'result.txt'))).toBe(true);
    const top = await createConversation({ permission: 'read-only' }, root);
    expect((await remove(top, { path: `project-${n}` })).status).toBe(403);

    expect((await send('POST', `/api/conversations/${conv.id}/messages`, { text: 'go' })).status).toBe(202);
    await vi.waitFor(() => expect(orchestrator.writingIn(conv.id, realpathSync(project))).toBe(true));
    const busy = await remove(conv, { path: 'queue.csv' });
    expect(busy.status).toBe(409);
    expect(await errorOf(busy)).toMatchObject({ code: FOLDER_BUSY });
    await send('POST', `/api/conversations/${conv.id}/stop`, {});
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    expect(existsSync(join(project, 'queue.csv'))).toBe(true);
    expect((await remove(conv, { path: 'queue.csv' })).status).toBe(200);
  });

  it('takes a delete only as the UI sends it', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    expect((await remove(conv, { path: 'queue.csv' }, { host: 'evil.example' })).status).toBe(403);
    expect((await remove(conv, { path: 'queue.csv' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await remove(conv, { path: 'queue.csv' }, { 'content-type': 'text/plain' })).status).toBe(415);
    expect(existsSync(join(project, 'queue.csv'))).toBe(true);
  });
});

describe('uploading files', () => {
  it('writes a file into a folder, and replaces one only once the user agreed', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const data = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]).toString('base64');
    const res = await upload(conv, { dir: 'notes', name: 'photo.jpg', data });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ path: 'notes/photo.jpg', size: 5 });
    expect(readFileSync(join(project, 'notes', 'photo.jpg'))).toEqual(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]));

    const again = await upload(conv, { dir: 'notes', name: 'photo.jpg', data: Buffer.from('new').toString('base64') });
    expect(again.status).toBe(409);
    expect(await errorOf(again)).toMatchObject({ code: FILE_EXISTS, error: '"photo.jpg" exists already.' });
    expect(
      (await upload(conv, { dir: 'notes', name: 'photo.jpg', data: Buffer.from('new').toString('base64'), replace: true })).status,
    ).toBe(200);
    expect(readFileSync(join(project, 'notes', 'photo.jpg'), 'utf8')).toBe('new');

    for (const name of ['../x', 'a/b', '.git', 'nul', 'x?']) {
      expect((await upload(conv, { dir: '', name, data: 'eA==' })).status, name).toBe(400);
    }
    expect((await upload(conv, { dir: 'nope', name: 'x.txt', data: 'eA==' })).status).toBe(404);
  });

  it('refuses a file over the limit', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const max = FILE_EDIT_LIMITS.maxUploadBytes;
    FILE_EDIT_LIMITS.maxUploadBytes = 4;
    try {
      const res = await upload(conv, { dir: '', name: 'big.bin', data: Buffer.from('12345').toString('base64') });
      expect(res.status).toBe(413);
      expect((await errorOf(res)).error).toContain('"big.bin" is too large to upload');
    } finally {
      FILE_EDIT_LIMITS.maxUploadBytes = max;
    }
    expect(existsSync(join(project, 'big.bin'))).toBe(false);
  });

  it('uploads files into created subfolders and creates empty folders, enforcing the same guards', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const res = await upload(conv, {
      dir: 'notes',
      subdir: 'site/css',
      name: 'style.css',
      data: Buffer.from('body {}\n').toString('base64'),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ path: 'notes/site/css/style.css', size: 8 });
    expect(readFileSync(join(project, 'notes', 'site', 'css', 'style.css'), 'utf8')).toBe('body {}\n');

    const conflict = await upload(conv, {
      dir: 'notes',
      subdir: 'site/css',
      name: 'style.css',
      data: Buffer.from('h1 {}\n').toString('base64'),
    });
    expect(conflict.status).toBe(409);
    expect((await errorOf(conflict)).code).toBe(FILE_EXISTS);
    expect(
      (
        await upload(conv, {
          dir: 'notes',
          subdir: 'site/css',
          name: 'style.css',
          data: Buffer.from('h1 {}\n').toString('base64'),
          replace: true,
        })
      ).status,
    ).toBe(200);
    expect(readFileSync(join(project, 'notes', 'site', 'css', 'style.css'), 'utf8')).toBe('h1 {}\n');

    // Empty folders created via POST …/files/folder.
    const made = await mkdir(conv, { dir: 'notes', path: 'site/empty' });
    expect(made.status).toBe(200);
    expect(await made.json()).toEqual({ path: 'notes/site/empty', created: true });
    expect(existsSync(join(project, 'notes', 'site', 'empty'))).toBe(true);
    const again = await mkdir(conv, { dir: 'notes', path: 'site/empty' });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ path: 'notes/site/empty', created: false });

    // Refusals: existing file in the way, bad path, oversized body (413), wrong host/origin/content-type, worktree/read-only root, busy folder.
    expect((await mkdir(conv, { dir: '', path: 'queue.csv' })).status).toBe(409);
    expect((await mkdir(conv, { dir: '', path: 'a/.git' })).status).toBe(400);
    expect((await mkdir(conv, { dir: '', path: 'x'.repeat(70 * 1024) })).status).toBe(413);
    expect((await mkdir(conv, { dir: '', path: 'x' }, { host: 'evil.example' })).status).toBe(403);
    expect((await mkdir(conv, { dir: '', path: 'x' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await mkdir(conv, { dir: '', path: 'x' }, { 'content-type': 'text/plain' })).status).toBe(415);

    const live = store.get(conv.id)!;
    const agentId = live.agents[0]!.id;
    const wt = join(root, `wt-folder-${n}`);
    mkdirSync(wt);
    live.worktrees[agentId] = [{ root: project, path: wt, branch: 'relay/x', base: 'b', needsReset: false }];
    expect((await mkdir(conv, { root: agentId, dir: '', path: 'sub' })).status).toBe(403);
    expect((await upload(conv, { root: agentId, dir: '', subdir: 'sub', name: 'a.txt', data: 'eA==' })).status).toBe(403);
    const top = await createConversation({ permission: 'read-only' }, root);
    expect((await mkdir(top, { dir: '', path: 'new-dir' })).status).toBe(403);

    const writer = await createConversation();
    expect((await send('POST', `/api/conversations/${writer.id}/messages`, { text: 'go' })).status).toBe(202);
    await vi.waitFor(() => expect(orchestrator.writingIn(writer.id, realpathSync(project))).toBe(true));
    expect((await mkdir(conv, { dir: '', path: 'while-busy' })).status).toBe(409);
    expect(existsSync(join(project, 'while-busy'))).toBe(false);
    await send('POST', `/api/conversations/${writer.id}/stop`, {});
    await vi.waitFor(() => expect(orchestrator.isRunning(writer.id)).toBe(false));
  });

  it('reports previewable only for folders directly holding index.html, package.json, Dockerfile, or a compose file', async () => {
    const conv = await createConversation();
    // Plain folder with README.md only is not folder-previewable.
    expect(((await (await get(`/api/conversations/${conv.id}/files`)).json()) as FileListing).previewable).toBe(false);

    // Folders holding each eligible entry report previewable: true.
    for (const [sub, file] of [
      ['static-site', 'index.html'],
      ['npm-app', 'package.json'],
      ['docker-app', 'Dockerfile'],
      ['compose-yaml', 'compose.yaml'],
      ['compose-yml', 'compose.yml'],
      ['dc-yaml', 'docker-compose.yaml'],
      ['dc-yml', 'docker-compose.yml'],
    ] as const) {
      mkdirSync(join(project, sub));
      writeFileSync(join(project, sub, file), 'ok\n');
      const res = await get(`/api/conversations/${conv.id}/files?path=${encodeURIComponent(sub)}`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as FileListing).previewable, `${sub}/${file}`).toBe(true);
    }

    // Other HTML files, non-app source files, directories named Dockerfile, symlinks, hardlinks, symlinked folders, and node_modules are false.
    mkdirSync(join(project, 'other-html'));
    writeFileSync(join(project, 'other-html', 'about.html'), '<h1>About</h1>');
    mkdirSync(join(project, 'go-only'));
    writeFileSync(join(project, 'go-only', 'main.go'), 'package main\n');
    mkdirSync(join(project, 'dir-named-entry', 'Dockerfile'), { recursive: true });
    mkdirSync(join(project, 'symlink-entry'));
    symlinkSync(join(project, 'static-site', 'index.html'), join(project, 'symlink-entry', 'index.html'));
    mkdirSync(join(project, 'hardlink-entry'));
    const hardSource = join(project, 'hardlink-source.html');
    writeFileSync(hardSource, '<h1>Hardlinked</h1>');
    linkSync(hardSource, join(project, 'hardlink-entry', 'index.html'));
    symlinkSync(join(project, 'static-site'), join(project, 'linked-site'), process.platform === 'win32' ? 'junction' : 'dir');
    mkdirSync(join(project, 'node_modules'));
    writeFileSync(join(project, 'node_modules', 'package.json'), '{}');
    for (const sub of ['other-html', 'go-only', 'dir-named-entry', 'symlink-entry', 'hardlink-entry', 'linked-site', 'node_modules']) {
      const res = await get(`/api/conversations/${conv.id}/files?path=${encodeURIComponent(sub)}`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as FileListing).previewable, sub).toBe(false);
    }

    // Truncated folders (> FILE_LIMITS.maxEntries) still report previewable: true when an eligible entry sits past the 2,000-entry cut.
    const big = join(project, 'truncated-eligible');
    mkdirSync(big);
    for (let i = 0; i < FILE_LIMITS.maxEntries + 5; i++) {
      writeFileSync(join(big, `a${String(i).padStart(4, '0')}.txt`), '');
    }
    writeFileSync(join(big, 'package.json'), '{}');
    const bigRes = await get(`/api/conversations/${conv.id}/files?path=truncated-eligible`);
    expect(bigRes.status).toBe(200);
    const bigListing = (await bigRes.json()) as FileListing;
    expect(bigListing.truncated).toBe(true);
    expect(bigListing.entries.some((e) => e.name === 'package.json')).toBe(false);
    expect(bigListing.previewable).toBe(true);

    // Project board /api/groups/:id/files reports the same previewable flag.
    const grpId = 'grp-previewable';
    store.createGroup({ id: grpId, name: 'Previewable' });
    store.setTaskGroup(grpId, true, 'Test folder previewable', Date.now(), { root: project });
    expect(((await (await get(`/api/groups/${grpId}/files`)).json()) as FileListing).previewable).toBe(false);
    expect(((await (await get(`/api/groups/${grpId}/files?path=static-site`)).json()) as FileListing).previewable).toBe(true);
    expect(((await (await get(`/api/groups/${grpId}/files?path=other-html`)).json()) as FileListing).previewable).toBe(false);
  });
});
