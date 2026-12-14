/*
 * Private projects' HTTP API (src/server/app.ts, docs/architecture.md, "Private projects"): a project made private
 * only as it is made, with a folder used by nothing else, and never made plain again; its chats with a team the
 * user picked of open agents on a model on this computer, below full access; the routes that would send a private
 * chat's words elsewhere refused (`routeChannel()`); and `GET /api/privacy`.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentConfig, Conversation, ConversationGroup, PrivacyView } from '../src/shared/types';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-privacy-api-')));
process.env.RELAY_DATA_DIR = join(root, 'data');

const { createApp } = await import('../src/server/app');
const { openDatabase } = await import('../src/server/db');
const { Hub } = await import('../src/server/hub');
const { Orchestrator } = await import('../src/server/orchestrator');
const { ProviderService } = await import('../src/server/providers');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');
const { removeTree } = await import('../src/server/fsRemove');
const { bootstrapPrivacyRuntime } = await import('../src/server/privacy/runtime');
const { EXTENSION_API_VERSION } = await import('../src/shared/extensions');
const { signInLink } = await import('../src/server/signin');
const { codeFromHash } = await import('../src/shared/auth');

function licensedRuntime(grant: 'active' | 'none' | 'expired' = 'active') {
  return bootstrapPrivacyRuntime({
    platform: 'darwin',
    entitlements: { grant: () => grant },
    register: (reg) => {
      reg.module({
        module_id: 'local-first',
        line: 'local-first',
        min_tier: 'personal',
        capabilities: ['local-first.private-workspace'],
        platforms: ['linux', 'darwin', 'win32'],
        extension_api: EXTENSION_API_VERSION,
      });
    },
  });
}

afterAll(() => removeTree(root, { restore: true }));

let app: ReturnType<typeof createApp>;
let store: InstanceType<typeof Store>;
let orchestrator: InstanceType<typeof Orchestrator>;
let n = 0;
const noPicker = { available: () => false, pick: async () => [] };

beforeEach(() => {
  const db = openDatabase(':memory:');
  const settings = new SettingsStore(db);
  settings.backends.putEndpoint('ollama', { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3'] });
  settings.backends.putEndpoint('lab', { name: 'Lab', baseUrl: 'https://models.example.com/v1', models: ['qwen3'] });
  store = new Store(db);
  const hub = new Hub();
  orchestrator = new Orchestrator(store, hub, settings);
  orchestrator.privacy.configure({ host: '127.0.0.1', allowedHosts: [], env: {}, platform: 'darwin' });
  app = createApp({
    auth: null,
    store,
    settings,
    hub,
    orchestrator,
    providers: new ProviderService(settings),
    folderPicker: noPicker,
    capabilities: licensedRuntime('active').capabilities,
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

const folder = (name: string) => {
  const dir = join(root, `${name}-${++n}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const builder: Partial<AgentConfig> = { name: 'Builder', provider: 'opencode', model: 'ollama/qwen3', role: '' };
const team = (settings: Record<string, unknown> = {}) => ({
  agents: [builder],
  settings: { mode: 'roundtable', rounds: 1, maxHops: 8, permission: 'edit', cwd: root, ...settings },
});

async function privateProject(dir = folder('private')): Promise<ConversationGroup> {
  const group = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Private' }));
  return json<ConversationGroup>(
    await send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Keep it here', root: dir, privacy: 'M1' }),
  );
}

describe('private projects over HTTP', () => {
  it('makes a project private only as it is made, with a folder of its own, and keeps it so', async () => {
    const made = await privateProject();
    expect(made.task?.privacy).toBe('M1');
    // Never plain again.
    await json(await send('PUT', `/api/groups/${made.id}/task`, { task: false }), 409);
    // Only M1, only as a project, only with a folder.
    const plain = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Plain' }));
    await json(await send('PUT', `/api/groups/${plain.id}/task`, { task: true, goal: 'Ship', root: folder('x'), privacy: 'M3' }), 400);
    await json(await send('PUT', `/api/groups/${plain.id}/task`, { task: false, privacy: 'M1' }), 400);
    await json(await send('PUT', `/api/groups/${plain.id}/task`, { task: true, goal: 'Ship', privacy: 'M1' }), 400);
    // Not a project that is one already.
    await json(await send('PUT', `/api/groups/${plain.id}/task`, { task: true, goal: 'Ship' }));
    await json(await send('PUT', `/api/groups/${plain.id}/task`, { task: true, goal: 'Ship', root: folder('later'), privacy: 'M1' }), 409);
    // Not a folder in or around a private project's, nor one another project uses.
    const other = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Another' }));
    await json(await send('PUT', `/api/groups/${other.id}/task`, { task: true, goal: 'Ship', root: made.task!.root }), 409);
    const shared = folder('shared');
    const third = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Third' }));
    await json(await send('PUT', `/api/groups/${third.id}/task`, { task: true, goal: 'Ship', root: shared }));
    const fourth = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Fourth' }));
    await json(await send('PUT', `/api/groups/${fourth.id}/task`, { task: true, goal: 'Ship', root: shared, privacy: 'M1' }), 409);
  });

  it('keeps a private project’s folder apart from the default folders, and the default folders from it', async () => {
    const outer = folder('outer');
    const base = join(outer, 'defaults');
    mkdirSync(base);
    await json(await send('PUT', '/api/settings', { defaultCwd: base }));
    const group = await json<ConversationGroup>(await send('POST', '/api/groups', { name: 'Notes' }));
    const make = (dir: string) =>
      send('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Keep it here', root: dir, createRoot: true, privacy: 'M1' });
    // In a default folder, where every new chat starts: refused, and not made. Around one too.
    const inside = join(base, 'notes');
    expect((await json<{ error: string }>(await make(inside), 409)).error).toMatch(/Default folders/);
    expect(existsSync(inside)).toBe(false);
    await json(await make(outer), 409);

    // Suggested beside the default folder, never in it; a plain project's stays in it (not a repository).
    const { path } = await json<{ path: string }>(await get('/api/project-folder?name=Notes&private=1'));
    expect(realpathSync(dirname(path))).toBe(realpathSync(dirname(base)));
    const plain = await json<{ path: string }>(await get('/api/project-folder?name=Notes'));
    expect(realpathSync(dirname(plain.path))).toBe(realpathSync(base));
    const made = await json<ConversationGroup>(await make(path));
    expect(made.task?.privacy).toBe('M1');

    // A default folder in or around it is refused before any is made, and the defaults stay as they were.
    await json(await send('PUT', '/api/settings', { defaultCwd: join(path, 'sub'), createCwd: true }), 409);
    expect(existsSync(join(path, 'sub'))).toBe(false);
    await json(await send('PUT', '/api/settings', { defaultCwd: base, defaultExtraCwds: [dirname(path)] }), 409);
    const view = await json<{ defaultCwd: string; defaultExtraCwds?: string[] }>(await get('/api/settings'));
    expect([view.defaultCwd, view.defaultExtraCwds ?? []]).toEqual([base, []]);
  });

  it.skipIf(process.platform === 'win32')('suggests no folder for a private project where none could be made', async () => {
    const locked = folder('locked');
    const base = join(locked, 'work');
    mkdirSync(base);
    await json(await send('PUT', '/api/settings', { defaultCwd: base }));
    chmodSync(locked, 0o500);
    try {
      expect(await json(await get('/api/project-folder?name=Notes&private=1'))).toEqual({ path: '' });
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it('makes a private project’s chat only with a team of open agents on a model on this computer, below full access', async () => {
    const project = await privateProject();
    const made = await json<Conversation>(
      await send('POST', '/api/conversations', { title: 'Notes', ...team({ leadReview: true }), groupId: project.id }),
    );
    expect(made.settings.cwd).toBe(project.task!.root);
    expect(made.settings.leadReview).toBe(false);
    expect(store.privacyOf(made.id)).toBe('M1');

    const refused = [
      { ...team({ autoTeam: true }), agents: [] },
      { ...team(), agents: [{ ...builder, provider: 'claude', model: undefined }] },
      { ...team(), agents: [{ ...builder, model: 'lab/qwen3' }] },
      team({ permission: 'full' }),
      team({ approvals: 'auto' }),
    ];
    for (const body of refused) {
      const res = await send('POST', '/api/conversations', { title: 'No', ...body, groupId: project.id });
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(((await res.json()) as { code?: string }).code).toBe('private');
    }
    // Nor changed into one of them later.
    await json(await send('PATCH', `/api/conversations/${made.id}`, { settings: { ...made.settings, permission: 'full' } }), 409);
    await json(
      await send('PATCH', `/api/conversations/${made.id}`, { agents: [{ ...builder, provider: 'claude', model: undefined }] }),
      409,
    );
    // A chat of no private project may not work in its folder.
    await json(
      await send('POST', '/api/conversations', { title: 'Elsewhere', ...team({ cwd: join(project.task!.root!, 'sub') }), createCwd: true }),
      409,
    );
  });

  it('refuses what would send a private chat’s words elsewhere, and leaves the rest alone', async () => {
    const project = await privateProject();
    const made = await json<Conversation>(await send('POST', '/api/conversations', { title: 'Notes', ...team(), groupId: project.id }));
    const path = (rest: string) => `/api/conversations/${made.id}/${rest}`;
    for (const [method, rest] of [
      ['POST', 'share'],
      ['PUT', 'schedule'],
      ['POST', 'revise-team'],
      ['PUT', 'lead-review'],
      ['PUT', 'group'],
    ] as const) {
      const res = await send(method, path(rest), { groupId: null });
      expect(res.status, `${method} ${rest}`).toBe(409);
      expect(((await res.json()) as { code?: string }).code, `${method} ${rest}`).toBe('private');
    }
    // Reading the chat, and its files, are not refused.
    await json(await get(`/api/conversations/${made.id}`));
    // Another chat may not move into it.
    const plain: Conversation = {
      ...made,
      id: 'plain-chat',
      settings: { ...made.settings, cwd: root },
    };
    store.create(plain);
    await json(await send('PUT', '/api/conversations/plain-chat/group', { groupId: project.id }), 409);
    expect(store.groupOf('plain-chat')).toBeNull();
  });

  it('deletes a private project only with its chats', async () => {
    const project = await privateProject();
    await json(await send('POST', '/api/conversations', { title: 'Notes', ...team(), groupId: project.id }));
    await json(await send('DELETE', `/api/groups/${project.id}`), 409);
    expect(store.getGroup(project.id)).toBeDefined();
  });

  it('says whether this Harness Relay is ready for private projects, and which model connections are on this computer', async () => {
    const licensedCaps = {
      'local-first.private-workspace': { status: 'ready' },
      'local-first.sealed-runtime': { status: 'absent' },
      'local-first.cloud-bridge': { status: 'absent' },
      'local-first.export': { status: 'absent' },
      'local-first.ledger-view': { status: 'absent' },
    };
    expect(await json<PrivacyView>(await get('/api/privacy'))).toEqual({
      enabled: true,
      readiness: { ready: true },
      endpoints: ['ollama'],
      capabilities: licensedCaps,
    });
    orchestrator.privacy.configure({ host: '0.0.0.0', allowedHosts: [], env: { OPENAI_API_KEY: 'k' }, platform: 'darwin' });
    expect(await json<PrivacyView>(await get('/api/privacy'))).toEqual({
      enabled: true,
      readiness: { ready: false, remote: true, envKeys: ['OPENAI_API_KEY'] },
      endpoints: ['ollama'],
      capabilities: licensedCaps,
    });
  });

  it('refuses POST /api/schedules targeting a private project folder or violating sealedDomain constraints (C-2)', async () => {
    const project = await privateProject();
    const privateSubdir = join(project.task!.root!, 'nested-sub');
    const baseSchedule = { text: 'Daily check', repeat: { kind: 'manual' }, timeZone: 'UTC' };

    // Private project folder (existing) -> 409 PrivacyRefusal, no conversation created.
    const existingRes = await send('POST', '/api/schedules', {
      title: 'Sneak into private folder',
      settings: { cwd: project.task!.root },
      schedule: baseSchedule,
    });
    expect(existingRes.status).toBe(409);
    expect(((await existingRes.json()) as { code?: string }).code).toBe('private');
    expect(store.list(() => false)).toEqual([]);

    // Private project subfolder with createCwd: true -> 409 PrivacyRefusal, directory NOT created!
    const createRes = await send('POST', '/api/schedules', {
      title: 'Create inside private folder',
      settings: { cwd: privateSubdir },
      createCwd: true,
      schedule: baseSchedule,
    });
    expect(createRes.status).toBe(409);
    expect(((await createRes.json()) as { code?: string }).code).toBe('private');
    expect(existsSync(privateSubdir)).toBe(false);
    expect(store.list(() => false)).toEqual([]);

    // With sealedDomain active: permission 'full' on POST /api/schedules is refused with 409 before creating anything.
    orchestrator.privacy.configure({ host: '127.0.0.1', allowedHosts: [], env: {}, platform: 'linux', sealedDomain: true });
    const fullRes = await send('POST', '/api/schedules', {
      title: 'Full access schedule',
      settings: { cwd: folder('normal-sched'), permission: 'full' },
      schedule: baseSchedule,
    });
    expect(fullRes.status).toBe(409);
    expect(((await fullRes.json()) as { code?: string }).code).toBe('private');
    expect(store.list(() => false)).toEqual([]);
  });
});

describe('zero-exposure gate when unpaid / community-core / unlicensed', () => {
  it('hides /api/privacy and refuses private project creation in community-core (no commercial module)', async () => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    settings.backends.putEndpoint('ollama', { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3'] });
    const communityStore = new Store(db);
    const hub = new Hub();
    const orch = new Orchestrator(communityStore, hub, settings);
    orch.privacy.configure({ host: '127.0.0.1', allowedHosts: [], env: {}, platform: 'darwin' });
    const communityApp = createApp({
      auth: null,
      store: communityStore,
      settings,
      hub,
      orchestrator: orch,
      providers: new ProviderService(settings),
      folderPicker: noPicker,
    });

    // Zero discovery: /api/privacy and /api/privacy/sealed-link return 404
    expect((await communityApp.request('/api/privacy', { headers: HOST })).status).toBe(404);
    expect(
      (
        await communityApp.request('/api/privacy/sealed-link', {
          method: 'POST',
          headers: { ...HOST, 'content-type': 'application/json' },
          body: '{}',
        })
      ).status,
    ).toBe(404);

    // Direct API probe to create a private project fails closed with 403
    const groupRes = await communityApp.request('/api/groups', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'TryPrivate' }),
    });
    const group = (await groupRes.json()) as ConversationGroup;
    const privRes = await communityApp.request(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ task: true, goal: 'Sneak M1', root: folder('comm-priv'), privacy: 'M1' }),
    });
    expect(privRes.status).toBe(403);
    expect(((await privRes.json()) as { code?: string }).code).toBe('private-unavailable');

    // GET /api/project-folder?private=1 in community-core ignores private=1 (same folder as non-private).
    const normalFolder = (await (await communityApp.request('/api/project-folder?name=Demo', { headers: HOST })).json()) as {
      path: string;
    };
    const privFolder = (await (await communityApp.request('/api/project-folder?name=Demo&private=1', { headers: HOST })).json()) as {
      path: string;
    };
    expect(privFolder.path).toBe(normalFolder.path);
  });

  it('refuses private projects, chats, and turns in Pro build when unlicensed or after trial expiry', async () => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    settings.backends.putEndpoint('ollama', { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3'] });
    const proStore = new Store(db);
    const hub = new Hub();
    const orch = new Orchestrator(proStore, hub, settings);
    orch.privacy.configure({ host: '127.0.0.1', allowedHosts: [], env: {}, platform: 'darwin' });

    let grant: 'active' | 'none' | 'expired' = 'none';
    const rt = bootstrapPrivacyRuntime({
      platform: 'darwin',
      entitlements: { grant: () => grant },
      register: (reg) => {
        reg.module({
          module_id: 'local-first',
          line: 'local-first',
          min_tier: 'personal',
          capabilities: ['local-first.private-workspace'],
          platforms: ['linux', 'darwin', 'win32'],
          extension_api: EXTENSION_API_VERSION,
        });
      },
    });
    const proApp = createApp({
      auth: null,
      store: proStore,
      settings,
      hub,
      orchestrator: orch,
      providers: new ProviderService(settings),
      folderPicker: noPicker,
      capabilities: rt.capabilities,
      sealedInfo: {
        sealedPort: () => 8788,
        installationKeyHash: 'a'.repeat(64),
        licenseStatus: () => grant,
        createSealedLink: (query) => {
          const u = new URL(signInLink('ABCD-EFGH', { host: '127.0.0.1', port: 8788, dev: false }));
          if (query) u.search = query;
          return u.toString();
        },
      },
    });

    // Unlicensed Pro: /api/privacy reports enabled=false, endpoints=[], and creating M1 fails closed (403).
    const unlicensedView = (await (await proApp.request('/api/privacy', { headers: HOST })).json()) as PrivacyView;
    expect(unlicensedView.enabled).toBe(false);
    expect(unlicensedView.endpoints).toEqual([]);
    expect(unlicensedView.sealedPort).toBe(8788);
    expect(unlicensedView.licenseStatus).toBe('none');

    // Sealed link works with real signInLink() + codeFromHash(): query params live in search, #code stays clean!
    const linkRes = await proApp.request('/api/privacy/sealed-link', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p1', tab: 'license' }),
    });
    expect(linkRes.status).toBe(200);
    const linkUrl = new URL(((await linkRes.json()) as { url: string }).url);
    expect(linkUrl.origin).toBe('http://127.0.0.1:8788');
    expect(linkUrl.searchParams.get('project')).toBe('p1');
    expect(linkUrl.searchParams.get('tab')).toBe('license');
    expect(codeFromHash(linkUrl.hash)).toBe('ABCD-EFGH');

    const gRes = await proApp.request('/api/groups', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'TrialPriv' }),
    });
    const g = (await gRes.json()) as ConversationGroup;
    const lockedRes = await proApp.request(`/api/groups/${g.id}/task`, {
      method: 'PUT',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ task: true, goal: 'Secret', root: folder('pro-priv'), privacy: 'M1' }),
    });
    expect(lockedRes.status).toBe(403);

    // Activate friend trial -> creating private project & private chat succeeds.
    grant = 'active';
    const activeView = (await (await proApp.request('/api/privacy', { headers: HOST })).json()) as PrivacyView;
    expect(activeView.enabled).toBe(true);
    expect(activeView.endpoints).toEqual(['ollama']);
    const privDir = folder('pro-priv-ok');
    const okProjRes = await proApp.request(`/api/groups/${g.id}/task`, {
      method: 'PUT',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ task: true, goal: 'Secret', root: privDir, privacy: 'M1' }),
    });
    expect(okProjRes.status).toBe(200);
    const chatRes = await proApp.request('/api/conversations', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ ...team({ cwd: privDir }), groupId: g.id }),
    });
    expect(chatRes.status).toBe(200);
    const conv = (await chatRes.json()) as Conversation;

    // Trial expires -> reading history, stopping, and deleting still work, while new chats, messages, resend, retry, and branch are all refused (403).
    grant = 'expired';
    expect((await proApp.request(`/api/conversations/${conv.id}`, { headers: HOST })).status).toBe(200);
    expect(
      (
        await proApp.request(`/api/conversations/${conv.id}/stop`, {
          method: 'POST',
          headers: { ...HOST, 'content-type': 'application/json' },
          body: '{}',
        })
      ).status,
    ).toBe(200);
    const newChatExpired = await proApp.request('/api/conversations', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ ...team({ cwd: privDir }), groupId: g.id }),
    });
    expect(newChatExpired.status).toBe(403);
    const sendExpired = await proApp.request(`/api/conversations/${conv.id}/messages`, {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Run turn after expiry' }),
    });
    expect(sendExpired.status).toBe(403);
    const resendExpired = await proApp.request(`/api/conversations/${conv.id}/messages/m1`, {
      method: 'PUT',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Bypass via resend' }),
    });
    expect(resendExpired.status).toBe(403);
    const retryExpired = await proApp.request(`/api/conversations/${conv.id}/messages/m1/retry`, {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(retryExpired.status).toBe(403);
    const branchExpired = await proApp.request(`/api/conversations/${conv.id}/messages/m1/branch`, {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'child' }),
    });
    expect(branchExpired.status).toBe(403);
    // User can still delete their expired private conversation (data deletion always allowed)
    expect(
      (
        await proApp.request(`/api/conversations/${conv.id}`, {
          method: 'DELETE',
          headers: { ...HOST, 'content-type': 'application/json' },
        })
      ).status,
    ).toBe(200);
  });
});
